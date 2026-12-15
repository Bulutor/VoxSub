/**
 * ASR gap compensation.
 *
 * faster-whisper's VAD can drop long stretches that contain speech mixed with
 * music or applause. This module finds interior gaps in the ASR SRT and runs a
 * second, VAD-free pass over just those windows, then merges the recovered
 * cues back into the timeline.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseSrt, serializeSrt } from './srt.mjs';
import { transcribe } from './asr.mjs';
import { extractAudioSegment } from './ffmpeg.mjs';

export const DEFAULT_GAP_THRESHOLD_MS = 8_000;
export const DEFAULT_MAX_GAP_MS = 180_000;

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const err = new Error('canceled');
  err.name = 'AbortError';
  throw err;
}

/**
 * @param {{startMs:number,endMs:number,text:string}[]} cues
 * @returns {{startMs:number,endMs:number,durationMs:number}[]}
 */
export function detectGaps(cues, {
  thresholdMs = DEFAULT_GAP_THRESHOLD_MS,
  maxGapMs = DEFAULT_MAX_GAP_MS,
} = {}) {
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
  const gaps = [];
  for (let i = 1; i < sorted.length; i++) {
    const startMs = sorted[i - 1].endMs;
    const endMs = sorted[i].startMs;
    const durationMs = endMs - startMs;
    if (durationMs < thresholdMs || durationMs > maxGapMs) continue;
    gaps.push({ startMs, endMs, durationMs });
  }
  return gaps;
}

export function offsetCues(cues, offsetMs) {
  return cues.map((cue) => ({
    ...cue,
    startMs: Math.max(0, cue.startMs + offsetMs),
    endMs: Math.max(0, cue.endMs + offsetMs),
  }));
}

export function mergeCues(base, extra) {
  return [...base, ...extra]
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
    .map((cue, index) => ({ ...cue, index: index + 1 }));
}

/**
 * @param {{
 *   input:string,
 *   srtPath:string,
 *   workDir:string,
 *   language?:string,
 *   model?:string,
 *   device?:string,
 *   computeType?:string,
 *   python?:string,
 *   modelDir?:string,
 *   persistent?:boolean,
 *   signal?:AbortSignal,
 *   thresholdMs?:number,
 *   maxGapMs?:number,
 *   onProgress?:(done:number,total:number,gap:object)=>void,
 * }} opts
 */
export async function fillAsrGaps({
  input,
  srtPath,
  workDir,
  language,
  model,
  device,
  computeType,
  python,
  modelDir,
  persistent = true,
  signal,
  thresholdMs = DEFAULT_GAP_THRESHOLD_MS,
  maxGapMs = DEFAULT_MAX_GAP_MS,
  onProgress,
}) {
  throwIfAborted(signal);
  const raw = fs.readFileSync(srtPath, 'utf8');
  const cues = parseSrt(raw);
  const gaps = detectGaps(cues, { thresholdMs, maxGapMs });
  const report = {
    enabled: true,
    thresholdMs,
    maxGapMs,
    totalBefore: cues.length,
    totalAfter: cues.length,
    added: 0,
    gaps: [],
  };
  if (!gaps.length) return report;

  fs.mkdirSync(workDir, { recursive: true });
  const rawCopy = path.join(path.dirname(srtPath), 'original.asr.raw.srt');
  if (!fs.existsSync(rawCopy)) fs.writeFileSync(rawCopy, raw, 'utf8');

  const additions = [];
  let done = 0;
  for (const gap of gaps) {
    throwIfAborted(signal);
    const stem = `gap-${String(done + 1).padStart(2, '0')}`;
    const wav = path.join(workDir, `${stem}.wav`);
    const gapSrt = path.join(workDir, `${stem}.srt`);
    try {
      if (gap.durationMs > maxGapMs) {
        report.gaps.push({ ...gap, filled: 0, status: 'skipped' });
        continue;
      }
      await extractAudioSegment({
        input,
        startMs: gap.startMs,
        endMs: gap.endMs,
        out: wav,
        signal,
      });
      await transcribe({
        input: wav,
        output: gapSrt,
        model,
        device,
        computeType,
        python,
        modelDir,
        persistent,
        language,
        vadFilter: false,
        signal,
      });
      let rows = [];
      if (fs.existsSync(gapSrt)) {
        const text = fs.readFileSync(gapSrt, 'utf8').trim();
        if (text) {
          try {
            rows = parseSrt(text);
          } catch {
            rows = [];
          }
        }
      }
      const shifted = offsetCues(rows, gap.startMs)
        .map((cue) => ({ ...cue, text: cue.text.trim() }))
        .filter((cue) => cue.text && cue.endMs > cue.startMs);
      additions.push(...shifted);
      report.added += shifted.length;
      report.gaps.push({
        ...gap,
        filled: shifted.length,
        status: shifted.length ? 'filled' : 'empty',
      });
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      report.gaps.push({ ...gap, filled: 0, status: 'error', error: String(err?.message ?? err) });
    } finally {
      fs.rmSync(wav, { force: true });
      fs.rmSync(gapSrt, { force: true });
      done++;
      onProgress?.(done, gaps.length, report.gaps[report.gaps.length - 1]);
    }
  }

  if (additions.length) {
    const merged = mergeCues(cues, additions);
    fs.writeFileSync(srtPath, serializeSrt(merged), 'utf8');
    report.totalAfter = merged.length;
  }
  return report;
}
