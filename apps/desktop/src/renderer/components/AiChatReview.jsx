import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatClock } from '../time';

const ERROR_KEYS = {
  REVIEW_FILE_TOO_LARGE: 'fileTooLarge',
  REVIEW_EMPTY_TEXT: 'emptyText',
  REVIEW_PARSE: 'parse',
  REVIEW_COUNT: 'count',
  REVIEW_TIME: 'time',
  REVIEW_SOURCE: 'source',
  REVIEW_TARGET_EMPTY: 'emptyTarget',
  REVIEW_STALE: 'stale',
  REVIEW_NOT_PREPARED: 'notPrepared',
  REVIEW_NOT_IMPORTED: 'notImported',
  REVIEW_NO_SELECTION: 'noSelection',
  REVIEW_TEXT_UNSUPPORTED: 'unsupported',
  REVIEW_NO_CUES: 'noCues',
  REVIEW_FILE_TYPE: 'fileType',
  REVIEW_JOB_BUSY: 'jobBusy',
  REVIEW_NO_JOB: 'noJob',
  REVIEW_INVALID: 'invalid',
};

function reviewErrorText(t, error) {
  const key = ERROR_KEYS[error?.code];
  if (!key) return t('aiReview.errors.failed', { detail: error?.message || String(error) });
  return t(`aiReview.errors.${key}`, {
    detail: error?.detail || error?.message || '',
    expected: error?.expected ?? '',
    actual: error?.actual ?? '',
    index: error?.index ?? '',
    limit: error?.limit ?? '',
    count: error?.errorCount ?? error?.errors?.length ?? '',
  });
}

/**
 * The manual AI chat review desk. It only prepares a package and brings a
 * returned SRT back; it never uploads anything by itself.
 */
