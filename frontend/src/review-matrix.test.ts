import { expect, it } from 'vitest';
import { checkSource, languages } from './languages';
import { reviewMatrix, variants } from './review-matrix-cases';
import earlierBenchmark from './review-benchmark-cases.json';

const languageNames = Object.keys(reviewMatrix) as (keyof typeof reviewMatrix)[];
const cases = languageNames.flatMap(language => reviewMatrix[language].flatMap(([name, build, expected]) =>
  variants.map(sample => [language, name, sample.value, build(sample), expected] as const)));

it('contains 250 new snippets per language with no exact repeats', () => {
  const previous = new Set(Object.values(earlierBenchmark).flatMap(group => group.map(row => row[1])));
  expect(languageNames.map(language => cases.filter(row => row[0] === language).length)).toEqual([250, 250, 250, 250]);
  expect(new Set(cases.map(row => row[3])).size).toBe(1000);
  expect(cases.filter(row => previous.has(row[3]))).toEqual([]);
});

it.each(cases)('%s: %s (%s)', (language, _name, _variant, source, expected) => {
  const filename = 'matrix' + languages[language].extensions[0];
  const findings = checkSource(source, filename, language);
  expect(findings.map(({rule_id, start_line}) => [rule_id, start_line])).toEqual(expected ? [expected] : []);
  for (const finding of findings) {
    expect(finding.path).toBe(filename);
    expect(finding.evidence).toBe(source.split('\n')[finding.start_line - 1].trim());
  }
});

it('does not infer the type of a shadowed C++ local from an outer parameter', () => {
  const code = 'void calculate(int amount) {\n    { auto amount = 0.5; amount /= 0; }\n}';
  expect(checkSource(code, 'matrix.cpp', 'cpp')).toEqual([]);
});

it('resolves the enclosing JavaScript binding when a function starts at offset zero', () => {
  const code = 'function matches(value) { return value === NaN; }\nconst NaN = 10;';
  expect(checkSource(code, 'matrix.js', 'javascript')).toEqual([]);
});
