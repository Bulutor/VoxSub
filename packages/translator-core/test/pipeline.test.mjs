import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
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
      if (String(req.url).includes('/api/generate')) {
        res.end(JSON.stringify({ response: content }));
      } else {
        res.end(JSON.stringify({ message: { role: 'assistant', content } }));
      }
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

test('contextWindow adds previous source context for chat draft cues', async () => {
  const users = [];
  const fake = await startFakeOllama((body) => {
    users.push(body.messages?.[1]?.content ?? '');
    return '{"translations":[{"id":1,"text":"第一句。\\n"},{"id":2,"text":"第二句。\\n"}]}';
  });
  try {
    const result = await translateCues({
      cues: [
        { text: 'First sentence.', startMs: 0, endMs: 1000 },
        { text: 'Second sentence.', startMs: 1000, endMs: 2000 },
      ],
      sourceLang: 'en',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'off',
      draftModel: 'qwen3.5-4b',
      contextWindow: 2,
    });
    assert.equal(users.length, 1);
    assert.equal(result.summary.promptOptions.contextWindow, 2);
    assert.match(users[0], /1\.\nCue: First sentence\./u);
    assert.match(users[0], /2\.\nPrevious source context \(do not translate or repeat\): First sentence\.\nCue: Second sentence\./u);
    assert.equal((users[0].match(/Previous source context/g) ?? []).length, 1);
  } finally {
    await fake.close();
  }
});

test('official HY template includes its context and terminology forms', async () => {
  const prompts = [];
  const fake = await startFakeOllama((body) => {
    prompts.push(body.prompt ?? '');
    return 'Good morning';
  });
  try {
    const result = await translateCues({
      cues: [
        { text: 'Good morning', startMs: 0, endMs: 1000 },
        { text: 'How are you?', startMs: 1000, endMs: 2000 },
      ],
      sourceLang: 'en',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'off',
      draftModel: 'hy-mt-7b',
      contextWindow: 1,
      hyPromptStyle: 'official',
      glossary: 'Good morning = 早上好',
    });
    assert.equal(prompts.length, 2);
    assert.equal(result.summary.promptOptions.hyPromptStyle, 'official');
    assert.match(prompts[0], /^参考下面的翻译：\nGood morning 翻译成 早上好\n\n将以下文本翻译为中文/u);
    assert.match(prompts[1], /参考上面的信息，把下面的文本翻译成中文/u);
    assert.match(prompts[1], /Good morning\n\n参考下面的翻译：/u);
    assert.match(prompts[1], /参考下面的翻译：\nGood morning 翻译成 早上好/u);
    assert.match(prompts[1], /How are you\?$/u);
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

test('accepts a review candidate only when it removes a draft flag and adds none', async () => {
  const fake = await startFakeOllama((body, req) => {
    if (String(req.url).includes('/api/chat')) {
      return '{"translations":[{"id":1,"text":"价格是八泰铢"}]}';
    }
    return '价格8泰铢';
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'ราคา 8 บาท', startMs: 0, endMs: 1500 }],
      sourceLang: 'th',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      reviewSampleRate: 0,
    });
    const cue = result.cues[0];
    assert.equal(cue.targetText, '价格8泰铢');
    assert.equal(cue.reviewed, true);
    assert.equal(cue.review.outcome, 'accepted');
    assert.equal(cue.review.reasons.includes('flagged'), true);
    assert.equal(cue.review.draftFlags.some((flag) => flag.code === 'number_missing'), true);
    assert.equal(cue.flags.length, 0);
    assert.equal(result.summary.reviewed, 1);
    assert.equal(result.summary.reviewOutcomes.accepted, 1);
    assert.equal(result.summary.reviewPolicy.enabled, true);
  } finally {
    await fake.close();
  }
});

