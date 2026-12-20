import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

const STEPS = [1, 2, 3, 4];

export default function GuideModal({ onClose }) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="guide-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="guide-title"
      onClick={onClose}
    >
      <div className="guide-panel" onClick={(event) => event.stopPropagation()}>
        <div className="guide-head">
          <div>
            <div className="guide-title" id="guide-title">{t('guide.title')}</div>
            <div className="guide-subtitle">{t('guide.subtitle')}</div>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} aria-label={t('guide.close')}>
            ×
          </button>
        </div>
        <ol className="guide-steps">
          {STEPS.map((step) => (
            <li className="guide-step" key={step}>
              <span className="guide-step-num">{step}</span>
              <div>
                <div className="guide-step-title">{t(`guide.step${step}Title`)}</div>
                <div className="guide-step-text">{t(`guide.step${step}Body`)}</div>
              </div>
            </li>
          ))}
        </ol>
        <div className="guide-tip">{t('guide.tip')}</div>
      </div>
    </div>
  );
}
