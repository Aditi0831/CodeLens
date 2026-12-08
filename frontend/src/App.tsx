import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, Bug, Code2, Copy, Cpu, FileCode2, FileText, ListChecks, Play, Sparkles, Square, Upload, Zap } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { FindingCard } from './components';
import { highlight } from './highlight';
import { generate, loadModel, MAX_AI_CHARS, MODEL_NAME, stopGeneration, tasks, type Task } from './llm';
import { api, browserOnly, post } from './api';
import { checkSource, detectLanguage, languageOptions, languages, type Language } from './languages';
import type { Finding, Job, Models, Project, Submission } from './types';

const filenames: Record<Language, string> = {
  python: 'main.py', c: 'main.c', cpp: 'main.cpp', java: 'Example.java',
  javascript: 'main.js', typescript: 'main.ts',
};
const extensions = Object.values(languages).flatMap(item => item.extensions);
const taskLabels = { review: { label: 'Find bugs' }, ...tasks };
type ReviewTask = keyof typeof taskLabels;
const taskIcons = { review: Bug, optimize: Zap, explain: BookOpen, document: FileText };
const pending = (job: Job) => ['queued', 'running'].includes(job.status);

export default function App() {
  const [language, setLanguage] = useState<Language>('python');
  const [filename, setFilename] = useState('main.py');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const [selected, setSelected] = useState('');
  const [job, setJob] = useState<Job | null>(null);
  const [models, setModels] = useState<Models | null>(null);
  const [model, setModel] = useState('');
  const [task, setTask] = useState('review');
  const [snapshot, setSnapshot] = useState<Submission | null>(null);
  const [path, setPath] = useState('');
  const [history, setHistory] = useState<Job[] | null>(null);
  const [aiTask, setAiTask] = useState<ReviewTask>('review');
  const [ai, setAi] = useState<{ task: Task; text: string; reason?: 'complete' | 'length' | 'repetition' } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [loading, setLoading] = useState<{ fraction: number; text: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [copied, setCopied] = useState(false);
  const painted = useRef<HTMLPreElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const file = snapshot?.files.find(item => item.path === path);
  const artifact = job?.runs[0]?.artifacts[0];
  const lineCount = (file?.content ?? code).split(/\r\n|\r|\n/).length;
  const highlighted = useMemo(() => highlight(file?.content ?? code, snapshot ? '' : language), [file?.content, code, snapshot, language]);

  function inspectFinding(item: Finding) {
    setSelected(selected === item.id ? '' : item.id);
    if (item.validation === 'invalid_location') return;
    if (snapshot) setPath(item.path);
    requestAnimationFrame(() => {
      const field = editor.current;
      if (!field) return;
      const lines = field.value.split('\n');
      const start = lines.slice(0, item.start_line - 1).reduce((sum, line) => sum + line.length + 1, 0);
      const end = lines.slice(item.start_line - 1, item.end_line).join('\n').length + start;
      field.focus({ preventScroll: true });
      field.setSelectionRange(start, end);
      field.scrollTop = Math.max(0, item.start_line - 3) * 23;
      if (gutter.current) gutter.current.scrollTop = field.scrollTop;
    });
  }

  useEffect(() => {
    if (!browserOnly) api<Models>('/models').then(setModels).catch((err: Error) => setError(err.message));
  }, []);

  function reset() {
    setFindings(null);
    setSelected('');
    setJob(null);
    setAi(null);
    setError('');
  }

  function edit(value: string, lang = language, name = filenames[lang]) {
    setLanguage(lang);
    setFilename(name);
    setSnapshot(null);
    setCode(value);
    reset();
  }

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed.');
    } finally {
      setBusy(false);
    }
  }

  async function enableModel() {
    setLoading({ fraction: 0, text: 'Starting…' });
    try {
      await loadModel((fraction, text) => setLoading({ fraction, text }));
      setReady(true);
    } finally {
      setLoading(null);
    }
  }

  async function runAi(task: Task) {
    if (code.length > MAX_AI_CHARS) throw new Error(`The browser model reads up to ${MAX_AI_CHARS.toLocaleString()} characters. Paste a smaller part of the file.`);
    if (!ready) await enableModel();
    setAi({ task, text: '' });
    setGenerating(true);
    try {
      const reason = await generate(task, languages[language].label, code, text => setAi({ task, text }));
      setAi(current => current && { ...current, reason });
    } catch (error) {
      setAi(null);
      setReady(false);
      throw error;
    } finally {
      setGenerating(false);
    }
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function project() {
    const projects = await api<Project[]>('/projects');
    return projects[0] ?? await post<Project>('/projects', { name: 'CodeLens' });
  }

  async function upload(uploaded: File) {
    if (!browserOnly && uploaded.name.toLowerCase().endsWith('.zip')) {
      if (uploaded.size > (models?.settings.max_upload_bytes ?? 2_000_000)) throw new Error('ZIP exceeds the upload limit.');
      const data = new FormData();
      data.append('file', uploaded);
      const result = await api<{ id: string }>('/projects/' + (await project()).id + '/uploads', { method: 'POST', body: data });
      const source = await api<Submission>('/submissions/' + result.id);
      setSnapshot(source);
      setPath(source.files[0].path);
      reset();
      return;
    }
    const detected = detectLanguage(uploaded.name);
    if (!detected) throw new Error('Choose a supported source file.');
    if (uploaded.size > 100_000) throw new Error('Source files are limited to 100 KB.');
    const content = new TextDecoder('utf-8', { fatal: true }).decode(await uploaded.arrayBuffer());
    if (content.includes('\0')) throw new Error('Choose a UTF-8 text file.');
    edit(content, detected, uploaded.name);
  }

  async function review() {
    reset();
    if (browserOnly) {
      if (aiTask === 'review') setFindings(checkSource(code, filename, language));
      else await runAi(aiTask);
      return;
    }
    const saved = snapshot ?? await post<{ id: string }>('/projects/' + (await project()).id + '/submissions', { path: filename, code });
    const accepted = await post<{ id: string }>('/submissions/' + saved.id + '/jobs', {
      task, path: file?.path ?? filename, models: [model || models?.default || 'qwen2.5-coder:1.5b'],
      mode: task !== 'review' ? 'ai' : model ? 'hybrid' : 'static',
    });
    const deadline = Date.now() + 2_400_000;
    let result = await api<Job>('/jobs/' + accepted.id);
    while (pending(result) && Date.now() < deadline) {
      setJob(result);
      await new Promise(resolve => setTimeout(resolve, 900));
      result = await api<Job>('/jobs/' + accepted.id);
    }
    setJob(result);
    if (pending(result)) throw new Error('This job is still running. Check it in History.');
    setFindings(result.runs[0]?.findings ?? []);
  }

  async function openHistory(item: Job) {
    const [source, result] = await Promise.all([
      api<Submission>('/submissions/' + item.submission_id), api<Job>('/jobs/' + item.id),
    ]);
    reset();
    setHistory(null);
    setSnapshot(source);
    setPath(source.files[0].path);
    setJob(result);
    setFindings(pending(result) ? null : result.runs[0]?.findings ?? []);
  }

  async function feedback(id: string, verdict: string) {
    if (!browserOnly) await post('/findings/' + id + '/feedback', { verdict });
    setFindings(items => items?.map(item => item.id === id ? { ...item, feedback: verdict } : item) ?? []);
  }

  function exportJson() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ language, filename, findings }, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'codelens-review.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <main>
      <header className="row brand">
        <div className="brand-name"><span className="logo"><Code2 size={20} aria-hidden="true" /></span><span>CodeLens</span></div>
        <div className="actions">
        {!browserOnly && <button disabled={busy} onClick={() => void perform(async () => {
          const result = await api<{ jobs: Job[] }>('/projects/' + (await project()).id);
          setHistory(result.jobs);
        })}>History</button>}
        <a href="https://github.com/Aditi0831/CodeLens">GitHub <ArrowUpRight size={14} aria-hidden="true" /></a>
        </div>
      </header>
      <div className="intro">
        <p className="eyebrow"><Sparkles size={14} aria-hidden="true" /> Intelligent Code Review Assistant</p>
        <h1>Review your <em>code</em></h1>
        <p>Find bugs with source checks. Use the optional AI model to explore optimizations, explain code, or draft documentation.</p>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
      {history !== null && <section>
        <div className="row"><h2>Review history</h2><button onClick={() => setHistory(null)}>Close</button></div>
        {!history.length && <p>No saved reviews yet.</p>}
        {history.map(item => <p key={item.id}><button disabled={busy} onClick={() => void perform(() => openHistory(item))}>
          {new Date(item.created_at).toLocaleString()} · {item.request.task} · {item.status}
        </button></p>)}
      </section>}
      <div className="workspace">
      <section className="editor-panel" aria-label="Code input">
        <div className="row toolbar">
          {snapshot ? <label>Source file<select value={path} onChange={event => setPath(event.target.value)}>
            {snapshot.files.map(item => <option key={item.path}>{item.path}</option>)}
          </select></label> : <label>Language<select disabled={busy} value={language} onChange={event => edit(code, event.target.value as Language)}>
            {languageOptions.map(item => <option key={item} value={item}>{languages[item].label}</option>)}
          </select></label>}
          <div className="actions">
            <label className="upload"><Upload size={15} aria-hidden="true" />Upload file<input type="file" disabled={busy} aria-label="Upload file"
              accept={[...extensions, ...(browserOnly ? [] : ['.zip'])].join(',')} onChange={event => {
                const uploaded = event.target.files?.[0];
                if (uploaded) void perform(() => upload(uploaded));
                event.target.value = '';
              }} /></label>
            <button disabled={busy} onClick={() => edit(languages[language].sample)}>Load example</button>
          </div>
        </div>
        <div className="editor">
          <label className="source-label" htmlFor="code"><FileCode2 size={16} aria-hidden="true" /> Source code <span>{file?.path ?? filename}</span></label>
          <div className="code-area">
            <div className="gutter" ref={gutter} aria-hidden="true">{Array.from({length: lineCount}, (_, i) => i + 1).join('\n')}</div>
            <div className="code-layer">
            <pre className="paint" ref={painted} aria-hidden="true">{highlighted}</pre>
            <textarea id="code" ref={editor} spellCheck={false} wrap="off" maxLength={100_000} readOnly={busy || Boolean(snapshot)}
              value={file?.content ?? code} placeholder="Paste your code here." onChange={event => { setCode(event.target.value); reset(); }}
              onScroll={event => {
                const { scrollTop, scrollLeft } = event.currentTarget;
                if (gutter.current) gutter.current.scrollTop = scrollTop;
                if (painted.current) painted.current.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
              }} />
            </div>
          </div>
        </div>
        {!!snapshot?.skipped.length && <p className="note">{snapshot.skipped.length} archive entries skipped.</p>}
        {browserOnly && <div className="tasks" role="group" aria-label="What should CodeLens do?">
          {(Object.keys(taskLabels) as ReviewTask[]).map(item => {
            const Icon = taskIcons[item];
            return <button key={item} disabled={busy} aria-pressed={aiTask === item} onClick={() => setAiTask(item)}>
              <Icon size={16} aria-hidden="true" />{taskLabels[item].label}</button>;
          })}
        </div>}
        <div className="row bottom">
          {!browserOnly && <div className="actions">
            <label>Task<select value={task} disabled={busy} onChange={event => setTask(event.target.value)}>
              <option value="review">Review</option><option value="explanation">Explain algorithm</option>
              <option value="documentation">Generate documentation</option><option value="tests">Suggest tests</option>
              <option value="patch">Suggest changes</option>
            </select></label>
            <label>AI model<select value={model} disabled={busy} onChange={event => setModel(event.target.value)}>
              <option value="">Static checks only</option>
              {models?.models.filter(item => item.installed).map(item => <option key={item.name}>{item.name}</option>)}
            </select></label>
            {snapshot && <button disabled={busy} onClick={() => edit('')}>New submission</button>}
          </div>}
          <span className="note">{lineCount} {lineCount === 1 ? 'line' : 'lines'}</span>
          <button className="primary" disabled={busy || !(file?.content ?? code).trim() || (task !== 'review' && !model)}
            onClick={() => void perform(review)}><Play size={15} aria-hidden="true" />{busy ? 'Working…' : browserOnly ? (aiTask === 'review' ? 'Run review' : tasks[aiTask].label) : task === 'review' ? 'Run review' : 'Generate'}</button>
        </div>
        {task !== 'review' && !model && <p className="note">Install and select an Ollama model for this task.</p>}
      </section>
      <section className="results-panel" aria-label="Results">
        <div className="row"><h2>Results {findings !== null && <span className="count">{findings.length}</span>}</h2>
          {job && <span role="status">{job.status} · {job.stage}</span>}
          {findings !== null && (job ? <a href={'/api/jobs/' + job.id + '/export'}>Download JSON</a> :
            <button onClick={exportJson}>Download JSON</button>)}
        </div>
        {browserOnly && aiTask !== 'review' && <div className="model-card">
          <Cpu size={20} aria-hidden="true" />
          <div>
            <strong>{MODEL_NAME}</strong>
            <small role="status">{ready ? 'Ready. Your code stays on this device.' : loading ? loading.text : 'Runs inside your browser. About 1 GB downloads the first time.'}</small>
          </div>
          {ready ? <span className="ready">On</span> : <button disabled={busy || Boolean(loading)} onClick={() => void perform(enableModel)}>{loading ? Math.round(loading.fraction * 100) + '%' : 'Enable AI'}</button>}
          {loading && <progress max={1} value={loading.fraction} aria-label="Model download" />}
        </div>}
        {ai && <div className="artifact ai">
          <div className="row">
            <h3><Sparkles size={15} aria-hidden="true" /> {tasks[ai.task].label}</h3>
            {generating ? <button onClick={stopGeneration}><Square size={12} aria-hidden="true" />Stop</button>
              : <button onClick={() => void perform(() => copy(ai.text))}><Copy size={13} aria-hidden="true" />{copied ? 'Copied' : 'Copy'}</button>}
          </div>
          {ai.text ? (generating ? <p className="ai-stream">{ai.text}</p> : <ReactMarkdown skipHtml disallowedElements={['img']} components={{ a: ({ children }) => <span>{children}</span> }}>{ai.text}</ReactMarkdown>) : <p className="note">{generating ? 'Reading your code…' : 'No AI response.'}</p>}
          {ai.reason === 'length' && <p className="note">The answer reached the length limit.</p>}
          {ai.reason === 'repetition' && <p className="note">Stopped after the model began repeating itself.</p>}
          {!generating && <p className="note">AI answers can be wrong. Check them before changing code.</p>}
        </div>}
        {findings === null && !job && !ai && <div className="empty"><ListChecks size={32} aria-hidden="true" /><strong>Findings appear here</strong><p>{busy ? 'Review in progress.' : 'Run a review to see source evidence and suggested fixes.'}</p></div>}
        {job?.errors.map(message => <p key={message} className="notice">{message}</p>)}
        {job?.runs[0] && !job.runs[0].coverage.complete && <p className="note">{job.runs[0].coverage.note}</p>}
        {browserOnly && findings !== null && <h3 className="rules-title">Rule checks</h3>}
        {browserOnly && findings?.some(item => item.rule_id === 'PY006') &&
          <p className="notice">Fix the Python syntax errors first, then run the review again. CodeLens also checks the code it can analyze.</p>}
        {findings?.length === 0 && !artifact && job?.status !== 'failed' && <p>No issues matched the available checks. Other bugs may still be present.</p>}
        {findings?.map(item => <FindingCard key={item.id} finding={item} selected={selected === item.id}
          onSelect={() => inspectFinding(item)}
          onFeedback={verdict => void perform(() => feedback(item.id, verdict))} />)}
        {browserOnly && aiTask === 'review' && findings !== null && <p className="note">Each finding shows the matched source and a targeted fix. Run your own tests to check behavior beyond these rules.</p>}
        {artifact && <div className="artifact">
          <ReactMarkdown skipHtml disallowedElements={['img']} components={{ a: ({ children }) => <span>{children}</span> }}>{artifact.markdown}</ReactMarkdown>
          {artifact.proposed_code && <><h3>Suggested code</h3><pre>{artifact.proposed_code}</pre>
            <p>{artifact.syntax_valid === null ? 'Syntax was not checked.' : artifact.syntax_valid ? 'Python syntax check passed.' : 'Python syntax check failed.'}</p></>}
          <p>{artifact.warning}</p>
        </div>}
      </section>
      </div>
      {browserOnly && <footer>Rule checks and the AI model both run in this tab, so your code is not uploaded. ZIP uploads and history are in the <a href="https://github.com/Aditi0831/CodeLens#run-the-local-app">local app</a>.</footer>}
    </main>
  );
}
