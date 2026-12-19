import { performance } from 'node:perf_hooks';
import {
  hasNonAsciiCharacters,
  isModifierKey,
  parseAgentAction,
  type AgentAction,
  type AllowedKeyName
} from './actions.js';
import {
  isMonitorGeometryEqual,
  isPointInRect,
  mapNormalizedToMonitor,
  type InputCoordinateSpace,
  type MappedMonitorPoint,
  type MonitorInfo,
  type Rect
} from './monitors.js';
import type { NativeInputAdapter } from './nut-worker-client.js';

export interface ActionExecutionContext {
  monitor: MonitorInfo;
  imageWidth: number;
  imageHeight: number;
  inputSpace: InputCoordinateSpace;
  /** Optional fresh monitor snapshot to detect display geometry changes before acting. */
  currentMonitor?: MonitorInfo;
  /** Rectangles in input coordinate space (e.g., overlay or control window) that the agent must not click. */
  excludedRects?: readonly Rect[];
  /** Dry-run validates & maps coordinates without executing any OS input. */
  dryRun?: boolean;
  /** Allow clipboard paste fallback for Unicode or long text. Default: true. */
  allowClipboardPaste?: boolean;
  /** Character length threshold above which clipboard paste is used when allowed. Default: 80. */
  clipboardLengthThreshold?: number;
  /** Cancellation signal checked before each primitive and between bounded substeps. */
  signal?: AbortSignal;
}

export interface ActionExecutionResult {
  ok: boolean;
  action: AgentAction | null;
  dryRun: boolean;
  cancelled: boolean;
  durationMs: number;
  mappedPoints?: MappedMonitorPoint[];
  /** Notes disclosing behavior such as clipboard fallback/preservation limitations. */
  notes: string[];
  error?: string;
}

export interface DesktopActionExecutorOptions {
  /** Delay between individual keyboard characters in ms (default 12ms). */
  typeCharDelayMs?: number;
  /** Substep interval for interpolated drag in ms (default 16ms). */
  dragStepIntervalMs?: number;
  /** Hold duration for key chords in ms (default 25ms). */
  keyChordHoldMs?: number;
  /** Settle delay after Ctrl+V paste before restoring clipboard in ms (default 75ms). */
  pasteSettleMs?: number;
}

export class ActionCancelledError extends Error {
  constructor(message = 'Action cancelled') {
    super(message);
    this.name = 'ActionCancelledError';
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ActionCancelledError();
  }
}

/**
 * Sleep that resolves early by rejecting with ActionCancelledError when signal aborts.
 */
export function cancellableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return signal?.aborted ? Promise.reject(new ActionCancelledError()) : Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(new ActionCancelledError());
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ActionCancelledError());
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function orderChordKeys(keys: readonly AllowedKeyName[]): AllowedKeyName[] {
  const modifiers = keys.filter((k) => isModifierKey(k));
  const primary = keys.filter((k) => !isModifierKey(k));
  return [...modifiers, ...primary];
}

/**
 * Serialized, cancellable desktop action executor.
 * Guarantees:
 * - Strict Zod validation before any OS action.
 * - Selected-monitor DPI coordinate mapping with fail-closed geometry checks.
 * - Exclusion-zone enforcement (prevents clicking overlay/control windows).
 * - Cancellation checks before every primitive and between bounded substeps.
 * - Release of all held keys and mouse buttons in `finally`.
 * - Serialized execution with explicit quiescence tracking.
 */
export class DesktopActionExecutor {
  private readonly adapter: NativeInputAdapter;
  private readonly typeCharDelayMs: number;
  private readonly dragStepIntervalMs: number;
  private readonly keyChordHoldMs: number;
  private readonly pasteSettleMs: number;

  private activeRun: Promise<unknown> | null = null;

  constructor(adapter: NativeInputAdapter, options?: DesktopActionExecutorOptions) {
    this.adapter = adapter;
    this.typeCharDelayMs = options?.typeCharDelayMs ?? 12;
    this.dragStepIntervalMs = options?.dragStepIntervalMs ?? 16;
    this.keyChordHoldMs = options?.keyChordHoldMs ?? 25;
    this.pasteSettleMs = options?.pasteSettleMs ?? 75;
  }

  public isBusy(): boolean {
    return this.activeRun !== null;
  }

