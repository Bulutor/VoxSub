import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRecoverySegment, scriptFitsLanguage } from '../src/asr-quality.mjs';

test('requires the recovered text to fit the expected source language script', () => {
  assert.equal(scriptFitsLanguage('再见啦 再见', 'zh'), true);
  assert.equal(scriptFitsLanguage('至此她离开了我的人生', 'zh'), true);
  assert.equal(scriptFitsLanguage('夜の世界がとても', 'zh'), false);
  assert.equal(scriptFitsLanguage('少許だけ 走過那邊', 'zh'), false);
  assert.equal(scriptFitsLanguage('优优独播剧场——YoYo Television Series Exclusive', 'zh'), false);
  assert.equal(scriptFitsLanguage('เขายังจำครั้งแรกของเราได้', 'th'), true);
  assert.equal(scriptFitsLanguage('hello world', 'th'), false);
  assert.equal(scriptFitsLanguage('Hello, world!', 'en'), true);
  assert.equal(scriptFitsLanguage('arbitrary experimental text', 'pt'), true);
});

test('uses segment confidence to reject channel promos and music hallucinations', () => {
  const promo = evaluateRecoverySegment({
    text: '优优独播剧场——YoYo Television Series Exclusive',
    avg_logprob: -0.6,
    no_speech_prob: 0.2,
    compression_ratio: 0.8,
  }, 'zh');
  assert.equal(promo.ok, false);
  assert.ok(promo.reasons.includes('language_mismatch'));

  const music = evaluateRecoverySegment({
    text: '夜的世界非常',
    avg_logprob: -0.62,
    no_speech_prob: 0.684,
    compression_ratio: 0.62,
  }, 'zh');
  assert.equal(music.ok, false);
  assert.deepEqual(music.reasons, ['no_speech']);

  const lowConfidence = evaluateRecoverySegment({
    text: '再见',
    avg_logprob: -1.3,
    no_speech_prob: 0.05,
    compression_ratio: 0.8,
  }, 'zh');
  assert.deepEqual(lowConfidence.reasons, ['low_confidence']);
});

test('accepts low-word-probability but confident Chinese speech buried in music', () => {
  const accepted = evaluateRecoverySegment({
    text: '再见啦',
    avg_logprob: -0.84,
    no_speech_prob: 0.02,
    compression_ratio: 0.82,
  }, 'zh');
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.reasons, []);
});

test('skips numeric gates when an older worker supplies no confidence fields', () => {
  const result = evaluateRecoverySegment({ text: '再见' }, 'zh');
  assert.equal(result.ok, true);
  assert.equal(evaluateRecoverySegment({ text: '再見' }, 'zh').ok, true);
});
