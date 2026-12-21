import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SUBTITLE_SOURCE_ABOVE_GAP,
  applySubtitleSlotPreset,
  buildAss,
  defaultSubtitleStyle,
  normalizeSubtitleStyle,
  setSourceSubtitleAbove,
} from '../src/subtitle-style.mjs';
import {
  createTranslationDraft,
  readTranslationDraft,
  saveTranslationDraft,
} from '../src/translation-store.mjs';

const cue = (id, startMs, endMs, sourceText, targetText) => ({
  id, startMs, endMs, sourceText, targetText,
});

test('the source slot defaults to the translation typography and sits one gap above it', () => {
  const style = defaultSubtitleStyle('zh', 'landscape');
  assert.equal(style.showSourceSubtitle, false);
  assert.equal(style.positionX, 50);
  assert.equal(style.positionY, 91.7);
  assert.equal(style.sourceStyle.positionX, 50);
  assert.equal(style.sourceStyle.positionY, 91.7 - SUBTITLE_SOURCE_ABOVE_GAP);
  assert.equal(style.sourceStyle.fontFamily, style.fontFamily);
  assert.equal(style.sourceStyle.fontSize, style.fontSize);
  assert.equal(style.sourceStyle.color, style.color);
  assert.equal(style.sourceStyle.outlineWidth, style.outlineWidth);

  const clamped = normalizeSubtitleStyle({
    positionX: 30,
    positionY: 5,
    sourceStyle: {
      fontSize: '999',
      bold: 'yes',
      color: 'red',
      positionX: -4,
      positionY: 150,
      letterSpacing: 99,
    },
  });
  assert.equal(clamped.sourceStyle.fontSize, 120);
  assert.equal(clamped.sourceStyle.bold, false);
  assert.equal(clamped.sourceStyle.color, '#FFFFFF');
  assert.equal(clamped.sourceStyle.positionX, 0);
  assert.equal(clamped.sourceStyle.positionY, 100);
  assert.equal(clamped.sourceStyle.letterSpacing, 20);
  assert.equal(clamped.sourceStyle.positionY <= 100, true);
});

test('enabling re-anchors the source above the translation, and both slots stay editable independently', () => {
  const start = defaultSubtitleStyle('en', 'landscape');
  const enabled = setSourceSubtitleAbove(start, true);
  assert.equal(enabled.showSourceSubtitle, true);
  assert.equal(enabled.sourceStyle.positionX, 50);
  assert.equal(enabled.sourceStyle.positionY, 80.7);

  const custom = {
    ...enabled,
    positionX: 28,
    positionY: 46,
    color: '#FDE68A',
    sourceStyle: { ...enabled.sourceStyle, positionX: 62, positionY: 31, color: '#7DD3FC', fontSize: 17 },
  };
  const mintOnSource = applySubtitleSlotPreset(custom, 'source', 'mint');
  assert.equal(mintOnSource.sourceStyle.color, '#5EEAD4');
  assert.equal(mintOnSource.sourceStyle.bold, true);
  assert.equal(mintOnSource.sourceStyle.positionX, 62);
  assert.equal(mintOnSource.sourceStyle.positionY, 31);
  assert.equal(mintOnSource.positionX, 28);
  assert.equal(mintOnSource.positionY, 46);
  assert.equal(mintOnSource.color, '#FDE68A');
  assert.equal(mintOnSource.fontSize, custom.fontSize);

  const warmOnTarget = applySubtitleSlotPreset(mintOnSource, 'target', 'warm');
  assert.equal(warmOnTarget.color, '#FDE68A');
  assert.equal(warmOnTarget.bold, true);
  assert.equal(warmOnTarget.positionX, 28);
  assert.equal(warmOnTarget.positionY, 46);
  assert.equal(warmOnTarget.sourceStyle.color, '#5EEAD4');
  assert.equal(warmOnTarget.sourceStyle.positionX, 62);
  assert.equal(warmOnTarget.sourceStyle.positionY, 31);

  const hidden = setSourceSubtitleAbove({ ...custom, positionY: 50 }, false);
  assert.equal(hidden.showSourceSubtitle, false);
  assert.equal(hidden.sourceStyle.color, '#7DD3FC');
  assert.equal(hidden.sourceStyle.positionX, 62);
  const reEnabled = setSourceSubtitleAbove({ ...hidden, positionX: 30, positionY: 50 }, true);
  assert.equal(reEnabled.showSourceSubtitle, true);
  assert.equal(reEnabled.sourceStyle.positionX, 30);
  assert.equal(reEnabled.sourceStyle.positionY, 39);
  // Turning it off and on again keeps custom typography, only the anchor moves.
  assert.equal(reEnabled.sourceStyle.color, '#7DD3FC');
  assert.equal(reEnabled.sourceStyle.fontSize, 17);
});

