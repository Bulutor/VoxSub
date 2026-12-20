import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  buildGlossaryPlan,
  formatGlossaryTable,
  normalizeGlossaryEntries,
  parseGlossaryTable,
} from '../glossary';

/**
 * Post-translation glossary unification desk. The user enters
 * `source term=unified translation` pairs (including new pairs not present in
 * the task glossary). All cues whose sourceText contains the term are listed
 * with an old -> new targetText preview. Only explicit apply changes the draft.
 */
export default function GlossaryUnify({
  cues,
  glossary,
  onApply,
  onSaveGlossary,
  onOpenAiChat,
  onClose,
}) {
  const { t } = useTranslation();
  const savedEntries = useMemo(() => normalizeGlossaryEntries(glossary), [glossary]);
  const savedKey = useMemo(() => JSON.stringify(savedEntries), [savedEntries]);
  const [termText, setTermText] = useState(() => formatGlossaryTable(savedEntries));
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [saving, setSaving] = useState(false);

  const entries = useMemo(() => parseGlossaryTable(termText), [termText]);
  const entriesKey = useMemo(() => JSON.stringify(entries), [entries]);
  const dirty = entriesKey !== savedKey;
  const plan = useMemo(() => buildGlossaryPlan(cues, entries), [cues, entries]);
  const totals = useMemo(() => plan.reduce((sum, item) => ({
    hits: sum.hits + item.total,
    consistent: sum.consistent + item.consistent,
    replaceable: sum.replaceable + item.replaceable,
    pending: sum.pending + item.pending,
  }), { hits: 0, consistent: 0, replaceable: 0, pending: 0 }), [plan]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function changeTerms(value) {
    setTermText(value);
    setNotice('');
    setFailure('');
  }

  async function persistGlossary() {
    if (!dirty || !onSaveGlossary) return true;
    setSaving(true);
    setFailure('');
    try {
      await onSaveGlossary(entries);
      return true;
    } catch (err) {
      setFailure(t('glossary.saveFailed', { error: String(err?.message || err) }));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveTerms() {
    if (!dirty || saving) return;
    if (await persistGlossary()) {
      setNotice(t('glossary.termsSaved', { count: entries.length }));
    }
  }

  async function applyEntry(item) {
    const changes = item.hits
      .filter((hit) => hit.status === 'replaceable')
      .map((hit) => ({ id: hit.id, targetText: hit.proposed }));
    if (!changes.length || saving) return;
    if (dirty && !(await persistGlossary())) return;
    onApply(changes);
    setNotice(t('glossary.applied', { count: changes.length }));
  }

  async function handleOpenAiChat() {
    if (saving) return;
    if (dirty && !(await persistGlossary())) return;
    onOpenAiChat();
  }

  return (
    <div
      className="ai-review-overlay glossary-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t('glossary.open')}
      onClick={onClose}
    >
      <div className="ai-review-panel glossary-panel" onClick={(event) => event.stopPropagation()}>
        <header className="ai-review-head">
          <div className="ai-review-head-text">
            <div className="ai-review-title">{t('glossary.open')}</div>
            <div className="ai-review-sub">{t('glossary.subtitle')}</div>
          </div>
          <button
            className="icon-btn ai-review-close"
            type="button"
            aria-label={t('glossary.close')}
            title={t('glossary.close')}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="ai-review-body glossary-body">
          {failure && (
            <div className="ai-review-error" role="alert">
              <span>{failure}</span>
              <button type="button" className="icon-btn" aria-label={t('glossary.close')} onClick={() => setFailure('')}>
                ×
              </button>
            </div>
          )}
          {notice && <div className="ai-review-notice" role="status">{notice}</div>}

          <section className="glossary-terms-card">
            <div className="glossary-terms-head">
              <div className="glossary-terms-title">
                <div className="glossary-section-title">{t('glossary.termsLabel')}</div>
                <div className="glossary-hint">{t('glossary.termsHint')}</div>
              </div>
              <div className="glossary-terms-actions">
                <span className={`glossary-terms-state${dirty ? ' dirty' : ''}`}>
                  {dirty ? t('glossary.termsDirty') : t('glossary.termsClean')}
                </span>
                <button
                  className="btn small ghost"
                  type="button"
                  disabled={!dirty || saving}
                  onClick={() => void handleSaveTerms()}
                >
                  {saving ? t('glossary.savingTerms') : t('glossary.saveTerms')}
                </button>
              </div>
            </div>
            <textarea
              className="glossary-terms-input"
              value={termText}
              onChange={(event) => changeTerms(event.target.value)}
              placeholder={t('glossary.termsPlaceholder')}
              spellCheck={false}
              rows={4}
            />
          </section>

          {!entries.length ? (
            <div className="glossary-empty">
              <b>{t('glossary.emptyTitle')}</b>
              <span>{t('glossary.emptyHint')}</span>
            </div>
          ) : (
            <>
              <div className="glossary-summary">
                {t('glossary.summary', {
                  entries: entries.length,
                  hits: totals.hits,
                  consistent: totals.consistent,
                  replaceable: totals.replaceable,
                  pending: totals.pending,
                })}
              </div>
              {plan.map((item) => {
                const pending = item.hits.filter((hit) => hit.status === 'pending');
                const replaceable = item.hits.filter((hit) => hit.status === 'replaceable');
                return (
                  <section className="glossary-card" key={`${item.entryIndex}-${item.source}`}>
                    <div className="glossary-card-head">
                      <div className="glossary-pair">
                        <span className="glossary-term source">{item.source}</span>
                        <span className="glossary-arrow">=</span>
                        <span className="glossary-term target">{item.target}</span>
                      </div>
                      <div className="glossary-stats">
                        <span className="glossary-stat">{t('glossary.hit', { count: item.total })}</span>
                        <span className="glossary-stat ok">{t('glossary.consistent', { count: item.consistent })}</span>
                        <span className="glossary-stat ready">{t('glossary.replaceable', { count: item.replaceable })}</span>
                        <span className={`glossary-stat${item.pending ? ' warn' : ''}`}>{t('glossary.pending', { count: item.pending })}</span>
                      </div>
                    </div>
                    {item.total === 0 && <div className="glossary-no-hit">{t('glossary.noHits')}</div>}
                    {replaceable.length > 0 && (
                      <div className="glossary-section">
                        <div className="glossary-section-title ready">
                          {t('glossary.previewTitle', { count: replaceable.length })}
                        </div>
                        <div className="glossary-list">
                          {replaceable.map((hit) => (
                            <div className="glossary-item" key={hit.id}>
                              <div className="glossary-item-head">
                                #{hit.number} · {t('glossary.labelBefore')}
                              </div>
                              <div className="glossary-before">{hit.targetText}</div>
                              <div className="glossary-item-head after">{t('glossary.labelAfter')}</div>
                              <div className="glossary-after">{hit.proposed}</div>
                            </div>
                          ))}
                        </div>
                        <div className="glossary-actions">
                          <button
                            className="btn small generate"
                            type="button"
                            disabled={saving}
                            onClick={() => void applyEntry(item)}
                          >
                            {t('glossary.apply', { count: replaceable.length })}
                          </button>
                        </div>
                      </div>
                    )}
                    {pending.length > 0 && (
                      <div className="glossary-section">
                        <div className="glossary-section-title warn">
                          {t('glossary.pendingTitle', { count: pending.length })}
                        </div>
                        <p className="glossary-hint">{t('glossary.pendingHint')}</p>
                        <div className="glossary-list">
                          {pending.map((hit) => (
                            <div className="glossary-item" key={hit.id}>
                              <div className="glossary-item-head">
                                #{hit.number} · {t('glossary.pendingSource')}
                              </div>
                              <div className="glossary-item-source">{hit.sourceText}</div>
                              <div className="glossary-item-head">{t('glossary.pendingTarget')}</div>
                              <div className="glossary-item-target">
                                {hit.targetText || t('glossary.emptyTarget')}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
            </>
          )}

          <footer className="glossary-footer">
            <span className="glossary-hint">{t('glossary.aiHint')}</span>
            <div className="glossary-footer-actions">
              <button className="btn small ghost" type="button" onClick={onClose}>
                {t('glossary.close')}
              </button>
              <button
                className="btn small accent"
                type="button"
                disabled={saving}
                onClick={() => void handleOpenAiChat()}
              >
                {t('glossary.openAiChat')}
              </button>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
