import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

const KINDS = ['runtime', 'ollama', 'asr'];
const KIND_LABEL_KEYS = {
  runtime: 'setup.kindRuntime',
  ollama: 'setup.kindOllama',
  asr: 'setup.kindAsr',
};
const RECOMMENDED_LABEL_KEYS = {
  draft: 'setup.tagDraft',
  review: 'setup.tagReview',
  asr: 'setup.tagAsr',
};

function defaultSelection(plan) {
  return new Set((plan?.components || [])
    .filter((component) => component.selected && !component.installed)
    .map((component) => component.id));
}

function progressText(progress, t) {
  if (!progress) return '';
  const percent = Number.isFinite(progress.percent) ? ` ${progress.percent}%` : '';
  if (progress.phase === 'runtime') {
    if (progress.stage === 'extract') return t('setup.stageExtract');
    if (progress.stage === 'starting') return t('setup.stageStarting');
    return `${t('setup.stageDownload')}${percent}`;
  }
  if (progress.phase === 'model') {
    const status = `${progress.status || ''}${percent}`.trim();
    return t('setup.stageModel', { name: progress.name || '', status });
  }
  if (progress.phase === 'asr') return `${t('setup.stageAsr', { name: progress.name || '' })}${percent}`;
  if (progress.phase === 'done') return t('setup.stageDone');
  if (progress.phase === 'error') return t('setup.stageError');
  return t('setup.working');
}

