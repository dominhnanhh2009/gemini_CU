import { describe, expect, it } from 'vitest';
import {
  AgentController,
  assessActionSafety,
  buildAgentContentParts,
  buildAgentSystemPrompt,
  buildAgentUserPrompt,
  EMERGENCY_SHORTCUT_ACCELERATOR,
  EmergencyHotkeyManager,
  parseAgentModelText,
  redactActionForLog,
  redactSecretsInString,
  type AgentModelClient,
  type AgentModelRequest,
  type AgentModelResult,
  type GlobalShortcutApi,
  type PreviousStepImage
} from '../src/agent/index.js';
import {
  DesktopActionExecutor,
  type AllowedKeyName,
  type CapturedMonitorFrame,
  type ClipboardReadResult,
  type MonitorInfo,
  type MouseButtonName,
  type NativeInputAdapter,
  type ReleaseAllResult
} from '../src/desktop/index.js';

const MONITOR: MonitorInfo = {
  id: '\\\\.\\DISPLAY1',
  name: 'DISPLAY1 (1920x1080 @ 100%) [Primary]',
  electronId: 1,
  screenshotId: '\\\\.\\DISPLAY1',
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  physicalBounds: { x: 0, y: 0, width: 1920, height: 1080 },
  scaleFactor: 1,
  isPrimary: true
};

const DUMMY_PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function fakeCapture(): Promise<CapturedMonitorFrame> {
  return Promise.resolve({
    rawBuffer: DUMMY_PNG,
    sentBuffer: DUMMY_PNG,
    width: 1920,
    height: 1080,
    captureSpace: 'physical',
    monitor: MONITOR,
    capturedAtMs: Date.now()
  });
}

class MockAdapter implements NativeInputAdapter {
  public readonly ops: Array<{ op: string; args: unknown[]; timeMs: number }> = [];
  public readonly heldButtons = new Set<MouseButtonName>();
  public readonly heldKeys: AllowedKeyName[] = [];
  public onOp?: (op: string, count: number) => void;

  private log(op: string, ...args: unknown[]): void {
    this.ops.push({ op, args, timeMs: performance.now() });
    this.onOp?.(op, this.ops.length);
  }

  async getScreenSize() {
    this.log('getScreenSize');
    return { width: 1920, height: 1080 };
  }
  async getMousePos() {
    this.log('getMousePos');
    return { x: 0, y: 0 };
  }
  async setMousePos(x: number, y: number) {
    this.log('setMousePos', x, y);
  }
  async clickMouseBtn(b: MouseButtonName) {
    this.log('clickMouseBtn', b);
  }
  async doubleClickMouseBtn(b: MouseButtonName) {
    this.log('doubleClickMouseBtn', b);
  }
  async pressMouseBtn(b: MouseButtonName) {
    this.log('pressMouseBtn', b);
    this.heldButtons.add(b);
  }
  async releaseMouseBtn(b: MouseButtonName) {
    this.log('releaseMouseBtn', b);
    this.heldButtons.delete(b);
  }
  async scroll(dx: number, dy: number) {
    this.log('scroll', dx, dy);
  }
  async pressKey(k: AllowedKeyName) {
    this.log('pressKey', k);
    this.heldKeys.push(k);
  }
  async releaseKey(k: AllowedKeyName) {
    this.log('releaseKey', k);
    const i = this.heldKeys.lastIndexOf(k);
    if (i !== -1) this.heldKeys.splice(i, 1);
  }
  async typeChar(c: string) {
    this.log('typeChar', c);
  }
  async getClipboard(): Promise<ClipboardReadResult> {
    this.log('getClipboard');
    return { available: true, text: 'prior' };
  }
  async setClipboard(t: string) {
    this.log('setClipboard', t);
  }
  async releaseAll(forceModifiers = false): Promise<ReleaseAllResult> {
    this.log('releaseAll', forceModifiers);
    const b = this.heldButtons.size;
    const k = this.heldKeys.length;
    this.heldButtons.clear();
    this.heldKeys.length = 0;
    return { releasedButtonsCount: b, releasedKeysCount: k, forcedModifiers: forceModifiers };
  }
  async shutdown() {
    this.log('shutdown');
  }
}

class FakeGlobalShortcut implements GlobalShortcutApi {
  public shouldFail = false;
  public readonly registeredMap = new Map<string, () => void>();

  register(accel: string, cb: () => void): boolean {
    if (this.shouldFail) return false;
    this.registeredMap.set(accel, cb);
    return true;
  }
  isRegistered(accel: string): boolean {
    return this.registeredMap.has(accel);
  }
  unregister(accel: string): void {
    this.registeredMap.delete(accel);
  }
  trigger(accel = EMERGENCY_SHORTCUT_ACCELERATOR): void {
    this.registeredMap.get(accel)?.();
  }
}

