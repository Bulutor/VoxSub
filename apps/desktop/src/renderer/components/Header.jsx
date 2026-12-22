import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import GuideModal from './GuideModal';
import ShortcutGuideModal from './ShortcutGuideModal';
import logoUrl from '../assets/logo.png';

const LOCALES = [
  { value: 'zh', label: '简体中文' },
  { value: 'en', label: 'English' },
  { value: 'th', label: 'ไทย' },
];

export default function Header({
  jobsDir,
  locale,
  onLocaleChange,
  ollama,
  ollamaBusy,
  ollamaProgress,
  onEnsureOllama,
  onOpenSettings,
}) {
  const { t } = useTranslation();
  const [guideOpen, setGuideOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const loading = Boolean(ollama?.loading);
  const online = Boolean(ollama?.online);
  const installed = Boolean(ollama?.installed);

  let state = 'off';
  let label = t('ollama.install');
  if (loading) {
    state = 'loading';
    label = t('ollama.checking');
  } else if (online) {
    state = 'ok';
    label = t('ollama.connected');
  } else if (installed) {
    state = 'warn';
    label = t('ollama.start');
  }
  if (ollamaBusy) {
    state = 'loading';
    if (ollamaProgress?.phase === 'download') {
      label = t('ollama.downloading', { percent: ollamaProgress.percent ?? 0 });
    } else if (ollamaProgress?.phase === 'install') {
      label = t('ollama.installing');
    } else if (ollamaProgress?.phase === 'starting') {
      label = t('ollama.starting');
    } else {
      label = t('ollama.working');
    }
  }

  const title = online
    ? t('ollama.connectedHint', {
      host: ollama?.host || 'http://127.0.0.1:11434',
      version: ollama?.version || '—',
    })
    : t('ollama.clickHint');

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <img className="brand-logo" src={logoUrl} alt="" width="34" height="34" />
          <div>
            <div className="brand-title-row">
              <div className="brand-name">VoxSub</div>
              <button
                className="brand-guide"
                type="button"
                onClick={() => setGuideOpen(true)}
                aria-haspopup="dialog"
              >
                {t('guide.open')}
              </button>
              <button
                className="brand-guide brand-shortcuts"
                type="button"
                onClick={() => setShortcutsOpen(true)}
                aria-haspopup="dialog"
              >
                {t('shortcuts.open')}
              </button>
            </div>
            <div className="brand-sub">{t('app.subtitle')}</div>
          </div>
        </div>
        <div className="top-actions">
          <button
            className={`ollama-chip ${state}`}
            type="button"
            onClick={onEnsureOllama}
            disabled={Boolean(ollamaBusy) || loading}
            title={title}
          >
            <span className={`ollama-dot ${state}`} />
            <span className="ollama-label">{label}</span>
          </button>
          <span className="mono jobs-path" title={jobsDir}>{jobsDir}</span>
          <label className="locale-wrap">
            <span className="sr-only">{t('common.language')}</span>
            <select
              className="locale-select"
              value={locale}
              onChange={(event) => onLocaleChange(event.target.value)}
              aria-label={t('common.language')}
            >
              {LOCALES.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </label>
          <button
            className="icon-btn settings-button"
            type="button"
            onClick={onOpenSettings}
            aria-label={t('settings.open')}
            title={t('settings.open')}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
              <path
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm7.4-3.5a7.4 7.4 0 0 0-.1-1.2l1.9-1.5-1.9-3.2-2.3.9a7.5 7.5 0 0 0-2-1.2L14.6 2h-3.7l-.4 2.3a7.5 7.5 0 0 0-2 1.2l-2.3-.9-1.9 3.2 1.9 1.5a7.4 7.4 0 0 0 0 2.4l-1.9 1.5 1.9 3.2 2.3-.9a7.5 7.5 0 0 0 2 1.2l.4 2.3h3.7l.4-2.3a7.5 7.5 0 0 0 2-1.2l2.3.9 1.9-3.2-1.9-1.5c.1-.4.1-.8.1-1.2Z"
              />
            </svg>
          </button>
        </div>
      </header>
      {guideOpen && <GuideModal onClose={() => setGuideOpen(false)} />}
      {shortcutsOpen && <ShortcutGuideModal onClose={() => setShortcutsOpen(false)} />}
    </>
  );
}
