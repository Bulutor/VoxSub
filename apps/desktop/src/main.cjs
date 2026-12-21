const { app, BrowserWindow, Menu, dialog, ipcMain, shell, protocol, clipboard, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
const runtimeLayout = require('./runtime-layout.cjs');

const execFileAsync = promisify(execFile);

const WORKSPACE = path.resolve(__dirname, '../../..');
const PACKAGED = app.isPackaged;
const INSTALL_DIR = PACKAGED ? path.dirname(process.execPath) : WORKSPACE;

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

// Tools and models are kept beside the executable (or in the repo for dev
// runs). The app configures its own child-process environment; nothing is
// written to the user's or machine's persistent environment variables.
const RUNTIME = runtimeLayout.resolveRuntimeDirs({
  packaged: PACKAGED,
  installDir: INSTALL_DIR,
  workspace: WORKSPACE,
  appData: APP_DATA,
});
const TOOLS_DIR = RUNTIME.toolsDir;
const MODELS_DIR = RUNTIME.modelsDir;
for (const [key, value] of Object.entries(runtimeLayout.runtimeEnvDefaults(RUNTIME))) {
  if (!process.env[key]) process.env[key] = value;
}
{
  const toolBin = path.join(TOOLS_DIR, 'ollama');
  const parts = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (!parts.includes(toolBin)) process.env.PATH = [toolBin, ...parts].join(path.delimiter);
}

const DEFAULT_OUTPUT_DIR = process.env.VOXSUB_JOBS_DIR
  || (PACKAGED ? path.join(RUNTIME.base, 'output') : path.join(WORKSPACE, '.voxsub-data', 'output'));
const LEGACY_JOBS_DIR = process.env.VOXSUB_JOBS_DIR || path.join(APP_DATA, 'jobs');
const SETTINGS_FILE = path.join(APP_DATA, 'settings.json');
const LOG_DIR = path.join(APP_DATA, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'main.log');
const THUMBNAIL_DIR = PACKAGED
  ? path.join(APP_DATA, 'video-thumbnails')
  : path.join(APP_DATA, '.voxsub-data', 'video-thumbnails');

function readSettings() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {
    // A missing or corrupted file simply means "use defaults".
  }
  return runtimeLayout.normalizeSettings(raw, { defaultOutputDir: DEFAULT_OUTPUT_DIR });
}

let settings = readSettings();

