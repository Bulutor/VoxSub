/** Timecode helpers shared by the subtitle editor and its timeline. */

export function formatClock(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const h = Math.floor(total / 3_600_000);
  const m = Math.floor((total % 3_600_000) / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  const f = total % 1000;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  const fff = String(f).padStart(3, '0');
  return h ? `${h}:${mm}:${ss}.${fff}` : `${mm}:${ss}.${fff}`;
}

export function formatTick(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const h = Math.floor(total / 3_600_000);
  const m = Math.floor((total % 3_600_000) / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatDurationShort(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const m = Math.floor(total / 60_000);
  const s = Math.round((total % 60_000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Accepts "mm:ss.mmm", "hh:mm:ss.mmm" or plain seconds. Returns null on bad input. */
export function parseClock(text) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  if (/^\d+(?:[.,]\d+)?$/.test(value)) {
    return Math.max(0, Math.round(Number(value.replace(',', '.')) * 1000));
  }
  const match = value.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (minutes > 59 || seconds > 59) return null;
  const fraction = Number((match[4] || '0').padEnd(3, '0'));
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + fraction;
}
