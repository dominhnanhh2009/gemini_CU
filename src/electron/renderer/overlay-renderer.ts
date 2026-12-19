import type { AgentSnapshotView } from './api.js';

const dragHandle = document.getElementById('dragHandle') as HTMLDivElement;
const ovState = document.getElementById('ovState') as HTMLSpanElement;
const ovStep = document.getElementById('ovStep') as HTMLSpanElement;
const ovAction = document.getElementById('ovAction') as HTMLSpanElement;
const ovElapsed = document.getElementById('ovElapsed') as HTMLSpanElement;
const ovPauseBtn = document.getElementById('ovPauseBtn') as HTMLButtonElement;
const ovStopBtn = document.getElementById('ovStopBtn') as HTMLButtonElement;

let snapshot: AgentSnapshotView | null = null;
let ticker: number | null = null;
let runStartEpoch: number | null = null;

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function isIdle(state: AgentSnapshotView['state']): boolean {
  return state === 'IDLE' || state === 'STOPPED' || state === 'DONE' || state === 'ERROR';
}

function render(snap: AgentSnapshotView): void {
  snapshot = snap;
  const idle = isIdle(snap.state);

  const isDryRunRunning = snap.state === 'RUNNING' && snap.dryRun;
  ovState.textContent =
    snap.state === 'AWAITING_CONFIRMATION'
      ? 'CONFIRM'
      : isDryRunRunning
        ? 'DRY-RUN'
        : snap.state;
  ovState.className = 'ov-badge';
  if (isDryRunRunning) ovState.classList.add('ov-dryrun');
  else if (snap.state === 'RUNNING') ovState.classList.add('ov-running');
  else if (snap.state === 'PAUSED' || snap.state === 'AWAITING_CONFIRMATION') ovState.classList.add('ov-paused');
  else if (snap.state === 'STOPPING' || snap.state === 'STOPPED' || snap.state === 'ERROR') ovState.classList.add('ov-stopped');
  else if (snap.state === 'DONE') ovState.classList.add('ov-done');
  else ovState.classList.add('ov-idle');

  ovStep.textContent = `${snap.step}/${snap.maxSteps}`;
  ovElapsed.textContent = formatElapsed(snap.elapsedMs);

  const baseText =
    snap.lastActionSummary ??
    snap.lastStatusText ??
    snap.stopReason ??
    (snap.hotkeyRegistered ? 'Ready (Ctrl+Shift+F12)' : 'Hotkey failed');
  const shortText = snap.dryRun && !idle ? `[DRY-RUN] ${baseText}` : baseText;
  ovAction.textContent = shortText;
  ovAction.title = snap.dryRun && !idle ? `[DRY-RUN — zero OS input] ${baseText}` : baseText;

  dragHandle.classList.toggle('locked', !idle);

  if (snap.state === 'PAUSED') {
    ovPauseBtn.textContent = 'Resume';
    ovPauseBtn.disabled = false;
  } else if (snap.state === 'RUNNING') {
    ovPauseBtn.textContent = 'Pause';
    ovPauseBtn.disabled = false;
  } else {
    ovPauseBtn.textContent = 'Pause';
    ovPauseBtn.disabled = true;
  }

  // STOP is ALWAYS clickable while active (and safe/idempotent anytime)
  ovStopBtn.disabled = idle;

  if (!idle) {
    runStartEpoch = Date.now() - snap.elapsedMs;
    if (ticker === null) {
      ticker = window.setInterval(() => {
        if (runStartEpoch !== null) {
          ovElapsed.textContent = formatElapsed(Date.now() - runStartEpoch);
        }
      }, 500);
    }
  } else {
    runStartEpoch = null;
    if (ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
  }
}

ovStopBtn.addEventListener('click', () => {
  void window.cuApi.stop('overlay', 'Stopped from overlay STOP button');
});

ovPauseBtn.addEventListener('click', () => {
  if (!snapshot) return;
  if (snapshot.state === 'PAUSED') {
    void window.cuApi.resume();
  } else {
    void window.cuApi.pause();
  }
});

// Reposition strip while idle via pointer deltas (never steals focus)
let dragging = false;
let lastScreenX = 0;
let lastScreenY = 0;

dragHandle.addEventListener('pointerdown', (e) => {
  if (!snapshot || !isIdle(snapshot.state)) return;
  dragging = true;
  lastScreenX = e.screenX;
  lastScreenY = e.screenY;
  dragHandle.setPointerCapture(e.pointerId);
});

dragHandle.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = Math.round(e.screenX - lastScreenX);
  const dy = Math.round(e.screenY - lastScreenY);
  if (dx !== 0 || dy !== 0) {
    lastScreenX = e.screenX;
    lastScreenY = e.screenY;
    void window.cuApi.moveOverlay(dx, dy);
  }
});

const stopDrag = () => {
  dragging = false;
};
dragHandle.addEventListener('pointerup', stopDrag);
dragHandle.addEventListener('pointercancel', stopDrag);

window.cuApi.onStateChanged(render);

void window.cuApi.getInit().then((init) => {
  render(init.snapshot);
});