test('keeps the draft when a review candidate introduces a new flagged problem', async () => {
  const fake = await startFakeOllama((body, req) => {
    if (String(req.url).includes('/api/chat')) {
      return '{"translations":[{"id":1,"text":"价格是八泰铢"}]}';
    }
    return '8 泰铢';
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'ราคา 8 บาท', startMs: 0, endMs: 1500 }],
      sourceLang: 'th',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      glossary: 'ราคา=价格',
      reviewSampleRate: 0,
    });
    const cue = result.cues[0];
    assert.equal(cue.targetText, '价格是八泰铢');
    assert.equal(cue.reviewed, false);
    assert.equal(cue.review.outcome, 'rejected_new_flags');
    assert.ok(cue.review.candidateFlags.some((flag) => flag.code === 'term_missing'));
    assert.ok(cue.flags.some((flag) => flag.code === 'number_missing'));
  } finally {
    await fake.close();
  }
});

test('a materially different sampled candidate becomes a review_conflict, never a silent replacement', async () => {
  const fake = await startFakeOllama((body, req) => {
    if (String(req.url).includes('/api/chat')) {
      return '{"translations":[{"id":1,"text":"你好，你今天过得怎么样？"}]}';
    }
    return '您好，您今天感觉如何？';
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'Hello, how are you today?', startMs: 0, endMs: 2000 }],
      sourceLang: 'en',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      reviewSampleRate: 1,
    });
    const cue = result.cues[0];
    assert.equal(cue.targetText, '你好，你今天过得怎么样？');
    assert.equal(cue.reviewed, false);
    assert.equal(cue.review.outcome, 'needs_human');
    assert.ok(cue.review.reasons.includes('random_sample'));
    assert.ok(cue.flags.some((flag) => flag.code === 'review_conflict'));
    assert.equal(result.summary.reviewed, 0);
    assert.equal(result.summary.reviewOutcomes.needs_human, 1);
  } finally {
    await fake.close();
  }
});

test('HY-MT as draft uses its plain /api/generate protocol instead of chat JSON', async () => {
  let chatCalls = 0;
  let generateCalls = 0;
  const fake = await startFakeOllama((body, req) => {
    if (String(req.url).includes('/api/chat')) {
      chatCalls++;
      return '{"translations":[{"id":1,"text":"WRONG CHAT PATH"}]}';
    }
    generateCalls++;
    return 'Hello';
  });
  try {
    const result = await translateCues({
      cues: [{ text: '你好', startMs: 0, endMs: 1000 }],
      sourceLang: 'zh',
      targetLang: 'en',
      base: fake.base,
      reviewMode: 'off',
      draftModel: 'hy-mt-7b',
    });
    assert.equal(generateCalls, 1);
    assert.equal(chatCalls, 0);
    assert.equal(result.cues[0].targetText, 'Hello');
    assert.equal(result.cues[0].draftAttempts, 1);
    assert.equal(result.cues[0].review, null);
  } finally {
    await fake.close();
  }
});

test('a metric-detail change of the same flag code is not treated as a new problem', async () => {
  const draft = 'Hello my friend, this is a very long draft sentence that keeps going for a while.';
  const candidate = 'Hi there my friend, this is another very long candidate sentence that also keeps going.';
  const fake = await startFakeOllama((body, req) => {
    if (String(req.url).includes('/api/chat')) {
      return JSON.stringify({ translations: [{ id: 1, text: draft }] });
    }
    return candidate;
  });
  try {
    const result = await translateCues({
      cues: [{ text: '你好', startMs: 0, endMs: 1000 }],
      sourceLang: 'zh',
      targetLang: 'en',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      reviewSampleRate: 0,
    });
    const cue = result.cues[0];
    assert.ok(cue.review.draftFlags.some((flag) => flag.code === 'length_outlier'));
    assert.equal(cue.review.outcome === 'rejected_new_flags', false);
  } finally {
    await fake.close();
  }
});

