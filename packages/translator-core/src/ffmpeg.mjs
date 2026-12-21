/** FFmpeg/ffprobe adapters for the job pipeline. */

import path from 'node:path';
import { spawn } from 'node:child_process';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

const TEXT_SUB_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);
const BITMAP_SUB_CODECS = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub']);

function abortError() {
  const err = new Error('canceled');
  err.name = 'AbortError';
  return err;
}

function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    killer.on('error', () => {});
  } else {
    child.kill('SIGKILL');
  }
}

export function textSubtitleStreams(probe) {
  return (probe.streams ?? []).filter((s) => s.codec_type === 'subtitle' && TEXT_SUB_CODECS.has(s.codec_name));
}

export function bitmapSubtitleStreams(probe) {
  return (probe.streams ?? []).filter((s) => s.codec_type === 'subtitle' && BITMAP_SUB_CODECS.has(s.codec_name));
}

export function hasAudio(probe) {
  return (probe.streams ?? []).some((s) => s.codec_type === 'audio');
}

export function audioCodec(probe) {
  return (probe.streams ?? []).find((s) => s.codec_type === 'audio')?.codec_name ?? null;
}

export function runFfmpeg(args, opts = {}) {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(abortError());
    const child = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', ...args], {
      cwd: opts.cwd,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let lastSeconds = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => {
      killTree(child);
      finish(reject, abortError());
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(reject, new Error(`ffmpeg timed out after ${Math.round((opts.timeoutMs ?? 30 * 60 * 1000) / 1000)}s`));
    }, opts.timeoutMs ?? 30 * 60 * 1000);
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const lines = stdout.split(/\r?\n/);
      stdout = lines.pop() ?? '';
      for (const line of lines) {
        const m = line.match(/^out_time_us=(\d+)/) || line.match(/^out_time_ms=(\d+)/);
        if (m) {
          const seconds = Number(m[1]) / 1_000_000;
          if (seconds !== lastSeconds) {
            lastSeconds = seconds;
            opts.onProgress?.({ seconds });
          }
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 16_000) stderr = stderr.slice(-16_000);
    });
    child.on('error', (err) => finish(reject, err));
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        finish(reject, new Error(`ffmpeg failed (exit ${code}): ${stderr.trim().slice(-1500)}`));
      } else {
        finish(resolve, { stderr });
      }
    });
  });
}

export function probe(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFPROBE, [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      file,
    ], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffprobe failed: ${stderr.trim().slice(-1000)}`));
      try {
        const data = JSON.parse(stdout);
        data.duration = Number(data.format?.duration ?? 0);
        data.formatName = data.format?.format_name ?? '';
        resolve(data);
      } catch (err) {
        reject(new Error(`ffprobe returned invalid JSON: ${err.message}`));
      }
    });
  });
}

export async function extractSubtitle(input, streamIndex, output, opts = {}) {
  await runFfmpeg(['-i', input, '-map', `0:${streamIndex}`, '-c:s', 'srt', output], { signal: opts.signal });
}

/**
 * Extract a short mono 16 kHz PCM window for a second ASR pass.
 * `-ss` before `-i` seeks fast; the output starts at the requested point.
 */
export async function extractAudioSegment({ input, startMs, endMs, out, signal }) {
  const start = Math.max(0, Number(startMs) || 0) / 1000;
  const duration = Math.max(0.05, ((Number(endMs) || 0) - (Number(startMs) || 0)) / 1000);
  await runFfmpeg([
    '-ss', String(start),
    '-t', String(duration),
    '-i', input,
    '-vn',
    '-ac', '1',
    '-ar', '16000',
    '-c:a', 'pcm_s16le',
    out,
  ], { signal, timeoutMs: 120_000 });
}

export function pickMuxContainer(input) {
  const ext = path.extname(input).toLowerCase();
  if (ext === '.mp4' || ext === '.mov' || ext === '.m4v') {
    return { ext: '.mp4', subtitleCodec: 'mov_text' };
  }
  return { ext: '.mkv', subtitleCodec: 'srt' };
}

export async function muxSubtitle({ video, subtitle, out, language, onProgress, signal, audioArgs = ['-c:a', 'copy'] }) {
  const container = pickMuxContainer(out);
  const args = [
    '-i', video,
    '-i', subtitle,
    '-map', '0:v:0',
    '-map', '0:a?',
    '-map', '1:0',
    '-c:v', 'copy',
    ...audioArgs,
    '-c:s', container.subtitleCodec,
    '-metadata:s:s:0', `language=${language ?? 'und'}`,
    '-movflags', '+faststart',
    out,
  ];
  await runFfmpeg(args, { onProgress, signal });
}

export function defaultFontFor(lang) {
  return {
    th: 'Leelawadee UI',
    zh: 'Microsoft YaHei',
    ja: 'Yu Gothic UI',
    ko: 'Malgun Gothic',
    en: 'Arial',
  }[lang] ?? 'Arial';
}

function escapeFilterName(name) {
  return name.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

let encoderCache = null;

export function listEncoders() {
  if (encoderCache) return encoderCache;
  encoderCache = new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ['-hide_banner', '-encoders'], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg -encoders failed: ${stderr.slice(-500)}`));
      const names = new Set();
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^\s*[A-Z.]{6}\s+(\S+)/);
        if (m) names.add(m[1]);
      }
      resolve(names);
    });
  });
  return encoderCache;
}

