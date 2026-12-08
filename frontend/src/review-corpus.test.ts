import { expect, it } from 'vitest';
import { checkSource, languages } from './languages';
import { corpus } from './review-corpus-cases';
import earlier from './review-benchmark-cases.json';
import { reviewMatrix, variants } from './review-matrix-cases';

const languageNames = Object.keys(corpus) as (keyof typeof corpus)[];

it('has 10,000 distinct inputs with no repeats from earlier benchmarks', () => {
  const previous = new Set(Object.values(earlier).flatMap(group => group.map(row => row[1])));
  for (const patterns of Object.values(reviewMatrix)) {
    for (const [, make] of patterns) for (const variant of variants) previous.add(make(variant));
  }
  const sources = Object.values(corpus).flat();
  expect(languageNames.map(language => corpus[language].length)).toEqual([2500, 2500, 2500, 2500]);
  expect(sources.filter(([, source]) => previous.has(source))).toEqual([]);
  const unique = new Map<string, string>();
  for (const [name, source] of sources) {
    expect(unique.get(source), name).toBeUndefined();
    unique.set(source, name);
  }
  expect(unique.size).toBe(10000);
});

it('does not treat JavaScript bracket strings containing spaces as built-in properties', () => {
  expect(checkSource('const known = value === Number["Na N"];', 'matrix.js', 'javascript')).toEqual([]);
});

for (const language of languageNames) {
  it(language + ': matches expected findings on 2,500 snippets', () => {
    const mismatches = [];
    for (const [name, code, expected] of corpus[language]) {
      const filename = 'corpus' + languages[language].extensions[0];
      const findings = checkSource(code, filename, language);
      const actual = findings.map(f => [f.rule_id, f.start_line]);
      const lines = code.split('\n');
      const evidenceMatches = findings.every(f =>
        f.path === filename && f.evidence === lines[f.start_line - 1]?.trim() && Boolean(f.explanation));
      if (!evidenceMatches || JSON.stringify(actual) !== JSON.stringify(expected ? [expected] : [])) {
        mismatches.push({name, expected, actual, evidenceMatches});
      }
    }
    const examples = new Map(mismatches.map(({name, ...details}) => [name.replace(/ \d+$/, ''), details]));
    expect(mismatches.length, JSON.stringify(Object.fromEntries(examples), null, 2)).toBe(0);
  });
}
