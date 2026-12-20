import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DURATION_PRESETS } from '../presets';
import PerformancePanel from './PerformancePanel';

const LANG_CODES = ['zh', 'th', 'ja', 'ko', 'en'];
const SOURCE_CODES = ['auto', ...LANG_CODES];

function basename(filePath) {
  return String(filePath ?? '').split(/[\\/]/).pop() || '';
}

function labelForModel(models, value, fallback) {
  const found = models.find((item) => item.id === value || item.name === value);
  return found?.label || fallback || value;
}

export default function Composer({
  inputPath,
  form,
  hint,
  starting,
  activePreset,
  models,
  asrModels,
  modelStatus,
  reviewByPair,
  statusBusy,
  onWarmModels,
  onLoadAsr,
  onReleaseAsr,
  onRefreshStatus,
  onPick,
  onDrop,
  onClear,
  onChange,
  onStart,
  onOpenModels,
  onApplyPreset,
}) {
  const { t } = useTranslation();
  const [dragging, setDragging] = useState(false);

  const dragOver = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(true);
  };
  const dragLeave = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
  };
  const drop = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) onDrop(file);
  };

  const draftLabel = labelForModel(models, form.draftModel, 'Qwen3.5 4B');
  const reviewLabel = form.reviewModel === 'auto'
    ? t('model.auto')
    : form.reviewModel === 'off'
      ? t('review.off')
      : labelForModel(models, form.reviewModel, form.reviewModel);
  const asr = asrModels.find((item) => item.id === form.asrModel);
  const asrLabel = asr
    ? `${asr.label}${asr.recommendedAsr ? t('model.recommendedTag') : ''}${asr.downloaded ? '' : ` · ${t('model.notInstalled')}`}`
    : form.asrModel;

  return (
    <section className="panel composer">
      <div className="panel-head">
        <div>
          <h1>{t('composer.title')}</h1>
          <p>{t('composer.subtitle')}</p>
        </div>
      </div>

      {!inputPath && (
        <div
          className={`dropzone${dragging ? ' dragover' : ''}`}
          onDragEnter={dragOver}
          onDragOver={dragOver}
          onDragLeave={dragLeave}
          onDrop={drop}
        >
          <div className="drop-icon">↓</div>
          <div className="drop-title">{t('composer.dropTitle')}</div>
          <div className="drop-sub">{t('composer.dropSub')}</div>
          <button className="btn ghost" type="button" onClick={onPick}>
            {t('composer.pick')}
          </button>
        </div>
      )}

      {inputPath && (
        <div className="file-row">
          <span className="file-dot" />
          <span className="file-name" title={inputPath}>{basename(inputPath)}</span>
          <button className="icon-btn" type="button" title={t('common.remove')} onClick={onClear}>
            ×
          </button>
        </div>
      )}

      <div className="preset-block">
        <div className="preset-head">
          <span className="preset-title">{t('composer.preset')}</span>
          <span className="preset-sub">{t('composer.presetHint')}</span>
        </div>
        <div className="preset-row">
          {DURATION_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              className={`preset-btn${activePreset === preset.key ? ' active' : ''}`}
              onClick={() => onApplyPreset(preset.key)}
            >
              {t(`preset.${preset.key}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="field-grid">
        <label className="field">
          <span>{t('composer.source')}</span>
          <select value={form.source} onChange={(e) => onChange('source', e.target.value)}>
            {SOURCE_CODES.map((code) => (
              <option key={code} value={code}>{t(`lang.${code}`)}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('composer.target')}</span>
          <select value={form.target} onChange={(e) => onChange('target', e.target.value)}>
            {LANG_CODES.map((code) => (
              <option key={code} value={code}>{t(`lang.${code}`)}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="model-row">
        <button className="model-button" type="button" onClick={() => onOpenModels('draft')}>
          <span className="model-button-top">
            {t('composer.draftModel')}
            <span className="model-button-chevron">⌄</span>
          </span>
          <span className="model-button-value" title={draftLabel}>{draftLabel}</span>
        </button>
        <button className="model-button" type="button" onClick={() => onOpenModels('review')}>
          <span className="model-button-top">
            {t('composer.reviewModel')}
            <span className="model-button-chevron">⌄</span>
          </span>
          <span className="model-button-value" title={reviewLabel}>{reviewLabel}</span>
        </button>
        <button className="model-button" type="button" onClick={() => onOpenModels('asr')}>
          <span className="model-button-top">
            {t('composer.asrModel')}
            <span className="model-button-chevron">⌄</span>
          </span>
          <span className="model-button-value" title={asrLabel}>{asrLabel}</span>
        </button>
      </div>
      <div className="model-row-hint">{t('composer.modelHint')}</div>

      <PerformancePanel
        form={form}
        models={models}
        asrModels={asrModels}
        status={modelStatus}
        reviewByPair={reviewByPair}
        busy={statusBusy}
        onWarm={onWarmModels}
        onLoadAsr={onLoadAsr}
        onReleaseAsr={onReleaseAsr}
        onRefresh={onRefreshStatus}
        onChange={onChange}
      />

      <details className="glossary">
        <summary>{t('composer.glossary')}</summary>
        <div className="glossary-hint">{t('composer.glossaryHint')}</div>
        <textarea
          value={form.glossary || ''}
          onChange={(event) => onChange('glossary', event.target.value)}
          placeholder={t('composer.glossaryPlaceholder')}
          rows={3}
        />
      </details>

      <div className="field-grid">
        <label className="field">
          <span>{t('composer.review')}</span>
          <select value={form.review} onChange={(e) => onChange('review', e.target.value)}>
            {['flagged', 'all', 'off'].map((value) => (
              <option key={value} value={value}>{t(`review.${value}`)}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('composer.burn')}</span>
          <select value={form.burn} onChange={(e) => onChange('burn', e.target.value)}>
            {['hard', 'soft'].map((value) => (
              <option key={value} value={value}>{t(`burn.${value}`)}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('composer.encoder')}</span>
          <select value={form.encoder} onChange={(e) => onChange('encoder', e.target.value)}>
            {['auto', 'cpu', 'gpu'].map((value) => (
              <option key={value} value={value}>{t(`encoder.${value}`)}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('composer.style')}</span>
          <select value={form.stylePreset} onChange={(e) => onChange('stylePreset', e.target.value)}>
            {['landscape', 'vertical', 'movie'].map((value) => (
              <option key={value} value={value}>{t(`style.${value}`)}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('composer.asrDevice')}</span>
          <select value={form.asrDevice} onChange={(e) => onChange('asrDevice', e.target.value)}>
            {['auto', 'cuda', 'cpu'].map((value) => (
              <option key={value} value={value}>{t(`device.${value}`)}</option>
            ))}
          </select>
        </label>
      </div>

      <label className="check">
        <input
          type="checkbox"
          checked={form.bilingual}
          onChange={(e) => onChange('bilingual', e.target.checked)}
        />
        <span>{t('composer.bilingual')}</span>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={form.asrGapFill !== false}
          onChange={(e) => onChange('asrGapFill', e.target.checked)}
        />
        <span>{t('composer.asrGapFill')}</span>
      </label>

      <button className="btn primary" type="button" onClick={onStart} disabled={!inputPath || starting}>
        {t('composer.start')}
      </button>
      <div className={`hint${hint.error ? ' error' : ''}`}>{hint.text}</div>
    </section>
  );
}
