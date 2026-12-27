/**
 * Word-level ASR timing.
 *
 * faster-whisper's DTW word timestamps are finer than its segment timestamps.
 * Workers return each segment with its `words` list (in seconds); this module
 * saves that data and replaces each cue's start/end with the first word's
 * start and the last word's end. It works for Thai/Chinese subword tokens too
 * because it never splits text by whitespace: it uses the word list attached
 * to the very segment whose text became the cue.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseSrt, serializeSrt } from './srt.mjs';

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function cleanWords(words) {
  const out = [];
  for (const word of Array.isArray(words) ? words : []) {
    const start = Number(word?.start);
    const end = Number(word?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue;
    out.push({ start, end, word: String(word?.word ?? '') });
  }
  return out;
}

/**
 * Pure timing replacement: cue i gets segment i's first-word start and
 * last-word end. Cues whose text no longer matches the segment, or whose
 * segment has no usable words, keep their existing timing.
 *
 * @param {{startMs:number,endMs:number,text?:string,index?:number}[]} cues
 * @param {{start?:number,end?:number,text?:string,words?:object[]}[]} segments
 * @returns {{cues:object[],changes:object[],summary:object}}
 */
export function applyWordTimestamps(cues, segments) {
  const list = Array.isArray(cues) ? cues : [];
  const rows = Array.isArray(segments) ? segments : [];
  const changes = [];
  const skipped = { mismatch: 0, noWords: 0, invalid: 0, clamped: 0 };
  let withWords = 0;
  let startChanged = 0;
  let endChanged = 0;

  if (rows.length !== list.length) {
    return {
      cues: list.map((cue) => ({ ...cue })),
      changes,
      summary: {
        total: list.length,
        withWords: 0,
        adjusted: 0,
        startChanged: 0,
        endChanged: 0,
        skipped: { ...skipped, mismatch: list.length },
      },
    };
  }

  const out = [];
  for (let i = 0; i < list.length; i++) {
    const cue = list[i];
    const segment = rows[i];
    if (!Number.isFinite(Number(cue?.startMs)) || !Number.isFinite(Number(cue?.endMs))) {
      skipped.invalid++;
      out.push(cue);
      continue;
    }
    if (normalizeText(segment?.text) !== normalizeText(cue.text)) {
      skipped.mismatch++;
      out.push(cue);
      continue;
    }
    const words = cleanWords(segment.words);
    if (!words.length) {
      skipped.noWords++;
      out.push(cue);
      continue;
    }

    let startMs = Math.max(0, Math.round(words[0].start * 1000));
    let endMs = Math.max(0, Math.round(words[words.length - 1].end * 1000));
    if (endMs <= startMs) {
      skipped.invalid++;
      out.push(cue);
      continue;
    }
    // Keep one-track order intact: a word edge may not cross its neighbours.
    const prevEnd = out.length ? Number(out[out.length - 1].endMs) : 0;
    const nextStart = i + 1 < list.length ? Number(list[i + 1].startMs) : Number.POSITIVE_INFINITY;
    let clamped = false;
    if (Number.isFinite(prevEnd) && startMs < prevEnd) {
      startMs = prevEnd;
      clamped = true;
    }
    if (Number.isFinite(nextStart) && endMs > nextStart) {
      endMs = nextStart;
      clamped = true;
    }
    if (endMs <= startMs) {
      skipped.invalid++;
      out.push(cue);
      continue;
    }
    if (clamped) skipped.clamped++;
    withWords++;

    const startDeltaMs = startMs - cue.startMs;
    const endDeltaMs = endMs - cue.endMs;
    if (startDeltaMs === 0 && endDeltaMs === 0) {
      out.push(cue);
      continue;
    }
    if (startDeltaMs !== 0) startChanged++;
    if (endDeltaMs !== 0) endChanged++;
    out.push({ ...cue, startMs, endMs });
    changes.push({
      index: cue.index ?? i + 1,
      text: cue.text ?? '',
      startMsBefore: cue.startMs,
      endMsBefore: cue.endMs,
      startMsAfter: startMs,
      endMsAfter: endMs,
      startDeltaMs,
      endDeltaMs,
      firstWord: { ...words[0] },
      lastWord: { ...words[words.length - 1] },
    });
  }

  return {
    cues: out,
    changes,
    summary: {
      total: list.length,
      withWords,
      adjusted: changes.length,
      startChanged,
      endChanged,
      skipped,
    },
  };
}

/**
 * Save the raw word timestamps and apply them to an ASR SRT in place. The
 * pre-word SRT is kept once as original.asr.pre-word.srt.
 *
 * @param {{
 *   srtPath:string, workDir:string, segments:object[],
 *   backend?:string|null, model?:string|null, language?:string|null, duration?:number|null,
 * }} opts
 */
export function calibrateWordTimings({ srtPath, workDir, segments, backend, model, language, duration }) {
  const before = fs.readFileSync(srtPath, 'utf8');
  const cues = parseSrt(before);
  const rows = (Array.isArray(segments) ? segments : []).map((seg, index) => ({
    id: seg?.id ?? index + 1,
    start: Number(seg?.start),
    end: Number(seg?.end),
    text: normalizeText(seg?.text),
    words: cleanWords(seg?.words),
  }));
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(
    path.join(workDir, 'words.json'),
    JSON.stringify({
      schemaVersion: 1,
      backend: backend ?? null,
      model: model ?? null,
      language: language ?? null,
      duration: Number.isFinite(Number(duration)) ? Number(duration) : null,
      segments: rows,
    }, null, 2),
    'utf8',
  );

  const refined = applyWordTimestamps(cues, rows);
  const summary = {
    enabled: true,
    method: 'whisper-word-dtw',
    backend: backend ?? null,
    model: model ?? null,
    total: refined.summary.total,
    segments: rows.length,
    segmentsWithWords: rows.filter((row) => row.words.length > 0).length,
    words: rows.reduce((sum, row) => sum + row.words.length, 0),
    withWords: refined.summary.withWords,
    adjusted: refined.summary.adjusted,
    startChanged: refined.summary.startChanged,
    endChanged: refined.summary.endChanged,
    skipped: refined.summary.skipped,
    applied: refined.changes.length > 0,
  };

  if (refined.changes.length) {
    const rawCopy = path.join(path.dirname(srtPath), 'original.asr.pre-word.srt');
    if (!fs.existsSync(rawCopy)) fs.writeFileSync(rawCopy, before, 'utf8');
    fs.writeFileSync(srtPath, serializeSrt(refined.cues), 'utf8');
  }
  fs.writeFileSync(
    path.join(workDir, 'report.json'),
    JSON.stringify({ ...summary, changes: refined.changes }, null, 2),
    'utf8',
  );
  return summary;
}
