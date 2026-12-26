import { test } from 'node:test';
import assert from 'node:assert/strict';
import { languageLabel } from '../../../apps/desktop/src/renderer/languageNames.js';

const zhLabels = { auto: '自动识别', zh: '中文', th: '泰语', ja: '日语', ko: '韩语', en: '英语' };
const fakeT = (key) => zhLabels[key.replace(/^lang\./, '')] ?? '';

test('language labels keep the verified locale labels', () => {
  assert.equal(languageLabel('auto', fakeT, 'zh'), '自动识别');
  assert.equal(languageLabel('zh', fakeT, 'zh'), '中文');
  assert.equal(languageLabel('ko', fakeT, 'zh'), '韩语');
});

test('language labels fall back to ICU names for any other recognized code', () => {
  assert.equal(languageLabel('es', fakeT, 'zh'), '西班牙语');
  assert.equal(languageLabel('es', fakeT, 'en'), 'Spanish');
  assert.equal(languageLabel('fr', fakeT, 'zh'), '法语');
  assert.equal(languageLabel('de', fakeT, 'en'), 'German');
  assert.equal(languageLabel('pt-BR', fakeT, 'zh'), '巴西葡萄牙语');
  assert.equal(languageLabel('ba', fakeT, 'zh'), '巴什基尔语');
  assert.equal(languageLabel('bo', fakeT, 'en'), 'Tibetan');
});

test('language labels degrade to the raw code for malformed or unknown input', () => {
  assert.equal(languageLabel('', fakeT, 'zh'), '');
  assert.equal(languageLabel('zz', fakeT, 'zh'), 'zz');
  assert.equal(languageLabel('es', fakeT, 'zh') !== 'lang.es', true);
});
