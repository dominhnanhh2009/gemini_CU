import type {
  ActivityEventView,
  AgentSnapshotView,
  MonitorView,
  StepPreviewView
} from './api.js';

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
};

const appTitle = el<HTMLHeadingElement>('appTitle');
const connectionBadge = el<HTMLSpanElement>('connectionBadge');
const stateBadge = el<HTMLSpanElement>('stateBadge');
const hotkeyBanner = el<HTMLDivElement>('hotkeyBanner');
const hotkeyLabel = el<HTMLElement>('hotkeyLabel');
const hotkeyStatus = el<HTMLSpanElement>('hotkeyStatus');

const taskInput = el<HTMLTextAreaElement>('taskInput');
const modelSelect = el<HTMLSelectElement>('modelSelect');
const monitorSelect = el<HTMLSelectElement>('monitorSelect');
const refreshModelsBtn = el<HTMLButtonElement>('refreshModelsBtn');
const refreshMonitorsBtn = el<HTMLButtonElement>('refreshMonitorsBtn');

const startBtn = el<HTMLButtonElement>('startBtn');
const pauseResumeBtn = el<HTMLButtonElement>('pauseResumeBtn');
const stopBtn = el<HTMLButtonElement>('stopBtn');
const dryRunToggle = el<HTMLInputElement>('dryRunToggle');

const confirmPanel = el<HTMLElement>('confirmPanel');
const confirmTitle = el<HTMLElement>('confirmTitle');
const confirmMessage = el<HTMLParagraphElement>('confirmMessage');
const confirmReasons = el<HTMLUListElement>('confirmReasons');
const confirmReplyInput = el<HTMLInputElement>('confirmReplyInput');
const approveBtn = el<HTMLButtonElement>('approveBtn');
const rejectBtn = el<HTMLButtonElement>('rejectBtn');

const meshEnabledInput = el<HTMLInputElement>('meshEnabledInput');
const meshCellSizeInput = el<HTMLSelectElement>('meshCellSizeInput');
const imageMaxLongEdgeInput = el<HTMLSelectElement>('imageMaxLongEdgeInput');
const historyImageCountInput = el<HTMLSelectElement>('historyImageCountInput');
const confirmationLevelInput = el<HTMLSelectElement>('confirmationLevelInput');
const requestIntervalInput = el<HTMLInputElement>('requestIntervalInput');
const maxStepsInput = el<HTMLInputElement>('maxStepsInput');
const maxRuntimeInput = el<HTMLInputElement>('maxRuntimeInput');
const overlayVisibleInput = el<HTMLInputElement>('overlayVisibleInput');
const minimizeMainInput = el<HTMLInputElement>('minimizeMainInput');
const showMarkerInput = el<HTMLInputElement>('showMarkerInput');
const clipboardPasteInput = el<HTMLInputElement>('clipboardPasteInput');
const saveScreenshotsInput = el<HTMLInputElement>('saveScreenshotsInput');

const metricStep = el<HTMLSpanElement>('metricStep');
const metricElapsed = el<HTMLSpanElement>('metricElapsed');
const metricLatency = el<HTMLSpanElement>('metricLatency');
const metricTokens = el<HTMLSpanElement>('metricTokens');
const lastActionText = el<HTMLSpanElement>('lastActionText');
const lastErrorText = el<HTMLSpanElement>('lastErrorText');

const activityLog = el<HTMLDivElement>('activityLog');
const clearLogBtn = el<HTMLButtonElement>('clearLogBtn');
const showPreviewToggle = el<HTMLInputElement>('showPreviewToggle');
const previewContainer = el<HTMLDivElement>('previewContainer');
const previewCanvas = el<HTMLCanvasElement>('previewCanvas');
const previewCaption = el<HTMLDivElement>('previewCaption');

