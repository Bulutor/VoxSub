/** Node adapter for the Python faster-whisper worker.
 *
 * Two modes:
 * - one-shot: spawn a Python process per transcription (CLI, fallback)
 * - persistent: keep one Python daemon alive and reuse the loaded ASR model
 */

import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = process.env.VOXSUB_ASR_WORKER
  || path.resolve(HERE, '../../../python/asr-worker/transcribe.py');
const DAEMON = process.env.VOXSUB_ASR_DAEMON
  || path.resolve(path.dirname(WORKER), 'asr-daemon.py');
const DEFAULT_PYTHON = path.resolve(HERE, '../../../.venv-asr/Scripts/python.exe');
const IDLE_UNLOAD_MS = Number(process.env.VOXSUB_ASR_IDLE_MS) || 10 * 60 * 1000;

export const MEDIA_EXTENSIONS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm', '.m4v', '.ts']);

export function isMediaFile(file) {
  return MEDIA_EXTENSIONS.has(path.extname(file).toLowerCase());
}

function asrEnv() {
  return {
    ...process.env,
    HF_ENDPOINT: process.env.HF_ENDPOINT || 'https://hf-mirror.com',
    HF_HOME: process.env.HF_HOME || path.resolve(HERE, '../../../.hf-cache'),
    HF_HUB_DISABLE_XET: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
  };
}

function pythonFor(opts) {
  return opts.python || process.env.VOXSUB_ASR_PYTHON || DEFAULT_PYTHON;
}

function workerFor(opts) {
  return opts.worker || WORKER;
}

function daemonFor(opts) {
  return opts.daemon || process.env.VOXSUB_ASR_DAEMON || path.resolve(path.dirname(workerFor(opts)), 'asr-daemon.py');
}

function modelDirFor(opts) {
  return opts.modelDir || process.env.VOXSUB_ASR_MODEL_DIR || path.resolve(HERE, '../../../models/faster-whisper');
}

function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
  } else {
    child.kill('SIGKILL');
  }
}

/** One-shot Python process. Kept for CLI and as a fallback. */
function transcribeOnce(opts) {
  const exe = opts.exe || process.env.VOXSUB_ASR_EXE || '';
  const python = pythonFor(opts);
  const command = exe || python;
  const args = [
    ...(exe ? [] : [workerFor(opts)]),
    '--input', opts.input,
    '--output', opts.output,
    '--model', opts.model || process.env.VOXSUB_ASR_MODEL || 'small',
    '--device', opts.device || process.env.VOXSUB_ASR_DEVICE || 'cpu',
    '--compute-type', opts.computeType || process.env.VOXSUB_ASR_COMPUTE || 'int8',
    '--language', opts.language || 'auto',
    '--model-dir', modelDirFor(opts),
  ];
  if (opts.vadFilter === false) args.push('--no-vad');
  const timeoutMs = opts.timeoutMs ?? 30 * 60 * 1000;
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error('canceled'));
    const child = spawn(command, args, { env: asrEnv(), windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => {
      killTree(child);
      finish(reject, new Error('canceled'));
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(reject, new Error(`ASR timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => finish(reject, err));
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        finish(reject, new Error(`ASR failed (exit ${code}): ${(stderr || stdout).trim().slice(-1200)}`));
        return;
      }
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      let summary = null;
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          summary = JSON.parse(lines[i]);
          break;
        } catch {
          // keep looking
        }
      }
      if (!summary) {
        finish(reject, new Error(`ASR returned no JSON summary: ${stdout.slice(-500)}`));
        return;
      }
      finish(resolve, summary);
    });
  });
}

function qwenWorkerFor(opts) {
  return opts.qwenWorker
    || process.env.VOXSUB_QWEN_ASR_WORKER
    || path.resolve(HERE, '../../../python/qwen-asr-worker/transcribe_qwen.py');
}

function qwenPythonFor(opts) {
  return opts.qwenPython
    || process.env.VOXSUB_QWEN_ASR_PYTHON
    || path.resolve(HERE, '../../../.venv-qwen-asr/Scripts/python.exe');
}

function transcribeQwen(opts) {
  const python = qwenPythonFor(opts);
  const worker = qwenWorkerFor(opts);
  const args = [
    worker,
    '--input', opts.input,
    '--output', opts.output,
    '--qwen-dir', opts.qwenModelDir,
    '--whisper-dir', opts.whisperModelDir || modelDirFor(opts),
    '--whisper-model', opts.timestampModel || 'medium',
    '--device', opts.device || 'auto',
    '--language', opts.language || 'auto',
    '--qwen-batch', String(opts.qwenBatch || 8),
  ];
  const timeoutMs = opts.timeoutMs ?? 60 * 60 * 1000;
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error('canceled'));
    const child = spawn(python, args, { env: asrEnv(), windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => {
      killTree(child);
      finish(reject, new Error('canceled'));
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(reject, new Error(`Qwen3-ASR timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => finish(reject, err));
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        finish(reject, new Error(`Qwen3-ASR failed (exit ${code}): ${(stderr || stdout).trim().slice(-1500)}`));
        return;
      }
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      let summary = null;
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          summary = JSON.parse(lines[i]);
          break;
        } catch {
          // keep looking for the final JSON line
        }
      }
      if (!summary) {
        finish(reject, new Error(`Qwen3-ASR returned no JSON summary: ${stdout.slice(-800)}`));
        return;
      }
      finish(resolve, summary);
    });
  });
}

