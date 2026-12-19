import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, globalShortcut, ipcMain, screen, type Display } from 'electron';
import {
  AgentController,
  DEFAULT_AGENT_SETTINGS,
  EMERGENCY_SHORTCUT_LABEL,
  EmergencyHotkeyManager,
  GeminiAgentClient,
  listAvailableGeminiModels,
  redactSecretsInString,
  SessionLogger,
  type ActivityEvent,
  type AgentModelClient,
  type AgentModelRequest,
  type AgentModelResult,
  type AgentSnapshot,
  type StepPreviewEvent
} from '../agent/index.js';
import {
  captureMonitor,
  DesktopActionExecutor,
  detectInputCoordinateSpace,
  listScreenshotDisplays,
  matchDisplays,
  NutWorkerClient,
  type ElectronDisplayLike,
  type InputCoordinateSpace,
  type MonitorInfo,
  type Rect
} from '../desktop/index.js';
import { loadEnvFileIfPresent } from '../vision/gemini.js';
import {
  ConfirmationResponsePayloadSchema,
  IPC_CHANNELS,
  OverlayMoveDeltaPayloadSchema,
  OverlayVisibilityPayloadSchema,
  SelectMonitorPayloadSchema,
  StartSessionPayloadSchema,
  StopRequestPayloadSchema,
  type InitPayload,
  type IpcActionResult,
  type MarkerDrawPayload
} from './ipc-schemas.js';

const APP_NAME = 'Gemini Computer Use';
const OVERLAY_WIDTH = 470;
const OVERLAY_HEIGHT = 54;
const CAPTURE_HIDE_SETTLE_MS = 45;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
const RENDERER_DIR = path.join(__dirname, 'renderer');

/**
 * Dynamic delegating model client so the user can pick any verified available model per session
 * without recreating AgentController. API key stays strictly in the main process environment.
 */
class SwitchableGeminiModelClient implements AgentModelClient {
  private activeClient: GeminiAgentClient | null = null;
  private activeModelId: string;

  constructor(initialModel: string) {
    this.activeModelId = initialModel;
  }

  public get model(): string {
    return this.activeModelId;
  }

  public selectModel(modelId: string): void {
    if (this.activeModelId !== modelId) {
      this.activeModelId = modelId;
      this.activeClient = null;
    }
  }

  public async nextAction(req: AgentModelRequest): Promise<AgentModelResult> {
    if (!this.activeClient) {
      this.activeClient = new GeminiAgentClient({ model: this.activeModelId });
    }
    return this.activeClient.nextAction(req);
  }
}

let mainWin: BrowserWindow | null = null;
let overlayWin: BrowserWindow | null = null;
let markerWin: BrowserWindow | null = null;

let hotkeyManager: EmergencyHotkeyManager | null = null;
let workerClient: NutWorkerClient | null = null;
let executor: DesktopActionExecutor | null = null;
let controller: AgentController | null = null;
let modelProxy: SwitchableGeminiModelClient | null = null;

let availableModels: string[] = [];
let connectionStatus: 'connected' | 'missing_key' | 'error' = 'missing_key';
let connectionMessage = 'API key not configured.';
let monitors: MonitorInfo[] = [];
let selectedMonitorId: string | null = null;
let verifiedInputSpace: InputCoordinateSpace = 'physical';

let overlayDesiredVisible = true;
let minimizeMainOnRun = true;
let showTargetMarker = true;
let wasMainMinimizedByAgent = false;
let mainJustMinimized = false;
let overlayHiddenForCapture = false;
let markerHideTimer: NodeJS.Timeout | null = null;
let isQuitting = false;
let confirmInFlight = false;
let lastPreviewStep = 0;
let sessionLogger: SessionLogger | null = null;
let initialDiscoveryPromise: Promise<void> = Promise.resolve();

function hasGeminiApiKey(): boolean {
  return Boolean((process.env.GEMINI_API_KEY ?? '').trim());
}

function getDefaultModelId(): string {
  const envModel = (process.env.GEMINI_MODEL ?? '').trim();
  if (envModel) return envModel;
  if (availableModels.includes('gemini-3.1-flash-lite')) return 'gemini-3.1-flash-lite';
  return availableModels[0] ?? 'gemini-3.1-flash-lite';
}

