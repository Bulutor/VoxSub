import React from 'react';
import { useTranslation } from 'react-i18next';
import { EXPORT_ARTIFACT_KEYS } from '../../../../../packages/translator-core/src/export-options.mjs';

const LABEL_KEYS = {
  original_video: 'artifact.original_with_subtitles_video',
  bilingual_video: 'artifact.bilingual_hardsub_video',
  original_srt: 'artifact.original_subtitle',
  translated_srt: 'artifact.translated_subtitle',
  bilingual_srt: 'artifact.bilingual_subtitle',
};

export default function ExportArtifactsDialog({
  selection,
  onSelectionChange,
  burnMode = 'hard',
  onCancel,
  onConfirm,
}) {
  const { t } = useTranslation();
  const selected = new Set(selection);
  const toggle = (key) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onSelectionChange(EXPORT_ARTIFACT_KEYS.filter((item) => next.has(item)));
  };
  const labelFor = (key) => {
    if (key === 'translated_video') {
      return t(burnMode === 'soft' ? 'artifact.translated_softsub_video' : 'artifact.translated_hardsub_video');
    }
    return t(LABEL_KEYS[key] ?? `artifact.${key}`);
  };

  return (
    <div className="editor-confirm-overlay" onClick={onCancel}>
      <div
        className="editor-confirm editor-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ed-export-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="editor-confirm-title" id="ed-export-title">{t('editor.exportTitle')}</div>
        <p className="ed-export-hint">{t('editor.exportSelectHint')}</p>
        <div className="ed-export-list">
          <div className="ed-export-group-title">{t('editor.exportMetadata')}</div>
          <label className="ed-export-option ed-export-metadata">
            <input type="checkbox" checked readOnly disabled />
            <span className="ed-export-name">{t('editor.exportConfigFile')}</span>
          </label>
          <label className="ed-export-option ed-export-metadata">
            <input type="checkbox" checked readOnly disabled />
            <span className="ed-export-name">{t('editor.exportManifestFile')}</span>
          </label>
          <div className="ed-export-group-title">{t('editor.exportSelectable')}</div>
          {EXPORT_ARTIFACT_KEYS.map((key) => (
            <label key={key} className={`ed-export-option${selected.has(key) ? ' checked' : ''}`}>
              <input
                type="checkbox"
                checked={selected.has(key)}
                onChange={() => toggle(key)}
              />
              <span className="ed-export-name">{labelFor(key)}</span>
            </label>
          ))}
        </div>
        <div className="editor-confirm-actions">
          <button className="btn small" type="button" onClick={onCancel}>
            {t('editor.exportCancel')}
          </button>
          <button
            className="btn small generate ed-export-submit"
            type="button"
            onClick={onConfirm}
            disabled={!selection.length}
          >
            {t('editor.exportConfirmYes')}
          </button>
        </div>
      </div>
    </div>
  );
}
