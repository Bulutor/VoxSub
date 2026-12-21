import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SUBTITLE_FONT_OPTIONS,
  SUBTITLE_STYLE_PRESETS,
  isSubtitleStylePresetActive,
} from '../../../../../packages/translator-core/src/subtitle-style.mjs';

const POSITION_POINTS = [
  { key: 'topLeft', x: 8, y: 15 },
  { key: 'top', x: 50, y: 15 },
  { key: 'topRight', x: 92, y: 15 },
  { key: 'left', x: 8, y: 50 },
  { key: 'center', x: 50, y: 50 },
  { key: 'right', x: 92, y: 50 },
  { key: 'bottomLeft', x: 8, y: 88 },
  { key: 'bottom', x: 50, y: 88 },
  { key: 'bottomRight', x: 92, y: 88 },
];

function roundValue(value, step) {
  const decimals = String(step).includes('.') ? String(step).split('.')[1].length : 0;
  return Number(Number(value).toFixed(decimals));
}

function StyleNumberField({
  label, ariaLabel, value, min, max, step = 1, suffix = '', onCommit, className = '',
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText(String(value));
  }, [value]);

  const commit = () => {
    const numeric = Number(text);
    if (text.trim() === '' || !Number.isFinite(numeric)) {
      setText(String(value));
      return;
    }
    const clamped = roundValue(Math.min(max, Math.max(min, numeric)), step);
    onCommit(clamped);
    setText(String(clamped));
  };

  return (
    <label className={`ed-style-field${className ? ` ${className}` : ''}`}>
      {label && <span className="ed-style-label">{label}</span>}
      <span className="ed-style-number">
        <input
          className="mono"
          type="number"
          min={min}
          max={max}
          step={step}
          value={text}
          aria-label={ariaLabel || label}
          onChange={(event) => {
            const raw = event.target.value;
            setText(raw);
            const numeric = Number(raw);
            if (raw.trim() !== '' && Number.isFinite(numeric) && numeric >= min && numeric <= max) {
              onCommit(roundValue(numeric, step));
            }
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              setText(String(value));
              event.currentTarget.blur();
            }
          }}
        />
        {suffix && <span className="ed-style-suffix">{suffix}</span>}
      </span>
    </label>
  );
}

