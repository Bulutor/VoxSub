/** End-to-end job: video -> subtitles -> translation -> calibration -> export. */

import fs from 'node:fs';
import path from 'node:path';
import { parseSrt, serializeSrt } from './srt.mjs';
import { detectLanguage } from './detect.mjs';
import { translateCues, parseGlossary } from './pipeline.mjs';
import { transcribe } from './asr.mjs';
import { fillAsrGaps } from './asr-gaps.mjs';
import { calibrateAsrBoundaries } from './asr-boundaries.mjs';
import { calibrateWordTimings } from './asr-words.mjs';
import { rescueUncoveredGaps } from './asr-gap-rescue.mjs';
import { repairWordGapCues } from './asr-word-gap-repair.mjs';
import { padAsrTails } from './asr-tail-pad.mjs';
import { mergeShortCues, trimOverlappingCues } from './cue-clean.mjs';
import {
  probe,
  textSubtitleStreams,
  bitmapSubtitleStreams,
  hasAudio,
  audioCodec,
  extractSubtitle,
  muxSubtitle,
  burnSubtitle,
  pickMuxContainer,
  chooseVideoEncoder,
  runFfmpeg,
} from './ffmpeg.mjs';
import {
  DEFAULT_DRAFT_MODEL,
  DEFAULT_REVIEW_MODEL,
  REVIEW_MODEL_OFF,
  DEFAULT_KEEP_ALIVE,
  DEFAULT_ASR_MODEL,
  MODEL_VRAM_GB,
  ASR_VRAM_GB,
  profileForModel,
  resolveReviewProfile,
} from './config.mjs';
import { languageInfo } from './languages.mjs';
import { generate, ps, unloadModel } from './ollama.mjs';
import { releaseAsrSession, getAsrStatus } from './asr.mjs';
import {
  buildAss,
  defaultSubtitleStyle,
  normalizeSubtitleStyle,
} from './subtitle-style.mjs';
import {
  createTranslationDraft,
  readTranslationDraft,
  readMachineDraft,
  readPrepared,
  writeJsonAtomic,
  translationPaths,
  summarizeTranslation,
  diffAgainstMachine,
  validateForExport,
  sortedCuesForExport,
} from './translation-store.mjs';
import { beginExportStaging, publishExportStaging } from './export-publish.mjs';
import { normalizeExportSelection } from './export-options.mjs';

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const err = new Error('canceled');
  err.name = 'AbortError';
  throw err;
}

function tagMatches(tag, lang) {
  const tagInfo = languageInfo(tag);
  const langInfo = languageInfo(lang);
  return Boolean(tagInfo && langInfo && tagInfo.id === langInfo.id);
}

function jobStamp(date = new Date()) {
  const d = date;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const JOB_NAME_MAX_CHARS = 80;

/**
 * Readable task folder name: local upload timestamp plus the original upload
 * filename without its extension. Only characters Windows forbids in a folder
 * name are replaced; the basename is capped so the nested work/export paths
 * stay within practical Windows limits. Collision suffixes are added later.
 */
export function jobFolderName(input, date = new Date()) {
  const base = path.basename(String(input ?? ''));
  const extension = path.extname(base);
  const stem = extension ? base.slice(0, -extension.length) : base;
  const safe = stem
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '');
  const name = Array.from(safe).slice(0, JOB_NAME_MAX_CHARS).join('').replace(/[. ]+$/g, '');
  return `${jobStamp(date)}-${name || 'job'}`;
}

/**
 * Atomically create a task folder for a new upload. The timestamp + original
 * name is used when possible; same-second uploads with the same name get -2,
 * -3, ... instead of a random suffix. Existing task folders are never touched.
 */
