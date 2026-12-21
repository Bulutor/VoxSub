import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { formatClock, formatTick } from '../time';
import {
  TIMELINE_CUE_HEIGHT as CUE_HEIGHT,
  TIMELINE_GROUP_GAP as GROUP_GAP,
  TIMELINE_MAX_GROUPS as MAX_GROUPS,
  TIMELINE_ROW_GAP as ROW_GAP,
  TIMELINE_RULER_HEIGHT as RULER_HEIGHT,
  TIMELINE_VIDEO_GAP as VIDEO_TRACK_GAP,
  TIMELINE_VIDEO_HEIGHT as VIDEO_TRACK_HEIGHT,
  assignTimelineLanes,
  timelineLaneCount,
} from '../timelineLayout';
import {
  NUDGE_STEP_MS,
  alignCueEdgeToPlayhead,
  nudgeCueTiming,
  snapDragTiming,
  timingGaps,
} from '../subtitleTiming';
import { minorTickStep, tickStep } from '../timelineRuler';

const CUE_INSET = 1;
const ZOOM_MIN = 1;
const ZOOM_MAX = 240;
const DEFAULT_MIN_ZOOM = 10;
const DEFAULT_MAX_TEXT_LINES = 4;
const CUE_TEXT_CHROME = 40;
const ZOOM_SLIDER_STEPS = 1000;
const VIDEO_TRACK_HEAD = 18;
const VIDEO_TILE_WIDTH = 76;
const EDGE_SCROLL_ZONE = 56;
const EDGE_SCROLL_MIN = 240;
const EDGE_SCROLL_MAX = 1800;
const TIMELINE_PADDING = 14;
const SNAP_PX = 7;

function zoomToSlider(zoom) {
  return Math.round((Math.log(zoom / ZOOM_MIN) / Math.log(ZOOM_MAX / ZOOM_MIN)) * ZOOM_SLIDER_STEPS);
}

function sliderToZoom(value) {
  return ZOOM_MIN * Math.pow(ZOOM_MAX / ZOOM_MIN, Number(value) / ZOOM_SLIDER_STEPS);
}

function computeDefaultZoom(cues) {
  if (!cues.length) return DEFAULT_MIN_ZOOM;
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return DEFAULT_MIN_ZOOM;
  const family = 'Inter, "Segoe UI", "Microsoft YaHei UI", "Noto Sans Thai", sans-serif';
  let best = DEFAULT_MIN_ZOOM;
  for (const cue of cues) {
    const durationSec = Math.max(0.05, (cue.endMs - cue.startMs) / 1000);
    ctx.font = `500 12.5px ${family}`;
    const sourceWidth = ctx.measureText(String(cue.sourceText ?? '').replace(/\s+/g, ' ').trim()).width;
    ctx.font = `600 12.5px ${family}`;
    const targetWidth = ctx.measureText(String(cue.targetText ?? '').replace(/\s+/g, ' ').trim() || '—').width;
    const textWidth = Math.max(sourceWidth, targetWidth);
    const neededBoxWidth = textWidth / DEFAULT_MAX_TEXT_LINES + CUE_TEXT_CHROME;
    best = Math.max(best, neededBoxWidth / durationSec);
  }
  return Math.min(ZOOM_MAX, Math.max(DEFAULT_MIN_ZOOM, Math.ceil(best)));
}

