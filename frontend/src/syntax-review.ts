import { parser as cpp } from '@lezer/cpp';
import { parser as java } from '@lezer/java';
import { parser as javascript } from '@lezer/javascript';

type Language = 'cpp' | 'java' | 'javascript';
type Node = ReturnType<typeof cpp.parse>['topNode'];
type Report = (rule: string, offset: number, details?: { explanation: string; fix: string }) => void;

const parsers = {cpp, java, javascript};
const loopRules = {cpp: 'CPP001', java: 'JAVA003', javascript: 'JS003'};
const comment = (node: Node) => /Comment$/.test(node.name);

function children(node: Node): Node[] {
  const parts: Node[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (!comment(child)) parts.push(child);
  }
  return parts;
}

function* walk(root: Node): Generator<Node> {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    yield node;
    for (let child = node.lastChild; child; child = child.prevSibling) stack.push(child);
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

  function inspectBound(loop: Node) {
    const nodes = children(loop);
    const spec = nodes.find(node => node.name === 'ForSpec');
    const header = spec ? children(spec) : nodes.slice(0, nodes.findIndex(node => node.name === ')') + 1);
    const body = nodes.slice(-1)[0];
    if (!header.length || !body || body.from < header[header.length - 1].to ||
        Array.from(walk(loop)).some(node => node.type.isError)) return;
    const condition = header.find(node => node.name === 'BinaryExpression' && node.getChild('CompareOp'));
    if (!condition) return;
    const [left, op, right] = children(condition);
    if (!left || !op || !right) return;
    const operator = read(op);
    if (operator !== '<=' && operator !== '>=') return;
    const index = compact(unwrap(operator === '<=' ? left : right));
    if (!/^[$_a-zA-Z][\w$]*$/.test(index)) return;
    const bound = compact(unwrap(operator === '<=' ? right : left));
    const diagnosticLine = language === 'javascript' ? /\.length$/ :
      language === 'java' ? /\.(?:length|size\(\))$/ : /\.size\(\)$/;
    if (!diagnosticLine.test(bound)) return;
    const collection = bound.replace(diagnosticLine, '');
    if (!/^[$_a-zA-Z][\w$]*(?:\.[$_a-zA-Z][\w$]*)*$/.test(collection)) return;
    const update = header.filter(node => node.from > condition.to && node.name !== ';' && node.name !== ')');
    if (update.length !== 1 || ![index + '++', '++' + index, index + '+=1'].includes(compact(update[0]))) return;

    const accessForms = [collection + '[' + index + ']'];
    if (language === 'cpp') accessForms.push(collection + '.at(' + index + ')');
    if (language === 'java') accessForms.push(collection + '.get(' + index + ')');
    // Report straightforward loops. Branches can guard the terminal index, and nested scopes may own a different index.
    const statements = ['Block', 'CompoundStatement'].includes(body.name) ? children(body) : [body];
    for (const statement of statements) {
      const parts = Array.from(walk(statement));
      if (parts.some(node => /^(?:If|Switch|For|While|Do|Try|Return|Break|Continue|Throw)Statement$/.test(node.name) ||
        /^(?:ArrowFunction|FunctionDeclaration|FunctionDefinition|LambdaExpression|ConditionalExpression)$/.test(node.name) ||
        (node.name === 'BinaryExpression' && node.getChild('LogicOp')))) return;
      if (parts.some(node => ['AssignmentExpression', 'UpdateExpression', 'AssignExpression', 'VariableDeclarator', 'VariableDefinition', 'InitDeclarator'].includes(node.name) &&
        (compact(children(node)[0] ?? node) === index || compact(children(node)[0] ?? node) === collection))) return;
      if (parts.some(node => ['SubscriptExpression', 'ArrayAccess', 'MemberExpression', 'MethodInvocation', 'CallExpression'].includes(node.name) &&
        accessForms.includes(compact(node)))) {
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

  for (const node of walk(root)) {
    if (node.name === 'ForStatement') inspectBound(node);
    if (language === 'cpp' && node.name === 'NewExpression') report('CPP002', node.from);
    if (language === 'java' && node.name === 'CatchClause') {
      const block = node.getChild('Block');
      if (block && /^\{\s*\}$/.test(read(block))) report('JAVA002', node.from);
    }
    if (language === 'javascript' && node.name === 'VariableDeclaration' && node.getChild('var')) {
      report('JS002', node.from);
    }
    if (language === 'javascript' && node.name === 'ReturnStatement' && children(node).length === 1) {
      let next = node.nextSibling;
      while (next && comment(next)) next = next.nextSibling;
      if (next?.name === 'Block' && next.getChild('LabeledStatement')) {
        report('JS004', node.from);
      }
    }
    if (node.name !== 'BinaryExpression' || language === 'cpp') continue;
    const [left, operator, right] = children(node);
    if (!left || !operator || !right || operator.name !== 'CompareOp' || !['==', '!='].includes(read(operator))) continue;
    const operands = [unwrap(left), unwrap(right)];
    if (language === 'java' && operands.filter(operand => operand.name === 'StringLiteral' || operand.name === 'TextBlock').length === 1 &&
        !operands.some(operand => read(operand) === 'null')) {
      report('JAVA001', operator.from);
    }
    if (language === 'javascript' && !operands.some(operand => operand.name === 'null')) report('JS001', operator.from);
  }
}