  public async waitForQuiescent(): Promise<void> {
    if (this.activeRun) {
      try {
        await this.activeRun;
      } catch {
        // Ignore error from previous run while awaiting quiescence
      }
    }
  }

  public async emergencyReleaseAll(forceModifiers = true): Promise<void> {
    await this.adapter.releaseAll(forceModifiers);
  }

  /**
   * Validates and executes a single action. Rejects concurrent invocations while busy.
   */
  public async execute(rawAction: unknown, ctx: ActionExecutionContext): Promise<ActionExecutionResult> {
    if (this.activeRun !== null) {
      return {
        ok: false,
        action: null,
        dryRun: Boolean(ctx.dryRun),
        cancelled: false,
        durationMs: 0,
        notes: [],
        error: 'Executor is busy; input actions must be strictly serialized'
      };
    }

    const runPromise = this.executeInternal(rawAction, ctx);
    this.activeRun = runPromise;
    try {
      return await runPromise;
    } finally {
      if (this.activeRun === runPromise) {
        this.activeRun = null;
      }
    }
  }

  private async executeInternal(
    rawAction: unknown,
    ctx: ActionExecutionContext
  ): Promise<ActionExecutionResult> {
    const start = performance.now();
    const dryRun = Boolean(ctx.dryRun);
    const notes: string[] = [];

    const validated = parseAgentAction(rawAction);
    if (!validated.ok) {
      return {
        ok: false,
        action: null,
        dryRun,
        cancelled: false,
        durationMs: Math.round(performance.now() - start),
        notes,
        error: validated.error
      };
    }
    const action = validated.action;

    if (ctx.signal?.aborted) {
      return {
        ok: false,
        action,
        dryRun,
        cancelled: true,
        durationMs: Math.round(performance.now() - start),
        notes,
        error: 'Action cancelled before execution'
      };
    }

    // Fail closed if display geometry changed since capture
    if (ctx.currentMonitor && !isMonitorGeometryEqual(ctx.monitor, ctx.currentMonitor)) {
      return {
        ok: false,
        action,
        dryRun,
        cancelled: false,
        durationMs: Math.round(performance.now() - start),
        notes,
        error: 'Display geometry changed since screenshot capture; refusing to execute stale coordinates'
      };
    }

    // Pre-map and validate any coordinate-bearing actions before touching the OS
    const mappedPoints: MappedMonitorPoint[] = [];
    const mapAndCheck = (x: number, y: number): { ok: true; mapped: MappedMonitorPoint } | { ok: false; error: string } => {
      const res = mapNormalizedToMonitor(x, y, ctx.monitor, ctx.imageWidth, ctx.imageHeight, ctx.inputSpace);
      if (!res.ok) return res;

      if (ctx.excludedRects && ctx.excludedRects.length > 0) {
        for (const rect of ctx.excludedRects) {
          if (isPointInRect(res.mapped.input, rect)) {
            return {
              ok: false,
              error: `Target coordinate (${res.mapped.input.x}, ${res.mapped.input.y}) intersects an excluded UI region (${rect.x},${rect.y} ${rect.width}x${rect.height})`
            };
          }
        }
      }
      return res;
    };

    if (
      action.type === 'click' ||
      action.type === 'double_click' ||
      action.type === 'right_click' ||
      action.type === 'move'
    ) {
      const mapped = mapAndCheck(action.x, action.y);
      if (!mapped.ok) {
        return {
          ok: false,
          action,
          dryRun,
          cancelled: false,
          durationMs: Math.round(performance.now() - start),
          notes,
          error: mapped.error
        };
      }
      mappedPoints.push(mapped.mapped);
    } else if (action.type === 'drag') {
      const fromMapped = mapAndCheck(action.fromX, action.fromY);
      if (!fromMapped.ok) {
        return {
          ok: false,
          action,
          dryRun,
          cancelled: false,
          durationMs: Math.round(performance.now() - start),
          notes,
          error: fromMapped.error
        };
      }
      const toMapped = mapAndCheck(action.toX, action.toY);
      if (!toMapped.ok) {
        return {
          ok: false,
          action,
          dryRun,
          cancelled: false,
          durationMs: Math.round(performance.now() - start),
          notes,
          error: toMapped.error
        };
      }
      mappedPoints.push(fromMapped.mapped, toMapped.mapped);
    } else if (action.type === 'scroll' && action.x !== undefined && action.y !== undefined) {
      const mapped = mapAndCheck(action.x, action.y);
      if (!mapped.ok) {
        return {
          ok: false,
          action,
          dryRun,
          cancelled: false,
          durationMs: Math.round(performance.now() - start),
          notes,
          error: mapped.error
        };
      }
      mappedPoints.push(mapped.mapped);
    }

    if (dryRun) {
      notes.push('Dry-run mode: validated action and mapped coordinates with zero OS input.');
      return {
        ok: true,
        action,
        dryRun: true,
        cancelled: false,
        durationMs: Math.round(performance.now() - start),
        mappedPoints: mappedPoints.length > 0 ? mappedPoints : undefined,
        notes
      };
    }

    try {
      switch (action.type) {
        case 'click': {
          const pt = mappedPoints[0]!.input;
          throwIfAborted(ctx.signal);
          await this.adapter.setMousePos(pt.x, pt.y);
          throwIfAborted(ctx.signal);
          await this.adapter.clickMouseBtn('left');
          break;
        }

        case 'double_click': {
          const pt = mappedPoints[0]!.input;
          throwIfAborted(ctx.signal);
          await this.adapter.setMousePos(pt.x, pt.y);
          throwIfAborted(ctx.signal);
          await this.adapter.doubleClickMouseBtn('left');
          break;
        }

        case 'right_click': {
          const pt = mappedPoints[0]!.input;
          throwIfAborted(ctx.signal);
          await this.adapter.setMousePos(pt.x, pt.y);
          throwIfAborted(ctx.signal);
          await this.adapter.clickMouseBtn('right');
          break;
        }

        case 'move': {
          const pt = mappedPoints[0]!.input;
          throwIfAborted(ctx.signal);
          await this.adapter.setMousePos(pt.x, pt.y);
          break;
        }

        case 'drag': {
          const from = mappedPoints[0]!.input;
          const to = mappedPoints[1]!.input;
          await this.executeDrag(from.x, from.y, to.x, to.y, action.durationMs, ctx.signal);
          break;
        }

        case 'scroll': {
          if (mappedPoints.length > 0) {
            const pt = mappedPoints[0]!.input;
            throwIfAborted(ctx.signal);
            await this.adapter.setMousePos(pt.x, pt.y);
          }
          await this.executeScroll(action.dx, action.dy, ctx.signal);
          break;
        }

        case 'type': {
          const allowClipboard = ctx.allowClipboardPaste ?? true;
          const threshold = ctx.clipboardLengthThreshold ?? 80;
          await this.executeType(action.text, allowClipboard, threshold, notes, ctx.signal);
          break;
        }

        case 'press': {
          await this.executeKeyChord(action.keys, ctx.signal);
          break;
        }

        case 'wait': {
          await cancellableSleep(action.ms, ctx.signal);
          break;
        }

        case 'ask_user':
        case 'done': {
          // Non-input control actions
          break;
        }
      }

      return {
        ok: true,
        action,
        dryRun: false,
        cancelled: false,
        durationMs: Math.round(performance.now() - start),
        mappedPoints: mappedPoints.length > 0 ? mappedPoints : undefined,
        notes
      };
    } catch (err) {
      const isCancelled = err instanceof ActionCancelledError;
      return {
        ok: false,
        action,
        dryRun: false,
        cancelled: isCancelled,
        durationMs: Math.round(performance.now() - start),
        mappedPoints: mappedPoints.length > 0 ? mappedPoints : undefined,
        notes,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  private async executeDrag(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    durationMs: number,
    signal?: AbortSignal
  ): Promise<void> {
    throwIfAborted(signal);
    await this.adapter.setMousePos(fromX, fromY);
    throwIfAborted(signal);

    let buttonHeld = false;
    try {
      await this.adapter.pressMouseBtn('left');
      buttonHeld = true;

      const steps = Math.max(4, Math.min(120, Math.ceil(durationMs / this.dragStepIntervalMs)));
      const stepDelay = Math.max(1, Math.floor(durationMs / steps));

      for (let i = 1; i <= steps; i++) {
        throwIfAborted(signal);
        const t = i / steps;
        const cx = Math.round(fromX + (toX - fromX) * t);
        const cy = Math.round(fromY + (toY - fromY) * t);
        await this.adapter.setMousePos(cx, cy);
        if (i < steps) {
          await cancellableSleep(stepDelay, signal);
        }
      }
    } finally {
      if (buttonHeld) {
        try {
          await this.adapter.releaseMouseBtn('left');
        } catch {
          // Fallback full release if individual release fails
          await this.adapter.releaseAll(false).catch(() => {});
        }
      }
    }
  }

  private async executeScroll(dx: number, dy: number, signal?: AbortSignal): Promise<void> {
    const chunkSize = 4;
    let remX = dx;
    let remY = dy;

    while (remX !== 0 || remY !== 0) {
      throwIfAborted(signal);
      const stepX = remX === 0 ? 0 : Math.sign(remX) * Math.min(Math.abs(remX), chunkSize);
      const stepY = remY === 0 ? 0 : Math.sign(remY) * Math.min(Math.abs(remY), chunkSize);
      await this.adapter.scroll(stepX, stepY);
      remX -= stepX;
      remY -= stepY;
      if (remX !== 0 || remY !== 0) {
        await cancellableSleep(15, signal);
      }
    }
  }

  private async executeKeyChord(keys: readonly AllowedKeyName[], signal?: AbortSignal): Promise<void> {
    const ordered = orderChordKeys(keys);
    const pressed: AllowedKeyName[] = [];

    try {
      for (const key of ordered) {
        throwIfAborted(signal);
        await this.adapter.pressKey(key);
        pressed.push(key);
      }

      await cancellableSleep(this.keyChordHoldMs, signal);
    } finally {
      for (let i = pressed.length - 1; i >= 0; i--) {
        const key = pressed[i]!;
        try {
          await this.adapter.releaseKey(key);
        } catch {
          await this.adapter.releaseAll(true).catch(() => {});
        }
      }
    }
  }

  private async executeType(
    text: string,
    allowClipboardPaste: boolean,
    clipboardLengthThreshold: number,
    notes: string[],
    signal?: AbortSignal
  ): Promise<void> {
    const nonAscii = hasNonAsciiCharacters(text);
    const shouldUseClipboard =
      allowClipboardPaste && (nonAscii || text.length >= clipboardLengthThreshold);

    if (shouldUseClipboard) {
      await this.executeClipboardPaste(text, nonAscii, notes, signal);
      return;
    }

    if (nonAscii && !allowClipboardPaste) {
      notes.push(
        'Clipboard paste is disabled; typing non-ASCII text directly via OS keyboard layout may drop or alter Unicode characters on Windows.'
      );
    }

    for (const ch of text) {
      throwIfAborted(signal);
      if (ch === '\r') {
        continue;
      }
      if (ch === '\n') {
        await this.executeKeyChord(['Enter'], signal);
      } else if (ch === '\t') {
        await this.executeKeyChord(['Tab'], signal);
      } else {
        await this.adapter.typeChar(ch);
      }

      if (this.typeCharDelayMs > 0) {
        await cancellableSleep(this.typeCharDelayMs, signal);
      }
    }
  }

  private async executeClipboardPaste(
    text: string,
    nonAscii: boolean,
    notes: string[],
    signal?: AbortSignal
  ): Promise<void> {
    throwIfAborted(signal);
    const prior = await this.adapter.getClipboard();
    const canRestorePrior = prior.available && typeof prior.text === 'string';

    notes.push(
      nonAscii
        ? 'Used clipboard paste (Ctrl+V) for Unicode text.'
        : 'Used clipboard paste (Ctrl+V) for long text.'
    );
    if (!canRestorePrior) {
      notes.push(
        'Prior clipboard was empty or non-text (e.g., image/files); only plain-text clipboard preservation is supported.'
      );
    }

    let clipboardModified = false;
    try {
      throwIfAborted(signal);
      await this.adapter.setClipboard(text);
      clipboardModified = true;

      throwIfAborted(signal);
      await this.executeKeyChord(['Ctrl', 'V'], signal);

      // Give target application brief time to read the clipboard before restoring
      await cancellableSleep(this.pasteSettleMs, signal);
    } finally {
      if (clipboardModified && canRestorePrior) {
        try {
          await this.adapter.setClipboard(prior.text!);
          notes.push('Restored prior plain-text clipboard.');
        } catch {
          notes.push('Failed to restore prior clipboard text.');
        }
      }
    }
  }
}