test('semantic judge clears a paraphrase-only conflict and keeps the draft', async () => {
  const judgeCalls = [];
  const fake = await startFakeOllama((body) => {
    const messages = JSON.stringify(body.messages ?? []);
    if (messages.includes('meticulous bilingual subtitle quality judge')) {
      judgeCalls.push(body);
      return '{"verdicts":[{"id":1,"verdict":"candidate_ok","reason":"same meaning; wording differs"}]}';
    }
    if (body.format) {
      return '{"translations":[{"id":1,"text":"你好，你今天过得怎么样？"}]}';
    }
    return '您好，您今天感觉如何？';
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'Hello, how are you today?', startMs: 0, endMs: 2000 }],
      sourceLang: 'en',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      reviewSampleRate: 1,
    });
    const cue = result.cues[0];
    assert.equal(judgeCalls.length, 1);
    assert.equal(cue.targetText, '你好，你今天过得怎么样？');
    assert.equal(cue.review.outcome, 'no_change');
    assert.equal(cue.review.judge.verdict, 'candidate_ok');
    assert.equal(cue.flags.some((flag) => flag.code === 'review_conflict'), false);
    assert.equal(result.summary.reviewPolicy.judge.candidateOk, 1);
    assert.equal(result.summary.timing.judgeAttempts, 1);
    assert.equal(result.summary.timing.judgeCalls, 1);
    assert.equal(result.summary.timing.judgeMs, result.summary.reviewPolicy.judge.elapsedMs);
    assert.equal(typeof result.summary.timing.draftMs, 'number');
    assert.equal(typeof result.summary.timing.reviewMs, 'number');
    assert.equal(result.summary.reviewOutcomes.needs_human ?? 0, 0);
    assert.equal(result.summary.reviewOutcomes.no_change, 1);
    assert.equal(result.summary.reviewed, 0);
  } finally {
    await fake.close();
  }
});

test('semantic judge keeps the human-review conflict when the candidate is bad', async () => {
  const fake = await startFakeOllama((body) => {
    const messages = JSON.stringify(body.messages ?? []);
    if (messages.includes('meticulous bilingual subtitle quality judge')) {
      return '{"verdicts":[{"id":1,"verdict":"candidate_bad","reason":"candidate drifts to an unrelated topic"}]}';
    }
    if (body.format) {
      return '{"translations":[{"id":1,"text":"你好，你今天过得怎么样？"}]}';
    }
    return '您好，您今天感觉如何？';
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'Hello, how are you today?', startMs: 0, endMs: 2000 }],
      sourceLang: 'en',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      reviewSampleRate: 1,
    });
    const cue = result.cues[0];
    assert.equal(cue.review.outcome, 'needs_human');
    assert.equal(cue.review.judge.verdict, 'candidate_bad');
    assert.equal(cue.flags.some((flag) => flag.code === 'review_conflict'), true);
    assert.equal(result.summary.reviewPolicy.judge.candidateBad, 1);
    assert.equal(result.summary.reviewOutcomes.needs_human, 1);
  } finally {
    await fake.close();
  }
});

test('invalid judge output falls back to uncertain and never clears the conflict', async () => {
  const fake = await startFakeOllama((body) => {
    const messages = JSON.stringify(body.messages ?? []);
    if (messages.includes('meticulous bilingual subtitle quality judge')) return 'not json';
    if (body.format) {
      return '{"translations":[{"id":1,"text":"你好，你今天过得怎么样？"}]}';
    }
    return '您好，您今天感觉如何？';
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'Hello, how are you today?', startMs: 0, endMs: 2000 }],
      sourceLang: 'en',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      reviewSampleRate: 1,
    });
    const cue = result.cues[0];
    assert.equal(cue.review.outcome, 'needs_human');
    assert.equal(cue.review.judge.verdict, 'uncertain');
    assert.equal(cue.flags.some((flag) => flag.code === 'review_conflict'), true);
    assert.equal(result.summary.reviewPolicy.judge.uncertain, 1);
  } finally {
    await fake.close();
  }
});

