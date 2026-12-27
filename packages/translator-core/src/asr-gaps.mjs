/**
 * ASR gap repair driven by speech coverage.
 *
 * A gap between subtitle cues is not proof that speech is missing, and the
 * absence of a timestamp gap is not proof that all speech is covered. This
 * module:
 *
 *   1. runs Silero VAD over the audio once (fast, no Whisper model needed),
 *   2. subtracts the subtitle timeline from the speech regions to find
 *      uncovered speech,
 *   3. re-transcribes only those regions, one small VAD speech chunk at a time
 *      (long windows are what lets Whisper skip a whole stretch of speech),
 *   4. accepts a row only when it lands mostly on uncovered speech and does
 *      not duplicate an existing cue,
 *   5. re-audits coverage and reports what is still missing.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseSrt, serializeSrt } from './srt.mjs';
import { scanSpeechSpans, transcribe } from './asr.mjs';
import { applyWordTimestamps } from './asr-words.mjs';
import { evaluateRecoverySegment } from './asr-quality.mjs';
import { extractAudioSegment } from './ffmpeg.mjs';
import {
  DEFAULT_COVERAGE_TOLERANCE_MS,
  DEFAULT_MIN_MISSING_MS,
  DEFAULT_REPAIR_JOIN_GAP_MS,
  DEFAULT_REPAIR_MAX_UNIT_MS,
  DEFAULT_REPAIR_PAD_MS,
  DEFAULT_REPAIR_UNIT_OVERLAP_MS,
  clipSpans,
  findUncoveredSpeech,
  groupUncoveredSpeech,
  planRepairWindows,
  selectRecoveredCues,
  sumSpans,
} from './asr-coverage.mjs';

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const err = new Error('canceled');
  err.name = 'AbortError';
  throw err;
}

function ratio(coveredMs, totalMs) {
  if (!(totalMs > 0)) return 1;
  return Number(Math.min(1, Math.max(0, coveredMs / totalMs)).toFixed(4));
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
 *   toleranceMs?:number,
 *   joinGapMs?:number,
 *   padMs?:number,
 *   maxUnitMs?:number,
 *   overlapMs?:number,
 *   maxAttempts?:number,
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
  thresholdMs = DEFAULT_MIN_MISSING_MS,
  toleranceMs = DEFAULT_COVERAGE_TOLERANCE_MS,
  joinGapMs = DEFAULT_REPAIR_JOIN_GAP_MS,
  padMs = DEFAULT_REPAIR_PAD_MS,
  maxUnitMs = DEFAULT_REPAIR_MAX_UNIT_MS,
  overlapMs = DEFAULT_REPAIR_UNIT_OVERLAP_MS,
  maxAttempts = 2,
  onProgress,
}) {
  throwIfAborted(signal);
  const raw = fs.readFileSync(srtPath, 'utf8');
  const cues = parseSrt(raw);
  fs.mkdirSync(workDir, { recursive: true });

  // Silero VAD is bundled with faster-whisper; this is a light Python pass,
  // not another Whisper transcription.
  const scan = await scanSpeechSpans({
    input,
    output: path.join(workDir, 'speech.json'),
    python,
    signal,
  });
  const speech = Array.isArray(scan.speech) ? scan.speech : [];
  const durationMs = Number(scan.durationMs) || 0;
  const plan = planRepairWindows({
    speech,
    cues,
    durationMs,
    toleranceMs,
    minMissingMs: thresholdMs,
    joinGapMs,
    padMs,
    maxUnitMs,
    overlapMs,
  });
  const speechMs = sumSpans(plan.speech);
  const missingBeforeMs = sumSpans(plan.uncovered);
  const report = {
    enabled: true,
    method: 'vad-coverage',
    thresholdMs,
    toleranceMs,
    totalBefore: cues.length,
    totalAfter: cues.length,
    added: 0,
    wordAdjusted: 0,
    rejected: {},
    speechMs,
    missingBeforeMs,
    missingAfterMs: missingBeforeMs,
    coverageBefore: ratio(speechMs - missingBeforeMs, speechMs),
    coverageAfter: ratio(speechMs - missingBeforeMs, speechMs),
    gaps: plan.gaps.map((gap) => ({
      startMs: gap.startMs,
      endMs: gap.endMs,
      durationMs: gap.durationMs,
      missingMs: gap.missingMs,
      missingAfterMs: gap.missingMs,
      added: 0,
      attempts: 0,
      status: 'pending',
    })),
    residual: [],
  };
  if (!plan.gaps.length) return report;

  // Keep the pre-repair draft for diagnosis (same convention as before).
  const rawCopy = path.join(path.dirname(srtPath), 'original.asr.raw.srt');
  if (!fs.existsSync(rawCopy)) fs.writeFileSync(rawCopy, raw, 'utf8');

  const additions = [];
  const errors = [];
  const unitTotal = plan.units.length;
  let unitsDone = 0;

  for (let gapIndex = 0; gapIndex < plan.gaps.length; gapIndex++) {
    const gapState = report.gaps[gapIndex];
    const units = plan.units.filter((unit) => unit.gapIndex === gapIndex);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const missingNow = sumSpans(clipSpans(
        findUncoveredSpeech(speech, [...cues, ...additions], { toleranceMs }),
        gapState,
      ));
      if (missingNow < thresholdMs) break;
      gapState.attempts = attempt;

      for (let unitIndex = 0; unitIndex < units.length; unitIndex++) {
        const unit = units[unitIndex];
        // Other units in this attempt may already have covered this window.
        const stillMissing = clipSpans(
          findUncoveredSpeech(speech, [...cues, ...additions], { toleranceMs }),
          unit,
        );
        if (!stillMissing.length) continue;
        throwIfAborted(signal);

        const stem = `gap-${String(gapIndex + 1).padStart(2, '0')}-try-${attempt}-unit-${String(unitIndex + 1).padStart(2, '0')}`;
        const wav = path.join(workDir, `${stem}.wav`);
        const gapSrt = path.join(workDir, `${stem}.srt`);
        try {
          await extractAudioSegment({
            input,
            startMs: unit.startMs,
            endMs: unit.endMs,
            out: wav,
            signal,
          });
          throwIfAborted(signal);
          const recovered = await transcribe({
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
          const stats = Array.isArray(recovered?.segments) ? recovered.segments : [];
          if (rows.length && stats.length === rows.length) {
            const timed = applyWordTimestamps(rows, stats);
            rows = timed.cues;
            report.wordAdjusted += timed.summary.adjusted;
            const kept = [];
            for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
              const verdict = evaluateRecoverySegment(stats[rowIndex], language);
              if (verdict.ok) {
                kept.push(rows[rowIndex]);
              } else {
                for (const reason of verdict.reasons) {
                  report.rejected[reason] = (report.rejected[reason] ?? 0) + 1;
                }
              }
            }
            rows = kept;
          } else if (rows.length && stats.length) {
            const timed = applyWordTimestamps(rows, stats);
            rows = timed.cues;
            report.wordAdjusted += timed.summary.adjusted;
          }
          const shifted = rows
            .map((row) => ({
              ...row,
              startMs: row.startMs + unit.startMs,
              endMs: row.endMs + unit.startMs,
              text: row.text.trim(),
            }))
            .filter((row) => row.text && row.endMs > row.startMs);
          const uncoveredNow = findUncoveredSpeech(speech, [...cues, ...additions], { toleranceMs });
          const picked = selectRecoveredCues(shifted, {
            baseCues: [...cues, ...additions],
            uncovered: uncoveredNow,
            window: { startMs: unit.startMs, endMs: unit.endMs },
          });
          if (picked.accepted.length) {
            additions.push(...picked.accepted);
            gapState.added += picked.accepted.length;
          }
        } catch (err) {
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
          const message = String(err?.message ?? err);
          errors.push(message);
          gapState.error = gapState.error || message;
        } finally {
          fs.rmSync(wav, { force: true });
          fs.rmSync(gapSrt, { force: true });
          unitsDone++;
          onProgress?.(unitsDone, Math.max(unitTotal, unitsDone), gapState);
        }
      }
    }
  }

  if (additions.length) {
    const merged = [...cues, ...additions]
      .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
      .map((cue, index) => ({ ...cue, index: index + 1 }));
    fs.writeFileSync(srtPath, serializeSrt(merged), 'utf8');
    report.totalAfter = merged.length;
    report.added = additions.length;
  }
  if (errors.length) report.errors = errors.slice(0, 5);

  const finalUncovered = findUncoveredSpeech(speech, [...cues, ...additions], { toleranceMs });
  report.missingAfterMs = sumSpans(finalUncovered);
  report.coverageAfter = ratio(speechMs - report.missingAfterMs, speechMs);
  report.residual = groupUncoveredSpeech(finalUncovered, { joinGapMs })
    .filter((cluster) => cluster.missingMs >= thresholdMs)
    .map((cluster) => ({
      startMs: cluster.startMs,
      endMs: cluster.endMs,
      durationMs: cluster.durationMs,
      missingMs: cluster.missingMs,
    }));
  for (const gapState of report.gaps) {
    gapState.missingAfterMs = sumSpans(clipSpans(finalUncovered, gapState));
    if (gapState.missingAfterMs < thresholdMs) gapState.status = 'filled';
    else if (gapState.added > 0) gapState.status = 'partial';
    else gapState.status = gapState.error ? 'error' : 'empty';
  }
  return report;
}
