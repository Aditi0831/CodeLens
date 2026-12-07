import { parser } from '@lezer/python';
import type { Finding } from './types';

type Node = NonNullable<ReturnType<typeof parser.parse>['topNode']>;
type Collection = { state: 'empty' | 'nonempty' | 'maybe'; canEmpty: boolean };

function children(node: Node): Node[] {
  const result: Node[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child);
  return result;
}

function* descendants(node: Node): Generator<Node> {
  const stack = [node];
  while (stack.length) {
    const current = stack.pop()!;
    yield current;
    for (let child = current.lastChild; child; child = child.prevSibling) stack.push(child);
  }
}

/** Preserve source offsets and quoted hashes while dropping Python comment text. */
export function pythonWithoutComments(source: string): string {
  let clean = '';
  let end = 0;
  for (const node of descendants(parser.parse(source).topNode)) {
    if (node.name !== 'Comment') continue;
    clean += source.slice(end, node.from);
    clean += source.slice(node.from, node.to).replace(/[^\r\n]/g, ' ');
    end = node.to;
  }
  return clean + source.slice(end);
}

export function checkPython(source: string, path: string): Finding[] {
  const root = parser.parse(source).topNode;
  const read = (node: Node) => source.slice(node.from, node.to);
  const parts = (node: Node) => children(node).filter(child => child.name !== 'Comment');
  const lines = source.split('\n');
  const offsets = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') offsets.push(i + 1);
  const lineAt = (offset: number) => {
    let low = 0;
    let high = offsets.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (offsets[middle] <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };
  const output = new Map<string, Finding>();
  const report = (node: Node, rule: string, title: string, explanation: string, fix: string, assumptions = '', verification = '',
    category: Finding['category'] = 'bug', severity: Finding['severity'] = 'medium') => {
    const line = lineAt(node.from);
    const id = rule + '-' + line;
    output.set(id, {
      id, path, start_line: line, end_line: line, category, severity,
      title, explanation, evidence: lines[line - 1].trim(), suggested_fix: fix,
      assumptions, verification_test: verification, sources: ['CodeLens Python syntax rules'],
      validation: 'evidence_matched', feedback: null, rule_id: rule,
    });
  };

  function call(node: Node | undefined, name: string): Node[] | undefined {
    if (node?.name !== 'CallExpression') return;
    const [target, args] = parts(node);
    if (!target || !args || read(target) !== name) return;
    return parts(args).filter(child => !['(', ')', ','].includes(child.name));
  }

  function lengthOf(node: Node | undefined): string | undefined {
    const args = call(node, 'len');
    if (args?.length === 1 && args[0].name === 'VariableName') return read(args[0]);
  }

  function method(node: Node): [string, string] | undefined {
    if (node.name !== 'CallExpression') return;
    const member = node.firstChild;
    if (member?.name !== 'MemberExpression') return;
    const [object, dot, property] = parts(member);
    if (object?.name === 'VariableName' && dot?.name === '.' && property?.name === 'PropertyName') {
      return [read(object), read(property)];
    }
  }

  const removals = new Set(['remove', 'pop', 'clear']);
  const scopes: Array<{ body: Node; state: Map<string, Collection> }> = [{body: root, state: new Map()}];
  // A recovered parse is useful for editing, but unreliable for bug evidence.
  for (const node of descendants(root)) {
    if (node.type.isError) return [];
    if (node.name === 'TryStatement') {
      const clauses = parts(node);
      for (const [index, clause] of clauses.entries()) {
        if (clause.name !== 'except' || clauses[index + 1]?.name !== 'Body') continue;
        report(clause, 'PY002', 'Bare exception handler',
          'A bare except also catches KeyboardInterrupt and SystemExit.',
          'Catch the specific exceptions this handler can recover from.', '', '', 'maintainability', 'low');
      }
    }
    if (node.name !== 'FunctionDefinition') continue;
    const parameters = node.getChild('ParamList');
    const body = node.getChild('Body');
    const state = new Map<string, Collection>();
    if (parameters) {
      const args = parts(parameters);
      for (let i = 1; i < args.length - 1; i++) {
        if (args[i].name !== 'AssignOp') continue;
        const value = args[i + 1];
        const previous = args[i - 1];
        const mutable = /^(Array|Dictionary|Set)(Expression|ComprehensionExpression)$/.test(value.name) ||
          ['list', 'dict', 'set'].some(name => call(value, name) !== undefined);
        if (!mutable) continue;
        report(value, 'PY001', 'Mutable default argument',
          'Python evaluates this default once when the function is defined. Calls that omit it can share changes to the same object.',
          'Use None as the default and create a fresh collection inside the function. Copy an explicitly supplied list if the caller should keep its original contents.',
          '', 'Call the function twice without a collection and check that the second call cannot see changes made by the first.');
        const variable = previous.name === 'TypeDef' ? args[i - 2] : previous;
        if (variable?.name === 'VariableName' && read(value).replace(/\s/g, '') === '[]') {
          state.set(read(variable), {state: 'maybe', canEmpty: true});
        }
      }
    }
    if (body) scopes.push({body, state});
  }

  function* inScope(node: Node): Generator<Node> {
    if (['FunctionDefinition','ClassDefinition','LambdaExpression'].includes(node.name)) return;
    yield node;
    for (const child of parts(node)) yield* inScope(child);
  }

  function inspectLoop(loop: Node): void {
    const nodes = parts(loop);
    const split = nodes.findIndex(child => child.name === 'in');
    const iterator = nodes[split + 1];
    const body = loop.getChild('Body');
    if (split < 0 || !iterator || !body) return;

    const enumerate = call(iterator, 'enumerate');
    const iterable = iterator.name === 'VariableName' ? iterator : enumerate?.[0];
    const bodyNodes = Array.from(inScope(body));
    if (iterable?.name === 'VariableName') {
      const name = read(iterable);
      const mutation = bodyNodes.find(node => {
        const match = method(node);
        return match?.[0] === name && removals.has(match[1]);
      });
      if (mutation && !bodyNodes.some(node => ['BreakStatement', 'ReturnStatement', 'RaiseStatement'].includes(node.name))) report(mutation, 'PY003', 'Collection modified during iteration',
        'Removing elements shifts later items left while the iterator advances. This can skip an element.',
        'Build a filtered list when keeping selected values. If you need to remove items from the original list, iterate over a copy of that list.',
        'Applies when the iterated object is a list and the removal path runs.',
        'Use two adjacent entries that should both be removed and check that neither remains.');
    }

    const bound = call(iterator, 'range');
    if (split !== 2 || nodes[1].name !== 'VariableName' || bound?.length !== 1 || bound[0].name !== 'BinaryExpression') return;
    const [left, operator, right] = parts(bound[0]);
    if (operator?.name !== 'ArithOp' || read(operator) !== '+' || !right) return;
    const sequence = read(right) === '1' ? lengthOf(left) : read(left) === '1' ? lengthOf(right) : undefined;
    if (!sequence) return;
    const index = read(nodes[1]);
    const access = bodyNodes.find(node => {
      if (node.name !== 'MemberExpression') return false;
      const [target, subscript] = parts(node);
      return target?.name === 'VariableName' && read(target) === sequence &&
        subscript?.name === 'Subscript' && parts(subscript).length === 3 && read(parts(subscript)[1]) === index;
    });
    // A loop with early exits or index/collection assignments needs deeper analysis.
    if (!access || bodyNodes.some(node => /^(Break|Continue|Return|Raise)Statement$/.test(node.name) ||
      (node.name === 'AssignStatement' && [index, sequence].includes(read(node.firstChild!))))) return;
    report(bound[0], 'PY004', 'Loop can index past the end',
      'range excludes its stop value. Adding 1 allows index len(' + sequence + '), which is out of bounds for a sequence of any length.',
      'Use range(len(' + sequence + ')) if you need indexes. If the loop simply totals the values, use sum(' + sequence + ').',
      'Applies if the loop reaches the final iteration with the indexed collection unchanged.',
      'Check an empty collection and a nonempty collection. The loop should never attempt to read the element at index len(' + sequence + ').');
  }

  function truthGuard(node: Node | undefined): {name: string; nonempty: boolean} | undefined {
    if (!node) return;
    if (node.name === 'VariableName') return {name: read(node), nonempty: true};
    const [first, operator, right] = parts(node);
    if (node.name === 'UnaryExpression' && first?.name === 'not' && operator?.name === 'VariableName') {
      return {name: read(operator), nonempty: false};
    }
    if (node.name !== 'BinaryExpression' || !operator || !right) return;
    const name = read(right) === '0' ? lengthOf(first) : read(first) === '0' ? lengthOf(right) : undefined;
    const op = read(operator);
    if (name && ['==', '!='].includes(op)) return {name, nonempty: op === '!='};
    if (name && ((read(right) === '0' && op === '>') || (read(first) === '0' && op === '<'))) return {name, nonempty: true};
  }

  function scanExpression(node: Node, state: Map<string, Collection>): void {
    if (['FunctionDefinition','ClassDefinition','LambdaExpression'].includes(node.name)) return;
    const nodes = parts(node);
    if (node.name === 'ConditionalExpression') {
      const [yes,,condition,,no] = nodes;
      const guard = truthGuard(condition);
      if (guard && yes && no) {
        scanExpression(yes, refine(state, guard.name, guard.nonempty));
        scanExpression(no, refine(state, guard.name, !guard.nonempty));
        return;
      }
    }
    if (node.name === 'BinaryExpression' && nodes.length === 3) {
      const [first, operator, right] = nodes;
      const op = read(operator);
      if (op === 'and' || op === 'or') {
        scanExpression(first, state);
        const guard = truthGuard(first);
        scanExpression(right, guard ? refine(state, guard.name, op === 'and' ? guard.nonempty : !guard.nonempty) : state);
        return;
      }
      const name = ['/', '//', '%'].includes(op) ? lengthOf(right) : undefined;
      const fact = name && state.get(name);
      if (fact && fact.state !== 'nonempty' && fact.canEmpty) {
        report(node, 'PY005', 'Division can use an empty collection',
          'If ' + name + ' is empty here, len(' + name + ') is zero and the operation raises ZeroDivisionError.',
          'Check for an empty collection before dividing. Return a documented fallback or raise a clear error.',
          '', 'Use input that leaves no items after filtering and check that the function handles the empty case.');
      }
    }
    for (const child of nodes) scanExpression(child, state);
  }

  function refine(state: Map<string, Collection>, name: string, nonempty: boolean) {
    const copy = new Map(state);
    copy.set(name, {state: nonempty ? 'nonempty' : 'empty', canEmpty: !nonempty});
    return copy;
  }

  function scanBody(body: Node, state: Map<string, Collection>): boolean {
    for (const statement of parts(body)) {
      const nodes = parts(statement);
      switch (statement.name) {
        case 'FunctionDefinition': case 'ClassDefinition': break;
        case 'ForStatement': case 'WhileStatement': {
          if (statement.name === 'ForStatement') inspectLoop(statement);
          const inner = statement.getChild('Body');
          if (!inner) break;
          const after = new Map(state);
          scanBody(inner, after);
          for (const [name, before] of state) {
            const next = after.get(name);
            if (!next) state.delete(name);
            else if (before !== next) state.set(name, {state: before.state === next.state ? next.state : 'maybe', canEmpty: before.canEmpty || next.canEmpty || before.state === 'empty' || next.state === 'empty'});
          }
          for (const node of inScope(inner)) {
            const change = method(node);
            if (change && removals.has(change[1])) state.set(change[0], {state: 'maybe', canEmpty: true});
          }
          break;
        }
        case 'IfStatement': {
          const guard = truthGuard(nodes[1]);
          const branches = nodes.filter(node => node.name === 'Body');
          const thenState = guard ? refine(state, guard.name, guard.nonempty) : new Map(state);
          const elseState = guard ? refine(state, guard.name, !guard.nonempty) : new Map(state);
          const trueExits = branches[0] && scanBody(branches[0], thenState);
          const falseExits = branches.length === 2 && nodes.some(node => node.name === 'else') && scanBody(branches[1], elseState);
          if (branches.length > 1 && nodes.some(node => node.name === 'elif')) {
            for (const branch of branches.slice(1)) scanBody(branch, new Map());
            state.clear();
            break;
          }
          if (trueExits && falseExits) return true;
          const outcome = trueExits ? elseState : falseExits ? thenState : undefined;
          if (outcome) {
            state.clear();
            for (const [name, fact] of outcome) state.set(name, fact);
          } else {
            for (const name of new Set([...state.keys(), ...thenState.keys(), ...elseState.keys()])) {
              const a = thenState.get(name);
              const b = elseState.get(name);
              if (!a || !b) state.delete(name);
              else state.set(name, {state: a.state === b.state ? a.state : 'maybe', canEmpty: a.canEmpty || b.canEmpty || a.state === 'empty' || b.state === 'empty'});
            }
          }
          break;
        }
        case 'AssignStatement': {
          scanExpression(statement, state);
          const [target, op, value] = nodes;
          if (target?.name !== 'VariableName' || op?.name !== 'AssignOp' || !value || nodes.length !== 3) {
            state.clear();
            break;
          }
          const name = read(target);
          const arr = value.name === 'ArrayExpression';
          if (arr) state.set(name, parts(value).length > 2 ? {state: 'nonempty', canEmpty: false} : {state: 'empty', canEmpty: true});
          else if (value.name === 'ArrayComprehensionExpression' || call(value, 'list')) state.set(name, {state: 'maybe', canEmpty: true});
          else state.delete(name);
          break;
        }
        case 'ExpressionStatement': {
          scanExpression(statement, state);
          const change = nodes[0] && method(nodes[0]);
          if (!change) break;
          const [name, action] = change;
          if (action === 'append' || action === 'insert') state.set(name, {state: 'nonempty', canEmpty: false});
          else if (removals.has(action)) state.set(name, {state: action === 'clear' ? 'empty' : 'maybe', canEmpty: true});
          break;
        }
        case 'ReturnStatement': case 'RaiseStatement':
          scanExpression(statement, state);
          return true;
        default:
          scanExpression(statement, state);
          if (statement.getChild('Body')) state.clear();
      }
    }
    return false;
  }

  for (const {body, state} of scopes) scanBody(body, state);
  return [...output.values()].sort((a, b) => a.start_line - b.start_line);
}
