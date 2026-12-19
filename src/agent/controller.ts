import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { AgentAction } from '../desktop/actions.js';
import type { CapturedMonitorFrame, CaptureMonitorOptions } from '../desktop/capture.js';
import {
  ActionCancelledError,
  cancellableSleep,
  type DesktopActionExecutor
} from '../desktop/executor.js';
import {
  isMonitorGeometryEqual,
  type InputCoordinateSpace,
  type MappedMonitorPoint,
  type MonitorInfo,
  type Rect
} from '../desktop/monitors.js';
import {
  DEFAULT_NORMALIZED_MESH_CONFIG,
  DEFAULT_NORMALIZED_MESH_STEP,
  type MeshConfigInput
} from '../vision/mesh.js';
import type { TokenUsage } from '../vision/gemini.js';
import type { AgentHistoryEntry, AgentModelClient, PreviousStepImage } from './gemini-agent.js';
import {
  assessActionSafety,
  formatActionSummary,
  redactActionForLog,
  redactSecretsInString,
  SessionLogger,
  type ConfirmationLevel
} from './safety.js';

export type AgentState =
  | 'IDLE'
  | 'RUNNING'
  | 'PAUSED'
  | 'AWAITING_CONFIRMATION'
  | 'STOPPING'
  | 'STOPPED'
  | 'DONE'
  | 'ERROR';

export interface AgentSessionConfig {
  task: string;
  monitor: MonitorInfo;
  inputSpace: InputCoordinateSpace;
  dryRun: boolean;
  meshEnabled: boolean;
  meshCellSize: number;
  /** Optional max long-edge pixels for aspect-ratio downscaling sent to model (0 = original resolution). */
  maxImageLongEdge: number;
  /** Minimum delay between consecutive model request starts (default >= 10,000 ms). */
  requestIntervalMs: number;
  /** Maximum number of agent steps per session (default 30). */
  maxSteps: number;
  /** Maximum wall-clock runtime per session (default 10 minutes = 600,000 ms). */
  maxRuntimeMs: number;
  /** Timeout per Gemini API request (default 30,000 ms). */
  requestTimeoutMs: number;
  /** Post-action UI settle delay in ms (default 350 ms). */
  uiSettleMs: number;
  /** Maximum recent action entries kept in prompt history (default 10). */
  historyLimit: number;
  /** Number of previous step screenshots attached in each prompt for visual context (0..5, default 2). */
  historyImageCount: number;
  /** Stop session after this many consecutive API/validation failures (default 3). */
  maxConsecutiveErrors: number;
  /** Base backoff in ms when HTTP 429 rate-limit is encountered (default 15,000 ms). */
  backoff429BaseMs: number;
  /** Allow clipboard paste fallback for Unicode/long text (default true). */
  allowClipboardPaste: boolean;
  /** Sensitivity threshold for sensitive-action confirmation prompts ('strict' | 'balanced' | 'off'). */
  confirmationLevel: ConfirmationLevel;
}

export const DEFAULT_AGENT_SETTINGS: Omit<AgentSessionConfig, 'task' | 'monitor' | 'inputSpace'> = {
  dryRun: false,
  meshEnabled: false,
  meshCellSize: DEFAULT_NORMALIZED_MESH_STEP,
  maxImageLongEdge: 0,
  requestIntervalMs: 10_000,
  maxSteps: 30,
  maxRuntimeMs: 10 * 60 * 1000,
  requestTimeoutMs: 30_000,
  uiSettleMs: 350,
  historyLimit: 10,
  historyImageCount: 3,
  maxConsecutiveErrors: 3,
  backoff429BaseMs: 15_000,
  allowClipboardPaste: true,
  confirmationLevel: 'balanced'
};

export interface PendingConfirmation {
  sessionId: string;
  step: number;
  kind: 'sensitive_action' | 'ask_user';
  message: string;
  reasons: string[];
  actionSummary?: string;
}

export interface AgentSnapshot {
  state: AgentState;
  sessionId: string | null;
  model: string;
  dryRun: boolean;
  step: number;
  maxSteps: number;
  elapsedMs: number;
  lastActionSummary: string | null;
  lastStatusText: string | null;
  lastLatencyMs: number | null;
  totalTokens: TokenUsage;
  lastError: string | null;
  stopReason: string | null;
  lastStopLatencyMs: number | null;
  hotkeyRegistered: boolean;
  canStart: boolean;
  pendingConfirmation: PendingConfirmation | null;
}

export interface ActivityEvent {
  timestamp: string;
  sessionId: string | null;
  step: number;
  level: 'info' | 'warn' | 'error' | 'action' | 'confirm';
  message: string;
}

export interface StepPreviewEvent {
  sessionId: string;
  step: number;
  imageBase64: string;
  width: number;
  height: number;
  actionSummary: string;
  mappedPoints?: MappedMonitorPoint[];
}

