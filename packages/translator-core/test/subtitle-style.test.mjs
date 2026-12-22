import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  anchorSourcePosition,
  applySubtitleStylePreset,
  assignInitialCueTracks,
  assColor,
  buildAss,
  defaultCuePosition,
  defaultSubtitleStyle,
  escapeAssText,
  formatAssTime,
  hydrateCuePlacement,
  isSubtitleStylePresetActive,
  normalizeCueLayer,
  normalizeCuePosition,
  normalizeSubtitleStyle,
} from '../src/subtitle-style.mjs';

test('defaults keep the language font and legacy preset geometry', () => {
  const zh = defaultSubtitleStyle('zh', 'landscape');
  assert.equal(zh.fontFamily, 'Microsoft YaHei');
  assert.equal(zh.fontSize, 20);
  assert.equal(zh.bold, false);
  assert.equal(zh.color, '#FFFFFF');
  assert.equal(zh.positionX, 50);
  assert.equal(zh.positionY, 91.7);
  assert.equal(isSubtitleStylePresetActive(zh, 'classic'), true);

  const th = defaultSubtitleStyle('th', 'vertical');
  assert.equal(th.fontFamily, 'Leelawadee UI');
  assert.equal(th.fontSize, 30);
  assert.equal(th.positionY, 66.7);
});

test('style values are normalized and clamped before persistence or export', () => {
  const style = normalizeSubtitleStyle({
    fontFamily: '  My, Font\nX  ',
    fontSize: '999',
    bold: 'yes',
    italic: true,
    underline: 1,
    color: 'red',
    letterSpacing: -100,
    outlineWidth: 99,
    shadow: -5,
    positionX: 150,
    positionY: -3,
  }, { lang: 'en' });
  assert.equal(style.fontFamily, 'My Font X');
  assert.equal(style.fontSize, 120);
  assert.equal(style.bold, false);
  assert.equal(style.italic, true);
  assert.equal(style.underline, false);
  assert.equal(style.color, '#FFFFFF');
  assert.equal(style.letterSpacing, -5);
  assert.equal(style.outlineWidth, 10);
  assert.equal(style.shadow, 0);
  assert.equal(style.positionX, 100);
  assert.equal(style.positionY, 0);
});

test('presets replace typography while keeping the chosen font and position', () => {
  const start = {
    ...defaultSubtitleStyle('zh', 'landscape'),
    fontFamily: 'DengXian',
    positionX: 23.5,
    positionY: 42.5,
  };
  const preset = applySubtitleStylePreset(start, 'mint');
  assert.equal(preset.fontFamily, 'DengXian');
  assert.equal(preset.positionX, 23.5);
  assert.equal(preset.positionY, 42.5);
  assert.equal(preset.color, '#5EEAD4');
  assert.equal(preset.bold, true);
  assert.equal(isSubtitleStylePresetActive(preset, 'mint'), true);
  assert.equal(isSubtitleStylePresetActive({ ...preset, bold: false }, 'mint'), false);
  assert.deepEqual(applySubtitleStylePreset(start, 'missing'), normalizeSubtitleStyle(start));
});

test('ASS colors and timestamps use the on-disk ASS representation', () => {
  assert.equal(assColor('#FF8000'), '&H000080FF');
  assert.equal(assColor('#ff8000', 64), '&H400080FF');
  assert.equal(formatAssTime(123456), '0:02:03.46');
  assert.equal(formatAssTime(-20), '0:00:00.00');
});

test('ASS text keeps literal text while protecting braces and control sequences', () => {
  assert.equal(
    escapeAssText('A {x} \\ ok\nnext'),
    'A \\{x\\} \\ ok\\Nnext',
  );
  assert.equal(
    escapeAssText('keep \\N literal'),
    'keep \\\u200BN literal',
  );
});

