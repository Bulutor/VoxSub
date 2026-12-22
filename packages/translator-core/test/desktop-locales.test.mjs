import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const LOCALES = ['zh', 'en', 'th'];

function readLocale(locale) {
  return fs.readFileSync(
    new URL(`../../../apps/desktop/src/renderer/locales/${locale}.json`, import.meta.url),
    'utf8',
  );
}

function topLevelNames(raw) {
  return [...raw.matchAll(/^  "([^"]+)":/gm)].map((match) => match[1]);
}

function leafPaths(value, prefix = '') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [prefix];
  return Object.keys(value)
    .flatMap((key) => leafPaths(value[key], prefix ? `${prefix}.${key}` : key))
    .sort();
}

test('locale files have no duplicate top-level keys and keep the original review labels', () => {
  for (const locale of LOCALES) {
    const raw = readLocale(locale);
    const names = topLevelNames(raw);
    const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
    assert.deepEqual(duplicates, [], `${locale}: duplicate top-level keys`);

    const json = JSON.parse(raw);
    assert.deepEqual(Object.keys(json.review).sort(), ['all', 'flagged', 'off']);
    for (const value of Object.values(json.review)) {
      assert.equal(typeof value, 'string');
      assert.ok(value.trim().length > 0);
      assert.ok(!value.includes('review.'), `${locale}: review mode shows a raw key`);
    }
    assert.ok(json.aiReview.open.includes('AI chat'));
    assert.equal(typeof json.aiReview.errors.source, 'string');
  }
});

test('the review-mode and AI chat review namespaces have matching keys in all three locales', () => {
  const shapes = LOCALES.map((locale) => {
    const json = JSON.parse(readLocale(locale));
    return {
      review: leafPaths(json.review),
      aiReview: leafPaths(json.aiReview),
      glossary: leafPaths(json.glossary),
      subtitleStyle: leafPaths(json.subtitleStyle),
      shortcuts: leafPaths(json.shortcuts),
    };
  });
  for (const shape of shapes.slice(1)) assert.deepEqual(shape, shapes[0]);
});

test('new timeline and subtitle-style labels exist in every locale', () => {
  const requiredEditor = [
    'gapBefore', 'gapAfter', 'timelineKeyHint', 'timeOverlap', 'timeTooShort', 'sourceContext',
    'layerAllTracksBusy', 'mergeNoSameTrack',
    'resizeColumns', 'resizeColumnsHint', 'resizeTimeline', 'resizeTimelineHint',
    'playbackRate', 'playbackRateHint', 'seekStep', 'seekStepHint', 'shortcutHint',
    'lockPlayheadHint', 'unlockPlayheadHint',
    'layerUp', 'layerDown', 'centerFollowLabel', 'centerFollowHint', 'noRoomForCue',
    'trackNumber',
    'exportSelectHint', 'exportMetadata', 'exportConfigFile', 'exportManifestFile',
    'exportSelectable', 'exportCancel',
  ];
  const requiredStyle = [
    'slotLabel', 'slotSource', 'slotTarget', 'sourceAbove', 'sourceAboveHint', 'enableSourceFirst',
    'applyPositionToAll', 'appliedToAllNotice',
  ];
  for (const locale of LOCALES) {
    const json = JSON.parse(readLocale(locale));
    for (const key of requiredEditor) {
      assert.equal(typeof json.editor[key], 'string', `${locale}: editor.${key}`);
      assert.ok(json.editor[key].trim().length > 0, `${locale}: editor.${key} is empty`);
    }
    for (const key of requiredStyle) {
      assert.equal(typeof json.subtitleStyle[key], 'string', `${locale}: subtitleStyle.${key}`);
      assert.ok(json.subtitleStyle[key].trim().length > 0, `${locale}: subtitleStyle.${key} is empty`);
    }
    assert.ok(json.subtitleStyle.scope.includes('{{slot}}'), `${locale}: scope must name the active slot`);
    assert.ok(json.subtitleStyle.positionHint.includes('{{slot}}'), `${locale}: position hint must name the active slot`);
    assert.ok(json.editor.timelineKeyHint.includes('Ctrl+Shift'), `${locale}: timeline hint must mention the start-align shortcut`);
    assert.ok(json.editor.timelineKeyHint.includes('Ctrl+Alt'), `${locale}: timeline hint must mention the end-align shortcut`);
    assert.ok(json.editor.timelineKeyHint.includes('Ctrl+←/→'), `${locale}: timeline hint must show Ctrl+arrow for moving a cue`);
    assert.ok(json.editor.timelineKeyHint.includes('J'), `${locale}: timeline hint must mention the playhead pin key`);
    assert.ok(json.editor.timelineKeyHint.includes('K') && json.editor.timelineKeyHint.includes('G'), `${locale}: timeline hint must mention K center and G follow`);
    assert.ok(json.editor.trackNumber.includes('{{track}}') && json.editor.trackNumber.includes('{{count}}'), `${locale}: track number label must contain its placeholders`);
    for (const key of [
      'open', 'title', 'close', 'playback', 'timeline', 'position',
      'playPause', 'seek', 'centerOnce', 'centerFollow', 'pin',
      'cueMove', 'cueEnd', 'cueStart', 'cueAlignStart', 'cueAlignEnd',
      'rightClick', 'positionNudge', 'positionNudgeFast', 'dragPosition', 'footnote',
    ]) {
      assert.equal(typeof json.shortcuts[key], 'string', `${locale}: shortcuts.${key}`);
      assert.ok(json.shortcuts[key].trim().length > 0, `${locale}: shortcuts.${key} is empty`);
    }
    assert.equal(typeof json.artifact.bilingual_hardsub_video, 'string', `${locale}: bilingual video label`);
    assert.ok(json.artifact.bilingual_hardsub_video.trim().length > 0, `${locale}: bilingual video label is empty`);
    assert.notEqual(json.editor.lockPlayheadHint, json.editor.unlockPlayheadHint, `${locale}: pinned and released hints must differ`);
    assert.equal(Object.keys(json.subtitleStyle.presets).length, 9);
    assert.equal(Object.keys(json.subtitleStyle.positionPoints).length, 9);
  }
});

test('recommended dropdown options carry the localized recommendation marker', () => {
  const markers = {
    zh: /（[^）]*推荐[^）]*）/,
    en: /\([^)]*recommended[^)]*\)/i,
    th: /\([^)]*แนะนำ[^)]*\)/,
  };
  const recommended = {
    review: ['flagged'],
    burn: ['hard'],
    encoder: ['auto'],
    style: ['landscape'],
    device: ['auto'],
  };
  for (const locale of LOCALES) {
    const json = JSON.parse(readLocale(locale));
    assert.ok(markers[locale].test(json.model.recommendedTag), `${locale}: ASR recommended label`);
    for (const [group, picks] of Object.entries(recommended)) {
      for (const [key, label] of Object.entries(json[group])) {
        const marked = markers[locale].test(label);
        assert.equal(marked, picks.includes(key), `${locale}: ${group}.${key} = ${label}`);
      }
    }
  }
});
