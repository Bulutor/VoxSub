#!/usr/bin/env node
/**
 * Build anonymized rating sheets from runs/<profile>.jsonl.
 * Model names are hidden in the CSV; the mapping is in blind/key.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.join(ROOT, 'corpus', 'blindtest.jsonl');
let RUNS = path.join(ROOT, 'runs');
let BLIND = path.join(ROOT, 'blind');

const PROFILES = [
  { id: 'qwen3.5-4b', label: 'qwen3.5-4b' },
  { id: 'gemma3-4b', label: 'gemma3-4b' },
  { id: 'hy-mt-7b', label: 'hy-mt-7b' },
  { id: 'translategemma-4b', label: 'translategemma-4b' },
];

function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function cell(value) {
  return String(value ?? '').replace(/\r?\n/g, ' / ').replace(/\t/g, ' ');
}

function csvEscape(value) {
  const s = cell(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function writeCsv(file, rows, columns) {
  const lines = [columns.join(',')];
  for (const row of rows) lines.push(columns.map((c) => csvEscape(row[c])).join(','));
  fs.writeFileSync(file, lines.join('\r\n') + '\r\n', 'utf8');
}

function loadOutputs() {
  const map = new Map();
  for (const p of PROFILES) {
    const file = path.join(RUNS, `${p.id}.jsonl`);
    if (!fs.existsSync(file)) continue;
    for (const rec of readJsonl(file)) {
      if (!map.has(rec.id)) map.set(rec.id, {});
      map.get(rec.id)[p.id] = rec;
    }
  }
  return map;
}

function main() {
  const args = process.argv.slice(2);
  const corpusPath = args.includes('--corpus') ? path.resolve(args[args.indexOf('--corpus') + 1]) : CORPUS;
  if (args.includes('--runs')) RUNS = path.resolve(args[args.indexOf('--runs') + 1]);
  if (args.includes('--out')) BLIND = path.resolve(args[args.indexOf('--out') + 1]);
  fs.mkdirSync(BLIND, { recursive: true });
  const cues = readJsonl(corpusPath);
  const outputs = loadOutputs();
  const rows = [];
  const key = {};

  for (const cue of cues) {
    const recs = outputs.get(cue.id) ?? {};
    // Keep a stable per-cue shuffle so the key and sheets always agree.
    const rng = mulberry32(hash(`${cue.id}|20261107`));
    const order = shuffled(PROFILES.map((p) => p.id), rng);
    const labels = ['A', 'B', 'C', 'D'];
    const mapping = {};
    order.forEach((id, i) => { mapping[labels[i]] = id; });
    key[cue.id] = mapping;

    const row = {
      cue_id: cue.id,
      pair: cue.pair,
      split: cue.split,
      dataset: cue.dataset,
      source_lang: cue.source_lang,
      target_lang: cue.target_lang,
      source: cue.source,
      reference: cue.reference,
      best: '',
      worst: '',
      rank_A: '',
      rank_B: '',
      rank_C: '',
      rank_D: '',
      notes: '',
    };
    for (const label of labels) {
      const id = mapping[label];
      const out = recs[id]?.output;
      row[label] = out && out.trim() ? out : '[空输出]';
    }
    rows.push(row);
  }

  const allColumns = ['cue_id', 'pair', 'split', 'dataset', 'source_lang', 'target_lang', 'source', 'reference', 'A', 'B', 'C', 'D', 'best', 'worst', 'rank_A', 'rank_B', 'rank_C', 'rank_D', 'notes'];
  writeCsv(path.join(BLIND, 'rating_all.csv'), rows, allColumns);

  const thRows = rows.filter((r) => r.target_lang === 'th').map((r) => ({ ...r, reference: '' }));
  writeCsv(path.join(BLIND, 'rating_th.csv'), thRows, allColumns);

  const zhRows = rows.filter((r) => r.target_lang === 'zh');
  writeCsv(path.join(BLIND, 'rating_zh.csv'), zhRows, allColumns);

  const jaKoRows = rows.filter((r) => r.target_lang === 'ja' || r.target_lang === 'ko');
  writeCsv(path.join(BLIND, 'rating_ja_ko.csv'), jaKoRows, allColumns);

  fs.writeFileSync(path.join(BLIND, 'key.json'), JSON.stringify(key, null, 2), 'utf8');
  fs.writeFileSync(path.join(BLIND, 'README.md'), [
    '# Blind rating instructions',
    '',
    '- `rating_th.csv`: target Thai. Reference is intentionally hidden to avoid anchoring; use the Chinese/English source.',
    '- `rating_zh.csv`: target Chinese. The Chinese reference is provided to help adequacy scoring.',
    '- `rating_ja_ko.csv`: target Japanese/Korean; keep for native review or automatic metrics only.',
    '- Do not open `key.json` until scoring is complete.',
    '- For each row, rank the four anonymous candidates from 1 (best) to 4 (worst) and fill `best` / `worst` if useful.',
    '- Use `notes` for omissions, added meaning, wrong names/numbers, or unnatural Thai/Chinese.',
    '',
    `Rows: all=${rows.length}, th=${thRows.length}, zh=${zhRows.length}, ja_ko=${jaKoRows.length}`,
    '',
  ].join('\n'), 'utf8');

  console.log(`wrote ${rows.length} rows; th=${thRows.length}, zh=${zhRows.length}, ja_ko=${jaKoRows.length}`);
}

main();
