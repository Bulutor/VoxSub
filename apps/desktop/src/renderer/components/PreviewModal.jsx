import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv']);
const TEXT_EXT = new Set(['srt', 'vtt', 'json', 'txt', 'md']);

function extOf(file) {
  return String(file ?? '').split('.').pop()?.toLowerCase() ?? '';
}

function basename(file) {
  return String(file ?? '').split(/[\\/]/).pop() || '';
}

function parseSrt(raw) {
  const input = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = input.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  const cues = [];
  const timeRe = /(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})/;
  for (const block of blocks) {
    const lines = block.split('\n');
    const timeIndex = lines.findIndex((line) => timeRe.test(line));
    if (timeIndex < 0) continue;
    const match = lines[timeIndex].match(timeRe);
    if (!match) continue;
    const startMs = Number(match[1]) * 3600000
      + Number(match[2]) * 60000
      + Number(match[3]) * 1000
      + Number(match[4]);
    const endMs = Number(match[5]) * 3600000
      + Number(match[6]) * 60000
      + Number(match[7]) * 1000
      + Number(match[8]);
    const text = lines.slice(timeIndex + 1).join('\n').trim();
    if (text) cues.push({ startMs, endMs, text });
  }
  return cues;
}

export default function PreviewModal({ preview, onClose, onOpen }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [cues, setCues] = useState([]);
  const [subtitleError, setSubtitleError] = useState('');
  const [activeText, setActiveText] = useState('');
  const file = preview?.file;
  const subtitleFile = preview?.subtitleFile;
  const ext = extOf(file);
  const isVideo = VIDEO_EXT.has(ext);
  const isText = TEXT_EXT.has(ext);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setText('');
    setError('');
    if (!file || !isText) return undefined;
    window.voxsub.readText(file)
      .then((value) => { if (!cancelled) setText(value); })
      .catch((err) => { if (!cancelled) setError(String(err.message || err)); });
    return () => { cancelled = true; };
  }, [file, isText]);

  useEffect(() => {
    let cancelled = false;
    setCues([]);
    setActiveText('');
    setSubtitleError('');
    if (!subtitleFile) return undefined;
    window.voxsub.readText(subtitleFile)
      .then((value) => {
        if (cancelled) return;
        setCues(parseSrt(value));
      })
      .catch((err) => {
        if (!cancelled) setSubtitleError(String(err.message || err));
      });
    return () => { cancelled = true; };
  }, [subtitleFile]);

  const currentCue = useMemo(() => {
    if (!activeText) return '';
    return activeText;
  }, [activeText]);

  const syncSubtitle = (event) => {
    if (!cues.length) return;
    const ms = Number(event?.currentTarget?.currentTime ?? 0) * 1000;
    const cue = cues.find((item) => ms >= item.startMs && ms < item.endMs);
    setActiveText(cue ? cue.text : '');
  };

  if (!preview) return null;

  return (
    <div className="preview-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="preview-panel" onClick={(event) => event.stopPropagation()}>
        <div className="preview-head">
          <div>
            <div className="preview-title">{t('preview.title')}</div>
            <div className="preview-file mono" title={file}>{basename(file)}</div>
          </div>
          <div className="preview-actions">
            <button className="btn small" type="button" onClick={() => onOpen(file)}>
              {t('preview.openExternal')}
            </button>
            <button className="icon-btn" type="button" onClick={onClose} aria-label={t('preview.close')}>
              ×
            </button>
          </div>
        </div>

        <div className="preview-body">
          {isVideo && (
            <div className="preview-video-wrap">
              <video
                className="preview-video"
                controls
                autoPlay
                src={window.voxsub.mediaUrl(file)}
                onTimeUpdate={syncSubtitle}
                onSeeked={syncSubtitle}
                onLoadedMetadata={syncSubtitle}
                onError={() => setError(t('preview.unsupported'))}
              />
              {currentCue && (
                <div className="subtitle-overlay">
                  <span>{currentCue}</span>
                </div>
              )}
            </div>
          )}
          {isVideo && subtitleFile && !subtitleError && cues.length > 0 && (
            <div className="preview-note">
              {t('preview.subtitleOverlay', { count: cues.length })}
            </div>
          )}
          {isVideo && subtitleError && (
            <div className="preview-note error">
              {t('preview.subtitleFailed', { error: subtitleError })}
            </div>
          )}
          {isText && !error && (
            text ? <pre className="preview-text">{text}</pre> : <div className="preview-loading">{t('preview.loading')}</div>
          )}
          {!isVideo && !isText && (
            <div className="preview-loading">{t('preview.unsupported')}</div>
          )}
          {error && <div className="preview-error">{t('preview.error', { error })}</div>}
        </div>
      </div>
    </div>
  );
}
