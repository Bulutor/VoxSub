#!/usr/bin/env node
/** VoxSub translation core CLI (SRT or video input). */

import fs from 'node:fs';
import path from 'node:path';
import { parseSrt, serializeSrt } from './srt.mjs';
import { detectLanguage } from './detect.mjs';
import { DEFAULT_DRAFT_MODEL, DEFAULT_REVIEW_MODEL, DEFAULT_KEEP_ALIVE, DEFAULT_ASR_MODEL, profileForModel, resolveReviewProfile } from './config.mjs';
import { languageInfo } from './languages.mjs';
import { translateCues } from './pipeline.mjs';
import { health, listModels } from './ollama.mjs';
import { transcribe, isMediaFile } from './asr.mjs';

function parseArgs(argv) {
  const out = {
    source: 'auto',
    review: 'flagged',
    out: 'out',
    base: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434',
    draftModel: DEFAULT_DRAFT_MODEL,
    reviewModel: DEFAULT_REVIEW_MODEL,
    keepAlive: DEFAULT_KEEP_ALIVE,
    asrModel: process.env.VOXSUB_ASR_MODEL || DEFAULT_ASR_MODEL,
    asrDevice: process.env.VOXSUB_ASR_DEVICE || 'cpu',
    asrCompute: process.env.VOXSUB_ASR_COMPUTE || 'int8',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bilingual') out.bilingual = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      const value = argv[++i];
      if (value === undefined) throw new Error(`missing value for ${a}`);
      if (key === 'ollama') out.base = value;
      else if (key === 'draft-model') out.draftModel = value;
      else if (key === 'review-model') out.reviewModel = value;
      else if (key === 'keep-alive') out.keepAlive = value;
      else if (key === 'asr-model') out.asrModel = value;
      else if (key === 'asr-device') out.asrDevice = value;
      else if (key === 'asr-compute') out.asrCompute = value;
      else if (key === 'asr-python') out.asrPython = value;
      else if (key === 'asr-model-dir') out.asrModelDir = value;
      else out[key] = value;
    } else {
      throw new Error(`unexpected argument: ${a}`);
    }
  }
  return out;
}

function usage() {
  return [
    'Usage:',
    '  node src/cli.mjs --input <file.srt|video> --target <zh|th|ja|ko|en> [options]',
    '',
    'Options:',
    '  --source <auto|code>            default auto (video uses ASR language ID). The five verified',
    '                                  languages keep tuned prompts; any other ASR-supported code uses the',
    '                                  experimental generic path (quality not guaranteed)',
    '  --review <off|flagged|all>       default flagged',
    '  --draft-model <id|tag>           default qwen3.5-4b',
    '  --review-model <auto|off|id|tag> default auto (HY-MT review for every supported direction)',
    '  --keep-alive <2h|4h|8h|forever>  Ollama model residency, default 2h',
    '  --bilingual                      also write <base>.bilingual.srt',
    '  --out <dir|file.srt>             default out',
    '  --limit <n>                      only first n cues (debug)',
    '  --dry-run                        parse + detect, no model calls (SRT only)',
    '  --ollama <url>                   default http://127.0.0.1:11434',
    '  --asr-model <name>               default large-v3',
    '  --asr-device <cpu|cuda|auto>     default cpu',
    '  --asr-compute <int8|float16>     default int8',
    '  --asr-python <path>              default .venv-asr/Scripts/python.exe',
    '  --asr-model-dir <dir>            default models/faster-whisper',
  ].join('\n');
}

