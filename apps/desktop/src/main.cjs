const { app, BrowserWindow, dialog, ipcMain, shell, protocol, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');

const execFileAsync = promisify(execFile);

const WORKSPACE = path.resolve(__dirname, '../../..');
const PACKAGED = app.isPackaged;

function chooseDataDir() {
  if (process.env.VOXSUB_DATA_DIR) return process.env.VOXSUB_DATA_DIR;
  const candidates = [
    process.env.VOXSUB_DATA_DIR,
    process.env.PORTABLE_EXECUTABLE_DIR && path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'VoxSubData'),
    process.env.PORTABLE_EXECUTABLE_FILE && path.join(path.dirname(process.env.PORTABLE_EXECUTABLE_FILE), 'VoxSubData'),
    path.join(WORKSPACE, '.voxsub-data'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'VoxSub'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'VoxSub'),
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'VoxSubData'),
    'D:\\VoxSubData',
    path.join(WORKSPACE, '.voxsub-data'),
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      fs.mkdirSync(path.join(dir, 'jobs'), { recursive: true });
      const probe = path.join(dir, '.write-test');
      fs.writeFileSync(probe, 'ok', 'utf8');
      fs.rmSync(probe, { force: true });
      return dir;
    } catch {
      // Try the next writable location.
    }
  }
  return path.join(WORKSPACE, '.voxsub-data');
}

const APP_DATA = PACKAGED ? chooseDataDir() : WORKSPACE;
const JOBS_DIR = process.env.VOXSUB_JOBS_DIR || path.join(APP_DATA, 'jobs');
const LOG_DIR = path.join(APP_DATA, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'main.log');

function logLine(...parts) {
  const line = `${new Date().toISOString()} ${parts.join(' ')}\n`;
  const candidates = [LOG_FILE, path.join(WORKSPACE, '.voxsub-data', 'logs', 'main.log')];
  for (const file of candidates) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, line, 'utf8');
      return;
    } catch {
      // Try the next writable location.
    }
  }
}

process.on('uncaughtException', (err) => {
  logLine('uncaughtException', err?.stack || String(err));
});
process.on('unhandledRejection', (err) => {
  logLine('unhandledRejection', err?.stack || String(err));
});

logLine('module loaded');
const PRELOAD = path.join(__dirname, 'preload.cjs');
const DIST_INDEX = path.join(__dirname, '..', 'dist', 'index.html');
const DEV_URL = process.env.VOXSUB_DEV_URL || '';
const LOCALE = ['zh', 'en', 'th'].includes(process.env.VOXSUB_LOCALE) ? process.env.VOXSUB_LOCALE : 'zh';
const SHOT_PATH = process.env.VOXSUB_SCREENSHOT_PATH
  || path.join(__dirname, '..', `screenshot-${LOCALE}.png`);
const QUEUE_ENTRY = PACKAGED
  ? pathToFileURL(path.join(process.resourcesPath, 'translator-core', 'src', 'queue.mjs')).href
  : '../../../packages/translator-core/src/queue.mjs';
const CONFIG_ENTRY = PACKAGED
  ? pathToFileURL(path.join(process.resourcesPath, 'translator-core', 'src', 'config.mjs')).href
  : '../../../packages/translator-core/src/config.mjs';
const ASR_ENTRY = PACKAGED
  ? pathToFileURL(path.join(process.resourcesPath, 'translator-core', 'src', 'asr.mjs')).href
  : '../../../packages/translator-core/src/asr.mjs';
const OLLAMA_BASE = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
const OLLAMA_DOWNLOAD_PAGE = 'https://ollama.com/download';
const OLLAMA_INSTALLER_URL = 'https://ollama.com/download/OllamaSetup.exe';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function captureWindowPng(target) {
  const dbg = target.webContents.debugger;
  let attached = false;
  try {
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
      attached = true;
    }
  } catch {
    // If DevTools is already attached, reuse that session.
  }
  try {
    await dbg.sendCommand('Page.enable');
    const result = await dbg.sendCommand('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
    });
    if (!result?.data) throw new Error('CDP returned no screenshot data');
    return Buffer.from(result.data, 'base64');
  } finally {
    if (attached) {
      try { dbg.detach(); } catch { /* ignore */ }
    }
  }
}

function sendOllamaProgress(payload) {
  try {
    if (win && !win.isDestroyed()) win.webContents.send('ollama:progress', payload);
  } catch {
    // The window may be closing; progress is best-effort.
  }
}

