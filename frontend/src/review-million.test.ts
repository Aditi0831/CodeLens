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