class AsrSession {
  constructor(opts = {}) {
    this.python = pythonFor(opts);
    this.daemon = daemonFor(opts);
    this.child = null;
    this.exited = true;
    this.ready = null;
    this.pending = new Map();
    this.seq = 0;
    this.stdout = '';
    this.stderr = '';
    this.idleTimer = null;
    this.statusValue = {
      state: 'idle',
      model: null,
      device: null,
      compute_type: null,
      loadedAt: null,
      lastUsed: null,
      error: null,
    };
  }

  status() {
    return { ...this.statusValue, pid: this.child?.pid ?? null };
  }

  armIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.unload('idle').catch(() => {});
    }, IDLE_UNLOAD_MS);
    this.idleTimer.unref?.();
  }

  clearIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  ensureProcess() {
    if (this.child && !this.exited) return this.ready;
    this.exited = false;
    this.stdout = '';
    this.stderr = '';
    this.child = spawn(this.python, [this.daemon], {
      env: asrEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.child.stdout.on('data', (chunk) => this.onStdout(chunk));
    this.child.stderr.on('data', (chunk) => {
      this.stderr += chunk.toString('utf8');
      if (this.stderr.length > 16_000) this.stderr = this.stderr.slice(-16_000);
    });
    this.child.on('error', (err) => {
      this.exited = true;
      this.readyReject?.(err);
      this.failPending(err);
      this.statusValue = { ...this.statusValue, state: 'error', error: String(err?.message ?? err) };
    });
    this.child.on('close', (code) => {
      this.exited = true;
      this.child = null;
      this.clearIdle();
      const err = new Error(`ASR daemon exited (${code}): ${this.stderr.trim().slice(-800)}`);
      this.readyReject?.(err);
      this.failPending(err);
      this.statusValue = { ...this.statusValue, state: 'error', error: err.message };
    });
    const readyTimer = setTimeout(() => {
      this.readyReject?.(new Error('ASR daemon did not become ready'));
    }, 15_000);
    readyTimer.unref?.();
    this.ready.finally(() => clearTimeout(readyTimer)).catch(() => {});
    return this.ready;
  }

  onStdout(chunk) {
    this.stdout += chunk.toString('utf8');
    const lines = this.stdout.split(/\r?\n/);
    this.stdout = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.type === 'ready') {
        this.statusValue = { ...this.statusValue, state: 'cooling', error: null };
        this.readyResolve?.(message);
        continue;
      }
      const id = message.id;
      const pending = id != null ? this.pending.get(id) : null;
      if (!pending) continue;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (message.type === 'error') pending.reject(new Error(message.error || 'ASR daemon error'));
      else pending.resolve(message);
    }
  }

  failPending(err) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pending.clear();
  }

  async request(payload, timeoutMs = 30 * 60 * 1000) {
    await this.ensureProcess();
    if (!this.child || this.exited) throw new Error('ASR daemon is not running');
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ASR daemon request timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`, 'utf8');
    });
  }

  async load(opts = {}) {
    this.statusValue = { ...this.statusValue, state: 'loading', error: null };
    const result = await this.request({
      type: 'load',
      model: opts.model || 'small',
      device: opts.device || 'auto',
      compute_type: opts.computeType || 'int8',
      model_dir: modelDirFor(opts),
      cpu_threads: opts.cpuThreads || 0,
    }, 10 * 60 * 1000);
    this.statusValue = {
      state: 'loaded',
      model: result.model,
      device: result.device,
      compute_type: result.compute_type,
      loadedAt: Date.now(),
      lastUsed: Date.now(),
      error: null,
    };
    this.armIdle();
    return result;
  }

  async transcribe(opts) {
    if (opts.signal?.aborted) throw new Error('canceled');
    const onAbort = () => {
      this.dispose().catch(() => {});
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    this.statusValue = { ...this.statusValue, state: 'loading', error: null };
    try {
      const result = await this.request({
        type: 'transcribe',
        input: opts.input,
        output: opts.output,
        model: opts.model || 'small',
        device: opts.device || 'auto',
        compute_type: opts.computeType || 'int8',
        language: opts.language || 'auto',
        model_dir: modelDirFor(opts),
        beam_size: opts.beamSize || 5,
        vad_filter: opts.vadFilter !== false,
        vad_parameters: opts.vadParameters || { min_silence_duration_ms: 500 },
      }, opts.timeoutMs ?? 30 * 60 * 1000);
      this.statusValue = {
        state: 'loaded',
        model: result.model,
        device: result.device,
        compute_type: result.compute_type,
        loadedAt: this.statusValue.loadedAt || Date.now(),
        lastUsed: Date.now(),
        error: null,
      };
      this.armIdle();
      return result;
    } finally {
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  async unload(reason = 'manual') {
    this.clearIdle();
    if (!this.child || this.exited) {
      this.statusValue = { ...this.statusValue, state: 'cooling', model: null, device: null, compute_type: null, loadedAt: null, lastUsed: null };
      return this.status();
    }
    try {
      await this.request({ type: 'unload' }, 30_000);
    } catch {
      // The daemon may already be gone; the next job will respawn it.
    }
    this.statusValue = {
      ...this.statusValue,
      state: 'cooling',
      model: null,
      device: null,
      compute_type: null,
      loadedAt: null,
      lastUsed: null,
      error: null,
    };
    return this.status();
  }

  async dispose() {
    this.clearIdle();
    if (!this.child || this.exited) return;
    try {
      await this.request({ type: 'shutdown' }, 3000);
    } catch {
      // fall through to kill
    }
    const child = this.child;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        killTree(child);
        resolve();
      }, 1500);
      child.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

let sharedSession = null;

function sessionFor(opts = {}) {
  const python = pythonFor(opts);
  const daemon = daemonFor(opts);
  if (!sharedSession || sharedSession.python !== python || sharedSession.daemon !== daemon) {
    if (sharedSession) sharedSession.dispose().catch(() => {});
    sharedSession = new AsrSession({ ...opts, python, daemon });
  }
  return sharedSession;
}

/**
 * Transcribe audio. `persistent: true` keeps one Python process and reuses the
 * loaded model; otherwise a one-shot process is used.
 */
export async function transcribe(opts) {
  if (opts.backend === 'qwen3-asr') {
    return transcribeQwen(opts);
  }
  if (opts.persistent && !opts.exe) {
    const session = sessionFor(opts);
    return session.transcribe(opts);
  }
  return transcribeOnce(opts);
}

export async function loadAsrModel(opts = {}) {
  return sessionFor(opts).load(opts);
}

export async function releaseAsrSession(reason = 'manual') {
  if (!sharedSession) return { state: 'idle', model: null };
  return sharedSession.unload(reason);
}

export function getAsrStatus() {
  return sharedSession ? sharedSession.status() : {
    state: 'idle',
    model: null,
    device: null,
    compute_type: null,
    loadedAt: null,
    lastUsed: null,
    error: null,
    pid: null,
  };
}

export async function disposeAsrSession() {
  if (!sharedSession) return;
  const session = sharedSession;
  sharedSession = null;
  await session.dispose();
}
