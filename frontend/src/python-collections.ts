import type { parser } from '@lezer/python';

type Node = ReturnType<typeof parser.parse>['topNode'];

type Kind = 'list' | 'dict' | 'set';
type Binding = { kind?: Kind; field?: string; classDefault?: Node };
type State = { bindings: Map<string, Binding>; writes: Map<Binding, Node>; ownFields: Set<string> };
type ActiveLoop = { binding: Binding; body: Node; kind: 'dict' | 'set' };
type Syntax = {
  read: (node: Node) => string;
  parts: (node: Node) => Node[];
  descendants: (node: Node) => Iterable<Node>;
  hasError: (node: Node) => boolean;
  report: (node: Node, rule: string, title: string, explanation: string, fix: string, assumptions?: string, verification?: string) => void;
};

const mutators: Record<Kind, Set<string>> = {
  dict: new Set(['clear', 'pop', 'popitem', 'setdefault', 'update']),
  list: new Set(['append', 'clear', 'extend', 'insert', 'pop', 'remove', 'reverse', 'sort']),
  set: new Set(['add', 'clear', 'difference_update', 'discard', 'intersection_update', 'pop', 'remove', 'symmetric_difference_update', 'update']),
};
const removalMethods = new Set(['clear', 'discard', 'pop', 'popitem', 'remove']);

function clone(state: State): State {
  return { bindings: new Map(state.bindings), writes: new Map(state.writes), ownFields: new Set(state.ownFields) };
}

function merge(state: State, paths: State[]) {
  const first = paths[0];
  state.bindings = new Map([...first.bindings].filter(([name, value]) =>
    paths.every(path => path.bindings.get(name) === value)));
  state.ownFields = new Set([...first.ownFields].filter(name => paths.every(path => path.ownFields.has(name))));
  state.writes = new Map(paths.flatMap(path => [...path.writes]));
}

