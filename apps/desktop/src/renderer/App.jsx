import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Header from './components/Header';
import Composer from './components/Composer';
import Queue from './components/Queue';
import PreviewModal from './components/PreviewModal';
import ModelModal from './components/ModelModal';
import PerformancePanel from './components/PerformancePanel';
import SubtitleEditor from './components/SubtitleEditor';
import SettingsModal from './components/SettingsModal';
import { presetConfig } from './presets';

const DEFAULT_FORM = {
  source: 'auto',
  target: 'th',
  review: 'flagged',
  reviewModel: 'auto',
  draftModel: 'qwen3.5-4b',
  burn: 'hard',
  encoder: 'auto',
  stylePreset: 'landscape',
  asrModel: 'large-v3',
  asrDevice: 'auto',
  keepAlive: '2h',
  preheatScope: 'task',
  bilingual: false,
  asrGapFill: true,
  glossary: '',
};

function basename(filePath) {
  return String(filePath ?? '').split(/[\\/]/).pop() || '';
}

function jobErrorText(t, job) {
  if (job?.errorCode === 'SAME_LANGUAGE') {
    const code = job.options?.targetLang || '';
    return t('hint.sameLangDetected', { lang: t(`lang.${code}`, { defaultValue: code }) });
  }
  return job?.error || '';
}

