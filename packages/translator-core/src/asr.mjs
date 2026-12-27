/** Node adapter for the Python faster-whisper worker.
 *
 * Two modes:
 * - one-shot: spawn a Python process per transcription (CLI, fallback)
 * - persistent: keep one Python daemon alive and reuse the loaded ASR model
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ASR_MODEL } from './config.mjs';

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
    let killer;
    try {
      killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      try { child.kill(); } catch { /* ignore */ }
      return;
    }
    killer.on('error', () => {
      try { child.kill(); } catch { /* ignore */ }
    });
    killer.on('exit', (code) => {
      if (code !== 0) {
        try { child.kill(); } catch { /* ignore */ }
      }
    });
  } else {
    child.kill('SIGKILL');
  }
}

function abortError() {
  const err = new Error('canceled');
  err.name = 'AbortError';
  return err;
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
    '--model', opts.model || process.env.VOXSUB_ASR_MODEL || DEFAULT_ASR_MODEL,
    '--device', opts.device || process.env.VOXSUB_ASR_DEVICE || 'cpu',
    '--compute-type', opts.computeType || process.env.VOXSUB_ASR_COMPUTE || 'int8',
    '--language', opts.language || 'auto',
    '--model-dir', modelDirFor(opts),
  ];
  if (opts.vadFilter === false) args.push('--no-vad');
  if (opts.wordTimestamps === false) args.push('--no-word-timestamps');
  const timeoutMs = opts.timeoutMs ?? 30 * 60 * 1000;
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error('canceled'));
    const child = spawn(command, args, { env: asrEnv(), windowsHide: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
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

/**
 * Run Silero VAD only (no Whisper model) and return `{ speech, durationMs }`.
 * The Python worker writes the JSON result to `output`; VAD takes about a
 * second for a few minutes of audio, so this is cheap enough to audit every
 * ASR result for speech that has no subtitle.
 */
export function scanSpeechSpans(opts = {}) {
  const {
    input,
    output,
    signal,
    timeoutMs = 5 * 60 * 1000,
    minSilenceMs,
    speechPadMs,
    threshold,
  } = opts;
  if (signal?.aborted) return Promise.reject(abortError());
  if (!input || !output) return Promise.reject(new Error('scanSpeechSpans requires input and output'));
  const python = pythonFor(opts);
  const worker = workerFor(opts);
  const args = [worker, '--vad-scan', '--input', input, '--output', output];
  if (minSilenceMs != null) args.push('--vad-min-silence-ms', String(minSilenceMs));
  if (speechPadMs != null) args.push('--vad-speech-pad-ms', String(speechPadMs));
  if (threshold != null) args.push('--vad-threshold', String(threshold));
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(python, args, {
        env: asrEnv(),
        windowsHide: true,
      });
    } catch (err) {
      reject(err);
      return;
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => {
      killTree(child);
      finish(reject, abortError());
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(reject, new Error(`VAD scan timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (err) => finish(reject, err));
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        finish(reject, new Error(`VAD scan failed (exit ${code}): ${(stderr || stdout).trim().slice(-1200)}`));
        return;
      }
      try {
        const result = JSON.parse(fs.readFileSync(output, 'utf8'));
        if (!result?.ok || !Array.isArray(result.speech)) {
          throw new Error('VAD scan returned invalid JSON');
        }
        finish(resolve, result);
      } catch (err) {
        finish(reject, err);
      }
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
  // Node owns the temporary directory and removes it once the child has
  // actually closed. Python's finally block cannot run when the worker is
  // force-killed for a cancel/timeout, so leaving cleanup to Python leaked
  // 16 kHz WAV files (about 115 MB per hour of audio).
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-qwen-'));
  const cleanup = () => {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // Best effort: a surviving child may still hold a handle on Windows.
    }
  };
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
    '--work-dir', workDir,
  ];
  const timeoutMs = opts.timeoutMs ?? 60 * 60 * 1000;
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      cleanup();
      reject(abortError());
      return;
    }
    let child;
    try {
      child = spawn(python, args, { env: asrEnv(), windowsHide: true });
    } catch (err) {
      cleanup();
      reject(err);
      return;
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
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
      finish(reject, abortError());
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(reject, new Error(`Qwen3-ASR timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      cleanup();
      finish(reject, err);
    });
    child.on('close', (code) => {
      cleanup();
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
    this.readyTimeoutMs = Number(opts.readyTimeoutMs ?? process.env.VOXSUB_ASR_READY_TIMEOUT_MS) || 15_000;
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
    let child;
    try {
      child = spawn(this.python, [this.daemon], {
        env: asrEnv(),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.exited = true;
      return Promise.reject(err);
    }
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {
      // EPIPE is expected when a worker dies mid-request; close/error below
      // rejects the pending call.
    });
    const ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.ready = ready;
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return;
      this.onStdout(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (this.child !== child) return;
      this.stderr += chunk;
      if (this.stderr.length > 16_000) this.stderr = this.stderr.slice(-16_000);
    });
    child.on('error', (err) => this.processFailed(child, err));
    child.on('close', (code) => {
      if (this.child !== child) return;
      this.processFailed(child, new Error(`ASR daemon exited (${code}): ${this.stderr.trim().slice(-800)}`));
    });
    const readyTimer = setTimeout(() => {
      if (this.child !== child) return;
      this.abandon(child, new Error('ASR daemon did not become ready'));
    }, this.readyTimeoutMs);
    readyTimer.unref?.();
    ready.finally(() => clearTimeout(readyTimer)).catch(() => {});
    return this.ready;
  }

  onStdout(chunk) {
    this.stdout += chunk;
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

  /**
   * Forget a child immediately, fail everything waiting on it and kill it.
   * Stale stdout/close callbacks are ignored because listeners compare the
   * emitting child with `this.child`. The next request can spawn a new worker
   * right away instead of reusing a rejected ready promise or a stuck process.
   */
  abandon(child, err, state = 'error') {
    if (child && this.child !== child) return;
    this.child = null;
    this.exited = true;
    this.clearIdle();
    this.readyReject?.(err);
    this.failPending(err);
    if (state === 'cooling') {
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
    } else {
      this.statusValue = { ...this.statusValue, state: 'error', error: String(err?.message ?? err) };
    }
    if (child) killTree(child);
  }

  processFailed(child, err) {
    if (this.child !== child) return;
    this.child = null;
    this.exited = true;
    this.clearIdle();
    this.readyReject?.(err);
    this.failPending(err);
    this.statusValue = { ...this.statusValue, state: 'error', error: String(err?.message ?? err) };
  }

  async request(payload, timeoutMs = 30 * 60 * 1000) {
    await this.ensureProcess();
    const child = this.child;
    if (!child || this.exited) throw new Error('ASR daemon is not running');
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        const err = new Error(`ASR daemon request timed out after ${Math.round(timeoutMs / 1000)}s`);
        // The daemon handles one request at a time. After a timeout it may
        // still be computing and will never read the next command; discard the
        // whole worker instead of leaving it alive and queueing behind it.
        this.abandon(child, err);
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`, 'utf8', (err) => {
          if (!err) return;
          const pending = this.pending.get(id);
          if (!pending) return;
          this.pending.delete(id);
          clearTimeout(pending.timer);
          pending.reject(err);
        });
      } catch (err) {
        const pending = this.pending.get(id);
        if (pending) {
          this.pending.delete(id);
          clearTimeout(pending.timer);
          pending.reject(err);
        }
      }
    });
  }

  async load(opts = {}) {
    this.clearIdle();
    this.statusValue = { ...this.statusValue, state: 'loading', error: null };
    try {
      const result = await this.request({
        type: 'load',
        model: opts.model || DEFAULT_ASR_MODEL,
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
    } catch (err) {
      if (this.statusValue.state !== 'error') {
        this.statusValue = { ...this.statusValue, state: 'error', error: String(err?.message ?? err) };
      }
      throw err;
    }
  }

  async transcribe(opts) {
    if (opts.signal?.aborted) throw abortError();
    this.clearIdle();
    const onAbort = () => {
      const err = abortError();
      if (this.child) this.abandon(this.child, err, 'cooling');
      else this.failPending(err);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    this.statusValue = { ...this.statusValue, state: 'loading', error: null };
    try {
      const result = await this.request({
        type: 'transcribe',
        input: opts.input,
        output: opts.output,
        model: opts.model || DEFAULT_ASR_MODEL,
        device: opts.device || 'auto',
        compute_type: opts.computeType || 'int8',
        language: opts.language || 'auto',
        model_dir: modelDirFor(opts),
        beam_size: opts.beamSize || 5,
        vad_filter: opts.vadFilter !== false,
        vad_parameters: opts.vadParameters || { min_silence_duration_ms: 500 },
        word_timestamps: opts.wordTimestamps !== false,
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
    } catch (err) {
      if (!opts.signal?.aborted && this.statusValue.state !== 'error') {
        this.statusValue = { ...this.statusValue, state: 'error', error: String(err?.message ?? err) };
      }
      throw err;
    } finally {
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Fast language identification over a short WAV sample. Reuses the same
   * session/model as the following transcription so the preflight load is not
   * wasted; the actual job can still call transcribe() directly afterwards.
   */
  async detectLanguage(opts = {}) {
    if (opts.signal?.aborted) throw abortError();
    this.clearIdle();
    const onAbort = () => {
      const err = abortError();
      if (this.child) this.abandon(this.child, err, 'cooling');
      else this.failPending(err);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    this.statusValue = { ...this.statusValue, state: 'loading', error: null };
    try {
      const result = await this.request({
        type: 'detect_language',
        input: opts.input,
        model: opts.model || DEFAULT_ASR_MODEL,
        device: opts.device || 'auto',
        compute_type: opts.computeType || 'int8',
        model_dir: modelDirFor(opts),
      }, opts.timeoutMs ?? 10 * 60 * 1000);
      this.statusValue = {
        ...this.statusValue,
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
    } catch (err) {
      if (!opts.signal?.aborted && this.statusValue.state !== 'error') {
        this.statusValue = { ...this.statusValue, state: 'error', error: String(err?.message ?? err) };
      }
      throw err;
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

  async dispose(force = false) {
    this.clearIdle();
    const child = this.child;
    if (!child || this.exited) {
      this.statusValue = {
        ...this.statusValue,
        state: 'cooling',
        model: null,
        device: null,
        compute_type: null,
        loadedAt: null,
        lastUsed: null,
      };
      return this.status();
    }
    // Detach first: a concurrent request must spawn a fresh worker instead of
    // writing to the process we are about to kill. Stale callbacks are ignored
    // because the listeners check the child identity.
    this.child = null;
    this.exited = true;
    const err = abortError();
    this.readyReject?.(err);
    this.failPending(err);
    const hasExited = () => child.exitCode !== null || child.signalCode !== null;
    const waitClose = (ms) => new Promise((resolve) => {
      if (hasExited()) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => {
        child.removeListener('close', onClose);
        resolve(false);
      }, ms);
      const onClose = () => {
        clearTimeout(timer);
        resolve(true);
      };
      child.once('close', onClose);
    });
    let closed = false;
    if (!force) {
      try {
        child.stdin.write(`${JSON.stringify({ type: 'shutdown', id: ++this.seq })}\n`, 'utf8');
      } catch {
        // The kill below is the fallback.
      }
      closed = await waitClose(1200);
    }
    if (!closed) {
      killTree(child);
      closed = await waitClose(1500);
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

/** Identify the spoken language from a short WAV sample using the ASR model. */
export function detectSpokenLanguage(opts = {}) {
  return sessionFor(opts).detectLanguage(opts);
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
