import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveElectronRuntime } from './electron-runtime.mjs';

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const workspaceDir = path.resolve(desktopDir, '../..');

/**
 * Directories loaded by Electron's main process, not hot-reloaded by Vite.
 * Watching the parent directory survives editors that replace a file through
 * temp-file + rename, which can make a per-file fs.watch stop firing.
 */
export function devWatchTargets(workspaceRoot = workspaceDir, desktopRoot = path.join(workspaceRoot, 'apps', 'desktop')) {
  return [
    { path: path.join(desktopRoot, 'src'), recursive: false },
    { path: path.join(workspaceRoot, 'packages', 'translator-core', 'src'), recursive: true },
  ];
}

/** Ignore editor swap files and temp files; only source changes need a restart. */
export function isRelevantMainProcessChange(filename) {
  if (!filename) return true;
  const value = String(filename);
  if (value.endsWith('~') || /\.(?:tmp|swp|swo)$/i.test(value)) return false;
  return /\.(?:cjs|mjs|js)$/i.test(value);
}

function killChildTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.on('error', () => {});
  } else {
    child.kill('SIGTERM');
  }
}

function run() {
  const args = process.argv.slice(2);
  const prod = args.includes('--prod');
  const env = { ...process.env };
  if (prod) delete env.VOXSUB_DEV_URL;
  else env.VOXSUB_DEV_URL ||= 'http://127.0.0.1:5173';
  delete env.ELECTRON_RUN_AS_NODE;

  const electronPath = resolveElectronRuntime(require('electron'));
  const watch = !prod;
  let child = null;
  let stopping = false;
  let shuttingDown = false;
  let restartTimer = null;
  let watched = [];

  const closeWatchers = () => {
    clearTimeout(restartTimer);
    for (const watcher of watched) {
      try { watcher.close(); } catch { /* watcher may already be closed */ }
    }
    watched = [];
  };

  const launch = () => {
    if (shuttingDown) return;
    const spawned = spawn(electronPath, ['.', '--no-sandbox'], {
      cwd: desktopDir,
      stdio: 'inherit',
      env,
    });
    child = spawned;
    console.log(`[dev-electron] started Electron pid=${spawned.pid}`);
    spawned.on('error', (err) => {
      console.error('[dev-electron] failed to start Electron:', err.message);
      if (child === spawned) child = null;
      closeWatchers();
      process.exit(1);
    });
    spawned.on('exit', (code, signal) => {
      if (child !== spawned) return;
      child = null;
      if (stopping) {
        stopping = false;
        if (shuttingDown) process.exit(0);
        launch();
        return;
      }
      if (shuttingDown) return;
      closeWatchers();
      process.exit(code ?? (signal ? 1 : 0));
    });
  };

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    closeWatchers();
    if (!child) {
      process.exit(0);
      return;
    }
    stopping = true;
    const active = child;
    setTimeout(() => process.exit(0), 2500).unref?.();
    active.once('exit', () => process.exit(0));
    killChildTree(active);
  };

  const requestRestart = (reason) => {
    if (!watch || shuttingDown) return;
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      if (!child) {
        launch();
        return;
      }
      if (stopping) return;
      console.log(`[dev-electron] ${reason}; restarting Electron…`);
      stopping = true;
      killChildTree(child);
    }, 300);
  };

  if (watch) {
    for (const target of devWatchTargets()) {
      if (!fs.existsSync(target.path)) continue;
      try {
        const watcher = fs.watch(target.path, { recursive: target.recursive }, (_event, filename) => {
          if (!isRelevantMainProcessChange(filename)) return;
          requestRestart(`main-process source changed (${filename ? path.basename(String(filename)) : path.basename(target.path)})`);
        });
        watcher.on('error', (err) => {
          console.warn(`[dev-electron] watcher error for ${target.path}: ${err.message}`);
        });
        watched.push(watcher);
      } catch (err) {
        console.warn(`[dev-electron] could not watch ${target.path}: ${err.message}`);
      }
    }
    console.log(`[dev-electron] watching ${watched.length} main-process source targets; renderer HMR stays on Vite`);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  launch();
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) run();
