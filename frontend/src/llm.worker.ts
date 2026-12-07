import { WebWorkerMLCEngineHandler } from '@mlc-ai/web-llm';

// The model runs in this worker so the page stays responsive while it generates.
const handler = new WebWorkerMLCEngineHandler();
self.onmessage = message => handler.onmessage(message);