function waitForCondition(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('Timed out waiting for condition'));
      setTimeout(check, 5);
    };
    check();
  });
}

describe('Safety assessment, redaction, and Gemini response parsing', () => {
  it('validates single-action model JSON and strips null optional fields while rejecting invalid payloads', () => {
    const ok = parseAgentModelText(
      JSON.stringify({
        status: 'Clicking the search field',
        requiresConfirmation: false,
        action: { type: 'click', x: 500, y: 250, dx: null, dy: null, text: null }
      })
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.action).toEqual({ type: 'click', x: 500, y: 250 });
    }

    // Reject col/row, out-of-range, emergency shortcut, malformed JSON
    expect(
      parseAgentModelText(JSON.stringify({ status: 'bad', action: { type: 'click', col: 5, row: 2 } })).ok
    ).toBe(false);
    expect(
      parseAgentModelText(JSON.stringify({ status: 'bad', action: { type: 'click', x: 1001, y: 500 } })).ok
    ).toBe(false);
    expect(
      parseAgentModelText(
        JSON.stringify({ status: 'bad', action: { type: 'press', keys: ['Ctrl', 'Shift', 'F12'] } })
      ).ok
    ).toBe(false);
    expect(parseAgentModelText('{not-json').ok).toBe(false);
  });

  it('flags sensitive actions and redacts secrets/tokens', () => {
    expect(assessActionSafety({ type: 'press', keys: ['Shift', 'Delete'] }, 'Remove file').requiresConfirmation).toBe(
      true
    );
    expect(assessActionSafety({ type: 'click', x: 100, y: 100 }, 'Click Send Email button').requiresConfirmation).toBe(
      true
    );
    const keyAssess = assessActionSafety(
      { type: 'type', text: 'AIzaSyDummySecretKey123456789012345' },
      'Enter key'
    );
    expect(keyAssess.requiresConfirmation).toBe(true);
    expect(keyAssess.containsPotentialSecret).toBe(true);

    const redacted = redactActionForLog({ type: 'type', text: 'AIzaSyDummySecretKey123456789012345' });
    expect(String(redacted.text)).toContain('[REDACTED');
    expect(redactSecretsInString('Error with AIzaSyDummySecretKey123456789012345 failed')).not.toContain('AIza');

    // Confirmation levels: strict vs balanced vs off
    expect(
      assessActionSafety(
        { type: 'type', text: 'hello' },
        'Type the message into ChatGPT',
        false,
        undefined,
        'strict'
      ).requiresConfirmation
    ).toBe(true);
    expect(
      assessActionSafety(
        { type: 'type', text: 'hello' },
        'Type the message into ChatGPT',
        false,
        undefined,
        'balanced'
      ).requiresConfirmation
    ).toBe(false);
    // Balanced still guards secrets, destructive chords, and model-flagged irreversible actions
    expect(
      assessActionSafety(
        { type: 'type', text: 'AIzaSyDummySecretKey123456789012345' },
        'Enter API key',
        false,
        undefined,
        'balanced'
      ).requiresConfirmation
    ).toBe(true);
    expect(
      assessActionSafety({ type: 'press', keys: ['Shift', 'Delete'] }, 'Delete', false, undefined, 'balanced')
        .requiresConfirmation
    ).toBe(true);
    expect(
      assessActionSafety({ type: 'click', x: 100, y: 100 }, 'Confirm', true, 'Irreversible', 'balanced')
        .requiresConfirmation
    ).toBe(true);
    // Off bypasses confirmation prompts while preserving secret detection for log redaction
    const offSecret = assessActionSafety(
      { type: 'type', text: 'AIzaSyDummySecretKey123456789012345' },
      'Enter key',
      true,
      'Secret entry',
      'off'
    );
    expect(offSecret.requiresConfirmation).toBe(false);
    expect(offSecret.containsPotentialSecret).toBe(true);
  });
});

