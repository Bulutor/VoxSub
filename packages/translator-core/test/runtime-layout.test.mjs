import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const layout = require('../../../apps/desktop/src/runtime-layout.cjs');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('packaged builds keep tools and models under the install directory', () => {
  const root = tempDir('voxsub-layout-install-');
  const installDir = path.join(root, 'install');
  const workspace = path.join(root, 'workspace');
  const appData = path.join(root, 'data');
  for (const dir of [installDir, workspace, appData]) fs.mkdirSync(dir, { recursive: true });
  const dirs = layout.resolveRuntimeDirs({ packaged: true, installDir, workspace, appData });
  assert.equal(dirs.base, installDir);
  assert.equal(dirs.toolsDir, path.join(installDir, 'tools'));
  assert.equal(dirs.modelsDir, path.join(installDir, 'models'));
  assert.equal(dirs.fallback, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a read-only install falls back to app data; dev uses the repository', () => {
  const root = tempDir('voxsub-layout-fallback-');
  const workspace = path.join(root, 'workspace');
  const appData = path.join(root, 'data');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(appData, { recursive: true });
  const missingInstall = path.join(root, 'not-writable-install');
  const fallback = layout.resolveRuntimeDirs({
    packaged: true,
    installDir: missingInstall,
    workspace,
    appData,
  });
  assert.equal(fallback.base, appData);
  assert.equal(fallback.fallback, true);
  assert.equal(fallback.modelsDir, path.join(appData, 'models'));
  const dev = layout.resolveRuntimeDirs({ packaged: false, installDir: missingInstall, workspace, appData });
  assert.equal(dev.base, workspace);
  assert.equal(dev.toolsDir, path.join(workspace, 'tools'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('env defaults point Ollama, ASR and HF caches at the models directory', () => {
  const root = tempDir('voxsub-layout-env-');
  const toolsDir = path.join(root, 'tools');
  const modelsDir = path.join(root, 'models');
  const defaults = layout.runtimeEnvDefaults({ toolsDir, modelsDir });
  assert.equal(defaults.OLLAMA_MODELS, path.join(modelsDir, 'ollama'));
  assert.equal(defaults.VOXSUB_ASR_MODEL_DIR, path.join(modelsDir, 'faster-whisper'));
  assert.equal(defaults.VOXSUB_QWEN_ASR_MODEL_DIR, path.join(modelsDir, 'qwen3-asr-1.7b'));
  assert.equal(defaults.HF_HOME, path.join(modelsDir, 'hf-cache'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('settings normalize to absolute output directories and keep valid history', () => {
  const root = tempDir('voxsub-layout-settings-');
  const defaultOutputDir = path.join(root, 'default-output');
  const custom = path.join(root, 'custom-output');
  const normalized = layout.normalizeSettings({
    outputDir: custom,
    outputDirHistory: [custom, 'relative/path', custom, 7],
  }, { defaultOutputDir });
  assert.equal(normalized.outputDir, path.resolve(custom));
  assert.equal(normalized.defaultOutputDir, path.resolve(defaultOutputDir));
  assert.deepEqual(normalized.outputDirHistory, [path.resolve(custom)]);
  const invalid = layout.normalizeSettings({ outputDir: 'relative', outputDirHistory: 'nope' }, { defaultOutputDir });
  assert.equal(invalid.outputDir, null);
  assert.deepEqual(invalid.outputDirHistory, []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('validateOutputDir creates a missing folder and rejects files', () => {
  const root = tempDir('voxsub-layout-validate-');
  const target = path.join(root, 'nested', 'output');
  assert.equal(layout.validateOutputDir(target), path.resolve(target));
  assert.equal(fs.existsSync(target), true);
  assert.throws(() => layout.validateOutputDir('relative-output'), /absolute/);
  const file = path.join(root, 'plain-file.txt');
  fs.writeFileSync(file, 'x', 'utf8');
  assert.throws(() => layout.validateOutputDir(file), /directory/);
  fs.rmSync(root, { recursive: true, force: true });
});
