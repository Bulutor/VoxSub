/**
 * Shared translated-subtitle style model.
 *
 * The renderer uses the same normalized values for its live preview, while
 * exportJob turns them into an ASS style for hard-subtitle burning.
 * Positions are percentages of the video frame and refer to the text block's
 * center, so they do not depend on the source video's pixel resolution.
 */

import { styleForPreset } from './styles.mjs';

export const ASS_PLAY_RES_X = 384;
export const ASS_PLAY_RES_Y = 288;
/** Default height of the source subtitle's center above the translated one, in percent of the frame. */
export const SUBTITLE_SOURCE_ABOVE_GAP = 11;

export const SUBTITLE_FONT_OPTIONS = Object.freeze([
  'Microsoft YaHei',
  'Microsoft YaHei UI',
  'DengXian',
  'SimHei',
  'KaiTi',
  'FangSong',
  'SimSun',
  'Noto Sans SC',
  'Noto Sans Thai',
  'Leelawadee UI',
  'Tahoma',
  'Segoe UI',
  'Arial',
  'Arial Unicode MS',
  'Yu Gothic UI',
  'Meiryo',
  'Malgun Gothic',
  'Noto Sans JP',
  'Noto Sans KR',
  'Noto Sans',
]);

/**
 * Presets only replace typography fields. The chosen font family and the
 * subtitle position survive switching presets.
 */
export const SUBTITLE_STYLE_PRESETS = Object.freeze([
  { id: 'classic', color: '#FFFFFF', bold: false, italic: false, underline: false, fontSize: 20, letterSpacing: 0, outlineWidth: 1, shadow: 0 },
  { id: 'warm', color: '#FDE68A', bold: true, italic: false, underline: false, fontSize: 21, letterSpacing: 0.3, outlineWidth: 1.2, shadow: 0.5 },
  { id: 'soft', color: '#E2E8F0', bold: false, italic: false, underline: false, fontSize: 19, letterSpacing: 0.4, outlineWidth: 0.8, shadow: 0 },
  { id: 'mint', color: '#5EEAD4', bold: true, italic: false, underline: false, fontSize: 20, letterSpacing: 0.5, outlineWidth: 1.2, shadow: 0 },
  { id: 'sakura', color: '#F9A8D4', bold: true, italic: false, underline: false, fontSize: 20, letterSpacing: 0.6, outlineWidth: 1.2, shadow: 0 },
  { id: 'sky', color: '#7DD3FC', bold: true, italic: false, underline: false, fontSize: 20, letterSpacing: 0.3, outlineWidth: 1.2, shadow: 0 },
  { id: 'sunset', color: '#FDBA74', bold: true, italic: false, underline: false, fontSize: 21, letterSpacing: 0.2, outlineWidth: 1.2, shadow: 0.8 },
  { id: 'lime', color: '#BEF264', bold: true, italic: false, underline: false, fontSize: 20, letterSpacing: 0.4, outlineWidth: 1.2, shadow: 0 },
]);

function clampNumber(value, min, max, fallback) {
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, numeric));
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function defaultTargetPosition(base) {
  const marginV = clampNumber(base.marginV, 0, ASS_PLAY_RES_Y, 24);
  return round1(((ASS_PLAY_RES_Y - marginV) / ASS_PLAY_RES_Y) * 100);
}

