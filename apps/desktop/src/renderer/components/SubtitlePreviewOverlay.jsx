import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const SNAP_X = [8, 50, 92];
const SNAP_Y = [15, 50, 88];
const SNAP_DISTANCE = 1.6;

function clampPercent(value) {
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}

function nearestGuide(value, guides) {
  for (const guide of guides) {
    if (Math.abs(value - guide) <= SNAP_DISTANCE) return guide;
  }
  return null;
}

function subtitleTextStyle(values, scale) {
  const outlinePx = Math.max(0, values.outlineWidth * scale);
  const shadowPx = Math.max(0, values.shadow * scale);
  return {
    left: `${values.positionX}%`,
    top: `${values.positionY}%`,
    color: values.color,
    fontFamily: `${values.fontFamily}, "Microsoft YaHei", sans-serif`,
    fontSize: `${Math.max(8, values.fontSize * scale)}px`,
    fontWeight: values.bold ? 700 : 400,
    fontStyle: values.italic ? 'italic' : 'normal',
    textDecoration: values.underline ? 'underline' : 'none',
    textUnderlineOffset: '0.12em',
    letterSpacing: `${values.letterSpacing * scale}px`,
    WebkitTextStroke: outlinePx > 0 ? `${outlinePx}px #000` : undefined,
    paintOrder: 'stroke fill',
    textShadow: shadowPx > 0 ? `${shadowPx}px ${shadowPx}px 0 rgba(0, 0, 0, 0.85)` : undefined,
  };
}

function slotValues(style, cue, slot) {
  const position = cue?.position;
  if (slot === 'source') {
    const base = style.sourceStyle ?? style;
    return {
      ...base,
      positionX: position?.sourceX ?? base.positionX,
      positionY: position?.sourceY ?? base.positionY,
    };
  }
  return {
    ...style,
    positionX: position?.x ?? style.positionX,
    positionY: position?.y ?? style.positionY,
  };
}

export default function SubtitlePreviewOverlay({
  cues,
  style,
  stage,
  interactive = false,
  activeSlot = 'target',
  editableCueId = null,
  onPositionChange,
}) {
  const { t } = useTranslation();
  const dragRef = useRef(null);
  const [dragging, setDragging] = useState(null);
  const [guides, setGuides] = useState({ x: null, y: null });

  const visibleCues = Array.isArray(cues) ? cues : (cues ? [cues] : []);
  if (!visibleCues.length || !style || stage.width < 2 || stage.height < 2) return null;

  const scale = stage.height / 288;
  const topCue = visibleCues[visibleCues.length - 1];
  const topSourceText = String(topCue?.sourceText ?? '').trim();
  const topSourceBadge = topSourceText.replace(/\s+/g, ' ');
  const slotLabel = (key) => t(key === 'source' ? 'subtitleStyle.slotSource' : 'subtitleStyle.slotTarget');
  const isEditable = (cue, key) => interactive && editableCueId === cue.id && activeSlot === key;

  const startDrag = (event, cue, slot) => {
    if (!isEditable(cue, slot.key) || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic test events do not own a pointer; window drag still works.
    }
    dragRef.current = {
      cueId: cue.id,
      slot: slot.key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      positionX: slot.values.positionX,
      positionY: slot.values.positionY,
    };
    setDragging({ cueId: cue.id, slot: slot.key });
  };

  const moveDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !interactive || activeSlot !== drag.slot) return;
    event.preventDefault();
    event.stopPropagation();
    const rawX = clampPercent(drag.positionX + ((event.clientX - drag.startX) / stage.width) * 100);
    const rawY = clampPercent(drag.positionY + ((event.clientY - drag.startY) / stage.height) * 100);
    const guideX = nearestGuide(rawX, SNAP_X);
    const guideY = nearestGuide(rawY, SNAP_Y);
    setGuides({ x: guideX, y: guideY });
    // Only the editable cue's active slot changes; every other cue keeps its position.
    onPositionChange(drag.cueId, drag.slot, {
      positionX: guideX ?? rawX,
      positionY: guideY ?? rawY,
    });
  };

  const endDrag = (event) => {
    if (!dragRef.current) return;
    event?.preventDefault?.();
    event?.stopPropagation?.();
    dragRef.current = null;
    setDragging(null);
    setGuides({ x: null, y: null });
  };

  const onSlotKeyDown = (event, cue, slot) => {
    if (!isEditable(cue, slot.key)) return;
    const delta = event.shiftKey ? 5 : 1;
    let dx = 0;
    let dy = 0;
    if (event.key === 'ArrowLeft') dx = -delta;
    else if (event.key === 'ArrowRight') dx = delta;
    else if (event.key === 'ArrowUp') dy = -delta;
    else if (event.key === 'ArrowDown') dy = delta;
    else return;
    event.preventDefault();
    onPositionChange(cue.id, slot.key, {
      positionX: clampPercent(slot.values.positionX + dx),
      positionY: clampPercent(slot.values.positionY + dy),
    });
  };

  return (
    <div
      className="ed-video-stage"
      style={{
        left: stage.left,
        top: stage.top,
        width: stage.width,
        height: stage.height,
      }}
    >
      {topSourceText && (
        <div className="ed-preview-source" aria-hidden="true">
          <span>{t('editor.sourceContext')}</span>
          {topSourceBadge}
        </div>
      )}
      {guides.x !== null && <span className="ed-preview-guide x" style={{ left: `${guides.x}%` }} />}
      {guides.y !== null && <span className="ed-preview-guide y" style={{ top: `${guides.y}%` }} />}
      {visibleCues.map((cue, cueIndex) => {
        const targetText = String(cue.targetText ?? '').trim();
        const sourceText = String(cue.sourceText ?? '').trim();
        const slots = [];
        if (style.showSourceSubtitle && sourceText) {
          slots.push({ key: 'source', text: sourceText, values: slotValues(style, cue, 'source'), empty: false });
        }
        slots.push({
          key: 'target',
          text: targetText || t('editor.empty'),
          values: slotValues(style, cue, 'target'),
          empty: !targetText,
        });
        return slots.map((slot) => {
          const editable = isEditable(cue, slot.key);
          const isDragging = dragging?.cueId === cue.id && dragging?.slot === slot.key;
          return (
            <div
              key={`${cue.id}:${slot.key}`}
              data-cue-layer={cue.id}
              data-slot={slot.key}
              className={`ed-preview-subtitle slot-${slot.key}${editable ? ' editable' : ''}${isDragging ? ' dragging' : ''}${slot.empty ? ' empty' : ''}`}
              style={{
                ...subtitleTextStyle(slot.values, scale),
                // DOM order already follows the layer order; the explicit z-index
                // keeps the behavior obvious for overlapping cue pairs.
                zIndex: 2 + cueIndex * 2,
              }}
              role={editable ? 'slider' : undefined}
              tabIndex={editable ? 0 : undefined}
              aria-label={editable ? t('subtitleStyle.positionHint', { slot: slotLabel(slot.key) }) : undefined}
              aria-valuetext={`X ${slot.values.positionX}% · Y ${slot.values.positionY}%`}
              title={editable ? t('subtitleStyle.positionHint', { slot: slotLabel(slot.key) }) : undefined}
              onPointerDown={(event) => startDrag(event, cue, slot)}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onLostPointerCapture={() => {
                dragRef.current = null;
                setDragging(null);
                setGuides({ x: null, y: null });
              }}
              onKeyDown={(event) => onSlotKeyDown(event, cue, slot)}
            >
              {slot.text}
            </div>
          );
        });
      })}
    </div>
  );
}
