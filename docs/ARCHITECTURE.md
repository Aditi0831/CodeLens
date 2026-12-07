# CodeLens architecture

CodeLens has two ways to run. GitHub Pages serves a static React and TypeScript build. A local installation runs the same interface with a FastAPI backend, a worker, and a database.

```mermaid
flowchart LR
    Input[Paste or upload code] --> UI[React]
    UI --> Browser[Browser language rules]
    UI --> API[Local FastAPI]
    API --> DB[(Source snapshots and jobs)]
    API --> Worker[Review worker]
    Worker --> Rules[Language rules or Python analyzers]
    Worker --> Model[Optional Ollama model]
    Rules --> DB
    Model --> DB
    DB --> API
```

The rule catalog in `backend/app/language_rules.json` defines extensions, examples, and rule diagnostics. Both TypeScript and Python use it. The browser checks one file without sending it to a server. In the local app, the backend recognizes source files by extension, validates UTF-8 content and upload limits, and records an immutable submission. Mixed ZIP files can contain multiple supported languages. Python files receive Ruff, Bandit, and AST checks. The other languages use the shared pattern rules. Checks examine text and never run submitted programs.

FastAPI returns a job ID and the interface polls for completion. Native mode uses one worker thread. Docker Compose supplies one RQ worker with Redis and PostgreSQL. Alembic owns the schema. A project contains submissions. A submission contains source files and analysis jobs. A job stores its result, findings, and generated artifacts. Source snapshots preserve the original line references. The API still reads historical jobs that stored more than one model run.

If you select an installed Ollama model, the worker prepares source context with file paths, languages, and original line offsets. Python gets AST-based context where possible. Other languages get bounded line ranges. The worker validates structured responses and checks reported lines and evidence against the snapshot. A hybrid review can keep static findings when inference fails. AI-generated code appears as text. Python suggestions receive a syntax parse; the app does not compile other suggestions.

The browser rules do not parse complete programs or run compilers. Their coverage differs from local Python analysis. The app does not establish semantic correctness or guarantee a warning represents a real defect. Keep the local backend bound to loopback.
