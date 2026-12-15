import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSrt, serializeSrt, formatTimestamp, parseTimestamp } from '../src/srt.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('parse SRT preserves cues and timestamps', () => {
  const cues = parseSrt(fixture('zh-th.srt'));
  assert.equal(cues.length, 5);
  assert.equal(cues[0].startMs, 1000);
  assert.equal(cues[0].endMs, 3000);
  assert.match(cues[0].text, /你好/);
});

test('timestamp roundtrip', () => {
  for (const ms of [0, 1000, 3723456, 86399999]) {
    assert.equal(parseTimestamp(formatTimestamp(ms)), ms);
  }
});

test('serialize translated and bilingual SRT', () => {
  const cues = parseSrt(fixture('th-zh.srt'));
  const records = cues.map((c) => ({ ...c, sourceText: c.text, targetText: '测试译文' }));
  const translated = serializeSrt(records);
  const bilingual = serializeSrt(records, { bilingual: true });
  assert.match(translated, /1\n00:00:01,000 --> 00:00:03,000\n测试译文/);
  assert.match(bilingual, /ฉันรักคุณ\n测试译文/);
  assert.equal(parseSrt(translated).length, 3);
});
