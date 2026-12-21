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

export default function SubtitlePreviewOverlay({
  cue,
  style,
  stage,
  interactive = false,
  onPositionChange,
}) {
  const { t } = useTranslation();
  const dragRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [guides, setGuides] = useState({ x: null, y: null });

  if (!cue || !style || stage.width < 2 || stage.height < 2) return null;

  const targetText = String(cue.targetText ?? '').trim();
  const sourceText = String(cue.sourceText ?? '').replace(/\s+/g, ' ').trim();
  const scale = stage.height / 288;
  const outlinePx = Math.max(0, style.outlineWidth * scale);
  const shadowPx = Math.max(0, style.shadow * scale);
  const subtitleStyle = {
    left: `${style.positionX}%`,
    top: `${style.positionY}%`,
    color: style.color,
    fontFamily: `${style.fontFamily}, "Microsoft YaHei", sans-serif`,
    fontSize: `${Math.max(8, style.fontSize * scale)}px`,
    fontWeight: style.bold ? 700 : 400,
    fontStyle: style.italic ? 'italic' : 'normal',
    textDecoration: style.underline ? 'underline' : 'none',
    textUnderlineOffset: '0.12em',
    letterSpacing: `${style.letterSpacing * scale}px`,
    WebkitTextStroke: outlinePx > 0 ? `${outlinePx}px #000` : undefined,
    paintOrder: 'stroke fill',
    textShadow: shadowPx > 0 ? `${shadowPx}px ${shadowPx}px 0 rgba(0, 0, 0, 0.85)` : undefined,
  };

  const startDrag = (event) => {
    if (!interactive || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic test events do not own a pointer; window drag still works.
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      positionX: style.positionX,
      positionY: style.positionY,
    };
    setDragging(true);
  };

  const moveDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !interactive) return;
    event.preventDefault();
    event.stopPropagation();
    const rawX = clampPercent(drag.positionX + ((event.clientX - drag.startX) / stage.width) * 100);
    const rawY = clampPercent(drag.positionY + ((event.clientY - drag.startY) / stage.height) * 100);
    const guideX = nearestGuide(rawX, SNAP_X);
    const guideY = nearestGuide(rawY, SNAP_Y);
    setGuides({ x: guideX, y: guideY });
    onPositionChange({
      positionX: guideX ?? rawX,
      positionY: guideY ?? rawY,
    });
  };

  const endDrag = (event) => {
    if (!dragRef.current) return;
    event?.preventDefault?.();
    event?.stopPropagation?.();
    dragRef.current = null;
    setDragging(false);
    setGuides({ x: null, y: null });
  };

  const onKeyDown = (event) => {
    if (!interactive) return;
    const delta = event.shiftKey ? 5 : 1;
    let dx = 0;
    let dy = 0;
    if (event.key === 'ArrowLeft') dx = -delta;
    else if (event.key === 'ArrowRight') dx = delta;
    else if (event.key === 'ArrowUp') dy = -delta;
    else if (event.key === 'ArrowDown') dy = delta;
    else return;
    event.preventDefault();
    onPositionChange({
      positionX: clampPercent(style.positionX + dx),
      positionY: clampPercent(style.positionY + dy),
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
          {sourceText}
        </div>
      )}
      {guides.x !== null && <span className="ed-preview-guide x" style={{ left: `${guides.x}%` }} />}
      {guides.y !== null && <span className="ed-preview-guide y" style={{ top: `${guides.y}%` }} />}
      <div
        className={`ed-preview-subtitle${interactive ? ' editable' : ''}${dragging ? ' dragging' : ''}${targetText ? '' : ' empty'}`}
        style={subtitleStyle}
        role={interactive ? 'slider' : undefined}
        tabIndex={interactive ? 0 : undefined}
        aria-label={interactive ? t('subtitleStyle.positionHint') : undefined}
        aria-valuetext={`X ${style.positionX}% · Y ${style.positionY}%`}
        title={interactive ? t('subtitleStyle.positionHint') : undefined}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={() => {
          dragRef.current = null;
          setDragging(false);
          setGuides({ x: null, y: null });
        }}
        onKeyDown={onKeyDown}
      >
        {targetText || t('editor.empty')}
      </div>
    </div>
  );
}
