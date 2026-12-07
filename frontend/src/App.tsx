import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { FindingCard } from './components';
import { api, browserOnly, post } from './api';
import { checkSource, detectLanguage, languageOptions, languages, type Language } from './languages';
import type { Finding, Job, Models, Project, Submission } from './types';

const filenames: Record<Language, string> = {
  python: 'main.py', cpp: 'main.cpp', java: 'Example.java',
  javascript: 'main.js', typescript: 'main.ts',
};
const extensions = Object.values(languages).flatMap(item => item.extensions);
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
  const file = snapshot?.files.find(item => item.path === path);
  const artifact = job?.runs[0]?.artifacts[0];

  useEffect(() => {
    if (!browserOnly) api<Models>('/models').then(setModels).catch((err: Error) => setError(err.message));
  }, []);

  function reset() {
    setFindings(null);
    setSelected('');
    setJob(null);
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
      setFindings(checkSource(code, filename, language));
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
      <header className="row">
        <div><h1>CodeLens</h1><p>Review source code and see what to fix.</p></div>
        {!browserOnly && <button disabled={busy} onClick={() => void perform(async () => {
          const result = await api<{ jobs: Job[] }>('/projects/' + (await project()).id);
          setHistory(result.jobs);
        })}>History</button>}
      </header>
      {browserOnly && <p className="note">Basic checks run in your browser. Your code stays in this tab. Use the local app for AI explanations, documentation, and test suggestions.</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      {history !== null && <section>
        <div className="row"><h2>Review history</h2><button onClick={() => setHistory(null)}>Close</button></div>
        {!history.length && <p>No saved reviews yet.</p>}
        {history.map(item => <p key={item.id}><button disabled={busy} onClick={() => void perform(() => openHistory(item))}>
          {new Date(item.created_at).toLocaleString()} · {item.request.task} · {item.status}
        </button></p>)}
      </section>}
      <section>
        <div className="row">
          {snapshot ? <label>Source file<select value={path} onChange={event => setPath(event.target.value)}>
            {snapshot.files.map(item => <option key={item.path}>{item.path}</option>)}
          </select></label> : <label>Language<select disabled={busy} value={language} onChange={event => edit(code, event.target.value as Language)}>
            {languageOptions.map(item => <option key={item} value={item}>{languages[item].label}</option>)}
          </select></label>}
          <div className="actions">
            <label className="upload">Upload file<input type="file" disabled={busy} aria-label="Upload file"
              accept={[...extensions, ...(browserOnly ? [] : ['.zip'])].join(',')} onChange={event => {
                const uploaded = event.target.files?.[0];
                if (uploaded) void perform(() => upload(uploaded));
                event.target.value = '';
              }} /></label>
            <button disabled={busy} onClick={() => edit(languages[language].sample)}>Load example</button>
          </div>
        </div>
        <label className="source-label" htmlFor="code">Source code <span>{file?.path ?? filename}</span></label>
        <textarea id="code" spellCheck={false} wrap="off" maxLength={100_000} readOnly={busy || Boolean(snapshot)}
          value={file?.content ?? code} placeholder="Paste your code here." onChange={event => { setCode(event.target.value); reset(); }} />
        {!!snapshot?.skipped.length && <p className="note">{snapshot.skipped.length} archive entries skipped.</p>}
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
          <button className="primary" disabled={busy || !(file?.content ?? code).trim() || (task !== 'review' && !model)}
            onClick={() => void perform(review)}>{busy ? 'Working…' : task === 'review' ? 'Run review' : 'Generate'}</button>
        </div>
        {task !== 'review' && !model && <p className="note">Install and select an Ollama model for this task.</p>}
      </section>
      {(findings !== null || job) && <section aria-label="Results">
        <div className="row"><h2>Results</h2>
          {job && <span role="status">{job.status} · {job.stage}</span>}
          {findings !== null && (job ? <a href={'/api/jobs/' + job.id + '/export'}>Download JSON</a> :
            <button onClick={exportJson}>Download JSON</button>)}
        </div>
        {job?.errors.map(message => <p key={message} className="notice">{message}</p>)}
        {job?.runs[0] && !job.runs[0].coverage.complete && <p className="note">{job.runs[0].coverage.note}</p>}
        {findings?.length === 0 && !artifact && job?.status !== 'failed' && <p>No findings from the checks that ran.</p>}
        {findings?.map(item => <FindingCard key={item.id} finding={item} selected={selected === item.id}
          onSelect={() => { setSelected(selected === item.id ? '' : item.id); if (snapshot && item.validation !== 'invalid_location') setPath(item.path); }}
          onFeedback={verdict => void perform(() => feedback(item.id, verdict))} />)}
        {artifact && <div className="artifact">
          <ReactMarkdown skipHtml disallowedElements={['img']} components={{ a: ({ children }) => <span>{children}</span> }}>{artifact.markdown}</ReactMarkdown>
          {artifact.proposed_code && <><h3>Suggested code</h3><pre>{artifact.proposed_code}</pre>
            <p>{artifact.syntax_valid === null ? 'Syntax was not checked.' : artifact.syntax_valid ? 'Python syntax check passed.' : 'Python syntax check failed.'}</p></>}
          <p>{artifact.warning}</p>
        </div>}
      </section>}
      <footer><a href="https://github.com/Aditi0831/CodeLens">Source on GitHub</a></footer>
    </main>
  );
}
