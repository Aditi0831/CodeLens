import { parser } from '@lezer/python';
import { inspectPythonBehavior } from './python-behavior';
import { inspectPythonCollections } from './python-collections';
import type { Finding } from './types';

type Node = NonNullable<ReturnType<typeof parser.parse>['topNode']>;
type Collection = { state: 'empty' | 'nonempty' | 'maybe'; canEmpty: boolean };
type ValueKind = 'number' | 'text' | 'bytes';
type Fact = Collection | ValueKind;
type Facts = Map<string, Fact>;

function isCollection(value: Fact | undefined): value is Collection {
  return typeof value === 'object';
}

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

export function checkPython(original: string, path: string): Finding[] {
  let source = original;
  let root = parser.parse(source).topNode;
  const read = (node: Node) => source.slice(node.from, node.to);
  const parts = (node: Node) => children(node).filter(child => child.name !== 'Comment');
  const lines = original.split('\n');
  const lineOffsets = (text: string) => {
    const offsets = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') offsets.push(i + 1);
    return offsets;
  };
  let offsets = lineOffsets(source);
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
  const report = (node: Pick<Node, 'from'>, rule: string, title: string, explanation: string, fix: string, assumptions = '', verification = '',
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

  const comparisonRepairs: number[] = [];
  const comparisonLines = new Set<number>();
  for (const node of descendants(root)) {
    if (!node.type.isError || read(node) !== '=') continue;
    let parent = node.parent;
    while (parent?.name === 'ParenthesizedExpression') parent = parent.parent;
    if (parent?.name !== 'IfStatement' && parent?.name !== 'WhileStatement') continue;
    comparisonRepairs.push(node.from);
    comparisonLines.add(lineAt(node.from));
    report(node, 'PY006', 'Assignment in a condition',
      'Python does not allow plain assignment (=) inside a condition.',
      'Use == to compare the values. To assign a value, put the assignment on a separate line.',
      '', 'Run a Python syntax check after editing the condition.', 'bug', 'high');
  }

  if (comparisonRepairs.length) {
    // Repair only this recognized token in the analysis copy. Findings still quote the original source.
    let start = 0;
    source = comparisonRepairs.map(position => {
      const chunk = original.slice(start, position + 1);
      start = position + 1;
      return chunk + '=';
    }).join('') + original.slice(start);
    offsets = lineOffsets(source);
    root = parser.parse(source).topNode;
  }

  const damaged = new Set<string>();
  const nodeKey = (node: Node) => node.type.id + ':' + node.from + ':' + node.to;
  const hasError = (node: Node) => damaged.has(nodeKey(node));
  for (const node of descendants(root)) {
    if (!node.type.isError) continue;
    let line = lineAt(node.from);
    while (line > 1 && !lines[line - 1].trim()) line--;
    if (!comparisonLines.has(line) && !output.has('PY006-' + line)) {
      report({from: offsets[line - 1]}, 'PY006', 'Python syntax error',
        'Python syntax could not be parsed here. This can affect analysis of surrounding statements.',
        'Check the highlighted line and the statement immediately before it, then run the review again.',
        '', 'Run a Python syntax check after editing.', 'bug', 'high');
    }
    for (let parent: Node | null = node; parent && !hasError(parent); parent = parent.parent) {
      damaged.add(nodeKey(parent));
    }
  }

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

  function ungroup(node: Node): Node {
    while (node.name === 'ParenthesizedExpression' && parts(node).length === 3) node = parts(node)[1];
    return node;
  }

  function mutableDefault(node: Node): boolean {
    const value = ungroup(node);
    return /^(Array|Dictionary|Set)(Expression|ComprehensionExpression)$/.test(value.name) ||
      ['list', 'dict', 'set'].some(name => call(value, name) !== undefined);
  }

  function literalText(node: Node): {value: string; bytes: boolean} | undefined {
    if (node.name === 'ContinuedString') {
      const pieces = parts(node).map(literalText);
      const first = pieces[0];
      if (!first || !pieces.every(piece => piece?.bytes === first.bytes)) return;
      return {value: pieces.map(piece => piece?.value).join(''), bytes: first.bytes};
    }
    if (node.name !== 'String') return;
    const text = /^([rub]*?)("""|'''|"|')([\s\S]*)\2$/i.exec(read(node));
    if (!text) return;
    const bytes = /b/i.test(text[1]);
    if (/r/i.test(text[1])) return {value: text[3], bytes};
    const escapes: Record<string, string> = {n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b', f: '\f', v: '\v'};
    const unicodeEscape = (escape: string) => /^u[\da-fA-F]{4}$|^U[\da-fA-F]{8}$/.test(escape);
    if (!bytes && /\\(?:N|u(?![\da-fA-F]{4})|U(?![\da-fA-F]{8}))/.test(text[3])) return;
    if (/\\x(?![\da-fA-F]{2})/.test(text[3])) return;
    let invalid = false;
    const value = text[3].replace(/\\(\n|x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0-7]{1,3}|.)/g, (match, escape: string) => {
      if (escape === '\n') return '';
      if (escape.startsWith('x')) return String.fromCodePoint(parseInt(escape.slice(1), 16));
      if (!bytes && unicodeEscape(escape)) {
        const point = parseInt(escape.slice(1), 16);
        if (point <= 0x10ffff) return String.fromCodePoint(point);
        invalid = true;
        return '';
      }
      if (/^[0-7]+$/.test(escape)) {
        const codepoint = parseInt(escape, 8);
        return String.fromCodePoint(bytes ? codepoint % 256 : codepoint);
      }
      return escapes[escape] ?? (['"', "'", '\\'].includes(escape) ? escape : match);
    });
    if (!invalid) return {value, bytes};
  }

  function inspectDictionary(node: Node) {
    const entries = parts(node);
    const seen = new Set<string>();
    for (let i = 1; i + 1 < entries.length; i++) {
      if (entries[i + 1].name !== ':') continue;
      const key = ungroup(entries[i]);
      const text = literalText(key);
      let number = constantInteger(key);
      if (key.name === 'Boolean') number = read(key) === 'True' ? 1n : 0n;
      const signedNumber = /^[+-]?(?:\d[\d_]*(?:\.[\d_]*)?|\.[\d_]+)(?:e[+-]?[\d_]+)?$/i;
      const spelling = read(key).replace(/\s/g, '');
      if (number === undefined && ['Number', 'UnaryExpression'].includes(key.name) && signedNumber.test(spelling)) {
        const numeric = Number(spelling.replaceAll('_', ''));
        if (Number.isFinite(numeric) && Number.isInteger(numeric)) number = BigInt(numeric);
      }
      const identity = text ? (text.bytes ? 'bytes:' : 'text:') + text.value :
        number !== undefined ? 'integer:' + number : undefined;
      if (identity === undefined) continue;
      if (seen.has(identity)) {
        report(key, 'PY014', 'Duplicate dictionary key',
          'This key is already in the literal. The later entry replaces the earlier value.',
          'Keep one entry for this key or give the values distinct keys.');
      }
      seen.add(identity);
    }
  }

  function inspectNextMethod(node: Node) {
    const name = node.getChild('VariableName');
    const body = node.getChild('Body');
    const owner = node.parent?.name === 'DecoratedStatement' ? node.parent.parent : node.parent;
    if (!name || read(name) !== '__next__' || !body || owner?.parent?.name !== 'ClassDefinition') return;
    for (const statement of inScope(body)) {
      if (statement.name !== 'TryStatement' || hasError(statement)) continue;
      const clauses = parts(statement);
      for (let i = 0; i + 2 < clauses.length; i++) {
        if (clauses[i].name !== 'except' || read(clauses[i + 1]) !== 'StopIteration') continue;
        const handler = clauses.slice(i + 2).find(part => part.name === 'Body');
        if (!handler) continue;
        const raised = parts(handler).find(part => part.name === 'RaiseStatement');
        const exception = raised && parts(raised)[1];
        if (raised && call(exception, 'EOFError') !== undefined) report(raised, 'PY016', 'Iterator raises EOFError at exhaustion',
          'An iterator signals exhaustion with StopIteration. Replacing it with EOFError can make a for loop fail at the end of iteration.',
          'Let StopIteration propagate from __next__. If a caller needs EOFError, translate the exception at that call site.');
      }
    }
  }

  const removals = new Set(['remove', 'pop', 'clear']);
  const scopes: Array<{ body: Node; state: Facts }> = [{body: root, state: new Map()}];
  for (const node of descendants(root)) {
    if (node.name === 'DictionaryExpression' && !hasError(node)) inspectDictionary(node);
    if (node.name === 'TryStatement' && !hasError(node)) {
      const clauses = parts(node);
      for (const [index, clause] of clauses.entries()) {
        if (clause.name !== 'except' || !clauses[index + 1]) continue;
        const caught = ungroup(clauses[index + 1]);
        if (caught.name === 'BinaryExpression' && ['and', 'or'].includes(parts(caught)[1]?.name)) {
          report(clause, 'PY013', 'Boolean expression selects a single exception type',
            'Python evaluates the boolean expression before matching exceptions, so it selects one operand instead of catching both types.',
            'Put the exception types in a tuple, such as except (ValueError, TypeError).');
        }
        if (caught.name !== 'Body') continue;
        report(clause, 'PY002', 'Bare exception handler',
          'A bare except also catches KeyboardInterrupt and SystemExit.',
          'Catch the specific exceptions this handler can recover from.', '', '', 'maintainability', 'low');
      }
    }
    if (node.name !== 'FunctionDefinition') continue;
    inspectNextMethod(node);
    const parameters = node.getChild('ParamList');
    const body = node.getChild('Body');
    const state: Facts = new Map();
    if (parameters && !hasError(parameters)) {
      const args = parts(parameters);
      for (let i = 1; i < args.length - 1; i++) {
        if (args[i].name !== 'AssignOp') continue;
        const value = args[i + 1];
        const previous = args[i - 1];
        if (!mutableDefault(value)) continue;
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

  function valueKind(node: Node | undefined, state: Facts, depth = 0): ValueKind | undefined {
    if (!node || depth === 16) return;
    if (node.name === 'Number') return 'number';
    if (node.name === 'String') return /^(?:br?|rb)['"]/i.test(read(node)) ? 'bytes' : 'text';
    if (node.name === 'FormatString') return 'text';
    if (node.name === 'ContinuedString') return valueKind(node.firstChild ?? undefined, state, depth + 1);
    if (node.name === 'VariableName') {
      const value = state.get(read(node));
      return typeof value === 'string' ? value : undefined;
    }
    if (lengthOf(node) || ['int', 'float'].some(name => call(node, name) !== undefined)) return 'number';
    if (call(node, 'str')) return 'text';
    const [first, operator, right] = parts(node);
    if (node.name === 'ParenthesizedExpression') return valueKind(operator, state, depth + 1);
    if (node.name === 'UnaryExpression' && first && ['+', '-', '~'].includes(read(first)) &&
        valueKind(operator, state, depth + 1) === 'number') return 'number';
    if (node.name !== 'BinaryExpression' || operator?.name !== 'ArithOp') return;
    const leftKind = valueKind(first, state, depth + 1);
    const rightKind = valueKind(right, state, depth + 1);
    if (leftKind === 'number' && rightKind === 'number') return 'number';
    if (read(operator) === '+' && leftKind === 'text' && rightKind === 'text') return 'text';
  }

  function scanExpression(node: Node, state: Facts): void {
    if (['FunctionDefinition','ClassDefinition','LambdaExpression'].includes(node.name)) return;
    // An assignment expression can change a binding even inside another expression.
    if (node.name === 'NamedExpression') {
      const [target] = parts(node);
      if (target?.name === 'VariableName') state.delete(read(target));
      return;
    }
    const nodes = parts(node);
    if (node.name === 'BinaryExpression' && nodes[1]?.name === 'is') {
      const right = nodes[nodes[2]?.name === 'not' ? 3 : 2];
      const literal = (operand: Node) => {
        const value = ungroup(operand);
        const [op, numeric] = value.name === 'UnaryExpression' ? parts(value) : [];
        return ['Number', 'String', 'ContinuedString'].includes(value.name) ||
          Boolean(op && ['+', '-'].includes(read(op)) && numeric?.name === 'Number');
      };
      if (right && (literal(nodes[0]) || literal(right))) report(nodes[1], 'PY015', 'Value compared by identity',
        'is checks whether two operands are the same object. Equal numeric or string values can be different objects.',
        'Use == or != to compare values. Keep is for intentional identity checks such as is None.');
    }
    if (node.name === 'MemberExpression') {
      const [receiver, subscript] = nodes;
      const indexParts = subscript?.name === 'Subscript' ? parts(subscript) : [];
      const index = indexParts.length === 3 ? constantInteger(indexParts[1]) : undefined;
      if (receiver && index !== undefined) {
        const target = ungroup(receiver);
        const entries = parts(target).slice(1, -1);
        const text = literalText(target);
        const length = text ? [...text.value].length :
          ['ArrayExpression', 'TupleExpression'].includes(target.name) && !entries.some(entry => entry.name === '*') ?
            entries.filter(entry => entry.name !== ',').length : undefined;
        if (length !== undefined && (index >= length || index < -length)) report(node, 'PY012', 'Index outside a literal sequence',
          'This sequence has ' + length + ' elements. Accessing it at index ' + index + ' raises IndexError.',
          'Use a valid index or check the sequence length before accessing an element.');
      }
    }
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
      const divides = ['/', '//', '%'].includes(op);
      const name = divides ? lengthOf(right) : undefined;
      const fact = name && state.get(name);
      if (fact && isCollection(fact) && fact.state !== 'nonempty' && fact.canEmpty) {
        report(node, 'PY005', 'Division can use an empty collection',
          'If ' + name + ' is empty here, len(' + name + ') is zero and the operation raises ZeroDivisionError.',
          'Check for an empty collection before dividing. Return a documented fallback or raise a clear error.',
          '', 'Test input where the collection is empty and check that the function handles it.');
      }
      if (divides) inspectDivisor(node, first, right, state);
      if (op === '+') {
        const leftKind = valueKind(first, state);
        const rightKind = valueKind(right, state);
        if ((leftKind === 'number' && rightKind === 'text') || (leftKind === 'text' && rightKind === 'number')) {
          report(node, 'PY007', 'String and number joined with +',
            'Adding a string and a numeric value raises TypeError in Python.',
            'Use an f-string or convert the numeric operand to text with str().',
            'Applies when the operands have the inferred types and any earlier errors are fixed.',
            'Run the expression with numeric input and check the formatted result.');
        }
      }
    }
    for (const child of nodes) scanExpression(child, state);
  }

  function numberLiteral(node: Node): number | undefined {
    let sign = 1;
    while (node.name === 'ParenthesizedExpression' || node.name === 'UnaryExpression') {
      const [first, inner, last] = parts(node);
      if (!inner || (node.name === 'ParenthesizedExpression' ? last?.name !== ')' :
        !first || !['+', '-'].includes(read(first)))) return;
      if (first && read(first) === '-') sign *= -1;
      node = inner;
    }
    if (node.name !== 'Number') return;
    const raw = read(node).replaceAll('_', '');
    const value = Number(raw.replace(/j$/i, ''));
    return Number.isNaN(value) ? undefined : sign * value;
  }

  function inspectDivisor(expression: Node, left: Node, right: Node, state: Facts) {
    const kind = valueKind(left, state);
    if (kind === 'text' || kind === 'bytes' || (numberLiteral(right) !== 0 && constantInteger(right) !== 0n)) return;
    report(expression, 'PY011', 'Literal zero divisor',
      'With compatible numeric operands, this operation raises ZeroDivisionError because the divisor is zero.',
      'Use the intended nonzero divisor or handle the zero case before performing the operation.');
  }

  function constantInteger(node: Node, depth = 0): bigint | undefined {
    if (depth >= 12) return;
    node = ungroup(node);
    if (node.name === 'Number') {
      const raw = read(node).replaceAll('_', '');
      if (raw.length <= 128 && /^(?:\d+|0x[\da-f]+|0o[0-7]+|0b[01]+)$/i.test(raw)) return BigInt(raw);
      return;
    }
    if (node.name === 'UnaryExpression') {
      const [op, operand] = parts(node);
      if (!op || !operand || !['+', '-'].includes(read(op))) return;
      const value = constantInteger(operand, depth + 1);
      return value === undefined ? undefined : read(op) === '-' ? -value : value;
    }
    if (node.name !== 'BinaryExpression') return;
    const [left, op, right] = parts(node);
    if (!left || !op || !right || !['+', '-', '*', '//', '%', '^', '&', '|', '<<', '>>'].includes(read(op))) return;
    const a = constantInteger(left, depth + 1);
    const b = constantInteger(right, depth + 1);
    if (a === undefined || b === undefined || a.toString().length > 128 || b.toString().length > 128) return;
    switch (read(op)) {
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '^': return a ^ b;
      case '&': return a & b;
      case '|': return a | b;
      case '<<': return b >= 0n && b <= 128n ? a << b : undefined;
      case '>>': return b >= 0n && b <= 128n ? a >> b : undefined;
      case '//': case '%': {
        if (b === 0n) return;
        const remainder = a % b;
        const adjust = remainder !== 0n && (a < 0n) !== (b < 0n);
        return read(op) === '//' ? a / b - (adjust ? 1n : 0n) : remainder + (adjust ? b : 0n);
      }
    }
  }

  function refine(state: Facts, name: string, nonempty: boolean) {
    const copy = new Map(state);
    if (isCollection(copy.get(name)) || !copy.has(name)) {
      copy.set(name, {state: nonempty ? 'nonempty' : 'empty', canEmpty: !nonempty});
    }
    return copy;
  }

  function mergeFacts(state: Facts, branches: Facts[]) {
    state.clear();
    for (const [name, first] of branches[0]) {
      const rest = branches.slice(1).map(branch => branch.get(name));
      if (rest.every(value => value === first)) {
        state.set(name, first);
      } else if (isCollection(first) && rest.every(isCollection)) {
        const collections = [first, ...rest];
        state.set(name, {
          state: collections.every(value => value.state === first.state) ? first.state : 'maybe',
          canEmpty: collections.some(value => value.canEmpty || value.state === 'empty'),
        });
      }
    }
  }

  function scanBody(body: Node, state: Facts): boolean {
    for (const statement of parts(body)) {
      if (hasError(statement)) {
        state.clear();
        continue;
      }
      const nodes = parts(statement);
      switch (statement.name) {
        case 'FunctionDefinition': case 'ClassDefinition': break;
        case 'ImportStatement': case 'DeleteStatement':
          for (const name of descendants(statement)) {
            if (name.name === 'VariableName') state.delete(read(name));
          }
          break;
        case 'StatementGroup':
          if (scanBody(statement, state)) return true;
          break;
        case 'ForStatement': case 'WhileStatement': {
          if (statement.name === 'ForStatement') inspectLoop(statement);
          const inner = statement.getChild('Body');
          if (!inner) break;
          const after = new Map(state);
          if (statement.name === 'WhileStatement') {
            scanExpression(nodes[1], state);
            scanExpression(nodes[1], after);
          } else {
            for (const target of nodes.slice(1, nodes.findIndex(node => node.name === 'in'))) {
              for (const name of descendants(target)) {
                if (name.name === 'VariableName') after.delete(read(name));
              }
            }
          }
          scanBody(inner, after);
          mergeFacts(state, [new Map(state), after]);
          for (const node of inScope(inner)) {
            const change = method(node);
            if (change && removals.has(change[1])) state.set(change[0], {state: 'maybe', canEmpty: true});
          }
          break;
        }
        case 'IfStatement': {
          const continuing: Facts[] = [];
          let remaining = new Map(state);
          for (let i = 0; i < nodes.length; ) {
            const keyword = nodes[i++];
            const condition = keyword.name === 'else' ? undefined : nodes[i++];
            const branch = nodes[i++];
            if (branch?.name !== 'Body') break;
            if (condition) scanExpression(condition, remaining);
            const guard = truthGuard(condition);
            const branchState = guard ? refine(remaining, guard.name, guard.nonempty) : new Map(remaining);
            if (!scanBody(branch, branchState)) continuing.push(branchState);
            if (condition && guard) remaining = refine(remaining, guard.name, !guard.nonempty);
          }
          if (!nodes.some(node => node.name === 'else')) continuing.push(remaining);
          if (!continuing.length) return true;
          mergeFacts(state, continuing);
          break;
        }
        case 'AssignStatement': {
          scanExpression(statement, state);
          const [target, ...assignment] = nodes;
          if (assignment[0]?.name === 'TypeDef') assignment.shift();
          const [op, value] = assignment;
          if (target?.name !== 'VariableName' || op?.name !== 'AssignOp' || !value || assignment.length !== 2) {
            state.clear();
            break;
          }
          const name = read(target);
          const arr = value.name === 'ArrayExpression';
          if (arr) state.set(name, parts(value).length > 2 ? {state: 'nonempty', canEmpty: false} : {state: 'empty', canEmpty: true});
          else if (value.name === 'ArrayComprehensionExpression' || call(value, 'list')) state.set(name, {state: 'maybe', canEmpty: true});
          else {
            const kind = valueKind(value, state);
            if (kind) state.set(name, kind);
            else state.delete(name);
          }
          break;
        }
        case 'UpdateStatement': {
          scanExpression(statement, state);
          const [target, op, value] = nodes;
          if (target && op && value && ['/=', '//=', '%='].includes(read(op))) inspectDivisor(statement, target, value, state);
          if (target?.name !== 'VariableName' || !op || !value) {
            state.clear();
            break;
          }
          const name = read(target);
          const kind = valueKind(value, state);
          const [collection, subscript] = parts(value);
          const numericAccumulator = state.get(name) === 'number' && read(op) === '+=' &&
            (kind === 'number' || (value.name === 'MemberExpression' && collection?.name === 'VariableName' &&
              subscript?.name === 'Subscript' && parts(subscript).length === 3 && isCollection(state.get(read(collection)))));
          if (!numericAccumulator) state.delete(name);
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
  const invalidFields = /\b(?:dataclasses|async|lambda)\b/.test(source)
    ? inspectPythonBehavior(root, { read, parts, descendants, inScope, hasError, report, ungroup, mutableDefault })
    : new Set<number>();
  inspectPythonCollections(root, { read, parts, descendants, hasError, report }, invalidFields);
  return [...output.values()].sort((a, b) => a.start_line - b.start_line);
}
