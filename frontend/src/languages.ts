import rules from '../../backend/app/language_rules.json';
import type { Finding } from './types';
import { checkPython } from './python-review';
import { reviewSyntax } from './syntax-review';

export const languages = rules;
export type Language = keyof typeof languages;
export const languageOptions = Object.keys(languages) as Language[];

const returnValueRule = {
  id: 'JS004', category: 'bug', severity: 'medium', title: 'Return value lost after line break',
  explanation: 'A line break after return ends the statement. The function returns undefined and the following object-like block is unreachable.',
  fix: 'Put the opening { on the same line as return, or start a parenthesized expression on that line.',
};

export function detectLanguage(filename: string): Language | undefined {
  const extension = filename.toLowerCase().match(/\.[^.\/]+$/)?.[0];
  return languageOptions.find(language =>
    languages[language].extensions.some(value => value === extension));
}

export function checkSource(code: string, filename: string, language: Language): Finding[] {
  if (language === 'python') return checkPython(code.replace(/\r\n?/g, '\n'), filename);
  const rules = languages[language].rules.map(([id, pattern, category, severity, title, explanation, fix]) =>
    ({ id, pattern, category, severity, title, explanation, fix }));
  if (language === 'cpp' || language === 'java' || language === 'javascript') {
    const source = code.replace(/\r\n?/g, '\n');
    const lines = source.split('\n');
    const starts = [0];
    for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1);
    const findings = new Map<string, Finding>();
    reviewSyntax(source, language, (ruleId, offset, details) => {
      const rule = ruleId === returnValueRule.id ? returnValueRule : rules.find(item => item.id === ruleId);
      if (!rule) return;
      let low = 0;
      let high = starts.length;
      while (low + 1 < high) {
        const middle = (low + high) >>> 1;
        if (starts[middle] <= offset) low = middle;
        else high = middle;
      }
      const line = low + 1;
      const id = ruleId + '-' + line;
      findings.set(id, {
        id, path: filename, start_line: line, end_line: line,
        category: rule.category, severity: rule.severity, title: rule.title,
        explanation: details?.explanation ?? rule.explanation, suggested_fix: details?.fix ?? rule.fix,
        evidence: lines[low].trim(), rule_id: ruleId, assumptions: '',
        verification_test: '', sources: ['CodeLens syntax rules'], validation: 'evidence_matched', feedback: null,
      });
    });
    return Array.from(findings.values()).sort((a, b) => a.start_line - b.start_line);
  }
  const patterns = rules.map(rule => ({...rule, pattern: new RegExp(rule.pattern)}));
  const patternFindings = code.split(/\r\n|\r|\n/).flatMap((line, index) => {
    const evidence = line.trim();
    const comment = /^(\/\/|\/\*|\*(\s|\/|$))/.test(evidence);
    if (!evidence || comment) return [];
    return patterns.filter(rule => rule.pattern.test(line)).map(rule => ({
      id: rule.id + '-' + (index + 1), path: filename, start_line: index + 1, end_line: index + 1,
      category: rule.category, severity: rule.severity, title: rule.title,
      explanation: rule.explanation, evidence, suggested_fix: rule.fix, rule_id: rule.id,
      assumptions: 'Pattern-based finding. Check its context before making changes.',
      verification_test: '', sources: ['CodeLens rules'], validation: 'evidence_matched', feedback: null,
    }));
  });
  return patternFindings;
}
