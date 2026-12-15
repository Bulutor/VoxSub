import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSrt } from '../src/srt.mjs';
import { detectLanguage } from '../src/detect.mjs';

const text = (name) => parseSrt(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')).map((c) => c.text).join(' ');

test('detects the five supported source languages', () => {
  const cases = [
    ['zh-th.srt', 'zh'],
    ['th-zh.srt', 'th'],
    ['ja-zh.srt', 'ja'],
    ['ko-zh.srt', 'ko'],
    ['en-zh.srt', 'en'],
  ];
  for (const [file, expected] of cases) {
    const result = detectLanguage(text(file));
    assert.equal(result.lang, expected, `${file}: ${JSON.stringify(result)}`);
    assert.ok(result.confidence > 0.7, `${file}: confidence ${result.confidence}`);
  }
});

test('returns null for punctuation-only input', () => {
  assert.equal(detectLanguage('...!!!').lang, null);
});
