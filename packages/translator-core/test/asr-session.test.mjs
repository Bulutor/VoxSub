import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadAsrModel,
  transcribe,
  getAsrStatus,
  disposeAsrSession,
} from '../src/asr.mjs';

// A tiny Node program speaking the same newline-delimited JSON protocol as
// asr-daemon.py. Using Node as the "python" executable keeps this test fast
// and independent of the local venv/GPU while still exercising the real
// child-process lifecycle in src/asr.mjs.
const FAKE_DAEMON = `
const fs = require('node:fs');
const script = process.argv[1];
const mode = process.env.VOXSUB_FAKE_MODE || 'ok';
let starts = 0;
try { starts = Number(fs.readFileSync(script + '.starts', 'utf8')) || 0; } catch {}
fs.writeFileSync(script + '.starts', String(starts + 1), 'utf8');
fs.appendFileSync(script + '.pids', process.pid + '\\n');
function emit(obj) {
  const json = JSON.stringify(obj);
  if (mode === 'split-utf8' && obj.note) {
    const buf = Buffer.from(json + '\\n', 'utf8');
    const at = buf.indexOf(Buffer.from('你'));
    if (at >= 0) {
      process.stdout.write(buf.subarray(0, at + 1));
      setTimeout(function () { process.stdout.write(buf.subarray(at + 1)); }, 20);
      return;
    }
  }
  process.stdout.write(json + '\\n');
}
if (mode === 'ready-once-silent' && starts === 0) {
  setInterval(function () {}, 1000);
} else {
  emit({ type: 'ready', pid: process.pid, model_dir: null });
}
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', function (chunk) {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    if (!line) continue;
    handle(JSON.parse(line));
  }
});
function handle(req) {
  const id = req.id;
  if (req.type === 'load') {
    emit({ type: 'loaded', id, state: 'loaded', model: req.model, device: 'cuda',
      compute_type: 'float16', loaded_seconds: 0, idle_seconds: 0, error: null,
      load_seconds: 0.01, note: '你好，世界' });
  } else if (req.type === 'transcribe') {
    if (mode === 'hang-transcribe') return;
    emit({ type: 'result', id, ok: true, input: req.input, output: req.output,
      model: req.model, device: 'cuda', compute_type: 'float16', language: 'en',
      language_probability: 0.99, duration: 1.5, load_seconds: 0.01, total_seconds: 0.02,
      segments: [{ id: 1, start: 0, end: 1, text: '你好' }] });
  } else if (req.type === 'unload') {
    emit({ type: 'unloaded', id, state: 'cooling', model: null });
  } else if (req.type === 'shutdown') {
    emit({ type: 'bye', id });
    setTimeout(function () { process.exit(0); }, 5);
  } else if (req.type === 'status') {
    emit({ type: 'status', id, state: 'cooling' });
  }
}
`;

const tempDirs = [];

