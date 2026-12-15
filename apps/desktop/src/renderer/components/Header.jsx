import React from 'react';
import { useTranslation } from 'react-i18next';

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
}) {
  const { t } = useTranslation();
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
    <header className="topbar">
      <div className="brand">
        <div className="mark">V</div>
        <div>
          <div className="brand-name">VoxSub</div>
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
      </div>
    </header>
  );
}
