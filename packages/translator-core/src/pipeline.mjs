/** Translation pipeline: draft model -> validation -> optional review model. */

import {
  LANGS,
  DEFAULT_DRAFT_MODEL,
  DEFAULT_REVIEW_MODEL,
  DEFAULT_KEEP_ALIVE,
  JSON_SCHEMA,
  pairKey,
  profileForModel,
  resolveReviewProfile,
} from './config.mjs';
import { chat, generate } from './ollama.mjs';
import { protectTags, restoreTags } from './tags.mjs';
import { validateCue, isHardFailure, countFlags } from './validate.mjs';
import { toPlainText } from './srt.mjs';
import { layoutCues } from './layout.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const err = new Error('canceled');
  err.name = 'AbortError';
  throw err;
}

function normalize(text) {
  return String(text ?? '')
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanPlain(text) {
  return normalize(text)
    .replace(/^(翻译|译文|Translation)\s*[:：]\s*/i, '')
    .trim();
}

/**
 * Parse an optional user glossary. Accepted line formats:
 *   source=target
 *   source => target
 * Blank lines and lines starting with # are ignored.
 */
export function parseGlossary(raw, limit = 50) {
  const lines = Array.isArray(raw) ? raw : String(raw ?? '').split(/\r?\n/);
  const entries = [];
  for (const line of lines) {
    const text = String(line ?? '').trim().replace(/^[-*]\s*/, '');
    if (!text || text.startsWith('#')) continue;
    const match = text.match(/^(.+?)\s*(?:=>|=)\s*(.+)$/);
    if (!match) continue;
    const source = match[1].trim();
    const target = match[2].trim();
    if (!source || !target) continue;
    entries.push({ source, target });
    if (entries.length >= limit) break;
  }
  return entries;
}

function glossaryInstruction(entries, lang = 'en') {
  if (!entries?.length) return '';
  const pairs = entries.map((item) => `${item.source} => ${item.target}`).join('; ');
  if (lang === 'zh') {
    return `术语保持一致：同一个原词必须使用同一个译法。术语表（必须遵守）：${pairs}。`;
  }
  return `Keep terminology consistent: use the same translation for the same source term. Glossary (must follow): ${pairs}.`;
}

function parseJsonLoose(text) {
  let s = String(text ?? '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first >= 0 && last > first) s = s.slice(first, last + 1);
  return JSON.parse(s);
}

function languageRules(sourceLang, targetLang) {
  const rules = [];
  if (sourceLang === 'th') {
    rules.push(
      'The source is Thai: Thai has no spaces between words and little punctuation. '
      + 'Do not merge cues, do not drop particles (ครับ/ค่ะ/นะ/สิ) that carry tone or politeness, '
      + 'and do not invent words that are not in the cue.',
    );
  }
  if (targetLang === 'th') {
    rules.push(
      'The target is Thai: write natural Thai without spaces between words, '
      + 'keep names as Thai transliterations, and never return an empty string.',
    );
  }
  if (targetLang === 'zh') {
    rules.push(
      'The target is Simplified Chinese: use concise subtitle Chinese, keep proper nouns consistent, '
      + 'and never return an empty string.',
    );
  }
  return rules;
}

function batchSystem(sourceLang, targetLang, n, glossary = []) {
  return [
    'You are a professional subtitle translator.',
    `Translate each numbered ${LANGS[sourceLang].name} cue into ${LANGS[targetLang].name}.`,
    'Keep the meaning, tone, names, numbers and units. Do not merge or split cues.',
    'Every cue must receive a non-empty translation. Never skip a cue and never return "".',
    'Keep terminology consistent across cues: the same source term must use the same translation.',
    ...languageRules(sourceLang, targetLang),
    glossaryInstruction(glossary, 'en'),
    'Do not add explanations or commentary.',
    `Return JSON only with exactly ${n} translations in this shape: {"translations":[{"id":1,"text":"..."}]}.`,
    'The id must be the number shown before each cue.',
  ].filter(Boolean).join(' ');
}

function batchUser(items) {
  return items.map((item, i) => `${i + 1}. ${item.protected.text}`).join('\n');
}

function extractMap(content) {
  const parsed = parseJsonLoose(content);
  const arr = Array.isArray(parsed.translations) ? parsed.translations : [];
  const map = new Map();
  for (const item of arr) {
    const id = Number(item?.id);
    const text = normalize(item?.text);
    if (Number.isInteger(id) && text) map.set(id, text);
  }
  return map;
}

async function translateBatchChat({ base, profile, items, sourceLang, targetLang, keepAlive, glossary = [] }) {
  const n = items.length;
  const messages = [
    { role: 'system', content: batchSystem(sourceLang, targetLang, n, glossary) },
    { role: 'user', content: batchUser(items) },
  ];
  const started = Date.now();
  let lastError = null;
  let attempts = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    attempts = attempt;
    try {
      const res = await chat({
        base,
        model: profile.model,
        messages,
        format: JSON_SCHEMA,
        think: profile.think,
        temperature: attempt > 1 ? Math.min(0.6, profile.temperature + 0.25) : profile.temperature,
        numCtx: profile.numCtx,
        // Thai output needs far more tokens per cue than Chinese/English.
        numPredict: Math.max(1024, n * (targetLang === 'th' ? 600 : 350)),
        keepAlive,
      });
      const content = res.message?.content ?? '';
      let map;
      try {
        map = extractMap(content);
      } catch (err) {
        lastError = err;
        await sleep(800);
        continue;
      }
      const missing = [];
      for (let i = 1; i <= n; i++) if (!map.has(i)) missing.push(i);
      if (!missing.length) {
        return {
          outputs: items.map((_, i) => map.get(i + 1) ?? null),
          jsonOk: true,
          attempts,
          latencyMs: Date.now() - started,
        };
      }
      lastError = new Error(`missing ids: ${missing.join(',')}`);
      if (content) messages.push({ role: 'assistant', content });
      messages.push({
        role: 'user',
        content: `Your previous answer missed ids: ${missing.join(', ')}. Return the complete JSON again with all ${n} items. Translate only, no explanation.`,
      });
    } catch (err) {
      lastError = err;
      await sleep(800);
    }
  }
  return {
    outputs: items.map(() => null),
    jsonOk: false,
    attempts,
    latencyMs: Date.now() - started,
    error: String(lastError?.message ?? lastError),
  };
}

async function translateSingleChat({ base, profile, item, sourceLang, targetLang, keepAlive, glossary = [] }) {
  const messages = [
    { role: 'system', content: batchSystem(sourceLang, targetLang, 1, glossary) },
    { role: 'user', content: `1. ${item.protected.text}` },
  ];
  const started = Date.now();
  let lastError = null;
  // Two rounds: JSON first, then a plain-text retry at a higher temperature.
  // An empty cue is a hard failure for subtitles, so keep trying once more.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const temperature = attempt === 1
      ? profile.temperature
      : Math.min(0.7, profile.temperature + 0.3);
    try {
      const res = await chat({
        base,
        model: profile.model,
        messages,
        format: JSON_SCHEMA,
        think: profile.think,
        temperature,
        numCtx: profile.numCtx,
        numPredict: Math.min(profile.numPredict, 1024),
        keepAlive,
      });
      const content = res.message?.content ?? '';
      try {
        const map = extractMap(content);
        const text = map.get(1);
        if (text) return { text, jsonOk: true, latencyMs: Date.now() - started };
        lastError = new Error('empty translation');
      } catch (err) {
        lastError = err;
      }
      const plain = await chat({
        base,
        model: profile.model,
        messages,
        think: profile.think,
        temperature,
        numCtx: profile.numCtx,
        numPredict: 768,
        keepAlive,
      });
      const text = normalize(plain.message?.content ?? '');
      if (text) return { text, jsonOk: false, latencyMs: Date.now() - started };
      lastError = new Error('empty translation');
    } catch (err) {
      lastError = err;
      await sleep(600);
    }
  }
  return {
    text: '',
    jsonOk: false,
    latencyMs: Date.now() - started,
    error: String(lastError?.message ?? lastError),
  };
}