export function createUniqueJobDir(outRoot, input, date = new Date()) {
  const root = path.resolve(outRoot);
  fs.mkdirSync(root, { recursive: true });
  const base = jobFolderName(input, date);
  for (let index = 1; index < 1000; index += 1) {
    const jobId = index === 1 ? base : `${base}-${index}`;
    const jobDir = path.join(root, jobId);
    try {
      fs.mkdirSync(jobDir);
      return { jobId, jobDir };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }
  }
  throw new Error(`无法为「${path.basename(String(input ?? ''))}」创建不重名的任务文件夹`);
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const h = Math.floor(total / 3_600_000);
  const m = Math.floor((total % 3_600_000) / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  if (h) return `${h} 小时 ${m} 分 ${s} 秒`;
  if (m) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

function formatGapClock(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const m = Math.floor(total / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(total % 1000).padStart(3, '0')}`;
}

function sameLanguageError(sourceLang, targetLang) {
  const err = new Error(`detected source language (${sourceLang}) matches target language (${targetLang})`);
  err.code = 'SAME_LANGUAGE';
  return err;
}

function mdCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

const REVIEW_LABELS = {
  flagged: '质量抽检（flagged：标记/高风险全检 + 分层随机抽样）',
  all: '全部候选复核（all）',
  off: '关闭（off）',
};

const SUBTITLE_SOURCE_LABELS = {
  asr: '语音识别（ASR）',
  embedded: '视频内嵌字幕',
};

const ARTIFACT_LABELS = {
  original_with_subtitles_video: '原语言字幕视频',
  translated_hardsub_video: '翻译硬字幕视频',
  translated_softsub_video: '翻译软字幕视频',
  bilingual_hardsub_video: '双语视频',
  original_subtitle: '原语言 SRT',
  translated_subtitle: '翻译 SRT',
  bilingual_subtitle: '双语 SRT',
  job_config: '翻译配置',
};

function modelTag(profile) {
  return profile ? `\`${profile.model}\`` : '—';
}

function buildConfigMarkdown(ctx) {
  const {
    prepared, calibration, summary, artifacts, timings, elapsedMs, exportedAt, style, encoder, encodedHardVideo,
  } = ctx;
  const {
    jobId, createdAt, input, sourceLang, targetLang, subtitleSource, reviewMode, requestedReview,
    draftProfile, reviewProfile, asr, glossary, warnings, options, reviewPolicy,
  } = prepared;
  const source = languageInfo(sourceLang);
  const target = languageInfo(targetLang);
  const review = reviewProfile
    ? `${reviewProfile.label}（${modelTag(reviewProfile)}）`
    : '关闭';
  const reviewed = prepared.translationSummary?.reviewed ?? 0;
  const total = summary?.total ?? 0;
  const reviewCounts = reviewPolicy?.counts ?? {};
  const reviewOutcomes = prepared.translationSummary?.reviewOutcomes ?? {};
  const reviewCoverageText = reviewPolicy?.enabled
    ? `送检 ${reviewCounts.selected ?? 0}/${reviewCounts.total ?? total} 条`
      + `（规则 ${reviewCounts.flagged ?? 0}，高风险 ${reviewCounts.highRisk ?? 0}，随机抽检 ${reviewCounts.sampled ?? 0}；`
      + `比例 ${Number(reviewPolicy.sampleRate ?? 0) * 100}%，种子 ${reviewPolicy.seed ?? '—'}）`
    : '未启用';
  const reviewOutcomeText = Object.entries(reviewOutcomes)
    .map(([key, value]) => `${key} × ${value}`)
    .join('，') || '无';
  const judgeStats = reviewPolicy?.judge;
  const judgeText = judgeStats?.enabled
    ? `模型 ${judgeStats.model}，评估 ${judgeStats.evaluated ?? 0} 条：candidate_ok ${judgeStats.candidateOk ?? 0}，candidate_bad ${judgeStats.candidateBad ?? 0}，uncertain ${judgeStats.uncertain ?? 0}`
    : '未启用';
  const riskText = Object.entries(reviewPolicy?.riskReasonCounts ?? {})
    .map(([key, value]) => `${key} × ${value}`)
    .join('，') || '无';
  const timingBreakdown = timings.translationBreakdown;
  const flagCounts = summary?.flagCounts ?? {};
  const flagText = Object.entries(flagCounts).map(([key, value]) => `${key} × ${value}`).join('，') || '无';
  const asrText = asr
    ? `${asr.model || options.asrModel || '—'} · ${asr.device || options.asrDevice || '—'} · ${asr.compute_type || options.asrCompute || '—'} · ${asr.language || '—'}${asr.language_probability != null ? `（p=${asr.language_probability}）` : ''}`
    : '—（使用内嵌字幕）';
  const gapByCoverage = asr?.gapFill?.method === 'vad-coverage';
  const gapFilled = asr?.gapFill?.gaps?.filter((item) => item.status === 'filled').length ?? 0;
  const gapResidual = asr?.gapFill?.residual?.length ?? 0;
  const gapText = !asr
    ? '—（内嵌字幕，不适用）'
    : asr.backend === 'qwen3-asr'
      ? '不适用（Qwen 全文转写）'
      : asr.gapFill?.enabled
        ? gapByCoverage
          ? `${asr.gapFill.gaps?.length ?? 0} 处语音无字幕，补回 ${asr.gapFill.added ?? 0} 条（${gapFilled} 处已补齐${gapResidual ? `，${gapResidual} 处仍缺` : ''}）`
          : `${asr.gapFill.gaps?.length ?? 0} 个空档，补回 ${asr.gapFill.added ?? 0} 条（${gapFilled} 段有内容）`
        : '关闭';
  const wordTiming = asr?.wordTiming;
  const wordTimingText = !asr
    ? '—（内嵌字幕，不适用）'
    : wordTiming?.enabled
      ? `${wordTiming.segmentsWithWords}/${wordTiming.segments} 段含词级时间，按首末词定界 ${wordTiming.withWords} 条（改动 ${wordTiming.adjusted} 条）`
      : options.asrWordTimestamps === false
        ? '关闭'
        : '未运行';
  const boundary = asr?.boundary;
  const boundaryText = !asr
    ? '—（内嵌字幕，不适用）'
    : boundary?.enabled
      ? `校正 ${boundary.changed} 条（头部 ${boundary.headTrimmed} 条、尾部 ${boundary.tailTrimmed} 条，共裁去 ${(Number(boundary.trimmedMs || 0) / 1000).toFixed(1)} 秒静音）`
      : options.asrBoundaryCalibration === false
        ? '关闭'
        : '未运行';
  const gapRescue = asr?.gapRescue;
  const gapRescueText = !asr
    ? '—（内嵌字幕，不适用）'
    : gapRescue?.enabled
      ? `补扫 ${gapRescue.gaps ?? 0} 个长空档 / ${gapRescue.windows ?? 0} 个窗口，新增 ${gapRescue.accepted ?? 0} 条，过滤 ${gapRescue.rejected ?? 0} 个候选`
      : options.asrGapRescue === false
        ? '关闭'
        : '未运行';
  const wordGapRepair = asr?.wordGapRepair;
  const wordGapRepairText = !asr
    ? '—（内嵌字幕，不适用）'
    : wordGapRepair?.enabled
      ? `发现 ${wordGapRepair.suspicious ?? 0} 条词间大空洞，短窗口重对齐 ${wordGapRepair.repaired ?? 0} 条，保留 ${wordGapRepair.skipped ?? 0} 条`
      : options.asrWordGapRepair === false
        ? '关闭'
        : '未运行';
  const tailPad = asr?.tailPad;
  const tailPadText = !asr
    ? '—（内嵌字幕，不适用）'
    : tailPad?.enabled
      ? `补足 ${tailPad.adjusted ?? 0} 条尾部停留（VAD 尾沿参与 ${tailPad.vadExtended ?? 0} 条，共延长 ${tailPad.addedMs ?? 0} ms）`
      : options.asrTailPad === false
        ? '关闭'
        : '未运行';
  const shortCueMerge = asr?.shortCueMerge;
  const shortCueMergeText = !asr
    ? '—（内嵌字幕，不适用）'
    : shortCueMerge?.enabled
      ? `合并 ${shortCueMerge.mergedGroups ?? 0} 组短句（${shortCueMerge.inputCues ?? 0} → ${shortCueMerge.outputCues ?? 0} 条）`
      : options.asrShortCueMerge === false
        ? '关闭'
        : '未运行';
  const sourceStyleText = style?.showSourceSubtitle && style.sourceStyle
    ? `原文副字幕 ${style.sourceStyle.fontFamily || '—'} ${style.sourceStyle.fontSize ?? ''}`.trim()
      + ` · ${style.sourceStyle.color} · 位置 ${style.sourceStyle.positionX}% / ${style.sourceStyle.positionY}%`
    : null;
  const styleText = style
    ? [
      options.stylePreset || 'landscape',
      `${style.fontFamily || style.fontName || '—'} ${style.fontSize ?? ''}`.trim(),
      style.color,
      style.bold ? '粗体' : '常规',
      style.italic ? '斜体' : null,
      style.underline ? '下划线' : null,
      `字距 ${style.letterSpacing ?? 0}`,
      `默认位置 ${style.positionX ?? 50}% / ${style.positionY ?? 50}%`,
      sourceStyleText,
    ].filter(Boolean).join(' · ')
    : '—';
  const calibrationText = [
    `修改 ${calibration?.edited ?? 0} 条`,
    `时间调整 ${calibration?.timeAdjusted ?? 0} 条`,
    `新增 ${calibration?.added ?? 0} 条`,
    `删除 ${calibration?.removed ?? 0} 条`,
  ].join(' · ');

  const lines = [
    '# VoxSub 翻译配置',
    '',
    '> 本文件是本次任务的配置快照。视频与字幕均基于校准后的字幕生成；模型是否仍在显存里取决于当时的预热/保活状态。',
    '',
    '| 项目 | 值 |',
    '|---|---|',
    `| 任务 ID | \`${mdCell(jobId)}\` |`,
    `| 创建时间 | ${mdCell(createdAt)} |`,
    `| 导出时间 | ${mdCell(exportedAt)} |`,
    `| 输入文件 | \`${mdCell(input)}\` |`,
    `| 源语言 → 目标语言 | ${source?.native || sourceLang}（${sourceLang}） → ${target?.native || targetLang}（${targetLang}） |`,
    ...(prepared.experimental ? ['| 语言级别 | 实验性源语言：通用提示词，未经质量验证 |'] : []),
    `| 字幕来源 | ${SUBTITLE_SOURCE_LABELS[subtitleSource] || subtitleSource} |`,
    `| 字幕方式 | ${options.burnMode === 'soft' ? '软字幕' : '硬字幕'} |`,
    `| 视频编码器 | ${encodedHardVideo ? (encoder || '—') : '—（本次未压制硬字幕视频）'} |`,
    `| 字幕样式 | ${styleText} |`,
    `| 导出产物 | ${artifacts.map((item) => ARTIFACT_LABELS[item.kind] ?? item.kind).join('、') || '—'} |`,
    `| Ollama 保活 | ${options.keepAlive || '—'} |`,
    `| ASR 常驻 | ${asr?.backend === 'qwen3-asr' ? '否（任务内加载）' : (options.asrPersistent ? '是' : '否')} |`,
    '',
    '## 人工校准',
    '',
    '| 项目 | 值 |',
    '|---|---|',
    `| 校准内容 | ${calibrationText} |`,
    `| 校准后字幕 | ${total} 条 · 空译 ${summary?.empty ?? 0} 条 · 带标记 ${summary?.flagged ?? 0} 条 |`,
    '| 校准稿 | `work/translation.json` |',
    '| 机器原稿 | `work/translation.machine.json` |',
    '',
    '## 模型',
    '',
    '| 角色 | 模型 | 标识 |',
    '|---|---|---|',
    `| 初翻 | ${draftProfile.label} | ${modelTag(draftProfile)} |`,
    `| 抽检 | ${review} | ${reviewProfile ? modelTag(reviewProfile) : '—'} |`,
    `| 抽检策略 | ${REVIEW_LABELS[reviewMode] || reviewMode} | 请求值：${requestedReview || '—'} |`,
    `| 复核覆盖 | ${reviewCoverageText} | — |`,
    `| 高风险原因（可重叠） | ${riskText} | — |`,
    `| 复核结果 | 采纳候选 ${reviewed} 条 | ${reviewOutcomeText} |`,
    `| 语义裁判（无标记冲突） | ${judgeText} | — |`,
    `| 语音识别 | ${asrText} | — |`,
    `| ASR 词级时间戳 | ${wordTimingText} | — |`,
    `| ASR 漏段补偿 | ${gapText} | — |`,
    `| ASR 字幕边界校准 | ${boundaryText} | — |`,
    `| ASR 覆盖盲区补扫 | ${gapRescueText} | — |`,
    `| ASR 词间空洞重对齐 | ${wordGapRepairText} | — |`,
    `| ASR 尾部停留 | ${tailPadText} | — |`,
    `| ASR 短句合并 | ${shortCueMergeText} | — |`,
    '',
    '## 耗时',
    '',
    '| 阶段 | 耗时 |',
    '|---|---|',
    `| 探测 | ${formatDuration(timings.probeMs)} |`,
    `| 语音识别 | ${formatDuration(timings.asrMs)} |`,
    `| ASR 词级时间戳 | ${formatDuration(timings.asrWordTimingMs)} |`,
    `| ASR 漏段补偿 | ${formatDuration(timings.asrGapFillMs)} |`,
    `| ASR 字幕边界校准 | ${formatDuration(timings.asrBoundaryMs)} |`,
    `| ASR 覆盖盲区补扫 | ${formatDuration(timings.asrGapRescueMs)} |`,
    `| ASR 词间空洞重对齐 | ${formatDuration(timings.asrWordGapRepairMs)} |`,
    `| ASR 尾部停留 | ${formatDuration(timings.asrTailPadMs)} |`,
    `| 翻译 + 抽检 | ${formatDuration(timings.translateMs)} |`,
    ...(timingBreakdown ? [
      `| ↳ 初稿生成 | ${formatDuration(timingBreakdown.draftMs)} |`,
      `| ↳ 复核候选 | ${formatDuration(timingBreakdown.reviewMs)} |`,
      `| ↳ 语义裁判（${timingBreakdown.judgeAttempts ?? 0} 次尝试） | ${formatDuration(timingBreakdown.judgeMs)} |`,
      `| ↳ 初稿预热 | ${formatDuration(timingBreakdown.draftWarmMs)} |`,
      `| ↳ 复核预热 | ${formatDuration(timingBreakdown.reviewWarmMs)} |`,
      `| ↳ 裁判预热 | ${formatDuration(timingBreakdown.judgeWarmMs)} |`,
      `| ↳ 翻译内未归因 | ${formatDuration(timingBreakdown.unaccountedMs)} |`,
    ] : []),
    `| 导出（视频/SRT） | ${formatDuration(timings.exportMs)} |`,
    `| 总耗时 | ${formatDuration(elapsedMs)} |`,
    '',
    '## 标记统计',
    '',
    `- 最终标记：${flagText}`,
    '',
    '## 术语表',
    '',
  ];
  if (glossary?.length) {
    lines.push('| 原词 | 译词 |', '|---|---|');
    for (const item of glossary) lines.push(`| ${mdCell(item.source)} | ${mdCell(item.target)} |`);
  } else {
    lines.push('未提供术语表。');
  }
  lines.push('', '## 产物', '', '| 文件 | 说明 |', '|---|---|');
  for (const artifact of artifacts) {
    lines.push(`| \`${mdCell(path.basename(artifact.file))}\` | ${ARTIFACT_LABELS[artifact.kind] || artifact.kind} |`);
  }
  lines.push('', '## 警告', '');
  if (warnings?.length) {
    for (const warning of warnings) lines.push(`- ${mdCell(warning)}`);
  } else {
    lines.push('无。');
  }
  lines.push('', '---', '', `生成时间：${new Date().toISOString()}`, '');
  return lines.join('\n');
}

function chooseSubtitle(streams, sourceLang) {
  if (!streams.length) return null;
  if (sourceLang && sourceLang !== 'auto') {
    const matched = streams.find((s) => tagMatches(s.tags?.language, sourceLang));
    if (matched) return matched;
  }
  return streams[0];
}

function pickSourceLanguage(text, explicit, warnings) {
  if (explicit && explicit !== 'auto') return explicit;
  const detection = detectLanguage(text);
  if (!detection.lang) throw new Error('could not detect source language from subtitles; pass sourceLang explicitly');
  if (detection.confidence < 0.55) {
    warnings.push(`low confidence source detection: ${JSON.stringify(detection.counts)}`);
  }
  return detection.lang;
}

function audioArgsFor(probeData) {
  const codec = audioCodec(probeData);
  if (!codec) return [];
  const copyable = new Set(['aac', 'mp3', 'ac3', 'eac3', 'alac']);
  return copyable.has(codec) ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k'];
}

const OLLAMA_BASE = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';

/**
 * Load a model into Ollama memory before the first translation request.
 * Keep num_ctx identical to the profile, otherwise Ollama reloads the model
 * when the real chat request asks for a larger context.
 */
async function warmModel(profile, keepAlive = DEFAULT_KEEP_ALIVE) {
  if (!profile) return { ok: false, model: null };
  try {
    await generate({
      base: OLLAMA_BASE,
      model: profile.model,
      prompt: 'Ready',
      temperature: 0.1,
      numCtx: profile.numCtx ?? 8192,
      numPredict: 1,
      keepAlive,
      timeoutMs: 10 * 60 * 1000,
    });
    return { ok: true, model: profile.model };
  } catch (err) {
    return { ok: false, model: profile.model, error: String(err?.message ?? err) };
  }
}

function asrSummary(asr) {
  if (!asr) return null;
  return {
    type: asr.type,
    id: asr.id,
    ok: asr.ok,
    model: asr.model,
    device: asr.device,
    compute_type: asr.compute_type,
    language: asr.language,
    language_probability: asr.language_probability,
    backend: asr.backend,
    total_seconds: asr.total_seconds,
    duration: asr.duration,
    gapFill: asr.gapFill ?? null,
    wordTiming: asr.wordTiming ?? null,
    boundary: asr.boundary ?? null,
    gapRescue: asr.gapRescue ?? null,
    wordGapRepair: asr.wordGapRepair ?? null,
    tailPad: asr.tailPad ?? null,
    shortCueMerge: asr.shortCueMerge ?? null,
  };
}

function translateRange(progress, phase, done, total) {
  const ratio = done / Math.max(1, total);
  if (phase === 'review') {
    progress('translate', { percent: 70 + Math.round(ratio * 20), message: 'review' });
  } else if (phase === 'judge') {
    progress('translate', { percent: 90 + Math.round(ratio * 2), message: 'judge' });
  } else if (phase === 'fallback') {
    progress('translate', { percent: 92, message: 'fallback' });
  } else {
    progress('translate', { percent: 40 + Math.round(ratio * 30), message: 'draft' });
  }
}

// Chromium (Electron) ships an ffmpeg build with H.264/VP8/VP9/AV1 decoders,
// but not HEVC. A phone HEVC video would show a black preview, so transcode a
// small H.264 proxy for the calibration page only.
const BROWSER_VIDEO_CODECS = new Set(['h264', 'vp8', 'vp9', 'av1']);

async function ensurePreviewProxy({ input, work, probeData, opts, signal, progress, warnings }) {
  const video = probeData.streams?.find((stream) => stream.codec_type === 'video');
  if (!video || BROWSER_VIDEO_CODECS.has(video.codec_name) || opts.previewProxy === false) {
    return { file: input, transcoded: false };
  }
  const duration = Number(probeData.duration) || 0;
  const limit = Number(opts.previewProxyMaxSeconds) || 30 * 60;
  if (duration > limit) {
    warnings.push(`source codec ${video.codec_name} is not playable in-app and the video is longer than ${Math.round(limit / 60)} min; preview stays black`);
    return { file: input, transcoded: false };
  }
  const out = path.join(work, 'preview.mp4');
  progress('preview', { percent: 92, message: `transcoding preview (${video.codec_name})` });
  await runFfmpeg([
    '-i', input,
    '-map', '0:v:0',
    '-map', '0:a?',
    '-vf', 'scale=-2:720',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '28',
    '-c:a', 'aac',
    '-b:a', '96k',
    '-movflags', '+faststart',
    out,
  ], {
    signal,
    timeoutMs: 15 * 60 * 1000,
    onProgress: ({ seconds }) => {
      const ratio = duration > 0 ? Math.min(1, seconds / duration) : 0;
      progress('preview', { percent: 92 + Math.round(ratio * 5), message: 'transcoding preview' });
    },
  });
  return { file: out, transcoded: true };
}

/**
 * Phase 1: probe -> subtitle/ASR -> translation -> layout -> calibration draft.
 * Returns a small, JSON-safe summary (the editor loads the draft from disk).
 *
 * @param {object} opts runJob options (input, targetLang, ...)
 * @param {{signal?:AbortSignal,onProgress?:Function,onJobDir?:Function}} context
 */
export async function prepareJob(opts, context = {}) {
  const signal = context.signal;
  throwIfAborted(signal);
  const input = path.resolve(opts.input);
  if (!fs.existsSync(input)) throw new Error(`input not found: ${input}`);
  const targetInfo = languageInfo(opts.targetLang);
  if (!targetInfo?.verified) throw new Error(`unsupported target: ${opts.targetLang}`);
  const targetLang = targetInfo.id;
  let sourceLang = opts.sourceLang ?? 'auto';
  if (sourceLang !== 'auto') {
    const requestedSource = languageInfo(sourceLang);
    if (!requestedSource) throw new Error(`unsupported source language: ${sourceLang}`);
    sourceLang = requestedSource.id;
  }
  const outRoot = path.resolve(opts.outRoot ?? 'jobs');
  const { jobId, jobDir } = createUniqueJobDir(outRoot, input);
  const work = path.join(jobDir, 'work');
  const exportDir = path.join(jobDir, 'export');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });
  context.onJobDir?.(jobDir);
  const warnings = [];
  const started = Date.now();
  const timings = {
    probeMs: 0, asrMs: 0, asrWordTimingMs: 0, asrGapFillMs: 0, asrBoundaryMs: 0,
    asrGapRescueMs: 0, asrWordGapRepairMs: 0, asrTailPadMs: 0, translateMs: 0,
    draftWarmMs: 0, reviewWarmMs: 0, judgeWarmMs: 0, translationBreakdown: null,
  };
  const glossaryEntries = parseGlossary(opts.glossary ?? '');
  const progress = (stage, extra = {}) => (context.onProgress ?? opts.onProgress)?.({ stage, ...extra });
  const asrModel = opts.asrModel
    || (opts.asrBackend === 'qwen3-asr' ? 'qwen3-asr-1.7b' : DEFAULT_ASR_MODEL);
  const recoveryModel = opts.asrBackend === 'qwen3-asr'
    ? (opts.asrTimestampModel || 'medium')
    : asrModel;

  progress('probe', { percent: 0 });
  const probeStarted = Date.now();
  const probeData = await probe(input);
  timings.probeMs = Date.now() - probeStarted;
  throwIfAborted(signal);
  if (!probeData.streams?.some((s) => s.codec_type === 'video')) throw new Error('input has no video stream');
  if (!hasAudio(probeData) && !textSubtitleStreams(probeData).length) {
    throw new Error('input has neither audio nor a text subtitle track');
  }

  const textSubs = textSubtitleStreams(probeData);
  const bitmapSubs = bitmapSubtitleStreams(probeData);
  const embedded = chooseSubtitle(textSubs, sourceLang);
  let originalSrt;
  let subtitleSource;
  let asr = null;
  if (sourceLang !== 'auto' && sourceLang === targetLang) {
    throw sameLanguageError(sourceLang, targetLang);
  }

  const reviewMode = opts.reviewMode ?? 'flagged';
  const keepAlive = opts.keepAlive || DEFAULT_KEEP_ALIVE;
  const draftProfile = profileForModel(opts.draftModel ?? DEFAULT_DRAFT_MODEL);
  const requestedReview = opts.reviewModel ?? DEFAULT_REVIEW_MODEL;
  let reviewProfile = reviewMode === 'off'
    ? null
    : resolveReviewProfile(sourceLang, targetLang, requestedReview);

  if (embedded) {
    originalSrt = path.join(work, 'original.srt');
    progress('subtitle', { percent: 5, message: 'extracting embedded subtitle' });
    await extractSubtitle(input, embedded.index, originalSrt, { signal });
    subtitleSource = 'embedded';
    const cues = parseSrt(fs.readFileSync(originalSrt, 'utf8'));
    sourceLang = pickSourceLanguage(cues.map((c) => c.text).join(' '), sourceLang, warnings);
    if (bitmapSubs.length) warnings.push('source also has bitmap subtitles; only the embedded text track was used');
  } else {
    if (!hasAudio(probeData)) throw new Error('no audio stream for ASR');
    // The review model stays resident after a job (2h keep_alive) while the
    // next job starts with ASR. On a small GPU that makes the second job fail
    // with CUDA/host OOM before ASR can even load (observed with large-v3 on
    // the 16 GB host + 8 GB GPU). Release Ollama before every ASR load, not
    // only for Qwen3-ASR. On CPU-only ASR this is still harmless best effort.
    try {
      const resident = await ps();
      let released = 0;
      for (const item of resident.models ?? []) {
        if (!item?.name) continue;
        await unloadModel({ model: item.name });
        released++;
      }
      if (released) progress('asr', { percent: 4, message: 'released Ollama VRAM for ASR' });
    } catch {
      // Best-effort: the worker will fall back to CPU if CUDA is unavailable.
    }
    progress('asr', { percent: 5, message: 'transcribing audio' });
    const asrSrt = path.join(work, 'original.asr.srt');
    const asrStarted = Date.now();
    asr = await transcribe({
      input,
      output: asrSrt,
      model: asrModel,
      device: opts.asrDevice,
      computeType: opts.asrCompute,
      language: sourceLang === 'auto' ? 'auto' : sourceLang,
      python: opts.asrPython,
      modelDir: opts.asrModelDir,
      persistent: Boolean(opts.asrPersistent),
      backend: opts.asrBackend,
      qwenModelDir: opts.asrQwenDir,
      qwenPython: opts.asrQwenPython,
      qwenWorker: opts.asrQwenWorker,
      whisperModelDir: opts.asrModelDir,
      timestampModel: opts.asrTimestampModel || 'medium',
      qwenBatch: opts.asrQwenBatch || 8,
      wordTimestamps: opts.asrWordTimestamps !== false,
      signal,
    });
    timings.asrMs = Date.now() - asrStarted;
    asr.backend = asr.backend || opts.asrBackend || 'faster-whisper';
    originalSrt = asrSrt;
    subtitleSource = 'asr';
    if (sourceLang === 'auto') sourceLang = asr.language;
    if (sourceLang === targetLang) throw sameLanguageError(sourceLang, targetLang);
    if (bitmapSubs.length) warnings.push('source has only bitmap subtitles; generated text comes from ASR and may differ');
    if (Number(asr.total_seconds) > 0) progress('asr', { percent: 35, message: `ASR ${asr.language} (${asr.language_probability})` });

    if (opts.asrWordTimestamps !== false) {
      const wordStarted = Date.now();
      progress('asr', { percent: 35, message: 'applying word timestamps' });
      try {
        if (!Array.isArray(asr.segments)) {
          warnings.push('ASR 未返回词级时间戳，保留段级时间');
        } else {
          const wordTiming = calibrateWordTimings({
            srtPath: asrSrt,
            workDir: path.join(work, 'asr-words'),
            segments: asr.segments,
            backend: asr.backend,
            model: asr.model,
            language: asr.language,
            duration: asr.duration,
          });
          asr.wordTiming = {
            ...wordTiming,
            reportFile: 'work/asr-words/report.json',
            wordsFile: 'work/asr-words/words.json',
          };
          if (wordTiming.segmentsWithWords === 0) {
            warnings.push('ASR 未返回词级时间戳，保留段级时间');
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        warnings.push(`ASR 词级时间戳应用失败，保留段级时间：${err?.message || err}`);
      }
      timings.asrWordTimingMs = Date.now() - wordStarted;
    }

    if (opts.asrBackend !== 'qwen3-asr' && opts.asrGapFill !== false) {
      const gapStarted = Date.now();
      try {
        asr.gapFill = await fillAsrGaps({
          input,
          srtPath: asrSrt,
          workDir: path.join(work, 'asr-gaps'),
          language: sourceLang,
          model: asrModel,
          device: opts.asrDevice,
          computeType: opts.asrCompute,
          python: opts.asrPython,
          modelDir: opts.asrModelDir,
          persistent: Boolean(opts.asrPersistent),
          signal,
          onProgress: (done, total) => progress('asr', { percent: 35, message: `gap fill ${done}/${total}` }),
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        warnings.push(`ASR gap fill failed: ${err?.message || err}`);
      }
      timings.asrGapFillMs = Date.now() - gapStarted;
      if (asr.gapFill?.errors?.length) {
        warnings.push(`ASR 漏段补回转写失败：${asr.gapFill.errors[0]}`);
      }
    }

    if (opts.asrBoundaryCalibration !== false) {
      const boundaryStarted = Date.now();
      progress('asr', { percent: 36, message: 'calibrating subtitle boundaries' });
      try {
        const boundary = await calibrateAsrBoundaries({
          input,
          srtPath: asrSrt,
          workDir: path.join(work, 'asr-boundaries'),
          python: opts.asrPython,
          signal,
        });
        asr.boundary = { ...boundary, reportFile: 'work/asr-boundaries/report.json' };
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        warnings.push(`ASR 字幕边界校准失败，已保留原始时间：${err?.message || err}`);
      }
      timings.asrBoundaryMs = Date.now() - boundaryStarted;
    }

    let fineSpeechSpans = null;
    if (asr.boundary?.enabled) {
      try {
        const scan = JSON.parse(fs.readFileSync(path.join(work, 'asr-boundaries', 'speech.json'), 'utf8'));
        if (Array.isArray(scan.speech)) fineSpeechSpans = scan.speech;
      } catch {
        fineSpeechSpans = null;
      }
    }

    if (opts.asrGapRescue !== false) {
      const rescueStarted = Date.now();
      progress('asr', { percent: 36, message: 'scanning uncovered gaps' });
      try {
        const gapRescue = await rescueUncoveredGaps({
          input,
          srtPath: asrSrt,
          workDir: path.join(work, 'asr-gap-rescue'),
          durationMs: Math.round((Number(probeData.duration) || 0) * 1000),
          language: sourceLang,
          model: recoveryModel,
          device: opts.asrDevice,
          computeType: opts.asrCompute,
          python: opts.asrPython,
          modelDir: opts.asrModelDir,
          persistent: Boolean(opts.asrPersistent),
          signal,
          onProgress: (done, total) => progress('asr', { percent: 36, message: `gap rescue ${done}/${total}` }),
        });
        asr.gapRescue = { ...gapRescue, reportFile: 'work/asr-gap-rescue/report.json' };
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        warnings.push(`VAD 盲区补扫失败，已保留现有字幕：${err?.message || err}`);
      }
      timings.asrGapRescueMs = Date.now() - rescueStarted;
    }

    if (opts.asrWordGapRepair !== false && Array.isArray(asr.segments)) {
      const repairStarted = Date.now();
      progress('asr', { percent: 36, message: 'repairing word-gap cues' });
      try {
        const wordGapRepair = await repairWordGapCues({
          input,
          srtPath: asrSrt,
          workDir: path.join(work, 'asr-word-gap-repair'),
          segments: asr.segments,
          language: sourceLang,
          model: recoveryModel,
          device: opts.asrDevice,
          computeType: opts.asrCompute,
          python: opts.asrPython,
          modelDir: opts.asrModelDir,
          persistent: Boolean(opts.asrPersistent),
          durationMs: Math.round((Number(probeData.duration) || 0) * 1000),
          speechSpans: fineSpeechSpans ?? undefined,
          signal,
          onProgress: (done, total) => progress('asr', { percent: 36, message: `word-gap repair ${done}/${total}` }),
        });
        asr.wordGapRepair = { ...wordGapRepair, reportFile: 'work/asr-word-gap-repair/report.json' };
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        warnings.push(`词间大空洞重对齐失败，已保留原时间：${err?.message || err}`);
      }
      timings.asrWordGapRepairMs = Date.now() - repairStarted;
    }

    const residual = asr.gapFill?.residual ?? [];
    if (residual.length) {
      let finalCues = [];
      try {
        finalCues = parseSrt(fs.readFileSync(asrSrt, 'utf8'));
      } catch {
        finalCues = [];
      }
      const rescueSettled = Boolean(asr.gapRescue?.enabled) && !(asr.gapRescue.errors?.length);
      for (const item of residual) {
        const covered = finalCues.some((cue) => (
          Math.min(cue.endMs, item.endMs) - Math.max(cue.startMs, item.startMs) >= 200
        ));
        item.classification = covered ? 'recovered' : rescueSettled ? 'suspected_music' : 'unconfirmed';
      }
      const describe = (items) => {
        const spans = items.slice(0, 3)
          .map((item) => `${formatGapClock(item.startMs)}–${formatGapClock(item.endMs)}`)
          .join('、');
        return items.length > 3 ? `${spans} 等 ${items.length} 处` : spans;
      };
      const totalMissing = (items) => (items.reduce((sum, item) => sum + item.missingMs, 0) / 1000).toFixed(1);
      const unconfirmed = residual.filter((item) => item.classification === 'unconfirmed');
      const suspected = residual.filter((item) => item.classification === 'suspected_music');
      if (unconfirmed.length) {
        warnings.push(`字幕覆盖检查：仍有 ${unconfirmed.length} 处 VAD 活动声音没有字幕（未复核，可能包含音乐或噪声，共 ${totalMissing(unconfirmed)} 秒）：${describe(unconfirmed)}`);
      }
      if (suspected.length) {
        warnings.push(`字幕覆盖检查：${suspected.length} 处 VAD 活动声音未识别出可确认的对白（疑似音乐/噪声，可能不是漏句，共 ${totalMissing(suspected)} 秒）：${describe(suspected)}`);
      }
    }
  }

  throwIfAborted(signal);
  const sourceInfo = languageInfo(sourceLang);
  if (!sourceInfo) throw new Error(`unsupported source language: ${sourceLang}`);
  sourceLang = sourceInfo.id;
  const experimentalSource = !sourceInfo.verified;
  if (sourceLang === targetLang) throw sameLanguageError(sourceLang, targetLang);
  if (experimentalSource) {
    warnings.push(`实验性源语言 ${sourceInfo.native}（${sourceLang}）：走通用翻译路径，未经质量验证，译文质量不保证。`);
  }

  if (reviewMode !== 'off') {
    reviewProfile = resolveReviewProfile(sourceLang, targetLang, requestedReview);
  }
  if (reviewMode !== 'off' && !reviewProfile && String(requestedReview) !== REVIEW_MODEL_OFF) {
    if (experimentalSource) {
      warnings.push(`实验性源语言未指定复核模型（${requestedReview}），本次已跳过自动复核；如需复核请手动选择复核模型。`);
    } else {
      throw new Error(`review is enabled but no review model resolved for ${sourceLang}->${targetLang} (${requestedReview})`);
    }
  }

  let originalCues = parseSrt(fs.readFileSync(originalSrt, 'utf8'));
  const cleaned = trimOverlappingCues(originalCues);
  if (cleaned.trimmed) {
    originalCues = cleaned.cues;
    fs.writeFileSync(originalSrt, serializeSrt(originalCues), 'utf8');
    warnings.push(`trimmed repeated ASR prefixes on ${cleaned.trimmed} cue(s)`);
  }

  if (asr && opts.asrShortCueMerge !== false) {
    const merged = mergeShortCues(originalCues, { sourceLang });
    if (merged.changes.length) {
      const beforeMerge = serializeSrt(originalCues);
      const backup = path.join(work, 'original.asr.pre-short-merge.srt');
      if (!fs.existsSync(backup)) fs.writeFileSync(backup, beforeMerge, 'utf8');
      originalCues = merged.cues;
      fs.writeFileSync(originalSrt, serializeSrt(originalCues), 'utf8');
      fs.mkdirSync(path.join(work, 'asr-short-merge'), { recursive: true });
      fs.writeFileSync(
        path.join(work, 'asr-short-merge', 'report.json'),
        JSON.stringify({ ...merged.summary, changes: merged.changes }, null, 2),
        'utf8',
      );
    }
    asr.shortCueMerge = merged.changes.length
      ? { ...merged.summary, reportFile: 'work/asr-short-merge/report.json' }
      : { ...merged.summary };
  }

  // Tail holds run after the short-cue merge so padding cannot change which
  // cues merge. Merged cues, rescued cues and repaired cues all get the hold.
  if (asr && opts.asrTailPad !== false) {
    const tailStarted = Date.now();
    let tailSpeechSpans = [];
    if (asr.boundary?.enabled) {
      try {
        const scan = JSON.parse(fs.readFileSync(path.join(work, 'asr-boundaries', 'speech.json'), 'utf8'));
        if (Array.isArray(scan.speech)) tailSpeechSpans = scan.speech;
      } catch {
        tailSpeechSpans = [];
      }
    }
    try {
      const tailPad = padAsrTails({
        srtPath: originalSrt,
        workDir: path.join(work, 'asr-tail-pad'),
        speechSpans: tailSpeechSpans,
        durationMs: Math.round((Number(probeData.duration) || 0) * 1000),
      });
      asr.tailPad = { ...tailPad, reportFile: 'work/asr-tail-pad/report.json' };
      originalCues = parseSrt(fs.readFileSync(originalSrt, 'utf8'));
    } catch (err) {
      warnings.push(`ASR 尾部停留补足失败，已保留原结束时间：${err?.message || err}`);
    }
    timings.asrTailPadMs = Date.now() - tailStarted;
  }

  // A persistent ASR model competes with Ollama for the same 8 GB of VRAM.
  // Release it before loading a large review model, or when the estimated
  // combined footprint would leave no headroom.
  if (opts.asrPersistent && reviewProfile && getAsrStatus().state === 'loaded') {
    const translationVram = new Set([draftProfile.id, reviewProfile.id]);
    const totalVram = [...translationVram].reduce((sum, id) => sum + (MODEL_VRAM_GB[id] ?? 3.0), 0)
      + (ASR_VRAM_GB[asrModel] ?? 1.5);
    if (reviewProfile.id === 'hy-mt-7b' || totalVram > 6.8) {
      await releaseAsrSession('vram');
      progress('warmup', { percent: 37, message: 'released ASR VRAM' });
    }
  }

  // On an 8 GB card the draft and review models cannot stay resident together.
  // Warm only the draft now; the review model is warmed right before its pass.
  progress('warmup', { percent: 38, message: draftProfile.model });
  const draftWarmStarted = Date.now();
  await warmModel(draftProfile, keepAlive);
  timings.draftWarmMs = Date.now() - draftWarmStarted;
  throwIfAborted(signal);
  progress('translate', { percent: 40, message: `${sourceLang} -> ${targetLang}` });
  const translateStarted = Date.now();
  const translation = await translateCues({
    cues: originalCues,
    sourceLang,
    targetLang,
    reviewMode,
    draftModel: draftProfile.id,
    reviewModel: requestedReview,
    keepAlive,
    glossary: glossaryEntries,
    reviewSampleRate: opts.reviewSampleRate,
    reviewSampleSeed: opts.reviewSampleSeed,
    reviewStratumMs: opts.reviewStratumMs,
    judgeConflicts: opts.judgeConflicts !== false,
    contextWindow: opts.contextWindow,
    hyPromptStyle: opts.hyPromptStyle,
    base: OLLAMA_BASE,
    signal,
    onReviewStart: async () => {
      if (!reviewProfile || reviewProfile.model === draftProfile.model) return;
      progress('translate', { percent: 70, message: `warm ${reviewProfile.model}` });
      const warmStarted = Date.now();
      await warmModel(reviewProfile, keepAlive);
      timings.reviewWarmMs += Date.now() - warmStarted;
      throwIfAborted(signal);
    },
    onJudgeStart: async () => {
      if (!draftProfile || draftProfile.mode !== 'chat-json') return;
      progress('translate', { percent: 89, message: `warm judge ${draftProfile.model}` });
      const warmStarted = Date.now();
      await warmModel(draftProfile, keepAlive);
      timings.judgeWarmMs += Date.now() - warmStarted;
      throwIfAborted(signal);
    },
    onProgress: ({ phase, done, total }) => translateRange(progress, phase, done, total),
  });
  timings.translateMs = Date.now() - translateStarted;
  const breakdown = translation.summary.timing ?? null;
  if (breakdown) {
    timings.translationBreakdown = {
      draftMs: breakdown.draftMs ?? 0,
      reviewMs: breakdown.reviewMs ?? 0,
      judgeMs: breakdown.judgeMs ?? 0,
      judgeAttempts: breakdown.judgeAttempts ?? 0,
      judgeCalls: breakdown.judgeCalls ?? 0,
      draftWarmMs: timings.draftWarmMs,
      reviewWarmMs: timings.reviewWarmMs,
      judgeWarmMs: timings.judgeWarmMs,
      unaccountedMs: Math.max(0, timings.translateMs
        - (breakdown.draftMs ?? 0)
        - (breakdown.reviewMs ?? 0)
        - (breakdown.judgeMs ?? 0)
        - timings.reviewWarmMs
        - timings.judgeWarmMs),
    };
  }
  throwIfAborted(signal);

  const finalItems = translation.cues;

  let previewFile = input;
  try {
    const preview = await ensurePreviewProxy({ input, work, probeData, opts, signal, progress, warnings });
    previewFile = preview.file;
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    warnings.push(`preview transcode failed: ${err?.message || err}`);
  }

  const cues = finalItems.map((item, index) => ({
    id: `c${index + 1}`,
    startMs: item.startMs,
    endMs: item.endMs,
    sourceText: item.sourceText,
    targetText: item.targetText,
    draftText: item.draftText ?? '',
    flags: item.flags ?? [],
    reviewed: Boolean(item.reviewed),
    edited: false,
    fallback: Boolean(item.fallback),
    review: item.review ?? null,
  }));

  const durationMs = Math.round((Number(probeData.duration) || 0) * 1000);
  const videoStream = probeData.streams.find((s) => s.codec_type === 'video');
  const createdAt = new Date().toISOString();

  createTranslationDraft(jobDir, {
    jobId,
    createdAt,
    input,
    sourceLang,
    targetLang,
    subtitleSource,
    durationMs,
    cues,
    machineSummary: translation.summary,
    layout: translation.summary.layout ?? null,
    warnings,
    style: defaultSubtitleStyle(targetLang, opts.stylePreset ?? 'landscape'),
    options: {
      burnMode: opts.burnMode ?? 'hard',
      bilingual: Boolean(opts.bilingual),
      stylePreset: opts.stylePreset ?? 'landscape',
    },
  });

  const prepared = {
    schemaVersion: 1,
    jobId,
    createdAt,
    input,
    outRoot,
    options: { ...opts, input, outRoot },
    sourceLang,
    targetLang,
    experimental: experimentalSource,
    subtitleSource,
    durationMs,
    videoHeight: videoStream?.height ?? null,
    previewFile,
    reviewMode,
    requestedReview,
    keepAlive,
    draftProfile: {
      id: draftProfile.id,
      model: draftProfile.model,
      label: draftProfile.label,
    },
    reviewProfile: reviewProfile
      ? { id: reviewProfile.id, model: reviewProfile.model, label: reviewProfile.label }
      : null,
    reviewPolicy: translation.summary.reviewPolicy ?? null,
    reviewOutcomes: translation.summary.reviewOutcomes ?? {},
    glossary: glossaryEntries,
    asr: asrSummary(asr),
    warnings,
    timings,
    translationSummary: translation.summary,
    layoutSummary: translation.summary.layout ?? null,
    elapsedMs: Date.now() - started,
  };
  writeJsonAtomic(translationPaths(jobDir).prepared, prepared);

  const empty = cues.filter((cue) => !String(cue.targetText ?? '').trim()).length;
  const summary = summarizeTranslation(cues);
  progress('review', { percent: 100, message: 'ready for subtitle calibration' });
  return {
    pending: true,
    calibratable: true,
    jobId,
    jobDir,
    workDir: work,
    exportDir,
    input,
    sourceLang,
    targetLang,
    experimental: experimentalSource,
    subtitleSource,
    durationMs,
    translation: {
      total: cues.length,
      empty,
      fallback: summary.fallback,
      withFlags: summary.flagged,
      flagCounts: summary.flagCounts,
      reviewed: prepared.translationSummary?.reviewed ?? 0,
      draftModel: draftProfile.model,
      reviewModel: reviewProfile?.model ?? null,
      reviewPolicy: translation.summary.reviewPolicy ?? null,
      reviewOutcomes: translation.summary.reviewOutcomes ?? {},
    },
    warnings,
    elapsedMs: prepared.elapsedMs,
  };
}

/**
 * Phase 2: export every artifact from the calibrated draft.
 *
 * @param {string} jobDir
 * @param {{signal?:AbortSignal,onProgress?:Function,allowEmpty?:boolean}} context
 */
export async function exportJob(jobDir, context = {}) {
  const signal = context.signal;
  throwIfAborted(signal);
  const prepared = readPrepared(jobDir);
  const doc = readTranslationDraft(jobDir);
  const cues = sortedCuesForExport(doc.cues).map((cue) => ({ ...cue }));
  const errors = validateForExport(cues, { allowEmpty: Boolean(context.allowEmpty) });
  if (errors.length) {
    const more = errors.length > 1 ? `（共 ${errors.length} 处）` : '';
    throw new Error(`${errors[0]}${more}`);
  }
  const machine = readMachineDraft(jobDir);
  const diff = diffAgainstMachine(cues, machine?.cues ?? []);
  const summary = summarizeTranslation(cues);
  const progress = (stage, extra = {}) => (context.onProgress ?? (() => {}))({ stage, ...extra });
  const started = Date.now();
  const jobId = prepared.jobId;
  const input = path.resolve(prepared.input);
  const work = path.join(jobDir, 'work');
  const exportDir = path.join(jobDir, 'export');
  const options = prepared.options ?? {};
  const sourceLang = prepared.sourceLang;
  const targetLang = prepared.targetLang;
  const burnMode = options.burnMode ?? 'hard';
  const requestedArtifacts = Array.isArray(context.artifacts)
    ? normalizeExportSelection(context.artifacts)
    : null;
  if (requestedArtifacts && !requestedArtifacts.length) {
    throw new Error('请至少选择一种要生成的产物');
  }
  // Callers that do not pass a selection keep the historical full export
  // (CLI/tests). The desktop always passes an explicit selection.
  const selected = new Set(requestedArtifacts ?? [
    'original_video',
    'translated_video',
    'original_srt',
    'translated_srt',
    ...(options.bilingual ? ['bilingual_srt'] : []),
  ]);
  const want = (key) => selected.has(key);
  const timings = { ...(prepared.timings ?? {}), exportMs: 0 };

  progress('export', { percent: 60, message: 'probing' });
  const probeData = await probe(input);
  throwIfAborted(signal);
  // Every artifact is rebuilt from the calibrated cues (the machine draft is
  // never used here).
  const translatedSrt = path.join(work, 'translated.srt');
  fs.writeFileSync(translatedSrt, serializeSrt(cues, { bilingual: false }), 'utf8');
  const originalCopy = path.join(work, 'original.copy.srt');
  fs.writeFileSync(
    originalCopy,
    serializeSrt(cues.map((cue) => ({ ...cue, targetText: cue.sourceText }))),
    'utf8',
  );
  let bilingualSrt = null;
  if (want('bilingual_srt')) {
    bilingualSrt = path.join(work, 'bilingual.srt');
    fs.writeFileSync(bilingualSrt, serializeSrt(cues, { bilingual: true }), 'utf8');
  }

  const audioArgs = audioArgsFor(probeData);
  const styleOptions = { lang: targetLang, preset: options.stylePreset ?? 'landscape' };
  const style = normalizeSubtitleStyle(doc.style, styleOptions);
  const translatedHard = want('translated_video') && burnMode !== 'soft';
  const hardVideoNeeded = translatedHard || want('bilingual_video');
  let encoder = 'libx264';
  if (hardVideoNeeded) {
    try {
      encoder = await chooseVideoEncoder(options.encoder ?? 'auto');
    } catch {
      encoder = 'libx264';
    }
  }
  const burnHard = async ({ subtitle, out, burnStyle, label, basePercent, spanPercent }) => {
    const doBurn = (videoEncoder) => burnSubtitle({
      video: input,
      subtitle,
      out,
      lang: targetLang,
      signal,
      encoder: videoEncoder,
      style: burnStyle,
      audioArgs,
      onProgress: ({ seconds }) => {
        const total = Number(probeData.duration) || 1;
        progress('export', {
          percent: basePercent + Math.round(Math.min(1, seconds / total) * spanPercent),
          message: 'burn',
        });
      },
    });
    progress('export', { percent: basePercent, message: `burning ${label} (${encoder})` });
    try {
      await doBurn(encoder);
    } catch (err) {
      if (encoder === 'libx264') throw err;
      prepared.warnings.push(`hardware encoder ${encoder} failed; fell back to libx264`);
      encoder = 'libx264';
      await doBurn(encoder);
    }
  };

  // Build every artifact in a sibling staging folder. Only a complete export
  // is swapped in, so a failed re-export cannot mix new and old files in the
  // live export folder. A locked folder keeps the staged result for recovery.
  const stagingDir = beginExportStaging(exportDir);
  const stagedPath = (file) => path.join(stagingDir, path.basename(file));
  // Staging copies the previous export so unrelated files survive a failed
  // re-export. Drop old VoxSub-managed products that are not selected this time.
  for (const name of fs.readdirSync(stagingDir)) {
    const stale = (name.startsWith('01_original_with_subs.') && !want('original_video'))
      || (name.startsWith('02_translated_') && !want('translated_video'))
      || (name === '06_bilingual_hardsub.mp4' && !want('bilingual_video'))
      || (name === '03_original.srt' && !want('original_srt'))
      || (name === '04_translated.srt' && !want('translated_srt'))
      || (name === '05_bilingual.srt' && !want('bilingual_srt'));
    if (stale) fs.rmSync(path.join(stagingDir, name), { force: true });
  }
  let published = false;
  try {
    const artifacts = [];
    const artifact1 = path.join(exportDir, `01_original_with_subs${pickMuxContainer(input).ext}`);
    if (want('original_video')) {
      progress('export', { percent: 64, message: 'muxing original subtitles' });
      await muxSubtitle({
        video: input,
        subtitle: originalCopy,
        out: stagedPath(artifact1),
        language: sourceLang,
        signal,
        audioArgs,
      });
      artifacts.push({
        kind: 'original_with_subtitles_video',
        file: artifact1,
        format: path.extname(artifact1).slice(1),
        reused: false,
      });
      throwIfAborted(signal);
    }

    const artifact2 = burnMode === 'soft'
      ? path.join(exportDir, '02_translated_softsub.mkv')
      : path.join(exportDir, '02_translated_hardsub.mp4');
    if (want('translated_video')) {
      if (burnMode === 'soft') {
        progress('export', { percent: 78, message: 'muxing translated subtitles' });
        await muxSubtitle({
          video: input,
          subtitle: translatedSrt,
          out: stagedPath(artifact2),
          language: targetLang,
          signal,
          audioArgs,
        });
      } else {
        const styledSubtitle = path.join(work, 'translated.styled.ass');
        fs.writeFileSync(styledSubtitle, buildAss(cues, style, styleOptions), 'utf8');
        await burnHard({
          subtitle: styledSubtitle,
          out: stagedPath(artifact2),
          burnStyle: style,
          label: 'translated subtitles',
          basePercent: 78,
          spanPercent: 14,
        });
      }
      artifacts.push({
        kind: burnMode === 'soft' ? 'translated_softsub_video' : 'translated_hardsub_video',
        file: artifact2,
        format: path.extname(artifact2).slice(1),
        reused: false,
      });
      throwIfAborted(signal);
    }

    if (want('bilingual_video')) {
      const bilingualVideo = path.join(exportDir, '06_bilingual_hardsub.mp4');
      const bilingualStyle = normalizeSubtitleStyle(
        { ...style, showSourceSubtitle: true },
        styleOptions,
      );
      const bilingualAss = path.join(work, 'bilingual.styled.ass');
      fs.writeFileSync(bilingualAss, buildAss(cues, bilingualStyle, styleOptions), 'utf8');
      await burnHard({
        subtitle: bilingualAss,
        out: stagedPath(bilingualVideo),
        burnStyle: bilingualStyle,
        label: 'bilingual subtitles',
        basePercent: translatedHard ? 91 : 78,
        spanPercent: translatedHard ? 7 : 14,
      });
      artifacts.push({
        kind: 'bilingual_hardsub_video',
        file: bilingualVideo,
        format: 'mp4',
        reused: false,
      });
      throwIfAborted(signal);
    }

    const artifact3 = path.join(exportDir, '03_original.srt');
    const artifact4 = path.join(exportDir, '04_translated.srt');
    if (want('original_srt')) {
      fs.copyFileSync(originalCopy, stagedPath(artifact3));
      artifacts.push({ kind: 'original_subtitle', file: artifact3, format: 'srt', reused: false });
    }
    if (want('translated_srt')) {
      fs.copyFileSync(translatedSrt, stagedPath(artifact4));
      artifacts.push({ kind: 'translated_subtitle', file: artifact4, format: 'srt', reused: false });
    }
    if (bilingualSrt) {
      const artifact5 = path.join(exportDir, '05_bilingual.srt');
      fs.copyFileSync(bilingualSrt, stagedPath(artifact5));
      artifacts.push({ kind: 'bilingual_subtitle', file: artifact5, format: 'srt', reused: false });
    }

    // The desktop preview cannot render mov_text/mkv subtitle tracks inside a
    // <video> element. Point every video artifact at the matching SRT so the
    // renderer can draw an overlay and prove that every cue exists.
    const originalVideo = artifacts.find((a) => a.kind === 'original_with_subtitles_video');
    if (originalVideo && want('original_srt')) originalVideo.subtitleFile = artifact3;
    const translatedVideo = artifacts.find((a) => (
      a.kind === 'translated_hardsub_video' || a.kind === 'translated_softsub_video'
    ));
    if (translatedVideo && burnMode === 'soft' && want('translated_srt')) translatedVideo.subtitleFile = artifact4;

    timings.exportMs = Date.now() - started;
    const exportedAt = new Date().toISOString();
    const elapsedMs = Number(prepared.elapsedMs ?? 0) + timings.exportMs;
    const configPath = path.join(exportDir, '00_翻译配置.md');
    const configText = buildConfigMarkdown({
      prepared,
      calibration: diff,
      summary,
      artifacts,
      timings,
      elapsedMs,
      exportedAt,
      style: hardVideoNeeded ? style : null,
      encoder,
      encodedHardVideo: hardVideoNeeded,
    });
    fs.writeFileSync(stagedPath(configPath), configText, 'utf8');
    artifacts.unshift({ kind: 'job_config', file: configPath, format: 'md', reused: false });

    const manifest = {
      schemaVersion: 1,
      jobId,
      createdAt: prepared.createdAt,
      exportedAt,
      input,
      sourceLang,
      targetLang,
      experimental: Boolean(prepared.experimental),
      subtitleSource: prepared.subtitleSource,
      burnMode,
      encoder: hardVideoNeeded ? encoder : null,
      style: hardVideoNeeded ? { preset: options.stylePreset ?? 'landscape', ...style } : null,
      reviewMode: prepared.reviewMode,
      keepAlive: prepared.keepAlive,
      asrPersistent: Boolean(options.asrPersistent),
      asrWordTimestamps: options.asrWordTimestamps !== false,
      asrGapFill: options.asrGapFill !== false,
      asrBoundaryCalibration: options.asrBoundaryCalibration !== false,
      asrGapRescue: options.asrGapRescue !== false,
      asrWordGapRepair: options.asrWordGapRepair !== false,
      asrTailPad: options.asrTailPad !== false,
      asrShortCueMerge: options.asrShortCueMerge !== false,
      glossary: prepared.glossary ?? [],
      configFile: 'export/00_翻译配置.md',
      timings,
      models: {
        draft: prepared.draftProfile?.model ?? null,
        draftProfile: prepared.draftProfile?.id ?? null,
        review: prepared.reviewProfile?.model ?? null,
        reviewProfile: prepared.reviewProfile?.id ?? null,
        reviewRequested: prepared.requestedReview,
      },
      asr: prepared.asr,
      warnings: prepared.warnings ?? [],
      artifacts: artifacts.map((a) => ({
        ...a,
        file: path.relative(jobDir, a.file).replace(/\\/g, '/'),
        ...(a.subtitleFile
          ? { subtitleFile: path.relative(jobDir, a.subtitleFile).replace(/\\/g, '/') }
          : {}),
      })),
      translation: {
        ...(prepared.translationSummary ?? {}),
        total: summary.total,
        withFlags: summary.flagged,
        flagCounts: summary.flagCounts,
        fallback: summary.fallback,
        edited: summary.edited,
        empty: summary.empty,
        layout: prepared.layoutSummary,
      },
      calibration: {
        revision: 1,
        edited: diff.edited,
        timeAdjusted: diff.timeAdjusted,
        added: diff.added,
        removed: diff.removed,
        empty: summary.empty,
        flagged: summary.flagged,
        exportedAt,
        draft: 'work/translation.json',
        machineDraft: 'work/translation.machine.json',
      },
      elapsedMs,
    };
    fs.writeFileSync(stagedPath(path.join(exportDir, 'manifest.json')), JSON.stringify(manifest, null, 2), 'utf8');

    // Swap only after every artifact + manifest is complete. If Windows refuses
    // the swap (a player holds the old export), publishExportStaging keeps the
    // staged result and throws an error the UI can show as actionable text.
    publishExportStaging(stagingDir, exportDir);
    published = true;
    progress('export', { percent: 100, message: 'done' });
    return {
      jobId,
      jobDir,
      workDir: work,
      exportDir,
      manifest,
      artifacts,
      sourceLang: manifest.sourceLang,
      targetLang: manifest.targetLang,
      experimental: manifest.experimental,
      translation: manifest.translation,
      calibration: manifest.calibration,
    };
  } catch (err) {
    if (!published && !err?.keepExportStaging) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup; the previous export folder is still untouched.
      }
    }
    throw err;
  }
}

/**
 * Backwards-compatible one-shot job (CLI): prepare then export with the
 * machine draft, so the CLI keeps producing the same artifacts.
 */
export async function runJob(opts, context = {}) {
  const prepared = await prepareJob(opts, context);
  return exportJob(prepared.jobDir, {
    signal: context.signal,
    onProgress: context.onProgress,
    allowEmpty: true,
  });
}
