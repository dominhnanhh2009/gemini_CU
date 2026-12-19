const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

// Channel names duplicated as literals so sandboxed CJS preload has zero external runtime imports
const CH = {
  getInit: 'cu:get-init',
  refreshModels: 'cu:refresh-models',
  refreshMonitors: 'cu:refresh-monitors',
  start: 'cu:start',
  pause: 'cu:pause',
  resume: 'cu:resume',
  stop: 'cu:stop',
  confirm: 'cu:confirm',
  setOverlayVisible: 'cu:set-overlay-visible',
  selectMonitor: 'cu:select-monitor',
  moveOverlay: 'cu:move-overlay',
  stateChanged: 'cu:state-changed',
  activity: 'cu:activity',
  preview: 'cu:preview',
  monitorsUpdated: 'cu:monitors-updated',
  markerShow: 'cu:marker-show',
  markerClear: 'cu:marker-clear'
} as const;

function subscribe<T>(channel: string, handler: (payload: T) => void): () => void {
  const listener = (_event: unknown, payload: T) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const cuApi = {
  getInit: () => ipcRenderer.invoke(CH.getInit),
  refreshModels: () => ipcRenderer.invoke(CH.refreshModels),
  refreshMonitors: () => ipcRenderer.invoke(CH.refreshMonitors),
  start: (payload: unknown) => ipcRenderer.invoke(CH.start, payload),
  pause: () => ipcRenderer.invoke(CH.pause),
  resume: () => ipcRenderer.invoke(CH.resume),
  stop: (source: 'main' | 'overlay', reason?: string) => ipcRenderer.invoke(CH.stop, { source, reason }),
  confirm: (approved: boolean, userMessage?: string) => ipcRenderer.invoke(CH.confirm, { approved, userMessage }),
  setOverlayVisible: (visible: boolean) => ipcRenderer.invoke(CH.setOverlayVisible, { visible }),
  selectMonitor: (monitorId: string) => ipcRenderer.invoke(CH.selectMonitor, { monitorId }),
  moveOverlay: (dx: number, dy: number) => ipcRenderer.invoke(CH.moveOverlay, { dx, dy }),
  onStateChanged: (cb: (snapshot: unknown) => void) => subscribe(CH.stateChanged, cb),
  onActivity: (cb: (event: unknown) => void) => subscribe(CH.activity, cb),
  onPreview: (cb: (preview: unknown) => void) => subscribe(CH.preview, cb),
  onMonitorsUpdated: (cb: (monitors: unknown) => void) => subscribe(CH.monitorsUpdated, cb),
  onMarkerShow: (cb: (payload: unknown) => void) => subscribe(CH.markerShow, cb),
  onMarkerClear: (cb: () => void) => subscribe(CH.markerClear, cb)
};

contextBridge.exposeInMainWorld('cuApi', cuApi);