function hyPrompt(item, context, sourceLang, targetLang, glossary = []) {
  const target = LANGS[targetLang];
  if (targetLang === 'zh') {
    const terms = glossaryInstruction(glossary, 'zh');
    if (context) {
      return `${terms ? `${terms}\n` : ''}${context}\n参考上面的信息，把下面的文本翻译成中文，注意不需要翻译上文，也不要额外解释：\n\n${item.protected.text}`;
    }
    return `${terms ? `${terms}\n` : ''}将以下文本翻译为中文，注意只需要输出翻译后的结果，不要额外解释：\n\n${item.protected.text}`;
  }
  if (sourceLang === 'zh') {
    const terms = glossaryInstruction(glossary, 'zh');
    return `${terms ? `${terms}\n` : ''}将以下文本翻译为${target.native}，注意只需要输出翻译后的结果，不要额外解释：\n\n${item.protected.text}`;
  }
  const terms = glossaryInstruction(glossary, 'en');
  if (context) {
    return `${terms ? `${terms}\n` : ''}${context}\nUsing the context above, translate the following segment into ${target.name}. Do not translate the context and do not add explanations.\n\n${item.protected.text}`;
  }
  return `${terms ? `${terms}\n` : ''}Translate the following segment into ${target.name}, without additional explanation.\n\n${item.protected.text}`;
}