function outputBase(input, outArg) {
  if (outArg.toLowerCase().endsWith('.srt')) return outArg.slice(0, -4);
  return path.join(outArg, path.basename(input, path.extname(input)));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  if (!args.input) throw new Error('--input is required');
  if (!args.target) throw new Error('--target is required');
  const targetInfo = languageInfo(args.target);
  if (!targetInfo?.verified) throw new Error(`unsupported target: ${args.target}`);
  args.target = targetInfo.id;
  if (!['off', 'flagged', 'all'].includes(args.review)) throw new Error(`invalid --review: ${args.review}`);

  const ext = path.extname(args.input).toLowerCase();
  const media = isMediaFile(args.input);
  const srtInput = ext === '.srt';
  if (!media && !srtInput) throw new Error(`unsupported input type: ${ext || '(none)'}; expected .srt or a media file`);
  if (args.dryRun && media) throw new Error('--dry-run supports SRT only; video needs ASR for language detection');

  const base = outputBase(args.input, args.out);
  fs.mkdirSync(path.dirname(base), { recursive: true });

  let cues;
  let source = args.source;
  if (source !== 'auto') {
    const requestedSource = languageInfo(source);
    if (!requestedSource) throw new Error(`unsupported source language: ${source}`);
    source = requestedSource.id;
  }
  let detection = null;
  let asr = null;

  if (media) {
    const asrSrt = `${base}.asr.srt`;
    console.log(`ASR: ${args.input} -> ${asrSrt} (model=${args.asrModel}, device=${args.asrDevice})`);
    asr = await transcribe({
      input: args.input,
      output: asrSrt,
      model: args.asrModel,
      device: args.asrDevice,
      computeType: args.asrCompute,
      language: source === 'auto' ? 'auto' : source,
      python: args.asrPython,
      modelDir: args.asrModelDir,
    });
    console.log(`ASR: language=${asr.language} p=${asr.language_probability} duration=${asr.duration}s in ${asr.total_seconds}s`);
    cues = parseSrt(fs.readFileSync(asrSrt, 'utf8'));
    if (source === 'auto') source = asr.language;
    detection = { lang: asr.language, confidence: asr.language_probability, source: 'asr' };
  } else {
    cues = parseSrt(fs.readFileSync(args.input, 'utf8'));
    if (source === 'auto') {
      const sample = cues.slice(0, 30).map((c) => c.text).join(' ');
      detection = { ...detectLanguage(sample), source: 'text' };
      if (!detection.lang) throw new Error('could not detect source language; pass --source explicitly');
      if (detection.confidence < 0.55) {
        throw new Error(`low confidence source detection: ${JSON.stringify(detection.counts)}; pass --source explicitly`);
      }
      source = detection.lang;
    }
  }

  if (args.limit) cues = cues.slice(0, Number(args.limit));
  if (!cues.length) throw new Error('no cues');
  const sourceInfo = languageInfo(source);
  if (!sourceInfo) throw new Error(`unsupported source language: ${source}`);
  source = sourceInfo.id;
  if (!sourceInfo.verified) {
    console.warn(`NOTE: experimental source language ${sourceInfo.name} (${source}); generic prompts, quality not guaranteed.`);
  }
  if (source === args.target) throw new Error('source and target must differ');

  console.log(`input: ${args.input}`);
  console.log(`cues: ${cues.length}`);
  console.log(`direction: ${source} -> ${args.target}`);
  if (detection) console.log(`detected: ${detection.lang} (${Number(detection.confidence).toFixed(2)}, ${detection.source})`);

  if (args.dryRun) {
    console.log(JSON.stringify({ source, target: args.target, cues: cues.length, detection }, null, 2));
    return;
  }

  await health(args.base);
  const models = await listModels(args.base);
  const draft = profileForModel(args.draftModel);
  const review = args.review === 'off' ? null : resolveReviewProfile(source, args.target, args.reviewModel);
  if (args.review !== 'off' && !review && args.reviewModel !== 'off') {
    console.warn(`NOTE: automatic review is skipped for experimental source ${source}; pass --review-model <model> to enable review.`);
  }
  const required = [draft.model];
  if (review) required.push(review.model);
  for (const model of required) {
    if (!models.includes(model)) throw new Error(`Ollama model not found: ${model}. Run: ollama pull ${model}`);
  }

  const started = Date.now();
  const result = await translateCues({
    cues,
    sourceLang: source,
    targetLang: args.target,
    base: args.base,
    reviewMode: args.review,
    draftModel: draft.id,
    reviewModel: args.reviewModel,
    keepAlive: args.keepAlive,
    onProgress: ({ phase, done, total }) => {
      if (done === total || done % 8 === 0 || phase === 'review') console.log(`[${phase}] ${done}/${total}`);
    },
  });

  const translatedPath = `${base}.srt`;
  fs.writeFileSync(translatedPath, serializeSrt(result.cues, { bilingual: false }), 'utf8');
  let bilingualPath = null;
  if (args.bilingual) {
    bilingualPath = `${base}.bilingual.srt`;
    fs.writeFileSync(bilingualPath, serializeSrt(result.cues, { bilingual: true }), 'utf8');
  }
  const reportPath = `${base}.report.json`;
  fs.writeFileSync(reportPath, JSON.stringify({
    generatedAt: new Date().toISOString(),
    input: path.resolve(args.input),
    inputType: media ? 'media' : 'srt',
    sourceLang: source,
    targetLang: args.target,
    detection,
    asr,
    reviewMode: args.review,
    keepAlive: args.keepAlive,
    models: { draft: draft.model, draftProfile: draft.id, review: review?.model ?? null, reviewProfile: review?.id ?? null },
    elapsedMs: Date.now() - started,
    summary: result.summary,
    cues: result.cues,
  }, null, 2), 'utf8');

  console.log('');
  console.log(`translated: ${path.resolve(translatedPath)}`);
  if (bilingualPath) console.log(`bilingual:  ${path.resolve(bilingualPath)}`);
  console.log(`report:     ${path.resolve(reportPath)}`);
  console.log(`flags: ${result.summary.withFlags}/${result.summary.total}, reviewed: ${result.summary.reviewed}`);
  console.log(`elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error(`ERROR: ${err.message}`);
  if (err.body) console.error(String(err.body).slice(0, 500));
  process.exit(1);
});
