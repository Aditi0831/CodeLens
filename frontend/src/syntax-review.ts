import { parser as cpp } from '@lezer/cpp';
import { parser as java } from '@lezer/java';
import { parser as javascript } from '@lezer/javascript';

type Language = 'cpp' | 'java' | 'javascript';
type Node = ReturnType<typeof cpp.parse>['topNode'];
type Report = (rule: string, offset: number, details?: { explanation: string; fix: string }) => void;

const parsers = {cpp, java, javascript};
const loopRules = {cpp: 'CPP001', java: 'JAVA003', javascript: 'JS003'};
const comment = (node: Node) => /Comment$/.test(node.name);
const exits = /^(?:Return|Break|Continue|Throw|Goto)Statement$|^ThrowExpression$/;
const scopeBoundary = /^(?:Switch|For|While|Do|Try)Statement$|^(?:ArrowFunction|FunctionDeclaration|FunctionDefinition|LambdaExpression)$/;
const integralType = /^(?:(?:unsigned|signed)(?: (?:char|short|long|int))*|char|byte|short(?: int)?|int|long(?: long)?(?: int)?|(?:std::)?size_t)$/;
const integerOperators = ['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', '>>>'];
const relationalOperators = ['<', '<=', '>', '>='];
const typeofTags = new Set(['undefined', 'object', 'boolean', 'number', 'bigint', 'string', 'symbol', 'function']);

function children(node: Node): Node[] {
  const parts: Node[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (!comment(child)) parts.push(child);
  }
  return parts;
}

function* walk(root: Node, descend: (node: Node) => boolean = () => true): Generator<Node> {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    yield node;
    if (descend(node)) for (let child = node.lastChild; child; child = child.prevSibling) stack.push(child);
  }
}

function unwrap(node: Node): Node {
  while (node.name === 'ParenthesizedExpression' && children(node).length === 3) node = children(node)[1];
  return node;
}