function translateGemmaPrompt(item, sourceLang, targetLang, glossary = []) {
  const source = LANGS[sourceLang];
  const target = LANGS[targetLang];
  const lines = [
    `You are a professional ${source.name} (${source.code}) to ${target.name} (${target.code}) translator.`,
    `Your goal is to accurately convey the meaning and nuances of the original ${source.name} text while adhering to ${target.name} grammar, vocabulary, and cultural sensitivities.`,
    'Keep terminology consistent across cues: the same source term must use the same translation.',
  ];
  const terms = glossaryInstruction(glossary, 'en');
  if (terms) lines.push(terms);
  lines.push(
    `Produce only the ${target.name} translation, without any additional explanations or commentary. Please translate the following ${source.name} text into ${target.name}:`,
    '',
    '',
    item.protected.text,
  );
  return lines.join('\n');
}

function genericPlainPrompt(item, context, sourceLang, targetLang, glossary = []) {
  const target = LANGS[targetLang];
  const terms = glossaryInstruction(glossary, 'en');
  if (context) {
    return `${terms ? `${terms}\n` : ''}${context}\nUsing the context above, translate the following segment into ${target.name}. Output only the translation, no explanations.\n\n${item.protected.text}`;
  }
  return `${terms ? `${terms}\n` : ''}Translate the following segment into ${target.name}. Output only the translation, no explanations.\n\n${item.protected.text}`;
}

function plainPrompt(profile, item, context, sourceLang, targetLang, glossary = []) {
  if (profile.id === 'hy-mt-7b') return hyPrompt(item, context, sourceLang, targetLang, glossary);
  if (profile.id === 'translategemma-4b') return translateGemmaPrompt(item, sourceLang, targetLang, glossary);
  return genericPlainPrompt(item, context, sourceLang, targetLang, glossary);
}

async function translatePlain({ base, profile, item, context, sourceLang, targetLang, keepAlive, glossary = [] }) {
  const started = Date.now();
  try {
    const res = await generate({
      base,
      model: profile.model,
      prompt: plainPrompt(profile, item, context, sourceLang, targetLang, glossary),
      temperature: profile.temperature,
      numCtx: profile.numCtx,
      numPredict: profile.numPredict,
      keepAlive,
    });
    return { text: cleanPlain(res.response ?? ''), latencyMs: Date.now() - started };
  } catch (err) {
    return { text: '', latencyMs: Date.now() - started, error: String(err?.message ?? err) };
  }
}

