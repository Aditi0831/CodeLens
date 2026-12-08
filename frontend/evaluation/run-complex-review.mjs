import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';
import { complexProgram } from './complex-programs.mjs';

const [output, sizeArg = '250000', onlyLanguage, shardArg = '0', shardsArg = '1'] = process.argv.slice(2);
const count = Number(sizeArg);
const shard = Number(shardArg);
const shards = Number(shardsArg);
const names = {python: 'report.py', cpp: 'report.cpp', java: 'Report.java', javascript: 'report.js'};
if (!output || !Number.isSafeInteger(count) || count < 2 || (onlyLanguage && !Object.hasOwn(names, onlyLanguage)) ||
    !Number.isSafeInteger(shards) || !Number.isSafeInteger(shard) || shard < 0 || shard >= shards || (shards > 1 && !onlyLanguage)) {
  throw new Error('Usage: node evaluation/run-complex-review.mjs <output.json> [cases-per-language] [language] [shard-index] [shard-count]');
}
const inputData = file => JSON.parse(readFileSync(new URL('../../evaluation/data/' + file, import.meta.url), 'utf8'));
const upstream = inputData('upstream-snippets.json');
const historical = inputData('complex-bug-pairs.json');
const previous = inputData('known-bug-pairs.json');
const exclusions = new Set(previous.flatMap(fix => fix.files.flatMap(file =>
  ['before', 'after'].map(stage => hash(file[stage].code.replace(/\r\n?/g, '\n'))))));
function hash(source) {
  return createHash('sha256').update(source).digest('hex');
}
const server = await createServer({configFile: false, optimizeDeps: {noDiscovery: true, include: []},
  server: {middlewareMode: true, hmr: false, ws: false}, appType: 'custom'});
try {
  const {checkSource} = await server.ssrLoadModule(process.env.CODELENS_EVALUATION_REVIEWER ?? '/src/languages.ts');
  const result = {};
  const publishedSource = new Set(exclusions);
  function inspect(source, language, path) {
    return checkSource(source, path, language).map(finding =>
      ({rule: finding.rule_id, line: finding.start_line, evidence: finding.evidence}));
  }
  for (const language of onlyLanguage ? [onlyLanguage] : Object.keys(names)) {
    const seen = new Set();
    let fingerprint = createHash('sha256');
    const remember = source => {
      const digest = hash(source);
      if (seen.has(digest) || publishedSource.has(digest)) return false;
      seen.add(digest);
      fingerprint.update(digest);
      return true;
    };
    const caseResults = {total: 0, historicalInputs: 0, generated: 0, matches: 0, missing: 0, unexpected: 0, mismatched: 0,
      minLines: Infinity, maxLines: 0, lines: 0, multiBug: 0, expectedFindings: 0, samples: [], historical: [], upstream: []};
    for (const fix of historical.filter(item => item.language === language)) {
      for (const file of fix.files) {
        const pair = ['before', 'after'].map(stage => {
          const side = file[stage];
          const source = side.code.replace(/\r\n?/g, '\n');
          const lines = source.split('\n');
          return {side, source, lines};
        });
        if (pair[0].source === pair[1].source) throw new Error('Identical revisions for ' + file.path);
        const revisions = pair.map(({side, source, lines}) => {
          if (remember(source)) {
            caseResults.total++;
            caseResults.historicalInputs++;
          }
          const findings = inspect(source, language, file.path);
          const changed = new Set(side.changed.length ? side.changed : [side.anchor]);
          return {revision: side.revision, lines: lines.length,
            nearChange: findings.filter(item => [-2, -1, 0, 1, 2].some(offset => changed.has(item.line + offset))),
            findingCount: findings.length};
        });
        caseResults.historical.push({repo: fix.repo, pull: fix.pull, path: file.path, before: revisions[0], after: revisions[1]});
      }
    }
    for (const project of upstream.filter(item => item.language === language)) {
      let files = 0, lines = 0;
      const findings = {};
      for (const file of project.files) {
        const source = file.code.replace(/\r\n?/g, '\n');
        const length = source.split('\n').length;
        if (source.length > 100000 || length < 70 || !remember(source)) continue;
        files++;
        lines += length;
        caseResults.total++;
        for (const {rule} of inspect(source, language, file.path)) findings[rule] = (findings[rule] ?? 0) + 1;
      }
      caseResults.upstream.push({repo: project.repo, commit: project.commit, files, lines, findings});
    }
    if (caseResults.total >= count) throw new Error('Use a case limit larger than the collected upstream inputs');
    const generatedCount = count - caseResults.total;
    if (shard !== 0) {
      caseResults.total = 0;
      caseResults.historicalInputs = 0;
      caseResults.upstream = [];
      caseResults.historical = [];
      fingerprint = createHash('sha256');
    }
    const firstIndex = Math.floor(generatedCount * shard / shards);
    const endIndex = Math.floor(generatedCount * (shard + 1) / shards);
    for (let index = firstIndex; index < endIndex; index++) {
      const {source, expected, lines} = complexProgram(language, index);
      if (lines.length < 70 || (index % 2 === 0 && !expected.length)) throw new Error('Incomplete generated program');
      if (!remember(source)) throw new Error('Repeated generated program: ' + language + ':' + index);
      const findings = inspect(source, language, names[language]);
      const actual = findings.map(item => [item.rule, item.line]);
      const matches = JSON.stringify(actual) === JSON.stringify(expected) &&
        findings.every(item => lines[item.line - 1]?.trim() === item.evidence);
      if (matches) caseResults.matches++;
      else {
        const kind = !actual.length ? 'missing' : !expected.length ? 'unexpected' : 'mismatched';
        caseResults[kind]++;
        const key = language + ':' + kind + ':' + expected.map(item => item[0]).join() + ':' + actual.map(item => item[0]).join();
        if (caseResults.samples.length < 48 && !caseResults.samples.some(item => item.key === key)) {
          caseResults.samples.push({key, index, actual, expected, source});
        }
      }
      caseResults.total++;
      caseResults.generated++;
      caseResults.expectedFindings += expected.length;
      caseResults.multiBug += Number(expected.length > 1);
      caseResults.lines += lines.length;
      caseResults.minLines = Math.min(caseResults.minLines, lines.length);
      caseResults.maxLines = Math.max(caseResults.maxLines, lines.length);
      if (caseResults.generated % 50000 === 0) console.log(language, caseResults.generated, 'generated programs reviewed');
    }
    for (const digest of seen) publishedSource.add(digest);
    caseResults.fingerprint = fingerprint.digest('hex');
    caseResults.firstIndex = firstIndex;
    caseResults.endIndex = endIndex;
    result[language] = caseResults;
    const {upstream: sources, historical: fixes, samples, ...short} = caseResults;
    console.log(JSON.stringify({language, ...short, upstreamFiles: sources.reduce((total, project) => total + project.files, 0),
      historicalPairs: fixes.length, examples: samples.length}));
    writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
  }
  if (Object.values(result).some(row => row.matches !== row.generated)) process.exitCode = 1;
} finally {
  await server.close();
}
