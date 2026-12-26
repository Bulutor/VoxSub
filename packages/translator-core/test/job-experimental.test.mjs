import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { muxSubtitle } from '../src/ffmpeg.mjs';
import { readPrepared } from '../src/translation-store.mjs';

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

async function startFakeOllama() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const url = String(req.url);
      requests.push({ url, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (url.includes('/api/chat')) {
        const user = body.messages?.[1]?.content ?? '';
        const ids = [...user.matchAll(/^(\d+)\.$/gm)].map((match) => Number(match[1]));
        const translations = (ids.length ? ids : [1]).map((id) => ({ id, text: '中文译文' }));
        res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify({ translations }) } }));
      } else {
        res.end(JSON.stringify({ response: 'Ready' }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// job.mjs reads OLLAMA_HOST at module load, so start the fake server first.
const fake = await startFakeOllama();
process.env.OLLAMA_HOST = fake.base;
const { prepareJob, exportJob } = await import('../src/job.mjs');
after(() => fake.close());

async function makeEmbeddedVideo(dir, name, language, srtBody) {
  const srt = path.join(dir, `${name}.srt`);
  const video = path.join(dir, `${name}.mp4`);
  fs.writeFileSync(srt, srtBody, 'utf8');
  await muxSubtitle({ video: fixture('asr-en.mp4'), subtitle: srt, out: video, language });
  return video;
}

test('prepareJob accepts an experimental source language and skips auto review with warnings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-es-job-'));
  try {
    const input = await makeEmbeddedVideo(
      dir,
      'es',
      'spa',
      '1\n00:00:00,500 --> 00:00:02,000\nHola, ¿qué tal?\n\n2\n00:00:02,500 --> 00:00:04,500\nMuy bien, gracias.\n',
    );
    const result = await prepareJob({
      input,
      sourceLang: 'es',
      targetLang: 'zh',
      outRoot: path.join(dir, 'out'),
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      stylePreset: 'landscape',
      burnMode: 'soft',
    });
    assert.equal(result.pending, true);
    assert.equal(result.sourceLang, 'es');
    assert.equal(result.targetLang, 'zh');
    assert.equal(result.experimental, true);
    assert.ok(result.warnings.some((warning) => warning.includes('实验性源语言')));
    assert.ok(result.warnings.some((warning) => warning.includes('已跳过自动复核')));

    const prepared = readPrepared(result.jobDir);
    assert.equal(prepared.experimental, true);
    assert.equal(prepared.reviewProfile, null);
    assert.equal(prepared.translationSummary.reviewPolicy.enabled, false);
    assert.ok(prepared.warnings.some((warning) => warning.includes('实验性源语言')));

    const exported = await exportJob(result.jobDir, { artifacts: ['translated_srt'] });
    assert.equal(exported.experimental, true);
    assert.equal(exported.sourceLang, 'es');
    assert.equal(exported.manifest.experimental, true);
    assert.equal(exported.manifest.sourceLang, 'es');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the verified path keeps its original review routing and is not marked experimental', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-en-job-'));
  try {
    const input = await makeEmbeddedVideo(
      dir,
      'en',
      'eng',
      '1\n00:00:00,500 --> 00:00:02,000\nHello, how are you?\n\n2\n00:00:02,500 --> 00:00:04,500\nI am fine, thank you.\n',
    );
    const result = await prepareJob({
      input,
      sourceLang: 'en',
      targetLang: 'zh',
      outRoot: path.join(dir, 'out'),
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      stylePreset: 'landscape',
      burnMode: 'soft',
    });
    assert.equal(result.pending, true);
    assert.equal(result.experimental, false);
    assert.ok(!result.warnings.some((warning) => warning.includes('实验性源语言')));

    const prepared = readPrepared(result.jobDir);
    assert.equal(prepared.experimental, false);
    assert.equal(prepared.reviewProfile?.id, 'hy-mt-7b');
    assert.equal(prepared.translationSummary.reviewPolicy.enabled, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown source language is still rejected before translation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-badlang-job-'));
  try {
    const input = await makeEmbeddedVideo(
      dir,
      'bad',
      'und',
      '1\n00:00:00,500 --> 00:00:02,000\nSome text that is not a language code.\n',
    );
    await assert.rejects(
      prepareJob({
        input,
        sourceLang: 'not-a-language',
        targetLang: 'zh',
        outRoot: path.join(dir, 'out'),
        reviewMode: 'off',
        draftModel: 'qwen3.5-4b',
      }),
      /unsupported source language: not-a-language/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('explicit source tags normalize before subtitle-track matching and ASR validation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-pt-job-'));
  try {
    const input = await makeEmbeddedVideo(
      dir,
      'pt',
      'por',
      '1\n00:00:00,500 --> 00:00:02,000\nOlá, tudo bem?\n\n2\n00:00:02,500 --> 00:00:04,500\nMuito bem, obrigado.\n',
    );
    const result = await prepareJob({
      input,
      sourceLang: 'PT-BR',
      targetLang: 'ZH',
      outRoot: path.join(dir, 'out'),
      reviewMode: 'flagged',
      reviewModel: 'auto',
      draftModel: 'qwen3.5-4b',
      stylePreset: 'landscape',
      burnMode: 'soft',
    });
    assert.equal(result.pending, true);
    assert.equal(result.sourceLang, 'pt');
    assert.equal(result.targetLang, 'zh');
    assert.equal(result.experimental, true);
    assert.ok(result.warnings.some((warning) => warning.includes('葡萄牙语')));
    assert.ok(result.warnings.some((warning) => warning.includes('已跳过自动复核')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
