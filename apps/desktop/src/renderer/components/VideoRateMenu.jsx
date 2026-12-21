import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { PLAYBACK_RATES, formatPlaybackRate } from '../playbackControls';

/**
 * Playback-speed picker that always opens above the trigger. It is portaled
 * with fixed coordinates so a scrolled side column at a small window height
 * cannot clip the list. The parent receives open changes because the editor's
 * global Space/arrow shortcuts must pause while the list is being navigated.
 */
export default function VideoRateMenu({ value, onChange, onOpenChange }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState(null);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const placeMenu = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = 96;
    setMenuPos({
      left: Math.min(Math.max(8, rect.right - width), Math.max(8, window.innerWidth - width - 8)),
      bottom: Math.max(8, window.innerHeight - rect.top + 6),
      maxHeight: Math.max(88, Math.min(206, rect.top - 14)),
    });
  };

  const changeOpen = (next) => {
    if (next) placeMenu();
    setOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!open) return undefined;
    const reposition = () => placeMenu();
    const closeOutside = (event) => {
      if (!rootRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)) {
        changeOpen(false);
      }
    };
    const closeEscape = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      changeOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeEscape, true);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeEscape, true);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const selected = menuRef.current?.querySelector('[role="option"][aria-selected="true"]');
    selected?.focus({ preventScroll: true });
  }, [open]);

  const moveFocus = (delta) => {
    const items = Array.from(menuRef.current?.querySelectorAll('[role="option"]') ?? []);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    const next = (index + delta + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  };

  const choose = (rate) => {
    onChange(rate);
    changeOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const onMenuKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      moveFocus(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      moveFocus(-1);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      const items = Array.from(menuRef.current?.querySelectorAll('[role="option"]') ?? []);
      (event.key === 'Home' ? items[0] : items[items.length - 1])?.focus({ preventScroll: true });
    } else if (event.key === 'Tab') {
      changeOpen(false);
    }
  };

  return (
    <div className={`ed-rate${open ? ' open' : ''}`} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="ed-rate-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t('editor.playbackRate')} ${formatPlaybackRate(value)}`}
        title={t('editor.playbackRateHint')}
        onClick={() => changeOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          event.stopPropagation();
          changeOpen(true);
        }}
      >
        <span className="ed-rate-value mono">{formatPlaybackRate(value)}</span>
        <span className="ed-rate-caret" aria-hidden="true">▾</span>
      </button>
      {open && menuPos && createPortal((
        <div
          ref={menuRef}
          className="ed-rate-menu"
          role="listbox"
          aria-label={t('editor.playbackRate')}
          tabIndex={-1}
          style={{ left: menuPos.left, bottom: menuPos.bottom, maxHeight: menuPos.maxHeight }}
          onKeyDown={onMenuKeyDown}
        >
          {PLAYBACK_RATES.map((rate) => (
            <button
              key={rate}
              type="button"
              role="option"
              aria-selected={rate === value}
              tabIndex={rate === value ? 0 : -1}
              className={`ed-rate-option${rate === value ? ' active' : ''}`}
              onClick={() => choose(rate)}
            >
              <span className="mono">{formatPlaybackRate(rate)}</span>
              <span className="ed-rate-option-mark" aria-hidden="true">{rate === value ? '✓' : ''}</span>
            </button>
          ))}
        </div>
      ), document.body)}
    </div>
  );
}