export interface AgentControllerDeps {
  modelClient: AgentModelClient;
  executor: DesktopActionExecutor;
  captureFrame: (monitor: MonitorInfo, options?: CaptureMonitorOptions) => Promise<CapturedMonitorFrame>;
  /** Must return true only when global Ctrl+Shift+F12 is actively registered. */
  verifyHotkeyRegistered: () => boolean;
  /** Optional fresh monitor lookup to fail closed if display geometry changes mid-session. */
  getCurrentMonitor?: (monitorId: string) => Promise<MonitorInfo | null> | MonitorInfo | null;
  /** Optional callback returning rects (overlay/control windows) in input coordinate space that cannot be clicked. */
  getExcludedRects?: () => Rect[];
  /** Optional hooks to hide overlay/control UI during capture and restore immediately in finally. */
  beforeCapture?: () => Promise<void> | void;
  afterCapture?: () => Promise<void> | void;
  logger?: SessionLogger;
  onStateChange?: (snapshot: AgentSnapshot) => void;
  onActivity?: (event: ActivityEvent) => void;
  onStepPreview?: (preview: StepPreviewEvent) => void;
}

export interface StopResult {
  stopped: boolean;
  reason: string;
  stopLatencyMs: number;
}

interface ConfirmationDecision {
  approved: boolean;
  userMessage?: string;
  cancelled?: boolean;
}

const TERMINAL_OR_IDLE_STATES = new Set<AgentState>(['IDLE', 'STOPPED', 'DONE', 'ERROR']);

/**
 * Races an async operation against an AbortSignal so STOP/PAUSE never blocks
 * waiting for a stalled network or capture promise. Any late settlement of the
 * underlying promise is safely suppressed.
 */
function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new ActionCancelledError());
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new ActionCancelledError());
    };
    signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(new ActionCancelledError());
        } else {
          resolve(value);
        }
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(new ActionCancelledError());
        } else {
          reject(err);
        }
      }
    );
  });
}

export class AgentController {
  private readonly deps: AgentControllerDeps;
  private readonly logger: SessionLogger;

  private state: AgentState = 'IDLE';
  private activeSessionId: string | null = null;
  private lastSessionId: string | null = null;
  private stepGeneration = 0;

  private sessionAbort: AbortController | null = null;
  private stepAbort: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;
  private stopInFlight: Promise<StopResult> | null = null;

  private pauseGateResolve: (() => void) | null = null;
  private confirmationResolve: ((decision: ConfirmationDecision) => void) | null = null;
  private pendingConfirmation: PendingConfirmation | null = null;

  private currentConfig: AgentSessionConfig | null = null;
  private step = 0;
  private startedAtMs: number | null = null;
  private stoppedAtMs: number | null = null;
  private lastRequestStartMs = 0;
  private lastActionSummary: string | null = null;
  private lastStatusText: string | null = null;
  private lastLatencyMs: number | null = null;
  private totalTokens: TokenUsage = { promptTokens: 0, candidatesTokens: 0, totalTokens: 0 };
  private lastError: string | null = null;
  private stopReason: string | null = null;
  private lastStopLatencyMs: number | null = null;
  private history: AgentHistoryEntry[] = [];
  private recentFrames: PreviousStepImage[] = [];
  private consecutiveErrors = 0;

  constructor(deps: AgentControllerDeps) {
    this.deps = deps;
    this.logger = deps.logger ?? new SessionLogger({ enabled: false });
  }

  public getState(): AgentState {
    return this.state;
  }

  public getSnapshot(): AgentSnapshot {
    const hotkeyRegistered = this.safeCheckHotkey();
    const canStart =
      hotkeyRegistered &&
      TERMINAL_OR_IDLE_STATES.has(this.state) &&
      this.loopPromise === null &&
      this.stopInFlight === null &&
      !this.deps.executor.isBusy();

    const now = Date.now();
    const elapsedMs =
      this.startedAtMs === null ? 0 : Math.max(0, (this.stoppedAtMs ?? now) - this.startedAtMs);

    return {
      state: this.state,
      sessionId: this.activeSessionId ?? this.lastSessionId,
      model: this.deps.modelClient.model,
      dryRun: this.currentConfig?.dryRun ?? DEFAULT_AGENT_SETTINGS.dryRun,
      step: this.step,
      maxSteps: this.currentConfig?.maxSteps ?? DEFAULT_AGENT_SETTINGS.maxSteps,
      elapsedMs,
      lastActionSummary: this.lastActionSummary,
      lastStatusText: this.lastStatusText,
      lastLatencyMs: this.lastLatencyMs,
      totalTokens: { ...this.totalTokens },
      lastError: this.lastError,
      stopReason: this.stopReason,
      lastStopLatencyMs: this.lastStopLatencyMs,
      hotkeyRegistered,
      canStart,
      pendingConfirmation: this.pendingConfirmation ? { ...this.pendingConfirmation } : null
    };
  }

  public canStart(): boolean {
    return this.getSnapshot().canStart;
  }