function cleanFontFamily(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

export function normalizeSubtitleColor(value, fallback = '#FFFFFF') {
  const raw = String(value ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw.toUpperCase() : fallback;
}

/**
 * The source slot starts from the translated slot's typography, shifted up by
 * the default bilingual gap. Once persisted it keeps its own values, so later
 * edits to either slot never move or restyle the other one.
 */
function normalizeSourceStyle(source, target) {
  const input = source && typeof source === 'object' ? source : {};
  const defaultGapY = round1(Math.max(0, target.positionY - SUBTITLE_SOURCE_ABOVE_GAP));
  return {
    fontFamily: cleanFontFamily(input.fontFamily) || target.fontFamily,
    fontSize: round1(clampNumber(input.fontSize, 8, 120, target.fontSize)),
    bold: typeof input.bold === 'boolean' ? input.bold : target.bold,
    italic: typeof input.italic === 'boolean' ? input.italic : target.italic,
    underline: typeof input.underline === 'boolean' ? input.underline : target.underline,
    color: normalizeSubtitleColor(input.color, target.color),
    letterSpacing: round1(clampNumber(input.letterSpacing, -5, 20, target.letterSpacing)),
    outlineWidth: round1(clampNumber(input.outlineWidth, 0, 10, target.outlineWidth)),
    shadow: round1(clampNumber(input.shadow, 0, 6, target.shadow)),
    positionX: round1(clampNumber(input.positionX, 0, 100, target.positionX)),
    positionY: round1(clampNumber(input.positionY, 0, 100, defaultGapY)),
  };
}

/** Fill every field from the task's language/preset defaults, then clamp user input. */
export function normalizeSubtitleStyle(input, { lang = 'zh', preset = 'landscape' } = {}) {
  const base = styleForPreset(preset, lang);
  const source = input && typeof input === 'object' ? input : {};
  const target = {
    fontFamily: cleanFontFamily(source.fontFamily) || cleanFontFamily(base.fontName) || 'Arial',
    fontSize: round1(clampNumber(source.fontSize, 8, 120, base.fontSize ?? 20)),
    bold: source.bold === true,
    italic: source.italic === true,
    underline: source.underline === true,
    color: normalizeSubtitleColor(source.color, '#FFFFFF'),
    letterSpacing: round1(clampNumber(source.letterSpacing, -5, 20, 0)),
    outlineWidth: round1(clampNumber(source.outlineWidth, 0, 10, base.outline ?? 1)),
    shadow: round1(clampNumber(source.shadow, 0, 6, base.shadow ?? 0)),
    positionX: round1(clampNumber(source.positionX, 0, 100, 50)),
    positionY: round1(clampNumber(source.positionY, 0, 100, defaultTargetPosition(base))),
  };
  return {
    ...target,
    showSourceSubtitle: source.showSourceSubtitle === true,
    sourceStyle: normalizeSourceStyle(source.sourceStyle, target),
  };
}

export function defaultSubtitleStyle(lang = 'zh', preset = 'landscape') {
  return normalizeSubtitleStyle(null, { lang, preset });
}

export function applySubtitleStylePreset(style, presetId, options = {}) {
  const preset = SUBTITLE_STYLE_PRESETS.find((item) => item.id === presetId);
  const current = normalizeSubtitleStyle(style, options);
  if (!preset) return current;
  const { id: _id, ...typography } = preset;
  return normalizeSubtitleStyle({ ...current, ...typography }, options);
}

/** Apply a typography preset to one slot only; both positions are preserved. */
export function applySubtitleSlotPreset(style, slot, presetId, options = {}) {
  const current = normalizeSubtitleStyle(style, options);
  if (slot !== 'source') return applySubtitleStylePreset(current, presetId, options);
  const preset = SUBTITLE_STYLE_PRESETS.find((item) => item.id === presetId);
  if (!preset) return current;
  const { id: _id, ...typography } = preset;
  return normalizeSubtitleStyle({
    ...current,
    sourceStyle: { ...current.sourceStyle, ...typography },
  }, options);
}

/**
 * Toggle the source subtitle above the translated one. Enabling restores the
 * documented default placement; disabling keeps the saved source typography
 * and position for the next time it is enabled.
 */
export function setSourceSubtitleAbove(style, enabled, options = {}) {
  const current = normalizeSubtitleStyle(style, options);
  if (!enabled) return { ...current, showSourceSubtitle: false };
  return normalizeSubtitleStyle({
    ...current,
    showSourceSubtitle: true,
    sourceStyle: {
      ...current.sourceStyle,
      positionX: current.positionX,
      positionY: current.positionY - SUBTITLE_SOURCE_ABOVE_GAP,
    },
  }, options);
}

export const CUE_TRACK_COUNT = 3;

/** Normalize the per-cue X/Y for both slots; null means "use the style defaults". */
export function normalizeCuePosition(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const x = round1(clampNumber(input.x, 0, 100, 50));
  const y = round1(clampNumber(input.y, 0, 100, 91.7));
  return {
    x,
    y,
    sourceX: round1(clampNumber(input.sourceX, 0, 100, x)),
    sourceY: round1(clampNumber(input.sourceY, 0, 100, Math.max(0, y - SUBTITLE_SOURCE_ABOVE_GAP))),
  };
}

export function normalizeCueLayer(value) {
  const numeric = Math.round(Number(value));
  if (!Number.isFinite(numeric)) return 0;
  return ((numeric % CUE_TRACK_COUNT) + CUE_TRACK_COUNT) % CUE_TRACK_COUNT;
}

/**
 * One-time migration for drafts from before the three-track timeline.
 * Old layer values are only used as a priority hint so a previously raised
 * cue stays above a lowered one. Overlapping cues (by start/end) are spread
 * greedily across the three tracks; non-overlapping cues stay on the bottom
 * track 0. The returned array matches the input cue order.
 */
export function assignInitialCueTracks(cues) {
  const list = Array.isArray(cues) ? cues : [];
  const sorted = list.map((cue, index) => ({
    cue,
    index,
    oldLayer: Number.isFinite(Number(cue?.layer)) ? Math.round(Number(cue.layer)) : 0,
  })).sort((a, b) => (
    a.oldLayer - b.oldLayer
    || (Number(a.cue?.startMs) || 0) - (Number(b.cue?.startMs) || 0)
    || (Number(a.cue?.endMs) || 0) - (Number(b.cue?.endMs) || 0)
    || String(a.cue?.id ?? '').localeCompare(String(b.cue?.id ?? ''))
    || a.index - b.index
  ));
  const laneEnds = [];
  const tracks = Array(list.length).fill(0);
  for (const { cue, index } of sorted) {
    const start = Number(cue?.startMs) || 0;
    const end = Number(cue?.endMs) || 0;
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= start + 1);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(end);
    } else {
      laneEnds[lane] = end;
    }
    tracks[index] = lane % CUE_TRACK_COUNT;
  }
  return tracks;
}

