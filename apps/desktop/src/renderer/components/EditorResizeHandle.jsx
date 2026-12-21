import React from 'react';

/**
 * Keyboard-focusable splitter for the editor panes. `axis` describes the
 * separator line: vertical separates left/right columns, horizontal separates
 * the main area from the timeline below it.
 */
export default function EditorResizeHandle({
  axis,
  label,
  title,
  dragging = false,
  valueNow,
  valueMin,
  valueMax,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  onDoubleClick,
}) {
  return (
    <div
      className={`ed-resizer ed-resizer-${axis}${dragging ? ' dragging' : ''}`}
      role="separator"
      aria-orientation={axis}
      aria-label={label}
      aria-valuemin={valueMin}
      aria-valuemax={valueMax}
      aria-valuenow={valueNow}
      title={title}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerUp}
      onKeyDown={onKeyDown}
      onDoubleClick={onDoubleClick}
    >
      <span className="ed-resizer-grip" aria-hidden="true" />
    </div>
  );
}
