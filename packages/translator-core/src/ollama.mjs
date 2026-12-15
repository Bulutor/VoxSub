/** Small Ollama HTTP client (no SDK dependency). */

export class OllamaError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'OllamaError';
    this.status = status;
    this.body = body;
  }
}

const DEFAULT_BASE = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
export const DEFAULT_KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || '2h';

async function request(base, path, init = {}, timeoutMs = 300_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}${path}`, { ...init, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) throw new OllamaError(`Ollama HTTP ${res.status}`, res.status, text.slice(0, 1000));
    try {
      return JSON.parse(text);
    } catch {
      throw new OllamaError('Ollama returned non-JSON', res.status, text.slice(0, 1000));
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function health(base = DEFAULT_BASE, timeoutMs = 10_000) {
  return request(base, '/api/tags', { method: 'GET' }, timeoutMs);
}

export async function listModels(base = DEFAULT_BASE) {
  const data = await health(base);
  return (data.models ?? []).map((m) => m.name);
}

/** Models currently resident in Ollama memory, with expires_at. */
export async function ps(base = DEFAULT_BASE, timeoutMs = 10_000) {
  return request(base, '/api/ps', { method: 'GET' }, timeoutMs);
}

/** Ask Ollama to drop a model immediately. */
export async function unloadModel({ base = DEFAULT_BASE, model, timeoutMs = 30_000 }) {
  return generate({
    base,
    model,
    prompt: ' ',
    keepAlive: 0,
    numCtx: 512,
    numPredict: 1,
    timeoutMs,
  });
}

export async function chat({
  base = DEFAULT_BASE,
  model,
  messages,
  format,
  think,
  temperature = 0.2,
  numCtx = 8192,
  numPredict = 2048,
  keepAlive = DEFAULT_KEEP_ALIVE,
  timeoutMs = 300_000,
}) {
  const body = {
    model,
    stream: false,
    keep_alive: keepAlive,
    messages,
    options: {
      temperature,
      num_ctx: numCtx,
      num_predict: numPredict,
    },
  };
  if (format !== undefined) body.format = format;
  if (think !== undefined) body.think = think;
  return request(base, '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  }, timeoutMs);
}

export async function generate({
  base = DEFAULT_BASE,
  model,
  prompt,
  temperature = 0.3,
  numCtx = 4096,
  numPredict = 512,
  keepAlive = DEFAULT_KEEP_ALIVE,
  timeoutMs = 300_000,
}) {
  const body = {
    model,
    stream: false,
    keep_alive: keepAlive,
    prompt,
    options: {
      temperature,
      num_ctx: numCtx,
      num_predict: numPredict,
    },
  };
  return request(base, '/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  }, timeoutMs);
}