  public start(partialConfig: Partial<AgentSessionConfig> & Pick<AgentSessionConfig, 'task' | 'monitor' | 'inputSpace'>): {
    ok: boolean;
    sessionId?: string;
    error?: string;
  } {
    if (!this.safeCheckHotkey()) {
      const msg = 'Cannot start: global emergency shortcut (Ctrl+Shift+F12) is not registered.';
      this.emitActivity('error', msg);
      return { ok: false, error: msg };
    }

    if (!TERMINAL_OR_IDLE_STATES.has(this.state)) {
      return { ok: false, error: `Cannot start while agent is in state ${this.state}.` };
    }

    if (this.loopPromise !== null || this.stopInFlight !== null || this.deps.executor.isBusy()) {
      return { ok: false, error: 'Cannot start: previous session or input worker is still shutting down.' };
    }

    const trimmedTask = partialConfig.task.trim();
    if (!trimmedTask) {
      return { ok: false, error: 'Task instruction must not be empty.' };
    }

    const config: AgentSessionConfig = {
      ...DEFAULT_AGENT_SETTINGS,
      ...partialConfig,
      task: trimmedTask,
      meshCellSize:
        partialConfig.meshCellSize && partialConfig.meshCellSize > 0
          ? Math.max(5, Math.min(250, partialConfig.meshCellSize))
          : DEFAULT_AGENT_SETTINGS.meshCellSize,
      maxImageLongEdge:
        partialConfig.maxImageLongEdge && partialConfig.maxImageLongEdge > 0
          ? Math.max(320, Math.min(4096, Math.round(partialConfig.maxImageLongEdge)))
          : 0,
      requestIntervalMs: Math.max(0, partialConfig.requestIntervalMs ?? DEFAULT_AGENT_SETTINGS.requestIntervalMs),
      maxSteps: Math.max(1, Math.min(200, partialConfig.maxSteps ?? DEFAULT_AGENT_SETTINGS.maxSteps)),
      maxRuntimeMs: Math.max(1000, partialConfig.maxRuntimeMs ?? DEFAULT_AGENT_SETTINGS.maxRuntimeMs),
      historyLimit: Math.max(1, Math.min(50, partialConfig.historyLimit ?? DEFAULT_AGENT_SETTINGS.historyLimit)),
      historyImageCount: Math.max(
        0,
        Math.min(5, Math.round(partialConfig.historyImageCount ?? DEFAULT_AGENT_SETTINGS.historyImageCount))
      )
    };

    const sessionId = crypto.randomUUID();
    this.activeSessionId = sessionId;
    this.lastSessionId = sessionId;
    this.stepGeneration++;
    this.sessionAbort = new AbortController();
    this.stepAbort = null;
    this.currentConfig = config;
    this.step = 0;
    this.startedAtMs = Date.now();
    this.stoppedAtMs = null;
    this.lastRequestStartMs = 0;
    this.lastActionSummary = null;
    this.lastStatusText = null;
    this.lastLatencyMs = null;
    this.totalTokens = { promptTokens: 0, candidatesTokens: 0, totalTokens: 0 };
    this.lastError = null;
    this.stopReason = null;
    this.lastStopLatencyMs = null;
    this.history = [];
    this.recentFrames = [];
    this.consecutiveErrors = 0;
    this.pendingConfirmation = null;

    this.transitionState('RUNNING');
    this.emitActivity(
      'info',
      `Session started (${config.dryRun ? 'DRY-RUN' : 'LIVE'}, model=${this.deps.modelClient.model}, monitor=${config.monitor.name}, confirm=${config.confirmationLevel}${config.maxImageLongEdge > 0 ? `, maxEdge=${config.maxImageLongEdge}px` : ''}${config.historyImageCount > 0 ? `, prevImages=${config.historyImageCount}` : ''}).`
    );
    this.logEvent(sessionId, 'session_start', {
      statusText: `Started (${config.dryRun ? 'dry-run' : 'live'})`
    });

    const signal = this.sessionAbort.signal;
    this.loopPromise = this.runLoop(sessionId, config, signal).finally(() => {
      this.loopPromise = null;
      this.emitStateChange();
    });

    return { ok: true, sessionId };
  }

  public pause(reason = 'Paused by user'): boolean {
    if (this.state !== 'RUNNING' && this.state !== 'AWAITING_CONFIRMATION') {
      return false;
    }

    this.stepGeneration++;
    this.stepAbort?.abort();
    this.stepAbort = null;

    if (this.confirmationResolve) {
      const resolve = this.confirmationResolve;
      this.confirmationResolve = null;
      this.pendingConfirmation = null;
      resolve({ approved: false, cancelled: true });
    }

    this.transitionState('PAUSED');
    this.emitActivity('info', `${reason}. In-flight step cancelled; resuming will capture a fresh screenshot.`);
    if (this.activeSessionId) {
      this.logEvent(this.activeSessionId, 'paused', { statusText: reason });
    }
    return true;
  }

