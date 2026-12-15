import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { translateCues } from '../src/pipeline.mjs';

function startFakeOllama(handler) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* ignore */ }
      const content = handler(body, req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: { role: 'assistant', content } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

const cues = [
  { text: 'สวัสดีครับ', startMs: 0, endMs: 1200 },
  { text: 'ขอบคุณมาก', startMs: 1200, endMs: 2400 },
];

test('retries a batch that misses ids and keeps every translation', async () => {
  let calls = 0;
  const fake = await startFakeOllama((body) => {
    calls++;
    if (calls === 1) return '{"translations":[{"id":1,"text":"你好"}]}';
    return '{"translations":[{"id":1,"text":"你好"},{"id":2,"text":"非常感谢"}]}';
  });
  try {
    const result = await translateCues({
      cues,
      sourceLang: 'th',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'off',
      draftModel: 'qwen3.5-4b',
    });
    assert.equal(result.cues[0].targetText, '你好');
    assert.equal(result.cues[1].targetText, '非常感谢');
    assert.equal(result.summary.fallback, 0);
    assert.ok(calls >= 2);
  } finally {
    await fake.close();
  }
});

test('falls back to the source text and flags empty translations', async () => {
  const fake = await startFakeOllama((body) => {
    if (!body.format) return '';
    const user = (body.messages ?? [])
      .filter((message) => message.role === 'user')
      .map((message) => String(message.content ?? ''))
      .join('\n');
    const hasFirst = user.includes('สวัสดีครับ');
    const hasSecond = user.includes('ขอบคุณมาก');
    if (hasFirst && hasSecond) return '{"translations":[{"id":1,"text":"你好"}]}';
    if (hasSecond) return '{"translations":[{"id":1,"text":""}]}';
    return '{"translations":[{"id":1,"text":"你好"}]}';
  });
  try {
    const result = await translateCues({
      cues,
      sourceLang: 'th',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'off',
      draftModel: 'qwen3.5-4b',
    });
    assert.equal(result.cues.length, 2);
    assert.equal(result.cues[0].targetText, '你好');
    assert.equal(result.cues[1].targetText, cues[1].text);
    assert.ok(result.cues[1].flags.some((flag) => flag.code === 'source_fallback'));
    assert.equal(result.summary.fallback, 1);
    assert.equal(result.summary.flagCounts.source_fallback, 1);
  } finally {
    await fake.close();
  }
});
