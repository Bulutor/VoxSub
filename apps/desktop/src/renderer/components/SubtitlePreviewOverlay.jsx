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

export default function SubtitlePreviewOverlay({
  cue,
  style,
  stage,
  interactive = false,
  activeSlot = 'target',
  onPositionChange,
}) {
  const { t } = useTranslation();
  const dragRef = useRef(null);
  const [draggingSlot, setDraggingSlot] = useState(null);
  const [guides, setGuides] = useState({ x: null, y: null });

  if (!cue || !style || stage.width < 2 || stage.height < 2) return null;

  const targetText = String(cue.targetText ?? '').trim();
  const sourceText = String(cue.sourceText ?? '').trim();
  const sourceBadgeText = sourceText.replace(/\s+/g, ' ');
  const sourceStyle = style.sourceStyle ?? style;
  const scale = stage.height / 288;
  const slots = [];
  if (style.showSourceSubtitle && sourceText) {
    slots.push({ key: 'source', text: sourceText, values: sourceStyle, empty: false });
  }
  slots.push({
    key: 'target',
    text: targetText || t('editor.empty'),
    values: style,
    empty: !targetText,
  });

  const slotLabel = (key) => t(key === 'source' ? 'subtitleStyle.slotSource' : 'subtitleStyle.slotTarget');
  const isEditable = (key) => interactive && activeSlot === key;

  const startDrag = (event, slot) => {
    if (!isEditable(slot.key) || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic test events do not own a pointer; window drag still works.
    }
    dragRef.current = {
      slot: slot.key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      positionX: slot.values.positionX,
      positionY: slot.values.positionY,
    };
    setDraggingSlot(slot.key);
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
    // Only the dragged slot changes; the other slot keeps its own position.
    onPositionChange(drag.slot, {
      positionX: guideX ?? rawX,
      positionY: guideY ?? rawY,
    });
  };

  const endDrag = (event) => {
    if (!dragRef.current) return;
    event?.preventDefault?.();
    event?.stopPropagation?.();
    dragRef.current = null;
    setDraggingSlot(null);
    setGuides({ x: null, y: null });
  };

  const onSlotKeyDown = (event, slot) => {
    if (!isEditable(slot.key)) return;
    const delta = event.shiftKey ? 5 : 1;
    let dx = 0;
    let dy = 0;
    if (event.key === 'ArrowLeft') dx = -delta;
    else if (event.key === 'ArrowRight') dx = delta;
    else if (event.key === 'ArrowUp') dy = -delta;
    else if (event.key === 'ArrowDown') dy = delta;
    else return;
    event.preventDefault();
    onPositionChange(slot.key, {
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
      {sourceText && (
        <div className="ed-preview-source" aria-hidden="true">
          <span>{t('editor.sourceContext')}</span>
          {sourceBadgeText}
        </div>
      )}
      {guides.x !== null && <span className="ed-preview-guide x" style={{ left: `${guides.x}%` }} />}
      {guides.y !== null && <span className="ed-preview-guide y" style={{ top: `${guides.y}%` }} />}
      {slots.map((slot) => {
        const editable = isEditable(slot.key);
        const dragging = draggingSlot === slot.key;
        return (
          <div
            key={slot.key}
            className={`ed-preview-subtitle slot-${slot.key}${editable ? ' editable' : ''}${dragging ? ' dragging' : ''}${slot.empty ? ' empty' : ''}`}
            style={subtitleTextStyle(slot.values, scale)}
            role={editable ? 'slider' : undefined}
            tabIndex={editable ? 0 : undefined}
            aria-label={editable ? t('subtitleStyle.positionHint', { slot: slotLabel(slot.key) }) : undefined}
            aria-valuetext={`X ${slot.values.positionX}% · Y ${slot.values.positionY}%`}
            title={editable ? t('subtitleStyle.positionHint', { slot: slotLabel(slot.key) }) : undefined}
            onPointerDown={(event) => startDrag(event, slot)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onLostPointerCapture={() => {
              dragRef.current = null;
              setDraggingSlot(null);
              setGuides({ x: null, y: null });
            }}
            onKeyDown={(event) => onSlotKeyDown(event, slot)}
          >
            {slot.text}
          </div>
        );
      })}
    </div>
  );
}