export default function SetupWizard({ info, onBack, onClose, onEnvironmentChanged }) {
  const { t } = useTranslation();
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [consent, setConsent] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await window.voxsub.getSetupPlan();
      setPlan(next);
      setSelected(defaultSelection(next));
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (!window.voxsub?.onSetupProgress) return undefined;
    return window.voxsub.onSetupProgress((value) => setProgress(value));
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape' && !running) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, running]);

  const toggle = (id) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setConsent(false);
  };

  const run = async () => {
    if (running || loading) return;
    const ids = [...selected].filter((id) => {
      const component = plan?.components.find((item) => item.id === id);
      return component && !component.installed;
    });
    if (!ids.length || !consent) return;
    setRunning(true);
    setResult(null);
    setProgress({ phase: 'start' });
    try {
      const value = await window.voxsub.runSetup({ ids, consent: true });
      setResult(value);
      if (value?.plan) {
        setPlan(value.plan);
        setSelected(defaultSelection(value.plan));
      }
      if (value?.ok) onEnvironmentChanged?.();
    } catch (err) {
      setResult({ ok: false, error: String(err?.message || err) });
    } finally {
      setRunning(false);
      setConsent(false);
    }
  };

  const components = plan?.components || [];
  const groups = KINDS.map((kind) => ({
    kind,
    items: components.filter((component) => component.kind === kind),
  })).filter((group) => group.items.length);
  const allReady = components.length > 0 && components.every((component) => component.installed);

  return (
    <div
      className="guide-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-title"
      onClick={() => { if (!running) onClose(); }}
    >
      <div
        className="guide-panel settings-panel setup-panel"
        data-testid="setup-wizard"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="guide-head">
          <div>
            <div className="guide-title" id="setup-title">{t('setup.title')}</div>
            <div className="guide-subtitle">{t('setup.subtitle')}</div>
          </div>
          <button
            className="icon-btn"
            type="button"
            onClick={onClose}
            disabled={running}
            aria-label={t('setup.close')}
          >
            ×
          </button>
        </div>
        <div className="settings-body">
          <p className="setup-intro">{t('setup.intro')}</p>
          {loading && <div className="setup-state">{t('setup.loading')}</div>}
          {error && (
            <div className="settings-notice error" role="alert">
              {t('setup.loadFailed', { error })}
            </div>
          )}
          {plan && (
            <>
              <div className="setup-status-row">
                <span className={`pill setup-online ${plan.ollama?.online ? 'ok' : ''}`}>
                  <span className="dot" />
                  {plan.ollama?.online
                    ? t('setup.ollamaOnline', { version: plan.ollama.version || '—' })
                    : t('setup.ollamaOffline')}
                </span>
                <span className="setup-selected">{t('setup.selectedCount', { count: selected.size })}</span>
                <button
                  className="btn small ghost"
                  type="button"
                  onClick={refresh}
                  disabled={loading || running}
                >
                  {t('setup.refresh')}
                </button>
              </div>

              {groups.map((group) => (
                <section className="setup-group" key={group.kind}>
                  <h3 className="settings-h3">{t(KIND_LABEL_KEYS[group.kind])}</h3>
                  <div className="setup-items">
                    {group.items.map((component) => {
                      const ready = Boolean(component.installed);
                      const checked = !ready && selected.has(component.id);
                      return (
                        <label
                          className={`setup-item ${ready ? 'ready' : ''} ${checked ? 'checked' : ''}`}
                          key={component.id}
                          data-setup-id={component.id}
                        >
                          <input
                            type="checkbox"
                            checked={ready || checked}
                            disabled={ready || running}
                            onChange={() => toggle(component.id)}
                            aria-label={component.label}
                          />
                          <div className="setup-item-main">
                            <div className="setup-item-head">
                              <span className="setup-item-label">
                                {component.kind === 'runtime' ? t('setup.kindRuntime') : component.label}
                              </span>
                              {RECOMMENDED_LABEL_KEYS[component.recommended] && (
                                <span className="setup-tag">{t(RECOMMENDED_LABEL_KEYS[component.recommended])}</span>
                              )}
                              <span className={`setup-ready ${ready ? 'ok' : ''}`}>
                                {ready
                                  ? t('setup.installed')
                                  : (component.kind === 'runtime' ? t('setup.missing') : t('setup.notDownloaded'))}
                              </span>
                            </div>
                            {component.kind !== 'runtime' && (
                              <div className="setup-item-name mono">{component.name}</div>
                            )}
                            <div className="setup-item-meta">
                              <div>
                                <span className="setup-meta-label">{t('setup.urlLabel')}</span>
                                <code>{component.url}</code>
                              </div>
                              <div>
                                <span className="setup-meta-label">{t('setup.targetLabel')}</span>
                                <code>{component.target}</code>
                              </div>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </section>
              ))}

              <section className="setup-group">
                <h3 className="settings-h3">{t('setup.envTitle')}</h3>
                <p className="settings-hint">{t('setup.envHint')}</p>
                <div className="setup-env-list">
                  {(plan.environment || []).map((item) => (
                    <div className="setup-env-row" key={item.name}>
                      <code className="setup-env-name">{item.name}</code>
                      <code className="setup-env-value" title={item.value}>{item.value}</code>
                    </div>
                  ))}
                </div>
              </section>

              {allReady && (
                <div className="settings-notice ok" role="status">{t('setup.done')}</div>
              )}
              {result?.ok && (
                <div className="settings-notice ok" role="status" data-testid="setup-result">
                  {t('setup.done')}
                </div>
              )}
              {result && !result.ok && (
                <div className="settings-notice error" role="alert" data-testid="setup-result">
                  {t('setup.error', { error: result.error || '' })}
                </div>
              )}
              {progress && running && (
                <div className="setup-progress" role="status">
                  <span className="setup-spinner" aria-hidden="true" />
                  <span>{progressText(progress, t)}</span>
                </div>
              )}
              {!running && selected.size === 0 && !allReady && (
                <p className="settings-hint">{t('setup.nothingSelected')}</p>
              )}

              <label className="check setup-consent">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(event) => setConsent(event.target.checked)}
                  disabled={running || loading || selected.size === 0}
                />
                <span>{t('setup.confirm')}</span>
              </label>
              <div className="settings-actions setup-actions">
                <button
                  className="btn small ghost"
                  type="button"
                  onClick={onBack}
                  disabled={running}
                >
                  {t('setup.back')}
                </button>
                <button
                  className="btn small accent setup-start"
                  type="button"
                  onClick={run}
                  disabled={running || loading || !consent || selected.size === 0}
                  data-shot="setup-start"
                >
                  {running ? t('setup.working') : t('setup.start')}
                </button>
              </div>
              {running && <p className="settings-hint">{t('setup.keepOpen')}</p>}
              <p className="setup-manual">{t('setup.manualHint')}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