  public resume(): { ok: boolean; error?: string } {
    if (this.state !== 'PAUSED' || !this.activeSessionId) {
      return { ok: false, error: 'Agent is not paused.' };
    }

    if (!this.safeCheckHotkey()) {
      void this.stop('Emergency shortcut lost while paused');
      return { ok: false, error: 'Emergency shortcut is no longer registered; session stopped.' };
    }

    this.transitionState('RUNNING');
    this.emitActivity('info', 'Resumed. Capturing fresh screenshot.');
    this.logEvent(this.activeSessionId, 'resumed', { statusText: 'Resumed' });

    if (this.pauseGateResolve) {
      const fn = this.pauseGateResolve;
      this.pauseGateResolve = null;
      fn();
    }
    return { ok: true };
  }

  public respondToConfirmation(approved: boolean, userMessage?: string): boolean {
    if (this.state !== 'AWAITING_CONFIRMATION' || !this.confirmationResolve) {
      return false;
    }

    const resolve = this.confirmationResolve;
    this.confirmationResolve = null;
    this.pendingConfirmation = null;
    this.transitionState('RUNNING');
    resolve({ approved, userMessage: userMessage?.trim() || undefined });
    return true;
  }

  /**
   * Unified emergency & user stop path.
   * Immediately invalidates the active session, cancels waits/API requests/substeps,
   * waits for the input executor to become quiescent, releases all held keys/buttons,
   * and records actual measured stop latency.
   */
  public stop(reason = 'Stopped by user'): Promise<StopResult> {
    if (this.stopInFlight) {
      return this.stopInFlight;
    }

    const stopStart = performance.now();
    const hadActiveSession = this.activeSessionId !== null || !TERMINAL_OR_IDLE_STATES.has(this.state);
    const prevSessionId = this.activeSessionId ?? this.lastSessionId;

    // Immediately invalidate session and bump step generation so any late response is discarded
    this.activeSessionId = null;
    this.stepGeneration++;
    this.stopReason = reason;

    // Cancel all in-flight waits, API requests, and input substeps immediately
    this.stepAbort?.abort();
    this.stepAbort = null;
    this.sessionAbort?.abort();

    // Release any waiting pause or confirmation gates
    if (this.pauseGateResolve) {
      const fn = this.pauseGateResolve;
      this.pauseGateResolve = null;
      fn();
    }
    if (this.confirmationResolve) {
      const fn = this.confirmationResolve;
      this.confirmationResolve = null;
      this.pendingConfirmation = null;
      fn({ approved: false, cancelled: true });
    }

    if (hadActiveSession) {
      this.transitionState('STOPPING');
      this.emitActivity('warn', `Stopping session: ${reason}`);
    }

    this.stopInFlight = (async (): Promise<StopResult> => {
      try {
        // Wait for any active atomic OS primitive to finish and release all held keys/buttons
        await this.deps.executor.waitForQuiescent();
        await this.deps.executor.emergencyReleaseAll(true).catch(() => {});

        if (this.loopPromise) {
          await this.loopPromise.catch(() => {});
        }
      } finally {
        const stopLatencyMs = Math.round(performance.now() - stopStart);
        this.lastStopLatencyMs = stopLatencyMs;
        if (this.startedAtMs !== null && this.stoppedAtMs === null) {
          this.stoppedAtMs = Date.now();
        }
        if (hadActiveSession || this.state === 'STOPPING') {
          this.transitionState('STOPPED');
          this.emitActivity('warn', `Session stopped (${reason}) in ${stopLatencyMs}ms.`);
          if (prevSessionId) {
            this.logEvent(prevSessionId, 'session_stopped', {
              stopReason: reason,
              stopLatencyMs
            });
          }
        }
        this.recentFrames = [];
        this.stopInFlight = null;
        this.emitStateChange();
      }

      return {
        stopped: true,
        reason,
        stopLatencyMs: this.lastStopLatencyMs ?? Math.round(performance.now() - stopStart)
      };
    })();

    return this.stopInFlight;
  }

  /**
   * Stops any active session and waits until the loop and executor are completely quiescent.
   */
  public async shutdown(reason = 'Application shutdown'): Promise<StopResult> {
    return this.stop(reason);
  }

  private isSessionActive(sessionId: string, signal: AbortSignal): boolean {
    return this.activeSessionId === sessionId && !signal.aborted;
  }

  private isStepCurrent(sessionId: string, gen: number, sessionSignal: AbortSignal, stepSignal: AbortSignal): boolean {
    return (
      this.activeSessionId === sessionId &&
      this.stepGeneration === gen &&
      !sessionSignal.aborted &&
      !stepSignal.aborted &&
      this.state === 'RUNNING'
    );
  }

  private safeCheckHotkey(): boolean {
    try {
      return this.deps.verifyHotkeyRegistered();
    } catch {
      return false;
    }
  }