let currentSnapshot: AgentSnapshotView | null = null;
let hasApiKey = false;
let elapsedTimer: number | null = null;
let localRunStartEpoch: number | null = null;

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function appendLog(event: ActivityEventView): void {
  const row = document.createElement('div');
  row.className = `log-entry log-level-${event.level}`;

  const timeSpan = document.createElement('span');
  timeSpan.className = 'log-time';
  const dt = new Date(event.timestamp);
  timeSpan.textContent = Number.isNaN(dt.getTime())
    ? ''
    : dt.toLocaleTimeString([], { hour12: false });

  const msgSpan = document.createElement('span');
  msgSpan.textContent = event.step > 0 ? `[#${event.step}] ${event.message}` : event.message;

  row.append(timeSpan, msgSpan);
  activityLog.appendChild(row);

  while (activityLog.children.length > 200) {
    activityLog.removeChild(activityLog.firstChild!);
  }
  activityLog.scrollTop = activityLog.scrollHeight;
}

function renderConnection(status: 'connected' | 'missing_key' | 'error', message: string): void {
  connectionBadge.title = message;
  connectionBadge.className = 'badge';
  if (status === 'connected') {
    connectionBadge.classList.add('badge-ok');
    connectionBadge.textContent = 'API Connected';
  } else if (status === 'missing_key') {
    connectionBadge.classList.add('badge-warn');
    connectionBadge.textContent = 'API Key Missing';
  } else {
    connectionBadge.classList.add('badge-error');
    connectionBadge.textContent = 'API Error';
  }
}

function populateModels(models: string[], preferred: string): void {
  modelSelect.innerHTML = '';
  const list = models.length > 0 ? models : [preferred];
  for (const id of list) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = id;
    if (id === preferred) opt.selected = true;
    modelSelect.appendChild(opt);
  }
}

function populateMonitors(list: MonitorView[], selectedId: string | null): void {
  monitorSelect.innerHTML = '';
  for (const mon of list) {
    const opt = document.createElement('option');
    opt.value = mon.id;
    opt.textContent = mon.name;
    if (mon.id === selectedId) opt.selected = true;
    monitorSelect.appendChild(opt);
  }
}

function isActiveState(state: AgentSnapshotView['state']): boolean {
  return state === 'RUNNING' || state === 'PAUSED' || state === 'AWAITING_CONFIRMATION' || state === 'STOPPING';
}

function updateStateBadge(state: AgentSnapshotView['state'], dryRun: boolean): void {
  const isDryRunRunning = state === 'RUNNING' && dryRun;
  stateBadge.textContent = isDryRunRunning ? 'RUNNING (DRY-RUN)' : state;
  stateBadge.className = 'badge';
  switch (state) {
    case 'RUNNING':
      stateBadge.classList.add(isDryRunRunning ? 'badge-dryrun' : 'badge-running');
      break;
    case 'PAUSED':
    case 'AWAITING_CONFIRMATION':
      stateBadge.classList.add('badge-paused');
      break;
    case 'STOPPING':
    case 'STOPPED':
    case 'ERROR':
      stateBadge.classList.add('badge-stopped');
      break;
    case 'DONE':
      stateBadge.classList.add('badge-ok');
      break;
    default:
      stateBadge.classList.add('badge-idle');
      break;
  }
}

function updateHotkeyBanner(registered: boolean, error?: string): void {
  hotkeyBanner.classList.toggle('hotkey-failed', !registered);
  if (registered) {
    hotkeyStatus.textContent = 'Registered & Active';
  } else {
    hotkeyStatus.textContent = error || 'Registration FAILED — Start disabled';
  }
}

