import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJob } from '../src/job.mjs';
import { createTranslationDraft, readTranslationDraft } from '../src/translation-store.mjs';
import { normalizeSubtitleStyle } from '../src/subtitle-style.mjs';
import { parseSrt, serializeSrt } from '../src/srt.mjs';
import { probe } from '../src/ffmpeg.mjs';

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

test('export burns the saved hard-subtitle style and keeps intentional gaps only as timing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-style-export-'));
  try {
    const input = fixture('asr-en.mp4');
    const durationMs = Math.round((await probe(input)).duration * 1000);
    const style = normalizeSubtitleStyle({
      fontFamily: 'Microsoft YaHei',
      fontSize: 24,
      bold: true,
      italic: true,
      underline: true,
      color: '#5EEAD4',
      letterSpacing: 1.5,
      outlineWidth: 1.2,
      shadow: 0.8,
      positionX: 30,
      positionY: 27,
    }, { lang: 'zh', preset: 'landscape' });
    const cues = [
      { id: 's1', startMs: 300, endMs: 1800, sourceText: 'Hello', targetText: '你好，世界', draftText: '你好，世界', flags: [] },
      { id: 's2', startMs: 2300, endMs: 4200, sourceText: 'Subtitle style test', targetText: '字幕样式与留白测试', draftText: '字幕样式与留白测试', flags: [] },
    ];
    createTranslationDraft(dir, {
      jobId: 'style-export-check',
      input,
      sourceLang: 'en',
      targetLang: 'zh',
      subtitleSource: 'asr',
      durationMs,
      cues,
      style,
      options: { burnMode: 'hard', encoder: 'cpu', stylePreset: 'landscape', bilingual: true },
    });
    const prepared = {
      schemaVersion: 1,
      jobId: 'style-export-check',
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

    await exportJob(dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'export', 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.style, { preset: 'landscape', ...style });
    assert.deepEqual(readTranslationDraft(dir).style, style);
    const ass = fs.readFileSync(path.join(dir, 'work', 'translated.styled.ass'), 'utf8');
    assert.match(ass, /Style: Default,Microsoft YaHei,24,&H00D4EA5E,&H00D4EA5E,&H00000000,&H40000000,-1,-1,-1,0,100,100,1\.5,0,1,1\.2,0\.8,5,0,0,0,1/);
    assert.ok(ass.includes('Dialogue: 0,0:00:00.30,0:00:01.80,Default,,0,0,0,,{\\an5\\pos(115.20,77.76)}你好，世界'));
    assert.ok(ass.includes('Dialogue: 0,0:00:02.30,0:00:04.20,Default,,0,0,0,,{\\an5\\pos(115.20,77.76)}字幕样式与留白测试'));

    const srt = fs.readFileSync(path.join(dir, 'export', '04_translated.srt'), 'utf8');
    assert.equal(srt, serializeSrt(cues, { bilingual: false }));
    assert.deepEqual(parseSrt(srt).map((cue) => [cue.startMs, cue.endMs]), [[300, 1800], [2300, 4200]]);
    const config = fs.readFileSync(path.join(dir, 'export', '00_翻译配置.md'), 'utf8');
    assert.ok(config.includes('Microsoft YaHei 24'));
    assert.ok(config.includes('位置 30% / 27%'));
    const hard = await probe(path.join(dir, 'export', '02_translated_hardsub.mp4'));
    assert.ok(hard.duration > 5);
    assert.ok(fs.statSync(path.join(dir, 'export', '02_translated_hardsub.mp4')).size > 1000);

    // Soft subtitles intentionally keep the style-free SRT/mux path.
    prepared.options = { ...prepared.options, burnMode: 'soft' };
    fs.writeFileSync(path.join(dir, 'work', 'prepared.json'), JSON.stringify(prepared, null, 2), 'utf8');
    await exportJob(dir);
    const softManifest = JSON.parse(fs.readFileSync(path.join(dir, 'export', 'manifest.json'), 'utf8'));
    assert.equal(softManifest.style, null);
    assert.ok(fs.existsSync(path.join(dir, 'export', '02_translated_softsub.mkv')));
    assert.equal(fs.readFileSync(path.join(dir, 'export', '04_translated.srt'), 'utf8'), srt);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
