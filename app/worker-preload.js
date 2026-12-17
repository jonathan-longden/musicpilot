// Bridge for the hidden worker window (ui/worker.html). Only these calls are exposed.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('worker', {
  onJob: (fn) => ipcRenderer.on('worker:job', (_e, job) => fn(job)),
  done: (id, result, error) => ipcRenderer.send('worker:done', { id, result, error }),
  progress: (id, p) => ipcRenderer.send('worker:progress', { id, p }),
  frames: (stream, list) => ipcRenderer.invoke('worker:frames', stream, list),
  ready: () => ipcRenderer.send('worker:ready'),
});