export default function AiChatReview({
  jobId,
  review: initialReview,
  beforeImport,
  onReviewChanged,
  onApplied,
  onClose,
}) {
  const { t, i18n } = useTranslation();
  const [review, setReview] = useState(initialReview || { exists: false });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [inspection, setInspection] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [rejection, setRejection] = useState(null);
  const diffRef = useRef(null);
  const rejectionRef = useRef(null);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  useEffect(() => {
    if (!inspection || inspection.changedCount === 0) return undefined;
    const frame = requestAnimationFrame(() => {
      diffRef.current?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [inspection]);

  useEffect(() => {
    if (!rejection) return undefined;
    const frame = requestAnimationFrame(() => {
      rejectionRef.current?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [rejection]);

  const canImport = Boolean(review.exists && !review.stale);
  const changeIds = useMemo(
    () => (inspection?.changes ?? []).map((change) => change.id),
    [inspection],
  );

  async function ensureSaved() {
    if (beforeImport && !(await beforeImport())) {
      setError(t('aiReview.errors.saveFirst'));
      return false;
    }
    return true;
  }

  function showInspection(result) {
    setRejection(null);
    setInspection(result.inspection);
    setSelected(new Set((result.inspection?.changes ?? []).map((change) => change.id)));
    setReview(result.review);
    setPasteOpen(false);
    onReviewChanged?.(result.review);
  }

  function showFailure(result) {
    const failure = result?.error;
    setInspection(null);
    setSelected(new Set());
    if (failure?.prompt && Array.isArray(failure.errors) && failure.errors.length) {
      setRejection({
        prompt: failure.prompt,
        errorCount: failure.errorCount ?? failure.errors.length,
      });
      setError('');
      return;
    }
    setRejection(null);
    setError(reviewErrorText(t, failure));
  }

  async function handlePrepare() {
    if (busy) return;
    setBusy('prepare');
    setError('');
    setNotice('');
    setRejection(null);
    try {
      if (!(await ensureSaved())) return;
      const result = await window.voxsub.prepareReview(jobId);
      if (!result?.ok) {
        setError(reviewErrorText(t, result?.error));
        return;
      }
      setReview(result.review);
      onReviewChanged?.(result.review);
      setInspection(null);
      setSelected(new Set());
      setPasteOpen(false);
      setNotice(t('aiReview.preparedNotice'));
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }

  async function handlePick() {
    if (busy) return;
    setBusy('pick');
    setError('');
    setNotice('');
    setRejection(null);
    try {
      if (!(await ensureSaved())) return;
      const result = await window.voxsub.pickReviewFile(jobId);
      if (result?.canceled) return;
      if (!result?.ok) {
        showFailure(result);
        return;
      }
      showInspection(result);
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }

  async function handleInspectText() {
    if (busy || !pasteText.trim()) return;
    setBusy('inspect');
    setError('');
    setNotice('');
    setRejection(null);
    try {
      if (!(await ensureSaved())) return;
      const result = await window.voxsub.inspectReviewText(jobId, pasteText);
      if (!result?.ok) {
        showFailure(result);
        return;
      }
      showInspection(result);
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }

  function toggle(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleCopyPrompt() {
    try {
      await window.voxsub.copyText(review.prompt || '');
      setError('');
      setNotice(t('aiReview.promptCopied'));
    } catch (err) {
      setError(t('aiReview.copyFailed', { error: String(err?.message || err) }));
    }
  }

  async function handleCopyRejection() {
    if (!rejection?.prompt) return;
    try {
      await window.voxsub.copyText(rejection.prompt);
      setError('');
      setNotice(t('aiReview.rejectionCopied'));
    } catch (err) {
      setError(t('aiReview.copyFailed', { error: String(err?.message || err) }));
    }
  }

  async function openFile(target) {
    if (!target) return;
    try {
      const failure = await window.voxsub.openPath(target);
      if (failure) setError(t('aiReview.errors.failed', { detail: failure }));
    } catch (err) {
      setError(t('aiReview.errors.failed', { detail: String(err?.message || err) }));
    }
  }

  async function handleApply() {
    if (busy || !inspection) return;
    const ids = inspection.changes.filter((change) => selected.has(change.id)).map((change) => change.id);
    if (!ids.length) return;
    setBusy('apply');
    setError('');
    setNotice('');
    setRejection(null);
    try {
      const result = await window.voxsub.applyReview(jobId, ids);
      if (!result?.ok) {
        showFailure(result);
        if (result?.error?.code === 'REVIEW_STALE' && review.exists) {
          const staleReview = { ...review, stale: true };
          setReview(staleReview);
          onReviewChanged?.(staleReview);
        }
        return;
      }
      onApplied?.(result.cues, result.review, result.appliedCount);
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }

  const generatedAt = review.generatedAt
    ? new Date(review.generatedAt).toLocaleString(i18n.language || undefined)
    : '—';

  return (
    <div
      className="ai-review-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t('aiReview.title')}
      onClick={() => { if (!busy) onClose(); }}
    >
      <div className="ai-review-panel" onClick={(event) => event.stopPropagation()}>
        <header className="ai-review-head">
          <div className="ai-review-head-text">
            <div className="ai-review-title">{t('aiReview.title')}</div>
            <div className="ai-review-sub">{t('aiReview.subtitle')}</div>
          </div>
          <button
            className="icon-btn ai-review-close"
            type="button"
            aria-label={t('aiReview.cancel')}
            title={t('aiReview.cancel')}
            disabled={Boolean(busy)}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="ai-review-body">
          {error && (
            <div className="ai-review-error" role="alert">
              <span>{error}</span>
              <button type="button" className="icon-btn" aria-label={t('aiReview.cancel')} onClick={() => setError('')}>
                ×
              </button>
            </div>
          )}
          {notice && <div className="ai-review-notice" role="status">{notice}</div>}

          <section className="ai-review-step">
            <div className="ai-review-step-head">{t('aiReview.stepPrepare')}</div>
            {review.exists && (
              <div className="ai-review-meta">{t('aiReview.meta', { count: review.count, time: generatedAt })}</div>
            )}
            {review.exists && review.stale && (
              <div className="ai-review-warning">{t('aiReview.stale')}</div>
            )}
            {review.exists && review.lastApplied?.count > 0 && (
              <div className="ai-review-meta">{t('aiReview.lastApplied', { count: review.lastApplied.count })}</div>
            )}
            <div className="ai-review-actions">
              <button
                className="btn small accent"
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void handlePrepare()}
              >
                {busy === 'prepare'
                  ? t('aiReview.preparing')
                  : review.exists ? t('aiReview.regenerate') : t('aiReview.prepare')}
              </button>
              {review.exists && (
                <>
                  <button
                    className="btn small ghost"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void openFile(review.files.txt)}
                  >
                    {t('aiReview.openTxt')}
                  </button>
                  <button
                    className="btn small ghost"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void openFile(review.files.srt)}
                  >
                    {t('aiReview.openSrt')}
                  </button>
                  <button
                    className="btn small ghost"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => window.voxsub.reveal(review.files.txt)}
                  >
                    {t('aiReview.reveal')}
                  </button>
                  <button
                    className="btn small ghost"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleCopyPrompt()}
                  >
                    {t('aiReview.copyPrompt')}
                  </button>
                </>
              )}
            </div>
            {review.exists && <p className="ai-review-hint">{t('aiReview.manualHint')}</p>}
          </section>

          <section className="ai-review-step">
            <div className="ai-review-step-head">{t('aiReview.stepImport')}</div>
            {!review.exists && <p className="ai-review-hint">{t('aiReview.errors.notPrepared')}</p>}
            {review.exists && review.stale && <p className="ai-review-hint">{t('aiReview.staleImportHint')}</p>}
            {canImport && (
              <>
                <p className="ai-review-hint">{t('aiReview.importHint')}</p>
                <div className="ai-review-actions">
                  <button
                    className="btn small accent"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handlePick()}
                  >
                    {busy === 'pick' ? t('aiReview.pickFileBusy') : t('aiReview.pickFile')}
                  </button>
                  <button
                    className="btn small ghost"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => setPasteOpen((value) => !value)}
                  >
                    {pasteOpen ? t('aiReview.pasteHide') : t('aiReview.pasteToggle')}
                  </button>
                </div>
                {pasteOpen && (
                  <div className="ai-review-paste">
                    <textarea
                      value={pasteText}
                      onChange={(event) => setPasteText(event.target.value)}
                      placeholder={t('aiReview.pastePlaceholder')}
                      spellCheck={false}
                      disabled={Boolean(busy)}
                    />
                    <div className="ai-review-actions">
                      <button
                        className="btn small accent"
                        type="button"
                        disabled={Boolean(busy) || !pasteText.trim()}
                        onClick={() => void handleInspectText()}
                      >
                        {busy === 'inspect' ? t('aiReview.inspecting') : t('aiReview.inspect')}
                      </button>
                    </div>
                  </div>
                )}
                {rejection && (
                  <div className="ai-review-rejection" ref={rejectionRef} role="alert">
                    <div className="ai-review-rejection-head">
                      <div className="ai-review-rejection-title">
                        {t('aiReview.rejectionTitle', { count: rejection.errorCount })}
                      </div>
                      <button
                        className="btn small ai-review-rejection-copy"
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void handleCopyRejection()}
                      >
                        {t('aiReview.copyRejectionPrompt')}
                      </button>
                    </div>
                    <div className="ai-review-rejection-hint">{t('aiReview.rejectionHint')}</div>
                    <pre className="ai-review-rejection-prompt">{rejection.prompt}</pre>
                  </div>
                )}
                {inspection && inspection.changedCount === 0 && (
                  <div className="ai-review-notice">{t('aiReview.noChanges')}</div>
                )}
                {inspection && inspection.changedCount > 0 && (
                  <div className="ai-review-diff" ref={diffRef}>
                    <div className="ai-review-preview-title">
                      {t('aiReview.previewTitle', {
                        changed: inspection.changedCount,
                        unchanged: inspection.unchangedCount,
                      })}
                    </div>
                    <p className="ai-review-hint">{t('aiReview.lockedHint')}</p>
                    <div className="ai-review-diff-list">
                      {inspection.changes.map((change) => {
                        const checked = selected.has(change.id);
                        return (
                          <label key={change.id} className={`ai-review-change${checked ? ' checked' : ''}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={Boolean(busy)}
                              onChange={() => toggle(change.id)}
                            />
                            <div className="ai-review-change-body">
                              <div className="ai-review-change-index mono">
                                #{change.number} · {formatClock(change.startMs)}
                              </div>
                              <div className="ai-review-change-label">{t('aiReview.labelSource')}</div>
                              <div className="ai-review-change-source">
                                {change.sourceText || t('aiReview.emptySource')}
                              </div>
                              <div className="ai-review-change-label">{t('aiReview.labelOld')}</div>
                              <div className="ai-review-change-old">
                                {change.before || t('aiReview.emptyTarget')}
                              </div>
                              <div className="ai-review-change-label new">{t('aiReview.labelNew')}</div>
                              <div className="ai-review-change-new">
                                {change.proposed || t('aiReview.emptyTarget')}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                    <div className="ai-review-diff-foot">
                      <div className="ai-review-actions">
                        <button
                          className="btn small ghost"
                          type="button"
                          disabled={Boolean(busy) || selected.size === changeIds.length}
                          onClick={() => setSelected(new Set(changeIds))}
                        >
                          {t('aiReview.selectAll')}
                        </button>
                        <button
                          className="btn small ghost"
                          type="button"
                          disabled={Boolean(busy) || selected.size === 0}
                          onClick={() => setSelected(new Set())}
                        >
                          {t('aiReview.selectNone')}
                        </button>
                        <span className="ai-review-hint">
                          {t('aiReview.selectedCount', { count: selected.size, total: inspection.changedCount })}
                        </span>
                      </div>
                      <button
                        className="btn small generate"
                        type="button"
                        disabled={Boolean(busy) || selected.size === 0}
                        onClick={() => void handleApply()}
                      >
                        {busy === 'apply'
                          ? t('aiReview.applying')
                          : t('aiReview.apply', { count: selected.size })}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
