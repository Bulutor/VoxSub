#!/usr/bin/env node
/** Run one end-to-end VoxSub job: video -> subtitles -> translation -> 4 artifacts. */

import path from 'node:path';
import { runJob } from './job.mjs';
import { disposeAsrSession } from './asr.mjs';
import { DEFAULT_DRAFT_MODEL, DEFAULT_REVIEW_MODEL, DEFAULT_KEEP_ALIVE, DEFAULT_ASR_MODEL } from './config.mjs';

function parseArgs(argv) {
  const out = {
    source: 'auto',
    review: 'flagged',
    burn: 'hard',
    encoder: 'auto',
    style: 'landscape',
    out: 'jobs',
    draftModel: DEFAULT_DRAFT_MODEL,
    reviewModel: DEFAULT_REVIEW_MODEL,
    keepAlive: DEFAULT_KEEP_ALIVE,
    asrPersistent: false,
    asrGapFill: true,
    glossary: '',
    asrModel: process.env.VOXSUB_ASR_MODEL || DEFAULT_ASR_MODEL,
    asrDevice: process.env.VOXSUB_ASR_DEVICE || 'cpu',
    asrCompute: process.env.VOXSUB_ASR_COMPUTE || 'int8',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bilingual') out.bilingual = true;
    else if (a === '--asr-persistent') out.asrPersistent = true;
    else if (a === '--no-gap-fill') out.asrGapFill = false;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      const value = argv[++i];
      if (value === undefined) throw new Error(`missing value for ${a}`);
      if (key === 'asr-model') out.asrModel = value;
      else if (key === 'draft-model') out.draftModel = value;
      else if (key === 'review-model') out.reviewModel = value;
      else if (key === 'keep-alive') out.keepAlive = value;
      else if (key === 'asr-device') out.asrDevice = value;
      else if (key === 'asr-compute') out.asrCompute = value;
      else if (key === 'asr-python') out.asrPython = value;
      else if (key === 'asr-model-dir') out.asrModelDir = value;
      else if (key === 'glossary') out.glossary = value;
      else out[key] = value;
    } else throw new Error(`unexpected argument: ${a}`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('node src/job-cli.mjs --input video.mp4 --target zh [--source auto|code] [--burn hard|soft] [--encoder auto|cpu|gpu] [--style landscape|vertical|movie] [--draft-model id] [--review-model auto|off|id] [--review off|flagged|all] [--keep-alive 2h] [--asr-persistent] [--no-gap-fill] [--glossary "原词=译词"] [--bilingual]');
    return;
  }
  if (!args.input || !args.target) throw new Error('--input and --target are required');
  let lastStage = '';
  const result = await runJob({
    input: args.input,
    targetLang: args.target,
    sourceLang: args.source,
    outRoot: args.out,
    reviewMode: args.review,
    burnMode: args.burn,
    encoder: args.encoder,
    stylePreset: args.style,
    draftModel: args.draftModel,
    reviewModel: args.reviewModel,
    keepAlive: args.keepAlive,
    asrPersistent: args.asrPersistent,
    asrGapFill: args.asrGapFill,
    glossary: args.glossary,
    bilingual: Boolean(args.bilingual),
    asrModel: args.asrModel,
    asrDevice: args.asrDevice,
    asrCompute: args.asrCompute,
    asrPython: args.asrPython,
    asrModelDir: args.asrModelDir,
    onProgress: ({ stage, percent, message }) => {
      const line = `${stage}${message ? `: ${message}` : ''}${percent !== undefined ? ` (${percent}%)` : ''}`;
      if (line !== lastStage) {
        lastStage = line;
        console.log(line);
      }
    },
  });
  console.log('');
  console.log(`job:    ${result.jobDir}`);
  console.log(`export: ${result.exportDir}`);
  for (const a of result.artifacts) console.log(`  ${path.basename(a.file)}  (${a.kind})`);
  if (result.manifest.warnings.length) {
    console.log('warnings:');
    for (const w of result.manifest.warnings) console.log(`  - ${w}`);
  }
  if (args.asrPersistent) {
    await disposeAsrSession();
  }
}

main().catch(async (err) => {
  console.error(`ERROR: ${err.message}`);
  await disposeAsrSession().catch(() => {});
  process.exit(1);
});