afterEach(async () => {
  delete process.env.VOXSUB_FAKE_MODE;
  await disposeAsrSession().catch(() => {});
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeDaemon(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-asr-test-'));
  tempDirs.push(dir);
  const daemon = path.join(dir, 'fake-daemon.cjs');
  fs.writeFileSync(daemon, FAKE_DAEMON, 'utf8');
  process.env.VOXSUB_FAKE_MODE = mode;
  return { python: process.execPath, daemon, readyTimeoutMs: 250 };
}

function readPids(daemon) {
  return fs.readFileSync(`${daemon}.pids`, 'utf8')
    .split(/\r?\n/)
    .map((line) => Number(line))
    .filter(Boolean);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function transcribeOpts(opts, extra = {}) {
  return {
    ...opts,
    input: 'input.mp4',
    output: 'output.srt',
    model: 'small',
    persistent: true,
    timeoutMs: 4000,
    ...extra,
  };
}

test('recovers from a ready timeout by replacing the worker', async () => {
  const opts = makeDaemon('ready-once-silent');
  await assert.rejects(loadAsrModel(opts), /did not become ready/);
  const firstPids = readPids(opts.daemon);
  assert.equal(firstPids.length, 1);
  await waitFor(() => !isAlive(firstPids[0]));

  process.env.VOXSUB_FAKE_MODE = 'ok';
  const result = await loadAsrModel(opts);
  assert.equal(result.state, 'loaded');
  assert.equal(result.device, 'cuda');
  const pids = readPids(opts.daemon);
  assert.equal(pids.length, 2);
  assert.notEqual(pids[1], firstPids[0]);
  assert.equal(getAsrStatus().state, 'loaded');
});

test('a timed-out request kills the stuck worker and the next call succeeds', async () => {
  const opts = makeDaemon('hang-transcribe');
  const pending = transcribe(transcribeOpts(opts, { timeoutMs: 160 }));
  await waitFor(() => getAsrStatus().pid);
  const pid = getAsrStatus().pid;
  await assert.rejects(pending, /timed out/);
  await waitFor(() => !isAlive(pid));
  assert.match(getAsrStatus().error || '', /timed out/);

  process.env.VOXSUB_FAKE_MODE = 'ok';
  const result = await transcribe(transcribeOpts(opts));
  assert.equal(result.ok, true);
  assert.equal(result.segments.length, 1);
  assert.notEqual(getAsrStatus().pid, pid);
});

test('aborting a transcribe rejects promptly, kills the worker, and allows a new run', async () => {
  const opts = makeDaemon('hang-transcribe');
  const controller = new AbortController();
  const pending = transcribe(transcribeOpts(opts, { signal: controller.signal }));
  await waitFor(() => getAsrStatus().pid);
  const pid = getAsrStatus().pid;
  const expectation = assert.rejects(pending, /canceled/);
  const started = Date.now();
  controller.abort();
  await expectation;
  assert.ok(Date.now() - started < 1000, 'abort must not wait for the daemon');
  await waitFor(() => !isAlive(pid));
  assert.equal(getAsrStatus().state, 'cooling');

  process.env.VOXSUB_FAKE_MODE = 'ok';
  const result = await transcribe(transcribeOpts(opts));
  assert.equal(result.ok, true);
  assert.notEqual(getAsrStatus().pid, pid);
});

test('decodes daemon JSON split across UTF-8 chunk boundaries', async () => {
  const opts = makeDaemon('split-utf8');
  const result = await loadAsrModel(opts);
  assert.equal(result.note, '你好，世界');
  assert.ok(!result.note.includes('\uFFFD'));
});

test('removes the Qwen worker temp directory when the worker is force-killed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-qwen-test-'));
  tempDirs.push(dir);
  const worker = path.join(dir, 'fake-qwen.cjs');
  fs.writeFileSync(worker, [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    'const args = process.argv.slice(2);',
    "const work = args[args.indexOf('--work-dir') + 1];",
    "fs.writeFileSync(process.argv[1] + '.workdir', work, 'utf8');",
    "fs.writeFileSync(path.join(work, 'audio16k.wav'), 'fake wav', 'utf8');",
    'setInterval(function () {}, 1000);',
  ].join('\n'), 'utf8');

  const controller = new AbortController();
  const pending = transcribe({
    backend: 'qwen3-asr',
    qwenPython: process.execPath,
    qwenWorker: worker,
    qwenModelDir: path.join(dir, 'qwen'),
    whisperModelDir: path.join(dir, 'whisper'),
    input: 'input.mp4',
    output: 'output.srt',
    signal: controller.signal,
    timeoutMs: 5000,
  });
  const record = `${worker}.workdir`;
  await waitFor(() => fs.existsSync(record));
  const workDir = fs.readFileSync(record, 'utf8');
  assert.ok(fs.existsSync(path.join(workDir, 'audio16k.wav')));
  const expectation = assert.rejects(pending, /canceled/);
  controller.abort();
  await expectation;
  await waitFor(() => !fs.existsSync(workDir), 5000);
});
