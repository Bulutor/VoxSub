/**
 * Pure helpers for the post-translation glossary unification panel.
 * The user enters `source term=unified translation` pairs (also terms that are
 * not in the task glossary). The panel scans sourceText for the source term and
 * automatically finds a similar old rendering inside targetText to replace it.
 * Only targetText changes; the caller owns saving and the locked-field rules.
 */

export function normalizeGlossaryEntries(glossary) {
  if (!Array.isArray(glossary)) return [];
  const seen = new Set();
  const entries = [];
  for (const item of glossary) {
    const source = String(item?.source ?? '').trim();
    const target = String(item?.target ?? '').trim();
    if (!source || !target) continue;
    const key = `${source}\u0000${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ source, target });
  }
  return entries;
}

/** Format the editable term table shown in the panel textarea. */
export function formatGlossaryTable(glossary) {
  return normalizeGlossaryEntries(glossary)
    .map((entry) => `${entry.source}=${entry.target}`)
    .join('\n');
}

/**
 * Parse the editable table: one `source=target` / `source=>target` per line.
 * Blank lines and lines starting with # are ignored, same as Composer glossary.
 */
export function parseGlossaryTable(raw, limit = 50) {
  const entries = [];
  const seen = new Set();
  for (const rawLine of String(raw ?? '').split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*]\s*/, '');
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(.+?)\s*(?:=>|=)\s*(.+)$/);
    if (!match) continue;
    const source = match[1].trim();
    const target = match[2].trim();
    if (!source || !target) continue;
    const key = `${source}\u0000${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ source, target });
    if (entries.length >= limit) break;
  }
  return entries;
}

function lower(value) {
  return String(value ?? '').toLocaleLowerCase();
}

function codePoints(value) {
  return Array.from(lower(value));
}

export function includesTerm(text, term) {
  const needle = String(term ?? '').trim();
  if (!needle) return false;
  return lower(text).includes(lower(needle));
}

/** 1 = identical, 0 = totally different. Used to spot close old wordings. */
function similarity(a, b) {
  const left = Array.from(lower(a));
  const right = Array.from(lower(b));
  if (!left.length && !right.length) return 1;
  if (!left.length || !right.length) return 0;
  if (left.join('') === right.join('')) return 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    for (let j = 1; j <= right.length; j++) {
      current.push(Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      ));
    }
    previous = current;
  }
  return 1 - previous[right.length] / Math.max(left.length, right.length);
}

const AUTO_MIN_SIMILARITY = 0.6;

/**
 * Replace old renderings of a term with the unified translation. The user only
 * supplies the source term and unified translation; the old rendering is found
 * by similarity (for example 蒙面歌手 -> 蒙面歌王), not supplied by the user.
 * Exact unified translations stay untouched. A too-distant translation is left
 * alone so the caller can mark the cue as pending instead of guessing.
 */
export function replaceOldTermWithTarget(text, targetTerm) {
  const source = String(text ?? '');
  const target = String(targetTerm ?? '').trim();
  if (!source || !target) return { text: source, changed: false, replacements: 0 };
  const chars = Array.from(source);
  const targetChars = Array.from(target);
  if (!targetChars.length) return { text: source, changed: false, replacements: 0 };

  const sourceLower = chars.map((char) => char.toLocaleLowerCase());
  const targetLower = targetChars.map((char) => char.toLocaleLowerCase());
  const protectedMask = new Array(chars.length).fill(false);
  for (let i = 0; i + targetLower.length <= sourceLower.length; i++) {
    let exact = true;
    for (let k = 0; k < targetLower.length; k++) {
      if (sourceLower[i + k] !== targetLower[k]) {
        exact = false;
        break;
      }
    }
    if (!exact) continue;
    for (let k = 0; k < targetLower.length; k++) protectedMask[i + k] = true;
  }

  if (targetChars.length < 2) return { text: source, changed: false, replacements: 0 };
  const minLen = Math.max(1, targetChars.length - 2);
  const maxLen = Math.min(chars.length, targetChars.length + 2);
  const candidates = [];
  for (let len = minLen; len <= maxLen; len++) {
    for (let start = 0; start + len <= chars.length; start++) {
      let blocked = false;
      for (let k = 0; k < len; k++) {
        if (protectedMask[start + k]) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const piece = chars.slice(start, start + len).join('');
      if (!/[\p{L}\p{N}]/u.test(piece)) continue;
      const score = similarity(piece, target);
      if (score >= AUTO_MIN_SIMILARITY) candidates.push({ start, end: start + len, len, score });
    }
  }
  if (!candidates.length) return { text: source, changed: false, replacements: 0 };

  candidates.sort((a, b) => b.score - a.score || b.len - a.len || a.start - b.start);
  const picked = [];
  for (const candidate of candidates) {
    if (picked.some((item) => candidate.start < item.end && candidate.end > item.start)) continue;
    picked.push(candidate);
  }
  picked.sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const item of picked) {
    out += chars.slice(cursor, item.start).join('');
    out += target;
    cursor = item.end;
  }
  out += chars.slice(cursor).join('');
  return { text: out, changed: picked.length > 0, replacements: picked.length };
}

/**
 * For every term pair, classify the cues whose source contains the source term:
 * - consistent: translation already has the unified term (and no old wording left)
 * - replaceable: an old rendering was auto-detected; proposed is the new targetText
 * - pending: no safe automatic replacement found (manual edit / AI chat needed)
 */
export function buildGlossaryPlan(cues, glossary) {
  const entries = normalizeGlossaryEntries(glossary);
  const list = Array.isArray(cues) ? cues : [];
  return entries.map((entry, entryIndex) => {
    const hits = [];
    list.forEach((cue, index) => {
      const sourceText = String(cue?.sourceText ?? '');
      const targetText = String(cue?.targetText ?? '');
      if (!includesTerm(sourceText, entry.source)) return;
      const base = {
        id: cue.id,
        number: index + 1,
        sourceText,
        targetText,
      };
      const auto = replaceOldTermWithTarget(targetText, entry.target);
      if (auto.changed) {
        hits.push({ ...base, proposed: auto.text, replacements: auto.replacements, status: 'replaceable' });
      } else if (includesTerm(targetText, entry.target)) {
        hits.push({ ...base, status: 'consistent' });
      } else {
        hits.push({ ...base, status: 'pending' });
      }
    });
    return {
      entryIndex,
      source: entry.source,
      target: entry.target,
      hits,
      total: hits.length,
      consistent: hits.filter((hit) => hit.status === 'consistent').length,
      replaceable: hits.filter((hit) => hit.status === 'replaceable').length,
      pending: hits.filter((hit) => hit.status === 'pending').length,
    };
  });
}