test('buildAss writes global typography, explicit position and ordered events', () => {
  const style = {
    fontFamily: 'Microsoft YaHei',
    fontSize: 26,
    bold: true,
    italic: false,
    underline: true,
    color: '#5EEAD4',
    letterSpacing: 1.5,
    outlineWidth: 1.5,
    shadow: 1,
    positionX: 36,
    positionY: 28,
  };
  const ass = buildAss([
    { id: 'late', startMs: 9000, endMs: 10000, targetText: 'later' },
    { id: 'first', startMs: 300, endMs: 7000, targetText: '第一行\n第二行' },
    { id: 'empty', startMs: 7000, endMs: 8000, targetText: '   ' },
  ], style);
  assert.match(ass, /PlayResX: 384\nPlayResY: 288/);
  assert.match(ass, /Style: Default,Microsoft YaHei,26,&H00D4EA5E,&H00D4EA5E,&H00000000,&H40000000,-1,0,-1,0,100,100,1\.5,0,1,1\.5,1,5,0,0,0,1/);
  assert.ok(ass.includes('Dialogue: 0,0:00:00.30,0:00:07.00,Default,,0,0,0,,{\\an5\\pos(138.24,80.64)}第一行\\N第二行'));
  assert.ok(ass.indexOf('第一行') < ass.indexOf('later'));
  assert.ok(!ass.includes('Dialogue: 0,0:00:07.00'));
});

test('per-cue positions, source anchoring, hydration and multi-layer ASS events', () => {
  const style = normalizeSubtitleStyle({
    showSourceSubtitle: true,
    positionX: 30,
    positionY: 40,
    sourceStyle: { positionX: 20, positionY: 25 },
  }, { lang: 'zh', preset: 'landscape' });
  const first = hydrateCuePlacement({
    id: 'a', startMs: 0, endMs: 3000, sourceText: 'srcA', targetText: 'A',
    position: { x: 78, y: 22, sourceX: 70, sourceY: 12 }, layer: 0,
  }, style);
  const second = hydrateCuePlacement({
    id: 'b', startMs: 1000, endMs: 3000, sourceText: 'srcB', targetText: 'B', layer: 1,
  }, style);
  assert.deepEqual(first.position, { x: 78, y: 22, sourceX: 70, sourceY: 12 });
  assert.deepEqual(second.position, defaultCuePosition(style));
  assert.equal(second.layer, 1);
  assert.deepEqual(normalizeCuePosition({ x: 140, y: -5, sourceX: 'x', sourceY: 99.5 }), {
    x: 100, y: 0, sourceX: 100, sourceY: 99.5,
  });
  assert.equal(normalizeCueLayer(1400), 2);
  assert.equal(normalizeCueLayer(-1400), 1);
  assert.equal(normalizeCueLayer(3), 0);
  assert.equal(normalizeCueLayer(-1), 2);
  assert.equal(normalizeCueLayer('bad'), 0);
  assert.deepEqual(anchorSourcePosition(first.position), { x: 78, y: 22, sourceX: 78, sourceY: 11 });

  const ass = buildAss([first, second], style);
  assert.ok(ass.includes('Dialogue: 0,0:00:00.00,0:00:03.00,Source,,0,0,0,,{\\an5\\pos(268.80,34.56)}srcA'));
  assert.ok(ass.includes('Dialogue: 0,0:00:00.00,0:00:03.00,Default,,0,0,0,,{\\an5\\pos(299.52,63.36)}A'));
  assert.ok(ass.includes('Dialogue: 1,0:00:01.00,0:00:03.00,Source,,0,0,0,,{\\an5\\pos(76.80,72.00)}srcB'));
  assert.ok(ass.includes('Dialogue: 1,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an5\\pos(115.20,115.20)}B'));

  // The three explicit layers map directly to ASS layers 0/1/2 (higher on top).
  const layered = buildAss([
    { id: 'c', startMs: 0, endMs: 1000, targetText: 'HIGH', layer: 2 },
    { id: 'a', startMs: 0, endMs: 1000, targetText: 'LOW', layer: 0 },
    { id: 'b', startMs: 0, endMs: 1000, targetText: 'MID', layer: 1 },
  ], style);
  assert.match(layered, /Dialogue: 0,[^\n]+LOW/);
  assert.match(layered, /Dialogue: 1,[^\n]+MID/);
  assert.match(layered, /Dialogue: 2,[^\n]+HIGH/);
});

test('initial track migration spreads overlapping cues over three tracks and stays deterministic', () => {
  const cues = [
    { id: 'a', startMs: 0, endMs: 2000, layer: 0 },
    { id: 'b', startMs: 500, endMs: 1500, layer: 0 },
    { id: 'c', startMs: 1000, endMs: 3000, layer: 0 },
    { id: 'd', startMs: 4000, endMs: 5000, layer: 0 },
  ];
  assert.deepEqual(assignInitialCueTracks(cues), [0, 1, 2, 0]);
  assert.deepEqual(assignInitialCueTracks([...cues].reverse()), [0, 2, 1, 0]);
});
