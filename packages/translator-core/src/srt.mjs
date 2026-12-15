/** Minimal, dependency-free SRT parser/serializer. */

const TIME_RE = /^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})(?:\s+.*)?$/;

export class SrtParseError extends Error {
  constructor(message, block) {
    super(message);
    this.name = 'SrtParseError';
    this.block = block;
  }
}

export function parseTimestamp(value) {
  const m = value.trim().match(/^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})$/);
  if (!m) throw new SrtParseError(`invalid timestamp: ${value}`);
  return (
    Number(m[1]) * 3600000 +
    Number(m[2]) * 60000 +
    Number(m[3]) * 1000 +
    Number(m[4])
  );
}

export function formatTimestamp(ms) {
  const total = Math.max(0, Math.round(ms));
  const h = Math.floor(total / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const f = total % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(f).padStart(3, '0')}`;
}

export function toPlainText(text) {
  return String(text ?? '').replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * @param {string} raw
 * @returns {{index:number,startMs:number,endMs:number,text:string}[]}
 */
export function parseSrt(raw) {
  const input = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = input.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    let timeIdx = -1;
    let match = null;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].trim().match(TIME_RE);
      if (m) {
        timeIdx = i;
        match = m;
        break;
      }
    }
    if (timeIdx < 0 || !match) {
      throw new SrtParseError('missing timestamp line', block.slice(0, 200));
    }
    const startMs =
      Number(match[1]) * 3600000 + Number(match[2]) * 60000 + Number(match[3]) * 1000 + Number(match[4]);
    const endMs =
      Number(match[5]) * 3600000 + Number(match[6]) * 60000 + Number(match[7]) * 1000 + Number(match[8]);
    if (endMs < startMs) throw new SrtParseError('end time is before start time', block.slice(0, 200));
    const text = lines.slice(timeIdx + 1).join('\n').trim();
    cues.push({ index: cues.length + 1, startMs, endMs, text });
  }
  if (!cues.length) throw new SrtParseError('no subtitle cues found');
  return cues;
}

/**
 * @param {{sourceText?:string,targetText?:string,text?:string,startMs:number,endMs:number}[]} cues
 * @param {{bilingual?:boolean}} [opts]
 */
export function serializeSrt(cues, opts = {}) {
  const bilingual = Boolean(opts.bilingual);
  return cues
    .map((cue, i) => {
      const target = String(cue.targetText ?? cue.text ?? '').trim();
      const source = String(cue.sourceText ?? '').trim();
      const text = bilingual && source ? `${source}\n${target}` : target;
      return `${i + 1}\n${formatTimestamp(cue.startMs)} --> ${formatTimestamp(cue.endMs)}\n${text}`;
    })
    .join('\n\n')
    .concat('\n');
}
