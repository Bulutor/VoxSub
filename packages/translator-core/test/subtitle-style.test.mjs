import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySubtitleStylePreset,
  assColor,
  buildAss,
  defaultSubtitleStyle,
  escapeAssText,
  formatAssTime,
  isSubtitleStylePresetActive,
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
