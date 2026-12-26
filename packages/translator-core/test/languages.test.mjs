import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LANGS, SUPPORTED_LANGS, resolveReviewProfile } from '../src/config.mjs';
import {
  ASR_LANGUAGE_CODES,
  languageInfo,
  isVerifiedLanguage,
  isExperimentalLanguage,
} from '../src/languages.mjs';

test('the verified set stays exactly the original five', () => {
  assert.deepEqual([...SUPPORTED_LANGS], ['zh', 'th', 'ja', 'ko', 'en']);
  for (const code of SUPPORTED_LANGS) {
    const info = languageInfo(code);
    assert.equal(info.verified, true);
    assert.equal(info.name, LANGS[code].name);
    assert.equal(info.native, LANGS[code].native);
    assert.equal(isVerifiedLanguage(code), true);
    assert.equal(isExperimentalLanguage(code), false);
  }
});

test('a recognized non-verified code becomes an experimental language with display names', () => {
  const es = languageInfo('es');
  assert.equal(es.code, 'es');
  assert.equal(es.name, 'Spanish');
  assert.equal(es.native, '西班牙语');
  assert.equal(es.verified, false);
  assert.equal(isVerifiedLanguage('es'), false);
  assert.equal(isExperimentalLanguage('es'), true);
  assert.equal(isExperimentalLanguage('ES'), true);
  assert.equal(languageInfo('ES').id, 'es');
  // The bypass is generic: no per-language code table and no es special case.
  assert.equal(isExperimentalLanguage('fr'), true);
  assert.equal(languageInfo('fr').name, 'French');
  assert.equal(languageInfo('pt-BR').name, 'Brazilian Portuguese');
  assert.equal(languageInfo('pt-BR').id, 'pt');
  assert.equal(languageInfo('pt-BR').code, 'pt-br');
  assert.equal(languageInfo('de').native, '德语');
});

test('unknown or malformed codes never become translatable languages', () => {
  for (const value of ['', null, undefined, 'xx', 'zz', 'not a language', '123', 'en es', 'und', 'mul', 'zxx']) {
    assert.equal(languageInfo(value), null, String(value));
    assert.equal(isExperimentalLanguage(value), false);
  }
});

test('verified language variants and aliases normalize to the original five profiles', () => {
  for (const value of ['EN', 'en-US', 'eng', 'ZH', 'zh-Hans', 'zh-CN', 'zho', 'cmn', 'th-TH', 'tha', 'ja-JP', 'jpn', 'ko-KR', 'kor']) {
    const info = languageInfo(value);
    assert.ok(info, value);
    assert.equal(info.verified, true, value);
    assert.ok(SUPPORTED_LANGS.includes(info.id), value);
    assert.equal(isVerifiedLanguage(value), true, value);
  }
  assert.equal(languageInfo('zh-Hans').id, 'zh');
  assert.equal(languageInfo('en-US').id, 'en');
});

test('every bundled ASR language code is accepted, including codes missing from Electron ICU names', () => {
  assert.equal(ASR_LANGUAGE_CODES.length, 100);
  for (const code of ASR_LANGUAGE_CODES) {
    const info = languageInfo(code);
    assert.ok(info, code);
    assert.equal(info.id, code, code);
    assert.equal(info.verified, SUPPORTED_LANGS.includes(code), code);
    assert.ok(info.name && info.native, code);
  }
  assert.equal(languageInfo('ba').name, 'Bashkir');
  assert.equal(languageInfo('ba').native, '巴什基尔语');
  assert.equal(languageInfo('bo').name, 'Tibetan');
  assert.equal(languageInfo('bo').native, '藏语');
});

test('ISO aliases and legacy Whisper codes map to their canonical ASR ids', () => {
  assert.equal(languageInfo('spa').id, 'es');
  assert.equal(languageInfo('es-ES').id, 'es');
  assert.equal(languageInfo('jv').id, 'jw');
  assert.equal(languageInfo('jw').id, 'jw');
  assert.equal(languageInfo('fil').id, 'tl');
  assert.equal(languageInfo('tl').id, 'tl');
  assert.equal(languageInfo('cmn').id, 'zh');
});

test('auto review routing still covers only the original five pairs', () => {
  assert.equal(resolveReviewProfile('es', 'zh', 'auto'), null);
  assert.equal(resolveReviewProfile('zh', 'es', 'auto'), null);
  assert.equal(resolveReviewProfile('es', 'zh', 'hy-mt-7b').id, 'hy-mt-7b');
  assert.equal(resolveReviewProfile('en', 'zh', 'auto').id, 'hy-mt-7b');
});
