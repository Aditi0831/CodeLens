# CodeLens

CodeLens reviews Python, C, C++, Java, JavaScript, and TypeScript. Paste code or upload a source file, run a review, and open a finding to see its line, evidence, and suggested fix.

[Open CodeLens](https://aditi0831.github.io/CodeLens/)

| Feature | Public site | Local app |
| --- | --- | --- |
| Paste code or upload a UTF-8 source file | Yes | Yes |
| Basic language rules | All six languages | C, C++, Java, JavaScript, TypeScript |
| In-browser AI: bug review, optimization, explanation, documentation | Yes, with WebGPU | |
| Python Ruff, Bandit, and AST checks | | Yes |
| Mixed-language ZIP uploads and saved history | | Yes |
| AI review, explanations, documentation, tests, and suggested code | | With an installed Ollama model |
| Download review JSON | Yes | Yes |

The browser checks run on your device. The public site has no API server, so it does not store reviews or upload your code. Its AI features run Qwen2.5-Coder 1.5B inside the browser with WebLLM. The model (about 1 GB) downloads once, needs a recent Chrome or Edge on a computer with a GPU, reads up to 6,000 characters, and can take a minute or more per answer on integrated graphics. It is a small model and can miss bugs or suggest wrong changes. The basic rules look for a small set of patterns, such as Java string comparisons with a literal and TypeScript annotations that use `any`. Treat each finding as a suggestion to inspect. No result proves the code is correct.

## Run the local app

Install Python 3.12 and Node.js 22.12 or newer. In PowerShell, from the repository root, run:

```powershell
./start.ps1
```

Open http://127.0.0.1:4173. To develop the frontend separately, run `npm ci` and `npm run dev` in `frontend`. Start the backend from `backend` with `python -m alembic upgrade head`, then `python -m uvicorn app.main:app --host 127.0.0.1 --port 8000` after installing `requirements.txt`. API documentation is at http://127.0.0.1:8000/docs.

SQLite and an in-process worker are the defaults. The supplied Compose configuration uses PostgreSQL and a Redis/RQ worker. Use `docker compose up --build` and open http://127.0.0.1:8080. Docker was not run during this update.

### Add an AI model

Install [Ollama](https://ollama.com/download), start it, and pull a model, for example:

```powershell
ollama pull qwen2.5-coder:1.5b
```

Restart or refresh CodeLens and select the model. The dropdown accepts one installed model per job. Default allowed families are Qwen Coder, DeepSeek Coder, and Code Llama. Set the exact tags in `backend/.env` using `backend/.env.example` as a guide. Compose points to host Ollama via `host.docker.internal:11434`, which must be reachable from the worker.

The local deployment is for one trusted user. It stores uploaded code, results, and responses in its database. Submitted code and proposed tests are treated as text. If you set a remote Ollama URL, the backend sends selected source to that server.

## Verify or rebuild

- Run `python -m pytest -q` in `backend` with the backend dependencies installed.
- Run `npm test` and `npm run build` in `frontend`.
- Use `npm run build -- --mode pages` for the public version. It uses the `/CodeLens/` base path and packages the shared rule catalog into the JavaScript bundle. The existing GitHub Pages deployment serves the `gh-pages` branch.
- Try each language with **Load example**, then select **Run review**. A C++ example checks for a loop bound that may access one element past the end.

See the [architecture notes](docs/ARCHITECTURE.md) and [project notes](docs/COLLEGE_PROJECT.md).
