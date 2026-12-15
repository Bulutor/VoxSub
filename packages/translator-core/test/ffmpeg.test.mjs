import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probe, muxSubtitle, burnSubtitle, hasAudio, textSubtitleStreams, listEncoders, chooseVideoEncoder, videoEncoderArgs, runFfmpeg } from '../src/ffmpeg.mjs';

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

test('probes a video and detects audio', async () => {
  const p = await probe(fixture('asr-en.mp4'));
  assert.ok(p.streams.some((s) => s.codec_type === 'video'));
  assert.equal(hasAudio(p), true);
  assert.equal(textSubtitleStreams(p).length, 0);
  assert.ok(p.duration > 5);
});

test('muxes a soft subtitle and burns a hard-subtitle video', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-ffmpeg-'));
  const soft = path.join(dir, 'soft.mp4');
  const burn = path.join(dir, 'burn.mp4');
  await muxSubtitle({
    video: fixture('asr-en.mp4'),
    subtitle: fixture('zh-th.srt'),
    out: soft,
    language: 'eng',
  });
  const softProbe = await probe(soft);
  assert.ok(softProbe.streams.some((s) => s.codec_type === 'subtitle' && s.codec_name === 'mov_text'));

  await burnSubtitle({
    video: fixture('asr-en.mp4'),
    subtitle: fixture('zh-th.srt'),
    out: burn,
    lang: 'en',
    quality: 28,
  });
  const burnProbe = await probe(burn);
  assert.ok(burnProbe.duration > 5);
  assert.ok(fs.statSync(burn).size > 1000);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lists encoders and chooses a CPU fallback', async () => {
  const encoders = await listEncoders();
  assert.ok(encoders.has('libx264'));
  assert.equal(await chooseVideoEncoder('cpu'), 'libx264');
  assert.ok(videoEncoderArgs('libx264', 22).includes('-crf'));
  assert.ok(videoEncoderArgs('h264_nvenc', 22).includes('-cq'));
});

test('aborting runFfmpeg rejects and stops the child process', async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120);
  const started = Date.now();
  await assert.rejects(
    runFfmpeg([
      '-f', 'lavfi', '-i', 'testsrc=duration=30:s=640x360:r=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'null', '-',
    ], { signal: controller.signal }),
    /canceled/,
  );
  clearTimeout(timer);
  assert.ok(Date.now() - started < 5000);
});