function renderSnapshot(snap: AgentSnapshotView): void {
  currentSnapshot = snap;
  updateStateBadge(snap.state, snap.dryRun);
  updateHotkeyBanner(snap.hotkeyRegistered);

  const active = isActiveState(snap.state);
  const canStartNow = snap.canStart && hasApiKey && taskInput.value.trim().length > 0;

  startBtn.disabled = !canStartNow;
  stopBtn.disabled = !active;

  if (snap.state === 'PAUSED') {
    pauseResumeBtn.textContent = 'Resume';
    pauseResumeBtn.disabled = false;
  } else if (snap.state === 'RUNNING') {
    pauseResumeBtn.textContent = 'Pause';
    pauseResumeBtn.disabled = false;
  } else {
    pauseResumeBtn.textContent = 'Pause';
    pauseResumeBtn.disabled = true;
  }

  // Lock session-level inputs while running
  taskInput.disabled = active;
  modelSelect.disabled = active;
  monitorSelect.disabled = active;
  refreshModelsBtn.disabled = active;
  refreshMonitorsBtn.disabled = active;
  dryRunToggle.disabled = active;

  metricStep.textContent = `${snap.step} / ${snap.maxSteps}`;
  metricElapsed.textContent = formatDuration(snap.elapsedMs);
  metricLatency.textContent = snap.lastLatencyMs !== null ? `${snap.lastLatencyMs} ms` : '—';
  metricTokens.textContent = `${snap.totalTokens.totalTokens.toLocaleString()}`;
  lastActionText.textContent = snap.lastActionSummary
    ? snap.dryRun
      ? `${snap.lastActionSummary} [DRY-RUN]`
      : snap.lastActionSummary
    : '—';

  if (snap.lastError) {
    lastErrorText.textContent = snap.lastError;
    lastErrorText.style.color = '#fca5a5';
  } else if (snap.stopReason) {
    lastErrorText.textContent =
      snap.lastStopLatencyMs !== null
        ? `${snap.stopReason} (stop: ${snap.lastStopLatencyMs} ms)`
        : snap.stopReason;
    lastErrorText.style.color = '#fde68a';
  } else if (snap.lastStatusText) {
    lastErrorText.textContent = snap.dryRun
      ? `[DRY-RUN — zero OS input] ${snap.lastStatusText}`
      : snap.lastStatusText;
    lastErrorText.style.color = snap.dryRun ? '#ddd6fe' : '#e2e8f0';
  } else if (snap.state === 'RUNNING' && snap.dryRun) {
    lastErrorText.textContent = 'DRY-RUN active (zero OS input — uncheck Dry-run for live control)';
    lastErrorText.style.color = '#ddd6fe';
  } else {
    lastErrorText.textContent = '—';
    lastErrorText.style.color = '#94a3b8';
  }

  // Manage live elapsed ticker
  if (active) {
    localRunStartEpoch = Date.now() - snap.elapsedMs;
    if (elapsedTimer === null) {
      elapsedTimer = window.setInterval(() => {
        if (localRunStartEpoch !== null) {
          metricElapsed.textContent = formatDuration(Date.now() - localRunStartEpoch);
        }
      }, 500);
    }
  } else {
    localRunStartEpoch = null;
    if (elapsedTimer !== null) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  // Confirmation UI
  if (snap.state === 'AWAITING_CONFIRMATION' && snap.pendingConfirmation) {
    const c = snap.pendingConfirmation;
    approveBtn.disabled = false;
    rejectBtn.disabled = false;
    confirmPanel.classList.remove('hidden');
    confirmTitle.textContent =
      c.kind === 'ask_user' ? 'Agent Requests Input' : 'Sensitive Action Confirmation';
    confirmMessage.textContent = c.message;
    confirmReasons.innerHTML = '';
    for (const r of c.reasons) {
      const li = document.createElement('li');
      li.textContent = r;
      confirmReasons.appendChild(li);
    }
    approveBtn.focus();
  } else {
    confirmPanel.classList.add('hidden');
    confirmReplyInput.value = '';
  }
}

function renderPreview(preview: StepPreviewView): void {
  if (!showPreviewToggle.checked) return;

  const img = new Image();
  img.onload = () => {
    const ctx = previewCanvas.getContext('2d');
    if (!ctx) return;

    const targetW = 320;
    const targetH = Math.max(120, Math.round((img.height / img.width) * targetW));
    previewCanvas.width = targetW;
    previewCanvas.height = targetH;
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const pts = preview.mappedPoints ?? [];
    if (pts.length > 0) {
      const sx = targetW / preview.width;
      const sy = targetH / preview.height;

      ctx.strokeStyle = '#ef4444';
      ctx.fillStyle = '#ef4444';
      ctx.lineWidth = 2;

      if (pts.length >= 2) {
        const p0 = pts[0]!.imagePixel;
        const p1 = pts[1]!.imagePixel;
        ctx.beginPath();
        ctx.moveTo(p0.x * sx, p0.y * sy);
        ctx.lineTo(p1.x * sx, p1.y * sy);
        ctx.stroke();
      }

      for (const mp of pts) {
        const cx = mp.imagePixel.x * sx;
        const cy = mp.imagePixel.y * sy;
        ctx.beginPath();
        ctx.arc(cx, cy, 6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    previewCaption.textContent = `Step ${preview.step}: ${preview.actionSummary}`;
  };
  img.src = `data:image/png;base64,${preview.imageBase64}`;
}

async function init(): Promise<void> {
  const data = await window.cuApi.getInit();
  appTitle.textContent = data.appName;
  hasApiKey = data.hasApiKey;
  hotkeyLabel.textContent = data.hotkeyLabel;

  renderConnection(data.connectionStatus, data.connectionMessage);
  populateModels(data.availableModels, data.defaultModel);
  populateMonitors(data.monitors, data.selectedMonitorId);
  updateHotkeyBanner(data.hotkeyRegistered, data.hotkeyError);

  dryRunToggle.checked = data.defaults.dryRun;
  meshEnabledInput.checked = data.defaults.meshEnabled;
  meshCellSizeInput.value = String(data.defaults.meshCellSize);
  imageMaxLongEdgeInput.value = String(data.defaults.maxImageLongEdge);
  historyImageCountInput.value = String(data.defaults.historyImageCount);
  confirmationLevelInput.value = data.defaults.confirmationLevel;
  requestIntervalInput.value = String(Math.round(data.defaults.requestIntervalMs / 1000));
  maxStepsInput.value = String(data.defaults.maxSteps);
  maxRuntimeInput.value = String(Math.round(data.defaults.maxRuntimeMs / 60_000));
  overlayVisibleInput.checked = data.defaults.overlayVisible;
  minimizeMainInput.checked = data.defaults.minimizeMainOnRun;
  showMarkerInput.checked = data.defaults.showTargetMarker;
  clipboardPasteInput.checked = data.defaults.allowClipboardPaste;
  saveScreenshotsInput.checked = data.defaults.saveScreenshots;

  renderSnapshot(data.snapshot);
  appendLog({
    timestamp: new Date().toISOString(),
    sessionId: null,
    step: 0,
    level: data.hasApiKey ? 'info' : 'warn',
    message: data.connectionMessage
  });
}

taskInput.addEventListener('input', () => {
  if (currentSnapshot) renderSnapshot(currentSnapshot);
});

startBtn.addEventListener('click', async () => {
  const payload = {
    task: taskInput.value.trim(),
    model: modelSelect.value,
    monitorId: monitorSelect.value,
    dryRun: dryRunToggle.checked,
    meshEnabled: meshEnabledInput.checked,
    meshCellSize: Number(meshCellSizeInput.value) || 25,
    maxImageLongEdge: Number(imageMaxLongEdgeInput.value) || 0,
    historyImageCount: Number.isInteger(Number(historyImageCountInput.value))
      ? Number(historyImageCountInput.value)
      : 3,
    requestIntervalMs: Math.max(1, Number(requestIntervalInput.value) || 10) * 1000,
    maxSteps: Math.max(1, Number(maxStepsInput.value) || 30),
    maxRuntimeMs: Math.max(1, Number(maxRuntimeInput.value) || 10) * 60_000,
    overlayVisible: overlayVisibleInput.checked,
    minimizeMainOnRun: minimizeMainInput.checked,
    showTargetMarker: showMarkerInput.checked,
    allowClipboardPaste: clipboardPasteInput.checked,
    confirmationLevel: confirmationLevelInput.value,
    saveScreenshots: saveScreenshotsInput.checked
  };

  const res = await window.cuApi.start(payload);
  if (!res.ok && res.error) {
    appendLog({
      timestamp: new Date().toISOString(),
      sessionId: null,
      step: 0,
      level: 'error',
      message: res.error
    });
  }
});

pauseResumeBtn.addEventListener('click', async () => {
  if (!currentSnapshot) return;
  if (currentSnapshot.state === 'PAUSED') {
    await window.cuApi.resume();
  } else {
    await window.cuApi.pause();
  }
});

stopBtn.addEventListener('click', async () => {
  await window.cuApi.stop('main', 'Stopped from main window STOP button');
});

approveBtn.addEventListener('click', async () => {
  approveBtn.disabled = true;
  rejectBtn.disabled = true;
  try {
    await window.cuApi.confirm(true, confirmReplyInput.value.trim() || undefined);
  } finally {
    if (currentSnapshot?.state === 'AWAITING_CONFIRMATION') {
      approveBtn.disabled = false;
      rejectBtn.disabled = false;
    }
  }
});

rejectBtn.addEventListener('click', async () => {
  approveBtn.disabled = true;
  rejectBtn.disabled = true;
  try {
    await window.cuApi.confirm(false, confirmReplyInput.value.trim() || undefined);
  } finally {
    if (currentSnapshot?.state === 'AWAITING_CONFIRMATION') {
      approveBtn.disabled = false;
      rejectBtn.disabled = false;
    }
  }
});

overlayVisibleInput.addEventListener('change', async () => {
  await window.cuApi.setOverlayVisible(overlayVisibleInput.checked);
});

monitorSelect.addEventListener('change', async () => {
  if (monitorSelect.value) {
    await window.cuApi.selectMonitor(monitorSelect.value);
  }
});

refreshModelsBtn.addEventListener('click', async () => {
  refreshModelsBtn.disabled = true;
  try {
    const res = await window.cuApi.refreshModels();
    renderConnection(res.connectionStatus, res.connectionMessage);
    populateModels(res.models, modelSelect.value || res.models[0] || 'gemini-3.1-flash-lite');
    appendLog({
      timestamp: new Date().toISOString(),
      sessionId: null,
      step: 0,
      level: res.connectionStatus === 'connected' ? 'info' : 'warn',
      message: res.connectionMessage
    });
  } finally {
    if (!currentSnapshot || !isActiveState(currentSnapshot.state)) {
      refreshModelsBtn.disabled = false;
    }
  }
});

refreshMonitorsBtn.addEventListener('click', async () => {
  const res = await window.cuApi.refreshMonitors();
  if (res.ok) {
    populateMonitors(res.monitors, res.selectedMonitorId);
    appendLog({
      timestamp: new Date().toISOString(),
      sessionId: null,
      step: 0,
      level: 'info',
      message: `Detected ${res.monitors.length} monitor(s).`
    });
  } else if (res.error) {
    appendLog({
      timestamp: new Date().toISOString(),
      sessionId: null,
      step: 0,
      level: 'error',
      message: res.error
    });
  }
});

showPreviewToggle.addEventListener('change', () => {
  previewContainer.classList.toggle('hidden', !showPreviewToggle.checked);
});

clearLogBtn.addEventListener('click', () => {
  activityLog.innerHTML = '';
});

window.cuApi.onStateChanged(renderSnapshot);
window.cuApi.onActivity(appendLog);
window.cuApi.onPreview(renderPreview);
window.cuApi.onMonitorsUpdated((list) => {
  populateMonitors(list, monitorSelect.value || list[0]?.id || null);
});

void init();