export function defaultCuePosition(style) {
  const normalized = normalizeSubtitleStyle(style);
  return {
    x: normalized.positionX,
    y: normalized.positionY,
    sourceX: normalized.sourceStyle.positionX,
    sourceY: normalized.sourceStyle.positionY,
  };
}

/** Give legacy cues without placement fields the current global defaults. */
export function hydrateCuePlacement(cue, style) {
  return {
    ...cue,
    position: normalizeCuePosition(cue?.position) ?? defaultCuePosition(style),
    layer: normalizeCueLayer(cue?.layer),
  };
}

export function slotPosition(cue, style, slot = 'target') {
  const position = normalizeCuePosition(cue?.position);
  if (position) {
    return slot === 'source'
      ? { positionX: position.sourceX, positionY: position.sourceY }
      : { positionX: position.x, positionY: position.y };
  }
  return slot === 'source'
    ? { positionX: style.sourceStyle.positionX, positionY: style.sourceStyle.positionY }
    : { positionX: style.positionX, positionY: style.positionY };
}

/** Put the source slot above the translated slot of the same cue. */
export function anchorSourcePosition(position) {
  return {
    ...position,
    sourceX: position.x,
    sourceY: round1(Math.max(0, position.y - SUBTITLE_SOURCE_ABOVE_GAP)),
  };
}

export function isSubtitleStylePresetActive(style, presetId, options = {}) {
  const preset = SUBTITLE_STYLE_PRESETS.find((item) => item.id === presetId);
  if (!preset) return false;
  const current = normalizeSubtitleStyle(style, options);
  return Object.entries(preset).every(([key, value]) => (
    key === 'id' || current[key] === value
  ));
}

