import { describe, expect, it } from 'vitest';
import { checkSource } from './languages';

const review = (source: string) => checkSource(source, 'snippet.py', 'python');
const ruleIds = (source: string) => review(source).map(finding => finding.rule_id);

const original = [
  'def process_scores(new_score, scores=[]):',
  '    # Bug 1: mutable default',
  '    scores.append(new_score)',
  '',
  '    # Bug 2: removal while iterating',
  '    for score in scores:',
  '        if score < 50:',
  '            scores.remove(score)',
  '',
  '    # Bug 3: off-by-one',
  '    total = 0',
  '    for i in range(len(scores) + 1):',
  '        total += scores[i]',
  '',
  '    return total / len(scores)',
  '',
  'print(process_scores(40))',
  'print(process_scores(30))',
  'print(process_scores(80))',
].join('\n');

describe('Python review evidence', () => {
  it('reports exactly four findings on the submitted example', () => {
    const findings = review(original);
    expect(findings.map(({rule_id, start_line, evidence}) => [rule_id, start_line, evidence])).toEqual([
      ['PY001', 1, 'def process_scores(new_score, scores=[]):'],
      ['PY003', 8, 'scores.remove(score)'],
      ['PY004', 12, 'for i in range(len(scores) + 1):'],
      ['PY005', 15, 'return total / len(scores)'],
    ]);
    expect(new Set(findings.map(finding => finding.suggested_fix)).size).toBe(4);
    expect(findings[1].suggested_fix).toContain('iterate over a copy');
    expect(findings[2].explanation).toContain('range excludes its stop value');
    expect(findings[2].explanation).toContain('any length');
    expect(findings[3].explanation).toContain('ZeroDivisionError');
    expect(findings[3].suggested_fix).toContain('before dividing');
    expect(findings.every(finding => finding.verification_test)).toBe(true);
  });

  it('finds the same issues after renaming identifiers and removing comments', () => {
    const renamed = original.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
      .replaceAll('process_scores', 'average').replaceAll('scores', 'measurements')
      .replaceAll('new_score', 'value').replace(/\bscore\b/g, 'reading');
    expect(ruleIds(renamed)).toEqual(['PY001', 'PY003', 'PY004', 'PY005']);
  });

  it('does not report the four issues in the corrected function', () => {
    expect(ruleIds([
      'def process_scores(new_score, scores=None):',
      '    values = [] if scores is None else list(scores)',
      '    values.append(new_score)',
      '    passing = [score for score in values if score >= 50]',
      '    if not passing:',
      '        return 0.0',
      '    return sum(passing) / len(passing)',
    ].join('\n'))).toEqual([]);
  });

  it.each([
    ['copy iteration', 'for person in people[:]:\n    people.remove(person)'],
    ['different collection', 'for person in people:\n    other.remove(person)'],
    ['intentional terminal loop', 'for i in range(len(people) + 1):\n    if i == len(people):\n        break\n    print(people[i])'],
    ['no indexed read', 'for i in range(len(people) + 1):\n    print(i)'],
    ['guarded conditional', 'rows = [x for x in values if x]\nprint(sum(rows)/len(rows) if rows else 0)'],
    ['known nonempty list', 'rows = [4, 5]\nprint(sum(rows)/len(rows))'],
    ['guarded short circuit', 'rows = []\nprint(rows and sum(rows)/len(rows))'],
    ['code inside a string or comment', '"""def fake(a=[]): pass"""\n# def fake(a=[]): pass'],
    ['exception handler inside a string', 'example = """\nexcept:\n    pass\n"""'],
  ])('avoids false positives for %s', (_name, code) => {
    expect(ruleIds(code)).toEqual([]);
  });

  it('detects mutation through enumerate, typed nonempty defaults and an independent empty denominator', () => {
    expect(ruleIds('def go(items: list = [1]):\n    for i, item in enumerate(items):\n        items.pop(i)\n    values = []\n    return 1 / len(values)'))
      .toEqual(['PY001', 'PY003', 'PY005']);
  });

  it('reports an actual bare handler and recognizes a specific handler', () => {
    const source = 'try:\n    read_file()\nexcept FileNotFoundError:\n    use_default()\nexcept:  # fallback\n    log_error()';
    expect(review(source).map(({rule_id, start_line, category}) => [rule_id, start_line, category]))
      .toEqual([['PY002', 5, 'maintainability']]);
  });
});
