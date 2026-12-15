import { test } from 'node:test';
import assert from 'node:assert/strict';
import { styleForPreset, STYLE_PRESETS } from '../src/styles.mjs';

test('style presets map to language fonts', () => {
  const th = styleForPreset('vertical', 'th');
  assert.equal(th.fontName, 'Leelawadee UI');
  assert.equal(th.fontSize, STYLE_PRESETS.vertical.fontSize);
  const zh = styleForPreset('movie', 'zh');
  assert.equal(zh.fontName, 'Microsoft YaHei');
  assert.ok(zh.marginV > 0);
});

test('unknown preset falls back to landscape', () => {
  const style = styleForPreset('nope', 'en');
  assert.equal(style.fontSize, STYLE_PRESETS.landscape.fontSize);
});
