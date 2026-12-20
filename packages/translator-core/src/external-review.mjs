/**
 * External subtitle review (for example: manually upload a TXT to an AI chat,
 * bring the revised bilingual SRT back, validate and apply only accepted
 * translation changes).
 *
 * The review package lives in `work/ai-chat-review/`, never in `export/`.
 * `exportJob` keeps rendering every artifact from the calibrated draft, so an
 * imported SRT is never copied straight into the final folder.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { formatTimestamp, parseSrt, serializeSrt } from './srt.mjs';
import {
  readPrepared,
  readTranslationDraft,
  saveTranslationDraft,
  sortedCuesForExport,
  translationPaths,
  writeJsonAtomic,
} from './translation-store.mjs';

export const EXTERNAL_REVIEW_SCHEMA_VERSION = 1;
export const EXTERNAL_REVIEW_DIRNAME = 'ai-chat-review';
export const EXTERNAL_REVIEW_SRT_NAME = 'candidate.bilingual.srt';
export const EXTERNAL_REVIEW_TXT_NAME = 'ai-chat-review.txt';
export const EXTERNAL_REVIEW_STATE_NAME = 'state.json';
export const MAX_EXTERNAL_REVIEW_BYTES = 20 * 1024 * 1024;

export const EXTERNAL_REVIEW_PROMPT = [
  '请检查我上传的 VoxSub AI chat 检查稿（双语字幕）。',
  '只允许修改译文；原文、时间码、字幕条数和先后顺序全部锁定，不能增删、合并、拆分或移动字幕。',
  '请直接输出修改后的完整双语 SRT，生成可下载的srt文件，不要解释、不要前言，也不要用 Markdown 代码块包裹。没有需要修改的条目就原样输出。',
].join('\n');

/** Every prompt ends with this phrase so the AI chat returns a downloadable SRT. */
export const EXTERNAL_REVIEW_PROMPT_TAIL = '生成可下载的srt文件';

function reviewGlossary(glossary) {
  if (!Array.isArray(glossary)) return [];
  const entries = [];
  for (const item of glossary) {
    const source = String(item?.source ?? '').trim();
    const target = String(item?.target ?? '').trim();
    if (source && target) entries.push({ source, target });
  }
  return entries;
}

function glossaryPromptLines(glossary) {
  const entries = reviewGlossary(glossary);
  if (!entries.length) return [];
  return [
    '【术语表（必须遵守）：原文中出现以下原词时，必须统一使用对应的译词】',
    ...entries.map((entry) => `- ${entry.source} => ${entry.target}`),
  ];
}

/**
 * The copied AI chat prompt. With a task glossary the table is inserted
 * between the locked-field rule and the output instruction, so the prompt
 * still ends with the original final sentence and "生成可下载的srt文件".
 */
export function buildExternalReviewPrompt(glossary = []) {
  const entries = reviewGlossary(glossary);
  if (!entries.length) return EXTERNAL_REVIEW_PROMPT;
  const lines = EXTERNAL_REVIEW_PROMPT.split('\n');
  return [
    ...lines.slice(0, -1),
    '',
    ...glossaryPromptLines(entries),
    '',
    lines[lines.length - 1],
  ].join('\n');
}

function readTaskGlossary(jobDir) {
  try {
    return reviewGlossary(readPrepared(jobDir).glossary);
  } catch {
    // Old test fixtures and partially prepared jobs have no prepared.json.
    return [];
  }
}

function sameGlossary(left, right) {
  return JSON.stringify(reviewGlossary(left)) === JSON.stringify(reviewGlossary(right));
}

/** Save the edited term table into the task's prepared.json (glossary only). */
export function saveTaskGlossary(jobDir, glossary) {
  const prepared = readPrepared(jobDir);
  const entries = reviewGlossary(glossary);
  writeJsonAtomic(translationPaths(jobDir).prepared, { ...prepared, glossary: entries });
  return entries;
}

export class ExternalReviewError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ExternalReviewError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new ExternalReviewError(code, message, details);
}

export function externalReviewPaths(jobDir) {
  const dir = path.join(jobDir, 'work', EXTERNAL_REVIEW_DIRNAME);
  return {
    dir,
    srt: path.join(dir, EXTERNAL_REVIEW_SRT_NAME),
    txt: path.join(dir, EXTERNAL_REVIEW_TXT_NAME),
    state: path.join(dir, EXTERNAL_REVIEW_STATE_NAME),
  };
}

function writeTextAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.rmSync(file, { force: true });
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Best-effort cleanup; the previous file stays untouched until rename succeeds.
    }
    throw err;
  }
}

