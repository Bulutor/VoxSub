import React from 'react';
import { useTranslation } from 'react-i18next';
import JobCard from './JobCard';

export default function Queue({ jobs, jobsDir, onOpen, onPreview, onCancel, onRemove, onEdit, onExport, onRetry }) {
  const { t } = useTranslation();
  const sorted = [...jobs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  return (
    <section className="panel queue-panel">
      <div className="panel-head queue-head">
        <div>
          <h2>{t('queue.title')}</h2>
          <p>{t('queue.subtitle')}</p>
        </div>
        <span className="count">{sorted.length}</span>
      </div>
      <div className="queue" aria-live="polite">
        {sorted.map((job) => (
          <JobCard
            key={job.id}
            job={job}
            onOpen={onOpen}
            onPreview={onPreview}
            onCancel={onCancel}
            onRemove={onRemove}
            onEdit={onEdit}
            onExport={onExport}
            onRetry={onRetry}
          />
        ))}
        {!sorted.length && (
          <div className="empty">
            <div className="empty-icon">▦</div>
            <div>{t('queue.empty')}</div>
            <p>{t('queue.emptyHint', { dir: jobsDir })}</p>
          </div>
        )}
      </div>
    </section>
  );
}
