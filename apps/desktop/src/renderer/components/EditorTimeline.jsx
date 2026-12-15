import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatClock, formatTick } from '../time';

const MAX_LANES = 3;
const LANE_HEIGHT = 30;
const CUE_HEIGHT = 26;

function assignLanes(cues) {
  const laneEnds = [];
  const lanes = new Map();
  for (const cue of cues) {
    let lane = laneEnds.findIndex((end) => end <= cue.startMs + 1);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = cue.endMs;
    lanes.set(cue.id, lane % MAX_LANES);
  }
  return lanes;
}

function tickStep(zoom) {
  if (zoom >= 24) return 1000;
  if (zoom >= 12) return 2000;
  if (zoom >= 6) return 5000;
  if (zoom >= 3) return 10_000;
  return 30_000;
}

export default function EditorTimeline({
  cues,
  durationMs,
  selectedId,
  activeId,
  currentMs,
  onChangeTime,
  onSelect,
  onSeek,
}) {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState(10);
  const [preview, setPreview] = useState(null);
  const scrollRef = useRef(null);
  const dragRef = useRef(null);

  const totalMs = useMemo(() => {
    const last = cues.reduce((max, cue) => Math.max(max, cue.endMs), 0);
    return Math.max(durationMs || 0, last, 1000);
  }, [cues, durationMs]);

  const pxPerMs = zoom / 1000;
  const width = Math.max(600, totalMs * pxPerMs + 60);
  const lanes = useMemo(() => assignLanes(cues), [cues]);
  const laneTop = (id) => (lanes.get(id) ?? 0) * LANE_HEIGHT;
  const ls = Math.max(1, totalMs / 1000);
  const ticks = useMemo(() => {
    const step = tickStep(zoom);
    const list = [];
    for (let ms = 0; ms <= totalMs; ms += step) list.push(ms);
    return list;
  }, [zoom, totalMs]);

  useEffect(() => {
    if (!selectedId) return;
    const el = scrollRef.current?.querySelector(`[data-cue="${selectedId}"]`);
    if (el) el.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }, [selectedId]);

  const fit = () => {
    const el = scrollRef.current;
    if (!el || !ls) return;
    setZoom(Math.min(60, Math.max(1, (el.clientWidth - 40) / ls)));
  };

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
    onSelect(cue.id, { seek: false });
  };

  const moveDrag = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    if (Math.abs(dx) > 2) drag.moved = true;
    const delta = dx / pxPerMs;
    let startMs = drag.startMs;
    let endMs = drag.endMs;
    if (drag.mode === 'move') {
      startMs = Math.max(0, Math.round(drag.startMs + delta));
      endMs = Math.max(startMs + 100, Math.round(drag.endMs + delta));
    } else if (drag.mode === 'start') {
      startMs = Math.max(0, Math.min(drag.endMs - 100, Math.round(drag.startMs + delta)));
    } else {
      endMs = Math.max(drag.startMs + 100, Math.round(drag.endMs + delta));
    }
    drag.live = { startMs, endMs };
    setPreview({ id: drag.id, startMs, endMs });
  };

  const endDrag = (event, cue) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    setPreview(null);
    if (drag.moved && drag.live) {
      onChangeTime(drag.id, drag.live);
    } else {
      onSeek(cue.startMs);
    }
  };

  const cancelDrag = () => {
    dragRef.current = null;
    setPreview(null);
  };

  const trackClick = (event) => {
    if (event.target.closest?.('.ed-cue')) return;
    const inner = event.currentTarget.querySelector('.ed-timeline-inner');
    if (!inner) return;
    const rect = inner.getBoundingClientRect();
    const ms = Math.max(0, Math.round((event.clientX - rect.left) / pxPerMs));
    onSeek(ms);
  };

  return (
    <section className="ed-timeline">
      <div className="ed-timeline-bar">
        <span className="ed-timeline-title">{t('editor.timeline')}</span>
        <span className="ed-timeline-time mono">
          {formatClock(currentMs)} / {formatClock(totalMs)}
        </span>
        <span className="ed-timeline-hint">{t('editor.timelineHint')}</span>
        <div className="ed-timeline-zoom">
          <button className="btn small ghost" type="button" onClick={() => setZoom((v) => Math.max(1, v / 1.6))}>−</button>
          <button className="btn small ghost" type="button" onClick={fit}>{t('editor.fit')}</button>
          <button className="btn small ghost" type="button" onClick={() => setZoom((v) => Math.min(60, v * 1.6))}>＋</button>
        </div>
      </div>
      <div className="ed-timeline-scroll" ref={scrollRef} onClick={trackClick}>
        <div className="ed-timeline-inner" style={{ width }}>
          <div className="ed-ruler">
            {ticks.map((ms) => (
              <span key={ms} className="ed-tick mono" style={{ left: ms * pxPerMs }}>
                {formatTick(ms)}
              </span>
            ))}
          </div>
          <div className="ed-lanes" style={{ height: MAX_LANES * LANE_HEIGHT + 8 }}>
            {cues.map((cue, index) => {
              const shown = preview && preview.id === cue.id ? preview : cue;
              const left = shown.startMs * pxPerMs;
              const boxWidth = Math.max(4, (shown.endMs - shown.startMs) * pxPerMs);
              const empty = !String(cue.targetText ?? '').trim();
              const classes = [
                'ed-cue',
                selectedId === cue.id ? 'selected' : '',
                activeId === cue.id ? 'active' : '',
                empty ? 'empty' : '',
                cue.fallback ? 'fallback' : '',
                cue.edited ? 'edited' : '',
              ].filter(Boolean).join(' ');
              return (
                <div
                  key={cue.id}
                  data-cue={cue.id}
                  className={classes}
                  style={{ left, width: boxWidth, top: laneTop(cue.id), height: CUE_HEIGHT }}
                  onPointerDown={(event) => startDrag(event, cue)}
                  onPointerMove={moveDrag}
                  onPointerUp={(event) => endDrag(event, cue)}
                  onPointerCancel={cancelDrag}
                  onClick={(event) => event.stopPropagation()}
                  title={`${index + 1}. ${cue.targetText || cue.sourceText}`}
                >
                  <span data-handle="start" className="ed-cue-handle start" />
                  <span className="ed-cue-label">
                    <b className="mono">{index + 1}</b>
                    {boxWidth >= 48 && (
                      <span>{String(cue.targetText || cue.sourceText || '').replace(/\s+/g, ' ').slice(0, 40)}</span>
                    )}
                  </span>
                  <span data-handle="end" className="ed-cue-handle end" />
                </div>
              );
            })}
          </div>
          <div className="ed-playhead" style={{ left: Math.max(0, currentMs * pxPerMs) }} />
        </div>
      </div>
    </section>
  );
}
