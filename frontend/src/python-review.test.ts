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

const studentStats = [
  'def calculate_student_stats(scores=[]):  # Bug 1',
  '    total = 0',
  '    for i in range(len(scores) + 1):  # Bug 2',
  '        total += scores[i]',
  '',
  '    average = total / len(scores)  # Bug 3',
  '',
  '    if average = 100:  # Bug 4',
  '        grade = "A+"',
  '    elif average >= 60:',
  '        grade = "Pass"',
  '    else:',
  '        grade = "Fail"',
  '',
  '    return "Average: " + average + ", Grade: " + grade  # Bug 5',
  '',
  '# Example call',
  'print(calculate_student_stats([85, 90, 95]))',
].join('\n');

describe('Python review evidence', () => {
  const inventory = [
    'class InventoryManager:',
    '    items = {}',
    '',
    '    def __init__(self, store_name):',
    '        self.store_name = store_name',
    '',
    '    def add_stock(self, item_name, quantity):',
    '        if item_name in self.items:',
    '            self.items[item_name] += quantity',
    '        else:',
    '            self.items[item_name] = quantity',
    '',
    '    def clear_out_of_stock(self):',
    '        for item, qty in self.items.items():',
    '            if qty <= 0:',
    '                del self.items[item]',
    '',
    '    def export_backup(self):',
    '        backup = self.items',
    '        backup["backup_store"] = self.store_name',
    '        return backup',
  ].join('\n');

  it('reports three distinct inventory issues with exact source lines', () => {
    const expected = [['PY008', 2], ['PY009', 16], ['PY010', 20]];
    expect(review(inventory).map(f => [f.rule_id, f.start_line])).toEqual(expected);
    const renamed = inventory.replaceAll('InventoryManager', 'Tracker').replaceAll('self.items', 'tracker.stock')
      .replaceAll('    items = {}', '    stock = {}').replaceAll('self', 'tracker').replaceAll('backup', 'exported');
    expect(review(renamed).map(f => [f.rule_id, f.start_line])).toEqual(expected);
  });

  it('leaves per-instance collections, snapshot iteration and copied exports alone', () => {
    const corrected = inventory.replace('    items = {}\n\n', '')
      .replace('        self.store_name = store_name', '        self.store_name = store_name\n        self.items = {}')
      .replace('in self.items.items():', 'in list(self.items.items()):')
      .replace('backup = self.items', 'backup = self.items.copy()');
    expect(ruleIds(corrected)).toEqual([]);
  });

  it.each([
    ['parameter with a live view', 'def clean(records):\n    alias = records\n    for key in alias.keys():\n        records.pop(key)'],
    ['direct local dictionary iteration', 'd = {"x": 1}\nfor key in d:\n    del d[key]'],
    ['a set iterator', 'values = {1, 2}\nfor value in values:\n    values.discard(value)'],
    ['per-instance dictionary with a direct iterator', 'class Box:\n    def __init__(self):\n        self.data = {}\n    def trim(self):\n        for key in self.data:\n            del self.data[key]'],
  ])('detects resizing through %s', (_name, code) => {
    expect(ruleIds(code)).toEqual(['PY009']);
  });

  it('does not treat an intentionally shared ClassVar as accidental', () => {
    expect(ruleIds('class Cache:\n    records: ClassVar[dict] = {}\n    def clear(self):\n        self.records.clear()')).toEqual([]);
  });

  it('reports all five findings even when a condition has invalid syntax', () => {
    const expected = [['PY001', 1], ['PY004', 3], ['PY005', 6], ['PY006', 8], ['PY007', 15]];
    const findings = review(studentStats);
    expect(findings.map(f => [f.rule_id, f.start_line])).toEqual(expected);
    expect(findings.every(f => f.evidence === studentStats.split('\n')[f.start_line - 1].trim())).toBe(true);
    expect(findings[3].suggested_fix).toContain('==');
    expect(findings[4].explanation).toContain('TypeError');
    expect(review(studentStats.replace(/ {2}# Bug \d/g, '').replaceAll('average', 'mean')).map(f => [f.rule_id, f.start_line]))
      .toEqual(expected);
  });

  it('finds the four remaining issues after the comparison is fixed', () => {
    expect(ruleIds(studentStats.replace('average = 100', 'average == 100')))
      .toEqual(['PY001', 'PY004', 'PY005', 'PY007']);
  });

  it('does not flag the corrected stats function', () => {
    const corrected = [
      'def calculate_student_stats(scores=None):',
      '    if not scores:',
      '        return "No scores"',
      '    average = sum(scores) / len(scores)',
      '    if average == 100:',
      '        grade = "A+"',
      '    elif average >= 60:',
      '        grade = "Pass"',
      '    else:',
      '        grade = "Fail"',
      '    return f"Average: {average}, Grade: {grade}"',
    ].join('\n');
    expect(ruleIds(corrected)).toEqual([]);
  });

  it('reports unrelated syntax errors and keeps checking complete statements', () => {
    expect(review('print("Total: " + 3)\nvalue =\nprint("Count: " + 9)').map(f => [f.rule_id, f.start_line]))
      .toEqual([['PY007', 1], ['PY006', 2], ['PY007', 3]]);
  });

  it('identifies assignments in other conditions without reading bug comments', () => {
    const code = 'while (flag = 0):\n    break\nif done:\n    pass\nelif flag = 1:\n    pass';
    expect(review(code).map(f => [f.rule_id, f.start_line, f.title])).toEqual([
      ['PY006', 1, 'Assignment in a condition'],
      ['PY006', 5, 'Assignment in a condition'],
    ]);
  });

  it('keeps numeric facts only when all continuing branches agree', () => {
    const branches = 'n = 1\nif ready:\n    n = 2\nelif skip:\n    n = "done"\nelse:\n    n = 3\nprint("Value: " + n)';
    expect(ruleIds(branches)).toEqual([]);
    expect(ruleIds(branches.replace('n = "done"', 'n = 4'))).toEqual(['PY007']);
  });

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
    ['valid Python conditions', 'if all(x == 1 for x in rows) and use(default=1):\n    pass\nif (total := 1):\n    pass'],
    ['text conversion and formatting', 'n = 2\nprint("Count: " + str(n), f"Count: {n}")'],
    ['division of unknown types', 'def label(value):\n    result = value / len(items)\n    return "Result: " + result'],
    ['reassignment in a condition', 'n = 1\nif (n := "done"):\n    pass\nprint("Value: " + n)'],
    ['existing dictionary key updates', 'd = {"x": 1}\nfor key in d:\n    d[key] += 1'],
    ['dictionary deletion followed by an unconditional break', 'd = {"x": 1}\nfor key in d:\n    del d[key]\n    break'],
    ['dictionary copy iterator', 'd = {"x": 1}\nfor key in d.copy():\n    del d[key]'],
    ['different object after rebinding', 'for key in obj.data.keys():\n    obj = other\n    obj.data.pop(key)'],
    ['dictionary alias rebound before editing', 'class Box:\n    def snapshot(self):\n        out = self.data\n        out = dict(out)\n        out["label"] = "x"\n        return out'],
    ['class collection shadowed before mutation', 'class B:\n    field = []\n    def reset(this):\n        this.field = []\n        this.field.append(1)'],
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
