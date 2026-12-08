import { expect, it } from 'vitest';
import { checkSource } from './languages';
import { scaleGenerators } from './review-scale-cases';

it.each(Object.entries(scaleGenerators) as [keyof typeof scaleGenerators, (typeof scaleGenerators)['python']][])(
  'retains the %s scale benchmark rules in regular tests', (language, generate) => {
    for (const [name, defect, control, expected] of generate(733)) {
      const findings = checkSource(defect, 'probe', language);
      expect(findings.map(({rule_id, start_line}) => [rule_id, start_line]), name).toEqual([expected]);
      expect(checkSource(control, 'probe', language), name + ' control').toEqual([]);
    }
  },
);

it('leaves a C++ mixed signed and unsigned quotient alone', () => {
  expect(checkSource('int size() { return 16 / (-1 / 2U); }', 'probe.cpp', 'cpp')).toEqual([]);
});

it('distinguishes an own property from the prototype initializer', () => {
  const code = 'const row = {__proto__: null, ["__proto__"]: true};';
  expect(checkSource(code, 'probe.js', 'javascript')).toEqual([]);
});

it('leaves JavaScript typeof string comparisons clear', () => {
  expect(checkSource("const hasText = typeof value == 'string';", 'probe.js', 'javascript')).toEqual([]);
});
