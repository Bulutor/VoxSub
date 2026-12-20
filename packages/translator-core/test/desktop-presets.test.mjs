import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DURATION_PRESETS, presetConfig } from '../../../apps/desktop/src/renderer/presets.js';

const allAsr = [
  { id: 'large-v3', downloaded: true },
  { id: 'medium', downloaded: true },
  { id: 'small', downloaded: true },
  { id: 'qwen3-asr-1.7b', downloaded: true },
];

test('every duration preset keeps the P0 quality defaults', () => {
  for (const preset of DURATION_PRESETS) {
    const config = presetConfig(preset.key, allAsr);
    assert.equal(config.asrModel, 'large-v3', `${preset.key}: ASR must not drop with duration`);
    assert.equal(config.review, 'flagged', `${preset.key}: review must stay on`);
    assert.equal(config.reviewModel, 'auto', `${preset.key}: auto resolves HY-MT`);
    assert.equal(config.burn, 'hard', `${preset.key}: subtitle mode must not silently change`);
  }
});

test('preset falls back only when the higher-quality ASR model is not downloaded', () => {
  const config = presetConfig('10to30', [
    { id: 'medium', downloaded: true },
    { id: 'small', downloaded: true },
  ]);
  assert.equal(config.asrModel, 'medium');
  assert.equal(config.review, 'flagged');
  assert.equal(config.reviewModel, 'auto');
});