/** Convert #RRGGBB to ASS &HAABBGGRR (alpha 00 is opaque). */
export function assColor(hex, alpha = 0) {
  const color = normalizeSubtitleColor(hex);
  const red = color.slice(1, 3);
  const green = color.slice(3, 5);
  const blue = color.slice(5, 7);
  const alphaByte = Math.max(0, Math.min(255, Math.round(Number(alpha) || 0)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return `&H${alphaByte}${blue}${green}${red}`.toUpperCase();
}

export function formatAssTime(ms) {
  const totalCentiseconds = Math.max(0, Math.round(Number(ms) / 10) || 0);
  const hours = Math.floor(totalCentiseconds / 360000);
  const minutes = Math.floor((totalCentiseconds % 360000) / 6000);
  const seconds = Math.floor((totalCentiseconds % 6000) / 100);
  const centiseconds = totalCentiseconds % 100;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centiseconds).padStart(2, '0')}`;
}

/** Escape literal braces and ASS control sequences, then emit hard line breaks. */
export function escapeAssText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    // A lone backslash is literal in ASS. Only its \N, \n and \h sequences
    // are control codes, so break those with an invisible separator.
    .replace(/\\(?=[Nnh])/g, '\\\u200B')
    .replace(/\n/g, '\\N');
}

function buildAssStyleLine(name, style) {
  const primary = assColor(style.color);
  const outlineColor = assColor('#000000');
  const backColor = assColor('#000000', 64);
  return [
    `Style: ${name}`,
    style.fontFamily,
    style.fontSize,
    primary,
    primary,
    outlineColor,
    backColor,
    style.bold ? -1 : 0,
    style.italic ? -1 : 0,
    style.underline ? -1 : 0,
    0,
    100,
    100,
    style.letterSpacing,
    0,
    1,
    style.outlineWidth,
    style.shadow,
    5,
    0,
    0,
    0,
    1,
  ].join(',');
}

function assPosition(style) {
  const x = (style.positionX / 100) * ASS_PLAY_RES_X;
  const y = (style.positionY / 100) * ASS_PLAY_RES_Y;
  return `{\\an5\\pos(${x.toFixed(2)},${y.toFixed(2)})}`;
}

/**
 * Build a self-contained ASS file for the translated hard subtitles.
 * Every cue uses an explicit position so dragging in the preview maps to the
 * exported frame rather than to one of only nine alignment presets. When the
 * source subtitle is enabled, the ASS gets its own `Source` style and events;
 * with it off, the output is unchanged.
 */
export function buildAss(cues, inputStyle, options = {}) {
  const style = normalizeSubtitleStyle(inputStyle, options);
  const showSource = style.showSourceSubtitle === true;
  const styleLines = [buildAssStyleLine('Default', style)];
  if (showSource) styleLines.push(buildAssStyleLine('Source', style.sourceStyle));
  const sorted = [...(cues ?? [])].sort((a, b) => (
    a.startMs - b.startMs || a.endMs - b.endMs || String(a.id ?? '').localeCompare(String(b.id ?? ''))
  ));
  const layerByCue = new Map(sorted.map((cue) => [cue, normalizeCueLayer(cue.layer)]));
  const layerShift = -Math.min(0, ...sorted.map((cue) => layerByCue.get(cue)));
  const events = [];
  for (const cue of sorted) {
    const layer = layerByCue.get(cue) + layerShift;
    if (showSource) {
      const sourceText = escapeAssText(String(cue.sourceText ?? '').trim());
      if (sourceText) {
        events.push(
          `Dialogue: ${layer},${formatAssTime(cue.startMs)},${formatAssTime(cue.endMs)},Source,,0,0,0,,${assPosition(slotPosition(cue, style, 'source'))}${sourceText}`,
        );
      }
    }
    const text = escapeAssText(String(cue.targetText ?? '').trim());
    if (!text) continue;
    events.push(
      `Dialogue: ${layer},${formatAssTime(cue.startMs)},${formatAssTime(cue.endMs)},Default,,0,0,0,,${assPosition(slotPosition(cue, style, 'target'))}${text}`,
    );
  }
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${ASS_PLAY_RES_X}`,
    `PlayResY: ${ASS_PLAY_RES_Y}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.601',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styleLines,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}
