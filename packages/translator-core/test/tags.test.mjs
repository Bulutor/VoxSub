import { test } from 'node:test';
import assert from 'node:assert/strict';
import { protectTags, restoreTags } from '../src/tags.mjs';

test('protects and restores SRT/ASS tags', () => {
  const input = '<i>你好</i> {\\an8}世界';
  const protectedText = protectTags(input);
  assert.equal(protectedText.tokens.length, 3);
  assert.doesNotMatch(protectedText.text, /<i>|\{\\an8\}/);
  const restored = restoreTags(protectedText.text, protectedText.tokens);
  assert.equal(restored.text, input);
  assert.deepEqual(restored.missing, []);
});

test('reports missing tags', () => {
  const { tokens } = protectTags('<i>hello</i>');
  const restored = restoreTags('สวัสดี', tokens);
  assert.equal(restored.missing.length, 2);
});