/** Track collection identity within each scope without executing submitted code. */
export function inspectPythonCollections(root: Node, { read, parts, descendants, hasError, report }: Syntax, invalidFields: Set<number>) {
  function member(node: Node | undefined): {object: Node; name: string} | undefined {
    if (node?.name !== 'MemberExpression') return;
    const [object, dot, property] = parts(node);
    if (object && dot?.name === '.' && property?.name === 'PropertyName') return {object, name: read(property)};
  }

  function subscript(node: Node | undefined) {
    if (node?.name !== 'MemberExpression') return;
    const [object, index] = parts(node);
    if (index?.name === 'Subscript') return object;
  }

  function callMethod(node: Node | undefined) {
    return node?.name === 'CallExpression' ? member(parts(node)[0]) : undefined;
  }

  function assignment(node: Node) {
    if (node.name !== 'AssignStatement') return;
    const [target, ...rest] = parts(node);
    const annotation = rest[0]?.name === 'TypeDef' ? rest.shift() : undefined;
    const [operator, value] = rest;
    if (operator?.name === 'AssignOp' && value && rest.length === 2 && read(operator) === '=') {
      return {target, annotation, value};
    }
  }

  function collection(node: Node): Kind | undefined {
    if (/^Array(?:Comprehension)?Expression$/.test(node.name)) return 'list';
    if (/^Dictionary(?:Comprehension)?Expression$/.test(node.name)) return 'dict';
    if (/^Set(?:Comprehension)?Expression$/.test(node.name)) return 'set';
    if (node.name === 'CallExpression' && node.firstChild?.name === 'VariableName') {
      const name = read(node.firstChild);
      if (name === 'list' || name === 'dict' || name === 'set') return name;
    }
  }

  function classMethods(body: Node): Node[] {
    return parts(body).flatMap(statement => {
      if (statement.name === 'FunctionDefinition') return [statement];
      if (statement.name !== 'DecoratedStatement') return [];
      const decorators = statement.getChildren('Decorator');
      if (decorators.some(node => /(?:^|\.)(?:staticmethod|classmethod)$/.test(read(node).trim().slice(1)))) return [];
      const method = statement.getChild('FunctionDefinition');
      return method ? [method] : [];
    });
  }

  const instanceMethods = new Set<number>();

  function review(body: Node, receiver?: string, fields = new Map<string, Binding>(), initialized = new Map<string, Binding>()) {
    const state: State = {bindings: new Map(), writes: new Map(), ownFields: new Set(initialized.keys())};
    const originals = new Map(initialized);
    const attributes = new WeakMap<Binding, Map<string, Binding>>();

    const fieldName = (node: Node | undefined) => {
      const attribute = member(node);
      if (receiver && attribute?.object.name === 'VariableName' && read(attribute.object) === receiver) return attribute.name;
    };

    function reference(node: Node | undefined, flow: State): Binding | undefined {
      if (!node) return;
      if (node.name === 'VariableName') {
        const name = read(node);
        if (!flow.bindings.has(name)) flow.bindings.set(name, {});
        return flow.bindings.get(name);
      }
      if (node.name === 'ParenthesizedExpression') return reference(parts(node)[1], flow);
      const field = fieldName(node);
      if (field !== undefined) {
        if (!originals.has(field)) originals.set(field, {field});
        return flow.bindings.get('.' + field) ?? (flow.ownFields.has(field) || !fields.has(field)
          ? originals.get(field) : fields.get(field));
      }
      // A qualified reference also lets a loop recognize the same attribute on an ordinary object.
      const attribute = member(node);
      if (attribute?.object.name === 'VariableName') {
        const owner = reference(attribute.object, flow)!;
        let members = attributes.get(owner);
        if (!members) {
          members = new Map();
          attributes.set(owner, members);
        }
        if (!members.has(attribute.name)) members.set(attribute.name, {});
        return flow.bindings.get(read(attribute.object) + '.' + attribute.name) ?? members.get(attribute.name);
      }
    }

    function bind(node: Node, value: Binding | undefined, flow: State) {
      const field = fieldName(node);
      if (field !== undefined) {
        flow.ownFields.add(field);
        flow.bindings.set('.' + field, value ?? {field});
      } else if (node.name === 'VariableName') {
        const name = read(node);
        for (const key of flow.bindings.keys()) if (key.startsWith(name + '.')) flow.bindings.delete(key);
        if (value) flow.bindings.set(name, value);
        else flow.bindings.delete(name);
      } else {
        const attribute = member(node);
        if (attribute?.object.name === 'VariableName') {
          flow.bindings.set(read(attribute.object) + '.' + attribute.name, value ?? {});
        }
      }
    }

    function exitsAfter(statement: Node, loop: ActiveLoop) {
      // A deletion followed by an unconditional break can safely exit the loop before advancing the iterator.
      for (let current: Node | null = statement; current && current.from !== loop.body.from; current = current.parent) {
        let next = current.nextSibling;
        while (next?.name === 'Comment' || next?.name === ';') next = next.nextSibling;
        if (!next) continue;
        if (next.name === 'ReturnStatement' || next.name === 'RaiseStatement') return true;
        if (next.name === 'BreakStatement') {
          for (let scope = next.parent; scope; scope = scope.parent) {
            if (scope.from === loop.body.from && scope.name === 'Body') return true;
            if (scope.name === 'ForStatement' || scope.name === 'WhileStatement') return false;
          }
        }
        return false;
      }
      return false;
    }

    function mutation(target: Node, statement: Node, flow: State, loops: ActiveLoop[], changesSize: boolean) {
      const binding = reference(target, flow);
      if (!binding) return;
      if (binding.classDefault) {
        report(binding.classDefault, 'PY008', 'Mutable class attribute shared by instances',
          'Instances that use this class attribute share a single mutable object. A method modifies it in place, so one instance can change what another sees.',
          'Create the collection on each instance in __init__. For intentional shared state, declare it explicitly as ClassVar.',
          '', 'Create two instances, change the collection through the first, and check that the second is unaffected.');
      }
      if (binding.field && target.name === 'VariableName') flow.writes.set(binding, statement);
      const active = changesSize && loops.find(loop => loop.binding === binding && !exitsAfter(statement, loop));
      if (active) {
        const kind = active.kind === 'dict' ? 'dictionary' : 'set';
        report(statement, 'PY009', 'Collection can change size during iteration',
          'This loop uses a live ' + kind + ' iterator. Changing the collection size can raise RuntimeError when the loop advances.',
          'Iterate over a snapshot, such as list(collection.items()) for a dictionary items view, or collect keys and remove them after the loop.',
          '', 'Use an input that reaches the mutation and make sure the entire loop completes.');
      }
    }

    function scan(body: Node, flow: State, loops: ActiveLoop[] = []): boolean {
      for (const statement of parts(body)) {
        if (hasError(statement)) {
          flow.bindings.clear();
          flow.writes.clear();
          continue;
        }
        const nodes = parts(statement);
        const assigned = assignment(statement);
        if (assigned) {
          const object = subscript(assigned.target);
          if (object) mutation(object, statement, flow, loops, false);
          else {
            const kind = collection(assigned.value);
            const field = fieldName(assigned.target);
            const value = reference(assigned.value, flow);
            bind(assigned.target, field !== undefined ? {kind: kind ?? value?.kind, field} : value ?? {kind}, flow);
          }
          continue;
        }
        switch (statement.name) {
          case 'DeleteStatement':
            for (const target of nodes.slice(1)) {
              const object = subscript(target);
              const field = fieldName(target);
              if (object) mutation(object, statement, flow, loops, true);
              else if (field !== undefined) {
                flow.ownFields.delete(field);
                flow.bindings.delete('.' + field);
              }
              else if (target.name === 'VariableName') bind(target, undefined, flow);
            }
            break;
          case 'UpdateStatement': {
            const object = subscript(nodes[0]);
            if (object) mutation(object, statement, flow, loops, false);
            else if (nodes[0]?.name === 'VariableName' || member(nodes[0])) {
              const kind = reference(nodes[0], flow)?.kind;
              if (kind) mutation(nodes[0], statement, flow, loops, kind === 'set');
              else bind(nodes[0], undefined, flow);
            }
            break;
          }
          case 'ExpressionStatement': {
            const call = callMethod(nodes[0]);
            const kind = call && reference(call.object, flow)?.kind;
            if (call && (kind ? mutators[kind].has(call.name) : Object.values(mutators).some(names => names.has(call.name)))) {
              mutation(call.object, statement, flow, loops, removalMethods.has(call.name) || kind === 'set');
            }
            break;
          }
          case 'ForStatement': case 'WhileStatement': {
            const inner = statement.getChild('Body');
            if (!inner) break;
            const next = clone(flow);
            const split = nodes.findIndex(node => node.name === 'in');
            const iter = split >= 0 ? nodes[split + 1] : undefined;
            const view = callMethod(iter);
            const dictionaryView = view && ['items', 'keys', 'values'].includes(view.name);
            const binding = reference(dictionaryView ? view.object : iter, flow);
            const kind = dictionaryView ? 'dict' : binding?.kind;
            const active = binding && (kind === 'dict' || kind === 'set') ? [...loops, {binding, body: inner, kind}] : loops;
            for (const target of nodes.slice(1, Math.max(split, 1))) {
              for (const name of descendants(target)) if (name.name === 'VariableName') bind(name, undefined, next);
            }
            scan(inner, next, active);
            const tail = nodes.findIndex(node => node.name === 'else');
            if (tail >= 0 && nodes[tail + 1]?.name === 'Body') {
              const otherwise = clone(next);
              scan(nodes[tail + 1], otherwise, loops);
              merge(next, [clone(next), otherwise]);
            }
            merge(flow, [clone(flow), next]);
            break;
          }
          case 'IfStatement': {
            const branches = [];
            for (const branch of nodes.filter(node => node.name === 'Body')) {
              const next = clone(flow);
              if (!scan(branch, next, loops)) branches.push(next);
            }
            if (!nodes.some(node => node.name === 'else')) branches.push(clone(flow));
            if (!branches.length) return true;
            merge(flow, branches);
            break;
          }
          case 'StatementGroup':
            if (scan(statement, flow, loops)) return true;
            break;
          case 'ReturnStatement': {
            const result = nodes[1];
            const value = reference(result, flow);
            const write = value && flow.writes.get(value);
            if (write && value?.field && flow.bindings.get('.' + value.field) !== undefined &&
              flow.bindings.get('.' + value.field) !== value) return true;
            if (write) report(write, 'PY010', 'Returned alias also modifies instance state',
              'The local variable and the instance attribute reference the same object. Editing the local variable also edits the instance collection.',
              'Make a copy before editing the returned collection. Use a deep copy if nested mutable values also need to be independent.',
              'Review this when the returned object is meant to be a snapshot.',
              'Save the instance collection, call the method, and confirm the original contents did not change.');
            return true;
          }
          case 'RaiseStatement': case 'BreakStatement': case 'ContinueStatement':
            return true;
          case 'FunctionDefinition': case 'ClassDefinition': case 'DecoratedStatement':
            break;
          default:
            if (statement.getChild('Body')) {
              // Try, match and other paths need their own joins. Continue within them without inherited facts.
              for (const nested of statement.getChildren('Body')) {
                scan(nested, {bindings: new Map(), writes: new Map(), ownFields: new Set()}, []);
              }
              flow.bindings.clear();
              flow.writes.clear();
            }
        }
      }
      return false;
    }

    scan(body, state);
    return new Map([...state.ownFields].map(name => [name, state.bindings.get('.' + name) ?? {field: name}]));
  }

  for (const node of descendants(root)) {
    if (node.name !== 'ClassDefinition') continue;
    const body = node.getChild('Body');
    if (!body) continue;
    const fields = new Map<string, Binding>();
    for (const statement of parts(body)) {
      const entry = assignment(statement);
      if (!entry || hasError(statement) || entry.target.name !== 'VariableName') continue;
      const name = read(entry.target);
      const kind = collection(entry.value);
      if (kind && !invalidFields.has(statement.from) && !(entry.annotation && /\bClassVar\b/.test(read(entry.annotation)))) {
        fields.set(name, {kind, field: name, classDefault: statement});
      } else fields.delete(name);
    }
    let initialized = new Map<string, Binding>();
    const isInitializer = (method: Node) => {
      const name = method.getChild('VariableName');
      return name !== null && read(name) === '__init__';
    };
    const methods = classMethods(body).sort((a, b) => Number(isInitializer(b)) - Number(isInitializer(a)));
    for (const method of methods) {
      const name = method.getChild('VariableName');
      const parameters = method.getChild('ParamList');
      const receiver = parameters && parts(parameters)[1];
      const inner = method.getChild('Body');
      if (!name || !inner || receiver?.name !== 'VariableName') continue;
      const owned = review(inner, read(receiver), fields, initialized);
      instanceMethods.add(method.from);
      // An explicit early exit can bypass assignments, so avoid assuming fields were initialized.
      if (isInitializer(method) && !Array.from(descendants(inner)).some(child =>
        child.name === 'ReturnStatement' || child.name === 'RaiseStatement')) initialized = owned;
    }
  }
  review(root);
  for (const node of descendants(root)) {
    if (node.name === 'FunctionDefinition' && !instanceMethods.has(node.from)) {
      const body = node.getChild('Body');
      if (body) review(body);
    }
  }
}
