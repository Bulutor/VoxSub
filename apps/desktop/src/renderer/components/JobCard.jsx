import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { languageLabel } from '../languageNames';

function basename(filePath) {
  return String(filePath ?? '').split(/[\\/]/).pop() || '';
}

function stateClass(state) {
  if (state === 'review') return 'review';
  if (state === 'exporting') return 'exporting';
  if (state === 'running') return 'running';
  if (state === 'canceling') return 'canceling';
  if (state === 'done') return 'done';
  if (state === 'failed' || state === 'canceled') return 'failed';
  return '';
}

export default function JobCard({ job, onOpen, onPreview, onCancel, onRemove, onEdit, onExport, onRetry }) {
  const { t, i18n } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return undefined;
    const timer = setTimeout(() => setConfirming(false), 4000);
    return () => clearTimeout(timer);
  }, [confirming]);
  const source = job.result?.sourceLang ?? job.options?.sourceLang ?? 'auto';
  const target = job.options?.targetLang ?? '';
  const progress = Math.max(0, Math.min(100, Number(job.progress) || 0));
  const stateText = t(`state.${job.state}`, { defaultValue: job.state });
  const stageText = t(`stage.${job.stage}`, { defaultValue: job.stage || t('stage.queued') });
  const warnings = job.result?.manifest?.warnings ?? job.result?.warnings ?? [];
  const showProgress = ['queued', 'running', 'canceling', 'exporting'].includes(job.state);
  const canDelete = ['done', 'failed', 'canceled', 'review'].includes(job.state);

  const subtitleFor = (artifact) => {
    if (artifact.subtitleFile) return artifact.subtitleFile;
    const all = job.result?.artifacts ?? [];
    if (artifact.kind === 'original_with_subtitles_video') {
      return all.find((item) => item.kind === 'original_subtitle')?.file;
    }
    if (artifact.kind === 'translated_softsub_video') {
      return all.find((item) => item.kind === 'translated_subtitle')?.file;
    }
    return undefined;
  };

  const reviewSummary = job.state === 'review' && job.result?.translation
    ? t('job.reviewSummary', {
      total: job.result.translation.total ?? 0,
      empty: job.result.translation.empty ?? 0,
      flagged: job.result.translation.withFlags ?? 0,
    })
    : '';
  const errorText = job.errorCode === 'SAME_LANGUAGE'
    ? t('hint.sameLangDetected', { lang: t(`lang.${job.options?.targetLang || ''}`, { defaultValue: job.options?.targetLang || '' }) })
    : job.error;

  return (
    <article className="job">
      <div className="job-top">
        <div className="job-main">
          <div className="job-name" title={job.options?.input}>{basename(job.options?.input)}</div>
          <div className="job-meta">
            <span>{t('job.direction', {
              source: languageLabel(source, t, i18n.language),
              target: languageLabel(target, t, i18n.language),
            })}</span>
          </div>
        </div>
        <div className="job-status">
          <span className={`badge ${stateClass(job.state)}`}>{stateText}</span>
          {job.result?.experimental && (
            <span className="badge experimental" title={t('job.experimentalHint')}>
              {t('job.experimental')}
            </span>
          )}
          {['queued', 'running', 'canceling', 'exporting'].includes(job.state) && (
            <button
              className="btn small"
              type="button"
              disabled={job.state === 'canceling'}
              onClick={() => onCancel(job.id)}
            >
              {t('action.cancel')}
            </button>
          )}
          {canDelete && (
            <button
              className={`btn small ghost job-delete${confirming ? ' danger' : ''}`}
              type="button"
              title={t('action.deleteTaskHint')}
              onClick={() => {
                if (confirming) {
                  setConfirming(false);
                  onRemove(job.id);
                } else {
                  setConfirming(true);
                }
              }}
            >
              {confirming ? t('action.confirmDeleteTask') : t('action.deleteTask')}
            </button>
          )}
        </div>
      </div>

      {showProgress && (
        <>
          <div className="progress-row">
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progress}%` }} />
            </div>
            <div className="progress-text">{t('job.percent', { percent: Math.round(progress) })}</div>
          </div>
          <div className="stage">{stageText}</div>
        </>
      )}

      {reviewSummary && <div className="job-review-summary">{reviewSummary}</div>}

      {job.state === 'review' && (
        <div className="job-review-row">
          <button className="btn small accent job-calibrate" type="button" onClick={() => onEdit(job.id)}>
            {t('action.calibrate')}
          </button>
          <button className="btn small ghost" type="button" onClick={() => onExport(job)}>
            {t('action.generate')}
          </button>
        </div>
      )}

      {errorText && <div className="job-error">{errorText}</div>}

      {(job.state === 'failed' || job.state === 'canceled') && job.result?.calibratable && (
        <div className="job-review-row">
          <button className="btn small ghost job-retry" type="button" onClick={() => onExport(job)}>
            {t('action.retryExport')}
          </button>
          <button className="btn small ghost job-calibrate" type="button" onClick={() => onEdit(job.id)}>
            {t('action.calibrateAgain')}
          </button>
        </div>
      )}

      {(job.state === 'failed' || job.state === 'canceled')
        && !job.result?.calibratable
        && job.errorCode !== 'SAME_LANGUAGE' && (
        <div className="job-review-row">
          <button className="btn small ghost job-retry job-retry-task" type="button" onClick={() => onRetry(job)}>
            {t('action.retryJob')}
          </button>
        </div>
      )}

      {job.state === 'done' && job.result?.artifacts?.length > 0 && (
        <div className="artifacts">
          {job.result.artifacts.map((artifact) => (
            <button
              key={artifact.file}
              className="artifact"
              type="button"
              title={artifact.file}
              onClick={() => onPreview({ ...artifact, subtitleFile: subtitleFor(artifact) })}
            >
              {t(`artifact.${artifact.kind}`, { defaultValue: artifact.kind })}
            </button>
          ))}
          <button
            className="artifact open-folder"
            type="button"
            onClick={() => onOpen(job.result.exportDir)}
          >
            {t('artifact.openFolder')}
          </button>
        </div>
      )}

      {job.state === 'done' && job.result?.calibratable && (
        <div className="job-review-row">
          <button className="btn small ghost job-calibrate" type="button" onClick={() => onEdit(job.id)}>
            {t('action.calibrateAgain')}
          </button>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="stage">
          {t('job.warnings', { warnings: warnings.join('; ') })}
        </div>
      )}
    </article>
  );
}
