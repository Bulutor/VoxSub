import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCue, isHardFailure, targetScriptRatio, extractNumbers } from '../src/validate.mjs';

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

test('flags Chinese characters left in a non-CJK target and treats them as a hard failure', () => {
  const leaked = validateCue({
    source: '我们明明有那么多开心的事',
    target: 'เรา明明มีเรื่องสนุกมากมาย',
    targetLang: 'th',
  });
  assert.ok(leaked.some((flag) => flag.code === 'han_residue'));
  assert.equal(isHardFailure(leaked), true);
  const clean = validateCue({
    source: '我们明明有那么多开心的事',
    target: 'เรามีเรื่องสนุกมากมายตั้งมากมาย',
    targetLang: 'th',
  });
  assert.equal(clean.some((flag) => flag.code === 'han_residue'), false);
  // Chinese and Japanese targets legitimately use Han characters.
  assert.equal(validateCue({ source: 'Hello', target: '你好', targetLang: 'zh' }).some((flag) => flag.code === 'han_residue'), false);
  assert.equal(validateCue({ source: 'Hello', target: 'こんにちは世界', targetLang: 'ja' }).some((flag) => flag.code === 'han_residue'), false);
});

test('accepts localized digits and still flags a truly missing number', () => {
  const ok = validateCue({
    source: '早上 8 点出发',
    target: 'เวลา ๘ โมงเช้า',
    targetLang: 'th',
  });
  assert.equal(ok.some((flag) => flag.code === 'number_missing'), false);
  assert.deepEqual(extractNumbers('ราคา ๑,๒๐๐ บาท'), ['1200']);
  const missing = validateCue({
    source: '早上 8 点出发',
    target: 'เวลาแปดโมงเช้า',
    targetLang: 'th',
  });
  assert.ok(missing.some((flag) => flag.code === 'number_missing'));
});

test('flags a kanji-only output for Japanese target as script-ambiguous', () => {
  const han = validateCue({ source: 'This is a test sentence.', target: '这是一个中文句子', targetLang: 'ja' });
  assert.ok(han.some((flag) => flag.code === 'ja_without_kana'));
  assert.equal(isHardFailure(han), false);
  const japanese = validateCue({ source: 'This is a test sentence.', target: 'これは日本語の文章です', targetLang: 'ja' });
  assert.equal(japanese.some((flag) => flag.code === 'ja_without_kana'), false);
});

test('flags glossary terms that are missing from the target', () => {
  const glossary = [{ source: 'Quantum entanglement', target: '量子纠缠' }];
  const ok = validateCue({
    source: 'Quantum entanglement is spooky.',
    target: '量子纠缠很奇妙。',
    targetLang: 'zh',
    glossary,
  });
  assert.equal(ok.some((flag) => flag.code === 'term_missing'), false);
  const missing = validateCue({
    source: 'Quantum entanglement is spooky.',
    target: '这种量子现象很奇妙。',
    targetLang: 'zh',
    glossary,
  });
  assert.ok(missing.some((flag) => flag.code === 'term_missing'));
});

test('flags code-like protected tokens that disappeared from the target', () => {
  const flags = validateCue({
    source: '用 Python3.12 和 GPT-4 写代码',
    target: '用工具写代码',
    targetLang: 'zh',
  });
  const tokenFlag = flags.find((flag) => flag.code === 'token_missing');
  assert.ok(tokenFlag);
  assert.match(tokenFlag.detail, /Python3\.12/);
  assert.match(tokenFlag.detail, /GPT-4/);
});

test('flags obvious immediate repetition and unbalanced delimiters', () => {
  const repeated = validateCue({
    source: '谢谢你的帮助',
    target: '谢谢你的帮助谢谢你的帮助',
    targetLang: 'zh',
  });
  assert.ok(repeated.some((flag) => flag.code === 'repetition'));
  const unbalanced = validateCue({
    source: '他说了一句话',
    target: '他说：“你好',
    targetLang: 'zh',
  });
  assert.ok(unbalanced.some((flag) => flag.code === 'delimiter_unbalanced'));
});

test('length_outlier only fires on gross anomalies across scripts', () => {
  const normalEnglish = validateCue({
    source: '在上集我們聊到了',
    target: 'In the last episode, we discussed',
    targetLang: 'en',
  });
  assert.equal(normalEnglish.some((flag) => flag.code === 'length_outlier'), false);
  const gross = validateCue({
    source: '你好',
    target: 'this is a deliberately absurdly long output for a two character source '.repeat(3),
    targetLang: 'en',
  });
  assert.ok(gross.some((flag) => flag.code === 'length_outlier'));
});
