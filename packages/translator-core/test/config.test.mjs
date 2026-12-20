import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODELS,
  profileForModel,
  resolveReviewProfile,
  DEFAULT_DRAFT_MODEL,
  SUPPORTED_LANGS,
} from '../src/config.mjs';

test('resolves a profile by id, by Ollama tag, and falls back safely', () => {
  assert.equal(profileForModel('qwen3.5-4b').model, 'qwen3.5:4b');
  assert.equal(profileForModel('qwen3.5:4b').id, 'qwen3.5-4b');
  assert.equal(profileForModel('').id, DEFAULT_DRAFT_MODEL);
  const custom = profileForModel('someone/new-model:latest');
  assert.equal(custom.model, 'someone/new-model:latest');
  assert.equal(custom.mode, 'chat-json');
  assert.equal(custom.custom, true);
});

test('review model auto resolves HY-MT for every supported direction', () => {
  for (const source of SUPPORTED_LANGS) {
    for (const target of SUPPORTED_LANGS) {
      if (source === target) continue;
      assert.equal(resolveReviewProfile(source, target, 'auto').id, 'hy-mt-7b', `${source}->${target}`);
    }
  }
  // Before ASR language identification there is no pair yet: preheating only
  // the draft model is expected. The job resolves review again after ASR.
  assert.equal(resolveReviewProfile('auto', 'th', 'auto'), null);
  assert.equal(resolveReviewProfile('en', 'zh', 'off'), null);
});

test('explicit review model wins over routing', () => {
  assert.equal(resolveReviewProfile('en', 'zh', 'qwen3.5-4b').id, 'qwen3.5-4b');
  assert.equal(resolveReviewProfile('en', 'zh', 'translategemma:4b').id, 'translategemma-4b');
  assert.equal(Object.keys(MODELS).length >= 4, true);
});