/** Same ordering and text trimming as the bilingual SRT export. */
function canonicalReviewCues(cues) {
  return sortedCuesForExport(cues).map((cue) => ({
    id: cue.id,
    startMs: cue.startMs,
    endMs: cue.endMs,
    sourceText: String(cue.sourceText ?? '').trim(),
    targetText: String(cue.targetText ?? '').trim(),
  }));
}

export function externalReviewFingerprint(cues) {
  const canonical = canonicalReviewCues(cues).map((cue) => ({
    id: cue.id,
    startMs: cue.startMs,
    endMs: cue.endMs,
    sourceText: cue.sourceText,
    targetText: cue.targetText,
  }));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ version: EXTERNAL_REVIEW_SCHEMA_VERSION, cues: canonical }))
    .digest('hex');
}

export function readExternalReviewState(jobDir) {
  const file = externalReviewPaths(jobDir).state;
  if (!fs.existsSync(file)) return null;
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (
      !state
      || state.schemaVersion !== EXTERNAL_REVIEW_SCHEMA_VERSION
      || typeof state.fingerprint !== 'string'
      || !Number.isFinite(state.count)
    ) {
      return null;
    }
    return state;
  } catch {
    return null;
  }
}

function buildReviewTxt(meta, srtBody) {
  const glossaryLines = glossaryPromptLines(meta.glossary);
  return [
    'VoxSub 双语字幕检查稿（AI chat 用）',
    `任务编号：${meta.jobId ?? '-'}`,
    `版本指纹：${meta.fingerprint.slice(0, 16)}`,
    `字幕条数：${meta.count}`,
    `语言方向：${meta.sourceLang || 'auto'} → ${meta.targetLang || 'unknown'}`,
    '',
    '【给 AI chat 的检查要求】',
    '1. 逐条对照原文和译文，只修改译文：修正漏译、错译、不通顺和术语不一致。不要润色或改动原文。',
    '2. 硬性规则：只能改译文。原文、时间码、字幕条数和先后顺序全部锁定；不能增删、合并、拆分或移动字幕。',
    '3. 请直接输出一份完整的双语 SRT：每条保留原稿的序号行、时间码行、原文和修改后的译文；生成可下载的srt文件，不要输出解释、前言或 Markdown 代码块。',
    '4. 不需要修改的条目请原样保留。',
    '',
    ...(glossaryLines.length ? [...glossaryLines, ''] : []),
    '生成可下载的srt文件。',
    '',
    '========== 双语 SRT 原稿开始 ==========',
    '',
    srtBody.trimEnd(),
    '',
    '========== 双语 SRT 原稿结束 ==========',
    '',
  ].join('\n');
}

/** A review preview for the calibration UI; safe to call when no package exists. */
export function describeExternalReview(jobDir, cues) {
  const state = readExternalReviewState(jobDir);
  if (!state) return { exists: false };
  const paths = externalReviewPaths(jobDir);
  const glossary = readTaskGlossary(jobDir);
  let fresh = false;
  try {
    fresh = externalReviewFingerprint(cues) === state.fingerprint && sameGlossary(state.glossary, glossary);
  } catch {
    fresh = false;
  }
  return {
    exists: true,
    generatedAt: state.generatedAt ?? null,
    count: state.count,
    stale: !fresh,
    lastApplied: state.lastApplied ?? null,
    files: { srt: paths.srt, txt: paths.txt },
    prompt: buildExternalReviewPrompt(glossary),
    glossary,
  };
}

/**
 * Write the bilingual SRT candidate and the AI chat review TXT for the current
 * draft. Does not touch `export/`; the final folder is still built by exportJob.
 */
export function prepareExternalReview(jobDir, { now = new Date() } = {}) {
  const doc = readTranslationDraft(jobDir);
  const cues = canonicalReviewCues(doc.cues);
  const glossary = readTaskGlossary(jobDir);
  if (!cues.length) {
    fail('REVIEW_NO_CUES', '没有可检查的字幕，请先在翻译/校准阶段生成字幕。');
  }
  const broken = cues.findIndex((cue) => (
    /\n[ \t]*\n/.test(cue.sourceText) || /\n[ \t]*\n/.test(cue.targetText)
  ));
  if (broken >= 0) {
    fail(
      'REVIEW_TEXT_UNSUPPORTED',
      `第 ${broken + 1} 条字幕文本包含空行，SRT 无法可靠解析。请先在校准页把该条改为连续文本，再生成检查稿。`,
      { index: broken + 1 },
    );
  }

  const pathSet = externalReviewPaths(jobDir);
  const fingerprint = externalReviewFingerprint(cues);
  const generatedAt = now.toISOString();
  const state = {
    schemaVersion: EXTERNAL_REVIEW_SCHEMA_VERSION,
    jobId: doc.jobId ?? null,
    generatedAt,
    count: cues.length,
    fingerprint,
    sourceLang: doc.sourceLang ?? null,
    targetLang: doc.targetLang ?? null,
    glossary,
    lastApplied: null,
  };
  const srtBody = serializeSrt(cues, { bilingual: true });
  const txtBody = buildReviewTxt(state, srtBody);
  writeTextAtomic(pathSet.srt, srtBody);
  writeTextAtomic(pathSet.txt, txtBody);
  writeJsonAtomic(pathSet.state, state);
  return state;
}