  private waitWhilePaused(sessionId: string, signal: AbortSignal): Promise<void> {
    if (this.state !== 'PAUSED' || !this.isSessionActive(sessionId, signal)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const onAbort = (): void => {
        if (this.pauseGateResolve === done) {
          this.pauseGateResolve = null;
        }
        resolve();
      };
      const done = (): void => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      this.pauseGateResolve = done;
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private requestConfirmation(
    sessionId: string,
    step: number,
    kind: 'sensitive_action' | 'ask_user',
    message: string,
    reasons: string[],
    actionSummary?: string
  ): Promise<ConfirmationDecision> {
    this.pendingConfirmation = {
      sessionId,
      step,
      kind,
      message,
      reasons,
      actionSummary
    };
    this.transitionState('AWAITING_CONFIRMATION');
    this.emitActivity('confirm', message);
    this.logEvent(sessionId, 'awaiting_confirmation', {
      statusText: message,
      notes: reasons
    });

    return new Promise<ConfirmationDecision>((resolve) => {
      this.confirmationResolve = resolve;
    });
  }

  private pushHistory(entry: AgentHistoryEntry, limit: number): void {
    this.history.push(entry);
    if (this.history.length > limit) {
      this.history.splice(0, this.history.length - limit);
    }
  }

  private pushRecentFrame(entry: PreviousStepImage, limit: number): void {
    if (limit <= 0) {
      this.recentFrames = [];
      return;
    }
    this.recentFrames.push(entry);
    if (this.recentFrames.length > limit) {
      this.recentFrames.splice(0, this.recentFrames.length - limit);
    }
  }

  private createLinkedStepAbort(sessionSignal: AbortSignal): {
    controller: AbortController;
    cleanup: () => void;
  } {
    const controller = new AbortController();
    const onSessionAbort = (): void => controller.abort();
    if (sessionSignal.aborted) {
      controller.abort();
    } else {
      sessionSignal.addEventListener('abort', onSessionAbort, { once: true });
    }
    this.stepAbort = controller;
    return {
      controller,
      cleanup: () => {
        sessionSignal.removeEventListener('abort', onSessionAbort);
        if (this.stepAbort === controller) {
          this.stepAbort = null;
        }
      }
    };
  }

  private async runLoop(
    sessionId: string,
    config: AgentSessionConfig,
    sessionSignal: AbortSignal
  ): Promise<void> {
    try {
      while (this.isSessionActive(sessionId, sessionSignal)) {
        if (this.state === 'PAUSED') {
          await this.waitWhilePaused(sessionId, sessionSignal);
          continue;
        }

        // Verify global emergency shortcut is still active before each step
        if (!this.safeCheckHotkey()) {
          await this.failStopFromLoop(sessionId, 'Emergency shortcut (Ctrl+Shift+F12) lost');
          return;
        }

        // Check session limits before starting next step
        const elapsedMs = this.startedAtMs !== null ? Date.now() - this.startedAtMs : 0;
        if (elapsedMs >= config.maxRuntimeMs) {
          this.finishSession(sessionId, 'STOPPED', `Max runtime limit reached (${Math.round(config.maxRuntimeMs / 1000)}s)`);
          return;
        }

        if (this.step >= config.maxSteps) {
          this.finishSession(sessionId, 'STOPPED', `Max step limit reached (${config.maxSteps})`);
          return;
        }

        const myGen = this.stepGeneration;
        const linked = this.createLinkedStepAbort(sessionSignal);
        const stepSignal = linked.controller.signal;

        try {
          // Enforce minimum request pacing interval between request starts
          if (this.lastRequestStartMs > 0 && config.requestIntervalMs > 0) {
            const sinceLast = Date.now() - this.lastRequestStartMs;
            const remaining = config.requestIntervalMs - sinceLast;
            if (remaining > 0) {
              this.emitActivity('info', `Pacing: waiting ${(remaining / 1000).toFixed(1)}s before next capture.`);
              await cancellableSleep(remaining, stepSignal);
            }
          }

          if (!this.isStepCurrent(sessionId, myGen, sessionSignal, stepSignal)) {
            continue;
          }

          // Fail closed if display geometry changed
          const freshMonitor = await this.lookupCurrentMonitor(config.monitor.id);
          if (freshMonitor === 'MISSING') {
            this.finishSession(sessionId, 'ERROR', 'Selected monitor is no longer available.', true);
            return;
          }
          if (freshMonitor && !isMonitorGeometryEqual(config.monitor, freshMonitor)) {
            this.finishSession(
              sessionId,
              'STOPPED',
              'Display geometry changed during session; stopped safely.'
            );
            return;
          }

          // Capture fresh screenshot (hide overlay/control window during capture and ALWAYS restore in finally)
          let frame: CapturedMonitorFrame;
          const meshConfig: MeshConfigInput | undefined = config.meshEnabled
            ? {
                ...DEFAULT_NORMALIZED_MESH_CONFIG,
                cellSize: config.meshCellSize
              }
            : undefined;

          await this.deps.beforeCapture?.();
          try {
            if (!this.isStepCurrent(sessionId, myGen, sessionSignal, stepSignal)) {
              continue;
            }
            frame = await raceWithAbort(
              this.deps.captureFrame(config.monitor, {
                meshConfig,
                maxImageLongEdge: config.maxImageLongEdge > 0 ? config.maxImageLongEdge : undefined
              }),
              stepSignal
            );
          } finally {
            await this.deps.afterCapture?.();
          }

          if (!this.isStepCurrent(sessionId, myGen, sessionSignal, stepSignal)) {
            continue;
          }

          const nextStepNum = this.step + 1;
          const screenshotPath = this.logger.maybeSaveScreenshot(sessionId, nextStepNum, frame.sentBuffer);

          // Single in-flight Gemini request (raced against stepSignal so STOP/PAUSE is immediate)
          this.lastRequestStartMs = Date.now();
          this.emitActivity('info', `Step ${nextStepNum}/${config.maxSteps}: requesting next action from ${this.deps.modelClient.model}...`);

          const modelRes = await raceWithAbort(
            this.deps.modelClient.nextAction({
              task: config.task,
              imageBuffer: frame.sentBuffer,
              imageWidth: frame.sentWidth ?? frame.width,
              imageHeight: frame.sentHeight ?? frame.height,
              previousImages: [...this.recentFrames],
              meshEnabled: config.meshEnabled,
              meshCellSize: config.meshEnabled ? config.meshCellSize : undefined,
              step: nextStepNum,
              maxSteps: config.maxSteps,
              history: [...this.history],
              timeoutMs: config.requestTimeoutMs,
              signal: stepSignal
            }),
            stepSignal
          );

          // CRITICAL: Late-response rejection check immediately after await resolves
          if (!this.isStepCurrent(sessionId, myGen, sessionSignal, stepSignal)) {
            this.logEvent(sessionId, 'late_response_discarded', {
              statusText: 'Discarded model response arriving after stop/pause'
            });
            continue;
          }

          this.lastLatencyMs = modelRes.latencyMs;
          if (modelRes.usage) {
            this.totalTokens = {
              promptTokens: this.totalTokens.promptTokens + modelRes.usage.promptTokens,
              candidatesTokens: this.totalTokens.candidatesTokens + modelRes.usage.candidatesTokens,
              totalTokens: this.totalTokens.totalTokens + modelRes.usage.totalTokens
            };
          }

          if (!modelRes.ok) {
            if (modelRes.errorType === 'cancelled') {
              continue;
            }
            this.consecutiveErrors++;
            this.lastError = redactSecretsInString(modelRes.errorMessage);
            this.emitActivity(
              'error',
              `Step ${nextStepNum} ${modelRes.errorType}${modelRes.httpStatus ? ` (HTTP ${modelRes.httpStatus})` : ''}: ${this.lastError}`
            );
            this.logEvent(sessionId, 'model_error', {
              error: this.lastError,
              latencyMs: modelRes.latencyMs,
              usage: modelRes.usage,
              screenshotPath
            });
            this.pushHistory(
              {
                step: nextStepNum,
                actionSummary: 'model_error',
                outcome: 'error',
                detail: modelRes.errorType
              },
              config.historyLimit
            );
            this.emitStateChange();

            if (this.consecutiveErrors >= config.maxConsecutiveErrors) {
              this.finishSession(
                sessionId,
                'ERROR',
                `Stopped after ${this.consecutiveErrors} consecutive model/API failures: ${this.lastError}`,
                true
              );
              return;
            }

            // Respect HTTP 429 quota backoff (cancellable; next loop captures a fresh screenshot, never retries stale actions)
            if (modelRes.httpStatus === 429) {
              const backoffMs = config.backoff429BaseMs * Math.pow(2, this.consecutiveErrors - 1);
              this.emitActivity('warn', `Rate limited (HTTP 429). Backing off ${(backoffMs / 1000).toFixed(1)}s.`);
              await cancellableSleep(backoffMs, stepSignal);
            }
            continue;
          }

          // Valid model action received
          this.consecutiveErrors = 0;
          this.step = nextStepNum;
          this.lastStatusText = redactSecretsInString(modelRes.status);
          const action: AgentAction = modelRes.action;

          // Assess safety & confirmation requirements
          const safety = assessActionSafety(
            action,
            modelRes.status,
            modelRes.requiresConfirmation,
            modelRes.confirmationReason,
            config.confirmationLevel
          );
          const summary = formatActionSummary(action, safety.containsPotentialSecret);
          this.lastActionSummary = summary;
          this.emitStateChange();

          // Handle terminal `done`
          if (action.type === 'done') {
            this.emitActivity('action', `Step ${this.step}: DONE — ${redactSecretsInString(action.message)}`);
            this.logEvent(sessionId, 'done', {
              action: redactActionForLog(action, false),
              statusText: modelRes.status,
              outcome: 'done',
              latencyMs: modelRes.latencyMs,
              usage: modelRes.usage,
              screenshotPath
            });
            this.finishSession(sessionId, 'DONE', redactSecretsInString(action.message));
            return;
          }

          // Handle `ask_user` (always pauses in AWAITING_CONFIRMATION)
          if (action.type === 'ask_user') {
            const decision = await this.requestConfirmation(
              sessionId,
              this.step,
              'ask_user',
              redactSecretsInString(action.message),
              ['Model requested user input or clarification.'],
              summary
            );
            if (decision.cancelled || !this.isStepCurrent(sessionId, myGen, sessionSignal, stepSignal)) {
              continue;
            }
            const userReplyDetail = decision.userMessage
              ? redactSecretsInString(decision.userMessage)
              : decision.approved
                ? 'User approved to continue'
                : 'User declined';
            this.pushHistory(
              {
                step: this.step,
                actionSummary: summary,
                outcome: 'user_reply',
                detail: userReplyDetail
              },
              config.historyLimit
            );
            this.pushRecentFrame(
              {
                step: this.step,
                imageBuffer: frame.sentBuffer,
                imageWidth: frame.sentWidth ?? frame.width,
                imageHeight: frame.sentHeight ?? frame.height,
                actionSummary: summary,
                outcome: 'user_reply',
                detail: userReplyDetail
              },
              config.historyImageCount
            );
            continue;
          }

          // Sensitive/irreversible confirmation gate (live mode)
          if (safety.requiresConfirmation && !config.dryRun) {
            const decision = await this.requestConfirmation(
              sessionId,
              this.step,
              'sensitive_action',
              `Approve sensitive action: ${summary}?`,
              safety.reasons,
              summary
            );
            if (decision.cancelled || !this.isStepCurrent(sessionId, myGen, sessionSignal, stepSignal)) {
              continue;
            }
            if (!decision.approved) {
              const rejectDetail = decision.userMessage
                ? redactSecretsInString(decision.userMessage)
                : 'Rejected by user confirmation';
              this.emitActivity('warn', `Step ${this.step}: User rejected action ${summary}.`);
              this.pushHistory(
                {
                  step: this.step,
                  actionSummary: summary,
                  outcome: 'rejected',
                  detail: rejectDetail
                },
                config.historyLimit
              );
              this.pushRecentFrame(
                {
                  step: this.step,
                  imageBuffer: frame.sentBuffer,
                  imageWidth: frame.sentWidth ?? frame.width,
                  imageHeight: frame.sentHeight ?? frame.height,
                  actionSummary: summary,
                  outcome: 'rejected',
                  detail: rejectDetail
                },
                config.historyImageCount
              );
              this.logEvent(sessionId, 'action_rejected', {
                action: redactActionForLog(action, safety.containsPotentialSecret),
                statusText: modelRes.status,
                outcome: 'rejected',
                latencyMs: modelRes.latencyMs,
                usage: modelRes.usage,
                notes: safety.reasons,
                screenshotPath
              });
              continue;
            }
          }

          // Re-verify session & display geometry right before executing OS input
          if (!this.isStepCurrent(sessionId, myGen, sessionSignal, stepSignal)) {
            continue;
          }
          const preExecMonitor = await this.lookupCurrentMonitor(config.monitor.id);
          if (preExecMonitor === 'MISSING') {
            this.finishSession(sessionId, 'ERROR', 'Selected monitor disconnected before execution.', true);
            return;
          }

          const execResult = await this.deps.executor.execute(action, {
            monitor: frame.monitor,
            currentMonitor: preExecMonitor ?? undefined,
            imageWidth: frame.width,
            imageHeight: frame.height,
            inputSpace: config.inputSpace,
            excludedRects: this.deps.getExcludedRects?.(),
            dryRun: config.dryRun,
            allowClipboardPaste: config.allowClipboardPaste,
            signal: stepSignal
          });

          // Emit optional preview event for renderer
          if (this.deps.onStepPreview) {
            this.deps.onStepPreview({
              sessionId,
              step: this.step,
              imageBase64: frame.sentBuffer.toString('base64'),
              width: frame.width,
              height: frame.height,
              actionSummary: summary,
              mappedPoints: execResult.mappedPoints
            });
          }

          if (execResult.cancelled || !this.isStepCurrent(sessionId, myGen, sessionSignal, stepSignal)) {
            this.logEvent(sessionId, 'action_cancelled', {
              action: redactActionForLog(action, safety.containsPotentialSecret),
              outcome: 'cancelled',
              latencyMs: modelRes.latencyMs,
              usage: modelRes.usage
            });
            continue;
          }

          if (!execResult.ok) {
            this.lastError = execResult.error ?? 'Execution failed';
            this.emitActivity('error', `Step ${this.step} execution failed (${summary}): ${this.lastError}`);
            this.pushHistory(
              {
                step: this.step,
                actionSummary: summary,
                outcome: 'error',
                detail: this.lastError
              },
              config.historyLimit
            );
            this.pushRecentFrame(
              {
                step: this.step,
                imageBuffer: frame.sentBuffer,
                imageWidth: frame.sentWidth ?? frame.width,
                imageHeight: frame.sentHeight ?? frame.height,
                actionSummary: summary,
                outcome: 'error',
                detail: this.lastError
              },
              config.historyImageCount
            );
            this.logEvent(sessionId, 'action_error', {
              action: redactActionForLog(action, safety.containsPotentialSecret),
              statusText: modelRes.status,
              outcome: 'error',
              latencyMs: modelRes.latencyMs,
              usage: modelRes.usage,
              error: this.lastError,
              notes: execResult.notes,
              screenshotPath
            });

            // Fail closed immediately on display change or worker crash
            if (
              /display geometry changed|worker exited|worker process is not running/i.test(this.lastError)
            ) {
              this.finishSession(sessionId, 'ERROR', this.lastError, true);
              return;
            }
          } else {
            const outcomeLabel = config.dryRun ? 'dry_run' : 'ok';
            this.emitActivity(
              'action',
              `Step ${this.step}: ${summary}${config.dryRun ? ' [DRY-RUN]' : ''} — ${this.lastStatusText}`
            );
            this.pushHistory(
              {
                step: this.step,
                actionSummary: summary,
                outcome: outcomeLabel
              },
              config.historyLimit
            );
            this.pushRecentFrame(
              {
                step: this.step,
                imageBuffer: frame.sentBuffer,
                imageWidth: frame.sentWidth ?? frame.width,
                imageHeight: frame.sentHeight ?? frame.height,
                actionSummary: summary,
                outcome: outcomeLabel
              },
              config.historyImageCount
            );
            this.logEvent(sessionId, 'action_executed', {
              action: redactActionForLog(action, safety.containsPotentialSecret),
              statusText: modelRes.status,
              outcome: outcomeLabel,
              latencyMs: modelRes.latencyMs,
              usage: modelRes.usage,
              notes: execResult.notes,
              screenshotPath
            });
          }

          // Wait briefly for UI settling after live OS action
          if (!config.dryRun && config.uiSettleMs > 0) {
            await cancellableSleep(config.uiSettleMs, stepSignal);
          }
        } catch (err) {
          if (err instanceof ActionCancelledError) {
            continue;
          }
          const msg = redactSecretsInString(err instanceof Error ? err.message : String(err));
          this.lastError = msg;
          this.finishSession(sessionId, 'ERROR', `Unexpected loop failure: ${msg}`, true);
          return;
        } finally {
          linked.cleanup();
        }
      }
    } finally {
      // Ensure we leave clean held-input state if the loop exited unexpectedly
      if (this.activeSessionId === sessionId) {
        this.activeSessionId = null;
      }
    }
  }

  private async lookupCurrentMonitor(monitorId: string): Promise<MonitorInfo | null | 'MISSING'> {
    if (!this.deps.getCurrentMonitor) return null;
    const found = await this.deps.getCurrentMonitor(monitorId);
    return found === null ? 'MISSING' : found;
  }

  private async failStopFromLoop(sessionId: string, reason: string): Promise<void> {
    this.activeSessionId = null;
    this.recentFrames = [];
    this.stopReason = reason;
    this.stoppedAtMs = Date.now();
    await this.deps.executor.emergencyReleaseAll(true).catch(() => {});
    this.transitionState('STOPPED');
    this.emitActivity('warn', `Session stopped: ${reason}`);
    this.logEvent(sessionId, 'session_stopped', { stopReason: reason });
  }

  private finishSession(
    sessionId: string,
    finalState: 'DONE' | 'STOPPED' | 'ERROR',
    reason: string,
    isError = false
  ): void {
    if (this.activeSessionId !== sessionId) return;
    this.activeSessionId = null;
    this.recentFrames = [];
    this.stoppedAtMs = Date.now();
    this.stopReason = reason;
    if (isError) {
      this.lastError = reason;
    }
    this.transitionState(finalState);
    this.emitActivity(isError ? 'error' : 'info', `Session ${finalState}: ${reason}`);
    this.logEvent(sessionId, `session_${finalState.toLowerCase()}`, {
      stopReason: reason,
      error: isError ? reason : undefined
    });
  }

  private transitionState(next: AgentState): void {
    this.state = next;
    this.emitStateChange();
  }

  private emitStateChange(): void {
    this.deps.onStateChange?.(this.getSnapshot());
  }

  private emitActivity(level: ActivityEvent['level'], message: string): void {
    this.deps.onActivity?.({
      timestamp: new Date().toISOString(),
      sessionId: this.activeSessionId ?? this.lastSessionId,
      step: this.step,
      level,
      message: redactSecretsInString(message)
    });
  }

  private logEvent(
    sessionId: string,
    event: string,
    extra?: Partial<Omit<import('./safety.js').SessionLogRecord, 'timestamp' | 'sessionId' | 'step' | 'event' | 'state' | 'model'>>
  ): void {
    this.logger.append({
      timestamp: new Date().toISOString(),
      sessionId,
      step: this.step,
      event,
      state: this.state,
      model: this.deps.modelClient.model,
      ...extra
    });
  }
}
