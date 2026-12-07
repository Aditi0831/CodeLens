import rules from '../../backend/app/language_rules.json';
import type { Finding } from './types';
import { checkPython } from './python-review';

export const languages = rules;
export type Language = keyof typeof languages;
export const languageOptions = Object.keys(languages) as Language[];

export function detectLanguage(filename: string): Language | undefined {
  const extension = filename.toLowerCase().match(/\.[^.\/]+$/)?.[0];
  return languageOptions.find(language =>
    languages[language].extensions.some(value => value === extension));
}

export function checkSource(code: string, filename: string, language: Language): Finding[] {
  const syntaxFindings = language === 'python' ? checkPython(code.replace(/\r\n?/g, '\n'), filename) : [];
  const rules = languages[language].rules.filter(([id]) => language !== 'python' || id !== 'PY001').map(([id, pattern, category, severity, title, explanation, fix]) =>
    ({ id, pattern: new RegExp(pattern), category, severity, title, explanation, fix }));
  const patternFindings = code.split(/\r\n|\r|\n/).flatMap((line, index) => {
    const evidence = line.trim();
    const comment = /^(\/\/|\/\*|\*(\s|\/|$))/.test(evidence) || (language === 'python' && evidence.startsWith('#'));
    if (!evidence || comment) return [];
    return rules.filter(rule => rule.pattern.test(line)).map(rule => ({
      id: rule.id + '-' + (index + 1), path: filename, start_line: index + 1, end_line: index + 1,
      category: rule.category, severity: rule.severity, title: rule.title,
      explanation: rule.explanation, evidence, suggested_fix: rule.fix, rule_id: rule.id,
      assumptions: 'Pattern-based finding. Check its context before making changes.',
      verification_test: '', sources: ['CodeLens rules'], validation: 'evidence_matched', feedback: null,
    }));
  });
  return [...syntaxFindings, ...patternFindings].sort((a, b) => a.start_line - b.start_line);
}
