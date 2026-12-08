import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';
import { parser as cpp } from '@lezer/cpp';
import { parser as java } from '@lezer/java';
import { parser as javascript } from '@lezer/javascript';
import { parser as python } from '@lezer/python';

const sourcePath = new URL('../../evaluation/data/upstream-snippets.json', import.meta.url);
const output = process.argv[2] ?? '../evaluation/results-scale.json';
const projects = JSON.parse(readFileSync(sourcePath, 'utf8'));
const parsers = {python, cpp, java, javascript};
const units = {
  python: /^(?:FunctionDefinition|ClassDefinition|IfStatement|ForStatement|WhileStatement|TryStatement|AssignStatement|ReturnStatement|ExpressionStatement|WithStatement|DecoratedStatement)$/,
  cpp: /^(?:FunctionDefinition|Declaration|ForStatement|IfStatement|WhileStatement|ReturnStatement|ExpressionStatement|StructSpecifier|ClassSpecifier)$/,
  java: /^(?:MethodDeclaration|ConstructorDeclaration|FieldDeclaration|ForStatement|IfStatement|WhileStatement|ReturnStatement|ExpressionStatement|LocalVariableDeclaration|ClassDeclaration)$/,
  javascript: /^(?:FunctionDeclaration|FunctionExpression|ArrowFunction|VariableDeclaration|ForStatement|IfStatement|WhileStatement|ReturnStatement|ExpressionStatement|ClassDeclaration)$/,
};
const hash = source => createHash('sha256').update(source).digest('hex');
const filename = {python: 'probe.py', cpp: 'probe.cpp', java: 'Probe.java', javascript: 'probe.js'};
const languageNames = Object.keys(parsers);
const server = await createServer({
  configFile: false, optimizeDeps: {noDiscovery: true, include: []},
  server: {middlewareMode: true, hmr: false}, appType: 'custom',
});
try {
  const [{checkSource}, {scaleGenerators}, {corpus}, {reviewMatrix, variants}] = await Promise.all([
    server.ssrLoadModule('/src/languages.ts'),
    server.ssrLoadModule('/src/review-scale-cases.ts'),
    server.ssrLoadModule('/src/review-corpus-cases.ts'),
    server.ssrLoadModule('/src/review-matrix-cases.ts'),
  ]);
  const earlier = JSON.parse(readFileSync(new URL('../src/review-benchmark-cases.json', import.meta.url), 'utf8'));
  const seen = new Set([...Object.values(earlier).flat(), ...Object.values(corpus).flat()].map(row => hash(row[1])));
  for (const families of Object.values(reviewMatrix)) {
    for (const [, make] of families) for (const variant of variants) seen.add(hash(make(variant)));
  }
  const findingsOf = (code, language, path = filename[language]) => checkSource(code, path, language).map(finding => ({
    rule: finding.rule_id, line: finding.start_line, evidence: finding.evidence,
  }));
  const generated = {};
  const upstream = {};
  const mismatches = [];
  const upstreamReports = [];
  const corpusFingerprint = createHash('sha256');
  for (const language of languageNames) {
    const selected = [];
    const projectNames = [];
    for (const project of projects.filter(project => project.language === language)) {
      const candidates = [];
      for (const file of project.files) {
        const code = file.code.replace(/\r\n?/g, '\n');
        const lineStarts = [0];
        for (let i = 0; i < code.length; i++) if (code[i] === '\n') lineStarts.push(i + 1);
        const lineAt = offset => {
          let low = 0, high = lineStarts.length;
          while (low + 1 < high) {
            const mid = (low + high) >>> 1;
            if (lineStarts[mid] <= offset) low = mid;
            else high = mid;
          }
          return low + 1;
        };
        parsers[language].parse(code).iterate({enter(node) {
          if (!units[language].test(node.name) || node.to - node.from < 18 || node.to - node.from > 3000) return;
          if ([...walk(node.node)].some(child => child.type.isError)) return;
          const snippet = code.slice(node.from, node.to);
          if (snippet.split('\n').length > 60) return;
          const line = lineAt(node.from);
          const indent = code.slice(lineStarts[line - 1], node.from);
          const padding = language === 'python' && /^\s+$/.test(indent) ? indent : '';
          candidates.push({code: snippet, key: hash(snippet), path: file.path, line, padding});
        }});
      }
      candidates.sort((a, b) => a.key.localeCompare(b.key));
      let count = 0;
      for (const snippet of candidates) {
        if (seen.has(snippet.key)) continue;
        seen.add(snippet.key);
        selected.push({...snippet, repo: project.repo, commit: project.commit});
        if (++count === 125) break;
      }
      if (count !== 125) throw new Error('Insufficient distinct snippets from ' + project.repo + ': ' + count);
      projectNames.push({repo: project.repo, commit: project.commit, count});
    }
    upstream[language] = {total: selected.length, flagged: 0, findings: 0, projects: projectNames};
    for (const snippet of selected) {
      // Preserve the original indentation and multiline strings in nested Python excerpts.
      const source = snippet.padding ? 'if True:\n' + snippet.padding + snippet.code : snippet.code;
      const findings = findingsOf(source, language, snippet.path)
        .map(finding => ({...finding, line: finding.line - Number(Boolean(snippet.padding))}));
      corpusFingerprint.update(snippet.key);
      if (findings.length) {
        upstream[language].flagged++;
        upstream[language].findings += findings.length;
        upstreamReports.push({...snippet, language, findings});
      }
    }
    generated[language] = {total: 0, matched: 0, missing: 0, unexpected: 0, mismatch: 0};
    const counts = generated[language];
    for (let variant = 0; variant < 1238; variant++) {
      const n = 1001 + variant * 13;
      const families = scaleGenerators[language](n);
      // Five families get one fewer pair so each language contributes 24,750 generated cases.
      for (const [index, [name, defect, control, label]] of families.entries()) {
        if (variant === 1237 && index >= 5) continue;
        for (const [source, expected] of [[defect, [label]], [control, []]]) {
          const key = hash(source);
          if (seen.has(key)) throw new Error('Repeated snippet: ' + language + ' ' + name);
          seen.add(key);
          corpusFingerprint.update(key);
          counts.total++;
          const findings = findingsOf(source, language);
          const actual = findings.map(finding => [finding.rule, finding.line]);
          if (JSON.stringify(actual) === JSON.stringify(expected) &&
              findings.every(finding => source.split('\n')[finding.line - 1]?.trim() === finding.evidence)) {
            counts.matched++;
          } else {
            const kind = actual.length === 0 ? 'missing' : expected.length === 0 ? 'unexpected' : 'mismatch';
            counts[kind]++;
            const existing = mismatches.find(entry => entry.language === language && entry.name === name && entry.kind === kind);
            if (existing) existing.count++;
            else mismatches.push({language, name, kind, count: 1, source, expected, actual});
          }
        }
      }
    }
    if (counts.total + selected.length !== 25000) throw new Error('Unexpected corpus size for ' + language);
  }
  const result = {fingerprint: corpusFingerprint.digest('hex'), generated, upstream, mismatches, upstreamReports};
  writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({fingerprint: result.fingerprint, generated, upstream}, null, 2));
  if (mismatches.length) process.exitCode = 1;
} finally {
  await server.close();
}

function* walk(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    yield node;
    for (let child = node.lastChild; child; child = child.prevSibling) stack.push(child);
  }
}
