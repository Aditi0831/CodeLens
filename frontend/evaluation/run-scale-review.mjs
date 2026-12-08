import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';
import { parser as cpp } from '@lezer/cpp';
import { parser as java } from '@lezer/java';
import { parser as javascript } from '@lezer/javascript';
import { parser as python } from '@lezer/python';

const sourcePath = new URL('../../evaluation/data/upstream-snippets.json', import.meta.url);
const output = process.argv[2] ?? '../evaluation/results-scale.json';
const million = process.argv.includes('--million');
const quick = process.argv.includes('--quick');
const target = million ? 250000 : 25000;
const upstreamPerProject = million ? 200 : 125;
const loadData = name => JSON.parse(readFileSync(new URL(name, sourcePath), 'utf8'));
const projects = loadData('upstream-snippets.json');
const knownFixes = million ? loadData('known-bug-pairs.json') : [];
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
  server: {middlewareMode: true, hmr: false, ws: false}, appType: 'custom',
});
try {
  const [{checkSource}, {scaleGenerators}, {corpus}, {reviewMatrix, variants}] = await Promise.all([
    server.ssrLoadModule(process.env.CODELENS_EVALUATION_REVIEWER ?? '/src/languages.ts'),
    server.ssrLoadModule('/src/review-scale-cases.ts'),
    server.ssrLoadModule('/src/review-corpus-cases.ts'),
    server.ssrLoadModule('/src/review-matrix-cases.ts'),
  ]);
  const generate = million ? (await server.ssrLoadModule('/src/review-million-cases.ts')).millionPairs :
    (language, n) => scaleGenerators[language](n);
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
  const fixReports = [];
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
      let previousCount = 0;
      for (const snippet of candidates) {
        if (seen.has(snippet.key)) continue;
        seen.add(snippet.key);
        if (million && previousCount++ < 125) continue;
        selected.push({...snippet, repo: project.repo, commit: project.commit});
        if (++count === upstreamPerProject) break;
      }
      if (count !== upstreamPerProject) throw new Error('Insufficient distinct snippets from ' + project.repo + ': ' + count);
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
    let pairedInputs = 0;
    for (const fix of knownFixes.filter(fix => fix.language === language)) {
      const files = [];
      for (const file of fix.files) {
        const pair = ['before', 'after'].map(stage => extractChange(file[stage], language));
        if (pair.some(item => !item)) continue;
        const keys = pair.map(item => hash(item.identity ?? item.code));
        if (keys[0] === keys[1] || keys.some(key => seen.has(key))) continue;
        pairedInputs += 2;
        keys.forEach(key => { seen.add(key); corpusFingerprint.update(key); });
        const results = pair.map(item => {
          const findings = findingsOf(item.code, language, file.path);
          const changed = new Set(item.changed.map(line => line - item.start + item.padding));
          return {
            revision: item.revision, firstLine: item.start, findingCount: findings.length,
            findingsNearChange: findings.filter(finding =>
              [finding.line, finding.line + 1, finding.line - 1].some(line => changed.has(line)))
              .map(finding => ({...finding, line: finding.line + item.start - item.padding})),
          };
        });
        files.push({path: file.path, before: results[0], after: results[1]});
      }
      fixReports.push({language, repo: fix.repo, commit: fix.commit, pull: fix.pull, files});
    }
    if (million) upstream[language].pairedInputs = pairedInputs;
    generated[language] = {total: 0, matched: 0, missing: 0, unexpected: 0, mismatch: 0};
    const counts = generated[language];
    const available = target - selected.length - pairedInputs;
    const limit = quick ? Math.min(320, available) : available;
    for (let variant = 0; counts.total < limit; variant++) {
      // Million-run values fall outside the range used by earlier runs.
      const n = million ? 19001 + variant * 5 : 1001 + variant * 13;
      const families = generate(language, n);
      for (const [name, defect, control, label] of families) {
        if (counts.total === limit) break;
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
    if (!quick && counts.total + selected.length + pairedInputs !== target) throw new Error('Unexpected corpus size for ' + language);
    console.log(language, counts.matched + '/' + counts.total, 'generated matches,', pairedInputs, 'bug-fix inputs');
  }
  const result = {fingerprint: corpusFingerprint.digest('hex'), generated, upstream, mismatches, upstreamReports, fixReports};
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

function extractChange(version, language) {
  const code = version.code.replace(/\r\n?/g, '\n');
  const lines = code.split('\n');
  const first = version.changed.find(line => /\w/.test(lines[line - 1] ?? '') &&
    !/^\s*(?:\/\/|\*|#)/.test(lines[line - 1])) ?? version.changed[0] ?? version.anchor;
  const changed = version.changed.length ? version.changed : first ? [first] : [];
  if (code.length <= 90000) return {...version, changed, code, start: 1, padding: 1};
  if (!first) return;
  const starts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1);
  const offset = starts[first - 1];
  const next = starts[first] ?? code.length;
  const tree = parsers[language].parse(code);
  const scope = [...walk(tree.topNode)].filter(node => units[language].test(node.name) &&
    node.to - node.from >= 20 && node.to - node.from <= 12000 && node.from < next && node.to > offset &&
    ![...walk(node)].some(child => child.type.isError))
    .sort((a, b) => (b.to - b.from) - (a.to - a.from))[0];
  if (!scope) return;
  let startIndex = first - 1;
  while (starts[startIndex] > scope.from) startIndex--;
  const indent = code.slice(starts[startIndex], scope.from);
  const padded = language === 'python' && /^[\t ]+$/.test(indent);
  const wrapper = language === 'java' && /^(?:MethodDeclaration|ConstructorDeclaration)$/.test(scope.name) ?
    'class Probe {\n' : padded ? 'if True:\n' + indent : '';
  return {...version, changed, identity: code.slice(scope.from, scope.to),
    code: wrapper + code.slice(scope.from, scope.to) + (wrapper.startsWith('class Probe') ? '\n}' : ''),
    start: startIndex + 1, padding: wrapper ? 2 : 1};
}