async function pingOllama(timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/version`, { signal: controller.signal });
    if (!res.ok) return { online: false, status: res.status };
    const data = await res.json();
    return { online: true, version: data?.version ?? null };
  } catch (err) {
    return { online: false, error: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function readOllamaFromRegistry() {
  if (process.platform !== 'win32') return null;
  const keys = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  for (const key of keys) {
    try {
      const { stdout } = await execFileAsync('reg', ['query', key, '/s'], {
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });
      for (const block of stdout.split(/\r?\n\r?\n/)) {
        if (!/DisplayName\s+REG_SZ\s+.*Ollama/i.test(block)) continue;
        const location = block.match(/InstallLocation\s+REG_SZ\s+(.+)/i);
        if (location) {
          const exe = path.join(location[1].trim().replace(/^"|"$/g, ''), 'ollama.exe');
          if (fs.existsSync(exe)) return exe;
        }
        const icon = block.match(/DisplayIcon\s+REG_SZ\s+(.+)/i);
        if (icon) {
          const exe = icon[1].trim().replace(/^"|"$/g, '').replace(/,\d+$/, '');
          if (fs.existsSync(exe)) return exe;
        }
      }
    } catch {
      // Try the next registry hive.
    }
  }
  return null;
}

async function findOllamaExe() {
  const candidates = [
    process.env.OLLAMA_EXE,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Ollama', 'ollama.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Ollama', 'ollama.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Ollama', 'ollama.exe'),
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Programs', 'Ollama', 'ollama.exe'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return path.resolve(candidate);
    } catch {
      // Ignore unreadable candidates.
    }
  }
  const registry = await readOllamaFromRegistry();
  if (registry) return registry;
  try {
    const { stdout } = await execFileAsync('where', ['ollama'], { windowsHide: true });
    const first = stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  } catch {
    // Not on PATH.
  }
  return null;
}

async function waitForOllama(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await pingOllama(1500);
    if (status.online) return status;
    await sleep(600);
  }
  return { online: false };
}

async function startOllama(exe) {
  sendOllamaProgress({ phase: 'starting', exe });
  try {
    const env = { ...process.env };
    if (process.env.OLLAMA_HOST) {
      // `ollama serve` expects host:port, not a URL with a scheme.
      env.OLLAMA_HOST = OLLAMA_BASE.replace(/^https?:\/\//, '').replace(/\/$/, '');
    }
    const child = spawn(exe, ['serve'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env,
    });
    child.on('error', (err) => {
      logLine('ollama serve spawn error', err?.message || String(err));
    });
    child.on('exit', (code, signal) => {
      logLine('ollama serve exit', code, signal);
    });
    logLine('ollama serve spawned', child.pid, exe, env.OLLAMA_HOST || '(default)');
    child.unref();
  } catch (err) {
    return { ok: false, error: String(err?.message || err), exe };
  }
  const status = await waitForOllama(30_000);
  if (!status.online) {
    return { ok: false, error: `ollama serve 已启动，但 ${OLLAMA_BASE} 没有响应`, exe };
  }
  return { ok: true, online: true, started: true, exe, version: status.version ?? null };
}

async function downloadFile(url, dest, onProgress) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30 * 60 * 1000);
  let file = null;
  try {
    const res = await fetch(url, { redirect: 'follow', signal: controller.signal });
    if (!res.ok) throw new Error(`下载失败：HTTP ${res.status}`);
    if (!res.body) throw new Error('下载失败：响应为空');
    const total = Number(res.headers.get('content-length')) || 0;
    file = fs.createWriteStream(dest);
    const fileError = new Promise((_, reject) => file.on('error', reject));
    const reader = res.body.getReader();
    let received = 0;
    let lastReport = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (!file.write(Buffer.from(value))) {
        await Promise.race([new Promise((resolve) => file.once('drain', resolve)), fileError]);
      }
      const now = Date.now();
      if (now - lastReport > 400) {
        lastReport = now;
        onProgress?.({ received, total, percent: total ? Math.min(99, Math.round((received / total) * 100)) : null });
      }
    }
    await new Promise((resolve, reject) => {
      file.end((err) => (err ? reject(err) : resolve()));
    });
    onProgress?.({ received, total, percent: 100 });
    return dest;
  } catch (err) {
    try { file?.destroy(); } catch { /* ignore */ }
    fs.rmSync(dest, { force: true });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function ollamaStatus() {
  const [ping, exe] = await Promise.all([pingOllama(), findOllamaExe()]);
  return {
    ok: true,
    online: Boolean(ping.online),
    version: ping.version ?? null,
    host: OLLAMA_BASE,
    exe: exe || null,
    installed: Boolean(exe),
    downloadUrl: OLLAMA_DOWNLOAD_PAGE,
    installer: path.join(APP_DATA, 'ollama', 'OllamaSetup.exe'),
  };
}

async function ensureOllama() {
  sendOllamaProgress({ phase: 'checking' });
  const current = await pingOllama();
  if (current.online) {
    const exe = await findOllamaExe();
    return { ok: true, online: true, started: false, exe, version: current.version ?? null, installed: Boolean(exe) };
  }
  const exe = await findOllamaExe();
  if (exe) return startOllama(exe);

  const installerPath = path.join(APP_DATA, 'ollama', 'OllamaSetup.exe');
  let installer = installerPath;
  try {
    if (!fs.existsSync(installerPath) || fs.statSync(installerPath).size < 20 * 1024 * 1024) {
      sendOllamaProgress({ phase: 'download', percent: 0 });
      installer = await downloadFile(OLLAMA_INSTALLER_URL, installerPath, (progress) => {
        sendOllamaProgress({ phase: 'download', ...progress });
      });
    }
  } catch (err) {
    return {
      ok: false,
      needsInstall: true,
      error: String(err?.message || err),
      downloadUrl: OLLAMA_DOWNLOAD_PAGE,
    };
  }

  sendOllamaProgress({ phase: 'install' });
  const openError = await shell.openPath(installer);
  if (openError) {
    return {
      ok: false,
      needsInstall: true,
      error: openError,
      installer,
      downloadUrl: OLLAMA_DOWNLOAD_PAGE,
    };
  }

  const deadline = Date.now() + 10 * 60 * 1000;
  while (Date.now() < deadline) {
    await sleep(2000);
    const status = await pingOllama(1500);
    if (status.online) {
      const found = await findOllamaExe();
      return {
        ok: true,
        online: true,
        started: true,
        installed: true,
        exe: found || null,
        version: status.version ?? null,
      };
    }
  }
  return {
    ok: false,
    needsInstall: true,
    installerOpened: true,
    installer,
    error: '安装器已打开，请完成安装后点击重试',
    downloadUrl: OLLAMA_DOWNLOAD_PAGE,
  };
}

function cudaDllDirs() {
  const roots = PACKAGED
    ? [path.join(process.resourcesPath, 'python', 'Lib', 'site-packages', 'nvidia')]
    : [
      path.join(WORKSPACE, 'apps', 'desktop', 'resources', 'python', 'Lib', 'site-packages', 'nvidia'),
      path.join(WORKSPACE, '.venv-asr', 'Lib', 'site-packages', 'nvidia'),
    ];
  const dirs = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const pkg of fs.readdirSync(root, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      for (const sub of ['bin', 'lib']) {
        const dir = path.join(root, pkg.name, sub);
        if (fs.existsSync(dir)) dirs.push(dir);
      }
    }
  }
  return dirs;
}

function addCudaDllPath() {
  const dirs = cudaDllDirs();
  if (dirs.length) {
    process.env.PATH = [...dirs, process.env.PATH].filter(Boolean).join(path.delimiter);
  }
  return dirs;
}

if (PACKAGED) {
  const resources = process.resourcesPath;
  process.env.FFMPEG_PATH ||= path.join(resources, 'ffmpeg', 'ffmpeg.exe');
  process.env.FFPROBE_PATH ||= path.join(resources, 'ffmpeg', 'ffprobe.exe');
  process.env.VOXSUB_ASR_PYTHON ||= path.join(resources, 'python', 'python.exe');
  process.env.VOXSUB_ASR_WORKER ||= path.join(resources, 'python', 'asr-worker', 'transcribe.py');
  process.env.PYTHONPATH ||= path.join(resources, 'python', 'Lib', 'site-packages');
  process.env.VOXSUB_ASR_MODEL_DIR ||= path.join(APP_DATA, 'models', 'faster-whisper');
  process.env.HF_HOME ||= path.join(APP_DATA, 'hf-cache');
  process.env.HF_ENDPOINT ||= 'https://hf-mirror.com';
}
addCudaDllPath();

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'voxsub-file',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

app.disableHardwareAcceleration();
app.setPath('userData', PACKAGED ? path.join(APP_DATA, 'electron') : path.join(WORKSPACE, '.electron-user-data'));
app.setPath('sessionData', PACKAGED ? path.join(APP_DATA, 'electron-session') : path.join(WORKSPACE, '.electron-session-data'));

const ALLOWED_ROOTS = [WORKSPACE, APP_DATA, JOBS_DIR];

// Source videos usually live outside the app roots; allow only paths that
// belong to a known job so the calibration editor can stream the original.
const JOB_INPUTS = new Set();

function rememberJobInput(input) {
  try {
    if (input) JOB_INPUTS.add(path.resolve(String(input)));
  } catch {
    // Ignore malformed paths.
  }
}

function allowedFile(target, { allowJobInputs = false } = {}) {
  const resolved = path.resolve(String(target));
  const ok = ALLOWED_ROOTS.some((root) => {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    return resolved.startsWith(prefix);
  }) || (allowJobInputs && JOB_INPUTS.has(resolved));
  if (!ok) throw new Error('path outside app roots');
  return resolved;
}

function ollamaModelRoots() {
  const candidates = [
    process.env.OLLAMA_MODELS,
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, '.ollama', 'models'),
    path.join(WORKSPACE, '.ollama', 'models'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Ollama', 'models'),
  ].filter(Boolean);
  const roots = [];
  for (const candidate of candidates) {
    try {
      const resolved = path.resolve(candidate);
      if (fs.existsSync(resolved) && !roots.includes(resolved)) roots.push(resolved);
    } catch {
      // Ignore unreadable candidates.
    }
  }
  return roots;
}

function manifestPathForTag(store, tag) {
  const raw = String(tag ?? '');
  const split = raw.lastIndexOf(':');
  const repo = split >= 0 ? raw.slice(0, split) : raw;
  const version = split >= 0 ? raw.slice(split + 1) : 'latest';
  const parts = repo.split('/').filter(Boolean);
  if (parts.length === 1) parts.unshift('library');
  return path.join(store, 'manifests', 'registry.ollama.ai', ...parts, version);
}

function findModelStore(tag) {
  for (const store of ollamaModelRoots()) {
    const manifest = manifestPathForTag(store, tag);
    if (fs.existsSync(manifest)) return { storeDir: store, manifestPath: manifest };
  }
  return null;
}

async function fetchJson(url, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function postJson(url, body, timeoutMs = 10 * 60 * 1000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : {};
  } finally {
    clearTimeout(timer);
  }
}

function keepAliveValue(value) {
  if (value === 'forever' || value === '-1') return -1;
  return value || '2h';
}

async function ollamaPs() {
  try {
    return await fetchJson(`${OLLAMA_BASE}/api/ps`, 4000);
  } catch {
    return { models: [] };
  }
}

async function modelStatus() {
  const [data, config] = await Promise.all([ollamaPs(), loadCoreConfig()]);
  const models = (data.models ?? []).map((item) => {
    const profile = Object.values(config.MODELS).find((entry) => entry.model === item.name) || null;
    const expiresAt = item.expires_at ? Date.parse(item.expires_at) : null;
    return {
      name: item.name,
      id: profile?.id || item.name,
      label: profile?.label || item.name,
      loaded: true,
      size: Number(item.size) || 0,
      sizeVram: Number(item.size_vram) || 0,
      expiresAt,
      remainingMs: expiresAt ? Math.max(0, expiresAt - Date.now()) : null,
    };
  });
  let asr = null;
  try {
    const core = await loadAsrCore();
    asr = core.getAsrStatus();
  } catch (err) {
    asr = { state: 'error', error: String(err?.message || err) };
  }
  return {
    ok: true,
    ollamaHost: OLLAMA_BASE,
    models,
    asr,
    now: Date.now(),
  };
}

async function warmModels({
  draftModel,
  reviewModel,
  reviewMode,
  sourceLang,
  targetLang,
  keepAlive: keepAliveInput,
  scope,
}) {
  const config = await loadCoreConfig();
  const tags = await fetchJson(`${OLLAMA_BASE}/api/tags`, 5000);
  const installed = new Set((tags.models ?? []).map((item) => item.name));
  const chosen = new Map();

  if (scope === 'all') {
    for (const profile of Object.values(config.MODELS)) {
      if (installed.has(profile.model)) chosen.set(profile.model, profile);
    }
  } else {
    const draft = config.profileForModel(draftModel);
    if (installed.has(draft.model)) chosen.set(draft.model, draft);
    if (reviewMode !== 'off') {
      const review = config.resolveReviewProfile(sourceLang, targetLang, reviewModel);
      if (review && installed.has(review.model)) chosen.set(review.model, review);
    }
  }

  const psData = await ollamaPs();
  const loaded = new Map((psData.models ?? []).map((item) => [item.name, item]));
  const keepAlive = keepAliveValue(keepAliveInput);
  const warmed = [];
  const skipped = [];
  const failed = [];
  // Warm the review model first and the draft model last. On an 8 GB card the
  // second load evicts the first, so this leaves the model the job needs first
  // resident when the user only has room for one.
  const entries = [...chosen.entries()];
  if (entries.length > 1) entries.reverse();
  for (const [name, profile] of entries) {
    const current = loaded.get(name);
    const remaining = current?.expires_at ? Date.parse(current.expires_at) - Date.now() : 0;
    if (current && remaining > 60_000) {
      skipped.push(name);
      continue;
    }
    try {
      await postJson(`${OLLAMA_BASE}/api/generate`, {
        model: name,
        prompt: 'Ready',
        stream: false,
        keep_alive: keepAlive,
        options: {
          temperature: 0.1,
          num_ctx: profile.numCtx ?? 4096,
          num_predict: 1,
        },
      });
      warmed.push(name);
    } catch (err) {
      failed.push({ name, error: String(err?.message || err) });
    }
  }
  const after = await ollamaPs();
  const resident = (after.models ?? []).map((item) => item.name).filter((name) => chosen.has(name));
  return {
    ok: failed.length === 0,
    warmed,
    skipped,
    failed,
    keepAlive,
    requested: [...chosen.keys()],
    resident,
    limited: resident.length < chosen.size,
  };
}

async function unloadModels({ models }) {
  const removed = [];
  const failed = [];
  for (const name of models ?? []) {
    try {
      await postJson(`${OLLAMA_BASE}/api/generate`, {
        model: name,
        prompt: ' ',
        stream: false,
        keep_alive: 0,
        options: { num_predict: 1 },
      }, 30_000);
      removed.push(name);
    } catch (err) {
      failed.push({ name, error: String(err?.message || err) });
    }
  }
  return { ok: failed.length === 0, removed, failed };
}


let coreConfig = null;
async function loadCoreConfig() {
  if (!coreConfig) coreConfig = await import(CONFIG_ENTRY);
  return coreConfig;
}

let asrCore = null;
async function loadAsrCore() {
  if (!asrCore) asrCore = await import(ASR_ENTRY);
  return asrCore;
}

const QWEN_ASR_ID = 'qwen3-asr-1.7b';
const ASR_MODELS = [
  { id: 'small', label: 'small', speed: 'fast', backend: 'faster-whisper' },
  { id: 'medium', label: 'medium', speed: 'balanced', backend: 'faster-whisper' },
  { id: 'large-v3', label: 'large-v3', speed: 'quality', backend: 'faster-whisper' },
  { id: QWEN_ASR_ID, label: 'Qwen3-ASR 1.7B', speed: 'qwen-quality', backend: 'qwen3-asr' },
];

function asrModelDir() {
  return process.env.VOXSUB_ASR_MODEL_DIR
    || (PACKAGED
      ? path.join(APP_DATA, 'models', 'faster-whisper')
      : path.join(WORKSPACE, 'models', 'faster-whisper'));
}

function qwenAsrDir() {
  return process.env.VOXSUB_QWEN_ASR_MODEL_DIR
    || (PACKAGED
      ? path.join(APP_DATA, 'models', 'qwen3-asr-1.7b')
      : path.join(WORKSPACE, 'models', 'qwen3-asr-1.7b'));
}

function qwenAsrPython() {
  return process.env.VOXSUB_QWEN_ASR_PYTHON
    || (PACKAGED
      ? path.join(process.resourcesPath, 'qwen-asr', 'python.exe')
      : path.join(WORKSPACE, '.venv-qwen-asr', 'Scripts', 'python.exe'));
}

function qwenAsrWorker() {
  return process.env.VOXSUB_QWEN_ASR_WORKER
    || (PACKAGED
      ? path.join(process.resourcesPath, 'python', 'qwen-asr-worker', 'transcribe_qwen.py')
      : path.join(WORKSPACE, 'python', 'qwen-asr-worker', 'transcribe_qwen.py'));
}

function directorySize(dir) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += directorySize(full);
      else if (entry.isFile()) {
        try { total += fs.statSync(full).size; } catch { /* ignore */ }
      }
    }
  } catch {
    // Missing/unreadable model directory means "not downloaded".
  }
  return total;
}

function asrModelStatus(id) {
  const entry = ASR_MODELS.find((item) => item.id === id);
  if (entry?.backend === 'qwen3-asr') {
    const dir = qwenAsrDir();
    let downloaded = false;
    try {
      const indexPath = path.join(dir, 'model.safetensors.index.json');
      let expected = ['model.safetensors'];
      if (fs.existsSync(indexPath)) {
        const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
        const shards = [...new Set(Object.values(index.weight_map || {}))];
        if (shards.length) expected = shards;
      }
      downloaded = fs.existsSync(path.join(dir, 'config.json'))
        && expected.every((name) => {
          const file = path.join(dir, name);
          return fs.existsSync(file) && fs.statSync(file).size > 100 * 1024 * 1024;
        });
    } catch {
      downloaded = false;
    }
    return {
      id,
      label: entry.label,
      backend: 'qwen3-asr',
      downloaded,
      path: dir,
      size: directorySize(dir),
      python: qwenAsrPython(),
      pythonReady: fs.existsSync(qwenAsrPython()),
    };
  }

  const dir = asrModelDir();
  const modelPath = path.join(dir, `models--Systran--faster-whisper-${id}`);
  const snapshots = path.join(modelPath, 'snapshots');
  let downloaded = false;
  try {
    if (fs.existsSync(snapshots)) {
      for (const entry of fs.readdirSync(snapshots, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const weight = path.join(snapshots, entry.name, 'model.bin');
        if (fs.existsSync(weight) && fs.statSync(weight).size > 10 * 1024 * 1024) {
          downloaded = true;
          break;
        }
      }
    }
  } catch {
    downloaded = false;
  }
  return {
    id,
    label: entry?.label || id,
    backend: 'faster-whisper',
    downloaded,
    path: modelPath,
    size: directorySize(modelPath),
  };
}

async function listAsrModels() {
  return ASR_MODELS.map((item) => ({ ...item, ...asrModelStatus(item.id) }));
}

function asrPython() {
  if (process.env.VOXSUB_ASR_PYTHON) return process.env.VOXSUB_ASR_PYTHON;
  const portable = PACKAGED
    ? path.join(process.resourcesPath, 'python', 'python.exe')
    : path.join(WORKSPACE, 'apps', 'desktop', 'resources', 'python', 'python.exe');
  if (fs.existsSync(portable)) return portable;
  return path.join(WORKSPACE, '.venv-asr', 'Scripts', 'python.exe');
}

function asrWorker() {
  return process.env.VOXSUB_ASR_WORKER
    || (PACKAGED
      ? path.join(process.resourcesPath, 'python', 'asr-worker', 'transcribe.py')
      : path.join(WORKSPACE, 'python', 'asr-worker', 'transcribe.py'));
}

async function downloadQwenAsrModel() {
  const python = qwenAsrPython();
  const worker = qwenAsrWorker();
  if (!fs.existsSync(python)) {
    throw new Error(`Qwen3-ASR 运行环境未安装：找不到 ${python}`);
  }
  if (!fs.existsSync(worker)) throw new Error(`Qwen3-ASR worker not found: ${worker}`);
  const dir = qwenAsrDir();
  fs.mkdirSync(dir, { recursive: true });
  const env = {
    ...process.env,
    HF_ENDPOINT: process.env.HF_ENDPOINT || 'https://hf-mirror.com',
    HF_HOME: process.env.HF_HOME || path.join(APP_DATA, 'hf-cache'),
    HF_HUB_DISABLE_XET: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
  };
  return new Promise((resolve, reject) => {
    const child = spawn(python, [
      worker,
      '--download-only',
      '--qwen-dir', dir,
    ], { env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error('Qwen3-ASR model download timed out'));
    }, 60 * 60 * 1000);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error((stderr || stdout).trim().slice(-1500) || `Qwen3-ASR download failed (exit ${code})`));
        return;
      }
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      let summary = null;
      for (let i = lines.length - 1; i >= 0; i--) {
        try { summary = JSON.parse(lines[i]); break; } catch { /* keep looking */ }
      }
      resolve(summary || { ok: true, model: 'Qwen3-ASR-1.7B', model_dir: dir });
    });
  });
}

async function downloadAsrModel(id) {
  const allowed = ASR_MODELS.some((item) => item.id === id);
  if (!allowed) throw new Error(`unsupported ASR model: ${id}`);
  if (id === QWEN_ASR_ID) return downloadQwenAsrModel();
  const python = asrPython();
  const worker = asrWorker();
  if (!fs.existsSync(python)) throw new Error(`ASR python not found: ${python}`);
  if (!fs.existsSync(worker)) throw new Error(`ASR worker not found: ${worker}`);
  const dir = asrModelDir();
  fs.mkdirSync(dir, { recursive: true });
  const env = {
    ...process.env,
    HF_ENDPOINT: process.env.HF_ENDPOINT || 'https://hf-mirror.com',
    HF_HOME: process.env.HF_HOME || path.join(APP_DATA, 'hf-cache'),
    HF_HUB_DISABLE_XET: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
  };
  return new Promise((resolve, reject) => {
    const child = spawn(python, [
      worker,
      '--download-only',
      '--model', id,
      '--model-dir', dir,
    ], { env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error(`ASR model download timed out: ${id}`));
    }, 30 * 60 * 1000);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error((stderr || stdout).trim().slice(-1500) || `download failed (exit ${code})`));
        return;
      }
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      let summary = null;
      for (let i = lines.length - 1; i >= 0; i--) {
        try { summary = JSON.parse(lines[i]); break; } catch { /* keep looking */ }
      }
      resolve(summary || { ok: true, model: id, model_dir: dir });
    });
  });
}

async function listTranslationModels() {
  const roots = ollamaModelRoots();
  let tags = [];
  let error = null;
  try {
    const data = await fetchJson(`${OLLAMA_BASE}/api/tags`);
    tags = Array.isArray(data.models) ? data.models : [];
  } catch (err) {
    error = `Ollama 未响应：${err.message || String(err)}`;
  }
  const config = await loadCoreConfig();
  const models = tags.map((tag) => {
    const profile = Object.values(config.MODELS).find((item) => item.model === tag.name) || null;
    const store = findModelStore(tag.name);
    return {
      name: tag.name,
      id: profile?.id || tag.name,
      label: profile?.label || tag.name,
      mode: profile?.mode || 'chat-json',
      size: Number(tag.size) || 0,
      modifiedAt: tag.modified_at || null,
      custom: !profile,
      recommendedDraft: profile?.id === config.DEFAULT_DRAFT_MODEL,
      recommendedReview: profile?.id === 'hy-mt-7b',
      storeDir: store?.storeDir || null,
      manifestPath: store?.manifestPath || null,
    };
  });
  models.sort((a, b) => (
    Number(b.recommendedDraft) - Number(a.recommendedDraft)
    || Number(b.recommendedReview) - Number(a.recommendedReview)
    || a.label.localeCompare(b.label)
  ));
  return {
    ok: !error,
    error,
    ollamaHost: OLLAMA_BASE,
    storeDirs: roots,
    models,
    reviewByPair: config.REVIEW_BY_PAIR,
    defaults: {
      draft: config.DEFAULT_DRAFT_MODEL,
      review: config.DEFAULT_REVIEW_MODEL,
      keepAlive: config.DEFAULT_KEEP_ALIVE,
    },
  };
}

function appInfo() {
  const roots = ollamaModelRoots();
  return {
    jobsDir: JOBS_DIR,
    version: app.getVersion(),
    dataDir: APP_DATA,
    asrModelDir: asrModelDir(),
    qwenAsrDir: qwenAsrDir(),
    qwenAsrPython: qwenAsrPython(),
    qwenAsrReady: fs.existsSync(qwenAsrPython()) && fs.existsSync(qwenAsrWorker()),
    ollamaHost: OLLAMA_BASE,
    ollamaModelsDir: roots[0] || null,
    ollamaModelDirs: roots,
  };
}

let win = null;
let queue = null;
let queueInit = null;
let queueCore = null;

async function loadQueueCore() {
  if (!queueCore) queueCore = await import(QUEUE_ENTRY);
  return queueCore;
}

async function initQueue() {
  if (queue) return queue;
  if (!queueInit) {
    queueInit = loadQueueCore().then(({ JobQueue, prepareJob, exportJob }) => {
      queue = new JobQueue({
        concurrency: 1,
        persistPath: path.join(JOBS_DIR, 'queue.json'),
        jobsDir: JOBS_DIR,
        runner: (options, ctx) => prepareJob(options, ctx),
        exporter: (jobDir, ctx) => exportJob(jobDir, ctx),
      });
      queue.on('update', (job) => {
        rememberJobInput(job?.options?.input);
        if (win && !win.isDestroyed()) win.webContents.send('job:update', job);
      });
      for (const job of queue.list()) rememberJobInput(job?.options?.input);
      queue.resume();
      return queue;
    });
  }
  return queueInit;
}

function createWindow() {
  const width = Number(process.env.VOXSUB_WINDOW_WIDTH) || 1180;
  const height = Number(process.env.VOXSUB_WINDOW_HEIGHT) || 760;
  win = new BrowserWindow({
    width,
    height,
    minWidth: 940,
    minHeight: 620,
    backgroundColor: '#0A0E14',
    title: 'VoxSub',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('did-fail-load', (_event, code, description, url) => {
    logLine('renderer load failed', code, description, url);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    logLine('renderer gone', JSON.stringify(details));
  });
  if (DEV_URL) {
    const url = new URL(DEV_URL);
    url.searchParams.set('lng', LOCALE);
    win.loadURL(url.toString());
  } else {
    if (!fs.existsSync(DIST_INDEX)) {
      throw new Error('renderer bundle missing: run npm run build');
    }
    win.loadFile(DIST_INDEX, { query: { lng: LOCALE } });
  }

  if (process.env.VOXSUB_PREVIEW_CLICK !== undefined) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      const index = Number(process.env.VOXSUB_PREVIEW_CLICK) || 0;
      await win.webContents.executeJavaScript(
        `document.querySelectorAll('.artifact')[${index}]?.click()`,
      ).catch(() => {});
    });
  }

  if (process.env.VOXSUB_SHOT_CLICK_SELECTOR) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      const selectors = String(process.env.VOXSUB_SHOT_CLICK_SELECTOR)
        .split('|')
        .map((item) => item.trim())
        .filter(Boolean);
      for (const selector of selectors) {
        await win.webContents.executeJavaScript(
          `document.querySelector(${JSON.stringify(selector)})?.click()`,
        ).catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    });
  }

  if (process.env.VOXSUB_SHOT_EVAL) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise((resolve) => setTimeout(resolve, 1600));
      await win.webContents.executeJavaScript(process.env.VOXSUB_SHOT_EVAL).catch(() => {});
    });
  }

  if (process.env.VOXSUB_SCREENSHOT) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise((resolve) => setTimeout(resolve, Number(process.env.VOXSUB_SCREENSHOT_WAIT) || 1600));
      try {
        const pageState = await win.webContents.executeJavaScript(
          '({ url: location.href, title: document.title, text: document.body?.innerText?.slice(0, 160) || "" })',
        ).catch((err) => ({ error: String(err?.message || err) }));
        logLine('screenshot page', JSON.stringify(pageState));
        const png = await captureWindowPng(win);
        fs.writeFileSync(SHOT_PATH, png);
        logLine('screenshot saved', SHOT_PATH, png.length);
      } catch (err) {
        logLine('screenshot failed', err?.stack || String(err));
        console.error('screenshot failed', err);
      }
      app.quit();
    });
  }
}

ipcMain.handle('dialog:pickVideo', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '选择视频',
    properties: ['openFile'],
    filters: [
      { name: 'Video', extensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'ts'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('dialog:pickOutput', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '选择任务目录',
    defaultPath: JOBS_DIR,
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('job:add', async (_event, opts) => {
  if (!opts?.input || !fs.existsSync(opts.input)) throw new Error('video file not found');
  if (!opts.targetLang) throw new Error('target language is required');
  const q = await initQueue();
  const id = q.add({
    input: opts.input,
    sourceLang: opts.sourceLang || 'auto',
    targetLang: opts.targetLang,
    outRoot: opts.outRoot || JOBS_DIR,
    reviewMode: opts.reviewMode || 'flagged',
    reviewModel: opts.reviewModel || 'auto',
    draftModel: opts.draftModel || 'qwen3.5-4b',
    keepAlive: opts.keepAlive || '2h',
    glossary: opts.glossary || '',
    asrGapFill: opts.asrGapFill !== false,
    asrPersistent: true,
    burnMode: opts.burnMode || 'hard',
    encoder: opts.encoder || 'auto',
    stylePreset: opts.stylePreset || 'landscape',
    bilingual: Boolean(opts.bilingual),
    asrModel: opts.asrModel || 'small',
    asrDevice: opts.asrDevice || 'auto',
    asrCompute: opts.asrDevice === 'cuda' ? 'float16' : 'int8',
    asrPython: asrPython(),
    asrModelDir: asrModelDir(),
    asrBackend: opts.asrBackend || 'faster-whisper',
    asrQwenDir: opts.asrBackend === 'qwen3-asr' ? qwenAsrDir() : null,
    asrQwenPython: opts.asrBackend === 'qwen3-asr' ? qwenAsrPython() : null,
    asrTimestampModel: opts.asrTimestampModel || 'medium',
    asrQwenBatch: 8,
  });
  rememberJobInput(opts.input);
  return id;
});

ipcMain.handle('models:list', async () => listTranslationModels());
ipcMain.handle('models:status', async () => modelStatus());
ipcMain.handle('models:warm', async (_event, opts) => warmModels(opts || {}));
ipcMain.handle('models:unload', async (_event, opts) => unloadModels(opts || {}));

ipcMain.handle('ollama:status', async () => ollamaStatus());
ipcMain.handle('ollama:ensure', async () => ensureOllama());
ipcMain.handle('ollama:openDownload', async () => {
  await shell.openExternal(OLLAMA_DOWNLOAD_PAGE);
  return true;
});

ipcMain.handle('asr:list', async () => listAsrModels());
ipcMain.handle('asr:status', async () => {
  const core = await loadAsrCore();
  return core.getAsrStatus();
});
ipcMain.handle('asr:load', async (_event, opts) => {
  if (opts?.model === QWEN_ASR_ID) {
    return {
      state: 'unsupported',
      model: QWEN_ASR_ID,
      error: 'Qwen3-ASR 在任务内加载，不支持常驻预热',
    };
  }
  const core = await loadAsrCore();
  return core.loadAsrModel({
    model: opts?.model || 'small',
    device: opts?.device || 'auto',
    computeType: opts?.computeType || (opts?.device === 'cuda' ? 'float16' : 'int8'),
    modelDir: asrModelDir(),
    python: asrPython(),
  });
});
ipcMain.handle('asr:release', async () => {
  const core = await loadAsrCore();
  return core.releaseAsrSession('manual');
});

ipcMain.handle('asr:download', async (_event, id) => downloadAsrModel(String(id)));

ipcMain.handle('job:list', async () => {
  const q = await initQueue();
  return q.list();
});

ipcMain.handle('job:cancel', async (_event, id) => {
  const q = await initQueue();
  return q.cancel(String(id));
});

ipcMain.handle('job:remove', async (_event, id) => {
  const q = await initQueue();
  return q.remove(String(id));
});

ipcMain.handle('job:readText', async (_event, target) => {
  const file = allowedFile(target);
  return fs.readFileSync(file, 'utf8');
});

function jobDirOf(job) {
  const dir = job?.jobDir || job?.result?.jobDir;
  if (!dir) throw new Error('job folder not found');
  const root = path.resolve(JOBS_DIR);
  const target = path.resolve(dir);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error('job folder outside jobs dir');
  }
  return target;
}

ipcMain.handle('job:translation:get', async (_event, id) => {
  const q = await initQueue();
  const job = q.get(String(id));
  if (!job) throw new Error('job not found');
  const { readTranslationDraft, readPrepared, summarizeTranslation } = await loadQueueCore();
  const jobDir = jobDirOf(job);
  const doc = readTranslationDraft(jobDir);
  const prepared = readPrepared(jobDir);
  return {
    ok: true,
    jobId: job.id,
    state: job.state,
    input: prepared.input,
    previewFile: prepared.previewFile || prepared.input,
    sourceLang: prepared.sourceLang,
    targetLang: prepared.targetLang,
    subtitleSource: prepared.subtitleSource,
    durationMs: prepared.durationMs,
    burnMode: prepared.options?.burnMode ?? 'hard',
    bilingual: Boolean(prepared.options?.bilingual),
    stylePreset: prepared.options?.stylePreset ?? 'landscape',
    cues: doc.cues,
    summary: doc.summary ?? summarizeTranslation(doc.cues),
    machineSummary: doc.machineSummary ?? null,
    warnings: prepared.warnings ?? [],
  };
});

ipcMain.handle('job:translation:save', async (_event, payload) => {
  const id = String(payload?.id ?? '');
  if (!Array.isArray(payload?.cues)) throw new Error('cues must be an array');
  const q = await initQueue();
  const job = q.get(id);
  if (!job) throw new Error('job not found');
  const { saveTranslationDraft } = await loadQueueCore();
  const doc = saveTranslationDraft(jobDirOf(job), payload.cues);
  q.updateSummary(id, {
    total: doc.summary.total,
    empty: doc.summary.empty,
    withFlags: doc.summary.flagged,
    fallback: doc.summary.fallback,
    flagCounts: doc.summary.flagCounts,
  });
  return { ok: true, summary: doc.summary, updatedAt: doc.updatedAt };
});

ipcMain.handle('job:export', async (_event, payload) => {
  const id = String(payload?.id ?? '');
  const q = await initQueue();
  const job = q.get(id);
  if (!job) throw new Error('job not found');
  if (Array.isArray(payload?.cues)) {
    const { saveTranslationDraft } = await loadQueueCore();
    saveTranslationDraft(jobDirOf(job), payload.cues);
  }
  await q.startExport(id, { allowEmpty: Boolean(payload?.allowEmpty) });
  return { ok: true };
});

ipcMain.handle('job:open', async (_event, target) => {
  if (!target) return 'missing path';
  return shell.openPath(String(target));
});

ipcMain.handle('job:reveal', async (_event, target) => {
  if (!target) return;
  shell.showItemInFolder(String(target));
});

ipcMain.handle('app:info', async () => appInfo());

logLine('boot', `packaged=${PACKAGED}`, `appData=${APP_DATA}`, `jobs=${JOBS_DIR}`);

app.whenReady().then(async () => {
  logLine('ready');
  fs.mkdirSync(JOBS_DIR, { recursive: true });
  protocol.handle('voxsub-file', async (request) => {
    try {
      const url = new URL(request.url);
      const file = allowedFile(url.searchParams.get('path'), { allowJobInputs: true });
      return net.fetch(pathToFileURL(file).toString());
    } catch {
      return new Response('forbidden', { status: 403 });
    }
  });
  try {
    createWindow();
    logLine('window created');
  } catch (err) {
    logLine('window failed', err?.stack || String(err));
  }
  try {
    await initQueue();
    logLine('queue ready');
  } catch (err) {
    logLine('queue init failed', err?.stack || String(err));
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((err) => {
  logLine('boot failed', err?.stack || String(err));
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  loadAsrCore()
    .then((core) => core.disposeAsrSession())
    .catch(() => {});
});