describe('EmergencyHotkeyManager fail-closed behavior', () => {
  it('disables Start when Ctrl+Shift+F12 registration fails and allows Start when registered', () => {
    const fakeGs = new FakeGlobalShortcut();
    fakeGs.shouldFail = true;
    const hotkey = new EmergencyHotkeyManager(fakeGs);

    const failRes = hotkey.register(() => {});
    expect(failRes.registered).toBe(false);
    expect(hotkey.isRegistered()).toBe(false);

    const adapter = new MockAdapter();
    const controller = new AgentController({
      modelClient: {
        model: 'mock-model',
        nextAction: async () => ({
          ok: true,
          model: 'mock-model',
          status: 'done',
          requiresConfirmation: false,
          action: { type: 'done', message: 'ok' },
          rawText: '{}',
          latencyMs: 1,
          usage: null
        })
      },
      executor: new DesktopActionExecutor(adapter),
      captureFrame: fakeCapture,
      verifyHotkeyRegistered: () => hotkey.verifyStillRegistered()
    });

    expect(controller.canStart()).toBe(false);
    expect(controller.start({ task: 'Test', monitor: MONITOR, inputSpace: 'physical' }).ok).toBe(false);

    // Succeed registration -> Start is enabled
    fakeGs.shouldFail = false;
    const okRes = hotkey.register(() => {
      void controller.stop('Global shortcut Ctrl+Shift+F12');
    });
    expect(okRes.registered).toBe(true);
    expect(controller.canStart()).toBe(true);
  });
});