export default function SubtitleStylePanel({
  style,
  slot = 'target',
  onSlotChange,
  onToggleSource,
  tab,
  onTabChange,
  onChange,
  onApplyPreset,
  onResetStyle,
  onResetPosition,
  onBottomCenter,
  slotPosition,
  onPositionChange,
  onApplyPositionToAll,
  burnMode,
}) {
  const { t } = useTranslation();
  if (!style) return null;
  const sourceVisible = style.showSourceSubtitle === true;
  const currentSlot = slot === 'source' && sourceVisible ? 'source' : 'target';
  const slotStyle = currentSlot === 'source' ? style.sourceStyle : style;
  const position = slotPosition ?? { positionX: slotStyle.positionX, positionY: slotStyle.positionY };
  const slotName = t(currentSlot === 'source' ? 'subtitleStyle.slotSource' : 'subtitleStyle.slotTarget');

  return (
    <section className="ed-style-panel" aria-label={t('subtitleStyle.title')}>
      <div className="ed-style-head">
        <div className="ed-style-heading">
          <span className="ed-style-title">{t('subtitleStyle.title')}</span>
          <span className="ed-style-scope">{t('subtitleStyle.scope', { slot: slotName })}</span>
        </div>
        <div className="ed-style-tabs" role="tablist" aria-label={t('subtitleStyle.title')}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'style'}
            className={`ed-style-tab${tab === 'style' ? ' active' : ''}`}
            onClick={() => onTabChange('style')}
          >
            {t('subtitleStyle.tabStyle')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'position'}
            className={`ed-style-tab${tab === 'position' ? ' active' : ''}`}
            onClick={() => onTabChange('position')}
          >
            {t('subtitleStyle.tabPosition')}
          </button>
        </div>
      </div>
      <div className="ed-style-slots">
        <button
          type="button"
          role="switch"
          aria-checked={sourceVisible}
          className={`ed-source-toggle${sourceVisible ? ' on' : ''}`}
          title={t('subtitleStyle.sourceAboveHint')}
          onClick={() => onToggleSource?.(!sourceVisible)}
        >
          <span className="ed-source-switch" aria-hidden="true"><i /></span>
          <span>{t('subtitleStyle.sourceAbove')}</span>
        </button>
        <div className="ed-slot-tabs" role="group" aria-label={t('subtitleStyle.slotLabel')}>
          {['target', 'source'].map((key) => (
            <button
              key={key}
              type="button"
              className={`ed-slot-tab${currentSlot === key ? ' active' : ''}`}
              aria-pressed={currentSlot === key}
              disabled={key === 'source' && !sourceVisible}
              title={key === 'source' && !sourceVisible ? t('subtitleStyle.enableSourceFirst') : undefined}
              onClick={() => onSlotChange?.(key)}
            >
              {t(key === 'source' ? 'subtitleStyle.slotSource' : 'subtitleStyle.slotTarget')}
            </button>
          ))}
        </div>
      </div>

      {tab === 'style' ? (
        <>
          <div className="ed-style-row ed-style-font-row">
            <label className="ed-style-field ed-style-font-field">
              <span className="ed-style-label">{t('subtitleStyle.font')}</span>
              <input
                className="ed-style-font-input"
                list="ed-style-font-options"
                value={slotStyle.fontFamily}
                maxLength={80}
                spellCheck={false}
                onChange={(event) => onChange({ fontFamily: event.target.value })}
                aria-label={t('subtitleStyle.font')}
              />
              <datalist id="ed-style-font-options">
                {SUBTITLE_FONT_OPTIONS.map((font) => <option key={font} value={font} />)}
              </datalist>
            </label>
            <div className="ed-style-field ed-style-size-field">
              <span className="ed-style-label">
                {t('subtitleStyle.fontSize')}
                <output className="ed-style-size-value mono">{slotStyle.fontSize}</output>
              </span>
              <span className="ed-style-size-control">
                <input
                  className="ed-style-slider"
                  type="range"
                  min={8}
                  max={120}
                  step={1}
                  value={slotStyle.fontSize}
                  onChange={(event) => onChange({ fontSize: Number(event.target.value) })}
                  aria-label={t('subtitleStyle.fontSize')}
                  style={{ '--style-progress': `${((slotStyle.fontSize - 8) / 112) * 100}%` }}
                />
                <StyleNumberField
                  label=""
                  ariaLabel={t('subtitleStyle.fontSize')}
                  value={slotStyle.fontSize}
                  min={8}
                  max={120}
                  step={1}
                  onCommit={(value) => onChange({ fontSize: value })}
                  className="ed-style-size-number"
                />
              </span>
            </div>
          </div>

          <div className="ed-style-row ed-style-format-row">
            <div className="ed-style-field ed-style-format-field">
              <span className="ed-style-label">{t('subtitleStyle.weight')}</span>
              <div className="ed-format-buttons">
                <button
                  type="button"
                  className={`ed-format-btn bold${slotStyle.bold ? ' active' : ''}`}
                  aria-pressed={slotStyle.bold}
                  aria-label={t('subtitleStyle.bold')}
                  title={t('subtitleStyle.bold')}
                  onClick={() => onChange({ bold: !slotStyle.bold })}
                >
                  <b>B</b>
                </button>
                <button
                  type="button"
                  className={`ed-format-btn underline${slotStyle.underline ? ' active' : ''}`}
                  aria-pressed={slotStyle.underline}
                  aria-label={t('subtitleStyle.underline')}
                  title={t('subtitleStyle.underline')}
                  onClick={() => onChange({ underline: !slotStyle.underline })}
                >
                  <u>U</u>
                </button>
                <button
                  type="button"
                  className={`ed-format-btn italic${slotStyle.italic ? ' active' : ''}`}
                  aria-pressed={slotStyle.italic}
                  aria-label={t('subtitleStyle.italic')}
                  title={t('subtitleStyle.italic')}
                  onClick={() => onChange({ italic: !slotStyle.italic })}
                >
                  <i>I</i>
                </button>
              </div>
            </div>
            <label className="ed-style-field ed-style-color-field">
              <span className="ed-style-label">{t('subtitleStyle.color')}</span>
              <span className="ed-color-control">
                <input
                  type="color"
                  value={slotStyle.color}
                  onChange={(event) => onChange({ color: event.target.value })}
                  aria-label={t('subtitleStyle.color')}
                />
                <span className="ed-color-code mono">{slotStyle.color}</span>
              </span>
            </label>
            <StyleNumberField
              label={t('subtitleStyle.letterSpacing')}
              value={slotStyle.letterSpacing}
              min={-5}
              max={20}
              step={0.5}
              onCommit={(value) => onChange({ letterSpacing: value })}
              className="ed-style-spacing-field"
            />
          </div>

          <div className="ed-style-presets-head">
            <span>{t('subtitleStyle.presets.title')}</span>
            <button type="button" className="ed-style-reset" onClick={onResetStyle}>
              {t('subtitleStyle.resetStyle')}
            </button>
          </div>
          <div className="ed-style-preset-grid">
            {SUBTITLE_STYLE_PRESETS.map((preset) => {
              const active = isSubtitleStylePresetActive(slotStyle, preset.id);
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`ed-style-preset${active ? ' active' : ''}`}
                  aria-pressed={active}
                  title={t(`subtitleStyle.presets.${preset.id}`)}
                  onClick={() => onApplyPreset(preset.id)}
                >
                  <span
                    className="ed-style-preset-glyph"
                    style={{
                      color: preset.color,
                      fontWeight: preset.bold ? 800 : 500,
                      fontStyle: preset.italic ? 'italic' : 'normal',
                      textDecoration: preset.underline ? 'underline' : 'none',
                    }}
                  >
                    T
                  </span>
                  <span className="ed-style-preset-name">{t(`subtitleStyle.presets.${preset.id}`)}</span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <div className="ed-position-layout">
            <div className="ed-position-grid" role="group" aria-label={t('subtitleStyle.positionGrid')}>
              {POSITION_POINTS.map((point) => {
                const active = Math.abs(position.positionX - point.x) < 0.05
                  && Math.abs(position.positionY - point.y) < 0.05;
                const label = t(`subtitleStyle.positionPoints.${point.key}`);
                return (
                  <button
                    key={point.key}
                    type="button"
                    className={`ed-position-point${active ? ' active' : ''}`}
                    aria-label={label}
                    aria-pressed={active}
                    title={label}
                    onClick={() => onPositionChange({ positionX: point.x, positionY: point.y })}
                  >
                    <i />
                  </button>
                );
              })}
            </div>
            <div className="ed-position-values">
              <div className="ed-position-fields">
                <StyleNumberField
                  label="X"
                  value={position.positionX}
                  min={0}
                  max={100}
                  step={0.5}
                  suffix="%"
                  onCommit={(value) => onPositionChange({ positionX: value })}
                />
                <StyleNumberField
                  label="Y"
                  value={position.positionY}
                  min={0}
                  max={100}
                  step={0.5}
                  suffix="%"
                  onCommit={(value) => onPositionChange({ positionY: value })}
                />
              </div>
              <div className="ed-position-actions">
                <button type="button" className="btn small ghost" onClick={onBottomCenter}>
                  {t('subtitleStyle.bottomCenter')}
                </button>
                <button type="button" className="btn small ghost" onClick={onResetPosition}>
                  {t('subtitleStyle.resetPosition')}
                </button>
                <button type="button" className="btn small ghost ed-apply-position" onClick={onApplyPositionToAll}>
                  {t('subtitleStyle.applyPositionToAll')}
                </button>
              </div>
            </div>
          </div>
          <p className="ed-position-hint">{t('subtitleStyle.positionHint', { slot: slotName })}</p>
        </>
      )}

      <p className={`ed-style-note${burnMode === 'soft' ? ' warn' : ''}`}>
        {burnMode === 'soft' ? t('subtitleStyle.softNote') : t('subtitleStyle.exportNote')}
      </p>
    </section>
  );
}
