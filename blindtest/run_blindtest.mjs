#!/usr/bin/env node
/**
 * Run the 100-cue blind test against local Ollama models.
 *
 * Usage:
 *   node run_blindtest.mjs
 *   node run_blindtest.mjs --only qwen3.5-4b
 *   node run_blindtest.mjs --limit 10
 *
 * Results are appended to runs/<profile>.jsonl so an interrupted run can resume.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.join(ROOT, 'corpus', 'blindtest.jsonl');
let RUNS = path.join(ROOT, 'runs');
const OLLAMA = 'http://127.0.0.1:11434';

const LANG = {
  zh: { name: 'Chinese (Simplified)', code: 'zh-Hans', native: '中文' },
  th: { name: 'Thai', code: 'th', native: '泰语' },
  ja: { name: 'Japanese', code: 'ja', native: '日语' },
  ko: { name: 'Korean', code: 'ko', native: '韩语' },
  en: { name: 'English', code: 'en', native: '英语' },
};

const PROFILES = [
  {
    id: 'qwen3.5-4b',
    model: 'qwen3.5:4b',
    kind: 'chat-json',
    batchSize: 8,
    maxBatchChars: 700,
    think: false,
    temperature: 0.2,
    numCtx: 8192,
    numPredict: 2048,
  },
  {
    id: 'gemma3-4b',
    model: 'gemma3:4b',
    kind: 'chat-json',
    batchSize: 8,
    maxBatchChars: 700,
    temperature: 0.2,
    numCtx: 8192,
    numPredict: 2048,
  },
  {
    id: 'hy-mt-7b',
    model: 'demonbyron/HY-MT1.5-7B:Q4_K_M',
    kind: 'hy-mt',
    batchSize: 1,
    temperature: 0.3,
    numCtx: 4096,
    numPredict: 512,
  },
  {
    id: 'translategemma-4b',
    model: 'translategemma:4b',
    kind: 'translategemma',
    batchSize: 1,
    temperature: 0.1,
    numCtx: 4096,
    numPredict: 512,
  },
];

const SCRIPT = {
  th: /[\u0E00-\u0E7F]/gu,
  ja: /[\u3040-\u30FF\u4E00-\u9FFF]/gu,
  ko: /[\uAC00-\uD7AF]/gu,
  zh: /[\u4E00-\u9FFF]/gu,
  en: /[A-Za-z]/gu,
};

function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function appendJsonl(file, obj) {
  fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8');
}

function normalize(text) {
  return String(text ?? '')
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseJsonLoose(text) {
  let s = String(text ?? '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first >= 0 && last > first) s = s.slice(first, last + 1);
  return JSON.parse(s);
}

function scriptRatio(text, lang) {
  const chars = [...String(text ?? '')].filter((ch) => /\p{L}/u.test(ch));
  if (!chars.length) return 0;
  const re = new RegExp(SCRIPT[lang].source, 'u');
  const hit = chars.filter((ch) => re.test(ch)).length;
  return hit / chars.length;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestJson(url, body, timeoutMs = 300_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 500)}`);
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

async function chat(profile, messages, opts = {}) {
  const body = {
    model: profile.model,
    stream: false,
    keep_alive: '30m',
    messages,
    options: {
      temperature: profile.temperature,
      num_ctx: profile.numCtx,
      num_predict: opts.numPredict ?? profile.numPredict,
    },
  };
  if (profile.kind === 'chat-json' && profile.think !== undefined) body.think = profile.think;
  if (opts.format) body.format = opts.format;
  return requestJson(`${OLLAMA}/api/chat`, body, opts.timeoutMs ?? 300_000);
}

async function generate(profile, prompt, opts = {}) {
  const body = {
    model: profile.model,
    stream: false,
    keep_alive: '30m',
    prompt,
    options: {
      temperature: profile.temperature,
      num_ctx: profile.numCtx,
      num_predict: opts.numPredict ?? profile.numPredict,
    },
  };
  return requestJson(`${OLLAMA}/api/generate`, body, opts.timeoutMs ?? 300_000);
}

function jsonSchema() {
  return {
    type: 'object',
    properties: {
      translations: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            text: { type: 'string' },
          },
          required: ['id', 'text'],
        },
      },
    },
    required: ['translations'],
  };
}

function batchSystem(srcLang, tgtLang, n) {
  return [
    'You are a professional subtitle translator.',
    `Translate each numbered ${LANG[srcLang].name} cue into ${LANG[tgtLang].name}.`,
    'Keep the meaning, tone, names, numbers and units. Do not merge or split cues.',
    'Do not add explanations or commentary.',
    `Return JSON only with exactly ${n} translations in this shape: {"translations":[{"id":1,"text":"..."}]}.`,
    'The id must be the number shown before each cue.',
  ].join(' ');
}

function batchUser(cues) {
  return cues.map((c, i) => `${i + 1}. ${c.source}`).join('\n');
}

async function chatJsonBatch(profile, cues) {
  const srcLang = cues[0].source_lang;
  const tgtLang = cues[0].target_lang;
  const n = cues.length;
  const messages = [
    { role: 'system', content: batchSystem(srcLang, tgtLang, n) },
    { role: 'user', content: batchUser(cues) },
  ];
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await chat(profile, messages, { format: jsonSchema(), numPredict: Math.max(768, n * 300) });
      const parsed = parseJsonLoose(res.message?.content ?? '');
      const arr = Array.isArray(parsed.translations) ? parsed.translations : [];
      const map = new Map();
      for (const item of arr) {
        const id = Number(item?.id);
        const text = normalize(item?.text);
        if (Number.isInteger(id) && text) map.set(id, text);
      }
      const missing = [];
      for (let i = 1; i <= n; i++) if (!map.has(i)) missing.push(i);
      if (!missing.length) {
        return { outputs: cues.map((_, i) => map.get(i + 1)), jsonOk: true, attempts: attempt, raw: res.message?.content ?? '' };
      }
      lastErr = new Error(`missing ids: ${missing.join(',')}`);
      // Retry with an explicit repair instruction, keeping the prior answer in context.
      if (res.message?.content) messages.push({ role: 'assistant', content: String(res.message.content) });
      messages.push({
        role: 'user',
        content: `Your previous answer missed ids: ${missing.join(', ')}. Return the complete JSON again with all ${n} items. Translate only, no explanation.`,
      });
    } catch (err) {
      lastErr = err;
      await sleep(1200);
    }
  }
  return { outputs: null, jsonOk: false, attempts: 2, error: String(lastErr?.message ?? lastErr) };
}

async function chatJsonSingle(profile, cue) {
  const messages = [
    { role: 'system', content: batchSystem(cue.source_lang, cue.target_lang, 1) },
    { role: 'user', content: `1. ${cue.source}` },
  ];
  const res = await chat(profile, messages, { format: jsonSchema(), numPredict: 768 });
  const parsed = parseJsonLoose(res.message?.content ?? '');
  const item = Array.isArray(parsed.translations) ? parsed.translations[0] : null;
  const text = normalize(item?.text);
  if (!text) throw new Error('single JSON response missing text');
  return text;
}

function hyPrompt(cue, context) {
  const target = LANG[cue.target_lang];
  if (cue.target_lang === 'zh') {
    const head = context ? `${context}\n参考上面的信息，把下面的文本翻译成中文，注意不需要翻译上文，也不要额外解释：` : '将以下文本翻译为中文，注意只需要输出翻译后的结果，不要额外解释：';
    return `${head}\n\n${cue.source}`;
  }
  if (cue.source_lang === 'zh') {
    return `将以下文本翻译为${target.native}，注意只需要输出翻译后的结果，不要额外解释：\n\n${cue.source}`;
  }
  const head = context ? `${context}\nUsing the context above, translate the following segment into ${target.name}. Do not translate the context and do not add explanations.` : `Translate the following segment into ${target.name}, without additional explanation.`;
  return `${head}\n\n${cue.source}`;
}

function translateGemmaPrompt(cue) {
  const s = LANG[cue.source_lang];
  const t = LANG[cue.target_lang];
  return `You are a professional ${s.name} (${s.code}) to ${t.name} (${t.code}) translator. Your goal is to accurately convey the meaning and nuances of the original ${s.name} text while adhering to ${t.name} grammar, vocabulary, and cultural sensitivities.\nProduce only the ${t.name} translation, without any additional explanations or commentary. Please translate the following ${s.name} text into ${t.name}:\n\n\n${cue.source}`;
}

function cleanSpecialized(text) {
  return normalize(text)
    .replace(/^(翻译|译文|Translation)\s*[:：]\s*/i, '')
    .trim();
}

