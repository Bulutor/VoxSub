const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('voxsub', {
  pickVideo: () => ipcRenderer.invoke('dialog:pickVideo'),
  pickOutput: () => ipcRenderer.invoke('dialog:pickOutput'),
  pickOutputDir: () => ipcRenderer.invoke('dialog:pickOutputDir'),
  addJob: (opts) => ipcRenderer.invoke('job:add', opts),
  cancelJob: (id) => ipcRenderer.invoke('job:cancel', id),
  removeJob: (id) => ipcRenderer.invoke('job:remove', id),
  getTranslation: (id) => ipcRenderer.invoke('job:translation:get', id),
  saveTranslation: (id, draft) => ipcRenderer.invoke('job:translation:save', {
    id,
    ...(Array.isArray(draft) ? { cues: draft } : (draft || {})),
  }),
  exportJob: (id, opts) => ipcRenderer.invoke('job:export', { id, ...(opts || {}) }),
  prepareReview: (id) => ipcRenderer.invoke('job:review:prepare', { id }),
  pickReviewFile: (id) => ipcRenderer.invoke('job:review:pick', { id }),
  inspectReviewText: (id, text) => ipcRenderer.invoke('job:review:inspectText', { id, text }),
  applyReview: (id, cueIds) => ipcRenderer.invoke('job:review:apply', { id, cueIds }),
  saveGlossary: (id, glossary) => ipcRenderer.invoke('job:glossary:save', { id, glossary }),
  copyText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  retryJob: (id) => ipcRenderer.invoke('job:retry', id),
  detectLanguage: (payload) => ipcRenderer.invoke('job:detectLanguage', payload),
  listJobs: () => ipcRenderer.invoke('job:list'),
  listModels: () => ipcRenderer.invoke('models:list'),
  getModelStatus: () => ipcRenderer.invoke('models:status'),
  warmModels: (opts) => ipcRenderer.invoke('models:warm', opts),
  unloadModels: (opts) => ipcRenderer.invoke('models:unload', opts),
  getOllamaStatus: () => ipcRenderer.invoke('ollama:status'),
  ensureOllama: () => ipcRenderer.invoke('ollama:ensure'),
  openOllamaDownload: () => ipcRenderer.invoke('ollama:openDownload'),
  listAsrModels: () => ipcRenderer.invoke('asr:list'),
  getAsrStatus: () => ipcRenderer.invoke('asr:status'),
  loadAsr: (opts) => ipcRenderer.invoke('asr:load', opts),
  releaseAsr: () => ipcRenderer.invoke('asr:release'),
  downloadAsrModel: (id) => ipcRenderer.invoke('asr:download', id),
  openPath: (target) => ipcRenderer.invoke('job:open', target),
  reveal: (target) => ipcRenderer.invoke('job:reveal', target),
  readText: (target) => ipcRenderer.invoke('job:readText', target),
  getVideoThumbnails: (payload) => ipcRenderer.invoke('video:thumbnails', payload),
  mediaUrl: (target) => `voxsub-file://local/?path=${encodeURIComponent(target)}`,
  getInfo: () => ipcRenderer.invoke('app:info'),
  setOutputDir: (target) => ipcRenderer.invoke('settings:setOutputDir', target),
  resetOutputDir: () => ipcRenderer.invoke('settings:resetOutputDir'),
  getSetupPlan: () => ipcRenderer.invoke('setup:plan'),
  runSetup: (payload) => ipcRenderer.invoke('setup:run', payload),
  onSetupProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('setup:progress', listener);
    return () => ipcRenderer.removeListener('setup:progress', listener);
  },
  onJobUpdate: (callback) => {
    const listener = (_event, job) => callback(job);
    ipcRenderer.on('job:update', listener);
    return () => ipcRenderer.removeListener('job:update', listener);
  },
  onOllamaProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('ollama:progress', listener);
    return () => ipcRenderer.removeListener('ollama:progress', listener);
  },
  onBeforeClose: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('app:before-close', listener);
    return () => ipcRenderer.removeListener('app:before-close', listener);
  },
  respondClose: (ok) => ipcRenderer.invoke('app:close-response', Boolean(ok)),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});
