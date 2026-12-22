import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

const GROUPS = [
  {
    title: 'shortcuts.playback',
    rows: [
      { keys: ['Space'], text: 'shortcuts.playPause' },
      { keys: ['← / →'], text: 'shortcuts.seek' },
    ],
  },
  {
    title: 'shortcuts.timeline',
    rows: [
      { keys: ['K'], text: 'shortcuts.centerOnce' },
      { keys: ['G'], text: 'shortcuts.centerFollow' },
      { keys: ['J'], text: 'shortcuts.pin' },
      { keys: ['← / →'], text: 'shortcuts.playheadNudge' },
      { keys: ['Shift + ← / →'], text: 'shortcuts.playheadNudgeFast' },
      { keys: ['Ctrl + ← / →'], text: 'shortcuts.cueMove' },
      { keys: ['Shift + ← / →'], text: 'shortcuts.cueEnd' },
      { keys: ['Alt + ← / →'], text: 'shortcuts.cueStart' },
      { keys: ['Ctrl + Shift + ← / →'], text: 'shortcuts.cueAlignStart' },
      { keys: ['Ctrl + Alt + ← / →'], text: 'shortcuts.cueAlignEnd' },
      { keys: ['shortcuts.rightClickKey'], text: 'shortcuts.rightClick' },
    ],
  },
  {
    title: 'shortcuts.position',
    rows: [
      { keys: ['← / → / ↑ / ↓'], text: 'shortcuts.positionNudge' },
      { keys: ['Shift + ← / → / ↑ / ↓'], text: 'shortcuts.positionNudgeFast' },
      { keys: ['shortcuts.dragKey'], text: 'shortcuts.dragPosition' },
    ],
  },
];

export default function ShortcutGuideModal({ onClose }) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const keyLabel = (key) => (key.startsWith('shortcuts.') ? t(key) : key);

  return createPortal(
    <div className="shortcut-guide-overlay" onClick={onClose}>
      <div
        className="shortcut-guide-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-guide-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="shortcut-guide-head">
          <div>
            <div className="shortcut-guide-title" id="shortcut-guide-title">{t('shortcuts.title')}</div>
            <div className="shortcut-guide-subtitle">{t('shortcuts.subtitle')}</div>
          </div>
          <button
            className="icon-btn shortcut-guide-close"
            type="button"
            onClick={onClose}
            aria-label={t('shortcuts.close')}
            title={t('shortcuts.close')}
          >
            ×
          </button>
        </div>
        <div className="shortcut-guide-body">
          {GROUPS.map((group) => (
            <section key={group.title} className="shortcut-guide-group">
              <h3>{t(group.title)}</h3>
              <div className="shortcut-guide-grid">
                {group.rows.map((row) => (
                  <div key={`${group.title}-${row.text}`} className="shortcut-guide-row">
                    <span className="shortcut-guide-desc">{t(row.text)}</span>
                    <span className="shortcut-guide-keys">
                      {row.keys.map((key) => (
                        <kbd key={key} className="shortcut-guide-kbd">{keyLabel(key)}</kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <p className="shortcut-guide-footnote">{t('shortcuts.footnote')}</p>
      </div>
    </div>,
    document.body,
  );
}
