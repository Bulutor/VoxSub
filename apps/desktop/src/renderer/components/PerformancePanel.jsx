import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

function formatRemaining(ms) {
  const value = Number(ms) || 0;
  if (value <= 0) return '';
  const totalMinutes = Math.floor(value / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${Math.max(1, minutes)}m`;
}

function modelByValue(models, value) {
  return models.find((item) => item.id === value || item.name === value) || null;
}

function loadedByValue(status, value) {
  const models = status?.models ?? [];
  return models.find((item) => item.id === value || item.name === value) || null;
}

function dotClass(state) {
  if (state === 'warm') return 'warm';
  if (state === 'loading') return 'loading';
  if (state === 'error' || state === 'notInstalled') return 'error';
  return 'cooling';
}

export default function PerformancePanel({
  form,
  models,
  asrModels,
  status,
  reviewByPair,
  busy,
  onWarm,
  onLoadAsr,
  onReleaseAsr,
  onRefresh,
  onChange,
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (status?.asr?.state === 'loading' || busy?.warming) setOpen(true);
  }, [status?.asr?.state, busy?.warming]);

  const draftModel = modelByValue(models, form.draftModel);
  const draftLoaded = loadedByValue(status, form.draftModel);

  let reviewModel = null;
  let reviewState = 'off';
  if (form.review !== 'off' && form.reviewModel !== 'off') {
    if (form.reviewModel === 'auto') {
      if (form.source === 'auto') reviewState = 'unknown';
      else {
        const id = reviewByPair?.[`${form.source}-${form.target}`] || null;
        reviewModel = id ? modelByValue(models, id) : null;
        reviewState = reviewModel ? 'auto' : 'off';
      }
    } else {
      reviewModel = modelByValue(models, form.reviewModel);
      reviewState = reviewModel ? 'explicit' : 'notInstalled';
    }
  }
  const reviewLoaded = reviewModel ? loadedByValue(status, reviewModel.id) : null;

  const asrInfo = asrModels.find((item) => item.id === form.asrModel);
  const asrIsQwen = asrInfo?.backend === 'qwen3-asr';
  const asrRuntime = status?.asr ?? { state: 'idle' };

  const stateLabel = (state, loaded) => {
    if (state === 'warm') {
      if (Number(loaded?.remainingMs) > 24 * 3600 * 1000) return t('performance.stateWarmForever');
      const remain = formatRemaining(loaded?.remainingMs);
      return remain ? t('performance.stateWarmRemaining', { time: remain }) : t('performance.stateWarm');
    }
    if (state === 'loading') return t('performance.stateLoading');
    if (state === 'unknown') return t('performance.stateUnknown');
    if (state === 'notInstalled') return t('performance.stateNotInstalled');
    if (state === 'off') return t('performance.stateNoReview');
    if (state === 'error') return t('performance.stateError');
    return t('performance.stateCooling');
  };

  const draftState = draftLoaded ? 'warm' : (draftModel ? 'cooling' : 'notInstalled');
  const reviewDisplayState = reviewState === 'off'
    ? 'off'
    : reviewState === 'unknown'
      ? 'unknown'
      : reviewModel
        ? (reviewLoaded ? 'warm' : 'cooling')
        : 'notInstalled';

  let asrState = 'idle';
  if (asrIsQwen) asrState = 'qwen';
  else if (asrRuntime.state === 'loaded' && asrRuntime.model === form.asrModel) asrState = 'warm';
  else if (asrRuntime.state === 'loading') asrState = 'loading';
  else if (asrRuntime.state === 'error') asrState = 'error';
  else if (asrRuntime.state === 'loaded') asrState = 'cooling';
  else if (asrRuntime.state === 'cooling') asrState = 'cooling';

  const required = [draftModel];
  if (reviewModel) required.push(reviewModel);
  const warmRequired = required.filter((item) => item && loadedByValue(status, item.id)).length;
  const overallState = required.length && warmRequired === required.length
    ? 'warm'
    : warmRequired > 0
      ? 'loading'
      : 'cooling';

  const summary = [
    t('performance.draft'),
    t('performance.review'),
    t('performance.asr'),
  ];

  return (
    <section className={`perf-panel${open ? ' open' : ''}`}>
      <button className="perf-head" type="button" onClick={() => setOpen((value) => !value)}>
        <span className="perf-head-title">
          <span>{t('performance.title')}</span>
          <span className="perf-head-chevron">{open ? '⌃' : '⌄'}</span>
        </span>
        <span className="perf-head-summary">
          {summary.map((label, index) => {
            const state = index === 0 ? draftState : index === 1 ? reviewDisplayState : asrState;
            return (
              <span className="perf-dot-wrap" key={label}>
                <span className={`perf-dot ${dotClass(state)}`} />
                {label}
              </span>
            );
          })}
          <span className={`perf-overall ${dotClass(overallState)}`}>
            {overallState === 'warm'
              ? t('performance.overallWarm', { done: warmRequired, total: required.length })
              : overallState === 'loading'
                ? t('performance.overallPartial', { done: warmRequired, total: required.length })
                : t('performance.overallCooling')}
          </span>
        </span>
      </button>

      {open && (
        <div className="perf-body">
          <div className="perf-actions">
            <button className="btn primary small" type="button" disabled={busy?.warming} onClick={onWarm}>
              {busy?.warming
                ? t('performance.warming')
                : form.preheatScope === 'all'
                  ? t('performance.warmAll')
                  : t('performance.warmNow')}
            </button>
            {!asrIsQwen && (
              <button
                className="btn small"
                type="button"
                disabled={busy?.asrLoading || asrState === 'warm'}
                onClick={onLoadAsr}
              >
                {busy?.asrLoading ? t('performance.asrLoading') : t('performance.loadAsr')}
              </button>
            )}
            {!asrIsQwen && (
              <button
                className="btn small"
                type="button"
                disabled={busy?.releasing || asrState === 'cooling' || asrState === 'idle'}
                onClick={onReleaseAsr}
              >
                {busy?.releasing ? t('performance.releasing') : t('performance.releaseAsr')}
              </button>
            )}
            {asrIsQwen && <span className="perf-qwen-note">{t('performance.asrQwenHint')}</span>}
            <button className="btn small ghost" type="button" onClick={onRefresh}>
              {t('performance.refresh')}
            </button>
          </div>

          <div className="perf-options">
            <label className="perf-field">
              <span>{t('performance.keepAlive')}</span>
              <select value={form.keepAlive} onChange={(event) => onChange('keepAlive', event.target.value)}>
                <option value="2h">{t('performance.keep2h')}</option>
                <option value="4h">{t('performance.keep4h')}</option>
                <option value="8h">{t('performance.keep8h')}</option>
                <option value="forever">{t('performance.keepForever')}</option>
              </select>
            </label>
            <label className="perf-check">
              <input
                type="checkbox"
                checked={form.preheatScope !== 'all'}
                onChange={(event) => onChange('preheatScope', event.target.checked ? 'task' : 'all')}
              />
              <span>{t('performance.scopeTask')}</span>
            </label>
          </div>

          <div className="perf-status-grid">
            <div className="perf-status-card">
              <span className="perf-status-label">{t('performance.draft')}</span>
              <strong>{draftModel?.label || form.draftModel}</strong>
              <em className={`perf-state ${draftLoaded ? 'warm' : 'cooling'}`}>
                {stateLabel(draftState, draftLoaded)}
              </em>
            </div>
            <div className="perf-status-card">
              <span className="perf-status-label">{t('performance.review')}</span>
              <strong>
                {form.review === 'off' || form.reviewModel === 'off'
                  ? t('review.off')
                  : form.reviewModel === 'auto'
                    ? t('model.auto')
                    : (reviewModel?.label || form.reviewModel)}
              </strong>
              <em className={`perf-state ${reviewDisplayState}`}>
                {form.reviewModel === 'auto' && reviewState === 'auto'
                  ? `${t('performance.autoPair')} · ${stateLabel(reviewLoaded ? 'warm' : 'cooling', reviewLoaded)}`
                  : stateLabel(reviewDisplayState, reviewLoaded)}
              </em>
            </div>
            <div className="perf-status-card">
              <span className="perf-status-label">{t('performance.asr')}</span>
              <strong>{asrInfo ? `${asrInfo.label}${asrInfo.recommendedAsr ? t('model.recommendedTag') : ''}` : form.asrModel}</strong>
              <em className={`perf-state ${asrState}`}>
                {asrState === 'qwen'
                  ? t('performance.asrQwen')
                  : asrState === 'warm'
                  ? t('performance.asrLoaded', { device: asrRuntime.device || form.asrDevice })
                  : asrState === 'loading'
                    ? t('performance.asrLoading')
                    : asrState === 'error'
                      ? t('performance.asrError')
                      : asrState === 'idle'
                        ? t('performance.asrIdle')
                        : t('performance.asrCooling')}
              </em>
            </div>
            <div className="perf-status-card">
              <span className="perf-status-label">{t('performance.overall')}</span>
              <strong>{t('performance.translationModels')}</strong>
              <em className={`perf-state ${overallState}`}>
                {overallState === 'warm'
                  ? t('performance.overallWarm', { done: warmRequired, total: required.length })
                  : overallState === 'loading'
                    ? t('performance.overallPartial', { done: warmRequired, total: required.length })
                    : t('performance.overallCooling')}
              </em>
            </div>
          </div>

          {overallState === 'loading' && (
            <div className="perf-note">{t('performance.partialHint')}</div>
          )}

          <details className="perf-help">
            <summary>{t('performance.helpTitle')}</summary>
            <ul>
              <li>{t('performance.helpWhen')}</li>
              <li>{t('performance.helpWarm')}</li>
              <li>{t('performance.helpAsr')}</li>
              <li>{t('performance.helpVram')}</li>
            </ul>
          </details>

          {status?.error && <div className="perf-error">{t('performance.statusError', { error: status.error })}</div>}
        </div>
      )}
    </section>
  );
}