export default function App() {
  const { t, i18n } = useTranslation();
  const [info, setInfo] = useState({ jobsDir: 'jobs' });
  const [jobs, setJobs] = useState([]);
  const [inputPath, setInputPath] = useState('');
  const [form, setForm] = useState(DEFAULT_FORM);
  const [starting, setStarting] = useState(false);
  const [preview, setPreview] = useState(null);
  const [editorJobId, setEditorJobId] = useState(null);
  const editorJobIdRef = useRef(null);
  const editorFlushRef = useRef(null);
  const reviewSeenRef = useRef(new Set());
  const jobStatesRef = useRef(new Map());
  const [hint, setHint] = useState({ text: t('composer.hint'), error: false });
  const [activePreset, setActivePreset] = useState(null);
  const [modelPicker, setModelPicker] = useState(null);
  const [modelState, setModelState] = useState({
    loading: true,
    ok: true,
    error: '',
    models: [],
    storeDirs: [],
  });
  const [asrModels, setAsrModels] = useState([]);
  const [downloading, setDownloading] = useState({});
  const [modelStatus, setModelStatus] = useState({ models: [], asr: null, loading: true, error: '' });
  const [statusBusy, setStatusBusy] = useState({ warming: false, asrLoading: false, releasing: false });
  const [ollama, setOllama] = useState({
    loading: true,
    online: false,
    installed: false,
    version: null,
    exe: null,
  });
  const [ollamaBusy, setOllamaBusy] = useState('');
  const [ollamaProgress, setOllamaProgress] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [initialSetupOpen, setInitialSetupOpen] = useState(false);

  const notify = useCallback((text, error = false) => {
    setHint({ text, error });
  }, []);

  useEffect(() => {
    editorJobIdRef.current = editorJobId;
  }, [editorJobId]);

  const refreshModels = useCallback(async (quiet = false) => {
    if (!window.voxsub) return;
    if (!quiet) setModelState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const [translation, asr] = await Promise.all([
        window.voxsub.listModels(),
        window.voxsub.listAsrModels(),
      ]);
      setModelState({
        loading: false,
        ok: Boolean(translation?.ok),
        error: translation?.error || '',
        models: translation?.models ?? [],
        storeDirs: translation?.storeDirs ?? [],
        defaults: translation?.defaults,
        reviewByPair: translation?.reviewByPair ?? {},
        ollamaHost: translation?.ollamaHost,
      });
      setAsrModels(Array.isArray(asr) ? asr : []);
    } catch (err) {
      setModelState((prev) => ({
        ...prev,
        loading: false,
        ok: false,
        error: String(err?.message || err),
      }));
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    if (!window.voxsub) return;
    try {
      const value = await window.voxsub.getModelStatus();
      setModelStatus({
        models: value?.models ?? [],
        asr: value?.asr ?? null,
        loading: false,
        error: value?.ok === false ? (value?.error || 'Ollama status unavailable') : '',
        ollamaHost: value?.ollamaHost,
      });
    } catch (err) {
      setModelStatus((prev) => ({ ...prev, loading: false, error: String(err?.message || err) }));
    }
  }, []);

  const refreshOllama = useCallback(async () => {
    if (!window.voxsub?.getOllamaStatus) return;
    try {
      const value = await window.voxsub.getOllamaStatus();
      setOllama({ ...(value || {}), loading: false });
    } catch (err) {
      setOllama((prev) => ({
        ...prev,
        loading: false,
        online: false,
        error: String(err?.message || err),
      }));
    }
  }, []);

  const ensureOllama = useCallback(async () => {
    if (ollamaBusy) return;
    setOllamaBusy('ensure');
    setOllamaProgress(null);
    try {
      const result = await window.voxsub.ensureOllama();
      await refreshOllama();
      if (result?.ok) {
        await refreshModels(true);
        notify(t('hint.ollamaReady', { version: result.version || '—' }));
      } else if (result?.needsInstall) {
        notify(t('hint.ollamaInstallNeeded'), true);
        setInitialSetupOpen(true);
        setSettingsOpen(true);
      } else {
        notify(t('hint.ollamaFailed', { error: result?.error || 'unknown' }), true);
      }
    } catch (err) {
      notify(t('hint.ollamaFailed', { error: err.message || String(err) }), true);
    } finally {
      setOllamaBusy('');
      setOllamaProgress(null);
    }
  }, [notify, ollamaBusy, refreshModels, refreshOllama, t]);

  useEffect(() => {
    refreshStatus();
    const timer = setInterval(refreshStatus, 5000);
    return () => clearInterval(timer);
  }, [refreshStatus]);

  useEffect(() => {
    refreshOllama();
    const timer = setInterval(refreshOllama, 10_000);
    return () => clearInterval(timer);
  }, [refreshOllama]);

  useEffect(() => {
    if (!window.voxsub?.onOllamaProgress) return undefined;
    return window.voxsub.onOllamaProgress((progress) => setOllamaProgress(progress));
  }, []);

  const warmSelectedModels = useCallback(async () => {
    setStatusBusy((prev) => ({ ...prev, warming: true }));
    try {
      const result = await window.voxsub.warmModels({
        draftModel: form.draftModel,
        reviewModel: form.reviewModel,
        reviewMode: form.review,
        sourceLang: form.source,
        targetLang: form.target,
        keepAlive: form.keepAlive,
        scope: form.preheatScope === 'all' ? 'all' : 'task',
      });
      await refreshStatus();
      if (result?.failed?.length) {
        notify(t('performance.warmFailed', {
          error: result.failed.map((item) => `${item.name}: ${item.error}`).join('; '),
        }), true);
      } else if (result?.limited) {
        notify(t('performance.warmLimited', {
          resident: result.resident?.length ?? 0,
          requested: result.requested?.length ?? 0,
        }));
      } else {
        notify(t('performance.warmDone', {
          warmed: result?.warmed?.length ?? 0,
          skipped: result?.skipped?.length ?? 0,
        }));
      }
    } catch (err) {
      notify(t('performance.warmFailed', { error: err.message || String(err) }), true);
    } finally {
      setStatusBusy((prev) => ({ ...prev, warming: false }));
    }
  }, [form, notify, refreshStatus, t]);

  const loadAsr = useCallback(async () => {
    const model = asrModels.find((item) => item.id === form.asrModel);
    if (model?.backend === 'qwen3-asr') {
      notify(t('hint.qwenNoPreheat'));
      return;
    }
    if (model && !model.downloaded) {
      notify(t('hint.asrDownloadOnFirstUse', { model: form.asrModel }), true);
      return;
    }
    setStatusBusy((prev) => ({ ...prev, asrLoading: true }));
    try {
      const result = await window.voxsub.loadAsr({
        model: form.asrModel,
        device: form.asrDevice,
        computeType: form.asrDevice === 'cuda' ? 'float16' : 'int8',
      });
      await refreshStatus();
      const seconds = Number(result?.load_seconds) > 0 ? ` · ${result.load_seconds}s` : '';
      notify(t('performance.asrLoadedDone', { model: `${form.asrModel}${seconds}` }));
    } catch (err) {
      notify(t('performance.asrLoadFailed', { error: err.message || String(err) }), true);
    } finally {
      setStatusBusy((prev) => ({ ...prev, asrLoading: false }));
    }
  }, [asrModels, form.asrDevice, form.asrModel, notify, refreshStatus, t]);

  const releaseAsr = useCallback(async () => {
    setStatusBusy((prev) => ({ ...prev, releasing: true }));
    try {
      await window.voxsub.releaseAsr();
      await refreshStatus();
      notify(t('performance.asrReleased'));
    } catch (err) {
      notify(t('performance.asrReleaseFailed', { error: err.message || String(err) }), true);
    } finally {
      setStatusBusy((prev) => ({ ...prev, releasing: false }));
    }
  }, [notify, refreshStatus, t]);

  useEffect(() => {
    if (!window.voxsub) {
      notify(t('hint.preload'), true);
      return undefined;
    }
    let unsubscribe = null;
    window.voxsub.getInfo().then((value) => {
      setInfo(value);
      if (value?.openSetupOnLaunch) {
        setInitialSetupOpen(true);
        setSettingsOpen(true);
      }
    }).catch(() => {});
    window.voxsub.listJobs().then((list) => {
      for (const job of list) {
        if (!jobStatesRef.current.has(job.id)) jobStatesRef.current.set(job.id, job.state);
      }
      setJobs(list);
    }).catch(() => {});
    refreshModels();
    unsubscribe = window.voxsub.onJobUpdate((job) => {
      const previousState = jobStatesRef.current.get(job.id);
      jobStatesRef.current.set(job.id, job.state);
      const stateChanged = previousState !== job.state;
      setJobs((prev) => {
        const idx = prev.findIndex((x) => x.id === job.id);
        if (idx === -1) return [job, ...prev];
        const next = [...prev];
        next[idx] = job;
        return next;
      });
      if (job.state === 'review' && stateChanged) {
        if (editorJobIdRef.current === job.id) {
          reviewSeenRef.current.add(job.id);
        } else if (!reviewSeenRef.current.has(job.id)) {
          reviewSeenRef.current.add(job.id);
          notify(t('hint.reviewReady', { name: basename(job.options?.input) }));
          if (!editorJobIdRef.current) {
            editorJobIdRef.current = job.id;
            setEditorJobId(job.id);
          }
        }
      }
      if (job.state === 'done' && stateChanged) notify(t('hint.done', { name: basename(job.options?.input) }));
      if (job.state === 'failed' && stateChanged) notify(t('hint.failed', { error: jobErrorText(t, job) }), true);
      if (stateChanged && ['done', 'canceled'].includes(job.state) && editorJobIdRef.current === job.id) {
        setEditorJobId(null);
      }
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [notify, t, refreshModels]);

  const registerEditorFlush = useCallback((flush) => {
    editorFlushRef.current = flush;
  }, []);

  useEffect(() => {
    if (!window.voxsub?.onBeforeClose) return undefined;
    return window.voxsub.onBeforeClose(async () => {
      let ok = true;
      if (editorFlushRef.current) {
        try {
          ok = await editorFlushRef.current();
        } catch {
          ok = false;
        }
      }
      if (!ok) notify(t('hint.saveBeforeCloseFailed'), true);
      try {
        await window.voxsub.respondClose(ok);
      } catch {
        // Main's timeout will close the window if the reply cannot be delivered.
      }
    });
  }, [notify, t]);

  const pickVideo = useCallback(async () => {
    const filePath = await window.voxsub.pickVideo();
    if (filePath) setInputPath(filePath);
  }, []);

  const dropVideo = useCallback(async (file) => {
    const filePath = await window.voxsub.getPathForFile(file);
    if (filePath) setInputPath(filePath);
    else notify(t('hint.fileMissing'), true);
  }, [notify, t]);

  const updateField = useCallback((key, value) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'review' && value !== 'off' && prev.reviewModel === 'off') next.reviewModel = 'auto';
      return next;
    });
    setActivePreset(null);
  }, []);

  const applyPreset = useCallback((key) => {
    const config = presetConfig(key, asrModels);
    if (!config) return;
    setForm((prev) => ({ ...prev, ...config }));
    setActivePreset(key);
    notify(t('preset.applied', { name: t(`preset.${key}`) }));
  }, [asrModels, notify, t]);

  const start = useCallback(async () => {
    if (!inputPath) return notify(t('hint.fileMissing'), true);
    if (!form.target) return notify(t('hint.targetRequired'), true);
    if (form.source !== 'auto' && form.source === form.target) {
      return notify(t('hint.sameLang'), true);
    }
    const asrInfo = asrModels.find((item) => item.id === form.asrModel);
    if (asrInfo?.backend === 'qwen3-asr') {
      if (!asrInfo.pythonReady) return notify(t('hint.qwenEnvMissing'), true);
      if (!asrInfo.downloaded) return notify(t('hint.qwenDownloadFirst'), true);
    }
    setStarting(true);
    try {
      if (form.source === 'auto' && asrInfo?.backend !== 'qwen3-asr' && typeof window.voxsub.detectLanguage === 'function') {
        notify(t('hint.detectingLanguage'));
        try {
          const detected = await window.voxsub.detectLanguage({
            input: inputPath,
            asrModel: form.asrModel,
            asrDevice: form.asrDevice,
          });
          if (detected?.ok
            && detected.language === form.target
            && Number(detected.language_probability) >= 0.8) {
            const lang = t(`lang.${detected.language}`, { defaultValue: detected.language });
            notify(t('hint.sameLangDetected', { lang }), true);
            return;
          }
        } catch {
          // Language preflight is best-effort; the job validates the detected
          // language after ASR as the final safety net.
        }
      }
      notify(t('hint.started'));
      await window.voxsub.addJob({
        input: inputPath,
        sourceLang: form.source,
        targetLang: form.target,
        reviewMode: form.review,
        reviewModel: form.reviewModel,
        draftModel: form.draftModel,
        keepAlive: form.keepAlive,
        burnMode: form.burn,
        encoder: form.encoder,
        stylePreset: form.stylePreset,
        bilingual: form.bilingual,
        asrGapFill: form.asrGapFill,
        glossary: form.glossary,
        asrModel: form.asrModel,
        asrBackend: asrInfo?.backend || 'faster-whisper',
        asrDevice: form.asrDevice,
      });
      notify(t('hint.queued'));
    } catch (err) {
      notify(t('hint.startFailed', { error: err.message || String(err) }), true);
    } finally {
      setStarting(false);
    }
  }, [asrModels, form, inputPath, notify, t]);

  const openPath = useCallback(async (target) => {
    if (!target) return;
    const error = await window.voxsub.openPath(target);
    if (error) notify(t('hint.openFailed', { error }), true);
  }, [notify, t]);

  const openPreview = useCallback((artifact) => {
    setPreview(artifact);
  }, []);

  const cancelJob = useCallback(async (id) => {
    try {
      const ok = await window.voxsub.cancelJob(id);
      if (!ok) notify(t('hint.cancelFailed', { error: 'not cancellable' }), true);
      else notify(t('hint.canceled'));
    } catch (err) {
      notify(t('hint.cancelFailed', { error: err.message || String(err) }), true);
    }
  }, [notify, t]);

  const removeJob = useCallback(async (id) => {
    try {
      const ok = await window.voxsub.removeJob(id);
      if (!ok) {
        notify(t('hint.removeFailed', { error: 'not removable' }), true);
        return;
      }
      setJobs((prev) => prev.filter((job) => job.id !== id));
      jobStatesRef.current.delete(id);
      if (editorJobIdRef.current === id) setEditorJobId(null);
      notify(t('hint.removedWithFiles'));
    } catch (err) {
      notify(t('hint.removeFailed', { error: err.message || String(err) }), true);
    }
  }, [notify, t]);

  const openEditor = useCallback((id) => setEditorJobId(id), []);
  const closeEditor = useCallback(() => setEditorJobId(null), []);

  const exportFromCard = useCallback(async (job) => {
    try {
      await window.voxsub.exportJob(job.id, { allowEmpty: false });
      notify(t('hint.exportStarted'));
    } catch (err) {
      notify(t('hint.exportFailed', { error: err.message || String(err) }), true);
    }
  }, [notify, t]);

  const retryFromCard = useCallback(async (job) => {
    try {
      const result = await window.voxsub.retryJob(job.id);
      if (result?.ok === false) {
        notify(t('hint.retryFailed', { error: 'job is not retryable' }), true);
        return;
      }
      notify(t('hint.retryQueued'));
    } catch (err) {
      notify(t('hint.retryFailed', { error: err.message || String(err) }), true);
    }
  }, [notify, t]);

  const handleExported = useCallback(() => {
    notify(t('hint.exportStarted'));
  }, [notify, t]);

  const changeLocale = useCallback((lng) => {
    i18n.changeLanguage(lng);
  }, [i18n]);

  const openSettings = useCallback(() => {
    setInitialSetupOpen(false);
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setInitialSetupOpen(false);
  }, []);

  const selectDraft = useCallback((value) => {
    updateField('draftModel', value);
    setModelPicker(null);
  }, [updateField]);

  const selectReview = useCallback((value) => {
    setForm((prev) => {
      if (value === 'off') return { ...prev, reviewModel: 'off', review: 'off' };
      return {
        ...prev,
        reviewModel: value,
        review: prev.review === 'off' ? 'flagged' : prev.review,
      };
    });
    setActivePreset(null);
    setModelPicker(null);
  }, []);

  const selectAsr = useCallback((value) => {
    const model = asrModels.find((item) => item.id === value);
    setForm((prev) => ({ ...prev, asrModel: value }));
    setActivePreset(null);
    setModelPicker(null);
    if (model?.backend === 'qwen3-asr') {
      if (!model.pythonReady) notify(t('hint.qwenEnvMissing'), true);
      else if (!model.downloaded) notify(t('hint.qwenDownloadFirst'));
    } else if (model && !model.downloaded) {
      notify(t('hint.asrDownloadOnFirstUse', { model: value }));
    }
  }, [asrModels, notify, t]);

  const downloadAsr = useCallback(async (id) => {
    setDownloading((prev) => ({ ...prev, [id]: true }));
    notify(t('hint.downloadingAsr', { model: id }));
    try {
      await window.voxsub.downloadAsrModel(id);
      await refreshModels(true);
      notify(t('hint.downloadedAsr', { model: id }));
    } catch (err) {
      notify(t('hint.downloadFailed', { error: err.message || String(err) }), true);
    } finally {
      setDownloading((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  }, [notify, refreshModels, t]);

  return (
    <div className="shell">
      <Header
        jobsDir={info.jobsDir}
        locale={i18n.language}
        onLocaleChange={changeLocale}
        ollama={ollama}
        ollamaBusy={ollamaBusy}
        ollamaProgress={ollamaProgress}
        onEnsureOllama={ensureOllama}
        onOpenSettings={openSettings}
      />
      <main className="layout">
        <Composer
          inputPath={inputPath}
          form={form}
          hint={hint}
          starting={starting}
          activePreset={activePreset}
          models={modelState.models}
          asrModels={asrModels}
          modelStatus={modelStatus}
          reviewByPair={modelState.reviewByPair}
          statusBusy={statusBusy}
          onWarmModels={warmSelectedModels}
          onLoadAsr={loadAsr}
          onReleaseAsr={releaseAsr}
          onRefreshStatus={refreshStatus}
          onPick={pickVideo}
          onDrop={dropVideo}
          onClear={() => setInputPath('')}
          onChange={updateField}
          onStart={start}
          onOpenModels={setModelPicker}
          onApplyPreset={applyPreset}
        />
        <Queue
          jobs={jobs}
          jobsDir={info.jobsDir}
          onOpen={openPath}
          onPreview={openPreview}
          onCancel={cancelJob}
          onRemove={removeJob}
          onEdit={openEditor}
          onExport={exportFromCard}
          onRetry={retryFromCard}
        />
      </main>
      <ModelModal
        open={Boolean(modelPicker)}
        initialTab={modelPicker || 'draft'}
        form={form}
        models={modelState.models}
        modelState={modelState}
        asrModels={asrModels}
        downloading={downloading}
        info={info}
        onClose={() => setModelPicker(null)}
        onRefresh={() => refreshModels()}
        onSelectDraft={selectDraft}
        onSelectReview={selectReview}
        onSelectAsr={selectAsr}
        onDownloadAsr={downloadAsr}
        onOpenPath={openPath}
      />
      <PreviewModal
        preview={preview}
        onClose={() => setPreview(null)}
        onOpen={openPath}
      />
      <SettingsModal
        open={settingsOpen}
        info={info}
        initialSetupOpen={initialSetupOpen}
        onClose={closeSettings}
        onInfoChange={setInfo}
        onEnvironmentChanged={() => {
          refreshOllama();
          refreshModels(true);
          refreshStatus();
        }}
      />
      {editorJobId && (
        <SubtitleEditor
          key={editorJobId}
          jobId={editorJobId}
          registerFlush={registerEditorFlush}
          onClose={closeEditor}
          onExported={handleExported}
        />
      )}
    </div>
  );
}
