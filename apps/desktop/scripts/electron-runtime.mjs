import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function isLowIntegrity(filePath) {
  if (process.platform !== 'win32') return false;
  try {
    const output = execFileSync('icacls', [filePath], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return /Mandatory Label\\Low Mandatory Level/i.test(output);
  } catch {
    return false;
  }
}

/**
 * A low-integrity electron.exe cannot use the Windows shell or open Explorer.
 * When the installed runtime carries a Low integrity label, copy it to the
 * signed-in user's Local AppData (a normal Medium-integrity location) once.
 * Normal installs are returned unchanged; if staging fails, keep the original.
 */
export function resolveElectronRuntime(electronPath) {
  if (!isLowIntegrity(electronPath)) return electronPath;
  try {
    const version = require('electron/package.json').version;
    const sourceDir = path.dirname(electronPath);
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const targetDir = path.join(localAppData, 'VoxSub', 'electron-runtime', version);
    const targetExe = path.join(targetDir, path.basename(electronPath));
    const stampFile = path.join(targetDir, '.staged-from.json');
    const stat = fs.statSync(electronPath);
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    let fresh = false;
    try {
      const saved = JSON.parse(fs.readFileSync(stampFile, 'utf8'));
      fresh = saved.stamp === stamp && fs.existsSync(targetExe);
    } catch {
      // First run or an incomplete staging directory.
    }
    if (!fresh) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.mkdirSync(targetDir, { recursive: true });
      fs.cpSync(sourceDir, targetDir, { recursive: true });
      fs.writeFileSync(stampFile, JSON.stringify({ stamp, version, sourceDir }), 'utf8');
    }
    return targetExe;
  } catch (err) {
    console.warn(`[VoxSub] Could not stage Electron runtime; using original: ${err?.message || err}`);
    return electronPath;
  }
}