function buildBatches(items, profile, sourceLang, targetLang) {
  // Thai tokenizes into more tokens per character; smaller batches avoid
  // truncated JSON and empty ids on a 4B model.
  const thai = sourceLang === 'th' || targetLang === 'th';
  const batchSize = Math.max(1, Math.min(profile.batchSize ?? 4, thai ? 4 : 99));
  const maxChars = Math.max(80, Math.min(profile.maxBatchChars ?? 500, thai ? 400 : 99999));
  const batches = [];
  let cur = [];
  let chars = 0;
  for (const item of items) {
    if (cur.length >= batchSize || (cur.length && chars + item.protected.text.length > maxChars)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(item);
    chars += item.protected.text.length;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

async function reviewCue({ base, profile, item, context, sourceLang, targetLang, keepAlive, glossary = [] }) {
  if (profile.mode === 'plain-per-cue') {
    return translatePlain({ base, profile, item, context, sourceLang, targetLang, keepAlive, glossary });
  }
  return translateSingleChat({ base, profile, item, sourceLang, targetLang, keepAlive, glossary });
}

/**
 * @param {{
 *   cues: {text:string,startMs:number,endMs:number}[],
 *   sourceLang: string,
 *   targetLang: string,
 *   base?: string,
 *   reviewMode?: 'off'|'flagged'|'all',
 *   draftModel?: string,
 *   reviewModel?: string,
 *   glossary?: string|{source:string,target:string}[],
 *   onReviewStart?: (profile:object)=>Promise<void>|void,
 *   onProgress?: (event:{phase:string,done:number,total:number})=>void
 * }} opts
 */
export async function translateCues({
  cues,
  sourceLang,
  targetLang,
  base = 'http://127.0.0.1:11434',
  reviewMode = 'flagged',
  draftModel = DEFAULT_DRAFT_MODEL,
  reviewModel = DEFAULT_REVIEW_MODEL,
  keepAlive = DEFAULT_KEEP_ALIVE,
  glossary = [],
  signal,
  onProgress = () => {},
  onReviewStart = null,
}) {
  throwIfAborted(signal);
  if (sourceLang === targetLang) throw new Error('source and target languages are identical');
  const glossaryEntries = Array.isArray(glossary) ? glossary : parseGlossary(glossary);
  const draftProfile = profileForModel(draftModel);
  const reviewProfile = reviewMode === 'off'
    ? null
    : resolveReviewProfile(sourceLang, targetLang, reviewModel);
  const items = cues.map((cue, i) => {
    const plain = toPlainText(cue.text);
    const protectedText = protectTags(plain);
    return {
      id: i + 1,
      startMs: cue.startMs,
      endMs: cue.endMs,
      sourceText: plain,
      protected: protectedText,
      draftText: '',
      targetText: '',
      flags: [],
      reviewed: false,
      reviewModel: null,
      fallback: false,
      draftJsonOk: false,
      draftAttempts: 0,
      draftMs: 0,
      reviewMs: 0,
      error: null,
    };
  });

  // 1. Draft with the selected chat model, batch JSON.
  const batches = buildBatches(items, draftProfile, sourceLang, targetLang);
  let done = 0;
  for (const batch of batches) {
    throwIfAborted(signal);
    const started = Date.now();
    const result = await translateBatchChat({
      base,
      profile: draftProfile,
      items: batch,
      sourceLang,
      targetLang,
      keepAlive,
      glossary: glossaryEntries,
    });
    let outputs = result.outputs;
    if (!result.jsonOk || outputs.some((x) => !x)) {
      for (let i = 0; i < batch.length; i++) {
        if (outputs[i]) continue;
        const single = await translateSingleChat({
          base,
          profile: draftProfile,
          item: batch[i],
          sourceLang,
          targetLang,
          keepAlive,
          glossary: glossaryEntries,
        });
        outputs[i] = single.text;
        batch[i].draftJsonOk = single.jsonOk;
        batch[i].draftAttempts = 1;
        batch[i].draftMs = single.latencyMs;
        if (single.error) batch[i].error = single.error;
      }
    }
    for (let i = 0; i < batch.length; i++) {
      batch[i].draftText = outputs[i] ?? '';
      if (!batch[i].draftMs) batch[i].draftMs = Math.round((Date.now() - started) / batch.length);
      if (batch[i].draftAttempts === 0) batch[i].draftAttempts = result.attempts;
      if (result.jsonOk && outputs[i]) batch[i].draftJsonOk = true;
    }
    done += batch.length;
    onProgress({ phase: 'draft', done, total: items.length });
  }
  throwIfAborted(signal);

  // 2. Restore protected tags and validate the draft.
  for (const item of items) {
    const restored = restoreTags(item.draftText, item.protected.tokens);
    item.targetText = restored.text;
    item.flags = validateCue({
      source: item.sourceText,
      target: item.targetText,
      targetLang,
      missingTags: restored.missing,
    });
  }

  const translatedCount = items.filter((item) => item.targetText.trim()).length;
  if (!translatedCount) {
    throw new Error(
      `translation produced no text with ${draftProfile.model}; check that the Ollama model is pulled and can answer JSON`,
    );
  }

  // 3. Review with the selected review model. `auto` keeps the blind-test routing.
  if (reviewMode !== 'off' && reviewProfile) {
    let reviewed = 0;
    const reviewTotal = items.filter((item) => reviewMode === 'all' || item.flags.length > 0).length;
    if (reviewTotal > 0 && typeof onReviewStart === 'function') {
      await onReviewStart(reviewProfile);
      throwIfAborted(signal);
    }
    for (let i = 0; i < items.length; i++) {
      throwIfAborted(signal);
      const item = items[i];
      const needsReview = reviewMode === 'all' || item.flags.length > 0;
      if (!needsReview) continue;
      const context = items
        .slice(Math.max(0, i - 2), i)
        .map((x) => x.sourceText)
        .join('\n')
        .slice(-400);
      const res = await reviewCue({
        base,
        profile: reviewProfile,
        item,
        context,
        sourceLang,
        targetLang,
        keepAlive,
        glossary: glossaryEntries,
      });
      item.reviewMs = res.latencyMs;
      item.reviewModel = reviewProfile.id;
      if (!res.text) {
        item.error = res.error || 'review returned empty';
        reviewed++;
        onProgress({ phase: 'review', done: reviewed, total: Math.max(1, reviewTotal) });
        continue;
      }
      const restored = restoreTags(res.text, item.protected.tokens);
      const newFlags = validateCue({
        source: item.sourceText,
        target: restored.text,
        targetLang,
        missingTags: restored.missing,
      });
      if (!isHardFailure(newFlags)) {
        item.targetText = restored.text;
        item.flags = newFlags;
        item.reviewed = true;
      }
      reviewed++;
      onProgress({ phase: 'review', done: reviewed, total: Math.max(1, reviewTotal) });
    }
  }

  throwIfAborted(signal);

  // 4. Never emit an empty cue: keep the source text and flag it for manual
  //    calibration instead of producing a blank subtitle line.
  const fallbackIds = [];
  for (const item of items) {
    if (String(item.targetText ?? '').trim()) continue;
    const source = String(item.sourceText ?? '').trim();
    if (!source) continue;
    item.targetText = source;
    item.fallback = true;
    item.flags = (item.flags ?? []).filter((flag) => flag.code !== 'empty');
    item.flags.push({ code: 'source_fallback', detail: 'empty translation; source text kept' });
    fallbackIds.push(item.id);
  }
  if (fallbackIds.length) {
    onProgress({ phase: 'fallback', done: fallbackIds.length, total: items.length });
  }

  // 5. Layout: line wrapping, CPS, minimum duration.
  const laidOut = layoutCues(items, { targetLang });
  const finalItems = laidOut.cues;

  // 6. Final summary.
  const summaries = finalItems.map((item) => ({
    id: item.id,
    startMs: item.startMs,
    endMs: item.endMs,
    sourceText: item.sourceText,
    targetText: item.targetText,
    draftText: item.draftText,
    lines: item.lines,
    flags: item.flags,
    layoutFlags: item.layoutFlags,
    reviewed: item.reviewed,
    reviewModel: item.reviewModel,
    fallback: Boolean(item.fallback),
    draftJsonOk: item.draftJsonOk,
    draftAttempts: item.draftAttempts,
    draftMs: item.draftMs,
    reviewMs: item.reviewMs,
    error: item.error,
  }));
  return {
    cues: summaries,
    summary: {
      total: finalItems.length,
      reviewed: finalItems.filter((x) => x.reviewed).length,
      withFlags: finalItems.filter((x) => x.flags.length > 0).length,
      fallback: finalItems.filter((x) => x.fallback).length,
      flagCounts: countFlags(finalItems),
      draftModel: draftProfile.model,
      draftProfile: draftProfile.id,
      reviewModel: reviewProfile?.model ?? null,
      reviewProfile: reviewProfile?.id ?? null,
      reviewPolicy: reviewMode,
      glossaryCount: glossaryEntries.length,
      pair: pairKey(sourceLang, targetLang),
      layout: laidOut.summary,
    },
  };
}
