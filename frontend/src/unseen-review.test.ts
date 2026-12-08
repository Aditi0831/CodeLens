import { expect, it } from 'vitest';
import { checkSource, languages, type Language } from './languages';

type Case = [Language, string, string, [string, number]?];
const cases: Case[] = [
  ['python', 'literal zero divisor', 'def payout(amount):\n    return amount / 0.0', ['PY011', 2]],
  ['python', 'parenthesized zero divisor', 'def bucket(score):\n    return score % (0x0)', ['PY011', 2]],
  ['python', 'zero appears only in a string', 'example = "amount / 0.0"\nresult = 20 / 0.5'],
  ['python', 'guarded average', 'def mean(values):\n    return sum(values) / len(values) if values else 0'],
  ['python', 'old-style string formatting', 'text = "Item %d" % 0'],
  ['cpp', 'multiline vector bound', 'int last(std::vector<int>& values) {\n    for (size_t k = 0;\n         k <= values.size(); ++k) {\n        consume(values.at(k));\n    }\n    return 0;\n}', ['CPP001', 3]],
  ['cpp', 'sentinel loop with a guard', 'void visit(std::vector<int>& data) {\n    for (size_t k=0; k <= data.size(); ++k) {\n        if (k == data.size()) break;\n        consume(data[k]);\n    }\n}'],
  ['cpp', 'allocation example inside raw string and block comment', 'auto note = R"(new int)";\n/* example\nauto p = new int;\n*/'],
  ['cpp', 'actual allocation', 'int* create() { return new int(1); }', ['CPP002', 1]],
  ['java', 'literal on left of String identity comparison', 'class Flag {\n    boolean ready(String text) { return "READY" == text; }\n}', ['JAVA001', 2]],
  ['java', 'multiline bound with list access', 'class Entries {\n    void show(java.util.List<String> names) {\n        for (int n=0;\n            n <= names.size(); n++) {\n            System.out.println(names.get(n));\n        }\n    }\n}', ['JAVA003', 4]],
  ['java', 'deliberate terminal counter', 'class Progress {\n    void ticks(int[] steps) {\n        for (int k=0; k <= steps.length; k++) System.out.println(k);\n    }\n}'],
  ['java', 'multiline empty catch', 'class Reader {\n    void run() {\n        try { Integer.parseInt("x"); }\n        catch (NumberFormatException ex) {\n        }\n    }\n}', ['JAVA002', 4]],
  ['java', 'documented recovery', 'class Reader {\n    void run() {\n        try { Integer.parseInt("x"); }\n        catch (NumberFormatException ex) { /* optional value */ }\n    }\n}'],
  ['javascript', 'intentional nullish comparison', 'function absent(value) { return value == null; }'],
  ['javascript', 'code-looking string, regex and multiline comment', 'const message = "var item == 1";\nconst pattern = /x == 2/;\n/* note\nvar n = x != 4;\n*/'],
  ['javascript', 'comparison inside template interpolation', 'const msg = `Match: ${value == 2}`;', ['JS001', 1]],
  ['javascript', 'ASI drops return value', 'function settings() {\n    return\n    {enabled: true};\n}', ['JS004', 2]],
  ['javascript', 'multiline bound with array access', 'function visit(points) {\n    for (let p = 0;\n         p <= points.length; p++) console.log(points[p]);\n}', ['JS003', 3]],
  ['javascript', 'terminal loop without indexing', 'for (let p=0; p <= points.length; ++p) console.log(p);'],
  ['javascript', 'loop body shadows the index', 'for (let n=0; n<=items.length; ++n) { const n=0; console.log(items[n]); }'],
  ['javascript', 'parenthesized returned object', 'function settings() {\n  return (\n    {enabled: true}\n  );\n}'],
];

it.each(cases)('%s: %s', (language, _name, code, expected) => {
  const findings = checkSource(code, 'example' + languages[language].extensions[0], language);
  expect(findings.map(({rule_id, start_line}) => [rule_id, start_line])).toEqual(expected ? [expected] : []);
  for (const finding of findings) {
    expect(finding.evidence).toBe(code.split('\n')[finding.start_line - 1].trim());
  }
});