const encoderTestCache = new Map();

export function testVideoEncoder(encoder, timeoutMs = 8000) {
  if (encoderTestCache.has(encoder)) return encoderTestCache.get(encoder);
  const promise = new Promise((resolve) => {
    const child = spawn(FFMPEG, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=0.2',
      '-frames:v', '1', '-c:v', encoder, '-f', 'null', '-',
    ], { windowsHide: true });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      resolve(false);
    }, timeoutMs);
    child.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(false);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
  encoderTestCache.set(encoder, promise);
  return promise;
}

export async function chooseVideoEncoder(preference = 'auto') {
  if (preference === 'cpu') return 'libx264';
  const names = await listEncoders();
  const candidates = ['h264_nvenc', 'h264_qsv', 'h264_amf'];
  for (const name of candidates) {
    if (!names.has(name)) continue;
    if (await testVideoEncoder(name)) return name;
  }
  return 'libx264';
}

export function videoEncoderArgs(encoder = 'libx264', quality = 20) {
  if (encoder === 'h264_nvenc') {
    return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', String(quality), '-b:v', '0'];
  }
  if (encoder === 'h264_qsv') {
    return ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', String(quality)];
  }
  if (encoder === 'h264_amf') {
    return ['-c:v', 'h264_amf', '-quality', 'balanced', '-qp_i', String(quality), '-qp_p', String(quality)];
  }
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(quality)];
}

export async function burnSubtitle({
  video,
  subtitle,
  out,
  lang = 'en',
  onProgress,
  quality = 20,
  audioArgs = ['-c:a', 'copy'],
  encoder = 'libx264',
  style = null,
  signal,
}) {
  const cwd = path.dirname(subtitle);
  const subName = escapeFilterName(path.basename(subtitle));
  const font = style?.fontName || defaultFontFor(lang);
  const fontSize = style?.fontSize ?? 20;
  const outline = style?.outline ?? 1;
  const shadow = style?.shadow ?? 0;
  const marginV = style?.marginV ?? 24;
  const forceStyle = `FontName=${font},FontSize=${fontSize},Outline=${outline},Shadow=${shadow},MarginV=${marginV}`;
  // Styled hard subtitles already carry their complete ASS style and per-cue
  // position. SRT callers keep using the lightweight force_style path.
  const subtitleFilter = path.extname(subtitle).toLowerCase() === '.ass'
    ? `subtitles=${subName}`
    : `subtitles=${subName}:force_style='${forceStyle}'`;
  const args = [
    '-i', path.resolve(video),
    '-vf', subtitleFilter,
    ...videoEncoderArgs(encoder, quality),
    ...audioArgs,
    '-movflags', '+faststart',
    path.resolve(out),
  ];
  await runFfmpeg(args, { cwd, onProgress, signal });
}
