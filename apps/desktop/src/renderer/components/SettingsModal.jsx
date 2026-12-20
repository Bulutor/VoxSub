import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import SetupWizard from './SetupWizard';

const DIR_ROWS = [
  ['installDir', 'installDir'],
  ['toolsDir', 'toolsDir'],
  ['modelsDir', 'modelsDir'],
  ['ollamaModelsDir', 'ollamaModelsDir'],
  ['asrModelDir', 'asrModelDir'],
];

export default function SettingsModal({
  open,
  info,
  initialSetupOpen = false,
  onClose,
  onInfoChange,
  onEnvironmentChanged,
}) {
  const { t } = useTranslation();
  const [wizardOpen, setWizardOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    if (!open) {
      setWizardOpen(false);
      setNotice(null);
    } else if (initialSetupOpen) {
      setWizardOpen(true);
    }
  }, [open, initialSetupOpen]);

  useEffect(() => {
    if (!open || wizardOpen) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, wizardOpen, busy, onClose]);

  if (!open) return null;
  if (wizardOpen) {
    return (
      <SetupWizard
        info={info}
        onBack={() => setWizardOpen(false)}
        onClose={onClose}
        onEnvironmentChanged={onEnvironmentChanged}
      />
    );
  }

  const fail = (message) => setNotice({ text: message, error: true });

  const chooseDir = async () => {
    if (busy) return;
    try {
      const picked = await window.voxsub.pickOutputDir();
      if (!picked) return;
      setBusy(true);
      setNotice(null);
      const result = await window.voxsub.setOutputDir(picked);
      if (result?.ok) {
        onInfoChange?.(result.info);
        setNotice({
          text: result.changed ? t('settings.saved') : t('settings.unchanged'),
          error: false,
        });
      } else {
        fail(t('settings.failed', { error: result?.error || 'unknown' }));
      }
    } catch (err) {
      fail(t('settings.failed', { error: String(err?.message || err) }));
    } finally {
      setBusy(false);
    }
  };

  const resetDir = async () => {
    if (busy) return;
    try {
      setBusy(true);
      setNotice(null);
      const result = await window.voxsub.resetOutputDir();
      if (result?.ok) {
        onInfoChange?.(result.info);
        setNotice({
          text: result.changed ? t('settings.resetDone') : t('settings.unchanged'),
          error: false,
        });
      } else {
        fail(t('settings.failed', { error: result?.error || 'unknown' }));
      }
    } catch (err) {
      fail(t('settings.failed', { error: String(err?.message || err) }));
    } finally {
      setBusy(false);
    }
  };

  const openDir = async () => {
    try {
      const target = info.outputDir || info.jobsDir;
      const failure = await window.voxsub.openPath(target);
      if (failure) fail(t('settings.failed', { error: failure }));
    } catch (err) {
      fail(t('settings.failed', { error: String(err?.message || err) }));
    }
  };

  const outputDir = info.outputDir || info.jobsDir || '—';

  return (
    <div
      className="guide-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      onClick={() => { if (!busy) onClose(); }}
    >
      <div
        className="guide-panel settings-panel"
        data-testid="settings-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="guide-head">
          <div>
            <div className="guide-title" id="settings-title">{t('settings.title')}</div>
            <div className="guide-subtitle">{t('settings.subtitle')}</div>
          </div>
          <button
            className="icon-btn"
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t('settings.close')}
          >
            ×
          </button>
        </div>
        <div className="settings-body">
          <section className="settings-section">
            <div className="settings-section-head">
              <h3 className="settings-h3">{t('settings.outputTitle')}</h3>
              <span className="setup-tag">
                {info.isDefaultOutput ? t('settings.defaultTag') : t('settings.customTag')}
              </span>
            </div>
            <p className="settings-hint">{t('settings.outputHint')}</p>
            <div className="settings-path mono" title={outputDir}>{outputDir}</div>
            <div className="settings-actions">
              <button className="btn small accent" type="button" onClick={chooseDir} disabled={busy}>
                {t('settings.change')}
              </button>
              <button
                className="btn small"
                type="button"
                onClick={resetDir}
                disabled={busy || Boolean(info.isDefaultOutput)}
              >
                {t('settings.reset')}
              </button>
              <button className="btn small ghost" type="button" onClick={openDir} disabled={busy}>
                {t('settings.openDir')}
              </button>
            </div>
            {notice && (
              <div
                className={`settings-notice ${notice.error ? 'error' : 'ok'}`}
                role={notice.error ? 'alert' : 'status'}
              >
                {notice.text}
              </div>
            )}
          </section>

          <section className="settings-section">
            <h3 className="settings-h3">{t('settings.runtimeTitle')}</h3>
            <p className="settings-hint">{t('settings.runtimeHint')}</p>
            <dl className="settings-dirs">
              {DIR_ROWS.map(([key, labelKey]) => (
                <div className="settings-dir-row" key={key}>
                  <dt>{t(`settings.${labelKey}`)}</dt>
                  <dd className="mono" title={info[key] || ''}>{info[key] || '—'}</dd>
                </div>
              ))}
            </dl>
            {info.runtimeFallback && (
              <div className="settings-notice warn">{t('settings.fallback')}</div>
            )}
            <div className="settings-actions">
              <button
                className="btn small accent"
                type="button"
                onClick={() => setWizardOpen(true)}
                data-shot="open-setup"
              >
                {t('settings.setupButton')}
              </button>
            </div>
          </section>

          <div className="settings-foot">
            VoxSub · {t('settings.version')} {info.version || '—'}
          </div>
        </div>
      </div>
    </div>
  );
}
