export interface MonitorView {
  id: string;
  name: string;
  bounds: { x: number; y: number; width: number; height: number };
  physicalBounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  isPrimary: boolean;
}

export interface TokenUsageView {
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
}

export interface PendingConfirmationView {
  sessionId: string;
  step: number;
  kind: 'sensitive_action' | 'ask_user';
  message: string;
  reasons: string[];
  actionSummary?: string;
}

export type AgentStateView =
  | 'IDLE'
  | 'RUNNING'
  | 'PAUSED'
  | 'AWAITING_CONFIRMATION'
  | 'STOPPING'
  | 'STOPPED'
  | 'DONE'
  | 'ERROR';

export interface AgentSnapshotView {
  state: AgentStateView;
  sessionId: string | null;
  model: string;
  dryRun: boolean;
  step: number;
  maxSteps: number;
  elapsedMs: number;
  lastActionSummary: string | null;
  lastStatusText: string | null;
  lastLatencyMs: number | null;
  totalTokens: TokenUsageView;
  lastError: string | null;
  stopReason: string | null;
  lastStopLatencyMs: number | null;
  hotkeyRegistered: boolean;
  canStart: boolean;
  pendingConfirmation: PendingConfirmationView | null;
}

export interface ActivityEventView {
  timestamp: string;
  sessionId: string | null;
  step: number;
  level: 'info' | 'warn' | 'error' | 'action' | 'confirm';
  message: string;
}

export interface MappedPointView {
  normalized: { x: number; y: number };
  imagePixel: { x: number; y: number };
  physical: { x: number; y: number };
  logical: { x: number; y: number };
  input: { x: number; y: number };
}

export interface StepPreviewView {
  sessionId: string;
  step: number;
  imageBase64: string;
  width: number;
  height: number;
  actionSummary: string;
  mappedPoints?: MappedPointView[];
}

export interface MarkerDrawView {
  kind: 'point' | 'drag';
  points: Array<{ x: number; y: number }>;
  label: string;
  durationMs: number;
}

export interface InitPayloadView {
  appName: string;
  hasApiKey: boolean;
  connectionStatus: 'connected' | 'missing_key' | 'error';
  connectionMessage: string;
  defaultModel: string;
  availableModels: string[];
  monitors: MonitorView[];
  selectedMonitorId: string | null;
  hotkeyLabel: string;
  hotkeyRegistered: boolean;
  hotkeyError?: string;
  overlayVisible: boolean;
  snapshot: AgentSnapshotView;
  defaults: {
    dryRun: boolean;
    meshEnabled: boolean;
    meshCellSize: number;
    maxImageLongEdge: number;
    historyImageCount: number;
    requestIntervalMs: number;
    maxSteps: number;
    maxRuntimeMs: number;
    overlayVisible: boolean;
    minimizeMainOnRun: boolean;
    showTargetMarker: boolean;
    allowClipboardPaste: boolean;
    confirmationLevel: 'strict' | 'balanced' | 'off';
    saveScreenshots: boolean;
  };
}

export interface IpcResultView {
  ok: boolean;
  error?: string;
  sessionId?: string;
  stopLatencyMs?: number;
}

export interface CuApiBridge {
  getInit(): Promise<InitPayloadView>;
  refreshModels(): Promise<{
    models: string[];
    connectionStatus: 'connected' | 'missing_key' | 'error';
    connectionMessage: string;
  }>;
  refreshMonitors(): Promise<{
    ok: boolean;
    monitors: MonitorView[];
    selectedMonitorId: string | null;
    error?: string;
  }>;
  start(payload: Record<string, unknown>): Promise<IpcResultView>;
  pause(): Promise<IpcResultView>;
  resume(): Promise<IpcResultView>;
  stop(source: 'main' | 'overlay', reason?: string): Promise<IpcResultView>;
  confirm(approved: boolean, userMessage?: string): Promise<IpcResultView>;
  setOverlayVisible(visible: boolean): Promise<IpcResultView>;
  selectMonitor(monitorId: string): Promise<IpcResultView>;
  moveOverlay(dx: number, dy: number): Promise<IpcResultView>;
  onStateChanged(cb: (snapshot: AgentSnapshotView) => void): () => void;
  onActivity(cb: (event: ActivityEventView) => void): () => void;
  onPreview(cb: (preview: StepPreviewView) => void): () => void;
  onMonitorsUpdated(cb: (monitors: MonitorView[]) => void): () => void;
  onMarkerShow(cb: (payload: MarkerDrawView) => void): () => void;
  onMarkerClear(cb: () => void): () => void;
}

declare global {
  interface Window {
    cuApi: CuApiBridge;
  }
}
