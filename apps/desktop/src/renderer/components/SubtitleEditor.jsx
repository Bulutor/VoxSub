import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import EditorTimeline from './EditorTimeline';
import EditorResizeHandle from './EditorResizeHandle';
import AiChatReview from './AiChatReview';
import GlossaryUnify from './GlossaryUnify';
import SubtitlePreviewOverlay from './SubtitlePreviewOverlay';
import SubtitleStylePanel from './SubtitleStylePanel';
import VideoRateMenu from './VideoRateMenu';
import ExportArtifactsDialog from './ExportArtifactsDialog';
import ShortcutGuideModal from './ShortcutGuideModal';
import { formatClock, parseClock } from '../time';
import { languageLabel } from '../languageNames';
import {
  findAvailableCueTrack,
  findInsertionSlot,
  pickNeighborAfterDelete,
  validateCueTiming,
} from '../subtitleTiming';
import {
  anchorSourcePosition,
  applySubtitleSlotPreset,
  defaultCuePosition,
  defaultSubtitleStyle,
  normalizeCueLayer,
  setSourceSubtitleAbove,
} from '../../../../../packages/translator-core/src/subtitle-style.mjs';
import { DEFAULT_EXPORT_ARTIFACT_KEYS } from '../../../../../packages/translator-core/src/export-options.mjs';
import {
  DEFAULT_PLAYBACK_RATE,
  DEFAULT_SEEK_STEP_MS,
  SEEK_STEP_OPTIONS_MS,
  seekTargetMs,
} from '../playbackControls';
import {
  computeEditorLayout,
  loadEditorLayout,
  resetEditorColumns,
  resetEditorTimeline,
  saveEditorLayout,
  withEditorLeftWidth,
  withEditorTimelineHeight,
} from '../editorLayout';

function basename(filePath) {
  return String(filePath ?? '').split(/[\\/]/).pop() || '';
}

function makeCueId() {
  return `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function AutoTextarea({ value, onChange, onFocus, placeholder, className, inputRef }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(30, el.scrollHeight)}px`;
  }, [value]);
  return (
    <textarea
      ref={(node) => {
        ref.current = node;
        if (inputRef) inputRef.current = node;
      }}
      className={className}
      value={value}
      onChange={onChange}
      onFocus={onFocus}
      placeholder={placeholder}
      spellCheck={false}
      rows={1}
    />
  );
}

function TimeInput({ valueMs, onCommit }) {
  const [text, setText] = useState(() => formatClock(valueMs));
  useEffect(() => {
    setText(formatClock(valueMs));
  }, [valueMs]);
  const commit = () => {
    const ms = parseClock(text);
    if (ms == null) {
      setText(formatClock(valueMs));
      return;
    }
    setText(formatClock(ms));
    if (ms !== valueMs) {
      const accepted = onCommit(ms);
      if (accepted === false) setText(formatClock(valueMs));
    }
  };
  return (
    <input
      className="ed-time-input mono"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setText(formatClock(valueMs));
          event.currentTarget.blur();
        }
      }}
    />
  );
}

const EditorRow = React.memo(function EditorRow({
  cue,
  index,
  selected,
  active,
  canMerge = false,
  onSelect,
  onUpdate,
  onUpdateTime,
  onSplit,
  onMerge,
  onInsert,
  onDelete,
}) {
  const { t } = useTranslation();
  const dstRef = useRef(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!confirming) return undefined;
    const timer = setTimeout(() => setConfirming(false), 4000);
    return () => clearTimeout(timer);
  }, [confirming]);

  const empty = !String(cue.targetText ?? '').trim();
  const flags = Array.isArray(cue.flags) ? cue.flags : [];
  const canSplit = cue.endMs - cue.startMs >= 2;
  const classes = [
    'ed-row',
    selected ? 'selected' : '',
    active ? 'active' : '',
    empty ? 'empty' : '',
    cue.fallback ? 'fallback' : '',
    cue.edited ? 'edited' : '',
    flags.length ? 'flagged' : '',
  ].filter(Boolean).join(' ');

  const rowDown = (event) => {
    const tag = event.target?.tagName;
    onSelect(cue.id, { seek: tag !== 'BUTTON', fromList: true });
  };

  return (
    <div className={classes} data-cue-id={cue.id} onMouseDown={rowDown}>
      <button
        className="ed-index mono"
        type="button"
        title={t('editor.seek')}
        onClick={() => onSelect(cue.id, { seek: true, fromList: true })}
      >
        {index + 1}
      </button>
      <div className="ed-times">
        <TimeInput valueMs={cue.startMs} onCommit={(ms) => onUpdateTime(cue.id, { startMs: ms })} />
        <TimeInput valueMs={cue.endMs} onCommit={(ms) => onUpdateTime(cue.id, { endMs: ms })} />
      </div>
      <AutoTextarea
        className="ed-src"
        value={cue.sourceText}
        onChange={(event) => onUpdate(cue.id, { sourceText: event.target.value })}
        onFocus={() => onSelect(cue.id, { seek: false, fromList: true })}
        placeholder={t('editor.sourcePlaceholder')}
      />
      <AutoTextarea
        className="ed-dst"
        value={cue.targetText}
        onChange={(event) => onUpdate(cue.id, { targetText: event.target.value })}
        onFocus={() => onSelect(cue.id, { seek: false, fromList: true })}
        placeholder={t('editor.targetPlaceholder')}
        inputRef={dstRef}
      />
      <div className="ed-tools">
        <button type="button" title={t('editor.insert')} onClick={(event) => { event.stopPropagation(); onInsert(cue.id); }}>＋</button>
        <button
          type="button"
          title={canSplit ? t('editor.split') : t('editor.splitTooShort')}
          disabled={!canSplit}
          onClick={(event) => {
            event.stopPropagation();
            onSplit(cue.id, dstRef.current?.selectionStart);
          }}
        >
          ⧉
        </button>
        <button
          type="button"
          title={canMerge ? t('editor.merge') : t('editor.mergeNoSameTrack')}
          disabled={!canMerge}
          onClick={(event) => { event.stopPropagation(); onMerge(cue.id); }}
        >⤵</button>
        <button
          type="button"
          className={confirming ? 'danger' : ''}
          title={t('editor.delete')}
          onClick={(event) => {
            event.stopPropagation();
            if (confirming) {
              setConfirming(false);
              onDelete(cue.id);
            } else {
              setConfirming(true);
            }
          }}
        >
          {confirming ? t('editor.confirm') : '×'}
        </button>
      </div>
      {(flags.length > 0 || empty || cue.fallback) && (
        <div className="ed-flags">
          {empty && <span className="ed-flag danger">{t('editor.flagEmpty')}</span>}
          {flags.filter((flag) => flag.code !== 'empty').map((flag, i) => (
            <span key={`${flag.code}-${i}`} className="ed-flag">
              {t(`editor.flag.${flag.code}`, { defaultValue: flag.code })}
            </span>
          ))}
          {cue.fallback && !flags.some((flag) => flag.code === 'source_fallback') && (
            <span className="ed-flag warn">{t('editor.flagFallback')}</span>
          )}
        </div>
      )}
    </div>
  );
});

