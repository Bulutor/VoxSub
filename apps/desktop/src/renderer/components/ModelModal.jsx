import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (!bytes) return '—';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const TABS = ['draft', 'review', 'asr'];

export default function ModelModal({
  open,
  initialTab,
  form,
  models,
  modelState,
  asrModels,
  downloading,
  info,
  onClose,
  onRefresh,
  onSelectDraft,
  onSelectReview,
  onSelectAsr,
  onDownloadAsr,
  onOpenPath,
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState(initialTab || 'draft');

  useEffect(() => {
    if (open) setTab(initialTab || 'draft');
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const selectedId = tab === 'draft'
    ? form.draftModel
    : tab === 'review'
      ? form.reviewModel
      : form.asrModel;
  const asrSelected = asrModels.find((item) => item.id === form.asrModel);
  const asrPath = asrSelected?.backend === 'qwen3-asr' ? info?.qwenAsrDir : info?.asrModelDir;

  const choose = (value) => {
    if (tab === 'draft') onSelectDraft(value);
    else if (tab === 'review') onSelectReview(value);
    else onSelectAsr(value);
  };

  const isSelected = (value) => selectedId === value;

  const noteFor = (model, field) => t(`modelNotes.${model.custom ? 'custom' : model.id}.${field}`, {
    defaultValue: '',
  });
  const asrNoteFor = (model, field) => t(`asrNotes.${model.id}.${field}`, { defaultValue: '' });

  const modelCard = (model) => {
    const selected = isSelected(model.id) || isSelected(model.name);
    return (
      <div
        key={model.name}
        className={`model-card${selected ? ' selected' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => choose(model.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') choose(model.id);
        }}
      >
        <div className="model-card-main">
          <div className="model-card-top">
            <span className="model-name">{model.label}</span>
            {model.recommendedDraft && tab === 'draft' && (
              <span className="model-badge accent">{t('model.recommended')}</span>
            )}
            {model.recommendedReview && tab === 'review' && (
              <span className="model-badge accent">{t('model.recommended')}</span>
            )}
            {model.custom && <span className="model-badge warn">{t('model.custom')}</span>}
            {selected && <span className="model-badge">{t('model.current')}</span>}
          </div>
          <div className="model-meta">
            <span className="mono">{model.name}</span>
            <span>{model.mode === 'plain-per-cue' ? t('model.modePlain') : t('model.modeJson')}</span>
            <span>{formatBytes(model.size)}</span>
          </div>
          <div className="model-notes">
            <span className="model-note-line">
              <b>{t('model.strength')}</b>
              {noteFor(model, 'strength')}
            </span>
            <span className="model-note-line">
              <b>{t('model.scope')}</b>
              {noteFor(model, 'scope')}
            </span>
            {noteFor(model, 'avoid') && (
              <span className="model-note-line avoid">
                <b>{t('model.avoid')}</b>
                {noteFor(model, 'avoid')}
              </span>
            )}
          </div>
          <div className="model-path-row">
            <span className="model-path-label">{t('model.path')}</span>
            <span className="model-path mono" title={model.manifestPath || model.storeDir || ''}>
              {model.storeDir || t('model.managedByOllama')}
            </span>
            {model.storeDir && (
              <button
                className="btn small ghost"
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenPath(model.storeDir);
                }}
              >
                {t('model.openFolder')}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const reviewSpecial = (value, title, hint) => {
    const selected = isSelected(value);
    return (
      <div
        key={value}
        className={`model-card${selected ? ' selected' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => choose(value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') choose(value);
        }}
      >
        <div className="model-card-main">
          <div className="model-card-top">
            <span className="model-name">{title}</span>
            {selected && <span className="model-badge">{t('model.current')}</span>}
          </div>
          <div className="model-meta"><span>{hint}</span></div>
        </div>
      </div>
    );
  };

  const asrCard = (model) => {
    const selected = isSelected(model.id);
    const busy = Boolean(downloading?.[model.id]);
    return (
      <div
        key={model.id}
        className={`model-card${selected ? ' selected' : ''}${model.downloaded ? '' : ' missing'}`}
        role="button"
        tabIndex={0}
        onClick={() => choose(model.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') choose(model.id);
        }}
      >
        <div className="model-card-main">
          <div className="model-card-top">
            <span className="model-name">{model.label}{model.recommendedAsr ? t('model.recommendedTag') : ''}</span>
            {model.backend === 'qwen3-asr' && (
              <span className="model-badge accent">{t('model.qwenBadge')}</span>
            )}
            {model.backend === 'qwen3-asr' && model.pythonReady === false && (
              <span className="model-badge warn">{t('model.pythonMissing')}</span>
            )}
            <span className={`model-badge ${model.downloaded ? 'ok' : 'warn'}`}>
              {model.downloaded ? t('model.installed') : t('model.notInstalled')}
            </span>
            {selected && <span className="model-badge">{t('model.current')}</span>}
          </div>
          <div className="model-meta">
            <span>{t(`asrSpeed.${model.speed}`, { defaultValue: model.speed })}</span>
            <span>{formatBytes(model.size)}</span>
          </div>
          <div className="model-notes">
            <span className="model-note-line">
              <b>{t('model.strength')}</b>
              {asrNoteFor(model, 'strength')}
            </span>
            <span className="model-note-line">
              <b>{t('model.scope')}</b>
              {asrNoteFor(model, 'scope')}
            </span>
            {asrNoteFor(model, 'avoid') && (
              <span className="model-note-line avoid">
                <b>{t('model.avoid')}</b>
                {asrNoteFor(model, 'avoid')}
              </span>
            )}
          </div>
          <div className="model-path-row">
            <span className="model-path-label">{t('model.path')}</span>
            <span className="model-path mono" title={model.path}>{model.path}</span>
          </div>
        </div>
        <div className="model-card-actions">
          {!model.downloaded && (
            <button
              className="btn small"
              type="button"
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                onDownloadAsr(model.id);
              }}
            >
              {busy ? t('model.downloading') : t('model.download')}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="model-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="model-panel" onClick={(event) => event.stopPropagation()}>
        <div className="model-head">
          <div>
            <div className="model-title">{t('model.title')}</div>
            <div className="model-sub mono">{info?.ollamaHost || ''}</div>
          </div>
          <div className="model-head-actions">
            <button className="btn small" type="button" onClick={onRefresh}>
              {t('model.refresh')}
            </button>
            <button className="icon-btn" type="button" onClick={onClose} aria-label={t('model.close')}>
              ×
            </button>
          </div>
        </div>

        <div className="model-tabs">
          {TABS.map((key) => (
            <button
              key={key}
              type="button"
              className={`model-tab${tab === key ? ' active' : ''}`}
              onClick={() => setTab(key)}
            >
              {t(`model.tab${key[0].toUpperCase()}${key.slice(1)}`)}
            </button>
          ))}
        </div>

        <div className="model-body">
          {modelState?.loading && <div className="model-empty">{t('model.loading')}</div>}
          {modelState?.error && (
            <div className="model-error">{t('model.loadFailed', { error: modelState.error })}</div>
          )}
          {!modelState?.loading && (
            <div className="model-tab-hint">{t(`model.${tab}Hint`)}</div>
          )}

          {tab !== 'asr' && (
            <>
              {tab === 'review' && (
                <>
                  {reviewSpecial('auto', t('model.auto'), t('model.autoHint'))}
                  {reviewSpecial('off', t('model.off'), t('model.offHint'))}
                </>
              )}
              {models.length === 0 && !modelState?.loading && (
                <div className="model-empty">
                  {modelState?.error ? t('model.retryHint') : t('model.empty')}
                </div>
              )}
              {models.map(modelCard)}
            </>
          )}

          {tab === 'asr' && (
            <>
              {asrModels.length === 0 && <div className="model-empty">{t('model.empty')}</div>}
              {asrModels.map(asrCard)}
              <div className="model-note">{t('model.asrNote')}</div>
            </>
          )}
        </div>

        <div className="model-footer">
          <div className="model-footer-path">
            <span className="model-path-label">
              {tab === 'asr' ? t('model.asrPath') : t('model.translationPath')}
            </span>
            <span
              className="model-path mono"
              title={tab === 'asr' ? (asrPath || '') : (info?.ollamaModelsDir || modelState?.storeDirs?.[0])}
            >
              {tab === 'asr'
                ? (asrPath || '—')
                : (info?.ollamaModelsDir || modelState?.storeDirs?.[0] || '—')}
            </span>
          </div>
          <button
            className="btn small"
            type="button"
            onClick={() => onOpenPath(tab === 'asr' ? asrPath : (info?.ollamaModelsDir || modelState?.storeDirs?.[0]))}
          >
            {t('model.openFolder')}
          </button>
        </div>
      </div>
    </div>
  );
}