function getSelectedMonitor(): MonitorInfo | null {
  if (selectedMonitorId) {
    const found = monitors.find((m) => m.id === selectedMonitorId);
    if (found) return found;
  }
  return monitors.find((m) => m.isPrimary) ?? monitors[0] ?? null;
}

function electronDisplayToLike(d: Display): ElectronDisplayLike {
  return {
    id: d.id,
    label: d.label,
    bounds: { ...d.bounds },
    workArea: { ...d.workArea },
    scaleFactor: d.scaleFactor,
    internal: d.internal
  };
}

function toInputRect(logicalRect: Rect, monitor: MonitorInfo, space: InputCoordinateSpace): Rect {
  if (space === 'logical') {
    return { ...logicalRect };
  }
  const sf = monitor.scaleFactor;
  return {
    x: Math.round(logicalRect.x * sf),
    y: Math.round(logicalRect.y * sf),
    width: Math.round(logicalRect.width * sf),
    height: Math.round(logicalRect.height * sf)
  };
}

function broadcast(channel: string, payload?: unknown): void {
  for (const win of [mainWin, overlayWin]) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function hardenWebContents(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
    }
  });
}

async function refreshMonitorsList(): Promise<MonitorInfo[]> {
  const ed = screen.getAllDisplays().map(electronDisplayToLike);
  const primary = screen.getPrimaryDisplay();
  const sd = await listScreenshotDisplays();
  const matched = matchDisplays(ed, sd, primary.id);

  if (!matched.ok) {
    throw new Error(matched.error);
  }

  monitors = matched.monitors;
  if (!selectedMonitorId || !monitors.some((m) => m.id === selectedMonitorId)) {
    selectedMonitorId = (monitors.find((m) => m.isPrimary) ?? monitors[0])?.id ?? null;
  }

  // Verify input coordinate space against worker screen size when worker is running
  if (workerClient) {
    try {
      await workerClient.start();
      const size = await workerClient.getScreenSize();
      const primaryMon = monitors.find((m) => m.isPrimary) ?? monitors[0];
      if (primaryMon) {
        const space = detectInputCoordinateSpace(primaryMon, size.width, size.height);
        if (space) {
          verifiedInputSpace = space;
        }
      }
    } catch {
      // Keep previous verified space; Start will fail closed if worker cannot start
    }
  }

  broadcast(IPC_CHANNELS.monitorsUpdated, monitors);
  positionOverlayOnSelectedMonitor();
  positionMarkerOnSelectedMonitor();
  return monitors;
}

async function refreshModelsList(): Promise<{
  models: string[];
  connectionStatus: 'connected' | 'missing_key' | 'error';
  connectionMessage: string;
}> {
  if (!hasGeminiApiKey()) {
    availableModels = [];
    connectionStatus = 'missing_key';
    connectionMessage = 'Missing GEMINI_API_KEY in environment or .env.';
    return { models: availableModels, connectionStatus, connectionMessage };
  }

  try {
    const listed = await listAvailableGeminiModels();
    availableModels = listed;
    connectionStatus = 'connected';
    connectionMessage = `Connected (${listed.length} verified Gemini models available).`;
  } catch (err) {
    connectionStatus = 'error';
    connectionMessage = redactSecretsInString(
      `Model lookup failed: ${err instanceof Error ? err.message : String(err)}`
    );
    const fallback = (process.env.GEMINI_MODEL ?? '').trim();
    if (fallback && !availableModels.includes(fallback)) {
      availableModels = [fallback];
    }
  }

  return { models: availableModels, connectionStatus, connectionMessage };
}

function positionOverlayOnSelectedMonitor(): void {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  const mon = getSelectedMonitor();
  if (!mon) return;

  const x = mon.bounds.x + Math.round((mon.bounds.width - OVERLAY_WIDTH) / 2);
  const y = mon.bounds.y + 12;
  overlayWin.setBounds({ x, y, width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT }, false);
}

