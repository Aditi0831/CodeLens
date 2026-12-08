import type { parser } from '@lezer/python';

type Node = ReturnType<typeof parser.parse>['topNode'];
type Syntax = {
  read: (node: Node) => string;
  parts: (node: Node) => Node[];
  descendants: (node: Node) => Iterable<Node>;
  inScope: (node: Node) => Iterable<Node>;
  hasError: (node: Node) => boolean;
  ungroup: (node: Node) => Node;
  mutableDefault: (node: Node) => boolean;
  report: (node: Node, rule: string, title: string, explanation: string, fix: string, assumptions?: string, verification?: string) => void;
};

const timeFactories = new Set([
  'datetime.datetime.now', 'datetime.datetime.utcnow', 'datetime.datetime.today',
  'datetime.date.today', 'time.time', 'time.time_ns',
]);

export function inspectPythonBehavior(root: Node, syntax: Syntax): Set<number> {
  const {read, parts, descendants, inScope, hasError, ungroup, mutableDefault, report} = syntax;
  const invalidFields = new Set<number>();
  const imports = new Map<string, string>();

  function names(target: Node): string[] {
    if (target.name === 'VariableName') return [read(target)];
    if (['TupleExpression', 'ArrayExpression', 'ParenthesizedExpression'].includes(target.name)) {
      return parts(target).flatMap(names);
    }
    return [];
  }

  function parameters(node: Node): Set<string> {
    const params = node.getChild('ParamList');
    const result = new Set<string>();
    let atName = true;
    for (const child of params ? parts(params) : []) {
      if (child.name === ',') atName = true;
      else if (atName && child.name === 'VariableName') {
        result.add(read(child));
        atName = false;
      }
    }
    return result;
  }

  function shadowed(body: Node, ignoreDirectFunctions = false): Set<string> {
    const result = new Set<string>();
    for (const node of inScope(body)) {
      const nodes = parts(node);
      if (['AssignStatement', 'UpdateStatement'].includes(node.name)) {
        const rhs = nodes.findIndex(part => part.name === 'AssignOp' || part.name === 'UpdateOp');
        for (const target of nodes.slice(0, rhs < 0 ? 1 : rhs)) names(target).forEach(name => result.add(name));
      } else if (node.name === 'ForStatement') {
        for (const target of nodes.slice(1, nodes.findIndex(part => part.name === 'in'))) {
          names(target).forEach(name => result.add(name));
        }
      } else if (node.name === 'DeleteStatement') {
        for (const target of nodes.slice(1)) names(target).forEach(name => result.add(name));
      } else if (['ImportStatement', 'WithStatement', 'TryStatement', 'MatchStatement',
        'NamedExpression', 'AssignmentExpression'].includes(node.name)) {
        for (const item of nodes) if (item.name === 'VariableName') result.add(read(item));
      } else if (node.name === 'Body' || node.name === 'Script') {
        for (const statement of nodes) {
          const definition = statement.name === 'DecoratedStatement' ? parts(statement).at(-1) : statement;
          if (definition && ['FunctionDefinition', 'ClassDefinition'].includes(definition.name)) {
            if (ignoreDirectFunctions && node.from === body.from && statement.name === 'FunctionDefinition') continue;
            const name = definition.getChild('VariableName');
            if (name) result.add(read(name));
          }
        }
      }
    }
    return result;
  }

  function qualified(text: string, local?: Set<string>): string {
    const [base, ...members] = text.replace(/\s/g, '').split('.');
    const imported = local?.has(base) ? undefined : imports.get(base);
    return imported ? [imported, ...members].join('.') : '';
  }

  function callee(node: Node): string {
    const target = parts(node)[0];
    return target && ['VariableName', 'MemberExpression'].includes(target.name) ? read(target).replace(/\s/g, '') : '';
  }

  function reviewDataclass(node: Node) {
    if (node.parent?.name !== 'DecoratedStatement') return;
    const isDataclass = node.parent.getChildren('Decorator').some(decorator => {
      const name = parts(decorator).slice(1).filter(part => part.name !== 'ArgList').map(read).join('');
      return qualified(name) === 'dataclasses.dataclass';
    });
    const body = node.getChild('Body');
    if (!isDataclass || !body) return;
    const local = new Set<string>();
    for (const statement of parts(body)) {
      if (statement.name !== 'AssignStatement' || hasError(statement)) continue;
      const [target, annotation, operator, expression] = parts(statement);
      if (target?.name !== 'VariableName') continue;
      if (annotation?.name === 'TypeDef' && operator?.name === 'AssignOp' && expression &&
          !/\bClassVar\b/.test(read(annotation))) {
        let value = ungroup(expression);
        if (value.name === 'CallExpression' && qualified(callee(value), local) === 'dataclasses.field') {
          const args = value.getChild('ArgList');
          const arguments_ = args ? parts(args) : [];
          const keyword = arguments_.findIndex((part, i) => read(part) === 'default' && arguments_[i + 1]?.name === 'AssignOp');
          if (keyword >= 0 && arguments_[keyword + 2]) value = ungroup(arguments_[keyword + 2]);
        }
        const constructor = value.name === 'CallExpression' ? callee(value) : '';
        if (mutableDefault(value) && !local.has(constructor) && !imports.has(constructor)) {
          invalidFields.add(statement.from);
          report(value, 'PY017', 'Mutable dataclass field default',
            'Dataclasses reject this mutable default when the class is defined, so the module can fail before any instance is created.',
            'Use dataclasses.field(default_factory=list), or the matching dict or set factory. Use a factory function for nonempty defaults.',
            '', 'Import the module, create two instances, and verify that changing one collection leaves the other alone.');
        } else if (timeFactories.has(qualified(constructor, local))) {
          report(value, 'PY018', 'Current time evaluated when the dataclass is defined',
            'The clock is read once when Python defines the class. Instances created later without an explicit value reuse that timestamp.',
            'Set default_factory to the clock function without calling it, or use a factory function if it needs arguments.',
            '', 'Create two instances at different times and verify that each default reflects its own creation time.');
        }
      }
      local.add(read(target));
    }
  }

  function directDefinitions(body: Node): Map<string, Node> {
    const definitions = new Map<string, Node>();
    for (const node of parts(body)) {
      if (node.name !== 'FunctionDefinition') continue;
      const name = node.getChild('VariableName');
      if (name) definitions.set(read(name), node);
    }
    return definitions;
  }

  function coroutineNames(definitions: Map<string, Node>): Set<string> {
    const result = new Set<string>();
    for (const [name, node] of definitions) {
      if (!node.getChild('async') || hasError(node)) continue;
      const body = node.getChild('Body');
      if (body && !Array.from(inScope(body)).some(part => part.name === 'YieldStatement' || part.name === 'YieldExpression')) {
        result.add(name);
      }
    }
    return result;
  }

  function reviewCalls(body: Node, known: Set<string>, methods = new Set<string>(), receiver?: string) {
    for (const statement of inScope(body)) {
      if (statement.name !== 'ExpressionStatement' || !statement.firstChild || hasError(statement)) continue;
      const expression = ungroup(statement.firstChild);
      if (expression.name !== 'CallExpression') continue;
      const target = callee(expression);
      if (!known.has(target) && !(receiver && target.startsWith(receiver + '.') &&
          methods.has(target.slice(receiver.length + 1)))) continue;
      report(expression, 'PY019', 'Coroutine created and discarded',
        'Calling this async function creates a coroutine object. This statement drops it without running the function body.',
        'Await the call in async code, or submit it to a managed task whose lifetime is tracked. From synchronous code, use an appropriate event-loop entry point.',
        '', 'Run the calling path and verify that the coroutine performs its expected side effect.');
    }
  }

  function reviewLoop(loop: Node) {
    const nodes = parts(loop);
    const inIndex = nodes.findIndex(node => node.name === 'in');
    const forIndex = nodes.findIndex(node => node.name === 'for');
    const body = loop.getChild('Body');
    if (!body || inIndex < 0 || hasError(loop)) return;
    const variables = new Set(nodes.slice(forIndex + 1, inIndex).flatMap(names));
    const bodyNodes = Array.from(inScope(body));
    if (bodyNodes.some(node => ['ForStatement', 'WhileStatement', 'BreakStatement', 'ReturnStatement', 'RaiseStatement'].includes(node.name))) return;
    for (const statement of bodyNodes) {
      if (statement.name !== 'ExpressionStatement' && statement.name !== 'AssignStatement') continue;
      const children = parts(statement);
      const expression = children[0] && statement.name === 'ExpressionStatement' ? ungroup(children[0]) : children.at(-1);
      if (!expression) continue;
      let callback: Node | undefined;
      if (expression.name === 'CallExpression' && /\.(append|add|insert)$/.test(callee(expression))) {
        const args = expression.getChild('ArgList');
        if (args) callback = parts(args).find(part => part.name === 'LambdaExpression');
      } else if (statement.name === 'AssignStatement') {
        const index = children[0]?.getChild('Subscript');
        if (index && Array.from(descendants(index)).some(node => node.name === 'VariableName' && variables.has(read(node)))) {
          callback = ungroup(expression);
        }
      }
      if (callback?.name !== 'LambdaExpression') continue;
      const args = parameters(callback);
      const implementation = parts(callback).at(-1);
      if (!implementation) continue;
      const uses = Array.from(inScope(implementation));
      if (uses.some(node => node.name.includes('Comprehension'))) continue;
      const captured = uses.find(node => node.name === 'VariableName' && variables.has(read(node)) && !args.has(read(node)) &&
        !(node.parent?.name === 'ArgList' && node.nextSibling?.name === 'AssignOp'));
      if (!captured) continue;
      const variable = read(captured);
      report(callback, 'PY020', 'Stored callback captures a loop variable',
        'The callback reads ' + variable + ' when invoked. Callbacks kept after the loop can all see the final iteration value.',
        'Bind a fresh value with a default parameter such as ' + variable + '=' + variable + ', or use a factory that takes the current value.',
        'Applies when the callbacks are invoked after the variable advances.',
        'Store callbacks from two different iterations and call them afterward. Each should use its own iteration value.');
    }
  }

  // Resolve only direct imports so a similarly named decorator or clock from another module does not match.
  for (const statement of parts(root)) {
    if (statement.name === 'ImportStatement' && !hasError(statement)) {
      let prefix = '';
      const nodes = parts(statement);
      if (nodes[0]?.name === 'from') {
        const split = nodes.findIndex(node => node.name === 'import');
        prefix = nodes.slice(1, split).map(read).join('') + '.';
      }
      const groups = nodes.slice(nodes.findIndex(node => node.name === 'import') + 1);
      let group: string[] = [];
      for (const node of [...groups, null]) {
        if (node && node.name !== ',') {
          if (node.name !== '(' && node.name !== ')') group.push(read(node));
          continue;
        }
        const alias = group.indexOf('as');
        const path = group.slice(0, alias < 0 ? undefined : alias).join('');
        const local = alias < 0 ? path.split('.')[0] : group[alias + 1];
        if (local && local !== '*') imports.set(local, prefix + (alias < 0 && !prefix ? local : path));
        group = [];
      }
    } else {
      const declaration = statement.name === 'DecoratedStatement' ? parts(statement).at(-1) : statement;
      if (declaration?.name === 'FunctionDefinition') {
        const name = declaration.getChild('VariableName');
        if (name) imports.delete(read(name));
      } else if (['AssignStatement', 'UpdateStatement', 'DeleteStatement'].includes(statement.name)) {
        for (const target of parts(statement)) {
          if (target.name === 'AssignOp' || target.name === 'UpdateOp') break;
          for (const name of names(target)) imports.delete(name);
        }
      }
    }
    const definition = statement.name === 'DecoratedStatement' ? statement.getChild('ClassDefinition') : statement;
    if (definition?.name !== 'ClassDefinition') continue;
    reviewDataclass(definition);
    const className = definition.getChild('VariableName');
    if (className) imports.delete(read(className));
  }

  function coroutinesIn(body: Node, inherited: Set<string>, bound: Set<string>): Set<string> {
    const definitions = directDefinitions(body);
    const replaced = shadowed(body, true);
    const known = new Set([...inherited].filter(name => !replaced.has(name) && !bound.has(name) && !definitions.has(name)));
    for (const name of coroutineNames(definitions)) if (!replaced.has(name)) known.add(name);
    return known;
  }

  const globalCoroutines = coroutinesIn(root, new Set(), new Set());
  reviewCalls(root, globalCoroutines);
  const lexicalCoroutines = new Map<number, Set<string>>();
  const classCoroutines = new Map<number, Set<string>>();
  for (const node of descendants(root)) {
    if (node.name === 'ForStatement') reviewLoop(node);
    if (node.name !== 'FunctionDefinition') continue;
    const body = node.getChild('Body');
    if (!body) continue;
    const local = shadowed(body);
    const params = parameters(node);
    let inherited = globalCoroutines;
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.name !== 'FunctionDefinition') continue;
      inherited = lexicalCoroutines.get(parent.from) ?? globalCoroutines;
      break;
    }
    const known = coroutinesIn(body, inherited, params);
    lexicalCoroutines.set(node.from, known);
    const owner = node.parent?.parent;
    const receiver = owner?.name === 'ClassDefinition' ? [...params][0] : undefined;
    const classBody = receiver && !local.has(receiver) ? node.parent : undefined;
    let methods = new Set<string>();
    if (classBody) {
      if (!classCoroutines.has(classBody.from)) {
        const candidates = coroutinesIn(classBody, new Set(), new Set());
        for (const definition of directDefinitions(classBody).values()) {
          const inner = definition.getChild('Body');
          const instance = [...parameters(definition)][0];
          if (!inner || !instance) continue;
          for (const statement of inScope(inner)) {
            if (!['AssignStatement', 'UpdateStatement', 'DeleteStatement'].includes(statement.name)) continue;
            for (const target of parts(statement)) {
              if (['AssignOp', 'UpdateOp'].includes(target.name)) break;
              const member = read(target).replace(/\s/g, '');
              if (member.startsWith(instance + '.')) candidates.delete(member.slice(instance.length + 1));
            }
          }
        }
        classCoroutines.set(classBody.from, candidates);
      }
      methods = classCoroutines.get(classBody.from)!;
    }
    reviewCalls(body, known, methods, receiver);
  }
  return invalidFields;
}