export default function SubtitleEditor({ jobId, onClose, onExported, registerFlush }) {
  const { t, i18n } = useTranslation();
  const [doc, setDoc] = useState(null);
  const [cues, setCues] = useState([]);
  const [style, setStyle] = useState(null);
  const [inspectorTab, setInspectorTab] = useState('style');
  const [activeSlot, setActiveSlot] = useState('target');
  const [stage, setStage] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [videoError, setVideoError] = useState(false);
  const [saving, setSaving] = useState('idle');
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [timelineRevealTick, setTimelineRevealTick] = useState(0);
  const [listRevealTick, setListRevealTick] = useState(0);
  const [filter, setFilter] = useState('all');
  const [follow, setFollow] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [durationMs, setDurationMs] = useState(0);
  const [seekStepMs, setSeekStepMs] = useState(DEFAULT_SEEK_STEP_MS);
  const [playbackRate, setPlaybackRate] = useState(DEFAULT_PLAYBACK_RATE);
  const [rateMenuOpen, setRateMenuOpen] = useState(false);
  const [playheadLocked, setPlayheadLocked] = useState(false);
  const [centerTick, setCenterTick] = useState(0);
  const [centerFollow, setCenterFollow] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportSelection, setExportSelection] = useState(() => [...DEFAULT_EXPORT_ARTIFACT_KEYS]);
  const [confirm, setConfirm] = useState(null);
  const [review, setReview] = useState({ exists: false });
  const [reviewOpen, setReviewOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [layoutPreference, setLayoutPreference] = useState(() => loadEditorLayout());
  const [layoutViewport, setLayoutViewport] = useState({ mainWidth: 0, workspaceHeight: 0 });
  const [resizingPane, setResizingPane] = useState(null);
  const videoRef = useRef(null);
  const videoWrapRef = useRef(null);
  const videoPlayerRef = useRef(null);
  const workspaceRef = useRef(null);
  const mainPaneRef = useRef(null);
  const layoutPreferenceRef = useRef(layoutPreference);
  const resizeDragRef = useRef(null);
  const listRef = useRef(null);
  const cuesRef = useRef([]);
  const styleRef = useRef(null);
  const versionRef = useRef(0);
  const saveChainRef = useRef(Promise.resolve(true));
  const initialSeekRef = useRef(true);
  const currentMsRef = useRef(currentMs);
  layoutPreferenceRef.current = layoutPreference;
  currentMsRef.current = currentMs;

  const effectiveLayout = useMemo(
    () => computeEditorLayout(layoutPreference, layoutViewport),
    [layoutPreference, layoutViewport],
  );

  useEffect(() => {
    let cancelled = false;
    initialSeekRef.current = true;
    setCurrentMs(0);
    setLoading(true);
    setError('');
    setVideoError(false);
    setReview({ exists: false });
    setReviewOpen(false);
    setGlossaryOpen(false);
    setShortcutsOpen(false);
    setNotice('');
    setStyle(null);
    styleRef.current = null;
    setInspectorTab('style');
    setActiveSlot('target');
    setSeekStepMs(DEFAULT_SEEK_STEP_MS);
    setPlaybackRate(DEFAULT_PLAYBACK_RATE);
    setRateMenuOpen(false);
    setPlayheadLocked(false);
    setCenterTick(0);
    setCenterFollow(false);
    setExportDialogOpen(false);
    setExportSelection([...DEFAULT_EXPORT_ARTIFACT_KEYS]);
    setConfirm(null);
    setStage({ left: 0, top: 0, width: 0, height: 0 });
    window.voxsub.getTranslation(jobId)
      .then((data) => {
        if (cancelled) return;
        const nextStyle = data.style || defaultSubtitleStyle(data.targetLang, data.stylePreset);
        styleRef.current = nextStyle;
        setDoc(data);
        setCues(data.cues ?? []);
        setStyle(nextStyle);
        setReview(data.review ?? { exists: false });
        setDurationMs(data.durationMs || 0);
        setSelectedId(data.cues?.[0]?.id ?? null);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err?.message || err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [jobId]);

  useEffect(() => {
    cuesRef.current = cues;
  }, [cues]);

  useEffect(() => {
    if (!cues.length) return;
    if (!cues.some((cue) => cue.id === selectedId)) setSelectedId(cues[0].id);
  }, [cues, selectedId]);

  const bump = useCallback(() => {
    versionRef.current += 1;
    setDirty(true);
  }, []);

  const updateCue = useCallback((id, patch) => {
    setCues((prev) => prev.map((cue) => (
      cue.id === id ? { ...cue, ...patch, edited: true } : cue
    )));
    bump();
  }, [bump]);

  const updateCueTiming = useCallback((id, patch) => {
    const prev = cuesRef.current;
    const cue = prev.find((item) => item.id === id);
    if (!cue) return false;
    const startMs = patch.startMs ?? cue.startMs;
    const endMs = patch.endMs ?? cue.endMs;
    const check = validateCueTiming(prev, id, startMs, endMs);
    if (!check.ok) {
      if (check.reason === 'overlap') {
        const conflictIndex = prev.findIndex((item) => item.id === check.conflictId);
        setError(t('editor.timeOverlap', { index: conflictIndex + 1 }));
      } else {
        setError(t('editor.timeTooShort'));
      }
      return false;
    }
    setError('');
    const next = prev.map((item) => (
      item.id === id ? { ...item, startMs, endMs, edited: true } : item
    ));
    cuesRef.current = next;
    setCues(next);
    bump();
    return true;
  }, [bump, t]);

  const saveNow = useCallback(() => {
    setSaving('saving');
    const run = async () => {
      try {
        while (true) {
          const version = versionRef.current;
          const snapshot = { cues: cuesRef.current, style: styleRef.current };
          await window.voxsub.saveTranslation(jobId, snapshot);
          if (version === versionRef.current) {
            setDirty(false);
            setSaving('saved');
            setError('');
            return true;
          }
          // Newer edits arrived while the request was in flight; persist them
          // before reporting that the draft is fully saved.
        }
      } catch (err) {
        setSaving('idle');
        setError(String(err?.message || err));
        return false;
      }
    };
    // Saves share one chain so an older request can never finish last and
    // overwrite a newer snapshot, or report success while a newer edit is pending.
    const pending = saveChainRef.current.then(run, run);
    saveChainRef.current = pending;
    return pending;
  }, [jobId]);

  const updateSlotStyle = useCallback((slot, patch) => {
    const prev = styleRef.current;
    if (!prev) return;
    const next = slot === 'source'
      ? { ...prev, sourceStyle: { ...prev.sourceStyle, ...patch } }
      : { ...prev, ...patch };
    styleRef.current = next;
    setStyle(next);
    bump();
  }, [bump]);

  const updateActiveSlotStyle = useCallback((patch) => {
    updateSlotStyle(activeSlot, patch);
  }, [activeSlot, updateSlotStyle]);

  const applyStylePreset = useCallback((presetId) => {
    if (!styleRef.current) return;
    const next = applySubtitleSlotPreset(styleRef.current, activeSlot, presetId, {
      lang: doc?.targetLang,
      preset: doc?.stylePreset,
    });
    styleRef.current = next;
    setStyle(next);
    bump();
  }, [activeSlot, bump, doc?.stylePreset, doc?.targetLang]);

  const resetStyle = useCallback(() => {
    if (!styleRef.current) return;
    const prev = styleRef.current;
    const defaults = defaultSubtitleStyle(doc?.targetLang, doc?.stylePreset);
    const next = activeSlot === 'source'
      ? {
        ...prev,
        sourceStyle: {
          ...defaults.sourceStyle,
          positionX: prev.sourceStyle.positionX,
          positionY: prev.sourceStyle.positionY,
        },
      }
      : {
        ...defaults,
        positionX: prev.positionX,
        positionY: prev.positionY,
        showSourceSubtitle: prev.showSourceSubtitle,
        sourceStyle: prev.sourceStyle,
      };
    styleRef.current = next;
    setStyle(next);
    bump();
  }, [activeSlot, bump, doc?.stylePreset, doc?.targetLang]);

  const updateCuePosition = useCallback((cueId, slot, patch) => {
    if (!cueId) return;
    const fallback = styleRef.current ? defaultCuePosition(styleRef.current) : null;
    setCues((prev) => prev.map((cue) => {
      if (cue.id !== cueId) return cue;
      const current = cue.position ?? fallback;
      if (!current) return cue;
      const position = slot === 'source'
        ? {
          ...current,
          sourceX: patch.positionX ?? current.sourceX,
          sourceY: patch.positionY ?? current.sourceY,
        }
        : {
          ...current,
          x: patch.positionX ?? current.x,
          y: patch.positionY ?? current.y,
        };
      return { ...cue, position };
    }));
    bump();
  }, [bump]);

  const updateActiveSlotPosition = useCallback((patch) => {
    if (selectedId) updateCuePosition(selectedId, activeSlot, patch);
  }, [activeSlot, selectedId, updateCuePosition]);

  const resetPosition = useCallback(() => {
    const prev = styleRef.current;
    const cue = cuesRef.current.find((item) => item.id === selectedId);
    if (!prev || !cue) return;
    const position = cue.position ?? defaultCuePosition(prev);
    if (activeSlot === 'source') {
      const next = anchorSourcePosition(position);
      updateCuePosition(cue.id, 'source', { positionX: next.sourceX, positionY: next.sourceY });
      return;
    }
    const defaults = defaultSubtitleStyle(doc?.targetLang, doc?.stylePreset);
    updateCuePosition(cue.id, 'target', { positionX: defaults.positionX, positionY: defaults.positionY });
  }, [activeSlot, doc?.stylePreset, doc?.targetLang, selectedId, updateCuePosition]);

  const bottomCenter = useCallback(() => {
    updateActiveSlotPosition({ positionX: 50, positionY: 88 });
  }, [updateActiveSlotPosition]);

  const applyPositionToAll = useCallback(() => {
    const prevStyle = styleRef.current;
    if (!prevStyle || !selectedId) return;
    const selected = cuesRef.current.find((item) => item.id === selectedId);
    if (!selected) return;
    const source = selected.position ?? defaultCuePosition(prevStyle);
    const nextCues = cuesRef.current.map((cue) => {
      const position = cue.position ?? defaultCuePosition(prevStyle);
      return {
        ...cue,
        position: activeSlot === 'source'
          ? { ...position, sourceX: source.sourceX, sourceY: source.sourceY }
          : { ...position, x: source.x, y: source.y },
      };
    });
    cuesRef.current = nextCues;
    setCues(nextCues);
    const nextStyle = activeSlot === 'source'
      ? { ...prevStyle, sourceStyle: { ...prevStyle.sourceStyle, positionX: source.sourceX, positionY: source.sourceY } }
      : { ...prevStyle, positionX: source.x, positionY: source.y };
    styleRef.current = nextStyle;
    setStyle(nextStyle);
    bump();
    setNotice(t('subtitleStyle.appliedToAllNotice'));
  }, [activeSlot, bump, selectedId, t]);

  const toggleSourceSubtitle = useCallback((enabled) => {
    const prev = styleRef.current;
    if (!prev) return;
    const next = setSourceSubtitleAbove(prev, enabled, {
      lang: doc?.targetLang,
      preset: doc?.stylePreset,
    });
    if (enabled) {
      const nextCues = cuesRef.current.map((cue) => ({
        ...cue,
        position: anchorSourcePosition(cue.position ?? defaultCuePosition(prev)),
      }));
      cuesRef.current = nextCues;
      setCues(nextCues);
    }
    styleRef.current = next;
    setStyle(next);
    setActiveSlot(enabled ? 'source' : 'target');
    bump();
  }, [bump, doc?.targetLang, doc?.stylePreset]);

  useEffect(() => {
    if (activeSlot === 'source' && !style?.showSourceSubtitle) setActiveSlot('target');
  }, [activeSlot, style?.showSourceSubtitle]);

  useEffect(() => {
    if (!dirty) return undefined;
    const timer = setTimeout(() => { void saveNow(); }, 1200);
    return () => clearTimeout(timer);
  }, [dirty, cues, style, saveNow]);

  useEffect(() => {
    if (!registerFlush) return undefined;
    registerFlush(async () => (dirty ? saveNow() : true));
    return () => registerFlush(null);
  }, [dirty, registerFlush, saveNow]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.defaultPlaybackRate = playbackRate;
    video.playbackRate = playbackRate;
  }, [playbackRate, doc?.previewFile, loading, videoError]);

  // timeupdate only fires a few times per second. While playing, drive the
  // playhead/preview from requestAnimationFrame so it follows the display
  // refresh rate; paused seeks still come from timeupdate.
  useEffect(() => {
    if (!playing) return undefined;
    const video = videoRef.current;
    if (!video) return undefined;
    let frame = 0;
    const tick = () => {
      if (video.paused || video.ended) return;
      const ms = Math.round(video.currentTime * 1000);
      setCurrentMs((prev) => (prev === ms ? prev : ms));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [doc?.previewFile, loading, playing]);

  const handleClose = useCallback(async () => {
    if (dirty) {
      const saved = await saveNow();
      if (!saved) return;
    }
    onClose();
  }, [dirty, saveNow, onClose]);

  const measureVideoStage = useCallback(() => {
    const wrap = videoWrapRef.current;
    const video = videoRef.current;
    if (!wrap || !video) return;
    const wrapWidth = wrap.clientWidth;
    const wrapHeight = wrap.clientHeight;
    const videoWidth = Number(video.videoWidth);
    const videoHeight = Number(video.videoHeight);
    if (!(wrapWidth > 0 && wrapHeight > 0 && videoWidth > 0 && videoHeight > 0)) {
      setStage((prev) => (
        prev.width === 0 && prev.height === 0 ? prev : { left: 0, top: 0, width: 0, height: 0 }
      ));
      return;
    }
    const scale = Math.min(wrapWidth / videoWidth, wrapHeight / videoHeight);
    const width = Math.round(videoWidth * scale);
    const height = Math.round(videoHeight * scale);
    const next = {
      left: Math.round((wrapWidth - width) / 2),
      top: Math.round((wrapHeight - height) / 2),
      width,
      height,
    };
    setStage((prev) => (
      prev.left === next.left && prev.top === next.top
      && prev.width === next.width && prev.height === next.height
        ? prev
        : next
    ));
  }, []);

  useEffect(() => {
    const wrap = videoWrapRef.current;
    if (!wrap) return undefined;
    measureVideoStage();
    const video = videoRef.current;
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measureVideoStage) : null;
    observer?.observe(wrap);
    if (video) {
      observer?.observe(video);
      video.addEventListener('loadedmetadata', measureVideoStage);
      video.addEventListener('resize', measureVideoStage);
    }
    window.addEventListener('resize', measureVideoStage);
    const frame = requestAnimationFrame(measureVideoStage);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', measureVideoStage);
      video?.removeEventListener('loadedmetadata', measureVideoStage);
      video?.removeEventListener('resize', measureVideoStage);
    };
  }, [doc?.previewFile, loading, videoError, measureVideoStage]);

  useEffect(() => {
    const workspace = workspaceRef.current;
    const main = mainPaneRef.current;
    if (!workspace || !main) return undefined;
    const measure = () => {
      const mainWidth = main.clientWidth;
      const workspaceHeight = workspace.clientHeight;
      setLayoutViewport((prev) => (
        prev.mainWidth === mainWidth && prev.workspaceHeight === workspaceHeight
          ? prev
          : { mainWidth, workspaceHeight }
      ));
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(workspace);
    observer?.observe(main);
    window.addEventListener('resize', measure);
    const frame = requestAnimationFrame(measure);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  useEffect(() => {
    if (resizingPane) return;
    saveEditorLayout(layoutPreference);
  }, [layoutPreference, resizingPane]);

  const applyLayoutPreference = useCallback((next) => {
    layoutPreferenceRef.current = next;
    setLayoutPreference(next);
  }, []);

  const startPaneResize = useCallback((kind, event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events have no capture target; the drag still works.
    }
    resizeDragRef.current = {
      kind,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startLeft: effectiveLayout.leftWidth,
      startTimeline: effectiveLayout.timelineHeight,
    };
    setResizingPane(kind);
  }, [effectiveLayout.leftWidth, effectiveLayout.timelineHeight]);

  const movePaneResize = useCallback((event) => {
    const drag = resizeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const current = layoutPreferenceRef.current;
    let next;
    if (drag.kind === 'columns') {
      next = withEditorLeftWidth(
        current,
        effectiveLayout,
        drag.startLeft + event.clientX - drag.startX,
      );
      if (next.leftRatio === current.leftRatio) return;
    } else {
      next = withEditorTimelineHeight(
        current,
        effectiveLayout,
        drag.startTimeline - (event.clientY - drag.startY),
      );
      if (next.timelineHeight === current.timelineHeight) return;
    }
    applyLayoutPreference(next);
  }, [applyLayoutPreference, effectiveLayout]);

  const finishPaneResize = useCallback((event) => {
    const drag = resizeDragRef.current;
    if (!drag) return;
    if (event?.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
    resizeDragRef.current = null;
    setResizingPane(null);
    if (event?.type !== 'lostpointercapture') {
      try {
        event?.currentTarget?.releasePointerCapture?.(event.pointerId);
      } catch {
        // Pointer capture may already have been released by the browser.
      }
    }
  }, []);

  const handleResizeKeyDown = useCallback((kind, event) => {
    const step = event.shiftKey ? 48 : 16;
    let delta;
    if (kind === 'columns') {
      if (event.key === 'ArrowLeft') delta = -step;
      else if (event.key === 'ArrowRight') delta = step;
      else return;
    } else if (event.key === 'ArrowUp') delta = step;
    else if (event.key === 'ArrowDown') delta = -step;
    else return;
    event.preventDefault();
    event.stopPropagation();
    const current = layoutPreferenceRef.current;
    const latest = computeEditorLayout(current, layoutViewport);
    const next = kind === 'columns'
      ? withEditorLeftWidth(current, latest, latest.leftWidth + delta)
      : withEditorTimelineHeight(current, latest, latest.timelineHeight + delta);
    applyLayoutPreference(next);
  }, [applyLayoutPreference, layoutViewport]);

  const resetPaneSize = useCallback((kind, event) => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    const current = layoutPreferenceRef.current;
    applyLayoutPreference(
      kind === 'columns' ? resetEditorColumns(current) : resetEditorTimeline(current),
    );
  }, [applyLayoutPreference]);

  const seek = useCallback((ms, { pause = false } = {}) => {
    const value = Math.max(0, Math.round(Number(ms) || 0));
    initialSeekRef.current = false;
    setCurrentMs(value);
    const video = videoRef.current;
    if (video) {
      if (pause) video.pause();
      try { video.currentTime = value / 1000; } catch { /* ignore */ }
    }
  }, []);

  const togglePlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, []);

  const togglePlayheadLock = useCallback(() => {
    setPlayheadLocked((locked) => !locked);
  }, []);

  const seekBy = useCallback((deltaMs) => {
    const video = videoRef.current;
    if (!video) return;
    const fromMs = Math.round((Number(video.currentTime) || 0) * 1000);
    const limitMs = durationMs > 0
      ? durationMs
      : Math.round((Number(video.duration) || 0) * 1000);
    // seek() never pauses the video, so arrows keep the current play state.
    seek(seekTargetMs(fromMs, deltaMs, limitMs));
  }, [durationMs, seek]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const player = videoPlayerRef.current;
    if (!player) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await player.requestFullscreen();
    } catch {
      // Fullscreen may be blocked by the host window; playback still works.
    }
  }, []);

  const selectCue = useCallback((id, opts = {}) => {
    setSelectedId(id);
    if (opts.fromList) setTimelineRevealTick((value) => value + 1);
    if (opts.revealList) setListRevealTick((value) => value + 1);
    if (opts.seek) {
      const cue = cuesRef.current.find((item) => item.id === id);
      if (cue) seek(cue.startMs, { pause: true });
    }
  }, [seek]);

  const handleInspectorTab = useCallback((nextTab) => {
    setInspectorTab(nextTab);
    if (nextTab === 'position') {
      const cue = cuesRef.current.find((item) => item.id === selectedId);
      if (cue) seek(cue.startMs, { pause: true });
    }
  }, [seek, selectedId]);

  const splitCue = useCallback((id, cursor) => {
    const snapshot = cuesRef.current.find((cue) => cue.id === id);
    if (!snapshot || snapshot.endMs - snapshot.startMs < 2) return;
    setCues((prev) => {
      const index = prev.findIndex((cue) => cue.id === id);
      if (index < 0) return prev;
      const cue = prev[index];
      const duration = cue.endMs - cue.startMs;
      if (duration < 2) return prev;
      const targetText = String(cue.targetText ?? '');
      const ratio = Number.isFinite(cursor) && targetText.length > 1
        ? Math.min(0.95, Math.max(0.05, cursor / targetText.length))
        : 0.5;
      const mid = Math.min(cue.endMs - 1, Math.max(cue.startMs + 1, Math.round(cue.startMs + duration * ratio)));
      const targetCut = Math.max(0, Math.min(targetText.length, Math.round(targetText.length * ratio)));
      const sourceCut = Math.max(0, Math.min(cue.sourceText.length, Math.round(cue.sourceText.length * ratio)));
      const left = {
        ...cue,
        endMs: mid,
        targetText: targetText.slice(0, targetCut).trim(),
        sourceText: cue.sourceText.slice(0, sourceCut).trim(),
        flags: [],
        reviewed: false,
        edited: true,
      };
      const right = {
        ...cue,
        id: makeCueId(),
        startMs: mid,
        endMs: cue.endMs,
        targetText: targetText.slice(targetCut).trim(),
        sourceText: cue.sourceText.slice(sourceCut).trim(),
        draftText: '',
        flags: [],
        reviewed: false,
        edited: true,
        fallback: false,
      };
      return [...prev.slice(0, index), left, right, ...prev.slice(index + 1)];
    });
    bump();
  }, [bump]);

  const mergeCue = useCallback((id) => {
    const prev = cuesRef.current;
    const index = prev.findIndex((cue) => cue.id === id);
    if (index < 0) return;
    const a = prev[index];
    const nextIndex = prev.findIndex((cue, i) => (
      i > index && normalizeCueLayer(cue.layer) === normalizeCueLayer(a.layer)
    ));
    if (nextIndex < 0) return;
    const b = prev[nextIndex];
    const merged = {
      ...a,
      endMs: Math.max(a.endMs, b.endMs),
      sourceText: [a.sourceText, b.sourceText].filter(Boolean).join('\n'),
      targetText: [a.targetText, b.targetText].filter(Boolean).join('\n'),
      flags: [],
      reviewed: false,
      edited: true,
      fallback: Boolean(a.fallback && b.fallback),
    };
    const next = prev.filter((_, i) => i !== index && i !== nextIndex);
    next.splice(index, 0, merged);
    cuesRef.current = next;
    setCues(next);
    bump();
  }, [bump]);

  const insertCue = useCallback((id) => {
    const list = cuesRef.current;
    const slot = findInsertionSlot(list, id);
    if (!slot) {
      setError(t('editor.noRoomForCue'));
      return;
    }
    setCues((prev) => {
      const index = prev.findIndex((cue) => cue.id === id);
      const anchorIndex = index >= 0 ? index : prev.length - 1;
      const inserted = {
        id: makeCueId(),
        startMs: slot.startMs,
        endMs: slot.endMs,
        sourceText: '',
        targetText: '',
        draftText: '',
        flags: [],
        reviewed: false,
        edited: true,
        fallback: false,
        position: styleRef.current ? defaultCuePosition(styleRef.current) : undefined,
        layer: slot.layer,
      };
      return [...prev.slice(0, anchorIndex + 1), inserted, ...prev.slice(anchorIndex + 1)];
    });
    setError('');
    bump();
  }, [bump, t]);

  const deleteCue = useCallback((id) => {
    const prev = cuesRef.current;
    if (prev.length <= 1 || !prev.some((cue) => cue.id === id)) return;
    const neighbor = selectedId === id ? pickNeighborAfterDelete(prev, id, currentMsRef.current) : null;
    const next = prev.filter((cue) => cue.id !== id);
    cuesRef.current = next;
    setCues(next);
    if (neighbor) {
      setSelectedId(neighbor.id);
      seek(neighbor.atMs, { pause: true });
    }
    bump();
  }, [bump, seek, selectedId]);

  const adjustCueLayer = useCallback((id, delta) => {
    const prev = cuesRef.current;
    const cue = prev.find((item) => item.id === id);
    if (!cue) return;
    const currentLayer = normalizeCueLayer(cue.layer);
    const layer = findAvailableCueTrack(prev, id, delta);
    if (layer === null) {
      setError(t('editor.layerAllTracksBusy'));
      return;
    }
    if (layer === currentLayer) return;
    const next = prev.map((item) => (item.id === id ? { ...item, layer } : item));
    cuesRef.current = next;
    setCues(next);
    setError('');
    bump();
  }, [bump, t]);

  const activeCues = useMemo(() => cues
    .map((cue, index) => ({ cue, index, layer: normalizeCueLayer(cue.layer) }))
    .filter(({ cue }) => currentMs >= cue.startMs && currentMs < cue.endMs)
    .sort((a, b) => a.layer - b.layer || a.index - b.index)
    .map(({ cue }) => cue), [cues, currentMs]);
  const activeKey = activeCues.map((cue) => cue.id).join('|');
  const activeIdSet = useMemo(() => new Set(activeCues.map((cue) => cue.id)), [activeCues]);
  const activeCue = activeCues[activeCues.length - 1] ?? null;

  useEffect(() => {
    if (!follow || !activeCue) return;
    const el = listRef.current?.querySelector(`[data-cue-id="${activeCue.id}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [follow, activeKey, activeCue]);

  useEffect(() => {
    if (!selectedId) return;
    const el = listRef.current?.querySelector(`[data-cue-id="${selectedId}"]`);
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedId, listRevealTick]);

  const stats = useMemo(() => ({
    total: cues.length,
    empty: cues.filter((cue) => !String(cue.targetText ?? '').trim()).length,
    edited: cues.filter((cue) => cue.edited).length,
    flagged: cues.filter((cue) => (cue.flags?.length ?? 0) > 0 || !String(cue.targetText ?? '').trim()).length,
  }), [cues]);

  const indexById = useMemo(() => new Map(cues.map((cue, index) => [cue.id, index])), [cues]);
  const mergeableIds = useMemo(() => {
    const seenLayers = new Set();
    const mergeable = new Set();
    for (let index = cues.length - 1; index >= 0; index -= 1) {
      const layer = normalizeCueLayer(cues[index].layer);
      if (seenLayers.has(layer)) mergeable.add(cues[index].id);
      seenLayers.add(layer);
    }
    return mergeable;
  }, [cues]);

  const visibleCues = useMemo(() => cues.filter((cue) => {
    if (filter === 'empty') return !String(cue.targetText ?? '').trim();
    if (filter === 'flagged') return (cue.flags?.length ?? 0) > 0 || !String(cue.targetText ?? '').trim();
    if (filter === 'edited') return cue.edited;
    return true;
  }), [cues, filter]);

  const invalidCue = useMemo(() => cues.find((cue) => cue.endMs <= cue.startMs), [cues]);

  const doExport = useCallback(async (allowEmpty, artifacts = exportSelection) => {
    setConfirm(null);
    setExporting(true);
    setError('');
    try {
      const saved = await saveNow();
      if (!saved) return;
      await window.voxsub.exportJob(jobId, {
        allowEmpty,
        cues: cuesRef.current,
        style: styleRef.current,
        artifacts,
      });
      onExported?.();
      onClose();
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setExporting(false);
    }
  }, [exportSelection, jobId, saveNow, onExported, onClose]);

  const requestExport = () => {
    if (exporting) return;
    if (invalidCue) {
      setError(t('editor.timeInvalid', { index: cues.indexOf(invalidCue) + 1 }));
      return;
    }
    setExportSelection([...DEFAULT_EXPORT_ARTIFACT_KEYS]);
    setExportDialogOpen(true);
  };

  const confirmExportSelection = () => {
    if (exporting || !exportSelection.length) return;
    const artifacts = [...exportSelection];
    setExportDialogOpen(false);
    if (stats.empty > 0) {
      setConfirm({ count: stats.empty, artifacts });
      return;
    }
    void doExport(false, artifacts);
  };

  const handleReviewChanged = useCallback((nextReview) => {
    setReview(nextReview);
  }, []);

  const handleReviewApplied = useCallback((nextCues, nextReview, appliedCount) => {
    cuesRef.current = nextCues;
    versionRef.current += 1;
    setCues(nextCues);
    setReview(nextReview);
    setDirty(false);
    setSaving('saved');
    setReviewOpen(false);
    setNotice(t('aiReview.appliedNotice', { count: appliedCount }));
  }, [t]);

  const applyGlossaryChanges = useCallback((changes) => {
    const byId = new Map(changes.map((change) => [change.id, change.targetText]));
    setCues((prev) => prev.map((cue) => (
      byId.has(cue.id) ? { ...cue, targetText: byId.get(cue.id), edited: true } : cue
    )));
    setReview((prev) => (prev.exists ? { ...prev, stale: true } : prev));
    bump();
  }, [bump]);

  const saveGlossary = useCallback(async (entries) => {
    const result = await window.voxsub.saveGlossary(jobId, entries);
    if (!result?.ok) throw new Error(result?.error?.message || 'save glossary failed');
    const next = Array.isArray(result.glossary) ? result.glossary : entries;
    setDoc((prev) => (prev ? { ...prev, glossary: next } : prev));
    setReview((prev) => (prev.exists ? { ...prev, stale: true } : prev));
    return next;
  }, [jobId]);

  const closeReview = useCallback(() => setReviewOpen(false), []);
  const openReviewFromGlossary = useCallback(() => {
    setGlossaryOpen(false);
    setReviewOpen(true);
  }, []);

  useEffect(() => {
    if (reviewOpen || glossaryOpen) return undefined;
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      if (shortcutsOpen) {
        setShortcutsOpen(false);
        return;
      }
      if (exportDialogOpen) {
        setExportDialogOpen(false);
        return;
      }
      if (confirm) {
        setConfirm(null);
        return;
      }
      const tag = event.target?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') return;
      void handleClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirm, exportDialogOpen, handleClose, glossaryOpen, reviewOpen, shortcutsOpen]);

  useEffect(() => {
    if (reviewOpen || glossaryOpen || confirm || rateMenuOpen || exportDialogOpen || shortcutsOpen) return undefined;
    const onPlaybackKey = (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const { key } = event;
      if (key === ' ' && event.repeat) return;
      if (key !== ' ' && key !== 'Spacebar' && key !== 'ArrowLeft' && key !== 'ArrowRight') return;
      if (typeof event.target?.closest === 'function' && event.target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], .ed-resizer',
      )) return;
      if (!videoRef.current) return;
      event.preventDefault();
      if (key === 'ArrowLeft') seekBy(-seekStepMs);
      else if (key === 'ArrowRight') seekBy(seekStepMs);
      else togglePlayback();
    };
    window.addEventListener('keydown', onPlaybackKey);
    return () => window.removeEventListener('keydown', onPlaybackKey);
  }, [confirm, exportDialogOpen, glossaryOpen, rateMenuOpen, reviewOpen, seekBy, seekStepMs, shortcutsOpen, togglePlayback]);

  useEffect(() => {
    if (reviewOpen || glossaryOpen || confirm || rateMenuOpen || exportDialogOpen || shortcutsOpen) return undefined;
    const onTimelineShortcutKey = (event) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = String(event.key).toLowerCase();
      if (key !== 'j' && key !== 'k' && key !== 'g') return;
      if (typeof event.target?.closest === 'function' && event.target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
      )) return;
      event.preventDefault();
      if (key === 'j') togglePlayheadLock();
      else if (key === 'k') setCenterTick((value) => value + 1);
      else setCenterFollow((value) => !value);
    };
    window.addEventListener('keydown', onTimelineShortcutKey);
    return () => window.removeEventListener('keydown', onTimelineShortcutKey);
  }, [confirm, exportDialogOpen, glossaryOpen, rateMenuOpen, reviewOpen, shortcutsOpen, togglePlayheadLock]);

  const saveLabel = saving === 'saving'
    ? t('editor.saving')
    : dirty
      ? t('editor.unsaved')
      : t('editor.saved');

  const filters = [
    { key: 'all', label: t('editor.filterAll'), count: stats.total },
    { key: 'flagged', label: t('editor.filterFlagged'), count: stats.flagged },
    { key: 'empty', label: t('editor.filterEmpty'), count: stats.empty },
    { key: 'edited', label: t('editor.filterEdited'), count: stats.edited },
  ];
  const leftPaneStyle = layoutViewport.mainWidth > 0
    ? { flex: `0 0 ${effectiveLayout.leftWidth}px`, width: effectiveLayout.leftWidth }
    : undefined;
  const rightPaneStyle = layoutViewport.mainWidth > 0
    ? { flex: `0 0 ${effectiveLayout.rightWidth}px`, width: effectiveLayout.rightWidth }
    : undefined;
  const timelinePaneStyle = layoutViewport.workspaceHeight > 0
    ? { height: effectiveLayout.timelineHeight }
    : undefined;
  const workspaceClass = [
    'ed-workspace',
    resizingPane === 'columns' ? 'resizing-columns' : '',
    resizingPane === 'timeline' ? 'resizing-timeline' : '',
  ].filter(Boolean).join(' ');
  const listPaneClass = effectiveLayout.leftWidth > 0 && effectiveLayout.leftWidth < 820
    ? 'ed-list-wrap narrow'
    : 'ed-list-wrap';
  const selectedCue = useMemo(
    () => cues.find((cue) => cue.id === selectedId) ?? null,
    [cues, selectedId],
  );
  const overlayCues = inspectorTab === 'position'
    ? (selectedCue ? [selectedCue] : [])
    : activeCues;
  const selectedPosition = selectedCue?.position ?? (style ? defaultCuePosition(style) : null);
  const activeSlotPosition = selectedPosition
    ? (activeSlot === 'source'
      ? { positionX: selectedPosition.sourceX, positionY: selectedPosition.sourceY }
      : { positionX: selectedPosition.x, positionY: selectedPosition.y })
    : { positionX: 50, positionY: 91.7 };

  return (
    <div className="editor-overlay" role="dialog" aria-modal="true">
      <div className="editor-shell">
        <header className="ed-top">
          <button
            className="btn small ghost ed-back"
            type="button"
            onClick={() => void handleClose()}
            disabled={exporting}
          >
            ← {t('editor.back')}
          </button>
          <button
            className="btn small ghost ed-shortcuts"
            type="button"
            onClick={() => setShortcutsOpen(true)}
            aria-haspopup="dialog"
          >
            {t('shortcuts.open')}
          </button>
          <div className="ed-title-wrap">
            <div className="ed-title" title={doc?.input || ''}>{basename(doc?.input) || '—'}</div>
            <div className="ed-sub">
              {t('editor.stats', { total: stats.total, empty: stats.empty, edited: stats.edited })}
            </div>
          </div>
          <div className={`ed-save ${dirty ? 'dirty' : ''}`}>{saveLabel}</div>
          <div className="ed-actions">
            <span className="ed-direction">{t('editor.direction', {
              source: languageLabel(doc?.sourceLang || 'auto', t, i18n.language),
              target: languageLabel(doc?.targetLang || 'zh', t, i18n.language),
            })}</span>
            <button
              className="btn small ghost ed-glossary"
              type="button"
              onClick={() => setGlossaryOpen(true)}
              disabled={exporting || loading || !cues.length}
            >
              {t('glossary.open')}
            </button>
            <button
              className="btn small accent ed-review"
              type="button"
              onClick={() => setReviewOpen(true)}
              disabled={exporting || loading || !cues.length}
            >
              {t('aiReview.open')}
            </button>
            <button
              className="btn generate"
              type="button"
              onClick={requestExport}
              disabled={exporting || loading || !cues.length}
            >
              {exporting ? t('editor.generating') : t('editor.generate')}
            </button>
          </div>
        </header>

        {error && (
          <div className="ed-error">
            <span>{error}</span>
            <button className="icon-btn" type="button" onClick={() => setError('')}>×</button>
          </div>
        )}
        {notice && (
          <div className="ed-notice" role="status">
            <span>{notice}</span>
            <button className="icon-btn" type="button" aria-label={t('aiReview.cancel')} onClick={() => setNotice('')}>×</button>
          </div>
        )}

        <div className={workspaceClass} ref={workspaceRef}>
        <div className="ed-main" ref={mainPaneRef}>
          <div className={listPaneClass} style={leftPaneStyle}>
            <div className="ed-toolbar">
              <div className="ed-tabs">
                {filters.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`ed-tab${filter === item.key ? ' active' : ''}`}
                    onClick={() => setFilter(item.key)}
                  >
                    {item.label}
                    <span className="ed-tab-count">{item.count}</span>
                  </button>
                ))}
              </div>
              <span className="ed-toolbar-hint">{t('editor.hint')}</span>
            </div>

            {loading && <div className="ed-loading">{t('editor.loading')}</div>}
            {!loading && !doc && <div className="ed-loading">{t('editor.loadFailed')}</div>}
            {!loading && doc && (
              <div className="ed-list" ref={listRef}>
                {visibleCues.map((cue) => (
                  <EditorRow
                    key={cue.id}
                    cue={cue}
                    index={indexById.get(cue.id) ?? 0}
                    selected={selectedId === cue.id}
                    active={activeIdSet.has(cue.id)}
                    canMerge={mergeableIds.has(cue.id)}
                    onSelect={selectCue}
                    onUpdate={updateCue}
                    onUpdateTime={updateCueTiming}
                    onSplit={splitCue}
                    onMerge={mergeCue}
                    onInsert={insertCue}
                    onDelete={deleteCue}
                  />
                ))}
                {!visibleCues.length && <div className="ed-empty">{t('editor.noMatch')}</div>}
              </div>
            )}
          </div>

          <EditorResizeHandle
            axis="vertical"
            label={t('editor.resizeColumns')}
            title={t('editor.resizeColumnsHint')}
            dragging={resizingPane === 'columns'}
            valueNow={Math.round(effectiveLayout.leftWidth)}
            valueMin={effectiveLayout.leftMin}
            valueMax={Math.max(effectiveLayout.leftMin, effectiveLayout.leftMax)}
            onPointerDown={(event) => startPaneResize('columns', event)}
            onPointerMove={movePaneResize}
            onPointerUp={finishPaneResize}
            onPointerCancel={finishPaneResize}
            onKeyDown={(event) => handleResizeKeyDown('columns', event)}
            onDoubleClick={(event) => resetPaneSize('columns', event)}
          />

          <aside className="ed-side" style={rightPaneStyle}>
            <div className="ed-side-head">
              <span>{t('editor.preview')}</span>
              <label className="ed-follow">
                <input
                  type="checkbox"
                  checked={follow}
                  onChange={(event) => setFollow(event.target.checked)}
                />
                {t('editor.follow')}
              </label>
            </div>
            <div
              className="ed-video-player"
              ref={videoPlayerRef}
              aria-keyshortcuts="Space ArrowLeft ArrowRight"
            >
              <div className="ed-video-wrap" ref={videoWrapRef}>
                {doc?.previewFile && (
                  <video
                    ref={videoRef}
                    className="ed-video"
                    src={window.voxsub.mediaUrl(doc.previewFile)}
                    preload="metadata"
                    onTimeUpdate={(event) => {
                      if (!playing) setCurrentMs(Math.round(event.currentTarget.currentTime * 1000));
                    }}
                    onPlay={(event) => {
                      setPlaying(true);
                      setCurrentMs(Math.round(event.currentTarget.currentTime * 1000));
                    }}
                    onPause={(event) => {
                      setPlaying(false);
                      setCurrentMs(Math.round(event.currentTarget.currentTime * 1000));
                    }}
                    onEnded={(event) => {
                      setPlaying(false);
                      setCurrentMs(Math.round(event.currentTarget.currentTime * 1000));
                    }}
                    onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
                    onLoadedMetadata={(event) => {
                      const video = event.currentTarget;
                      const value = Number(video.duration);
                      if (Number.isFinite(value) && value > 0) setDurationMs(Math.round(value * 1000));
                      if (!video.videoWidth) setVideoError(true);
                      video.playbackRate = playbackRate;
                      if (initialSeekRef.current) {
                        initialSeekRef.current = false;
                        video.pause();
                        try { video.currentTime = 0; } catch { /* ignore */ }
                        setCurrentMs(0);
                      }
                      requestAnimationFrame(measureVideoStage);
                    }}
                    onError={() => setVideoError(true)}
                  />
                )}
                <SubtitlePreviewOverlay
                  cues={overlayCues}
                  style={style}
                  stage={stage}
                  interactive={inspectorTab === 'position'}
                  activeSlot={activeSlot}
                  editableCueId={inspectorTab === 'position' ? selectedId : null}
                  onPositionChange={updateCuePosition}
                />
              </div>
              <div className="ed-video-controls">
                <button
                  type="button"
                  className="ed-video-control"
                  onClick={togglePlayback}
                  title={playing ? t('editor.pauseVideo') : t('editor.playVideo')}
                  aria-label={playing ? t('editor.pauseVideo') : t('editor.playVideo')}
                >
                  {playing ? '❚❚' : '▶'}
                </button>
                <span className="ed-video-time mono">{formatClock(currentMs)} / {formatClock(durationMs)}</span>
                <input
                  className="ed-video-progress"
                  type="range"
                  min={0}
                  max={Math.max(1, durationMs)}
                  step={100}
                  value={Math.min(Math.max(0, currentMs), Math.max(1, durationMs))}
                  onChange={(event) => seek(Number(event.target.value))}
                  aria-label={t('editor.seekVideo')}
                  style={{
                    '--video-progress': `${durationMs > 0 ? (Math.min(currentMs, durationMs) / durationMs) * 100 : 0}%`,
                  }}
                />
                <button
                  type="button"
                  className="ed-video-control"
                  onClick={toggleMute}
                  title={muted ? t('editor.unmuteVideo') : t('editor.muteVideo')}
                  aria-label={muted ? t('editor.unmuteVideo') : t('editor.muteVideo')}
                >
                  {muted ? '🔇' : '🔊'}
                </button>
                <button
                  type="button"
                  className="ed-video-control"
                  onClick={() => void toggleFullscreen()}
                  title={t('editor.fullscreenVideo')}
                  aria-label={t('editor.fullscreenVideo')}
                >
                  ⛶
                </button>
              </div>
              <div className="ed-video-options">
                <div className="ed-seek-steps" role="group" aria-label={t('editor.seekStep')}>
                  <span className="ed-video-option-label">{t('editor.seekStep')}</span>
                  {SEEK_STEP_OPTIONS_MS.map((ms) => (
                    <button
                      key={ms}
                      type="button"
                      className={`ed-seek-step${seekStepMs === ms ? ' active' : ''}`}
                      aria-pressed={seekStepMs === ms}
                      title={t('editor.seekStepHint', { seconds: ms / 1000 })}
                      onClick={() => setSeekStepMs(ms)}
                    >
                      {ms / 1000}s
                    </button>
                  ))}
                </div>
                <span
                  className="ed-video-keys"
                  title={t('editor.shortcutHint', { seconds: seekStepMs / 1000 })}
                >
                  {t('editor.shortcutHint', { seconds: seekStepMs / 1000 })}
                </span>
                <div className="ed-video-rate">
                  <span className="ed-video-option-label">{t('editor.playbackRate')}</span>
                  <VideoRateMenu
                    key={jobId}
                    value={playbackRate}
                    onChange={setPlaybackRate}
                    onOpenChange={setRateMenuOpen}
                  />
                </div>
              </div>
            </div>
            {videoError && <div className="ed-video-error">{t('editor.videoUnavailable')}</div>}
            <div className="ed-side-info">
              <div>{t('editor.count', { count: cues.length })}</div>
              {doc?.subtitleSource && (
                <div>{t(`editor.sourceKind.${doc.subtitleSource}`, { defaultValue: doc.subtitleSource })}</div>
              )}
            </div>
            <SubtitleStylePanel
              style={style}
              slot={activeSlot}
              onSlotChange={setActiveSlot}
              onToggleSource={toggleSourceSubtitle}
              tab={inspectorTab}
              onTabChange={handleInspectorTab}
              onChange={updateActiveSlotStyle}
              onApplyPreset={applyStylePreset}
              onResetStyle={resetStyle}
              onResetPosition={resetPosition}
              onBottomCenter={bottomCenter}
              slotPosition={activeSlotPosition}
              onPositionChange={updateActiveSlotPosition}
              onApplyPositionToAll={applyPositionToAll}
              burnMode={doc?.burnMode}
            />
          </aside>
        </div>

        <EditorResizeHandle
          axis="horizontal"
          label={t('editor.resizeTimeline')}
          title={t('editor.resizeTimelineHint')}
          dragging={resizingPane === 'timeline'}
          valueNow={Math.round(effectiveLayout.timelineHeight)}
          valueMin={effectiveLayout.timelineMin}
          valueMax={Math.max(effectiveLayout.timelineMin, effectiveLayout.timelineMax)}
          onPointerDown={(event) => startPaneResize('timeline', event)}
          onPointerMove={movePaneResize}
          onPointerUp={finishPaneResize}
          onPointerCancel={finishPaneResize}
          onKeyDown={(event) => handleResizeKeyDown('timeline', event)}
          onDoubleClick={(event) => resetPaneSize('timeline', event)}
        />

        <div className="ed-timeline-pane" style={timelinePaneStyle}>
          <EditorTimeline
            cues={cues}
            durationMs={durationMs}
            videoFile={doc?.previewFile || ''}
            videoName={basename(doc?.input || doc?.previewFile || '')}
            selectedId={selectedId}
            activeIds={activeCues.map((cue) => cue.id)}
            currentMs={currentMs}
            playing={playing}
            playheadLocked={playheadLocked}
            onTogglePlayheadLock={togglePlayheadLock}
            centerTick={centerTick}
            centerFollow={centerFollow}
            onToggleCenterFollow={() => setCenterFollow((value) => !value)}
            revealTick={timelineRevealTick}
            onChangeTime={updateCueTiming}
            onSelect={selectCue}
            onAdjustCueLayer={adjustCueLayer}
            onSeek={seek}
          />
        </div>
        </div>
      </div>

      {reviewOpen && (
        <AiChatReview
          jobId={jobId}
          review={review}
          beforeImport={saveNow}
          onReviewChanged={handleReviewChanged}
          onApplied={handleReviewApplied}
          onClose={closeReview}
        />
      )}

      {glossaryOpen && (
        <GlossaryUnify
          cues={cues}
          glossary={Array.isArray(doc?.glossary) ? doc.glossary : []}
          onApply={applyGlossaryChanges}
          onSaveGlossary={saveGlossary}
          onOpenAiChat={openReviewFromGlossary}
          onClose={() => setGlossaryOpen(false)}
        />
      )}

      {confirm && (
        <div className="editor-confirm-overlay" onClick={() => setConfirm(null)}>
          <div className="editor-confirm" onClick={(event) => event.stopPropagation()}>
            <div className="editor-confirm-title">{t('editor.exportTitle')}</div>
            <p className="editor-confirm-text">{t('editor.exportConfirm', { count: confirm.count })}</p>
            <div className="editor-confirm-actions">
              <button className="btn small" type="button" onClick={() => setConfirm(null)}>
                {t('editor.exportConfirmNo')}
              </button>
              <button className="btn small generate" type="button" onClick={() => void doExport(true, confirm.artifacts)}>
                {t('editor.exportConfirmYes')}
              </button>
            </div>
          </div>
        </div>
      )}

      {exportDialogOpen && (
        <ExportArtifactsDialog
          selection={exportSelection}
          onSelectionChange={setExportSelection}
          burnMode={doc?.burnMode === 'soft' ? 'soft' : 'hard'}
          onCancel={() => setExportDialogOpen(false)}
          onConfirm={confirmExportSelection}
        />
      )}

      {shortcutsOpen && (
        <ShortcutGuideModal onClose={() => setShortcutsOpen(false)} />
      )}
    </div>
  );
}