function stripOuterFence(input) {
  const match = input.match(/```[^\n]*\n([\s\S]*?)\n```/);
  if (match && match[1].includes('-->')) return match[1].trim();
  return input;
}

function oneLine(value, max = 160) {
  const flat = String(value ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function timeRange(cue) {
  return `${formatTimestamp(cue.startMs)} --> ${formatTimestamp(cue.endMs)}`;
}

function parseFailureReason(err) {
  const message = String(err?.message || err);
  if (message.includes('missing timestamp line')) return '缺少有效的时间码行';
  if (message.includes('end time is before start time')) return '结束时间早于开始时间';
  return message;
}

function reviewIssue(code, message, extra = {}) {
  return { code, message, ...extra };
}

/**
 * Accept plain SRT, a fenced code block, or a copy of the whole review TXT.
 * The latter has prose blocks before/after the cue blocks; only blocks with a
 * timestamp line become cues. A malformed block is recorded as an issue and
 * the remaining blocks are still inspected, so one bad cue never hides others.
 */
function parseReviewedCues(rawText) {
  const issues = [];
  if (typeof rawText !== 'string') {
    return {
      cues: [],
      issues: [reviewIssue('REVIEW_EMPTY_TEXT', '修订稿内容为空，请重新输出完整的双语 SRT。')],
    };
  }
  let input = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!input) {
    return {
      cues: [],
      issues: [reviewIssue('REVIEW_EMPTY_TEXT', '修订稿内容为空，请重新输出完整的双语 SRT。')],
    };
  }
  input = stripOuterFence(input);

  const blocks = input.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  const cues = [];
  let segment = 0;
  for (const block of blocks) {
    if (!block.includes('-->')) continue;
    segment++;
    try {
      cues.push(...parseSrt(block));
    } catch (err) {
      issues.push(reviewIssue(
        'REVIEW_PARSE',
        `第 ${segment} 段字幕无法解析：${parseFailureReason(err)}。问题片段：“${oneLine(block)}”`,
        {
          segment,
          detail: String(err?.message || err),
        },
      ));
    }
  }
  if (!cues.length && !issues.length) {
    issues.push(reviewIssue(
      'REVIEW_PARSE',
      '没有找到任何带时间码的 SRT 字幕，请按检查稿输出完整的双语 SRT。',
      {
        detail: 'no timestamped SRT cues found',
      },
    ));
  }
  return { cues, issues };
}

/**
 * Match returned cues to the check draft. Exact timecode pairs are matched
 * first so one missing/extra cue never shifts every later comparison; the
 * remaining cues are paired in order so a wrong timecode is still attributed
 * to the cue that occupies that position.
 */
function alignReviewedCues(baseline, parsed) {
  const queues = new Map();
  baseline.forEach((cue, index) => {
    const key = `${cue.startMs}|${cue.endMs}`;
    if (!queues.has(key)) queues.set(key, []);
    queues.get(key).push(index);
  });
  const matched = new Array(parsed.length).fill(-1);
  const used = new Set();
  parsed.forEach((cue, index) => {
    const queue = queues.get(`${cue.startMs}|${cue.endMs}`);
    if (!queue?.length) return;
    const baselineIndex = queue.shift();
    matched[index] = baselineIndex;
    used.add(baselineIndex);
  });
  const remainingBaseline = baseline
    .map((_, index) => index)
    .filter((index) => !used.has(index));
  const remainingParsed = matched
    .map((value, index) => (value < 0 ? index : -1))
    .filter((index) => index >= 0);
  const pairs = Math.min(remainingBaseline.length, remainingParsed.length);
  for (let i = 0; i < pairs; i++) {
    matched[remainingParsed[i]] = remainingBaseline[i];
  }
  return {
    matched,
    missing: remainingBaseline.slice(pairs),
    extra: remainingParsed.slice(pairs),
  };
}

/**
 * A self-contained correction prompt: every issue found in the whole revision
 * plus the locked check draft as the only reference for the next AI answer.
 */
export function buildExternalReviewCorrectionPrompt(baseline, issues, { glossary = [] } = {}) {
  const reference = serializeSrt(baseline, { bilingual: true }).trimEnd();
  const glossaryLines = glossaryPromptLines(glossary);
  return [
    '你上一版回填的 VoxSub AI chat 修订稿未通过校验。下面是在完整检查整份修订稿后发现的全部错误，请一次性全部改正，然后重新输出完整的双语 SRT。',
    '只允许修改译文；原文、时间码、字幕条数和先后顺序全部锁定，不能增删、合并、拆分或移动字幕。',
    ...(glossaryLines.length ? ['', ...glossaryLines] : []),
    '',
    `【修订稿的全部错误（共 ${issues.length} 项）】`,
    ...issues.map((issue, index) => `${index + 1}. ${issue.message}`),
    '',
    '【正确的检查稿（唯一基准，请逐条对照原样保留原文、时间码、字幕条数和先后顺序）】',
    reference,
    '',
    '请直接输出修改后的完整双语 SRT，不要解释、不要前言，也不要用 Markdown 代码块包裹。没有需要修改的条目就原样输出。',
    EXTERNAL_REVIEW_PROMPT_TAIL,
  ].join('\n');
}

/**
 * Validate a returned bilingual SRT against the current draft and describe the
 * translation-only differences. Content problems are collected across the
 * whole revision and thrown together as REVIEW_INVALID with every issue and a
 * copyable correction prompt. Prerequisite problems (not prepared, stale)
 * still use their own code.
 */
export function inspectExternalReview(jobDir, rawText) {
  const state = readExternalReviewState(jobDir);
  if (!state) {
    fail('REVIEW_NOT_PREPARED', '还没有生成检查稿，请先生成双语 SRT 和检查稿 TXT。');
  }
  const doc = readTranslationDraft(jobDir);
  const baseline = canonicalReviewCues(doc.cues);
  if (externalReviewFingerprint(baseline) !== state.fingerprint) {
    fail('REVIEW_STALE', '字幕在生成检查稿后有修改，这份修订稿基于旧版本，请重新生成检查稿。');
  }
  if (!sameGlossary(state.glossary, readTaskGlossary(jobDir))) {
    fail('REVIEW_STALE', '术语表在生成检查稿后有修改，这份修订稿基于旧术语表，请重新生成检查稿。');
  }

  const parsedRevision = parseReviewedCues(rawText);
  const parsed = parsedRevision.cues;
  const issues = [...parsedRevision.issues];
  const isEmpty = issues.some((issue) => issue.code === 'REVIEW_EMPTY_TEXT');

  if (!isEmpty && parsed.length !== baseline.length) {
    issues.push(
      reviewIssue(
        'REVIEW_COUNT',
        `字幕条数不一致：检查稿共 ${baseline.length} 条，修订稿共 ${parsed.length} 条。不能增删、合并、拆分或移动字幕。`,
        { expected: baseline.length, actual: parsed.length },
      ),
    );
  }

  const changes = [];
  const aligned = parsed.length
    ? alignReviewedCues(baseline, parsed)
    : { matched: [], missing: [], extra: [] };

  for (let i = 0; i < parsed.length; i++) {
    const baselineIndex = aligned.matched[i];
    if (baselineIndex < 0) continue;
    const before = baseline[baselineIndex];
    const got = parsed[i];
    const number = baselineIndex + 1;
    if (got.startMs !== before.startMs || got.endMs !== before.endMs) {
      issues.push(reviewIssue(
        'REVIEW_TIME',
        `第 ${number} 条的时间码被改动了：检查稿为 ${timeRange(before)}，修订稿为 ${timeRange(got)}。`,
        { index: number, expected: timeRange(before), actual: timeRange(got) },
      ));
    }
    const text = String(got.text ?? '').trim();
    const source = before.sourceText;
    let proposed;
    if (!source) {
      proposed = text.trim();
    } else if (text === source) {
      proposed = '';
    } else if (text.startsWith(`${source}\n`)) {
      proposed = text.slice(source.length + 1).trim();
    } else {
      issues.push(reviewIssue(
        'REVIEW_SOURCE',
        `第 ${number} 条的原文被改动了（原文锁定）：检查稿原文为“${oneLine(source)}”，修订稿该条文字为“${oneLine(text)}”。`,
        { index: number },
      ));
      continue;
    }
    if (!proposed && before.targetText) {
      issues.push(reviewIssue(
        'REVIEW_TARGET_EMPTY',
        `第 ${number} 条的译文被清空了（原译文为“${oneLine(before.targetText)}”）。请保留或重写译文，不能删除。`,
        { index: number },
      ));
      continue;
    }
    if (proposed !== before.targetText) {
      changes.push({
        id: before.id,
        number,
        startMs: before.startMs,
        endMs: before.endMs,
        sourceText: before.sourceText,
        before: before.targetText,
        proposed,
      });
    }
  }

  for (const baselineIndex of aligned.missing) {
    const cue = baseline[baselineIndex];
    issues.push(reviewIssue(
      'REVIEW_MISSING',
      `缺少检查稿第 ${baselineIndex + 1} 条字幕（时间码 ${timeRange(cue)}，原文为“${oneLine(cue.sourceText, 80)}”）。不能删减、合并或拆分字幕。`,
      { index: baselineIndex + 1 },
    ));
  }
  for (const parsedIndex of aligned.extra) {
    const cue = parsed[parsedIndex];
    issues.push(reviewIssue(
      'REVIEW_EXTRA',
      `修订稿多出第 ${parsedIndex + 1} 条字幕（时间码 ${timeRange(cue)}，内容为“${oneLine(cue.text, 100)}”），检查稿中没有这一条。不能增加、合并或拆分字幕。`,
      { index: parsedIndex + 1 },
    ));
  }

  let previous = -1;
  for (let i = 0; i < parsed.length; i++) {
    const baselineIndex = aligned.matched[i];
    if (baselineIndex < 0) continue;
    if (previous >= 0 && baselineIndex < previous) {
      issues.push(reviewIssue(
        'REVIEW_ORDER',
        `字幕先后顺序被改动了：修订稿中第 ${baselineIndex + 1} 条排在了第 ${previous + 1} 条之前，检查稿中第 ${previous + 1} 条在前。请恢复检查稿的原始顺序。`,
        { index: baselineIndex + 1 },
      ));
    }
    previous = baselineIndex;
  }

  if (issues.length) {
    fail('REVIEW_INVALID', `修订稿未通过校验：共 ${issues.length} 处错误。`, {
      errors: issues,
      prompt: buildExternalReviewCorrectionPrompt(baseline, issues, { glossary: state.glossary }),
      errorCount: issues.length,
      total: baseline.length,
    });
  }

  return {
    fingerprint: state.fingerprint,
    total: baseline.length,
    changedCount: changes.length,
    unchangedCount: baseline.length - changes.length,
    changes,
  };
}

/**
 * Apply only the selected translation changes back to `work/translation.json`.
 * Every selected cue gets `edited: true`; locked fields are never written.
 * The review state keeps its original fingerprint, so it becomes stale after
 * applying and a fresh package must be prepared for another review round.
 */
export function applyExternalReview(jobDir, rawText, selectedIds, { now = new Date() } = {}) {
  const inspection = inspectExternalReview(jobDir, rawText);
  const wanted = new Set((Array.isArray(selectedIds) ? selectedIds : []).map((id) => String(id)));
  const selected = inspection.changes.filter((change) => wanted.has(change.id));
  if (!selected.length) {
    fail('REVIEW_NO_SELECTION', '还没有勾选要应用的修改。');
  }

  const doc = readTranslationDraft(jobDir);
  if (externalReviewFingerprint(doc.cues) !== inspection.fingerprint) {
    fail('REVIEW_STALE', '字幕在生成检查稿后有修改，这份修订稿基于旧版本，请重新生成检查稿。');
  }
  const byId = new Map(selected.map((change) => [change.id, change]));
  let appliedCount = 0;
  const nextCues = doc.cues.map((cue) => {
    const change = byId.get(cue.id);
    if (!change) return cue;
    appliedCount++;
    return { ...cue, targetText: change.proposed, edited: true };
  });
  if (appliedCount !== selected.length) {
    fail('REVIEW_STALE', '字幕在导入后有修改，这份修订稿基于旧版本，请重新生成检查稿。');
  }

  const saved = saveTranslationDraft(jobDir, nextCues);
  const state = readExternalReviewState(jobDir);
  if (state) {
    writeJsonAtomic(externalReviewPaths(jobDir).state, {
      ...state,
      lastApplied: {
        at: now.toISOString(),
        count: appliedCount,
        totalChanges: inspection.changedCount,
      },
    });
  }
  return {
    doc: saved,
    appliedCount,
    review: describeExternalReview(jobDir, saved.cues),
  };
}
