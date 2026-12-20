import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REVIEW_SAMPLE_RATE,
  deriveReviewSeed,
  detectRiskReasons,
  planReviewSelection,
  textSimilarity,
} from '../src/review-policy.mjs';

test('risk hints cover numbers, negation, entities and glossary terms', () => {
  assert.ok(detectRiskReasons({ source: '有 8 个苹果' }).includes('number_or_unit'));
  assert.ok(detectRiskReasons({ source: 'I do not agree' }).includes('negation'));
  assert.equal(detectRiskReasons({ source: '今天天气很好', target: 'วันนี้อากาศไม่ดี' }).includes('negation'), false);
  assert.ok(detectRiskReasons({ source: '用 Python3.12 和 GPT-4' }).includes('entity_or_code'));
  assert.ok(detectRiskReasons({
    source: 'Quantum entanglement is real.',
    glossary: [{ source: 'Quantum entanglement', target: '量子纠缠' }],
  }).includes('glossary'));
  assert.deepEqual(detectRiskReasons({ source: '今天天气很好', target: 'วันนี้อากาศดี' }), []);
});

test('text similarity separates a material rewrite from an identical draft', () => {
  assert.equal(textSimilarity('你好', '你好'), 1);
  assert.ok(textSimilarity('你好很高兴见到你', '您好十分高兴见到您') < 0.6);
});

test('flagged + high-risk are selected and the remaining sample is reproducible', () => {
  const items = [
    { id: 1, startMs: 0, endMs: 1000, sourceText: '有 8 个苹果', draftText: '有很多苹果', flags: [{ code: 'number_missing', detail: '8' }] },
    { id: 2, startMs: 1000, endMs: 2000, sourceText: '今天天气很好', draftText: 'วันนี้อากาศดี', flags: [] },
    { id: 3, startMs: 2000, endMs: 3000, sourceText: '我不去', draftText: 'ฉันไม่ไป', flags: [] },
  ];
  for (let id = 4; id <= 13; id++) {
    items.push({
      id,
      startMs: 3000 * (id - 1),
      endMs: 3000 * id - 1,
      sourceText: 'Today is a good day',
      draftText: '今天天气很好',
      flags: [],
    });
  }
  const first = planReviewSelection({ items, reviewMode: 'flagged', sampleRate: 0.15, seed: 12345 });
  const second = planReviewSelection({ items, reviewMode: 'flagged', sampleRate: 0.15, seed: 12345 });
  assert.deepEqual([...first.reasonsById.keys()], [...second.reasonsById.keys()]);
  assert.deepEqual(first.reasonsById.get(1), ['flagged', 'high_risk']);
  assert.deepEqual(first.reasonsById.get(3), ['high_risk']);
  assert.deepEqual(first.riskById.get(1), ['number_or_unit']);
  assert.deepEqual(first.riskById.get(3), ['negation']);
  assert.equal(first.riskById.has(2), false);
  assert.equal(first.sampleRate, DEFAULT_REVIEW_SAMPLE_RATE);
  assert.equal(first.counts.flagged, 1);
  assert.equal(first.counts.highRisk, 2);
  assert.equal(first.counts.sampled, 2);
  assert.equal(first.counts.selected, first.reasonsById.size);
  for (const [id, reasons] of first.reasonsById) {
    if (!reasons.includes('random_sample')) continue;
    const item = items.find((entry) => entry.id === id);
    assert.equal(item.flags.length, 0);
    assert.equal(first.reasonsById.get(id).includes('high_risk'), false);
  }
});

test('sampling is stratified by start time and zero rate disables it', () => {
  const items = [];
  for (let id = 1; id <= 20; id++) {
    items.push({
      id,
      startMs: id <= 10 ? id * 1000 : 400000 + id * 1000,
      endMs: id <= 10 ? id * 1000 + 500 : 400000 + id * 1000 + 500,
      sourceText: 'Today is a good day',
      draftText: '今天天气很好',
      flags: [],
    });
  }
  const stratified = planReviewSelection({ items, reviewMode: 'flagged', sampleRate: 0.15, seed: 7 });
  assert.equal(stratified.counts.sampled, 4); // round(10 * .15) = 2 in each of two 5-minute strata
  const zero = planReviewSelection({ items, reviewMode: 'flagged', sampleRate: 0, seed: 7 });
  assert.equal(zero.counts.sampled, 0);
  assert.equal(zero.counts.selected, 0);
  const off = planReviewSelection({ items, reviewMode: 'off', sampleRate: 1, seed: 7 });
  assert.equal(off.counts.selected, 0);
  const all = planReviewSelection({ items, reviewMode: 'all', sampleRate: 0, seed: 7 });
  assert.equal(all.counts.selected, items.length);
  assert.deepEqual(all.reasonsById.get(1), ['all']);
});

test('review seed is stable for the same transcript', () => {
  const cues = [{ startMs: 0, endMs: 1000, text: '你好' }, { startMs: 1000, endMs: 2000, text: '世界' }];
  const one = deriveReviewSeed({ sourceLang: 'zh', targetLang: 'en', cues });
  const two = deriveReviewSeed({ sourceLang: 'zh', targetLang: 'en', cues });
  assert.equal(one, two);
  assert.notEqual(one, deriveReviewSeed({ sourceLang: 'zh', targetLang: 'ja', cues }));
});
