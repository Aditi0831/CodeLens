import rules from '../../backend/app/language_rules.json';
import type { Finding } from './types';
import { checkPython } from './python-review';
import { reviewSyntax } from './syntax-review';

export const languages = rules;
export type Language = keyof typeof languages;
export const languageOptions = Object.keys(languages) as Language[];

const syntaxRules: Record<string, {title: string; explanation: string; fix: string}> = {
  CPP003: {
    title: 'Integer division or remainder by zero',
    explanation: 'In C++, dividing an integer by zero or taking its remainder with zero has undefined behavior.',
    fix: 'Use the intended nonzero divisor. If zero is possible, handle it before dividing.',
  },
  CPP004: {
    title: 'Unsigned countdown condition is always true',
    explanation: 'An unsigned index is always at least zero. Decrementing it at zero wraps to the largest value, so this condition never ends the loop.',
    fix: 'Count down with a strict positive bound, or use a signed index if you need to stop at -1.',
  },
  JAVA004: {
    title: 'Boolean assignment used as a condition',
    explanation: 'This condition assigns a boolean literal and then tests the assigned value. It can make the branch always or never run.',
    fix: 'Test the boolean directly or use == if you intended a comparison. Make an intentional assignment explicit.',
  },
  JAVA005: {
    title: 'Integer division or remainder by zero',
    explanation: 'Java integer division and remainder by zero raise ArithmeticException.',
    fix: 'Use the intended nonzero divisor. If zero is possible, handle it before dividing.',
  },
  JS004: {
    title: 'Return value lost after line break',
    explanation: 'A line break after return ends the statement. This function returns undefined and the following value is unreachable.',
    fix: 'Start the return expression on the same line as return, or put its opening parenthesis on that line.',
  },
  JS005: {
    title: 'Comparison with a fresh array or object',
    explanation: 'Each literal creates a distinct object. An identity comparison cannot check the contents of an array or object.',
    fix: 'Check the length, keys, or relevant fields. Compare against a saved reference only if identity is intended.',
  },
  JS006: {
    title: 'Equality comparison with NaN',
    explanation: 'NaN is unequal to every value, including itself. Equality cannot determine whether a value is NaN.',
    fix: 'Use Number.isNaN(value), or negate that check if you want to reject NaN.',
  },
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
      const base = rules.find(item => item.id === ruleId);
      const rule = base ?? syntaxRules[ruleId];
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
        category: base?.category ?? 'bug', severity: base?.severity ?? 'medium', title: rule.title,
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
