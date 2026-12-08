import { expect, it } from 'vitest';
import { checkSource, detectLanguage, languageOptions, languages } from './languages';

it.each(languageOptions)('checks the %s example and reports real line evidence', language => {
  const filename = 'sample' + languages[language].extensions[0];
  const code = languages[language].sample;
  expect(detectLanguage(filename.toUpperCase())).toBe(language);
  const findings = checkSource(code, filename, language);
  expect(findings).not.toHaveLength(0);
  for (const finding of findings) {
    expect(code.split('\n')[finding.start_line - 1].trim()).toBe(finding.evidence);
    const source = language === 'python' ? 'CodeLens Python syntax rules' :
      ['cpp', 'java', 'javascript'].includes(language) ? 'CodeLens syntax rules' : 'CodeLens rules';
    expect(finding.sources).toEqual([source]);
  }
});

it('ignores line comments and does not flag strict JavaScript equality', () => {
  expect(checkSource('// use var x\nif (x === 1) {}', 'main.js', 'javascript')).toEqual([]);
});