test('high-risk reasons are persisted per cue and aggregated by reason and combination', async () => {
  const fake = await startFakeOllama((body) => {
    const messages = JSON.stringify(body.messages ?? []);
    if (messages.includes('meticulous bilingual subtitle quality judge')) {
      return '{"verdicts":[{"id":1,"verdict":"candidate_ok","reason":"faithful"}]}';
    }
    if (body.format) {
      return '{"translations":[{"id":1,"text":"我不同意。价格是 8 美元，涉及 GPT-4。"}]}';
    }
    return '我不赞同。价格为 8 美元，涉及 GPT-4。';
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'I do not agree. The price is 8 USD for GPT-4.', startMs: 0, endMs: 3000 }],
      sourceLang: 'en',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      reviewSampleRate: 0,
    });
    const cue = result.cues[0];
    assert.deepEqual(cue.riskReasons, ['number_or_unit', 'entity_or_code', 'negation']);
    assert.deepEqual(cue.review.riskReasons, cue.riskReasons);
    assert.equal(result.summary.reviewPolicy.counts.highRisk, 1);
    assert.equal(result.summary.reviewPolicy.riskReasonCounts.number_or_unit, 1);
    assert.equal(result.summary.reviewPolicy.riskReasonCounts.entity_or_code, 1);
    assert.equal(result.summary.reviewPolicy.riskReasonCounts.negation, 1);
    assert.deepEqual(result.summary.reviewPolicy.riskCombinationCounts, {
      'entity_or_code+negation+number_or_unit': 1,
    });
  } finally {
    await fake.close();
  }
});

test('the five verified source prompts are byte-identical to the pre-bypass baseline', async () => {
  const golden = JSON.parse(readFileSync(new URL('./fixtures/pipeline-prompts-golden.json', import.meta.url), 'utf8'));
  assert.equal(golden.length, 5);
  for (const { source, target, system } of golden) {
    const systems = [];
    const fake = await startFakeOllama((body) => {
      if (body.messages?.[0]?.content) systems.push(body.messages[0].content);
      return JSON.stringify({
        translations: [{ id: 1, text: target === 'en' ? 'Hello, world.' : '你好，世界。' }],
      });
    });
    try {
      await translateCues({
        cues: [{ text: 'A short test cue.', startMs: 0, endMs: 1200 }],
        sourceLang: source.toUpperCase(),
        targetLang: target.toUpperCase(),
        base: fake.base,
        reviewMode: 'off',
        draftModel: 'qwen3.5-4b',
      });
      assert.equal(systems.length, 1, `${source}->${target}`);
      assert.equal(systems[0], system, `${source}->${target} prompt drifted`);
    } finally {
      await fake.close();
    }
  }
});

test('Thai-target prompts ask for concise subtitles in batch and plain protocols', async () => {
  const systems = [];
  const prompts = [];
  const fake = await startFakeOllama((body) => {
    if (body.messages?.[0]?.content) systems.push(body.messages[0].content);
    if (body.prompt) prompts.push(body.prompt);
    if (body.format) {
      return JSON.stringify({ translations: [{ id: 1, text: 'สวัสดี' }] });
    }
    if (body.messages) {
      return JSON.stringify({ translations: [{ id: 1, text: 'สวัสดี' }] });
    }
    return 'สวัสดี';
  });
  try {
    const batch = await translateCues({
      cues: [{ text: '你好', startMs: 0, endMs: 1000 }],
      sourceLang: 'zh',
      targetLang: 'th',
      base: fake.base,
      reviewMode: 'off',
      draftModel: 'qwen3.5-4b',
    });
    assert.match(systems[0], /Keep the Thai subtitle concise and natural/);
    assert.equal(batch.summary.promptOptions.thaiConcise, true);
    await translateCues({
      cues: [{ text: '你好', startMs: 0, endMs: 1000 }],
      sourceLang: 'zh',
      targetLang: 'th',
      base: fake.base,
      reviewMode: 'off',
      draftModel: 'hy-mt-7b',
    });
    assert.ok(prompts.some((prompt) => prompt.includes('泰语字幕要简洁自然')));
  } finally {
    await fake.close();
  }
});

test('an experimental source uses the generic prompt and skips automatic review', async () => {
  const requests = [];
  const fake = await startFakeOllama((body, req) => {
    const url = String(req.url);
    requests.push({ url, body });
    if (url.includes('/api/generate')) return 'should not be called';
    return JSON.stringify({ translations: [{ id: 1, text: '不，不，不是的。' }] });
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'que no, no, no si', startMs: 0, endMs: 1500 }],
      sourceLang: 'es',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      reviewSampleRate: 1,
    });
    const chats = requests.filter((request) => request.url.includes('/api/chat'));
    assert.equal(chats.length, 1);
    assert.equal(requests.filter((request) => request.url.includes('/api/generate')).length, 0);
    const system = chats[0].body.messages[0].content;
    assert.match(system, /Translate each numbered Spanish cue into Chinese \(Simplified\)\./);
    assert.ok(!system.includes('undefined'));
    assert.equal(result.cues[0].targetText, '不，不，不是的。');
    assert.equal(result.summary.reviewPolicy.enabled, false);
    assert.equal(result.summary.reviewPolicy.model, null);
    assert.equal(result.summary.pair, 'es-zh');
    assert.equal(result.cues[0].review, null);
  } finally {
    await fake.close();
  }
});