function positionMarkerOnSelectedMonitor(): void {
  if (!markerWin || markerWin.isDestroyed()) return;
  const mon = getSelectedMonitor();
  if (!mon) return;

  markerWin.setBounds(
    {
      x: mon.bounds.x,
      y: mon.bounds.y,
      width: mon.bounds.width,
      height: mon.bounds.height
    },
    false
  );
}

function applyOverlayVisibility(visible: boolean): void {
  overlayDesiredVisible = visible;
  if (!overlayWin || overlayWin.isDestroyed()) return;
  if (overlayHiddenForCapture) return;

  if (visible) {
    // Non-focus-stealing show
    overlayWin.showInactive();
  } else {
    overlayWin.hide();
  }
}

function showBriefTargetMarker(preview: StepPreviewEvent): void {
  if (!showTargetMarker || !markerWin || markerWin.isDestroyed()) return;
  if (!preview.mappedPoints || preview.mappedPoints.length === 0) return;
  const mon = getSelectedMonitor();
  if (!mon) return;

  const localPoints = preview.mappedPoints.map((mp) => ({
    x: mp.logical.x - mon.bounds.x,
    y: mp.logical.y - mon.bounds.y
  }));

  const payload: MarkerDrawPayload = {
    kind: localPoints.length >= 2 ? 'drag' : 'point',
    points: localPoints,
    label: preview.actionSummary,
    durationMs: 450
  };

  if (markerHideTimer) {
    clearTimeout(markerHideTimer);
    markerHideTimer = null;
  }

  positionMarkerOnSelectedMonitor();
  markerWin.setIgnoreMouseEvents(true);
  markerWin.webContents.send(IPC_CHANNELS.markerShow, payload);
  markerWin.showInactive();

  markerHideTimer = setTimeout(() => {
    markerHideTimer = null;
    if (markerWin && !markerWin.isDestroyed()) {
      markerWin.webContents.send(IPC_CHANNELS.markerClear);
      markerWin.hide();
    }
  }, payload.durationMs);
  markerHideTimer.unref();
}

function hideMarkerImmediately(): void {
  if (markerHideTimer) {
    clearTimeout(markerHideTimer);
    markerHideTimer = null;
  }
  if (markerWin && !markerWin.isDestroyed()) {
    markerWin.webContents.send(IPC_CHANNELS.markerClear);
    markerWin.hide();
  }
}

function getExcludedUiRects(): Rect[] {
  const mon = getSelectedMonitor();
  if (!mon) return [];
  const rects: Rect[] = [];

  // Overlay is always-on-top, so any click inside its bounds would hit the overlay.
  if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) {
    rects.push(toInputRect(overlayWin.getBounds(), mon, verifiedInputSpace));
  }
  // Only exclude the main control window when it is actually focused in the foreground.
  // Otherwise, windows opened above it (e.g. Start Menu, Notepad, Save As dialogs) would
  // be falsely blocked by mainWin's background bounds.
  if (
    mainWin &&
    !mainWin.isDestroyed() &&
    mainWin.isVisible() &&
    !mainWin.isMinimized() &&
    mainWin.isFocused()
  ) {
    rects.push(toInputRect(mainWin.getBounds(), mon, verifiedInputSpace));
  }

  return rects;
}

function restoreMainWindowIfMinimized(): void {
  if (!wasMainMinimizedByAgent) return;
  wasMainMinimizedByAgent = false;
  if (mainWin && !mainWin.isDestroyed()) {
    if (mainWin.isMinimized()) {
      mainWin.restore();
    }
    mainWin.show();
    mainWin.focus();
  }
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 760,
    height: 620,
    minWidth: 640,
    minHeight: 520,
    title: APP_NAME,
    backgroundColor: '#0f172a',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  hardenWebContents(win);
  win.once('ready-to-show', () => win.show());

  win.on('close', (event) => {
    if (!isQuitting && controller && !['IDLE', 'STOPPED', 'DONE', 'ERROR'].includes(controller.getState())) {
      event.preventDefault();
      isQuitting = true;
      void controller.shutdown('Main window closed').finally(() => {
        app.quit();
      });
    }
  });

  win.on('closed', () => {
    mainWin = null;
    if (!isQuitting) {
      app.quit();
    }
  });

  void win.loadFile(path.join(RENDERER_DIR, 'index.html'));
  return win;
}

function createOverlayWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    movable: false, // Repositioned safely via IPC while idle without stealing focus
    focusable: false, // Never steals focus from target application
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#111827',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  hardenWebContents(win);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  win.on('close', () => {
    if (!isQuitting && controller && !['IDLE', 'STOPPED', 'DONE', 'ERROR'].includes(controller.getState())) {
      void controller.stop('Overlay closed during run');
    }
  });

  win.on('closed', () => {
    overlayWin = null;
  });

  void win.loadFile(path.join(RENDERER_DIR, 'overlay.html'));
  return win;
}

function createMarkerWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 100,
    height: 100,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  hardenWebContents(win);
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  void win.loadFile(path.join(RENDERER_DIR, 'marker.html'));
  return win;
}

function isIdleOrTerminal(state: string): boolean {
  return state === 'IDLE' || state === 'STOPPED' || state === 'DONE' || state === 'ERROR';
}

function setupIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.getInit, async (): Promise<InitPayload> => {
    await initialDiscoveryPromise;
    const snap = controller!.getSnapshot();
    return {
      appName: APP_NAME,
      hasApiKey: hasGeminiApiKey(),
      connectionStatus,
      connectionMessage,
      defaultModel: getDefaultModelId(),
      availableModels,
      monitors,
      selectedMonitorId,
      hotkeyLabel: EMERGENCY_SHORTCUT_LABEL,
      hotkeyRegistered: hotkeyManager?.isRegistered() ?? false,
      hotkeyError: hotkeyManager?.getLastError(),
      overlayVisible: overlayDesiredVisible,
      snapshot: snap,
      defaults: {
        dryRun: DEFAULT_AGENT_SETTINGS.dryRun,
        meshEnabled: DEFAULT_AGENT_SETTINGS.meshEnabled,
        meshCellSize: DEFAULT_AGENT_SETTINGS.meshCellSize,
        maxImageLongEdge: DEFAULT_AGENT_SETTINGS.maxImageLongEdge,
        historyImageCount: DEFAULT_AGENT_SETTINGS.historyImageCount,
        requestIntervalMs: DEFAULT_AGENT_SETTINGS.requestIntervalMs,
        maxSteps: DEFAULT_AGENT_SETTINGS.maxSteps,
        maxRuntimeMs: DEFAULT_AGENT_SETTINGS.maxRuntimeMs,
        overlayVisible: overlayDesiredVisible,
        minimizeMainOnRun,
        showTargetMarker,
        allowClipboardPaste: DEFAULT_AGENT_SETTINGS.allowClipboardPaste,
        confirmationLevel: DEFAULT_AGENT_SETTINGS.confirmationLevel,
        saveScreenshots: false
      }
    };
  });

  ipcMain.handle(IPC_CHANNELS.refreshModels, async () => {
    return refreshModelsList();
  });

  ipcMain.handle(IPC_CHANNELS.refreshMonitors, async () => {
    try {
      const list = await refreshMonitorsList();
      return { ok: true, monitors: list, selectedMonitorId };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), monitors };
    }
  });

  ipcMain.handle(IPC_CHANNELS.selectMonitor, (_event, rawPayload: unknown): IpcActionResult => {
    const parsed = SelectMonitorPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return { ok: false, error: 'Invalid monitor selection payload.' };
    }
    if (controller && !isIdleOrTerminal(controller.getState())) {
      return { ok: false, error: 'Cannot change monitor while a session is active.' };
    }
    if (!monitors.some((m) => m.id === parsed.data.monitorId)) {
      return { ok: false, error: 'Selected monitor was not found.' };
    }
    selectedMonitorId = parsed.data.monitorId;
    positionOverlayOnSelectedMonitor();
    positionMarkerOnSelectedMonitor();
    return { ok: true };
  });

  ipcMain.handle(IPC_CHANNELS.setOverlayVisible, (_event, rawPayload: unknown): IpcActionResult => {
    const parsed = OverlayVisibilityPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return { ok: false, error: 'Invalid overlay visibility payload.' };
    }
    applyOverlayVisibility(parsed.data.visible);
    return { ok: true };
  });

  ipcMain.handle(IPC_CHANNELS.moveOverlay, (_event, rawPayload: unknown): IpcActionResult => {
    const parsed = OverlayMoveDeltaPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return { ok: false, error: 'Invalid overlay move payload.' };
    }
    // User can reposition overlay only while idle
    if (!controller || !isIdleOrTerminal(controller.getState())) {
      return { ok: false, error: 'Overlay can only be repositioned while idle.' };
    }
    if (!overlayWin || overlayWin.isDestroyed()) {
      return { ok: false, error: 'Overlay window is not available.' };
    }
    const mon = getSelectedMonitor();
    if (!mon) {
      return { ok: false, error: 'No selected monitor.' };
    }
    const cur = overlayWin.getBounds();
    const minX = mon.bounds.x;
    const maxX = mon.bounds.x + Math.max(0, mon.bounds.width - cur.width);
    const minY = mon.bounds.y;
    const maxY = mon.bounds.y + Math.max(0, mon.bounds.height - cur.height);
    const nextX = Math.max(minX, Math.min(maxX, cur.x + parsed.data.dx));
    const nextY = Math.max(minY, Math.min(maxY, cur.y + parsed.data.dy));
    overlayWin.setBounds({ x: nextX, y: nextY, width: cur.width, height: cur.height }, false);
    return { ok: true };
  });

  ipcMain.handle(IPC_CHANNELS.start, async (_event, rawPayload: unknown): Promise<IpcActionResult> => {
    const parsed = StartSessionPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return {
        ok: false,
        error: `Invalid start configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`
      };
    }

    if (!hasGeminiApiKey()) {
      return { ok: false, error: 'Missing GEMINI_API_KEY in main process environment or .env.' };
    }

    const cfg = parsed.data;

    // Refresh monitor geometry right before start to avoid stale coordinates
    try {
      await refreshMonitorsList();
    } catch (err) {
      return { ok: false, error: `Monitor detection failed: ${err instanceof Error ? err.message : String(err)}` };
    }

    const targetMonitor = monitors.find((m) => m.id === cfg.monitorId);
    if (!targetMonitor) {
      return { ok: false, error: 'Selected target monitor is not available.' };
    }
    selectedMonitorId = targetMonitor.id;

    // Ensure native input worker is ready for live runs and verify coordinate space
    if (!cfg.dryRun && workerClient) {
      try {
        await workerClient.start();
        const size = await workerClient.getScreenSize();
        const primaryMon = monitors.find((m) => m.isPrimary) ?? targetMonitor;
        const space = detectInputCoordinateSpace(primaryMon, size.width, size.height);
        if (!space) {
          return {
            ok: false,
            error: `Input coordinate space mismatch (driver reported ${size.width}x${size.height}). Refusing live start.`
          };
        }
        verifiedInputSpace = space;
      } catch (err) {
        return {
          ok: false,
          error: `Native input worker failed to start: ${err instanceof Error ? err.message : String(err)}`
        };
      }
    }

    modelProxy!.selectModel(cfg.model);
    minimizeMainOnRun = cfg.minimizeMainOnRun;
    showTargetMarker = cfg.showTargetMarker;
    sessionLogger?.setSaveScreenshots(cfg.saveScreenshots);
    lastPreviewStep = 0;

    positionOverlayOnSelectedMonitor();
    positionMarkerOnSelectedMonitor();
    applyOverlayVisibility(cfg.overlayVisible);

    // Minimize main window before live capture by default
    if (!cfg.dryRun && minimizeMainOnRun && mainWin && !mainWin.isDestroyed() && !mainWin.isMinimized()) {
      wasMainMinimizedByAgent = true;
      mainJustMinimized = true;
      mainWin.minimize();
    } else {
      wasMainMinimizedByAgent = false;
      mainJustMinimized = false;
    }

    const res = controller!.start({
      task: cfg.task,
      monitor: targetMonitor,
      inputSpace: verifiedInputSpace,
      dryRun: cfg.dryRun,
      meshEnabled: cfg.meshEnabled,
      meshCellSize: cfg.meshCellSize,
      maxImageLongEdge: cfg.maxImageLongEdge,
      historyImageCount: cfg.historyImageCount,
      requestIntervalMs: cfg.requestIntervalMs,
      maxSteps: cfg.maxSteps,
      maxRuntimeMs: cfg.maxRuntimeMs,
      allowClipboardPaste: cfg.allowClipboardPaste,
      confirmationLevel: cfg.confirmationLevel
    });

    if (!res.ok) {
      restoreMainWindowIfMinimized();
      return { ok: false, error: res.error };
    }

    return { ok: true, sessionId: res.sessionId };
  });

  ipcMain.handle(IPC_CHANNELS.pause, (): IpcActionResult => {
    const ok = controller?.pause('Paused from UI') ?? false;
    return ok ? { ok: true } : { ok: false, error: 'Cannot pause in current state.' };
  });

  ipcMain.handle(IPC_CHANNELS.resume, (): IpcActionResult => {
    if (!controller) return { ok: false, error: 'Controller not initialized.' };
    if (!controller.getSnapshot().dryRun && minimizeMainOnRun && mainWin && !mainWin.isDestroyed() && !mainWin.isMinimized()) {
      wasMainMinimizedByAgent = true;
      mainJustMinimized = true;
      mainWin.minimize();
    }
    return controller.resume();
  });

  ipcMain.handle(IPC_CHANNELS.stop, async (_event, rawPayload: unknown): Promise<IpcActionResult> => {
    const parsed = StopRequestPayloadSchema.safeParse(rawPayload);
    const reason = parsed.success
      ? parsed.data.reason ?? `Stopped from ${parsed.data.source} UI`
      : 'Stopped from UI';
    if (!controller) return { ok: false, error: 'Controller not initialized.' };
    const res = await controller.stop(reason);
    return { ok: true, stopLatencyMs: res.stopLatencyMs };
  });

  ipcMain.handle(IPC_CHANNELS.confirm, async (_event, rawPayload: unknown): Promise<IpcActionResult> => {
    const parsed = ConfirmationResponsePayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return { ok: false, error: 'Invalid confirmation payload.' };
    }
    if (!controller || controller.getState() !== 'AWAITING_CONFIRMATION') {
      return { ok: false, error: 'No pending confirmation.' };
    }
    if (confirmInFlight) {
      return { ok: false, error: 'Confirmation is already being processed.' };
    }

    confirmInFlight = true;
    try {
      // Re-minimize main window BEFORE executing the approved action (or capturing the next step)
      // so Windows returns foreground focus to the target app and mainWin never obstructs it.
      if (
        !controller.getSnapshot().dryRun &&
        minimizeMainOnRun &&
        mainWin &&
        !mainWin.isDestroyed() &&
        !mainWin.isMinimized()
      ) {
        wasMainMinimizedByAgent = true;
        mainJustMinimized = true;
        mainWin.minimize();
        await new Promise((r) => setTimeout(r, 220));
      }

      const ok = controller.respondToConfirmation(parsed.data.approved, parsed.data.userMessage);
      return ok ? { ok: true } : { ok: false, error: 'No pending confirmation.' };
    } finally {
      confirmInFlight = false;
    }
  });
}