function currentOutputDir() {
  return settings.outputDir || DEFAULT_OUTPUT_DIR;
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    const tmp = `${SETTINGS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      version: 1,
      outputDir: settings.outputDir,
      outputDirHistory: settings.outputDirHistory,
    }, null, 2), 'utf8');
    fs.renameSync(tmp, SETTINGS_FILE);
    return true;
  } catch (err) {
    logLine('settings save failed', err?.message || String(err));
    return false;
  }
}

/** Every root a queued job may have used; old jobs stay reachable after a move. */
function jobRootHistory() {
  const roots = [currentOutputDir(), LEGACY_JOBS_DIR, DEFAULT_OUTPUT_DIR, ...settings.outputDirHistory];
  return [...new Set(roots.filter(Boolean).map((item) => path.resolve(item)))];
}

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
const APP_ICON = PACKAGED ? path.join(process.resourcesPath, 'icon.ico') : path.join(__dirname, '..', 'build', 'icon.ico');
const DEV_URL = process.env.VOXSUB_DEV_URL || '';
// Only an explicit VOXSUB_LOCALE overrides the renderer's saved/system language.
// The desktop shell used to always append lng=zh, which made the user's saved
// language choice disappear on every restart.
const LOCALE_OVERRIDE = ['zh', 'en', 'th'].includes(process.env.VOXSUB_LOCALE) ? process.env.VOXSUB_LOCALE : '';
const LOCALE = LOCALE_OVERRIDE || 'zh';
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
const OLLAMA_PORTABLE_DIR = path.join(TOOLS_DIR, 'ollama');
const OLLAMA_PORTABLE_ZIP = 'ollama-windows-amd64.zip';
const OLLAMA_PORTABLE_URL = process.env.VOXSUB_OLLAMA_ZIP_URL
  || `https://github.com/ollama/ollama/releases/latest/download/${OLLAMA_PORTABLE_ZIP}`;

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
    path.join(OLLAMA_PORTABLE_DIR, 'ollama.exe'),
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

/**
 * Windows: a detached console program gets its own visible console window
 * (the flash users reported), and a non-detached child is killed together with
 * VoxSub's job. A hidden PowerShell Start-Process gives Ollama its own process
 * with no console window at all, so the server keeps running in the background.
 */
function launchHiddenDetached(exe, args, env) {
  if (process.platform !== 'win32') {
    const child = spawn(exe, args, { detached: true, stdio: 'ignore', env });
    child.on('error', (err) => logLine('background launch error', err?.message || String(err)));
    child.unref();
    return child;
  }
  const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const script = args.length
    ? `Start-Process -FilePath ${quote(exe)} -ArgumentList ${args.map(quote).join(', ')} -WindowStyle Hidden`
    : `Start-Process -FilePath ${quote(exe)} -WindowStyle Hidden`;
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const bundledPowerShell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const powerShell = fs.existsSync(bundledPowerShell) ? bundledPowerShell : 'powershell.exe';
  const launcher = spawn(powerShell, [
    '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script,
  ], {
    windowsHide: true,
    stdio: 'ignore',
    env,
  });
  launcher.on('error', (err) => logLine('ollama hidden launcher error', err?.message || String(err)));
  launcher.on('exit', (code) => logLine('ollama hidden launcher exit', code));
  logLine('ollama hidden launcher started', launcher.pid);
  return launcher;
}

async function startOllama(exe) {
  sendOllamaProgress({ phase: 'starting', exe });
  try {
    const env = { ...process.env };
    if (process.env.OLLAMA_HOST) {
      // `ollama serve` expects host:port, not a URL with a scheme.
      env.OLLAMA_HOST = OLLAMA_BASE.replace(/^https?:\/\//, '').replace(/\/$/, '');
    }
    const launcher = launchHiddenDetached(exe, ['serve'], env);
    logLine('ollama serve requested', launcher.pid, exe, env.OLLAMA_HOST || '(default)');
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
  const timer = setTimeout(() => controller.abort(), 90 * 60 * 1000);
  let file = null;
  try {
    // Electron's network stack uses the Windows certificate store (unlike
    // Node's bundled CAs), so official downloads also work behind a managed
    // root certificate.
    const res = await net.fetch(url, { redirect: 'follow', signal: controller.signal });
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
    portableDir: OLLAMA_PORTABLE_DIR,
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
  // Installing is a user-consented step in 设置 → 运行环境, where the download
  // URL and destination are shown before anything is fetched.
  return {
    ok: false,
    needsInstall: true,
    setupRequired: true,
    error: 'Ollama 尚未安装，请在设置 → 运行环境中确认下载。',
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

function appFileRoots() {
  return [...new Set([WORKSPACE, APP_DATA, ...jobRootHistory()].map((root) => path.resolve(root)))];
}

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
  const ok = appFileRoots().some((root) => {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    return resolved.startsWith(prefix);
  }) || (allowJobInputs && JOB_INPUTS.has(resolved));
  if (!ok) throw new Error('path outside app roots');
  return resolved;
}

const MEDIA_MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function parseByteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(header || '').trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= size) {
    return null;
  }
  return { start, end };
}

// HTMLVideoElement can only seek inside ranges reported as seekable. A plain
// file response advertises no byte ranges, so Chromium snaps seeks back to 0.
function mediaFileResponse(file, stat, request) {
  const type = MEDIA_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const baseHeaders = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (!stat.size) return new Response(null, { status: 200, headers: { ...baseHeaders, 'Content-Length': '0' } });
  const rangeHeader = request.headers.get('range');
  const range = rangeHeader ? parseByteRange(rangeHeader, stat.size) : null;
  if (rangeHeader && !range) {
    return new Response(null, { status: 416, headers: { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` } });
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : stat.size - 1;
  const headers = { ...baseHeaders, 'Content-Length': String(end - start + 1) };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  const body = request.method === 'HEAD'
    ? null
    : Readable.toWeb(fs.createReadStream(file, { start, end }));
  return new Response(body, { status: range ? 206 : 200, headers });
}

const THUMBNAIL_VERSION = 1;
const THUMBNAIL_CONCURRENCY = 6;
const thumbnailBuilds = new Map();

function ffmpegExecutable() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const bundled = path.join(WORKSPACE, 'apps', 'desktop', 'resources', 'ffmpeg', 'ffmpeg.exe');
  return fs.existsSync(bundled) ? bundled : 'ffmpeg';
}

function thumbnailCount(durationMs) {
  return Math.min(96, Math.max(24, Math.round(durationMs / 4000)));
}

async function clearDirectory(dir) {
  let entries = [];
  try { entries = await fs.promises.readdir(dir); } catch { return; }
  await Promise.all(entries.map((name) => fs.promises.rm(path.join(dir, name), { recursive: true, force: true })));
}

async function readThumbnailCache(dir, count) {
  try {
    const manifest = JSON.parse(await fs.promises.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    if (manifest?.version !== THUMBNAIL_VERSION || manifest.count !== count) return null;
    if (!Array.isArray(manifest.frames) || manifest.frames.length !== count) return null;
    await Promise.all(manifest.frames.map((name) => fs.promises.access(path.join(dir, name))));
    return manifest.frames.map((name) => path.join(dir, name));
  } catch {
    return null;
  }
}

async function buildThumbnailFrames(source, durationMs, dir, count) {
  await fs.promises.mkdir(dir, { recursive: true });
  await clearDirectory(dir);
  const binary = ffmpegExecutable();
  const filter = 'scale=192:108:force_original_aspect_ratio=decrease,pad=192:108:(ow-iw)/2:(oh-ih)/2';
  const frames = [];
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < count) {
      const index = next;
      next += 1;
      const at = ((index + 0.5) * durationMs) / 1000 / count;
      const out = path.join(dir, `frame-${String(index + 1).padStart(3, '0')}.jpg`);
      try {
        await execFileAsync(binary, [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-ss', at.toFixed(3), '-i', source,
          '-frames:v', '1', '-vf', filter, '-q:v', '5', out,
        ], { windowsHide: true, timeout: 30000 });
        frames[index] = out;
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  const settled = await Promise.allSettled(Array.from({ length: Math.min(THUMBNAIL_CONCURRENCY, count) }, worker));
  const rejection = settled.find((item) => item.status === 'rejected');
  if (rejection) {
    await clearDirectory(dir);
    throw rejection.reason;
  }
  const manifest = { version: THUMBNAIL_VERSION, count, frames: frames.map((file) => path.basename(file)) };
  await fs.promises.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
  return frames;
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
  { id: 'large-v3', label: 'large-v3', speed: 'quality', backend: 'faster-whisper', recommendedAsr: true },
  { id: QWEN_ASR_ID, label: 'Qwen3-ASR 1.7B', speed: 'qwen-quality', backend: 'qwen3-asr' },
];

function asrModelDir() {
  return process.env.VOXSUB_ASR_MODEL_DIR || path.join(MODELS_DIR, 'faster-whisper');
}

function qwenAsrDir() {
  return process.env.VOXSUB_QWEN_ASR_MODEL_DIR || path.join(MODELS_DIR, 'qwen3-asr-1.7b');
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

function sendSetupProgress(payload) {
  try {
    if (win && !win.isDestroyed()) win.webContents.send('setup:progress', payload);
  } catch {
    // The window may be closing; progress is best-effort.
  }
}

function ollamaPageUrl(tag) {
  return `https://ollama.com/${tag.includes('/') ? tag : `library/${tag}`}`;
}

function hfEndpoint() {
  return String(process.env.HF_ENDPOINT || 'https://hf-mirror.com').replace(/\/+$/, '');
}

function setupEnvironment() {
  return [
    { name: 'OLLAMA_MODELS', value: process.env.OLLAMA_MODELS || '' },
    { name: 'VOXSUB_ASR_MODEL_DIR', value: asrModelDir() },
    { name: 'VOXSUB_QWEN_ASR_MODEL_DIR', value: qwenAsrDir() },
    { name: 'HF_HOME', value: process.env.HF_HOME || '' },
    { name: 'PATH', value: `+ ${path.join(TOOLS_DIR, 'ollama')}` },
  ];
}

async function setupPlan() {
  const [status, asrModels, config] = await Promise.all([ollamaStatus(), listAsrModels(), loadCoreConfig()]);
  let tags = [];
  try {
    const data = await fetchJson(`${OLLAMA_BASE}/api/tags`, 3000);
    tags = Array.isArray(data.models) ? data.models : [];
  } catch {
    // Ollama is offline; the tagged models below will show as not ready.
  }
  const installedTags = new Set(tags.map((item) => item.name));
  const components = [];

  components.push({
    id: 'runtime:ollama',
    kind: 'runtime',
    name: 'ollama',
    label: 'Ollama 运行时',
    installed: Boolean(status.installed),
    online: Boolean(status.online),
    url: OLLAMA_PORTABLE_URL,
    target: OLLAMA_PORTABLE_DIR,
    selected: !status.installed,
  });

  const draftId = config.DEFAULT_DRAFT_MODEL;
  for (const profile of Object.values(config.MODELS)) {
    // While Ollama is online only the tags it serves count; a leftover file in
    // another store must not make the wizard claim the model is usable.
    const installed = installedTags.has(profile.model)
      || (!status.online && Boolean(findModelStore(profile.model)));
    const recommended = profile.id === draftId || profile.id === 'hy-mt-7b';
    components.push({
      id: `ollama:${profile.model}`,
      kind: 'ollama',
      name: profile.model,
      label: profile.label,
      recommended: profile.id === draftId ? 'draft' : (profile.id === 'hy-mt-7b' ? 'review' : ''),
      installed,
      url: ollamaPageUrl(profile.model),
      target: process.env.OLLAMA_MODELS || path.join(MODELS_DIR, 'ollama'),
      selected: !installed && recommended,
    });
  }

  for (const model of asrModels) {
    if (model.backend !== 'faster-whisper') continue;
    components.push({
      id: `asr:${model.id}`,
      kind: 'asr',
      name: model.id,
      label: `Faster-Whisper ${model.id}`,
      recommended: model.id === config.DEFAULT_ASR_MODEL ? 'asr' : '',
      installed: Boolean(model.downloaded),
      url: `${hfEndpoint()}/Systran/faster-whisper-${model.id}`,
      target: asrModelDir(),
      selected: !model.downloaded && model.id === config.DEFAULT_ASR_MODEL,
    });
  }

  return {
    ok: true,
    components,
    environment: setupEnvironment(),
    ready: components.filter((item) => item.selected).length === 0,
    ollama: {
      online: Boolean(status.online),
      installed: Boolean(status.installed),
      version: status.version ?? null,
      exe: status.exe || null,
      host: OLLAMA_BASE,
    },
    dirs: {
      installDir: INSTALL_DIR,
      runtimeBase: RUNTIME.base,
      runtimeFallback: RUNTIME.fallback,
      toolsDir: TOOLS_DIR,
      modelsDir: MODELS_DIR,
    },
  };
}

function findFileRecursive(dir, fileName, depth = 3) {
  if (depth < 0) return null;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) {
      return path.join(dir, entry.name);
    }
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findFileRecursive(path.join(dir, entry.name), fileName, depth - 1);
    if (found) return found;
  }
  return null;
}

/** Download the official portable Ollama zip into <tools>/ollama (no installer window). */
async function installOllamaPortable(onProgress) {
  const exe = path.join(OLLAMA_PORTABLE_DIR, 'ollama.exe');
  if (fs.existsSync(exe)) return exe;
  const downloads = path.join(TOOLS_DIR, '.downloads');
  fs.mkdirSync(downloads, { recursive: true });
  const zip = path.join(downloads, OLLAMA_PORTABLE_ZIP);
  if (!fs.existsSync(zip) || fs.statSync(zip).size < 1024 * 1024) {
    await downloadFile(OLLAMA_PORTABLE_URL, zip, (progress) => onProgress?.({ stage: 'download', ...progress }));
  }
  const tmp = path.join(TOOLS_DIR, `.ollama-extract-${process.pid}-${Date.now()}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  try {
    onProgress?.({ stage: 'extract', percent: null });
    await execFileAsync('tar.exe', ['-xf', zip, '-C', tmp], {
      windowsHide: true,
      timeout: 10 * 60 * 1000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const found = findFileRecursive(tmp, 'ollama.exe');
    if (!found) throw new Error('Ollama 便携包中未找到 ollama.exe');
    const extractedRoot = path.dirname(found);
    fs.rmSync(OLLAMA_PORTABLE_DIR, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(OLLAMA_PORTABLE_DIR), { recursive: true });
    fs.renameSync(extractedRoot, OLLAMA_PORTABLE_DIR);
    if (!fs.existsSync(exe)) throw new Error('Ollama 解压后缺少 ollama.exe');
    fs.rmSync(zip, { force: true });
    return exe;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function pullOllamaModel(name, onProgress) {
  const res = await fetch(`${OLLAMA_BASE}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, stream: true }),
  });
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => '');
    throw new Error(`模型拉取失败：HTTP ${res.status} ${detail.slice(0, 300)}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (!line) continue;
      let data;
      try { data = JSON.parse(line); } catch { continue; }
      if (data.error) throw new Error(String(data.error));
      if (data.status) {
        onProgress?.({
          status: data.status,
          percent: data.total ? Math.min(100, Math.round((Number(data.completed) / Number(data.total)) * 100)) : null,
        });
      }
    }
  }
}

async function ensureOllamaRunning() {
  const ping = await pingOllama(1500);
  if (ping.online) return true;
  const exe = await findOllamaExe();
  if (!exe) return false;
  const result = await startOllama(exe);
  return Boolean(result.ok);
}

async function setupRun(payload) {
  if (!payload?.consent) {
    return { ok: false, error: '请先查看下载地址和保存位置并勾选确认。' };
  }
  const ids = Array.isArray(payload.ids) ? [...new Set(payload.ids.map(String))] : [];
  if (!ids.length) return { ok: false, error: '没有选择任何组件。' };
  const plan = await setupPlan();
  const byId = new Map(plan.components.map((item) => [item.id, item]));
  const completed = [];
  const send = (event) => sendSetupProgress(event);
  try {
    for (const id of ids) {
      const component = byId.get(id);
      if (!component) throw new Error(`未知组件：${id}`);
      if (component.installed) {
        completed.push(id);
        continue;
      }
      if (component.kind === 'runtime') {
        send({ phase: 'runtime', itemId: id, stage: 'download', percent: 0 });
        const exe = await installOllamaPortable((progress) => send({ phase: 'runtime', itemId: id, ...progress }));
        send({ phase: 'runtime', itemId: id, stage: 'starting', percent: 100 });
        const started = await startOllama(exe);
        if (!started.ok) throw new Error(started.error || 'Ollama 启动失败');
        completed.push(id);
      } else if (component.kind === 'ollama') {
        if (!(await ensureOllamaRunning())) throw new Error('Ollama 运行时未就绪，请先选择并安装 Ollama 运行时。');
        send({ phase: 'model', itemId: id, status: 'pulling', percent: 0, name: component.name });
        await pullOllamaModel(component.name, (progress) => send({ phase: 'model', itemId: id, ...progress }));
        send({ phase: 'model', itemId: id, status: 'success', percent: 100, name: component.name });
        completed.push(id);
      } else if (component.kind === 'asr') {
        send({ phase: 'asr', itemId: id, status: 'pulling', percent: null, name: component.name });
        await downloadAsrModel(component.name);
        send({ phase: 'asr', itemId: id, status: 'success', percent: 100, name: component.name });
        completed.push(id);
      }
    }
    send({ phase: 'done', completed });
    return { ok: true, completed, plan: await setupPlan() };
  } catch (err) {
    const message = String(err?.message || err);
    send({ phase: 'error', itemId: null, error: message });
    return {
      ok: false,
      completed,
      error: message,
      plan: await setupPlan().catch(() => null),
    };
  }
}

function appInfo() {
  const roots = ollamaModelRoots();
  return {
    jobsDir: currentOutputDir(),
    outputDir: currentOutputDir(),
    defaultOutputDir: DEFAULT_OUTPUT_DIR,
    legacyJobsDir: LEGACY_JOBS_DIR,
    outputDirHistory: jobRootHistory(),
    isDefaultOutput: currentOutputDir() === path.resolve(DEFAULT_OUTPUT_DIR),
    version: app.getVersion(),
    dataDir: APP_DATA,
    installDir: INSTALL_DIR,
    runtimeBase: RUNTIME.base,
    runtimeFallback: RUNTIME.fallback,
    toolsDir: TOOLS_DIR,
    modelsDir: MODELS_DIR,
    ollamaModelsDir: process.env.OLLAMA_MODELS || path.join(MODELS_DIR, 'ollama'),
    asrModelDir: asrModelDir(),
    qwenAsrDir: qwenAsrDir(),
    qwenAsrPython: qwenAsrPython(),
    qwenAsrReady: fs.existsSync(qwenAsrPython()) && fs.existsSync(qwenAsrWorker()),
    ollamaHost: OLLAMA_BASE,
    ollamaNativeModelsDir: roots[0] || null,
    ollamaModelDirs: roots,
    openSetupOnLaunch: Boolean(process.env.VOXSUB_OPEN_SETUP),
  };
}

let win = null;
let queue = null;
let queueInit = null;
let queueCore = null;
let closeConfirmed = false;
let closePending = false;
let closeTimer = null;

function closeWindowNow() {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  closePending = false;
  closeConfirmed = true;
  if (win && !win.isDestroyed()) win.close();
}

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
        // The queue file stays in app data so renaming the output directory
        // never hides existing jobs. Each job remembers its own jobDir/outRoot.
        persistPath: path.join(LEGACY_JOBS_DIR, 'queue.json'),
        jobsDir: LEGACY_JOBS_DIR,
        allowedRoots: jobRootHistory,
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
  closeConfirmed = false;
  closePending = false;
  win = new BrowserWindow({
    width,
    height,
    minWidth: 940,
    minHeight: 620,
    backgroundColor: '#0A0E14',
    title: 'VoxSub',
    icon: APP_ICON,
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  // Electron installs a default English File / Edit / View / Window menu on
  // Windows. VoxSub has its own in-app controls, so remove the native menu
  // entirely (and keep the menu bar hidden if Windows re-attaches one).
  win.setMenuBarVisibility(false);
  // Give the renderer a chance to flush an in-progress subtitle edit before
  // the window goes away. The renderer acknowledges via app:close-response;
  // a timeout guarantees a crashed/unresponsive renderer can never trap the app.
  win.on('close', (event) => {
    if (closeConfirmed) return;
    event.preventDefault();
    if (closePending) return;
    closePending = true;
    try {
      win.webContents.send('app:before-close');
    } catch {
      closeWindowNow();
      return;
    }
    closeTimer = setTimeout(() => {
      logLine('close flush timed out; closing window');
      closeWindowNow();
    }, 8000);
    closeTimer.unref?.();
  });
  win.on('closed', () => {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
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
    if (LOCALE_OVERRIDE) url.searchParams.set('lng', LOCALE_OVERRIDE);
    win.loadURL(url.toString());
  } else {
    if (!fs.existsSync(DIST_INDEX)) {
      throw new Error('renderer bundle missing: run npm run build');
    }
    win.loadFile(DIST_INDEX, LOCALE_OVERRIDE ? { query: { lng: LOCALE_OVERRIDE } } : undefined);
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
    defaultPath: currentOutputDir(),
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
    outRoot: opts.outRoot || currentOutputDir(),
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
    asrModel: opts.asrModel || 'large-v3',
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
    model: opts?.model || 'large-v3',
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
  const key = String(id);
  const removed = q.remove(key);
  if (removed) pendingExternalReviews.delete(key);
  return removed;
});

ipcMain.handle('job:readText', async (_event, target) => {
  const file = allowedFile(target);
  return fs.readFileSync(file, 'utf8');
});

function jobDirOf(job) {
  const dir = job?.jobDir || job?.result?.jobDir;
  if (!dir) throw new Error('job folder not found');
  const target = path.resolve(dir);
  const allowed = jobRootHistory().some((root) => {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    return target.startsWith(prefix);
  });
  if (!allowed) {
    throw new Error('job folder outside jobs dir');
  }
  return target;
}

// Raw revision text stays in the main process after a successful import
// preview. The renderer only sends back the cue ids the user accepted.
const pendingExternalReviews = new Map();
const REVIEW_BUSY_STATES = new Set(['queued', 'running', 'canceling', 'exporting']);

function externalReviewFailure(err) {
  const details = err?.details && typeof err.details === 'object' ? err.details : {};
  return {
    ok: false,
    error: {
      code: err?.code ? String(err.code) : 'REVIEW_FAILED',
      message: String(err?.message || err),
      ...details,
    },
  };
}

async function externalReviewContext(payload) {
  const id = String(payload?.id ?? '');
  const q = await initQueue();
  const job = q.get(id);
  if (!job) throw Object.assign(new Error('job not found'), { code: 'REVIEW_NO_JOB' });
  if (REVIEW_BUSY_STATES.has(job.state)) {
    throw Object.assign(new Error('任务正在运行或导出，请稍后再试。'), { code: 'REVIEW_JOB_BUSY' });
  }
  const core = await loadQueueCore();
  return { id, q, job, dir: jobDirOf(job), core };
}

ipcMain.handle('job:translation:get', async (_event, id) => {
  const q = await initQueue();
  const job = q.get(String(id));
  if (!job) throw new Error('job not found');
  const {
    readTranslationDraft,
    readPrepared,
    summarizeTranslation,
    describeExternalReview,
  } = await loadQueueCore();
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
    style: doc.style,
    cues: doc.cues,
    summary: doc.summary ?? summarizeTranslation(doc.cues),
    machineSummary: doc.machineSummary ?? null,
    warnings: prepared.warnings ?? [],
    glossary: Array.isArray(prepared.glossary) ? prepared.glossary : [],
    review: describeExternalReview(jobDir, doc.cues),
  };
});

ipcMain.handle('job:translation:save', async (_event, payload) => {
  const id = String(payload?.id ?? '');
  if (!Array.isArray(payload?.cues)) throw new Error('cues must be an array');
  const q = await initQueue();
  const job = q.get(id);
  if (!job) throw new Error('job not found');
  const { saveTranslationDraft } = await loadQueueCore();
  const hasStyle = Object.prototype.hasOwnProperty.call(payload, 'style');
  const doc = saveTranslationDraft(jobDirOf(job), payload.cues, hasStyle ? payload.style : undefined);
  q.updateSummary(id, {
    total: doc.summary.total,
    empty: doc.summary.empty,
    withFlags: doc.summary.flagged,
    fallback: doc.summary.fallback,
    flagCounts: doc.summary.flagCounts,
  });
  return { ok: true, summary: doc.summary, updatedAt: doc.updatedAt };
});

ipcMain.handle('job:review:prepare', async (_event, payload) => {
  try {
    const ctx = await externalReviewContext(payload);
    ctx.core.prepareExternalReview(ctx.dir);
    pendingExternalReviews.delete(ctx.id);
    const doc = ctx.core.readTranslationDraft(ctx.dir);
    return {
      ok: true,
      review: ctx.core.describeExternalReview(ctx.dir, doc.cues),
    };
  } catch (err) {
    return externalReviewFailure(err);
  }
});

ipcMain.handle('job:glossary:save', async (_event, payload) => {
  try {
    const ctx = await externalReviewContext(payload);
    const glossary = ctx.core.saveTaskGlossary(
      ctx.dir,
      Array.isArray(payload?.glossary) ? payload.glossary : [],
    );
    return { ok: true, glossary };
  } catch (err) {
    return externalReviewFailure(err);
  }
});

ipcMain.handle('job:review:pick', async (_event, payload) => {
  try {
    const ctx = await externalReviewContext(payload);
    const paths = ctx.core.externalReviewPaths(ctx.dir);
    const result = await dialog.showOpenDialog(win, {
      title: '选择 AI chat 修订稿（双语 SRT）',
      ...(fs.existsSync(paths.dir) ? { defaultPath: paths.dir } : {}),
      properties: ['openFile'],
      filters: [
        { name: 'AI chat 修订稿 (*.srt, *.txt)', extensions: ['srt', 'txt'] },
      ],
    });
    if (result.canceled || !result.filePaths?.[0]) return { ok: true, canceled: true };
    const file = path.resolve(result.filePaths[0]);
    const stat = fs.statSync(file);
    if (!stat.isFile()) {
      return { ok: false, error: { code: 'REVIEW_FILE_TYPE', message: '请选择修订稿文本文件。' } };
    }
    if (!['.srt', '.txt'].includes(path.extname(file).toLowerCase())) {
      return {
        ok: false,
        error: { code: 'REVIEW_FILE_TYPE', message: '只支持 .srt 或 .txt 修订稿文件。' },
      };
    }
    if (stat.size > ctx.core.MAX_EXTERNAL_REVIEW_BYTES) {
      const limit = Math.round(ctx.core.MAX_EXTERNAL_REVIEW_BYTES / 1024 / 1024);
      return {
        ok: false,
        error: { code: 'REVIEW_FILE_TOO_LARGE', message: `修订稿超过 ${limit} MB 上限。`, limit },
      };
    }
    const raw = fs.readFileSync(file, 'utf8');
    pendingExternalReviews.delete(ctx.id);
    const inspection = ctx.core.inspectExternalReview(ctx.dir, raw);
    pendingExternalReviews.set(ctx.id, { raw, fileName: path.basename(file) });
    const doc = ctx.core.readTranslationDraft(ctx.dir);
    return {
      ok: true,
      fileName: path.basename(file),
      inspection,
      review: ctx.core.describeExternalReview(ctx.dir, doc.cues),
    };
  } catch (err) {
    return externalReviewFailure(err);
  }
});

ipcMain.handle('job:review:inspectText', async (_event, payload) => {
  try {
    const ctx = await externalReviewContext(payload);
    const raw = typeof payload?.text === 'string' ? payload.text : '';
    if (Buffer.byteLength(raw, 'utf8') > ctx.core.MAX_EXTERNAL_REVIEW_BYTES) {
      const limit = Math.round(ctx.core.MAX_EXTERNAL_REVIEW_BYTES / 1024 / 1024);
      return {
        ok: false,
        error: { code: 'REVIEW_FILE_TOO_LARGE', message: `修订稿超过 ${limit} MB 上限。`, limit },
      };
    }
    pendingExternalReviews.delete(ctx.id);
    const inspection = ctx.core.inspectExternalReview(ctx.dir, raw);
    pendingExternalReviews.set(ctx.id, { raw, fileName: null });
    const doc = ctx.core.readTranslationDraft(ctx.dir);
    return {
      ok: true,
      fileName: null,
      inspection,
      review: ctx.core.describeExternalReview(ctx.dir, doc.cues),
    };
  } catch (err) {
    return externalReviewFailure(err);
  }
});

ipcMain.handle('job:review:apply', async (_event, payload) => {
  try {
    const ctx = await externalReviewContext(payload);
    const pending = pendingExternalReviews.get(ctx.id);
    if (!pending) {
      return {
        ok: false,
        error: { code: 'REVIEW_NOT_IMPORTED', message: '没有待应用的修订稿，请先导入并校验。' },
      };
    }
    const result = ctx.core.applyExternalReview(
      ctx.dir,
      pending.raw,
      Array.isArray(payload?.cueIds) ? payload.cueIds : [],
    );
    pendingExternalReviews.delete(ctx.id);
    ctx.q.updateSummary(ctx.id, {
      total: result.doc.summary.total,
      empty: result.doc.summary.empty,
      withFlags: result.doc.summary.flagged,
      fallback: result.doc.summary.fallback,
      flagCounts: result.doc.summary.flagCounts,
      edited: result.doc.summary.edited,
    });
    return {
      ok: true,
      cues: result.doc.cues,
      summary: result.doc.summary,
      appliedCount: result.appliedCount,
      review: result.review,
    };
  } catch (err) {
    return externalReviewFailure(err);
  }
});

ipcMain.handle('clipboard:writeText', async (_event, text) => {
  clipboard.writeText(String(text ?? ''));
  return { ok: true };
});

ipcMain.handle('job:export', async (_event, payload) => {
  const id = String(payload?.id ?? '');
  const q = await initQueue();
  const job = q.get(id);
  if (!job) throw new Error('job not found');
  const queueCore = await loadQueueCore();
  if (Array.isArray(payload?.cues)) {
    const { saveTranslationDraft } = queueCore;
    const hasStyle = Object.prototype.hasOwnProperty.call(payload, 'style');
    saveTranslationDraft(jobDirOf(job), payload.cues, hasStyle ? payload.style : undefined);
  }
  const artifacts = Array.isArray(payload?.artifacts)
    ? queueCore.normalizeExportSelection(payload.artifacts)
    : [...queueCore.DEFAULT_EXPORT_ARTIFACT_KEYS];
  if (!artifacts.length) throw new Error('请至少选择一种要生成的产物');
  await q.startExport(id, { allowEmpty: Boolean(payload?.allowEmpty), artifacts });
  return { ok: true };
});

ipcMain.handle('job:retry', async (_event, id) => {
  const q = await initQueue();
  const ok = await q.retry(String(id));
  if (!ok) throw new Error('job is not retryable');
  return { ok: true };
});

// Lightweight language preflight for `sourceLang: auto`: sample the first 30s
// with ffmpeg and let the ASR model identify the language. The model/session
// stays loaded for the real job, so the preflight does not duplicate work.
ipcMain.handle('job:detectLanguage', async (_event, opts) => {
  const input = opts?.input ? path.resolve(String(opts.input)) : '';
  if (!input || !fs.existsSync(input)) throw new Error('video file not found');
  // Keep the sample next to app data: the dev workspace can run at Low
  // integrity, where %TEMP% is not writable but APP_DATA is.
  const dir = fs.mkdtempSync(path.join(APP_DATA, '.lang-preflight-'));
  const sample = path.join(dir, 'sample.wav');
  try {
    await execFileAsync(ffmpegExecutable(), [
      '-hide_banner', '-loglevel', 'error', '-y', '-t', '30', '-i', input,
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', sample,
    ], { windowsHide: true, timeout: 120000 });
    const core = await loadAsrCore();
    return await core.detectSpokenLanguage({
      input: sample,
      model: opts?.asrModel || 'medium',
      device: opts?.asrDevice || 'auto',
      computeType: opts?.asrDevice === 'cuda' ? 'float16' : 'int8',
      modelDir: asrModelDir(),
      python: asrPython(),
      timeoutMs: 10 * 60 * 1000,
    });
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  }
});

ipcMain.handle('video:thumbnails', async (_event, payload) => {
  try {
    const source = allowedFile(payload?.source, { allowJobInputs: true });
    const stat = await fs.promises.stat(source);
    if (!stat.isFile()) return { ok: false, error: 'video not found' };
    const durationMs = Math.max(1000, Math.round(Number(payload?.durationMs) || 0));
    const count = thumbnailCount(durationMs);
    const key = crypto.createHash('sha1')
      .update([source, stat.size, stat.mtimeMs, durationMs, count, THUMBNAIL_VERSION].join('|'))
      .digest('hex')
      .slice(0, 24);
    const dir = path.join(THUMBNAIL_DIR, key);
    let pending = thumbnailBuilds.get(dir);
    if (!pending) {
      pending = (async () => {
        const frames = (await readThumbnailCache(dir, count))
          || await buildThumbnailFrames(source, durationMs, dir, count);
        return { ok: true, frames, count };
      })();
      thumbnailBuilds.set(dir, pending);
      pending.then(
        () => { thumbnailBuilds.delete(dir); },
        () => { thumbnailBuilds.delete(dir); },
      );
    }
    return await pending;
  } catch (err) {
    logLine('video thumbnails failed', String(err?.message || err));
    return { ok: false, error: String(err?.message || err) };
  }
});

function openWithExplorer(target) {
  return new Promise((resolve, reject) => {
    const child = spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

ipcMain.handle('job:open', async (_event, target) => {
  if (!target) return 'missing path';
  const resolved = path.resolve(String(target));
  try {
    const stat = await fs.promises.stat(resolved);
    if (stat.isDirectory() && process.platform === 'win32') {
      try {
        await openWithExplorer(resolved);
        return '';
      } catch (err) {
        logLine('explorer open failed; falling back', resolved, String(err?.message || err));
      }
    }
    const error = await shell.openPath(resolved);
    if (error) logLine('job:open failed', resolved, error);
    return error;
  } catch (err) {
    return String(err?.message || err);
  }
});

ipcMain.handle('job:reveal', async (_event, target) => {
  if (!target) return;
  shell.showItemInFolder(String(target));
});

function changeOutputDir(target, { reset = false } = {}) {
  try {
    const previous = currentOutputDir();
    const resolved = reset
      ? runtimeLayout.validateOutputDir(DEFAULT_OUTPUT_DIR)
      : runtimeLayout.validateOutputDir(target);
    if (resolved !== previous) {
      const previousSettings = {
        outputDir: settings.outputDir,
        outputDirHistory: [...settings.outputDirHistory],
      };
      settings.outputDirHistory = [...new Set([previous, ...settings.outputDirHistory])].slice(-20);
      settings.outputDir = reset || resolved === path.resolve(DEFAULT_OUTPUT_DIR) ? null : resolved;
      if (!saveSettings()) {
        settings = previousSettings;
        return { ok: false, error: '无法写入设置文件，请检查应用数据目录的写权限。' };
      }
      logLine('output dir changed', previous, '->', resolved);
    }
    return { ok: true, changed: resolved !== previous, info: appInfo() };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

ipcMain.handle('dialog:pickOutputDir', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '选择产出文件目录',
    defaultPath: currentOutputDir(),
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('settings:get', async () => ({ ok: true, info: appInfo() }));

ipcMain.handle('settings:setOutputDir', async (_event, target) => changeOutputDir(target));

ipcMain.handle('settings:resetOutputDir', async () => changeOutputDir(DEFAULT_OUTPUT_DIR, { reset: true }));

ipcMain.handle('setup:plan', async () => setupPlan());
ipcMain.handle('setup:run', async (_event, payload) => setupRun(payload || {}));

ipcMain.handle('app:info', async () => appInfo());

ipcMain.handle('app:close-response', async (event, ok) => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
  if (!closePending) return false;
  if (!ok) {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    closePending = false;
    return true;
  }
  closeWindowNow();
  return true;
});

logLine('boot', `packaged=${PACKAGED}`, `appData=${APP_DATA}`, `jobs=${currentOutputDir()}`);

app.whenReady().then(async () => {
  logLine('ready');
  Menu.setApplicationMenu(null);
  fs.mkdirSync(LEGACY_JOBS_DIR, { recursive: true });
  fs.mkdirSync(currentOutputDir(), { recursive: true });
  protocol.handle('voxsub-file', async (request) => {
    try {
      const url = new URL(request.url);
      const file = allowedFile(url.searchParams.get('path'), { allowJobInputs: true });
      const stat = await fs.promises.stat(file);
      if (!stat.isFile()) return new Response('not found', { status: 404 });
      return mediaFileResponse(file, stat, request);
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