describe('AgentController lifecycle, pacing, confirmation, and STOP guarantees', () => {
  it('completes a dry-run session with bounded history and zero OS input', async () => {
    const adapter = new MockAdapter();
    const seenHistoryLengths: number[] = [];
    let callNum = 0;

    const modelClient: AgentModelClient = {
      model: 'mock-gemini',
      async nextAction(req: AgentModelRequest): Promise<AgentModelResult> {
        callNum++;
        seenHistoryLengths.push(req.history.length);
        if (callNum <= 4) {
          return {
            ok: true,
            model: 'mock-gemini',
            status: `Step ${callNum}`,
            requiresConfirmation: false,
            action: { type: 'click', x: 100 * callNum, y: 200 },
            rawText: '{}',
            latencyMs: 5,
            usage: { promptTokens: 100, candidatesTokens: 20, totalTokens: 120 }
          };
        }
        return {
          ok: true,
          model: 'mock-gemini',
          status: 'Finished',
          requiresConfirmation: false,
          action: { type: 'done', message: 'Task complete' },
          rawText: '{}',
          latencyMs: 5,
          usage: { promptTokens: 100, candidatesTokens: 15, totalTokens: 115 }
        };
      }
    };

    const controller = new AgentController({
      modelClient,
      executor: new DesktopActionExecutor(adapter),
      captureFrame: fakeCapture,
      verifyHotkeyRegistered: () => true
    });

    const startRes = controller.start({
      task: 'Dry-run test',
      monitor: MONITOR,
      inputSpace: 'physical',
      dryRun: true,
      requestIntervalMs: 0,
      uiSettleMs: 0,
      historyLimit: 2
    });
    expect(startRes.ok).toBe(true);

    await waitForCondition(() => controller.getState() === 'DONE');
    const snap = controller.getSnapshot();
    expect(snap.step).toBe(5);
    expect(snap.totalTokens.totalTokens).toBe(595);
    // History length was bounded at historyLimit = 2
    expect(seenHistoryLengths).toEqual([0, 1, 2, 2, 2]);
    // Zero OS input calls during dry-run
    expect(adapter.ops).toHaveLength(0);
  });

  it('pauses for confirmation on sensitive actions and skips OS input when rejected', async () => {
    const adapter = new MockAdapter();
    let step = 0;
    const modelClient: AgentModelClient = {
      model: 'mock-gemini',
      async nextAction(): Promise<AgentModelResult> {
        step++;
        if (step === 1) {
          return {
            ok: true,
            model: 'mock-gemini',
            status: 'Click Delete button to permanently erase file',
            requiresConfirmation: true,
            confirmationReason: 'Permanent deletion',
            action: { type: 'click', x: 500, y: 500 },
            rawText: '{}',
            latencyMs: 5,
            usage: null
          };
        }
        return {
          ok: true,
          model: 'mock-gemini',
          status: 'Stopping after user rejected',
          requiresConfirmation: false,
          action: { type: 'done', message: 'Did not delete' },
          rawText: '{}',
          latencyMs: 5,
          usage: null
        };
      }
    };

    const controller = new AgentController({
      modelClient,
      executor: new DesktopActionExecutor(adapter),
      captureFrame: fakeCapture,
      verifyHotkeyRegistered: () => true
    });

    controller.start({
      task: 'Clean up',
      monitor: MONITOR,
      inputSpace: 'physical',
      dryRun: false,
      requestIntervalMs: 0,
      uiSettleMs: 0
    });

    await waitForCondition(() => controller.getState() === 'AWAITING_CONFIRMATION');
    expect(controller.getSnapshot().pendingConfirmation?.kind).toBe('sensitive_action');
    expect(adapter.ops).toHaveLength(0);

    // Reject sensitive action
    controller.respondToConfirmation(false, 'Do not delete');
    await waitForCondition(() => controller.getState() === 'DONE');
    expect(adapter.ops).toHaveLength(0);
  });

  it('STOP during API wait AND delayed/late response: discards late response with zero OS input', async () => {
    const adapter = new MockAdapter();
    let resolveLateResponse!: (res: AgentModelResult) => void;
    let inApiWait = false;

    const modelClient: AgentModelClient = {
      model: 'mock-gemini',
      nextAction(): Promise<AgentModelResult> {
        inApiWait = true;
        // Deliberately ignores AbortSignal to prove late-response rejection works even if HTTP doesn't abort
        return new Promise<AgentModelResult>((resolve) => {
          resolveLateResponse = resolve;
        });
      }
    };

    const controller = new AgentController({
      modelClient,
      executor: new DesktopActionExecutor(adapter),
      captureFrame: fakeCapture,
      verifyHotkeyRegistered: () => true
    });

    controller.start({
      task: 'Slow API test',
      monitor: MONITOR,
      inputSpace: 'physical',
      dryRun: false,
      requestIntervalMs: 0,
      uiSettleMs: 0
    });

    await waitForCondition(() => inApiWait);

    // Trigger STOP while API call is still pending
    const stopPromise = controller.stop('Emergency stop during API wait');

    // Simulate delayed response arriving 40ms AFTER STOP was triggered
    await new Promise((r) => setTimeout(r, 40));
    resolveLateResponse({
      ok: true,
      model: 'mock-gemini',
      status: 'Late click that MUST be discarded',
      requiresConfirmation: false,
      action: { type: 'click', x: 500, y: 500 },
      rawText: '{}',
      latencyMs: 50,
      usage: null
    });

    const stopRes = await stopPromise;
    expect(stopRes.stopped).toBe(true);
    expect(controller.getState()).toBe('STOPPED');

    // Wait an extra 50ms to confirm ZERO subsequent OS clicks occurred
    await new Promise((r) => setTimeout(r, 50));
    const inputOps = adapter.ops.filter((o) => o.op !== 'releaseAll');
    expect(inputOps).toHaveLength(0);
  });

  it('STOP during PAUSE and pause/resume requiring fresh capture', async () => {
    const adapter = new MockAdapter();
    let captureCount = 0;
    let reqCount = 0;
    let firstReqStarted = false;

    const modelClient: AgentModelClient = {
      model: 'mock-gemini',
      nextAction(req: AgentModelRequest): Promise<AgentModelResult> {
        reqCount++;
        if (reqCount === 1) {
          firstReqStarted = true;
          return new Promise<AgentModelResult>((resolve) => {
            req.signal?.addEventListener('abort', () => {
              resolve({
                ok: false,
                model: 'mock-gemini',
                errorType: 'cancelled',
                errorMessage: 'Aborted on pause',
                httpStatus: null,
                rawText: null,
                latencyMs: 10,
                usage: null
              });
            });
          });
        }
        return new Promise<AgentModelResult>(() => {
          // Stay pending on 2nd request until paused/stopped
        });
      }
    };

    const controller = new AgentController({
      modelClient,
      executor: new DesktopActionExecutor(adapter),
      captureFrame: async () => {
        captureCount++;
        return fakeCapture();
      },
      verifyHotkeyRegistered: () => true
    });

    controller.start({
      task: 'Pause test',
      monitor: MONITOR,
      inputSpace: 'physical',
      dryRun: false,
      requestIntervalMs: 0,
      uiSettleMs: 0
    });

    await waitForCondition(() => firstReqStarted);
    expect(captureCount).toBe(1);

    // Pause during 1st API request
    expect(controller.pause()).toBe(true);
    expect(controller.getState()).toBe('PAUSED');

    // Resume must perform a FRESH screenshot capture (captureCount becomes 2)
    expect(controller.resume().ok).toBe(true);
    await waitForCondition(() => captureCount === 2 && reqCount === 2);

    // Pause again, then STOP while paused
    expect(controller.pause()).toBe(true);
    expect(controller.getState()).toBe('PAUSED');

    const stopRes = await controller.stop('Stop while paused');
    expect(stopRes.stopped).toBe(true);
    expect(stopRes.stopLatencyMs).toBeLessThan(100);
    expect(controller.getState()).toBe('STOPPED');
    expect(adapter.ops.filter((o) => o.op !== 'releaseAll')).toHaveLength(0);
  });

  it('STOP during active drag and active type releases held inputs with low latency and no subsequent input', async () => {
    // 1. STOP during active drag
    const dragAdapter = new MockAdapter();
    let dragStepsSeen = 0;
    let dragController!: AgentController;
    let dragStopPromise: Promise<{ stopped: boolean; stopLatencyMs: number }> | null = null;

    dragAdapter.onOp = (op) => {
      if (op === 'setMousePos') {
        dragStepsSeen++;
        if (dragStepsSeen === 4 && !dragStopPromise) {
          dragStopPromise = dragController.stop('Stop mid-drag');
        }
      }
    };

    const dragModel: AgentModelClient = {
      model: 'mock-gemini',
      async nextAction(): Promise<AgentModelResult> {
        return {
          ok: true,
          model: 'mock-gemini',
          status: 'Dragging slider',
          requiresConfirmation: false,
          action: { type: 'drag', fromX: 100, fromY: 100, toX: 900, toY: 900, durationMs: 1000 },
          rawText: '{}',
          latencyMs: 2,
          usage: null
        };
      }
    };

    dragController = new AgentController({
      modelClient: dragModel,
      executor: new DesktopActionExecutor(dragAdapter, { dragStepIntervalMs: 10 }),
      captureFrame: fakeCapture,
      verifyHotkeyRegistered: () => true
    });

    dragController.start({
      task: 'Drag test',
      monitor: MONITOR,
      inputSpace: 'physical',
      dryRun: false,
      requestIntervalMs: 0,
      uiSettleMs: 0
    });

    await waitForCondition(() => dragStopPromise !== null);
    const dragStopRes = await dragStopPromise!;
    expect(dragStopRes.stopped).toBe(true);
    expect(dragStopRes.stopLatencyMs).toBeLessThan(100);
    expect(dragAdapter.heldButtons.size).toBe(0);
    expect(dragAdapter.heldKeys).toHaveLength(0);
    const opsAtDragStop = dragAdapter.ops.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(dragAdapter.ops.length).toBe(opsAtDragStop);

    // 2. STOP during active type
    const typeAdapter = new MockAdapter();
    let typedCount = 0;
    let typeController!: AgentController;
    let typeStopPromise: Promise<{ stopped: boolean; stopLatencyMs: number }> | null = null;

    typeAdapter.onOp = (op) => {
      if (op === 'typeChar') {
        typedCount++;
        if (typedCount === 5 && !typeStopPromise) {
          typeStopPromise = typeController.stop('Stop mid-type');
        }
      }
    };

    const typeModel: AgentModelClient = {
      model: 'mock-gemini',
      async nextAction(): Promise<AgentModelResult> {
        return {
          ok: true,
          model: 'mock-gemini',
          status: 'Typing sample text',
          requiresConfirmation: false,
          action: { type: 'type', text: 'abcdefghijklmnopqrstuvwxyz0123456789' },
          rawText: '{}',
          latencyMs: 2,
          usage: null
        };
      }
    };

    typeController = new AgentController({
      modelClient: typeModel,
      executor: new DesktopActionExecutor(typeAdapter, { typeCharDelayMs: 10 }),
      captureFrame: fakeCapture,
      verifyHotkeyRegistered: () => true
    });

    typeController.start({
      task: 'Type test',
      monitor: MONITOR,
      inputSpace: 'physical',
      dryRun: false,
      requestIntervalMs: 0,
      uiSettleMs: 0
    });

    await waitForCondition(() => typeStopPromise !== null);
    const typeStopRes = await typeStopPromise!;
    expect(typeStopRes.stopped).toBe(true);
    expect(typeStopRes.stopLatencyMs).toBeLessThan(100);
    expect(typedCount).toBe(5);
    expect(typeAdapter.heldKeys).toHaveLength(0);
    const opsAtTypeStop = typeAdapter.ops.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(typeAdapter.ops.length).toBe(opsAtTypeStop);
  });

  it('enforces request pacing, handles 429/invalid JSON, and stops cleanly on shutdown', async () => {
    const adapter = new MockAdapter();
    const requestTimestamps: number[] = [];
    let attempt = 0;

    const modelClient: AgentModelClient = {
      model: 'mock-gemini',
      async nextAction(): Promise<AgentModelResult> {
        requestTimestamps.push(performance.now());
        attempt++;
        if (attempt === 1) {
          return {
            ok: false,
            model: 'mock-gemini',
            errorType: 'invalid_response',
            errorMessage: 'Malformed JSON',
            httpStatus: null,
            rawText: '{bad',
            latencyMs: 5,
            usage: null
          };
        }
        return {
          ok: false,
          model: 'mock-gemini',
          errorType: 'api_error',
          errorMessage: '429 Too Many Requests',
          httpStatus: 429,
          rawText: null,
          latencyMs: 5,
          usage: null
        };
      }
    };

    const controller = new AgentController({
      modelClient,
      executor: new DesktopActionExecutor(adapter),
      captureFrame: fakeCapture,
      verifyHotkeyRegistered: () => true
    });

    controller.start({
      task: 'Pacing and errors test',
      monitor: MONITOR,
      inputSpace: 'physical',
      dryRun: false,
      requestIntervalMs: 60,
      backoff429BaseMs: 30,
      maxConsecutiveErrors: 2,
      uiSettleMs: 0
    });

    await waitForCondition(() => controller.getState() === 'ERROR');
    expect(requestTimestamps).toHaveLength(2);
    expect(requestTimestamps[1]! - requestTimestamps[0]!).toBeGreaterThanOrEqual(45);
    expect(controller.getSnapshot().lastError).toContain('2 consecutive');

    // Shutdown on idle/error state succeeds cleanly
    const shutRes = await controller.shutdown('Test shutdown');
    expect(shutRes.stopped).toBe(true);
  });

  it('instructs the model to describe the intended step in status and recover from failed or repeated clicks', () => {
    const prompt = buildAgentSystemPrompt();
    expect(prompt).toContain('STATUS FIELD:');
    expect(prompt).toContain('NEVER write generic outcome words like "success"');
    expect(prompt).toContain('DESKTOP INTERACTION BEST PRACTICES:');
    expect(prompt).toContain('Window hygiene:');
    expect(prompt).toContain('Text input focus:');
    expect(prompt).toContain('Scrolling to read full content:');
    expect(prompt).toContain('Drag & drop:');
    expect(prompt).toContain('RECOVERY RULES:');

    const excludedHintPrompt = buildAgentUserPrompt({
      task: 'Open Notepad',
      imageBuffer: DUMMY_PNG,
      imageWidth: 1920,
      imageHeight: 1080,
      meshEnabled: true,
      step: 4,
      maxSteps: 30,
      history: [
        {
          step: 3,
          actionSummary: 'click(385, 310)',
          outcome: 'error',
          detail: 'Target coordinate (739, 334) intersects an excluded UI region (580,206 760x620)'
        }
      ]
    });
    expect(excludedHintPrompt).toContain('Recovery hint:');
    expect(excludedHintPrompt).toContain('Do NOT click the exact same coordinates again');

    const repeatHintPrompt = buildAgentUserPrompt({
      task: 'Open Notepad',
      imageBuffer: DUMMY_PNG,
      imageWidth: 1920,
      imageHeight: 1080,
      meshEnabled: true,
      step: 3,
      maxSteps: 30,
      history: [
        { step: 1, actionSummary: 'click(455, 975)', outcome: 'ok' },
        { step: 2, actionSummary: 'click(455, 975)', outcome: 'ok' }
      ]
    });
    expect(repeatHintPrompt).toContain('Recovery hint: The last 2 steps repeated "click(455, 975)"');

    const normalPrompt = buildAgentUserPrompt({
      task: 'Open Notepad',
      imageBuffer: DUMMY_PNG,
      imageWidth: 1920,
      imageHeight: 1080,
      meshEnabled: true,
      step: 2,
      maxSteps: 30,
      history: [{ step: 1, actionSummary: 'click(455, 975)', outcome: 'ok' }]
    });
    expect(normalPrompt).not.toContain('Recovery hint:');
    expect(normalPrompt).toContain('normalized 0..1000 visual ruler overlay: minor lines every 25, major lines & labels every 100');
  });

  it('passes maxImageLongEdge to captureFrame and sends downscaled dimensions to model while mapping clicks to native monitor bounds', async () => {
    const adapter = new MockAdapter();
    let seenCaptureMaxEdge: number | undefined;
    let seenMeshConfig: unknown;
    let seenModelDims: { w: number; h: number } | null = null;
    let stepCalls = 0;

    const modelClient: AgentModelClient = {
      model: 'mock-gemini',
      async nextAction(req: AgentModelRequest): Promise<AgentModelResult> {
        stepCalls++;
        seenModelDims = { w: req.imageWidth, h: req.imageHeight };
        if (stepCalls === 1) {
          return {
            ok: true,
            model: 'mock-gemini',
            status: 'Click center of screen',
            requiresConfirmation: false,
            action: { type: 'click', x: 500, y: 500 },
            rawText: '{}',
            latencyMs: 5,
            usage: null
          };
        }
        return {
          ok: true,
          model: 'mock-gemini',
          status: 'Task finished',
          requiresConfirmation: false,
          action: { type: 'done', message: 'Clicked center' },
          rawText: '{}',
          latencyMs: 5,
          usage: null
        };
      }
    };

    const controller = new AgentController({
      modelClient,
      executor: new DesktopActionExecutor(adapter),
      captureFrame: async (_mon, opts) => {
        seenCaptureMaxEdge = opts?.maxImageLongEdge;
        seenMeshConfig = opts?.meshConfig;
        return {
          rawBuffer: DUMMY_PNG,
          sentBuffer: DUMMY_PNG,
          width: 1920,
          height: 1080,
          sentWidth: 1280,
          sentHeight: 720,
          captureSpace: 'physical',
          monitor: MONITOR,
          capturedAtMs: Date.now()
        };
      },
      verifyHotkeyRegistered: () => true
    });

    controller.start({
      task: 'Downscale click test',
      monitor: MONITOR,
      inputSpace: 'physical',
      meshEnabled: true,
      maxImageLongEdge: 1280,
      requestIntervalMs: 0,
      uiSettleMs: 0
    });

    await waitForCondition(() => controller.getState() === 'DONE');
    expect(seenCaptureMaxEdge).toBe(1280);
    expect(seenMeshConfig).toMatchObject({
      scale: '0-1000',
      cellSize: 25,
      majorStep: 100,
      opacity: 0.45,
      majorOpacity: 0.85
    });
    expect(seenModelDims).toEqual({ w: 1280, h: 720 });
    // Center (500, 500) still maps to native 1920x1080 center (960, 540), NOT 1280x720 center!
    const moveOp = adapter.ops.find((o) => o.op === 'setMousePos');
    expect(moveOp?.args).toEqual([960, 540]);
    await controller.shutdown('Done');
  });

  it('builds chronological multimodal parts with previous step screenshots and clear CURRENT screenshot demarcation', () => {
    const sysPrompt = buildAgentSystemPrompt();
    expect(sysPrompt).toContain('VISUAL HISTORY RULES:');
    expect(sysPrompt).toContain('CURRENT screenshot');

    // Without previous images -> single image + text prompt
    const singleParts = buildAgentContentParts({
      task: 'Open Notepad',
      imageBuffer: Buffer.from('current-png'),
      imageWidth: 1280,
      imageHeight: 720,
      meshEnabled: true,
      step: 1,
      maxSteps: 10,
      history: []
    });
    expect(singleParts).toHaveLength(2);
    expect(singleParts[0]).toEqual({
      inlineData: { mimeType: 'image/png', data: Buffer.from('current-png').toString('base64') }
    });
    expect('text' in singleParts[1]! && singleParts[1]!.text).not.toContain('Previous screenshots attached');

    // With 2 previous images -> labeled chronological prev1, prev2, CURRENT label + image, user prompt
    const prevImages: PreviousStepImage[] = [
      {
        step: 1,
        imageBuffer: Buffer.from('step-1-png'),
        imageWidth: 1280,
        imageHeight: 720,
        actionSummary: 'click(100, 200)',
        outcome: 'ok'
      },
      {
        step: 2,
        imageBuffer: Buffer.from('step-2-png'),
        imageWidth: 1280,
        imageHeight: 720,
        actionSummary: 'type("hello")',
        outcome: 'ok'
      }
    ];
    const multiParts = buildAgentContentParts({
      task: 'Open Notepad',
      imageBuffer: Buffer.from('step-3-png'),
      imageWidth: 1280,
      imageHeight: 720,
      previousImages: prevImages,
      meshEnabled: false,
      step: 3,
      maxSteps: 10,
      history: [
        { step: 1, actionSummary: 'click(100, 200)', outcome: 'ok' },
        { step: 2, actionSummary: 'type("hello")', outcome: 'ok' }
      ]
    });

    // 2*(label+img) + CURRENT label + CURRENT img + user prompt = 7 parts
    expect(multiParts).toHaveLength(7);
    expect('text' in multiParts[0]! && multiParts[0]!.text).toContain('Step #1');
    expect('text' in multiParts[0]! && multiParts[0]!.text).toContain('click(100, 200) -> ok');
    expect(multiParts[1]).toEqual({
      inlineData: { mimeType: 'image/png', data: Buffer.from('step-1-png').toString('base64') }
    });
    expect('text' in multiParts[2]! && multiParts[2]!.text).toContain('Step #2');
    expect('text' in multiParts[2]! && multiParts[2]!.text).toContain('type("hello") -> ok');
    expect(multiParts[3]).toEqual({
      inlineData: { mimeType: 'image/png', data: Buffer.from('step-2-png').toString('base64') }
    });
    expect('text' in multiParts[4]! && multiParts[4]!.text).toContain('CURRENT screenshot — Step #3');
    expect('text' in multiParts[4]! && multiParts[4]!.text).toContain('ACT ON THIS SCREENSHOT ONLY');
    expect(multiParts[5]).toEqual({
      inlineData: { mimeType: 'image/png', data: Buffer.from('step-3-png').toString('base64') }
    });
    expect('text' in multiParts[6]! && multiParts[6]!.text).toContain(
      'Previous screenshots attached for visual context: 2 (Steps #1, #2'
    );
  });

  it('maintains a bounded sliding window of previous screenshots across steps and respects historyImageCount=0', async () => {
    const adapter = new MockAdapter();
    let captureIdx = 0;
    const seenPrevSteps: Array<Array<{ step: number; buf: string; action?: string }>> = [];
    let callNum = 0;

    const modelClient: AgentModelClient = {
      model: 'mock-gemini',
      async nextAction(req: AgentModelRequest): Promise<AgentModelResult> {
        callNum++;
        seenPrevSteps.push(
          (req.previousImages ?? []).map((p) => ({
            step: p.step,
            buf: p.imageBuffer.toString('utf8'),
            action: p.actionSummary
          }))
        );
        // Inject a transient model error on call 3 to verify failed calls do not pollute previousImages
        if (callNum === 3) {
          return {
            ok: false,
            model: 'mock-gemini',
            errorType: 'invalid_response',
            errorMessage: 'Transient parse error',
            httpStatus: null,
            rawText: '{bad',
            latencyMs: 5,
            usage: null
          };
        }
        if (callNum <= 5) {
          return {
            ok: true,
            model: 'mock-gemini',
            status: `Click step ${callNum}`,
            requiresConfirmation: false,
            action: { type: 'click', x: 100 * callNum, y: 200 },
            rawText: '{}',
            latencyMs: 5,
            usage: null
          };
        }
        return {
          ok: true,
          model: 'mock-gemini',
          status: 'Done',
          requiresConfirmation: false,
          action: { type: 'done', message: 'Complete' },
          rawText: '{}',
          latencyMs: 5,
          usage: null
        };
      }
    };

    const controller = new AgentController({
      modelClient,
      executor: new DesktopActionExecutor(adapter),
      captureFrame: async () => {
        captureIdx++;
        const buf = Buffer.from(`frame-${captureIdx}`, 'utf8');
        return {
          rawBuffer: buf,
          sentBuffer: buf,
          width: 1920,
          height: 1080,
          sentWidth: 1280,
          sentHeight: 720,
          captureSpace: 'physical',
          monitor: MONITOR,
          capturedAtMs: Date.now()
        };
      },
      verifyHotkeyRegistered: () => true
    });

    // Run 1: historyImageCount = 2
    controller.start({
      task: 'Sliding window test',
      monitor: MONITOR,
      inputSpace: 'physical',
      dryRun: true,
      historyImageCount: 2,
      requestIntervalMs: 0,
      uiSettleMs: 0
    });

    await waitForCondition(() => controller.getState() === 'DONE');

    // Call 1 (step 1): []
    // Call 2 (step 2): [step 1 frame-1]
    // Call 3 (step 3 error): [step 1 frame-1, step 2 frame-2]
    // Call 4 (retry step 3 ok): still [step 1 frame-1, step 2 frame-2] (frame-3 not pushed on model error)
    // Call 5 (step 4 ok): [step 2 frame-2, step 3 frame-4]
    // Call 6 (step 5 done): [step 3 frame-4, step 4 frame-5]
    expect(seenPrevSteps).toEqual([
      [],
      [{ step: 1, buf: 'frame-1', action: 'click(100, 200)' }],
      [
        { step: 1, buf: 'frame-1', action: 'click(100, 200)' },
        { step: 2, buf: 'frame-2', action: 'click(200, 200)' }
      ],
      [
        { step: 1, buf: 'frame-1', action: 'click(100, 200)' },
        { step: 2, buf: 'frame-2', action: 'click(200, 200)' }
      ],
      [
        { step: 2, buf: 'frame-2', action: 'click(200, 200)' },
        { step: 3, buf: 'frame-4', action: 'click(400, 200)' }
      ],
      [
        { step: 3, buf: 'frame-4', action: 'click(400, 200)' },
        { step: 4, buf: 'frame-5', action: 'click(500, 200)' }
      ]
    ]);

    // Run 2: historyImageCount = 0 -> always empty and fresh across sessions
    seenPrevSteps.length = 0;
    callNum = 4; // 1 click then done
    controller.start({
      task: 'Zero history images test',
      monitor: MONITOR,
      inputSpace: 'physical',
      dryRun: true,
      historyImageCount: 0,
      requestIntervalMs: 0,
      uiSettleMs: 0
    });
    await waitForCondition(() => controller.getState() === 'DONE');
    expect(seenPrevSteps).toEqual([[], []]);
  });
});
