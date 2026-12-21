import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJob } from '../src/job.mjs';
import { probe } from '../src/ffmpeg.mjs';
import { parseSrt, serializeSrt } from '../src/srt.mjs';
import {
  normalizeSubtitleStyle,
  setSourceSubtitleAbove,
} from '../src/subtitle-style.mjs';
import {
  createTranslationDraft,
  saveTranslationDraft,
} from '../src/translation-store.mjs';

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

test('hard-subtitle export burns the source slot only while it is enabled', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-source-export-'));
  try {
    const input = fixture('asr-en.mp4');
    const durationMs = Math.round((await probe(input)).duration * 1000);
    const base = normalizeSubtitleStyle({
      fontFamily: 'Microsoft YaHei',
      fontSize: 24,
      bold: true,
      color: '#5EEAD4',
      positionX: 50,
      positionY: 85,
    }, { lang: 'zh', preset: 'landscape' });
    const enabled = normalizeSubtitleStyle({
      ...setSourceSubtitleAbove(base, true),
      sourceStyle: {
        fontFamily: 'Arial',
        fontSize: 16,
        bold: false,
        italic: true,
        color: '#FDE68A',
        positionX: 27,
        positionY: 60,
      },
    }, { lang: 'zh', preset: 'landscape' });
    const cues = [
      { id: 's1', startMs: 500, endMs: 2000, sourceText: 'Hello from the source', targetText: '来自译文的文字' },
      { id: 's2', startMs: 2300, endMs: 4200, sourceText: 'Second source line', targetText: '第二行译文' },
    ];
    createTranslationDraft(dir, {
      jobId: 'source-export-check',
      input,
      sourceLang: 'en',
      targetLang: 'zh',
      subtitleSource: 'asr',
      durationMs,
      cues,
      style: enabled,
      options: { burnMode: 'hard', encoder: 'cpu', stylePreset: 'landscape', bilingual: true },
    });
    const prepared = {
      schemaVersion: 1,
      jobId: 'source-export-check',
      createdAt: new Date().toISOString(),
      input,
      outRoot: dir,
      options: {
        input,
        outRoot: dir,
        burnMode: 'hard',
        encoder: 'cpu',
        stylePreset: 'landscape',
        bilingual: true,
        keepAlive: '2h',
      },
      sourceLang: 'en',
      targetLang: 'zh',
      subtitleSource: 'asr',
      durationMs,
      previewFile: input,
      reviewMode: 'off',
      requestedReview: 'off',
      keepAlive: '2h',
      draftProfile: { id: 'test', model: 'test-model', label: 'Test model' },
      reviewProfile: null,
      reviewPolicy: null,
      asr: null,
      glossary: [],
      warnings: [],
      timings: {},
      elapsedMs: 0,
    };
    fs.writeFileSync(path.join(dir, 'work', 'prepared.json'), JSON.stringify(prepared, null, 2), 'utf8');

    const result = await exportJob(dir);
    const assPath = path.join(dir, 'work', 'translated.styled.ass');
    const hardPath = path.join(dir, 'export', '02_translated_hardsub.mp4');
    const srtPath = path.join(dir, 'export', '04_translated.srt');
    const configPath = path.join(dir, 'export', '00_翻译配置.md');
    const ass = fs.readFileSync(assPath, 'utf8');
    assert.equal((ass.match(/^Style: /gm) ?? []).length, 2);
    assert.match(ass, /^Style: Default,Microsoft YaHei,24,/m);
    assert.match(ass, /^Style: Source,Arial,16,/m);
    assert.equal((ass.match(/^Dialogue: /gm) ?? []).length, 4);
    assert.ok(ass.includes('Dialogue: 0,0:00:00.50,0:00:02.00,Source,,0,0,0,,{\\an5\\pos(103.68,172.80)}Hello from the source'));
    assert.ok(ass.includes('Dialogue: 0,0:00:00.50,0:00:02.00,Default,,0,0,0,,{\\an5\\pos(192.00,244.80)}来自译文的文字'));
    assert.ok(ass.indexOf('Hello from the source') < ass.indexOf('来自译文的文字'));
    assert.ok(ass.includes('Second source line') && ass.includes('第二行译文'));

    const srt = fs.readFileSync(srtPath, 'utf8');
    assert.equal(srt, serializeSrt(cues, { bilingual: false }));
    assert.deepEqual(parseSrt(srt).map((cue) => cue.text), ['来自译文的文字', '第二行译文']);
    assert.ok(fs.existsSync(path.join(dir, 'export', '05_bilingual.srt')));
    assert.equal(result.manifest.artifacts.some((artifact) => artifact.kind === 'translated_hardsub_video'), true);
    const video = await probe(hardPath);
    assert.ok(video.duration > 5);
    assert.ok(fs.statSync(hardPath).size > 1000);
    const config = fs.readFileSync(configPath, 'utf8');
    assert.ok(config.includes('原文副字幕 Arial 16'));
    assert.ok(config.includes('位置 27% / 60%'));
    assert.ok(config.includes('位置 50% / 85%'));
    assert.equal(result.manifest.style.showSourceSubtitle, true);
    assert.equal(result.manifest.style.sourceStyle.fontSize, 16);

    saveTranslationDraft(dir, cues, setSourceSubtitleAbove(enabled, false));
    const off = await exportJob(dir);
    const assOff = fs.readFileSync(assPath, 'utf8');
    assert.equal((assOff.match(/^Style: /gm) ?? []).length, 1);
    assert.equal((assOff.match(/^Dialogue: /gm) ?? []).length, 2);
    assert.ok(!assOff.includes('Style: Source'));
    assert.ok(!assOff.includes('Hello from the source'));
    assert.ok(assOff.includes('来自译文的文字'));
    assert.equal(fs.readFileSync(srtPath, 'utf8'), srt);
    assert.equal(off.manifest.style.showSourceSubtitle, false);
    assert.equal(off.manifest.style.sourceStyle.positionX, 27);
    assert.ok(!fs.readFileSync(configPath, 'utf8').includes('原文副字幕 '));
    assert.ok((await probe(hardPath)).duration > 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
