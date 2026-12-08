import { expect, it } from 'vitest';
import { checkSource } from './languages';
import { millionPairs } from './review-million-cases';

for (const language of ['python', 'cpp', 'java', 'javascript'] as const) {
  it('checks representative million-run variants in ' + language, () => {
    for (const [name, defect, control, expected] of millionPairs(language, 24001)) {
      const findings = checkSource(defect, 'probe', language);
      expect(findings.map(item => [item.rule_id, item.start_line]), name).toEqual([expected]);
      expect(checkSource(control, 'probe', language), name + ' control').toEqual([]);
    }
  });
}

it('flags an iterator translating exhaustion and leaves translation in a normal reader alone', () => {
  const code = 'class Lines:\n    def __next__(self):\n        try:\n            return next(self.source)\n        except StopIteration:\n            raise EOFError()';
  expect(checkSource(code, 'probe.py', 'python').map(d => d.rule_id)).toEqual(['PY016']);
  expect(checkSource(code.replace('__next__', 'read_character'), 'probe.py', 'python')).toEqual([]);
});

it('flags a BitSet inclusive bound until the maximum value is handled', () => {
  const code = 'class Marks {\n    java.util.BitSet marks;\n    void set(int first, int last) {\n        marks.set(first, last + 1);\n    }\n}';
  expect(checkSource(code, 'Probe.java', 'java').map(d => d.rule_id)).toEqual(['JAVA011']);
  const guarded = code.replace('marks.set(first, last + 1);',
    'if (last == Integer.MAX_VALUE) { marks.set(first, last); marks.set(last); } else { marks.set(first, last + 1); }');
  expect(checkSource(guarded, 'Probe.java', 'java')).toEqual([]);
});

it('flags an overflowing substring guard and accepts a subtraction-based guard', () => {
  const code = 'class Label {\n    String segment(String text, int fromIndex, int count) {\n        if (text.length() <= fromIndex + count) return text.substring(fromIndex);\n        return text.substring(fromIndex, fromIndex + count);\n    }\n}';
  expect(checkSource(code, 'Probe.java', 'java').map(d => d.rule_id)).toEqual(['JAVA011']);
  expect(checkSource(code.replace('text.length() <= fromIndex + count', 'text.length() - fromIndex <= count'), 'Probe.java', 'java'))
    .toEqual([]);
});

it('uses a direct typeof alias but keeps a warning after reassignment', () => {
  expect(checkSource('const kind = typeof entry;\nconst text = kind == "string";', 'probe.js', 'javascript')).toEqual([]);
  const code = 'let kind = typeof entry;\nkind = replacement;\nconst text = kind == "string";';
  expect(checkSource(code, 'probe.js', 'javascript').map(d => d.rule_id)).toEqual(['JS001']);
});

it('tracks a typeof alias past comments and drops it after an assignment in the same declaration', () => {
  const source = 'let kind = typeof entry; // explain classification\n// another comment\nconst supported = kind === "array";';
  expect(checkSource(source, 'probe.js', 'javascript').map(d => [d.rule_id, d.start_line])).toEqual([['JS012', 3]]);
  const reassigned = 'let kind = typeof entry, changed = (kind = "array");\nconst supported = kind === "array";';
  expect(checkSource(reassigned, 'probe.js', 'javascript')).toEqual([]);
});

it('resolves C++ inferred integer operands and constexpr array indexes', () => {
  const code = 'long score(int count) {\n  const auto units = static_cast<long>(count) + 2;\n  return units / (8 - 8);\n}\n' +
    'int pick() {\n  constexpr int index = 4;\n  return std::array<int, 4>{1, 2, 3, 4}[index];\n}';
  expect(checkSource(code, 'probe.cpp', 'cpp').map(d => [d.rule_id, d.start_line])).toEqual([['CPP003', 3], ['CPP007', 7]]);
  const fixed = code.replace('static_cast<long>', 'static_cast<double>').replace('index = 4', 'index = 3');
  expect(checkSource(fixed, 'probe.cpp', 'cpp')).toEqual([]);
});

it('accepts an unsigned countdown that exits before decrementing zero', () => {
  const loop = 'void tally() {\n  for (unsigned i = 3; i >= 0; --i) {\n    emit(i);\n    if (0 == i) { break; }\n  }\n}';
  expect(checkSource(loop, 'probe.cpp', 'cpp')).toEqual([]);
  expect(checkSource(loop.replace('break;', 'continue;'), 'probe.cpp', 'cpp').map(d => d.rule_id)).toEqual(['CPP004']);
  expect(checkSource(loop.replace('if (0 == i) { break; }', 'continue;'), 'probe.cpp', 'cpp').map(d => d.rule_id)).toEqual(['CPP004']);
});

it('flags a widened mask only when it is used with a long operand in a bitwise operation', () => {
  const code = 'class Mask {\n  private final long bits;\n  Mask(int value) { this.bits = value; }\n' +
    '  long apply(long flags) { return flags & bits; }\n}';
  expect(checkSource(code, 'Probe.java', 'java').map(d => [d.rule_id, d.start_line])).toEqual([['JAVA012', 3]]);
  expect(checkSource(code.replace('= value', '= Integer.toUnsignedLong(value)'), 'Probe.java', 'java')).toEqual([]);
  expect(checkSource(code.replace('flags & bits', 'flags + bits'), 'Probe.java', 'java')).toEqual([]);
  expect(checkSource(code.replace('long flags)', 'long flags, long bits)'), 'Probe.java', 'java')).toEqual([]);
});