test('ASS export emits a separate Source style only while the toggle is on', () => {
  const base = { ...defaultSubtitleStyle('zh', 'landscape'), fontSize: 24, bold: true, positionX: 40, positionY: 70 };
  const enabled = setSourceSubtitleAbove(base, true);
  const withSource = {
    ...enabled,
    sourceStyle: {
      ...enabled.sourceStyle,
      fontSize: 16,
      bold: false,
      italic: true,
      color: '#FDE68A',
      outlineWidth: 2,
      positionX: 25,
      positionY: 33,
    },
  };
  const cues = [
    cue('second', 4000, 5000, 'Second source', 'Second target'),
    cue('first', 1000, 2000, '原文 {x}\n第二行', '译文一'),
    cue('empty-target', 2000, 3000, 'Source only', '   '),
    cue('empty-source', 3000, 4000, '  ', 'Target only'),
  ];
  const ass = buildAss(cues, withSource);
  assert.match(ass, /PlayResX: 384\nPlayResY: 288/);
  assert.match(ass, /Style: Default,Microsoft YaHei,24,&H00FFFFFF,&H00FFFFFF,&H00000000,&H40000000,-1,0,0,0,100,100,0,0,1,1,0,5,0,0,0,1/);
  assert.match(ass, /Style: Source,Microsoft YaHei,16,&H008AE6FD,&H008AE6FD,&H00000000,&H40000000,0,-1,0,0,100,100,0,0,1,2,0,5,0,0,0,1/);
  assert.equal((ass.match(/^Style: /gm) ?? []).length, 2);
  assert.equal((ass.match(/^Dialogue: /gm) ?? []).length, 6);
  assert.ok(ass.includes('Dialogue: 0,0:00:01.00,0:00:02.00,Source,,0,0,0,,{\\an5\\pos(96.00,95.04)}原文 \\{x\\}\\N第二行'));
  assert.ok(ass.includes('Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an5\\pos(153.60,201.60)}译文一'));
  assert.ok(ass.indexOf('原文 \\{x\\}') < ass.indexOf('译文一'));
  assert.ok(ass.includes('Dialogue: 0,0:00:02.00,0:00:03.00,Source,,0,0,0,,{\\an5\\pos(96.00,95.04)}Source only'));
  assert.ok(ass.includes('Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,{\\an5\\pos(153.60,201.60)}Target only'));
  assert.ok(!ass.includes('Dialogue: 0,0:00:03.00,0:00:04.00,Source'));
  assert.ok(ass.indexOf('Source only') < ass.indexOf('Second source'));

  const disabled = buildAss(cues, setSourceSubtitleAbove(withSource, false));
  assert.equal((disabled.match(/^Style: /gm) ?? []).length, 1);
  assert.ok(!disabled.includes('Style: Source'));
  assert.ok(!disabled.includes('Source only'));
  assert.ok(!disabled.includes('原文 \\{x\\}'));
  assert.ok(disabled.includes('译文一'));
  assert.ok(disabled.includes('Second target'));
});

test('the source toggle and source style survive draft save and reload', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-bilingual-'));
  try {
    const base = defaultSubtitleStyle('zh', 'landscape');
    const style = applySubtitleSlotPreset(setSourceSubtitleAbove(base, true), 'source', 'sunset');
    createTranslationDraft(dir, {
      jobId: 'source-style-check',
      input: 'in.mp4',
      sourceLang: 'en',
      targetLang: 'zh',
      subtitleSource: 'asr',
      durationMs: 5000,
      style,
      cues: [cue('a', 0, 1000, 'Hello', '你好')],
    });
    const doc = readTranslationDraft(dir);
    assert.equal(doc.style.showSourceSubtitle, true);
    assert.equal(doc.style.sourceStyle.color, '#FDBA74');
    assert.equal(doc.style.sourceStyle.positionY, 80.7);
    assert.equal(doc.style.color, '#FFFFFF');

    const changed = {
      ...doc.style,
      sourceStyle: { ...doc.style.sourceStyle, positionX: 22, positionY: 33, fontSize: 15 },
      positionX: 71,
      positionY: 64,
    };
    saveTranslationDraft(dir, doc.cues, changed);
    const saved = readTranslationDraft(dir);
    assert.equal(saved.style.showSourceSubtitle, true);
    assert.equal(saved.style.sourceStyle.positionX, 22);
    assert.equal(saved.style.sourceStyle.positionY, 33);
    assert.equal(saved.style.sourceStyle.fontSize, 15);
    assert.equal(saved.style.positionX, 71);
    assert.equal(saved.style.positionY, 64);
    assert.equal(saved.style.color, '#FFFFFF');

    saveTranslationDraft(dir, saved.cues);
    const afterCueOnlySave = readTranslationDraft(dir);
    assert.deepEqual(afterCueOnlySave.style, saved.style);

    const legacy = JSON.parse(fs.readFileSync(path.join(dir, 'work', 'translation.json'), 'utf8'));
    delete legacy.style;
    fs.writeFileSync(path.join(dir, 'work', 'translation.json'), JSON.stringify(legacy), 'utf8');
    const migrated = readTranslationDraft(dir);
    assert.equal(migrated.style.showSourceSubtitle, false);
    assert.equal(migrated.style.sourceStyle.positionY, migrated.style.positionY - 11);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
