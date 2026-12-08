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
  CPP005: {
    title: 'Boolean assignment used as a condition',
    explanation: 'The condition sets the variable to a boolean literal and tests that literal. This can make the branch always or never run.',
    fix: 'Use a comparison or test the variable directly. Put an intentional assignment on its own line.',
  },
  CPP006: {
    title: 'Smart pointer deleter does not match allocation',
    explanation: 'A scalar allocation requires delete, while an array allocation requires delete[]. This ownership declaration selects the wrong default deleter.',
    fix: 'Match the smart pointer type to the allocation, or use a container or a matching make_unique or make_shared overload.',
  },
  CPP007: {
    title: 'Index outside a fixed-size array',
    explanation: 'The constant index falls outside this std::array.',
    fix: 'Use an index from zero through size minus one, or check the index before accessing the array.',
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
  JAVA006: {
    title: 'Index outside a newly created array',
    explanation: 'The constant index falls outside the array and raises ArrayIndexOutOfBoundsException.',
    fix: 'Use an index from zero through length minus one, or check the index before accessing the array.',
  },
  JAVA007: {
    title: 'Identity comparison with a newly created array',
    explanation: 'The new array is a distinct object. Comparing its reference with another array cannot compare their elements.',
    fix: 'Use Arrays.equals for elements or Arrays.deepEquals for nested arrays when comparing contents.',
  },
  JAVA008: {
    title: 'Negative array dimension',
    explanation: 'Creating an array with a negative dimension raises NegativeArraySizeException.',
    fix: 'Use a nonnegative length or validate the dimension before allocating the array.',
  },
  JAVA009: {
    title: 'Equality comparison with a NaN constant',
    explanation: 'Floating-point NaN never compares equal, even to itself.',
    fix: 'Use Double.isNaN or Float.isNaN when checking for a NaN value.',
  },
  JAVA010: {
    title: 'Absolute value overflows for the minimum integer',
    explanation: 'The positive magnitude of the most negative signed integer is outside the original type, so Math.abs returns the same negative value.',
    fix: 'Handle the minimum value explicitly, or widen to a type that can represent its magnitude before taking the absolute value.',
  },
  JAVA011: {
    title: 'Integer addition can overflow a range check',
    explanation: 'An int sum can wrap before it is used as a bound. This can bypass the check or supply a negative upper limit.',
    fix: 'Widen before adding, check the operands before adding, or use a subtraction-based bound after validating the inputs.',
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
  JS007: {
    title: 'typeof compared with the undefined value',
    explanation: 'typeof returns a string. Comparing it with the value undefined cannot detect a missing variable.',
    fix: 'Compare the result with the string "undefined".',
  },
  JS008: {
    title: 'Chained JavaScript comparison',
    explanation: 'The first comparison returns a boolean. The next comparison uses that boolean instead of the original value.',
    fix: 'Write the comparisons separately and combine them with && to check a range.',
  },
  JS009: {
    title: 'Grouping ends the optional chain',
    explanation: 'The grouped optional expression can evaluate to undefined. The following access or call is unconditional and can throw TypeError.',
    fix: 'Continue the optional chain with ?., or handle the missing value before using it.',
  },
  JS010: {
    title: 'Duplicate object property',
    explanation: 'The later property definition replaces an earlier definition with the same key.',
    fix: 'Keep a single definition or use distinct property names. A getter and setter may share a name.',
  },
  JS011: {
    title: 'NaN cannot match a switch case',
    explanation: 'A switch matches case values using strict equality, and NaN is unequal to itself.',
    fix: 'Test the switch value with Number.isNaN before the switch.',
  },
  JAVA012: {
    title: 'Sign extension can change a widened bit mask',
    explanation: 'Java sign-extends an int assigned to a long. A mask with bit 31 set can therefore affect the upper 32 bits when combined with a long operand.',
    fix: 'Use Integer.toUnsignedLong(value) to keep the mask in the low 32 bits. If callers supply 64-bit masks, accept a long parameter instead.',
  },
  JS012: {
    title: 'Impossible typeof result',
    explanation: 'The string in this comparison is not one of the values returned by typeof, so the comparison is constant.',
    fix: 'Use a valid typeof tag or a predicate such as Array.isArray when checking a more specific type.',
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
