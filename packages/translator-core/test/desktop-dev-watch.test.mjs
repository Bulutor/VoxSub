import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { devWatchTargets, isRelevantMainProcessChange } from '../../../apps/desktop/scripts/dev-electron.mjs';
import viteConfig, { shouldReloadForLocaleFile } from '../../../apps/desktop/vite.config.js';

test('development watcher includes the Electron main-process files and core source', () => {
  const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const desktop = path.join(workspace, 'apps', 'desktop');
  const targets = devWatchTargets(workspace, desktop);
  assert.deepEqual(targets, [
    { path: path.join(desktop, 'src'), recursive: false },
    { path: path.join(workspace, 'packages', 'translator-core', 'src'), recursive: true },
  ]);
});

test('main-process watcher ignores temp/swap files but accepts renderer-independent source changes', () => {
  for (const name of ['main.cjs', 'preload.cjs', 'runtime-layout.cjs', 'src\\utils.mjs', 'subtitle-style.js']) {
    assert.equal(isRelevantMainProcessChange(name), true, name);
  }
  for (const name of ['main.cjs~', 'main.cjs.tmp', 'preload.swp', 'notes.txt', 'locale.json']) {
    assert.equal(isRelevantMainProcessChange(name), false, name);
  }
  assert.equal(isRelevantMainProcessChange(null), true);
});

test('only locale JSON changes trigger the full renderer reload boundary', () => {
  for (const file of [
    'D:\\learn_\\VoxSub\\apps\\desktop\\src\\renderer\\locales\\zh.json',
    '/repo/apps/desktop/src/renderer/locales/en.json',
  ]) {
    assert.equal(shouldReloadForLocaleFile(file), true, file);
  }
  for (const file of [
    'D:\\learn_\\VoxSub\\apps\\desktop\\src\\renderer\\components\\SubtitleEditor.jsx',
    'D:\\learn_\\VoxSub\\apps\\desktop\\src\\renderer\\locales\\notes.css',
    'D:\\learn_\\VoxSub\\packages\\translator-core\\test\\desktop-locales.test.mjs',
  ]) {
    assert.equal(shouldReloadForLocaleFile(file), false, file);
  }
});

test('the Vite hotUpdate hook sends full-reload only for a locale file', () => {
  const plugin = viteConfig.plugins.find((item) => item.name === 'voxsub-locale-full-reload');
  assert.ok(plugin && typeof plugin.hotUpdate === 'function');
  const messages = [];
  const server = { ws: { send: (message) => messages.push(message) } };
  assert.deepEqual(plugin.hotUpdate({
    file: 'D:\\learn_\\VoxSub\\apps\\desktop\\src\\renderer\\locales\\zh.json',
    server,
  }), []);
  assert.deepEqual(messages, [{ type: 'full-reload' }]);
  messages.length = 0;
  assert.equal(plugin.hotUpdate({
    file: 'D:\\learn_\\VoxSub\\apps\\desktop\\src\\renderer\\components\\SubtitleEditor.jsx',
    server,
  }), undefined);
  assert.deepEqual(messages, []);
});
