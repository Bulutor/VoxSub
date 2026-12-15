import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCue, isHardFailure, targetScriptRatio } from '../src/validate.mjs';

test('accepts a normal Thai translation', () => {
  const flags = validateCue({ source: '你好', target: 'สวัสดี', targetLang: 'th' });
  assert.equal(flags.length, 0);
  assert.equal(isHardFailure(flags), false);
});

test('flags empty and wrong-script outputs', () => {
  assert.ok(validateCue({ source: '你好', target: '', targetLang: 'th' }).some((f) => f.code === 'empty'));
  const wrong = validateCue({ source: '你好', target: 'hello', targetLang: 'th' });
  assert.ok(wrong.some((f) => f.code === 'script_mismatch'));
  assert.equal(isHardFailure(wrong), true);
});

test('flags missing numbers and tags', () => {
  const flags = validateCue({ source: '早上 8 点出发', target: 'ออกเดินทางตอนเช้า', targetLang: 'th' });
  assert.ok(flags.some((f) => f.code === 'number_missing'));
  const tagFlags = validateCue({ source: '你好 <i>世界</i>', target: 'สวัสดี', targetLang: 'th', missingTags: ['<i>'] });
  assert.ok(tagFlags.some((f) => f.code === 'tag_missing'));
});

test('script ratio is language-aware', () => {
  assert.ok(targetScriptRatio('สวัสดีครับ', 'th') > 0.9);
  assert.ok(targetScriptRatio('hello', 'th') < 0.1);
});