export default function EditorTimeline({
  cues,
  durationMs,
  selectedId,
  activeId,
  activeIds,
  currentMs,
  playing = false,
  playheadLocked = false,
  onTogglePlayheadLock,
  centerTick = 0,
  centerFollow = false,
  onToggleCenterFollow,
  revealTick,
  videoFile,
  videoName,
  onChangeTime,
  onSelect,
  onAdjustCueLayer,
  onSeek,
}) {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState(DEFAULT_MIN_ZOOM);
  const [preview, setPreview] = useState(null);
  const [snapMs, setSnapMs] = useState(null);
  const [thumbnailState, setThumbnailState] = useState({ status: 'idle', frames: [] });
  const [cueMenu, setCueMenu] = useState(null);
  const scrollRef = useRef(null);
  const menuRef = useRef(null);
  const dragRef = useRef(null);
  const playheadDragRef = useRef(null);
  const defaultZoomRef = useRef(false);
  const pagingRef = useRef(null);
  const currentMsRef = useRef(currentMs);
  const playheadClickRef = useRef({ inside: false, stamp: 0, doubleClick: false });
  const [viewportWidth, setViewportWidth] = useState(0);
  const [pagingTail, setPagingTail] = useState(0);
  currentMsRef.current = currentMs;
  const activeLookup = useMemo(() => new Set(
    Array.isArray(activeIds) ? activeIds : (activeId ? [activeId] : []),
  ), [activeId, activeIds]);

  const totalMs = useMemo(() => {
    const last = cues.reduce((max, cue) => Math.max(max, cue.endMs), 0);
    return Math.max(durationMs || 0, last, 1000);
  }, [cues, durationMs]);
  const roundedVideoDurationMs = Math.max(0, Math.round((durationMs || 0) / 1000) * 1000);
  const hasVideoTrack = Boolean(videoFile) && durationMs > 0;

  const pxPerMs = zoom / 1000;
  const baseWidth = Math.max(600, totalMs * pxPerMs + 60);
  const width = baseWidth + pagingTail;
  const lanes = useMemo(() => assignTimelineLanes(cues, { maxGroups: MAX_GROUPS }), [cues]);
  const laneCount = useMemo(() => timelineLaneCount(lanes, MAX_GROUPS), [lanes]);
  const laneCues = useMemo(() => {
    const groups = Array.from({ length: laneCount }, () => []);
    cues.forEach((cue, index) => {
      groups[lanes.get(cue.id) ?? 0].push({ cue, index });
    });
    for (const group of groups) group.sort((a, b) => a.cue.startMs - b.cue.startMs);
    return groups;
  }, [cues, lanes, laneCount]);
  const clipWidth = hasVideoTrack ? Math.max(2, durationMs * pxPerMs) : 0;
  const videoTileCount = hasVideoTrack && thumbnailState.status === 'ready'
    ? Math.ceil(clipWidth / VIDEO_TILE_WIDTH)
    : 0;
  const zoomSliderValue = zoomToSlider(zoom);
  const selectedCue = useMemo(
    () => cues.find((cue) => cue.id === selectedId) ?? null,
    [cues, selectedId],
  );
  const selectedGaps = useMemo(
    () => timingGaps(cues, selectedId),
    [cues, selectedId],
  );
  const ticks = useMemo(() => {
    const step = tickStep(zoom);
    const list = [];
    for (let ms = 0; ms <= totalMs; ms += step) list.push(ms);
    return list;
  }, [zoom, totalMs]);
  const minorMs = useMemo(() => minorTickStep(tickStep(zoom), zoom), [zoom]);

  const centerPlayhead = () => {
    const el = scrollRef.current;
    if (!el) return;
    const line = el.querySelector('.ed-playhead-line');
    if (!line) return;
    const viewport = el.getBoundingClientRect();
    const lineRect = line.getBoundingClientRect();
    const delta = (lineRect.left + lineRect.width / 2) - (viewport.left + viewport.width / 2);
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    el.scrollLeft = Math.max(0, Math.min(maxScroll, el.scrollLeft + delta));
  };

  useEffect(() => {
    if (defaultZoomRef.current || !cues.length) return;
    defaultZoomRef.current = true;
    setZoom(computeDefaultZoom(cues));
  }, [cues]);

  useEffect(() => {
    if (!selectedId || centerFollow) return;
    const el = scrollRef.current?.querySelector(`[data-cue="${selectedId}"]`);
    if (el) el.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }, [selectedId, revealTick]);

  useEffect(() => {
    if (!centerFollow) return;
    centerPlayhead();
  }, [centerFollow, currentMs, pxPerMs, viewportWidth, totalMs]);

  useEffect(() => {
    if (centerTick > 0) centerPlayhead();
  }, [centerTick]);

  useEffect(() => {
    if (!cueMenu) return undefined;
    const close = (event) => {
      if (event?.target instanceof Node && menuRef.current?.contains(event.target)) return;
      setCueMenu(null);
    };
    const closeOnKey = (event) => {
      if (event.key === 'Escape') setCueMenu(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', closeOnKey);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', closeOnKey);
    };
  }, [cueMenu]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const measure = () => setViewportWidth(Math.max(0, el.clientWidth - TIMELINE_PADDING * 2));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setPagingTail(0);
    pagingRef.current = null;
  }, [zoom, viewportWidth, totalMs]);

  useEffect(() => {
    if (!playing || centerFollow) return;
    pagingRef.current = null;
    if (viewportWidth <= 0) return;
    const el = scrollRef.current;
    if (!el) return;
    const pageWidth = viewportWidth;
    const endPx = totalMs * pxPerMs;
    if (endPx <= pageWidth) return;
    const headPx = Math.max(0, currentMsRef.current * pxPerMs);
    let origin = el.scrollLeft;
    if (headPx < origin || headPx >= origin + pageWidth) {
      origin = Math.max(0, Math.floor(headPx / pageWidth) * pageWidth);
      el.scrollLeft = origin;
    }
    const pageCount = Math.max(1, Math.ceil((endPx - origin) / pageWidth));
    pagingRef.current = { origin, pageWidth };
    setPagingTail(Math.max(0, origin + pageCount * pageWidth - baseWidth));
  }, [centerFollow, playing, zoom, viewportWidth, totalMs]);

  useEffect(() => {
    if (!playing || centerFollow) return;
    const el = scrollRef.current;
    let page = pagingRef.current;
    if (!el || !page) return;
    let x = currentMs * pxPerMs - page.origin;
    if (x < -0.5) {
      // 播放中跳回当前页起点之前（如播完后重播）：把竖线所在时间作为新页首
      const origin = Math.max(0, currentMs * pxPerMs);
      const pageCount = Math.max(1, Math.ceil((totalMs * pxPerMs - origin) / page.pageWidth));
      page = { origin, pageWidth: page.pageWidth };
      pagingRef.current = page;
      setPagingTail(Math.max(0, origin + pageCount * page.pageWidth - baseWidth));
      x = 0;
    }
    const pageIndex = Math.floor(Math.max(0, x) / page.pageWidth);
    const target = page.origin + pageIndex * page.pageWidth;
    if (Math.abs(el.scrollLeft - target) >= 0.5) el.scrollLeft = target;
  }, [centerFollow, currentMs, playing, pxPerMs, pagingTail, viewportWidth, totalMs]);

  useEffect(() => {
    if (!videoFile || !roundedVideoDurationMs) {
      setThumbnailState({ status: 'idle', frames: [] });
      return undefined;
    }
    if (typeof window.voxsub?.getVideoThumbnails !== 'function') {
      setThumbnailState({ status: 'error', frames: [] });
      return undefined;
    }
    let cancelled = false;
    setThumbnailState({ status: 'loading', frames: [] });
    window.voxsub.getVideoThumbnails({ source: videoFile, durationMs: roundedVideoDurationMs })
      .then((result) => {
        if (cancelled) return;
        if (result?.ok && Array.isArray(result.frames) && result.frames.length) {
          setThumbnailState({ status: 'ready', frames: result.frames });
        } else {
          setThumbnailState({ status: 'error', frames: [] });
        }
      })
      .catch(() => {
        if (!cancelled) setThumbnailState({ status: 'error', frames: [] });
      });
    return () => { cancelled = true; };
  }, [videoFile, roundedVideoDurationMs]);

  const startDrag = (event, cue) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const handle = event.target?.dataset?.handle;
    const mode = handle === 'start' ? 'start' : handle === 'end' ? 'end' : 'move';
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic events in tests have no active pointer; dragging still works
      // through the pointermove/pointerup handlers below.
    }
    dragRef.current = {
      id: cue.id,
      mode,
      startX: event.clientX,
      startMs: cue.startMs,
      endMs: cue.endMs,
      moved: false,
      live: { startMs: cue.startMs, endMs: cue.endMs },
    };
    setSnapMs(null);
    onSelect(cue.id, { seek: false, revealList: true });
  };

  const moveDrag = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    if (Math.abs(dx) > 2) drag.moved = true;
    const delta = dx / pxPerMs;
    let desired;
    if (drag.mode === 'move') {
      desired = {
        startMs: Math.round(drag.startMs + delta),
        endMs: Math.round(drag.endMs + delta),
      };
    } else if (drag.mode === 'start') {
      desired = {
        startMs: Math.round(drag.startMs + delta),
        endMs: drag.endMs,
      };
    } else {
      desired = {
        startMs: drag.startMs,
        endMs: Math.round(drag.endMs + delta),
      };
    }
    const movingEdge = drag.mode === 'start'
      ? desired.startMs
      : drag.mode === 'end'
        ? desired.endMs
        : null;
    const targets = [0, Math.round(currentMs)];
    if (durationMs > 0) targets.push(Math.round(durationMs));
    for (const cue of cues) {
      if (cue.id === drag.id) continue;
      targets.push(cue.startMs, cue.endMs);
    }
    if (movingEdge !== null) {
      targets.push(Math.round(movingEdge / 1000) * 1000);
    } else {
      targets.push(
        Math.round(desired.startMs / 1000) * 1000,
        Math.round(desired.endMs / 1000) * 1000,
      );
    }
    const toleranceMs = Math.max(20, Math.min(150, SNAP_PX / pxPerMs));
    const snapped = snapDragTiming(cues, drag.id, desired, {
      mode: drag.mode,
      durationMs,
      targets,
      toleranceMs,
    });
    drag.live = { startMs: snapped.startMs, endMs: snapped.endMs };
    setSnapMs(snapped.snapMs);
    setPreview({ id: drag.id, startMs: snapped.startMs, endMs: snapped.endMs });
  };

  const endDrag = (event, cue) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    setPreview(null);
    setSnapMs(null);
    if (drag.moved && drag.live) {
      onChangeTime(drag.id, drag.live);
    } else if (!playheadLocked) {
      onSeek(cue.startMs, { pause: true });
    }
  };

  const cancelDrag = () => {
    dragRef.current = null;
    setPreview(null);
    setSnapMs(null);
  };

  const onCueKeyDown = (event, cue) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    if (event.ctrlKey && !event.metaKey && (event.shiftKey !== event.altKey)) {
      // Ctrl+Shift aligns the start; Ctrl+Alt aligns the end. Direction matters:
      // ← only reaches a playhead on the left, → only one on the right.
      const edgeMode = event.shiftKey ? 'start' : 'end';
      event.preventDefault();
      event.stopPropagation();
      const aligned = alignCueEdgeToPlayhead(cue, edgeMode, currentMs, direction);
      if (!aligned.changed) return;
      const accepted = onChangeTime(cue.id, { startMs: aligned.startMs, endMs: aligned.endMs });
      if (accepted !== false) onSelect(cue.id, { seek: false, revealList: true });
      return;
    }
    if (event.metaKey) return;
    // Plain ←/→ are video seek shortcuts everywhere, including a focused
    // cue bar. Only modified arrows edit timing: Ctrl moves the whole cue,
    // Shift trims the end and Alt trims the start.
    if (!event.ctrlKey && !event.shiftKey && !event.altKey) return;
    const mode = event.altKey ? 'start' : event.shiftKey ? 'end' : 'move';
    const next = nudgeCueTiming(cues, cue.id, mode, direction * NUDGE_STEP_MS, durationMs);
    event.preventDefault();
    event.stopPropagation();
    if (!next.changed) return;
    onChangeTime(cue.id, { startMs: next.startMs, endMs: next.endMs });
    onSelect(cue.id, { seek: false, revealList: true });
  };

  const openCueMenu = (event, cue) => {
    event.preventDefault();
    event.stopPropagation();
    onSelect?.(cue.id, { seek: false });
    setSnapMs(null);
    const width = 132;
    const height = 78;
    setCueMenu({
      id: cue.id,
      x: Math.max(4, Math.min(Math.max(4, window.innerWidth - width - 4), event.clientX)),
      y: Math.max(4, Math.min(Math.max(4, window.innerHeight - height - 4), event.clientY)),
    });
  };

  const timeAtClientX = (clientX) => {
    const inner = scrollRef.current?.querySelector('.ed-timeline-inner');
    if (!inner) return 0;
    const rect = inner.getBoundingClientRect();
    return Math.max(0, Math.min(totalMs, Math.round((clientX - rect.left) / pxPerMs)));
  };

  const edgeScrollSpeed = (clientX) => {
    const el = scrollRef.current;
    if (!el) return 0;
    const bounds = el.getBoundingClientRect();
    const zone = Math.min(EDGE_SCROLL_ZONE, bounds.width / 4);
    if (clientX >= bounds.right - zone) {
      const intensity = Math.min(1, (clientX - (bounds.right - zone)) / zone);
      return EDGE_SCROLL_MIN + (EDGE_SCROLL_MAX - EDGE_SCROLL_MIN) * intensity;
    }
    if (clientX <= bounds.left + zone) {
      const intensity = Math.min(1, ((bounds.left + zone) - clientX) / zone);
      return -(EDGE_SCROLL_MIN + (EDGE_SCROLL_MAX - EDGE_SCROLL_MIN) * intensity);
    }
    return 0;
  };

  const stopPlayheadDrag = () => {
    const drag = playheadDragRef.current;
    if (!drag) return;
    playheadDragRef.current = null;
    if (drag.raf) cancelAnimationFrame(drag.raf);
    window.removeEventListener('pointermove', drag.move);
    window.removeEventListener('pointerup', drag.up);
    window.removeEventListener('pointercancel', drag.cancel);
  };

  useEffect(() => stopPlayheadDrag, []);

  const startPlayheadDrag = (event) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    stopPlayheadDrag();
    const pointerId = event.pointerId;
    try {
      event.currentTarget.setPointerCapture?.(pointerId);
    } catch {
      // Window-level listeners below still keep the drag alive without capture.
    }
    const drag = { pointerId, clientX: event.clientX, lastMs: null, lastFrame: 0, raf: 0 };
    const seekToPointer = () => {
      const active = playheadDragRef.current;
      if (!active || active.pointerId !== pointerId) return;
      const ms = timeAtClientX(active.clientX);
      if (ms === active.lastMs) return;
      active.lastMs = ms;
      onSeek(ms, { pause: true });
    };
    const move = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const active = playheadDragRef.current;
      if (!active) return;
      active.clientX = moveEvent.clientX;
      seekToPointer();
    };
    const up = (upEvent) => {
      if (upEvent.pointerId === pointerId) stopPlayheadDrag();
    };
    const cancel = (cancelEvent) => {
      if (cancelEvent.pointerId === pointerId) stopPlayheadDrag();
    };
    const tick = (now) => {
      const active = playheadDragRef.current;
      if (!active || active.pointerId !== pointerId) return;
      const elapsed = active.lastFrame ? Math.min(50, Math.max(0, now - active.lastFrame)) : 0;
      active.lastFrame = now;
      const el = scrollRef.current;
      const speed = edgeScrollSpeed(active.clientX);
      if (el && elapsed > 0 && speed !== 0) {
        const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
        const next = Math.max(0, Math.min(maxScroll, el.scrollLeft + (speed * elapsed) / 1000));
        if (next !== el.scrollLeft) el.scrollLeft = next;
        seekToPointer();
      }
      active.raf = requestAnimationFrame(tick);
    };
    Object.assign(drag, { move, up, cancel });
    playheadDragRef.current = drag;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    seekToPointer();
    drag.raf = requestAnimationFrame(tick);
  };

  const onPlayheadKeyDown = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 1000 : 100;
    const delta = event.key === 'ArrowRight' ? step : -step;
    onSeek(Math.max(0, Math.min(totalMs, Math.round(currentMs) + delta)), { pause: true });
  };

  const onPlayheadHitPointerDown = (event) => {
    const handle = event.currentTarget.parentElement?.querySelector('.ed-playhead-handle');
    if (!handle) return;
    const rect = handle.getBoundingClientRect();
    const inside = event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom;
    const stamp = performance.now();
    const previous = playheadClickRef.current;
    playheadClickRef.current = {
      inside,
      stamp,
      doubleClick: inside && previous.inside && stamp - previous.stamp <= 500,
    };
  };

  const onPlayheadDoubleClick = (event) => {
    const click = playheadClickRef.current;
    if (!click.doubleClick || performance.now() - click.stamp > 500) return;
    event.preventDefault();
    event.stopPropagation();
    playheadClickRef.current = { ...click, doubleClick: false };
    onTogglePlayheadLock?.();
  };

  const trackClick = (event) => {
    if (event.target.closest?.('.ed-cue')) return;
    onSeek(timeAtClientX(event.clientX));
  };

  return (
    <>
    <section className="ed-timeline">
      <div className="ed-timeline-bar">
        <span className="ed-timeline-title">{t('editor.timeline')}</span>
        <span className="ed-timeline-time mono">
          {formatClock(currentMs)} / {formatClock(totalMs)}
        </span>
        <span className="ed-timeline-legend">
          <span><i className="ed-legend-dot source" />{t('editor.trackSource')}</span>
          <span><i className="ed-legend-dot target" />{t('editor.trackTarget')}</span>
        </span>
        <span className="ed-timeline-hint">{t('editor.timelineHint')}</span>
        <button
          type="button"
          className={`ed-center-follow${centerFollow ? ' on' : ''}`}
          aria-pressed={centerFollow}
          title={t('editor.centerFollowHint')}
          data-center-follow={centerFollow ? 'true' : 'false'}
          onClick={() => onToggleCenterFollow?.()}
        >
          {t('editor.centerFollowLabel')}
        </button>
        {selectedCue && (
          <span className="ed-timing-gaps mono">
            {selectedGaps.beforeMs !== null && (
              <span>{t('editor.gapBefore', { ms: selectedGaps.beforeMs })}</span>
            )}
            {selectedGaps.afterMs !== null && (
              <span>{t('editor.gapAfter', { ms: selectedGaps.afterMs })}</span>
            )}
          </span>
        )}
        <div className="ed-timeline-zoom">
          <button className="btn small ghost" type="button" onClick={() => setZoom((v) => Math.max(ZOOM_MIN, v / 1.6))}>−</button>
          <input
            className="ed-zoom-slider"
            type="range"
            min={0}
            max={ZOOM_SLIDER_STEPS}
            step={1}
            value={zoomSliderValue}
            onChange={(event) => setZoom(sliderToZoom(event.target.value))}
            aria-label={t('editor.zoomLevel')}
            style={{ '--zoom-progress': `${(zoomSliderValue / ZOOM_SLIDER_STEPS) * 100}%` }}
          />
          <button className="btn small ghost" type="button" onClick={() => setZoom((v) => Math.min(ZOOM_MAX, v * 1.6))}>＋</button>
        </div>
      </div>
      <div className="ed-timeline-scroll" ref={scrollRef} onClick={trackClick}>
        <div className="ed-timeline-inner" style={{ width }}>
          <div className="ed-ruler">
            {minorMs < tickStep(zoom) && (
              <div
                className="ed-ruler-minor"
                aria-hidden="true"
                style={{ '--minor-tick-step': `${minorMs * pxPerMs}px` }}
              />
            )}
            {ticks.map((ms) => (
              <span key={ms} className="ed-tick mono" style={{ left: ms * pxPerMs }}>
                {formatTick(ms)}
              </span>
            ))}
          </div>
          <div className="ed-lanes" style={{ paddingTop: RULER_HEIGHT }}>
            {laneCues.map((groupCues, lane) => (
              <div
                key={`group-${lane}`}
                className="ed-cue-group"
                style={{ marginBottom: lane === laneCues.length - 1 ? 0 : GROUP_GAP }}
              >
                {['source', 'target'].map((track) => {
                  let previousRight = null;
                  const isSource = track === 'source';
                  return (
                    <div
                      key={track}
                      className={`ed-cue-row ed-cue-row-${track}`}
                      style={{ minHeight: CUE_HEIGHT, marginTop: isSource ? 0 : ROW_GAP }}
                    >
                      {groupCues.map(({ cue, index }) => {
                        const shown = preview && preview.id === cue.id ? preview : cue;
                        const startPx = shown.startMs * pxPerMs;
                        const endPx = shown.endMs * pxPerMs;
                        const marginLeft = previousRight === null
                          ? startPx + CUE_INSET
                          : startPx + CUE_INSET - previousRight;
                        const boxWidth = Math.max(2, endPx - startPx - CUE_INSET * 2);
                        previousRight = startPx + CUE_INSET + boxWidth;
                        const empty = !String(cue.targetText ?? '').trim();
                        const sourceText = String(cue.sourceText ?? '').replace(/\s+/g, ' ').trim();
                        const targetText = String(cue.targetText ?? '').replace(/\s+/g, ' ').trim();
                        const showText = boxWidth >= 30;
                        const showNumber = boxWidth >= 84;
                        const compact = !showText;
                        const states = [
                          selectedId === cue.id ? 'selected' : '',
                          activeLookup.has(cue.id) ? 'active' : '',
                          empty ? 'empty' : '',
                          cue.fallback ? 'fallback' : '',
                          cue.edited ? 'edited' : '',
                        ].filter(Boolean).join(' ');
                        const boxText = isSource ? (sourceText || '—') : (targetText || t('editor.empty'));
                        return (
                          <div
                            key={cue.id}
                            data-cue={cue.id}
                            data-track={track}
                            className={`ed-cue ed-cue-${track}${compact ? ' compact' : ''}${states ? ` ${states}` : ''}`}
                            style={{ marginLeft, width: boxWidth, minHeight: CUE_HEIGHT }}
                            onPointerDown={(event) => startDrag(event, cue)}
                            onPointerMove={moveDrag}
                            onPointerUp={(event) => endDrag(event, cue)}
                            onPointerCancel={cancelDrag}
                            onClick={(event) => event.stopPropagation()}
                            onContextMenu={(event) => openCueMenu(event, cue)}
                            onKeyDown={(event) => onCueKeyDown(event, cue)}
                            tabIndex={selectedId === cue.id ? 0 : -1}
                            title={`${index + 1}. ${sourceText}\n${targetText || t('editor.empty')}\n${t('editor.timelineKeyHint')}`}
                          >
                            <span data-handle="start" className="ed-cue-handle start" />
                            {isSource && showNumber && <b className="ed-cue-number mono">{index + 1}</b>}
                            {showText && <span className="ed-cue-text">{boxText}</span>}
                            <span data-handle="end" className="ed-cue-handle end" />
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {hasVideoTrack && (
            <div
              className="ed-video-lane"
              style={{ marginTop: VIDEO_TRACK_GAP, height: VIDEO_TRACK_HEIGHT }}
            >
              <div
                className="ed-video-track"
                style={{ width: clipWidth }}
                aria-label={t('editor.videoTrack')}
              >
                <div className="ed-video-track-head">
                  <span className="ed-video-track-name">{videoName}</span>
                  <span className="ed-video-track-duration mono">{formatClock(Math.round(durationMs))}</span>
                </div>
                <div className="ed-video-film">
                  {thumbnailState.status === 'ready' ? (
                    Array.from({ length: videoTileCount }, (_, tile) => {
                      const centerMs = ((tile + 0.5) * VIDEO_TILE_WIDTH) / pxPerMs;
                      const frameIndex = Math.min(
                        thumbnailState.frames.length - 1,
                        Math.max(0, Math.floor((centerMs / durationMs) * thumbnailState.frames.length)),
                      );
                      return (
                        <img
                          key={tile}
                          className="ed-video-tile"
                          src={window.voxsub.mediaUrl(thumbnailState.frames[frameIndex])}
                          alt=""
                          draggable={false}
                          style={{ width: VIDEO_TILE_WIDTH }}
                        />
                      );
                    })
                  ) : (
                    <span className={`ed-video-film-state${thumbnailState.status === 'error' ? ' error' : ''}`}>
                      {thumbnailState.status === 'error'
                        ? t('editor.videoThumbnailsFailed')
                        : t('editor.videoThumbnailsLoading')}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
          {snapMs !== null && (
            <div
              className="ed-snap-line"
              style={{ left: snapMs * pxPerMs }}
              aria-hidden="true"
            />
          )}
          <div
            className={`ed-playhead${playheadLocked ? ' locked' : ''}`}
            style={{ left: Math.max(0, currentMs * pxPerMs) }}
            role="slider"
            aria-label={t('editor.timeline')}
            title={t(playheadLocked ? 'editor.unlockPlayheadHint' : 'editor.lockPlayheadHint')}
            data-locked={playheadLocked ? 'true' : 'false'}
            aria-valuemin={0}
            aria-valuemax={Math.round(totalMs)}
            aria-valuenow={Math.round(Math.max(0, Math.min(totalMs, currentMs)))}
            tabIndex={0}
            onPointerDown={startPlayheadDrag}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={onPlayheadKeyDown}
            onDoubleClick={onPlayheadDoubleClick}
          >
            <span
              className="ed-playhead-hit"
              title={t(playheadLocked ? 'editor.unlockPlayheadHint' : 'editor.lockPlayheadHint')}
              onPointerDown={onPlayheadHitPointerDown}
            />
            <span className="ed-playhead-handle" />
            <span className="ed-playhead-line" />
          </div>
        </div>
      </div>
    </section>
    {cueMenu && createPortal(
      <div
        ref={menuRef}
        className="ed-cue-menu"
        role="menu"
        style={{ left: cueMenu.x, top: cueMenu.y }}
        onContextMenu={(event) => event.preventDefault()}
      >
        <button
          type="button"
          role="menuitem"
          className="ed-cue-menu-item"
          onClick={() => {
            onAdjustCueLayer?.(cueMenu.id, 1);
            setCueMenu(null);
          }}
        >
          <span aria-hidden="true">↑</span>
          {t('editor.layerUp')}
        </button>
        <button
          type="button"
          role="menuitem"
          className="ed-cue-menu-item"
          onClick={() => {
            onAdjustCueLayer?.(cueMenu.id, -1);
            setCueMenu(null);
          }}
        >
          <span aria-hidden="true">↓</span>
          {t('editor.layerDown')}
        </button>
      </div>,
      document.body,
    )}
    </>
  );
}
