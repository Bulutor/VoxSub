'use strict';

/**
 * Small, dependency-free helpers that decide where VoxSub keeps its tools,
 * models and output. Keeping them pure (except the two fs probes) lets the
 * Node test suite cover the install-directory rules without starting Electron.
 */

const fs = require('node:fs');
const path = require('node:path');

function canWriteDirectory(dir) {
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
    const probe = path.join(dir, `.voxsub-write-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Tools and models live in the install directory (a packaged build) or in the
 * repository (development). A read-only install (for example Program Files)
 * falls back to the writable application-data directory and says so in the UI.
 */
function resolveRuntimeDirs({ packaged, installDir, workspace, appData }) {
  const requested = packaged ? installDir : workspace;
  const base = packaged && !canWriteDirectory(requested) ? appData : requested;
  return {
    requestedBase: requested,
    base,
    toolsDir: path.join(base, 'tools'),
    modelsDir: path.join(base, 'models'),
    fallback: base !== requested,
  };
}

/** App-scoped environment defaults; existing user values always win. */
function runtimeEnvDefaults({ toolsDir, modelsDir }) {
  return {
    OLLAMA_MODELS: path.join(modelsDir, 'ollama'),
    VOXSUB_ASR_MODEL_DIR: path.join(modelsDir, 'faster-whisper'),
    VOXSUB_QWEN_ASR_MODEL_DIR: path.join(modelsDir, 'qwen3-asr-1.7b'),
    HF_HOME: path.join(modelsDir, 'hf-cache'),
  };
}

function normalizeSettings(raw, { defaultOutputDir }) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const requested = typeof input.outputDir === 'string' ? input.outputDir.trim() : '';
  const outputDir = requested && path.isAbsolute(requested) ? path.resolve(requested) : null;
  const history = Array.isArray(input.outputDirHistory)
    ? input.outputDirHistory
      .filter((item) => typeof item === 'string' && path.isAbsolute(item))
      .map((item) => path.resolve(item))
    : [];
  return {
    outputDir,
    defaultOutputDir: path.resolve(defaultOutputDir),
    outputDirHistory: [...new Set(history)].slice(-20),
  };
}

/** Validate a user-picked directory and make sure files can actually go there. */
function validateOutputDir(target) {
  const value = String(target ?? '').trim();
  if (!value) throw new Error('output directory is empty');
  if (value.includes('\0')) throw new Error('invalid output directory');
  if (!path.isAbsolute(value)) throw new Error('output directory must be absolute');
  const resolved = path.resolve(value);
  if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
    throw new Error('output path is not a directory');
  }
  fs.mkdirSync(resolved, { recursive: true });
  if (!fs.statSync(resolved).isDirectory()) throw new Error('output path is not a directory');
  if (!canWriteDirectory(resolved)) throw new Error('output directory is not writable');
  return resolved;
}

module.exports = {
  canWriteDirectory,
  resolveRuntimeDirs,
  runtimeEnvDefaults,
  normalizeSettings,
  validateOutputDir,
};
