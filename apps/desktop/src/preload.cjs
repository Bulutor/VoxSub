const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('voxsub', {
  pickVideo: () => ipcRenderer.invoke('dialog:pickVideo'),
  pickOutput: () => ipcRenderer.invoke('dialog:pickOutput'),
  addJob: (opts) => ipcRenderer.invoke('job:add', opts),
  cancelJob: (id) => ipcRenderer.invoke('job:cancel', id),
  removeJob: (id) => ipcRenderer.invoke('job:remove', id),
  getTranslation: (id) => ipcRenderer.invoke('job:translation:get', id),
  saveTranslation: (id, cues) => ipcRenderer.invoke('job:translation:save', { id, cues }),
  exportJob: (id, opts) => ipcRenderer.invoke('job:export', { id, ...(opts || {}) }),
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
  mediaUrl: (target) => `voxsub-file://local/?path=${encodeURIComponent(target)}`,
  getInfo: () => ipcRenderer.invoke('app:info'),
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
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});
