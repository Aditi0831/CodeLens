import { expect, it } from 'vitest';
import { checkSource, languages } from './languages';
import benchmark from './review-benchmark-cases.json';

type BenchmarkCase = [name: string, source: string, expected?: [rule: string, line: number]];
const entries = Object.entries(benchmark) as [keyof typeof benchmark, BenchmarkCase[]][];
const cases = entries.flatMap(([language, snippets]) =>
  snippets.map(([name, source, expected]) => [language, name, source, expected] as const));

it('contains 25 distinct snippets for each of the four languages', () => {
  expect(entries.map(([, snippets]) => snippets.length)).toEqual([25, 25, 25, 25]);
  expect(new Set(cases.map(([, , source]) => source)).size).toBe(100);
});

it.each(cases)('%s: %s', (language, _name, source, expected) => {
  const filename = 'benchmark' + languages[language].extensions[0];
  const findings = checkSource(source, filename, language);
  expect(findings.map(({rule_id, start_line}) => [rule_id, start_line])).toEqual(expected ? [expected] : []);
  for (const finding of findings) {
    expect(finding.path).toBe(filename);
    expect(finding.evidence).toBe(source.split('\n')[finding.start_line - 1].trim());
  }
});