test('an explicitly chosen review model is still honored for an experimental source', async () => {
  let chatCalls = 0;
  let generateCalls = 0;
  const fake = await startFakeOllama((body, req) => {
    if (String(req.url).includes('/api/chat')) {
      chatCalls++;
      return JSON.stringify({ translations: [{ id: 1, text: '你好' }] });
    }
    generateCalls++;
    return '你好';
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'Hola', startMs: 0, endMs: 1500 }],
      sourceLang: 'es',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'all',
      reviewModel: 'hy-mt-7b',
      draftModel: 'qwen3.5-4b',
    });
    assert.equal(chatCalls, 1);
    assert.ok(generateCalls >= 1);
    assert.equal(result.summary.reviewPolicy.enabled, true);
    assert.equal(result.summary.reviewPolicy.model, 'hy-mt-7b');
    assert.equal(result.summary.reviewPolicy.requestedModel, 'hy-mt-7b');
  } finally {
    await fake.close();
  }
});

test('the experimental bypass is generic, not tied to Spanish', async () => {
  let system = '';
  const fake = await startFakeOllama((body) => {
    system = body.messages?.[0]?.content ?? '';
    return JSON.stringify({ translations: [{ id: 1, text: '你好' }] });
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'Bonjour', startMs: 0, endMs: 1500 }],
      sourceLang: 'fr',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
    });
    assert.match(system, /Translate each numbered French cue into Chinese \(Simplified\)\./);
    assert.equal(result.cues[0].targetText, '你好');
    assert.equal(result.summary.reviewPolicy.enabled, false);
  } finally {
    await fake.close();
  }
});

test('an uppercase verified source still resolves automatic HY-MT review', async () => {
  let chatCalls = 0;
  let generateCalls = 0;
  const fake = await startFakeOllama((body, req) => {
    if (String(req.url).includes('/api/chat')) {
      chatCalls++;
      return JSON.stringify({ translations: [{ id: 1, text: '你好' }] });
    }
    generateCalls++;
    return '你好';
  });
  try {
    const result = await translateCues({
      cues: [{ text: 'Hello', startMs: 0, endMs: 1500 }],
      sourceLang: 'EN',
      targetLang: 'zh',
      base: fake.base,
      reviewMode: 'all',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
    });
    assert.ok(chatCalls >= 1);
    assert.ok(generateCalls >= 1);
    assert.equal(result.summary.reviewPolicy.enabled, true);
    assert.equal(result.summary.reviewPolicy.model, 'hy-mt-7b');
    assert.equal(result.summary.pair, 'en-zh');
  } finally {
    await fake.close();
  }
});

test('translateCues normalizes language tags and rejects invalid pairs before network access', async () => {
  const cues = [{ text: 'Hello', startMs: 0, endMs: 1000 }];
  const common = { cues, base: 'http://127.0.0.1:1', reviewMode: 'off', draftModel: 'qwen3.5-4b' };
  await assert.rejects(() => translateCues({ ...common, sourceLang: 'EN', targetLang: 'en' }), /identical/);
  await assert.rejects(() => translateCues({ ...common, sourceLang: 'zh-Hans', targetLang: 'zh' }), /identical/);
  await assert.rejects(() => translateCues({ ...common, sourceLang: 'und', targetLang: 'zh' }), /unsupported source/);
  await assert.rejects(() => translateCues({ ...common, sourceLang: 'xx', targetLang: 'zh' }), /unsupported source/);
  await assert.rejects(() => translateCues({ ...common, sourceLang: 'es', targetLang: 'es' }), /unsupported target/);
});