function summarize(profile, records) {
  const ok = records.filter((r) => !r.error && r.output);
  const lat = ok.map((r) => r.latency_ms).sort((a, b) => a - b);
  const p = (q) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(q * lat.length))] : 0);
  const ratios = ok.map((r) => r.output.length / Math.max(1, r.source.length));
  const avgRatio = ratios.length ? ratios.reduce((a, b) => a + b, 0) / ratios.length : 0;
  const scriptBad = ok.filter((r) => scriptRatio(r.output, r.target_lang) < 0.2).length;
  return {
    profile: profile.id,
    model: profile.model,
    total: records.length,
    ok: ok.length,
    errors: records.filter((r) => r.error).length,
    empty: records.filter((r) => !r.error && !r.output?.trim()).length,
    script_bad: scriptBad,
    identical: ok.filter((r) => normalize(r.output) === normalize(r.source)).length,
    avg_length_ratio: Number(avgRatio.toFixed(3)),
    p50_ms: p(0.5),
    p95_ms: p(0.95),
    json_ok: records.filter((r) => r.json_ok).length,
    json_fail: records.filter((r) => r.json_ok === false).length,
    max_batch: Math.max(0, ...records.map((r) => r.batch_size || 1)),
  };
}

async function runProfile(profile, cues) {
  fs.mkdirSync(RUNS, { recursive: true });
  const safe = profile.id.replace(/[^a-zA-Z0-9._-]+/g, '_');
  const outFile = path.join(RUNS, `${safe}.jsonl`);
  const done = new Set();
  if (fs.existsSync(outFile)) {
    for (const rec of readJsonl(outFile)) if (rec.output && !rec.error) done.add(rec.id);
  }
  const pending = cues.filter((c) => !done.has(c.id));
  console.log(`[${profile.id}] pending ${pending.length}/${cues.length}, file=${outFile}`);
  if (!pending.length) return;

  // Warm up with the same options (and context length) before timing.
  try {
    const first = pending[0];
    if (profile.kind === 'chat-json') await chatJsonSingle(profile, first);
    else if (profile.kind === 'hy-mt') await generate(profile, hyPrompt(first, ''));
    else await generate(profile, translateGemmaPrompt(first));
    console.log(`[${profile.id}] warm-up ok`);
  } catch (err) {
    console.error(`[${profile.id}] warm-up failed: ${err.message}`);
  }

  let doneCount = 0;
  if (profile.kind === 'chat-json') {
    // Group by language pair first so one batch never mixes target languages.
    const ordered = [...pending].sort((a, b) => a.pair.localeCompare(b.pair) || a.id.localeCompare(b.id));
    // Dynamic batches so long cues do not blow the context.
    const batches = [];
    let cur = [];
    let chars = 0;
    for (const cue of ordered) {
      const languageChanged = cur.length && (cur[0].source_lang !== cue.source_lang || cur[0].target_lang !== cue.target_lang);
      if (languageChanged || cur.length >= profile.batchSize || (cur.length && chars + cue.source.length > profile.maxBatchChars)) {
        batches.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push(cue);
      chars += cue.source.length;
    }
    if (cur.length) batches.push(cur);

    for (const batch of batches) {
      const started = Date.now();
      let result = await chatJsonBatch(profile, batch);
      let outputs = result.outputs;
      let err = result.error;
      if (!outputs) {
        // Fall back to single-cue calls for this batch.
        outputs = [];
        for (const cue of batch) {
          try {
            outputs.push(await chatJsonSingle(profile, cue));
          } catch (e) {
            outputs.push('');
            if (!err) err = e.message;
          }
        }
      }
      const elapsed = Date.now() - started;
      batch.forEach((cue, i) => {
        const output = outputs?.[i] ?? '';
        const rec = {
          id: cue.id,
          profile: profile.id,
          model: profile.model,
          source_lang: cue.source_lang,
          target_lang: cue.target_lang,
          source: cue.source,
          output,
          latency_ms: Math.round(elapsed / batch.length),
          batch_ms: elapsed,
          batch_size: batch.length,
          json_ok: Boolean(result.jsonOk) && Boolean(output),
          attempts: result.attempts ?? 1,
          error: output ? undefined : (err || 'empty output'),
        };
        appendJsonl(outFile, rec);
      });
      doneCount += batch.length;
      console.log(`[${profile.id}] ${doneCount}/${pending.length} (batch=${batch.length}, ${elapsed}ms)`);
    }
  } else {
    for (const cue of pending) {
      const idx = cues.indexOf(cue);
      let context = '';
      if (profile.kind === 'hy-mt') {
        const prev = [];
        for (let j = idx - 1; j >= 0 && prev.length < 2; j--) {
          if (cues[j].pair === cue.pair) prev.unshift(cues[j].source);
        }
        context = prev.join('\n').slice(-400);
      }
      const started = Date.now();
      let output = '';
      let err = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = profile.kind === 'hy-mt'
            ? await generate(profile, hyPrompt(cue, context))
            : await generate(profile, translateGemmaPrompt(cue));
          output = cleanSpecialized(res.response ?? '');
          if (output) break;
          err = new Error('empty response');
        } catch (e) {
          err = e;
          await sleep(800);
        }
      }
      const elapsed = Date.now() - started;
      appendJsonl(outFile, {
        id: cue.id,
        profile: profile.id,
        model: profile.model,
        source_lang: cue.source_lang,
        target_lang: cue.target_lang,
        source: cue.source,
        output,
        latency_ms: elapsed,
        batch_ms: elapsed,
        batch_size: 1,
        json_ok: null,
        attempts: 1,
        error: output ? undefined : String(err?.message ?? err),
      });
      doneCount++;
      if (doneCount % 10 === 0) console.log(`[${profile.id}] ${doneCount}/${pending.length}`);
    }
  }

  const records = readJsonl(outFile);
  const summary = summarize(profile, records);
  fs.writeFileSync(path.join(RUNS, `${safe}.summary.json`), JSON.stringify(summary, null, 2), 'utf8');
  console.log(`[${profile.id}] summary`, summary);
  try {
    execFileSync('ollama', ['stop', profile.model], { stdio: 'ignore' });
  } catch {
    // Model may already be unloaded; ignore.
  }
}

async function main() {
  const args = process.argv.slice(2);
  const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
  const limitArg = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : 0;
  const corpusPath = args.includes('--corpus') ? path.resolve(args[args.indexOf('--corpus') + 1]) : CORPUS;
  if (args.includes('--out')) RUNS = path.resolve(args[args.indexOf('--out') + 1]);
  if (!fs.existsSync(corpusPath)) throw new Error(`missing corpus: ${corpusPath}`);
  let cues = readJsonl(corpusPath);
  if (limitArg > 0) cues = cues.slice(0, limitArg);
  const list = only ? PROFILES.filter((p) => p.id === only) : PROFILES;
  if (!list.length) throw new Error(`unknown profile: ${only}`);
  for (const profile of list) await runProfile(profile, cues);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
