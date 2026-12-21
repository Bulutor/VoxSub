import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJob } from '../src/job.mjs';
import {
  createTranslationDraft,
  readTranslationDraft,
  saveTranslationDraft,
} from '../src/translation-store.mjs';
import { normalizeSubtitleStyle } from '../src/subtitle-style.mjs';
import { parseSrt } from '../src/srt.mjs';
import { probe } from '../src/ffmpeg.mjs';
import {
  DEFAULT_EXPORT_ARTIFACT_KEYS,
  normalizeExportSelection,
} from '../src/export-options.mjs';

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

test('export selection defaults to the translated video and only keeps known keys', () => {
  assert.deepEqual([...DEFAULT_EXPORT_ARTIFACT_KEYS], ['translated_video']);
  assert.deepEqual(normalizeExportSelection(undefined), ['translated_video']);
  assert.deepEqual(
    normalizeExportSelection(['bilingual_srt', 'unknown', 'translated_video', 'bilingual_srt']),
    ['translated_video', 'bilingual_srt'],
  );
  assert.deepEqual(normalizeExportSelection([]), []);
});

test('explicit selection generates only chosen artifacts, bilingual video, and new cues in bilingual SRT', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-selection-export-'));
  try {
    const input = fixture('asr-en.mp4');
    const durationMs = Math.round((await probe(input)).duration * 1000);
    const style = normalizeSubtitleStyle({
      fontFamily: 'Microsoft YaHei',
      fontSize: 24,
      showSourceSubtitle: false,
    }, { lang: 'zh', preset: 'landscape' });
    const cues = [
      { id: 's1', startMs: 300, endMs: 1800, sourceText: 'Hello', targetText: '你好，世界', draftText: '你好，世界', flags: [] },
      { id: 's2', startMs: 2300, endMs: 4200, sourceText: 'Selection test', targetText: '产物选择测试', draftText: '产物选择测试', flags: [] },
    ];
    createTranslationDraft(dir, {
      jobId: 'selection-export-check',
      input,
      sourceLang: 'en',
      targetLang: 'zh',
      subtitleSource: 'asr',
      durationMs,
      cues,
      style,
      options: { burnMode: 'hard', encoder: 'cpu', stylePreset: 'landscape', bilingual: false },
    });
    const prepared = {
      schemaVersion: 1,
      jobId: 'selection-export-check',
      createdAt: new Date().toISOString(),
      input,
      outRoot: dir,
      options: {
        input,
        outRoot: dir,
        burnMode: 'hard',
        encoder: 'cpu',
        stylePreset: 'landscape',
        bilingual: false,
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

    await assert.rejects(() => exportJob(dir, { artifacts: [] }), /至少选择一种/);

    const videoOnly = await exportJob(dir, { artifacts: ['bilingual_video'] });
    assert.deepEqual(
      videoOnly.manifest.artifacts.map((item) => item.kind),
      ['job_config', 'bilingual_hardsub_video'],
    );
    const exportDir = path.join(dir, 'export');
    assert.ok(fs.existsSync(path.join(exportDir, '06_bilingual_hardsub.mp4')));
    for (const absent of ['01_original_with_subs.mp4', '02_translated_hardsub.mp4', '03_original.srt', '04_translated.srt', '05_bilingual.srt']) {
      assert.equal(fs.existsSync(path.join(exportDir, absent)), false, `${absent} must not be generated for this selection`);
    }
    const ass = fs.readFileSync(path.join(dir, 'work', 'bilingual.styled.ass'), 'utf8');
    assert.match(ass, /^Style: Default,/m);
    assert.match(ass, /^Style: Source,/m);
    assert.equal((ass.match(/^Dialogue: /gm) ?? []).length, 4);
    assert.ok(ass.includes('Hello') && ass.includes('你好，世界'));
    assert.ok(ass.includes('Selection test') && ass.includes('产物选择测试'));
    const video = await probe(path.join(exportDir, '06_bilingual_hardsub.mp4'));
    assert.ok(video.duration > 5);
    assert.ok(fs.statSync(path.join(exportDir, '06_bilingual_hardsub.mp4')).size > 1000);

    const doc = readTranslationDraft(dir);
    saveTranslationDraft(dir, [
      ...doc.cues,
      {
        id: 'new-cue',
        startMs: 5000,
        endMs: 6000,
        sourceText: 'Brand new subtitle',
        targetText: '新加的字幕',
        draftText: '',
        flags: [],
        reviewed: false,
        edited: true,
        fallback: false,
      },
    ]);
    const srtOnly = await exportJob(dir, { artifacts: ['bilingual_srt'] });
    assert.deepEqual(
      srtOnly.manifest.artifacts.map((item) => item.kind),
      ['job_config', 'bilingual_subtitle'],
    );
    const bilingual = fs.readFileSync(path.join(exportDir, '05_bilingual.srt'), 'utf8');
    assert.ok(bilingual.includes('Brand new subtitle\n新加的字幕'));
    assert.ok(bilingual.includes('Hello\n你好，世界'));
    assert.equal(parseSrt(bilingual).length, 3);
    assert.equal(fs.existsSync(path.join(exportDir, '04_translated.srt')), false);
    assert.equal(fs.existsSync(path.join(exportDir, '06_bilingual_hardsub.mp4')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