export function reviewSyntax(source: string, language: Language, report: Report) {
  const read = (node: Node) => source.slice(node.from, node.to);
  const compact = (node: Node) => read(node).replace(/\s/g, '');
  const root = parsers[language].parse(source).topNode;
  const identifier = '[$_a-zA-Z][\\w$]*';
  const qualified = new RegExp('^' + identifier + '(?:(?:\\.|->)' + identifier + ')*$');

  function integer(node: Node, depth = 0): bigint | undefined {
    if (depth >= 12) return;
    node = unwrap(node);
    if (node.name === 'CharLiteral' || node.name === 'CharacterLiteral') {
      const raw = read(node);
      if (raw === "'\\0'") return 0n;
      if (/^'[\x20-\x7e]'$/.test(raw)) return BigInt(raw.charCodeAt(1));
      return;
    }
    if (node.name === 'UnaryExpression') {
      const [op, value] = children(node);
      if (!op || !value || !['+', '-', '~'].includes(read(op))) return;
      const result = integer(value, depth + 1);
      if (result === undefined) return;
      if (read(op) === '~') return result >= -2147483648n && result <= 2147483647n ? ~result : undefined;
      return read(op) === '-' ? -result : result;
    }
    if (node.name === 'BinaryExpression') {
      const [left, op, right] = children(node);
      if (!left || !op || !right) return;
      const a = integer(left, depth + 1);
      const b = integer(right, depth + 1);
      if (a === undefined || b === undefined || a < -2147483648n || a > 2147483647n ||
          b < -2147483648n || b > 2147483647n) return;
      // Negative values mixed with a C++ unsigned literal can be converted to
      // unsigned before evaluation. Skip those expressions without type widths.
      if (language === 'cpp' && (a < 0n || b < 0n) &&
          [...walk(node)].some(part => part.name === 'Number' && /(?:u(?:ll?|z)?|(?:ll?|z)u)$/i.test(read(part)))) return;
      let result: bigint;
      switch (read(op)) {
        case '+': result = a + b; break;
        case '-': result = a - b; break;
        case '*': result = a * b; break;
        case '^': result = a ^ b; break;
        case '&': result = a & b; break;
        case '|': result = a | b; break;
        case '/':
        case '%':
          if (b === 0n || (a === -2147483648n && b === -1n)) return;
          result = read(op) === '/' ? a / b : a % b;
          break;
        case '>>':
          if (a < 0n || b < 0n || b >= 32n) return;
          result = a >> b;
          break;
        default: return;
      }
      if (result >= -2147483648n && result <= 2147483647n) return result;
      return;
    }
    if (node.name !== (language === 'cpp' ? 'Number' : 'IntegerLiteral')) return;
    const token = read(node).replaceAll(language === 'cpp' ? "'" : '_', '');
    const digits = token.replace(language === 'cpp' ? /(?:u(?:ll?|z)?|(?:ll?|z)u?)$/i : /l$/i, '');
    if (digits.length > 128 || !/^(?:[1-9]\d*|0[0-7]*|0x[\da-f]+|0b[01]+)$/i.test(digits)) return;
    return BigInt(/^0[0-7]+$/.test(digits) ? '0o' + digits.slice(1) : digits);
  }

  function declarationType(node: Node, name: string): Node | undefined {
    const parts = children(node);
    const type = parts.find(part => /^(?:PrimitiveType|SizedTypeSpecifier|TypeName|TypeIdentifier|ScopedTypeIdentifier|ScopedTypeName|ArrayType|GenericType|TemplateType|auto)$/.test(part.name));
    function declares(binding: Node | undefined): boolean {
      if (!binding) return false;
      if (binding.name === 'Definition' || binding.name === 'Identifier') return read(binding) === name;
      if (/^(?:InitDeclarator|VariableDeclarator|ReferenceDeclarator|PointerDeclarator|ArrayDeclarator)$/.test(binding.name)) {
        return children(binding).some(part => /^(?:Definition|Identifier|\w+Declarator)$/.test(part.name) && declares(part));
      }
      return false;
    }
    if (node.name === 'FormalParameter' || node.name === 'ParameterDeclaration') {
      return declares(parts[parts.length - 1]) ? type : undefined;
    }
    if (!['Declaration', 'LocalVariableDeclaration'].includes(node.name)) return;
    return parts.some(declares) ? type : undefined;
  }

  function initializer(statement: Node, name: string): Node | undefined {
    const declaration = statement.getChildren('InitDeclarator').find(item => item.firstChild?.name === 'Identifier' &&
      read(item.firstChild) === name);
    if (!declaration) return;
    const parts = children(declaration);
    // Skip declarators with additional pointer, reference or list-initializer syntax.
    if (parts.length === 2 && !/InitializerList|PointerDeclarator|ReferenceDeclarator/.test(parts[1].name)) return parts[1];
  }

  function integerOperand(node: Node, depth = 0): boolean {
    if (depth >= 12) return false;
    if (integer(node) !== undefined) return true;
    node = unwrap(node);
    const parts = children(node);
    if (node.name === 'CastExpression') {
      return parts[1] !== undefined && integralType.test(read(parts[1]));
    }
    if (language === 'cpp' && node.name === 'CallExpression') {
      const cast = /^static_cast<([^>]+)>$/.exec(parts[0] ? read(parts[0]) : '');
      return cast !== null && integralType.test(cast[1].trim());
    }
    if (node.name === 'BinaryExpression') {
      const [left, op, right] = parts;
      return Boolean(left && op && right && integerOperators.includes(read(op)) &&
        integerOperand(left, depth + 1) && integerOperand(right, depth + 1));
    }
    if (node.name !== 'Identifier') return false;
    const name = read(node);
    // Look at enclosing blocks in lexical order, then at the containing function's parameters.
    let checked = 0;
    for (let at: Node | null = node; at?.parent; at = at.parent) {
      if (['Block', 'CompoundStatement'].includes(at.parent.name)) {
        for (let previous = at.prevSibling; previous && checked++ < 100; previous = previous.prevSibling) {
          const type = declarationType(previous, name);
          if (!type) continue;
          if (language === 'cpp' && type.name === 'auto') {
            const value = initializer(previous, name);
            return value !== undefined && integerOperand(value, depth + 1);
          }
          return integralType.test(read(type).trim().replace(/\s+/g, ' '));
        }
      }
      if (['MethodDeclaration', 'ConstructorDeclaration', 'FunctionDefinition'].includes(at.parent.name)) {
        const parameters = at.parent.getChild('FormalParameters') ??
          at.parent.getChild('FunctionDeclarator')?.getChild('ParameterList');
        if (!parameters) return false;
        const type = children(parameters).map(parameter => declarationType(parameter, name)).find(Boolean);
        return type !== undefined && integralType.test(read(type).trim().replace(/\s+/g, ' '));
      }
      // A for initializer can shadow a local declaration with the same name.
      if (['ForStatement', 'LambdaExpression', 'CatchClause'].includes(at.parent.name)) return false;
    }
    return false;
  }

  function updatesBinding(node: Node, names: string[]) {
    if (node.name === 'VariableDefinition') return names.includes(compact(node));
    if (!/^(?:AssignmentExpression|UpdateExpression|UnaryExpression|PostfixExpression|VariableDeclarator|InitDeclarator)$/.test(node.name)) return false;
    const pieces = children(node);
    if (node.name === 'UnaryExpression' && !pieces.some(piece => ['++', '--'].includes(read(piece)))) return false;
    const target = pieces[0]?.name === 'UpdateOp' || pieces[0]?.name === 'ArithOp' ? pieces[1] : pieces[0];
    return target && names.includes(compact(target));
  }

  function indexedAccess(node: Node, collection: string, index: string) {
    const parts = children(node);
    if (['SubscriptExpression', 'ArrayAccess', 'MemberExpression'].includes(node.name) &&
        parts.length === 4 && parts[1].name === '[') {
      return compact(unwrap(parts[0])) === collection && compact(unwrap(parts[2])) === index;
    }
    const raw = compact(node);
    if (language === 'cpp' && node.name === 'CallExpression') {
      return raw === collection + '.at(' + index + ')' || raw === collection + '->at(' + index + ')';
    }
    if (language === 'java' && node.name === 'MethodInvocation') return raw === collection + '.get(' + index + ')';
    return false;
  }

  function inspectUnsignedCountdown(header: Node[], op: string, left: Node, right: Node, step: Node, body: Node) {
    if (language !== 'cpp' || (op !== '>=' && op !== '<=')) return;
    const indexNode = op === '>=' ? left : right;
    const index = compact(unwrap(indexNode));
    if (integer(op === '>=' ? right : left) !== 0n ||
        ![index + '--', '--' + index, index + '-=1', index + '=' + index + '-1'].includes(compact(step))) return;
    const declaration = header.find(node => node.name === 'Declaration');
    if (!declaration) return;
    const [type, declarator] = children(declaration);
    const variable = declarator?.getChild('Identifier');
    if (type && variable && read(variable) === index && /^(?:unsigned(?:\s+(?:int|short|long|char))*|(?:std::)?size_t)$/.test(read(type).trim())) {
      const statements = body.name === 'CompoundStatement' ? children(body) : [body];
      for (const statement of statements) {
        if (/^(?:Break|Return|Throw)Statement$/.test(statement.name)) return;
        if (statement.name !== 'IfStatement') continue;
        const [condition, branch] = children(statement).slice(1);
        const expression = condition?.name === 'ConditionClause' && children(condition)[1];
        if (!expression || !branch) continue;
        const [a, compare, b] = children(unwrap(expression));
        if (!a || !compare || read(compare) !== '==' || !b ||
            !((compact(a) === index && integer(b) === 0n) || (compact(b) === index && integer(a) === 0n))) continue;
        const first = branch.name === 'CompoundStatement' ? children(branch)[1] : branch;
        if (first && /^(?:Break|Return)Statement$/.test(first.name)) return;
      }
      report('CPP004', indexNode.from);
    }
  }

  function inspectBound(loop: Node) {
    const nodes = children(loop);
    const spec = nodes.find(node => node.name === 'ForSpec');
    const header = spec ? children(spec) : nodes.slice(0, nodes.findIndex(node => node.name === ')') + 1);
    const body = nodes.slice(-1)[0];
    if (!header.length || !body || body.from < header[header.length - 1].to ||
        Array.from(walk(loop)).some(node => node.type.isError)) return;
    const conditionNode = header.find(node => unwrap(node).name === 'BinaryExpression' && unwrap(node).getChild('CompareOp'));
    if (!conditionNode) return;
    const condition = unwrap(conditionNode);
    const [left, op, right] = children(condition);
    if (!left || !op || !right) return;
    const operator = read(op);
    const update = header.filter(node => node.from >= conditionNode.to && node.name !== ';' && node.name !== ')');
    if (update.length !== 1) return;
    inspectUnsignedCountdown(header, operator, left, right, update[0], body);
    if (operator !== '<=' && operator !== '>=') return;
    const index = compact(unwrap(operator === '<=' ? left : right));
    if (!/^[$_a-zA-Z][\w$]*$/.test(index)) return;
    const bound = compact(unwrap(operator === '<=' ? right : left));
    const diagnosticLine = language === 'javascript' ? /\.length$/ :
      language === 'java' ? /\.(?:length|size\(\))$/ : /(?:\.|->)size\(\)$/;
    if (!diagnosticLine.test(bound)) return;
    const collection = bound.replace(diagnosticLine, '');
    if (!qualified.test(collection)) return;
    const steps = [index + '++', '++' + index, index + '+=1', index + '=' + index + '+1', index + '=1+' + index];
    if (!steps.includes(compact(update[0]))) return;

    // A preceding conditional can fall through, provided it cannot exit or change either binding.
    const statements = ['Block', 'CompoundStatement'].includes(body.name) ? children(body) : [body];
    for (const statement of statements) {
      const parts = Array.from(walk(statement, node => !scopeBoundary.test(node.name)));
      if (parts.some(node => exits.test(node.name) || updatesBinding(node, [index, collection]))) return;
      const unconditional = (node: Node) => !scopeBoundary.test(node.name) &&
        !['IfStatement', 'ConditionalExpression', 'TernaryExpression'].includes(node.name) &&
        !(node.name === 'BinaryExpression' && node.getChild('LogicOp'));
      if (Array.from(walk(statement, unconditional)).some(node => indexedAccess(node, collection, index))) {
        const effect = language === 'javascript' ? 'On an ordinary array, that index has no element and the read can produce undefined.' :
          'That index falls outside the collection.';
        report(loopRules[language], condition.from, {
          explanation: 'The loop allows the index to equal the collection length. ' + effect,
          fix: operator === '<=' ? 'Use a strict < bound or iterate over the elements directly.' :
            'Use a strict > bound or iterate over the elements directly.',
        });
        return;
      }
    }
  }

  function inspectAllocation(node: Node) {
    const [, placement, placedType] = children(node);
    if (placement?.name === 'ArgumentList' && placedType && !placedType.type.isError) return;
    const args = node.parent;
    const owner = args?.parent;
    const type = owner && ['CallExpression', 'CompoundLiteralExpression'].includes(owner.name) ? children(owner)[0] :
      owner?.name === 'InitDeclarator' && owner.parent ? children(owner.parent)[0] : undefined;
    const smart = type && /^std::(unique_ptr|shared_ptr)<([\w:]+)(\[\])?>$/.exec(compact(type));
    const directArgument = args && ['ArgumentList', 'InitializerList'].includes(args.name) && children(args)[1]?.from === node.from;
    if (directArgument && smart) {
      const defaultDeleter = children(args).length === 3;
      const allocatedArray = node.getChild('NewDeclarator') !== null;
      if (defaultDeleter && Boolean(smart[3]) !== allocatedArray) report('CPP006', node.from);
      return;
    }
    if (directArgument && type && /^std::(?:unique_ptr|shared_ptr)</.test(compact(type))) return;
    report('CPP002', node.from);
  }

  function inspectLiteralIndex(array: Node | undefined, index: Node | undefined) {
    if (!array || !index) return;
    const target = unwrap(array);
    const position = integer(index) ?? (language === 'cpp' ? localConstInteger(index) : undefined);
    if (position === undefined) return;
    let length: bigint | undefined;
    if (language === 'java' && target.name === 'ArrayCreationExpression') {
      const dimension = target.getChild('Dimension');
      const size = dimension && children(dimension)[1];
      const init = target.getChild('ArrayInitializer');
      if (size && size.name !== ']') length = integer(size);
      else if (init) length = BigInt(children(init).slice(1, -1).filter(part => part.name !== ',').length);
    }
    if (language === 'cpp' && target.name === 'CompoundLiteralExpression') {
      const type = target.getChild('TemplateType');
      const args = type?.getChild('TemplateArgumentList');
      if (type && args && compact(children(type)[0]) === 'std::array') {
        const values = children(args);
        const size = values[values.findIndex(part => part.name === ',') + 1];
        if (size) length = integer(size);
      }
    }
    if (length !== undefined && length >= 0n && (position < 0n || position >= length)) {
      report(language === 'java' ? 'JAVA006' : 'CPP007', index.from);
    }
  }

  function localConstInteger(node: Node): bigint | undefined {
    node = unwrap(node);
    if (node.name !== 'Identifier') return;
    const name = read(node);
    let checked = 0;
    for (let at: Node | null = node; at?.parent; at = at.parent) {
      if (['ForStatement', 'LambdaExpression', 'FunctionDefinition'].includes(at.parent.name)) return;
      if (at.parent.name !== 'CompoundStatement') continue;
      for (let statement = at.prevSibling; statement && checked++ < 100; statement = statement.prevSibling) {
        const type = declarationType(statement, name);
        if (!type) continue;
        if (!integralType.test(read(type)) || !(statement.getChild('const') || statement.getChild('constexpr'))) return;
        const value = initializer(statement, name);
        return value ? integer(value) : undefined;
      }
    }
  }

  function javaConstantString(node: Node, depth = 0): boolean {
    if (depth >= 12) return false;
    node = unwrap(node);
    if (node.name === 'StringLiteral' || node.name === 'TextBlock') return true;
    if (node.name !== 'BinaryExpression') return false;
    const [left, op, right] = children(node);
    return Boolean(left && op && right && read(op) === '+' &&
      javaConstantString(left, depth + 1) && javaConstantString(right, depth + 1));
  }

  function inspectJsObject(node: Node) {
    const known = new Map<string, number>();
    for (const property of children(node)) {
      if (property.name !== 'Property') continue;
      const parts = children(property);
      const accessor = parts[0]?.name === 'get' ? 1 : parts[0]?.name === 'set' ? 2 : 3;
      const start = accessor === 3 && parts[0]?.name !== 'async' && parts[0]?.name !== '*' ? 0 : 1;
      const key = parts[start]?.name === '[' ? parts[start + 1] : parts[start];
      if (!key) continue;
      const raw = read(key);
      let canonical: string | undefined;
      if (key.name === 'PropertyDefinition' && !raw.includes('\\')) canonical = raw;
      if (key.name === 'String') canonical = jsString(key);
      if (key.name === 'Number' && !raw.endsWith('n') && !/^0\d/.test(raw)) {
        const numeric = Number(raw.replaceAll('_', ''));
        if (!Number.isNaN(numeric)) canonical = String(numeric);
      }
      if (canonical === undefined) continue;
      // An uncomputed __proto__ initializer sets the object's prototype,
      // while a computed property or a method defines an ordinary own property.
      if (canonical === '__proto__' && parts[start + 1]?.name === ':') canonical = '\0prototype';
      const previous = known.get(canonical) ?? 0;
      if ((previous & accessor) !== 0) report('JS010', key.from);
      known.set(canonical, previous | accessor);
    }
  }

  function jsString(node: Node): string | undefined {
    if (node.name !== 'String') return;
    const text = read(node).slice(1, -1);
    if (!text.includes('\\')) return text;
    // Decode common fixed-width escapes only. Legacy octal and other escapes
    // are left to the full JavaScript parser rather than guessing a key.
    if (/\\(?![ux]|['"\\])/.test(text)) return;
    let known = true;
    const value = text.replace(/\\(u[\da-fA-F]{4}|x[\da-fA-F]{2}|['"\\]|.)/g, (_, escape: string) => {
      if (escape.length > 1) return String.fromCharCode(parseInt(escape.slice(1), 16));
      if (['"', "'", '\\'].includes(escape)) return escape;
      known = false;
      return '';
    });
    return known ? value : undefined;
  }

  function droppedReturnValue(node: Node) {
    const [keyword, value] = children(node);
    if (keyword && value && value.name !== ';') {
      return /[\n\u2028\u2029]/.test(source.slice(keyword.to, value.from));
    }
    if (value) return false;
    let next = node.nextSibling;
    while (next && comment(next)) next = next.nextSibling;
    if (!next || !/[\n\u2028\u2029]/.test(source.slice(node.to, next.from))) return false;
    if (next.name === 'Block') return next.getChild('LabeledStatement') !== null;
    return next.name === 'ExpressionStatement' && children(next).length > 0;
  }

  const jsScopedBindings = new Map<string, Set<string>>();
  const jsFunction = /^(?:Script|FunctionDeclaration|FunctionExpression|ArrowFunction|MethodDeclaration)$/;
  const jsBlock = /^(?:Block|ForStatement|SwitchBody|CatchClause)$/;
  const scopeKey = (scope: Node) => scope.name + ':' + scope.from;
  if (language === 'javascript') {
    for (const definition of walk(root)) {
      if (definition.name !== 'VariableDefinition' || !['NaN', 'Number', 'undefined', 'globalThis'].includes(read(definition))) continue;
      let scope = definition.parent;
      const declaration = scope?.name === 'VariableDeclaration' ? scope : undefined;
      const functionScoped = Boolean(declaration?.getChild('var'));
      if (scope?.name === 'FunctionDeclaration') scope = scope.parent;
      while (scope && !jsFunction.test(scope.name) && (functionScoped || !jsBlock.test(scope.name))) scope = scope.parent;
      if (!scope) continue;
      const key = scopeKey(scope);
      if (!jsScopedBindings.has(key)) jsScopedBindings.set(key, new Set<string>());
      jsScopedBindings.get(key)?.add(read(definition));
    }
  }
  function jsShadowed(node: Node, name: string): boolean {
    for (let scope: Node | null = node.parent; scope; scope = scope.parent) {
      if (jsScopedBindings.get(scopeKey(scope))?.has(name)) return true;
    }
    return false;
  }

  function jsIsNaN(node: Node) {
    if (node.name === 'VariableName') return read(node) === 'NaN' && !jsShadowed(node, 'NaN');
    if (node.name !== 'MemberExpression') return false;
    const [object, operator, property] = children(node);
    if (object?.name !== 'VariableName' || !property) return false;
    const objectName = read(object);
    if (!['Number', 'globalThis'].includes(objectName) || jsShadowed(node, objectName)) return false;
    return (operator?.name === '.' && read(property) === 'NaN') ||
      (operator?.name === '[' && ['"NaN"', "'NaN'"].includes(read(property)));
  }

  function jsNullish(node: Node) {
    return node.name === 'null' || (node.name === 'VariableName' && read(node) === 'undefined' && !jsShadowed(node, 'undefined')) ||
      (node.name === 'UnaryExpression' && children(node)[0]?.name === 'void');
  }

  function comparesTypeofAlias(operand: Node, other: Node): boolean {
    if (operand.name !== 'VariableName' || jsString(other) === undefined) return false;
    // Only follow an immediately preceding straight-line declaration.
    // This avoids assuming a type after reassignment or across a branch.
    for (let at = operand; at.parent; at = at.parent) {
      if (at.parent.name !== 'Block' && at.parent.name !== 'Script') continue;
      let prev = at.prevSibling;
      while (prev && comment(prev)) prev = prev.prevSibling;
      if (prev?.name !== 'VariableDeclaration') return false;
      const bindings = children(prev);
      const name = read(operand);
      const index = bindings.findIndex(binding => binding.name === 'VariableDefinition' && read(binding) === name);
      const value = index >= 0 && bindings[index + 1]?.name === 'Equals' ? bindings[index + 2] : undefined;
      if (value?.name !== 'UnaryExpression' || children(value)[0]?.name !== 'typeof') return false;
      // A condition or a later initializer can assign to a mutable alias before the comparison runs.
      return ![...walk(prev), ...walk(at, node => node.from < operand.from)].some(node =>
        node.from > value.to && node.from < operand.from && updatesBinding(node, [name]));
    }
    return false;
  }

  function inspectBooleanAssignment(condition: Node | undefined) {
    if (condition?.name !== 'AssignmentExpression') return;
    const [target, operator, value] = children(condition);
    if (language === 'java' && operator && read(operator) === '=' && value?.name === 'BooleanLiteral') {
      report('JAVA004', operator.from);
    }
    if (language === 'cpp' && target && operator && ['True', 'False'].includes(operator.name) &&
        source.slice(target.to, operator.from).replace(/\/\*[\s\S]*?\*\//g, '').trim() === '=') {
      report('CPP005', operator.from);
    }
  }

  function hasOptionalChain(node: Node): boolean {
    for (let current = node; current.name === 'MemberExpression' || current.name === 'CallExpression'; ) {
      const parts = children(current);
      if (parts.some(part => part.name === '?.')) return true;
      if (!parts[0]) return false;
      current = parts[0];
    }
    return false;
  }

  function inspectJavaBounds(statement: Node, left: Node, op: string, right: Node) {
    if (!['<=', '>='].includes(op)) return;
    const bound = unwrap(op === '<=' ? left : right);
    const sum = unwrap(op === '<=' ? right : left);
    if (sum.name !== 'BinaryExpression') return;
    if (!(bound.name === 'MethodInvocation' && /\.length\(\)$/.test(compact(bound))) &&
        bound.name !== 'Identifier') return;
    const [a, operator, b] = children(sum);
    if (a?.name !== 'Identifier' || b?.name !== 'Identifier' || !operator || read(operator) !== '+' ||
        !integerOperand(a) || !integerOperand(b)) return;
    const method = statement.parent?.parent;
    if (method?.name !== 'MethodDeclaration' || !method.getChild('Block')) return;
    let trailing = statement.nextSibling;
    while (trailing && comment(trailing)) trailing = trailing.nextSibling;
    if (bound.name === 'MethodInvocation') {
      const [, dot, name] = children(bound);
      if (dot?.name !== '.' || !name) return;
      const receiver = children(bound)[0];
      if (!trailing || !compact(trailing).includes(compact(receiver) + '.substring(')) return;
    } else {
      const thenBranch = children(statement)[2];
      if (!thenBranch || !compact(thenBranch).includes(compact(bound) + '-' + compact(a))) return;
    }
    report('JAVA011', operator.from);
  }

  function inspectJavaCall(node: Node) {
    const [receiver, dot, method, list] = children(node);
    if (!receiver || dot?.name !== '.' || !method || !list) return;
    const args = children(list).slice(1, -1).filter(arg => arg.name !== ',');
    if (read(method) === 'abs' && /^(?:java\.lang\.)?Math$/.test(compact(receiver)) && args.length === 1 &&
      /^(?:java\.lang\.)?(?:Integer|Long)\.MIN_VALUE$/.test(compact(unwrap(args[0])))) {
      report('JAVA010', args[0].from);
    }
    if (read(method) !== 'set' || args.length !== 2 || receiver.name !== 'Identifier') return;
    if (args[1].name !== 'BinaryExpression') return;
    const [end, plus, one] = children(args[1]);
    if (end?.name !== 'Identifier' || !plus || read(plus) !== '+' || !one || integer(one) !== 1n ||
        !integerOperand(end)) return;
    const name = read(receiver);
    let typedBitSet = false;
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.name === 'ClassBody' || parent.name === 'FormalParameters') {
        typedBitSet = children(parent).some(declaration =>
          /^(?:(?:public|private|protected|static|final)\s+)*(?:java\.util\.)?BitSet\s+/.test(read(declaration).trim()) &&
          declaration.getChildren('VariableDeclarator').some(binding => binding.firstChild && read(binding.firstChild) === name));
        if (typedBitSet) break;
      }
    }
    if (!typedBitSet) return;
    const boundary = read(end);
    for (let at: Node | null = node.parent; at?.parent; at = at.parent) {
      const conditional = at.parent;
      if (conditional.name !== 'IfStatement') continue;
      const [keyword, condition, thenBranch] = children(conditional);
      if (keyword?.name !== 'if' || !condition || !thenBranch || at.from === thenBranch.from) continue;
      if ([boundary + '==Integer.MAX_VALUE', 'Integer.MAX_VALUE==' + boundary].includes(compact(unwrap(condition)))) return;
    }
    report('JAVA011', plus.from);
  }

  function inspectJavaMask(node: Node) {
    if (node.parent?.name !== 'ExpressionStatement' || node.parent.parent?.name !== 'ConstructorBody') return;
    const [target, op, input] = children(node);
    if (target?.name !== 'FieldAccess' || read(target.firstChild!) !== 'this' || !op || read(op) !== '=' ||
        input?.name !== 'Identifier') return;
    const field = target.lastChild;
    const ctor = node.parent.parent.parent;
    const members = ctor?.parent;
    if (!field || !members || members.name !== 'ClassBody') return;
    const params = ctor.getChild('FormalParameters');
    const param = params && children(params).find(item => item.name === 'FormalParameter' && item.lastChild &&
      read(item.lastChild) === read(input));
    if (!param || read(param.getChild('PrimitiveType') ?? param) !== 'int') return;
    const fieldName = read(field);
    if (!members.getChildren('FieldDeclaration').some(declaration =>
      read(declaration.getChild('PrimitiveType') ?? declaration) === 'long' &&
      declaration.getChildren('VariableDeclarator').some(item => item.firstChild && read(item.firstChild) === fieldName))) return;
    const hasBitwiseUse = members.getChildren('MethodDeclaration').some(method => {
      const body = method.getChild('Block');
      if (!body) return false;
      const bareField = ![...walk(method)].some(part => part.name === 'Definition' && read(part) === fieldName);
      return [...walk(body)].some(part => {
        if (part.name !== 'BinaryExpression') return false;
        const [a, bit, b] = children(part);
        if (!a || bit?.name !== 'BitOp' || !b) return false;
        return [[a, b], [b, a]].some(([candidate, other]) =>
          (compact(candidate) === 'this.' + fieldName || (bareField && compact(candidate) === fieldName)) &&
          other.name === 'Identifier' && children(method.getChild('FormalParameters')!).some(parameter =>
            parameter.name === 'FormalParameter' && parameter.lastChild && read(parameter.lastChild) === read(other) &&
            read(parameter.getChild('PrimitiveType') ?? parameter) === 'long'));
      });
    });
    if (hasBitwiseUse) report('JAVA012', input.from);
  }

  for (const node of walk(root)) {
    if (language === 'java' && node.name === 'MethodInvocation') inspectJavaCall(node);
    if (node.name === 'ForStatement') inspectBound(node);
    if (language === 'cpp' && node.name === 'NewExpression') inspectAllocation(node);
    if ((language === 'cpp' && node.name === 'SubscriptExpression') || (language === 'java' && node.name === 'ArrayAccess')) {
      const [array, bracket, index] = children(node);
      if (bracket?.name === '[') inspectLiteralIndex(array, index);
    }
    if (language === 'cpp' && node.name === 'CallExpression') {
      const [method, args] = children(node);
      if (method?.name === 'FieldExpression' && args) {
        const [object, member] = children(method);
        const parameters = children(args);
        if (member && read(member) === 'at' && parameters.length === 3) inspectLiteralIndex(object, parameters[1]);
      }
    }
    if (language === 'java' && node.name === 'ArrayCreationExpression') {
      for (const dim of node.getChildren('Dimension')) {
        const size = children(dim)[1];
        const value = size && integer(size);
        if (value !== undefined && value < 0n) report('JAVA008', size.from);
      }
    }
    if (language === 'javascript' && node.name === 'ObjectExpression') inspectJsObject(node);
    if (language === 'javascript' && node.name === 'CaseLabel') {
      const value = children(node)[1];
      if (value && jsIsNaN(unwrap(value))) report('JS011', node.from);
    }
    if (language === 'java' && node.name === 'CatchClause') {
      const block = node.getChild('Block');
      if (block && /^\{\s*\}$/.test(read(block))) report('JAVA002', node.from);
    }
    if (language === 'javascript' && node.name === 'VariableDeclaration' && node.getChild('var')) {
      report('JS002', node.from);
    }
    if (language !== 'javascript' && ['IfStatement', 'WhileStatement', 'DoStatement'].includes(node.name)) {
      const condition = node.getChild('ParenthesizedExpression') ?? node.getChild('ConditionClause');
      if (condition) inspectBooleanAssignment(children(condition)[1]);
    }
    if (language === 'java' && node.name === 'ForSpec') {
      const header = children(node);
      const separator = header.findIndex(child => child.name === ';' || child.name === 'LocalVariableDeclaration');
      if (separator >= 0) inspectBooleanAssignment(header[separator + 1]);
    }
    if (language === 'javascript' && node.name === 'ReturnStatement' && droppedReturnValue(node)) {
      report('JS004', node.from);
    }
    if (language === 'javascript' && ['MemberExpression', 'CallExpression'].includes(node.name)) {
      const [receiver, access] = children(node);
      if (receiver?.name === 'ParenthesizedExpression' && access && access.name !== '?.' && hasOptionalChain(unwrap(receiver))) {
        report('JS009', access.from);
      }
    }
    if (node.name !== 'BinaryExpression' && node.name !== 'AssignmentExpression') continue;
    if (language === 'java' && node.name === 'AssignmentExpression') inspectJavaMask(node);
    const [left, operator, right] = children(node);
    if (!left || !operator || !right) continue;
    const op = read(operator);
    if (language === 'java' && node.parent?.name === 'ParenthesizedExpression' &&
        node.parent.parent?.name === 'IfStatement') inspectJavaBounds(node.parent.parent, left, op, right);
    if (language === 'javascript' && relationalOperators.includes(op)) {
      const previous = unwrap(left).getChild('CompareOp');
      if (previous && relationalOperators.includes(read(previous))) report('JS008', operator.from);
    }
    if (language !== 'javascript' && ['/', '%', '/=', '%='].includes(op) && integerOperand(left) && integer(right) === 0n) {
      report(language === 'cpp' ? 'CPP003' : 'JAVA005', operator.from);
    }
    if (language === 'cpp' || operator.name !== 'CompareOp') continue;
    const operands = [unwrap(left), unwrap(right)];
    const loose = op === '==' || op === '!=';
    if (language === 'java' && loose) {
      if (operands.some(operand => read(operand) === 'null')) continue;
      if (operands.some(operand => /^(?:java\.lang\.)?(?:Double|Float)\.NaN$/.test(compact(operand)))) {
        report('JAVA009', operator.from);
        continue;
      }
      const strings = operands.filter(operand => javaConstantString(operand)).length;
      const freshString = operands.some(operand => operand.name === 'ObjectCreationExpression' &&
        /^new\s+(?:java\.lang\.)?String\s*\(/.test(read(operand)));
      const freshArray = operands.some(operand => operand.name === 'ArrayCreationExpression');
      if (freshArray) report('JAVA007', operator.from);
      else if (freshString || strings === 1) report('JAVA001', operator.from);
    }
    if (language === 'javascript') {
      const fresh = operands.filter(operand => ['ArrayExpression', 'ObjectExpression', 'RegExp', 'ArrowFunction', 'FunctionExpression'].includes(operand.name)).length;
      const typeofIndex = operands.findIndex(operand => operand.name === 'UnaryExpression' && children(operand)[0]?.name === 'typeof');
      const equality = loose || op === '===' || op === '!==';
      const aliasIndex = equality && typeofIndex < 0
        ? operands.findIndex((operand, index) => comparesTypeofAlias(operand, operands[1 - index])) : -1;
      const stringIndex = Math.max(typeofIndex, aliasIndex);
      const typeofTag = stringIndex >= 0 ? jsString(operands[1 - stringIndex]) : undefined;
      if (equality && typeofIndex >= 0 && read(operands[1 - typeofIndex]) !== 'null' && jsNullish(operands[1 - typeofIndex])) {
        report('JS007', operator.from);
      } else if (equality && typeofTag !== undefined && !typeofTags.has(typeofTag)) report('JS012', operator.from);
      else if (equality && operands.some(jsIsNaN)) report('JS006', operator.from);
      else if ((loose && fresh === 2) || (fresh > 0 && (op === '===' || op === '!=='))) report('JS005', operator.from);
      else if (loose && !operands.some(jsNullish) &&
        !(typeofIndex >= 0 && operands[1 - typeofIndex].name === 'String') &&
        aliasIndex < 0) {
        report('JS001', operator.from);
      }
    }
  }
}