async function bootstrap(): Promise<void> {
  loadEnvFileIfPresent();

  workerClient = new NutWorkerClient();
  executor = new DesktopActionExecutor(workerClient);
  hotkeyManager = new EmergencyHotkeyManager(globalShortcut);
  modelProxy = new SwitchableGeminiModelClient(getDefaultModelId());

  sessionLogger = new SessionLogger({
    enabled: true,
    saveScreenshots: false
  });

  controller = new AgentController({
    modelClient: modelProxy,
    executor,
    captureFrame: captureMonitor,
    verifyHotkeyRegistered: () => hotkeyManager?.verifyStillRegistered() ?? false,
    getCurrentMonitor: (monitorId) => {
      try {
        const ed = screen.getAllDisplays().map(electronDisplayToLike);
        const primary = screen.getPrimaryDisplay();
        const found = monitors.find((m) => m.id === monitorId);
        if (!found) return null;
        const liveEd = ed.find((d) => d.id === found.electronId);
        if (!liveEd) return null;
        const expectedPhysW = Math.round(liveEd.bounds.width * liveEd.scaleFactor);
        const expectedPhysH = Math.round(liveEd.bounds.height * liveEd.scaleFactor);
        return {
          ...found,
          scaleFactor: liveEd.scaleFactor,
          bounds: { ...liveEd.bounds },
          physicalBounds: {
            x: found.physicalBounds.x,
            y: found.physicalBounds.y,
            width: expectedPhysW,
            height: expectedPhysH
          },
          isPrimary: liveEd.id === primary.id
        };
      } catch {
        return null;
      }
    },
    getExcludedRects: getExcludedUiRects,
    beforeCapture: async () => {
      overlayHiddenForCapture = true;
      hideMarkerImmediately();
      let settleMs = 0;
      if (mainJustMinimized) {
        mainJustMinimized = false;
        settleMs = Math.max(settleMs, 140);
      }
      if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) {
        overlayWin.hide();
        settleMs = Math.max(settleMs, CAPTURE_HIDE_SETTLE_MS);
      }
      if (settleMs > 0) {
        await new Promise((r) => setTimeout(r, settleMs));
      }
    },
    afterCapture: async () => {
      overlayHiddenForCapture = false;
      if (overlayDesiredVisible && overlayWin && !overlayWin.isDestroyed()) {
        overlayWin.showInactive();
      }
    },
    logger: sessionLogger,
    onStateChange: (snapshot: AgentSnapshot) => {
      broadcast(IPC_CHANNELS.stateChanged, snapshot);
      if (
        snapshot.state === 'DONE' ||
        snapshot.state === 'STOPPED' ||
        snapshot.state === 'ERROR' ||
        snapshot.state === 'AWAITING_CONFIRMATION'
      ) {
        hideMarkerImmediately();
        restoreMainWindowIfMinimized();
      }
    },
    onActivity: (event: ActivityEvent) => {
      broadcast(IPC_CHANNELS.activity, event);
    },
    onStepPreview: (preview: StepPreviewEvent) => {
      broadcast(IPC_CHANNELS.preview, preview);
      if (preview.step !== lastPreviewStep) {
        lastPreviewStep = preview.step;
        showBriefTargetMarker(preview);
      }
    }
  });

  // Register global Ctrl+Shift+F12 BEFORE enabling Start (fail closed if registration fails)
  hotkeyManager.register(() => {
    void controller?.stop(`Global emergency shortcut (${EMERGENCY_SHORTCUT_LABEL})`);
  });

  setupIpcHandlers();

  mainWin = createMainWindow();
  overlayWin = createOverlayWindow();
  markerWin = createMarkerWindow();

  // Monitor display changes -> stop active session safely
  const onDisplayChanged = (): void => {
    if (controller && !isIdleOrTerminal(controller.getState())) {
      void controller.stop('Display configuration changed');
    }
    void refreshMonitorsList().catch(() => {});
  };
  screen.on('display-added', onDisplayChanged);
  screen.on('display-removed', onDisplayChanged);
  screen.on('display-metrics-changed', onDisplayChanged);

  // Initial discovery (monitors + verified available Gemini models)
  initialDiscoveryPromise = Promise.allSettled([refreshMonitorsList(), refreshModelsList()]).then(() => {
    if (modelProxy) {
      modelProxy.selectModel(getDefaultModelId());
    }
  });
  await initialDiscoveryPromise;

  overlayWin.once('ready-to-show', () => {
    positionOverlayOnSelectedMonitor();
    if (overlayDesiredVisible) {
      overlayWin?.showInactive();
    }
  });
}

app.whenReady().then(() => {
  void bootstrap();
});

app.on('before-quit', (event) => {
  if (isQuitting) return;
  isQuitting = true;
  event.preventDefault();

  void (async () => {
    try {
      hideMarkerImmediately();
      await controller?.shutdown('Application quit');
      hotkeyManager?.unregister();
      await workerClient?.shutdown();
    } finally {
      app.exit(0);
    }
  })();
});

app.on('window-all-closed', () => {
  app.quit();
});
