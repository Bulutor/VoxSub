import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGlossaryPlan,
  formatGlossaryTable,
  includesTerm,
  normalizeGlossaryEntries,
  parseGlossaryTable,
  replaceOldTermWithTarget,
} from '../../../apps/desktop/src/renderer/glossary.js';

const cues = [
  { id: 'c1', sourceText: 'The Masked Singer is back.', targetText: '《蒙面歌王》回归了。' },
  { id: 'c2', sourceText: 'I love The Masked Singer.', targetText: '我爱《蒙面歌手》。' },
  { id: 'c3', sourceText: 'The Masked Singer again?', targetText: '《蒙面歌王》和《蒙面歌手》' },
  { id: 'c4', sourceText: 'The Masked Singer final.', targetText: '终于揭晓了。' },
  { id: 'c5', sourceText: 'ช่างสวยงาม', targetText: '《蒙面歌手》不是术语' },
];

test('glossary table accepts user-entered original terms and unified translations', () => {
  assert.deepEqual(parseGlossaryTable([
    'The Masked Singer=蒙面歌王',
    '- หน้ากาก => 面具',
    '# comment',
    'no separator here',
    'empty=',
    'The Masked Singer=蒙面歌王',
    '',
  ].join('\n')), [
    { source: 'The Masked Singer', target: '蒙面歌王' },
    { source: 'หน้ากาก', target: '面具' },
  ]);
  assert.equal(parseGlossaryTable('a=1\nb=2\nc=3', 2).length, 2);
  assert.deepEqual(parseGlossaryTable(''), []);
  const original = normalizeGlossaryEntries([
    { source: ' หน้ากาก ', target: ' 面具 ' },
    { source: 'หน้ากาก', target: '面具' },
    { source: '', target: 'x' },
    { source: 'x', target: ' ' },
  ]);
  assert.deepEqual(original, [{ source: 'หน้ากาก', target: '面具' }]);
  assert.equal(formatGlossaryTable(original), 'หน้ากาก=面具');
  assert.deepEqual(parseGlossaryTable(formatGlossaryTable(original)), original);
});

test('the automatic old-wording replacement only changes a similar term rendering', () => {
  assert.equal(includesTerm('The Masked Singer', 'masked singer'), true);
  assert.equal(includesTerm('The Masked Singer', ''), false);

  assert.deepEqual(replaceOldTermWithTarget('我爱《蒙面歌手》。', '蒙面歌王'), {
    text: '我爱《蒙面歌王》。', changed: true, replacements: 1,
  });
  assert.deepEqual(replaceOldTermWithTarget('《蒙面歌王》和《蒙面歌手》', '蒙面歌王'), {
    text: '《蒙面歌王》和《蒙面歌王》', changed: true, replacements: 1,
  });
  assert.deepEqual(replaceOldTermWithTarget('《蒙面歌王》回归了。', '蒙面歌王'), {
    text: '《蒙面歌王》回归了。', changed: false, replacements: 0,
  });
  assert.deepEqual(replaceOldTermWithTarget('终于揭晓了。', '蒙面歌王'), {
    text: '终于揭晓了。', changed: false, replacements: 0,
  });
  assert.deepEqual(replaceOldTermWithTarget('方面不同', '面具'), {
    text: '方面不同', changed: false, replacements: 0,
  });
  assert.equal(replaceOldTermWithTarget('甲和甲', '甲').changed, false);
});

test('plan scans all cues by source term and previews old translation -> unified translation', () => {
  const glossary = [{ source: 'The Masked Singer', target: '蒙面歌王' }];
  const plan = buildGlossaryPlan(cues, glossary);
  assert.deepEqual(plan.map((entry) => ({
    total: entry.total,
    consistent: entry.consistent,
    replaceable: entry.replaceable,
    pending: entry.pending,
  })), [{ total: 4, consistent: 1, replaceable: 2, pending: 1 }]);
  const replaceable = plan[0].hits.filter((hit) => hit.status === 'replaceable');
  assert.deepEqual(replaceable.map((hit) => ({
    number: hit.number,
    before: hit.targetText,
    after: hit.proposed,
  })), [
    { number: 2, before: '我爱《蒙面歌手》。', after: '我爱《蒙面歌王》。' },
    { number: 3, before: '《蒙面歌王》和《蒙面歌手》', after: '《蒙面歌王》和《蒙面歌王》' },
  ]);
  assert.equal(plan[0].hits.some((hit) => hit.number === 5), false);
  assert.equal(plan[0].hits.find((hit) => hit.number === 4).status, 'pending');
});

test('applying the previewed replacements makes the cues consistent without touching other cues', () => {
  const glossary = [{ source: 'The Masked Singer', target: '蒙面歌王' }];
  const plan = buildGlossaryPlan(cues, glossary);
  const changes = new Map(plan[0].hits
    .filter((hit) => hit.status === 'replaceable')
    .map((hit) => [hit.id, hit.proposed]));
  const next = cues.map((cue) => (changes.has(cue.id) ? { ...cue, targetText: changes.get(cue.id) } : cue));
  const after = buildGlossaryPlan(next, glossary);
  assert.equal(after[0].consistent, 3);
  assert.equal(after[0].replaceable, 0);
  assert.equal(after[0].pending, 1);
  assert.deepEqual(next.filter((cue) => !changes.has(cue.id)), cues.filter((cue) => !changes.has(cue.id)));
});
