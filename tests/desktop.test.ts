import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  ACTION_BOUNDS,
  computeDownscaledDimensions,
  DesktopActionExecutor,
  detectInputCoordinateSpace,
  downscaleScreenshotBuffer,
  isEmergencyShortcutChord,
  isMonitorGeometryEqual,
  isPointInRect,
  mapNormalizedToMonitor,
  matchDisplays,
  parseAgentAction,
  type AllowedKeyName,
  type ClipboardReadResult,
  type MonitorInfo,
  type MouseButtonName,
  type NativeInputAdapter,
  type ReleaseAllResult
} from '../src/desktop/index.js';

interface RecordedCall {
  op: string;
  args: unknown[];
}

class MockNativeInputAdapter implements NativeInputAdapter {
  public readonly calls: RecordedCall[] = [];
  public readonly heldButtons = new Set<MouseButtonName>();
  public readonly heldKeys: AllowedKeyName[] = [];
  public clipboardText: string | null = 'original clipboard';
  public failOnOp: string | null = null;
  public onCall?: (op: string, count: number) => void;

  private record(op: string, ...args: unknown[]): void {
    this.calls.push({ op, args });
    this.onCall?.(op, this.calls.length);
    if (this.failOnOp === op) {
      throw new Error(`Injected failure on ${op}`);
    }
  }

  async getScreenSize(): Promise<{ width: number; height: number }> {
    this.record('getScreenSize');
    return { width: 1920, height: 1080 };
  }

  async getMousePos(): Promise<{ x: number; y: number }> {
    this.record('getMousePos');
    return { x: 0, y: 0 };
  }

  async setMousePos(x: number, y: number): Promise<void> {
    this.record('setMousePos', x, y);
  }

  async clickMouseBtn(button: MouseButtonName): Promise<void> {
    this.record('clickMouseBtn', button);
  }

  async doubleClickMouseBtn(button: MouseButtonName): Promise<void> {
    this.record('doubleClickMouseBtn', button);
  }

  async pressMouseBtn(button: MouseButtonName): Promise<void> {
    this.record('pressMouseBtn', button);
    this.heldButtons.add(button);
  }

  async releaseMouseBtn(button: MouseButtonName): Promise<void> {
    this.record('releaseMouseBtn', button);
    this.heldButtons.delete(button);
  }

  async scroll(dx: number, dy: number): Promise<void> {
    this.record('scroll', dx, dy);
  }

  async pressKey(key: AllowedKeyName): Promise<void> {
    this.record('pressKey', key);
    this.heldKeys.push(key);
  }

  async releaseKey(key: AllowedKeyName): Promise<void> {
    this.record('releaseKey', key);
    const idx = this.heldKeys.lastIndexOf(key);
    if (idx !== -1) this.heldKeys.splice(idx, 1);
  }

  async typeChar(char: string): Promise<void> {
    this.record('typeChar', char);
  }

  async getClipboard(): Promise<ClipboardReadResult> {
    this.record('getClipboard');
    if (this.clipboardText === null) {
      return { available: false, error: 'Empty or non-text clipboard' };
    }
    return { available: true, text: this.clipboardText };
  }

  async setClipboard(text: string): Promise<void> {
    this.record('setClipboard', text);
    this.clipboardText = text;
  }

  async releaseAll(forceModifiers = false): Promise<ReleaseAllResult> {
    this.record('releaseAll', forceModifiers);
    const bCount = this.heldButtons.size;
    const kCount = this.heldKeys.length;
    this.heldButtons.clear();
    this.heldKeys.length = 0;
    return { releasedButtonsCount: bCount, releasedKeysCount: kCount, forcedModifiers: forceModifiers };
  }

  async shutdown(): Promise<void> {
    this.record('shutdown');
  }
}

const PRIMARY_1080P: MonitorInfo = {
  id: '\\\\.\\DISPLAY1',
  name: 'DISPLAY1 (1920x1080 @ 100%) [Primary]',
  electronId: 1,
  screenshotId: '\\\\.\\DISPLAY1',
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  physicalBounds: { x: 0, y: 0, width: 1920, height: 1080 },
  scaleFactor: 1,
  isPrimary: true
};

const SCALED_150_MONITOR: MonitorInfo = {
  id: '\\\\.\\DISPLAY1',
  name: 'DISPLAY1 (1920x1080 @ 150%) [Primary]',
  electronId: 1,
  screenshotId: '\\\\.\\DISPLAY1',
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
  physicalBounds: { x: 0, y: 0, width: 1920, height: 1080 },
  scaleFactor: 1.5,
  isPrimary: true
};

const NEGATIVE_LEFT_MONITOR: MonitorInfo = {
  id: '\\\\.\\DISPLAY2',
  name: 'DISPLAY2 (2400x1350 @ 125%)',
  electronId: 2,
  screenshotId: '\\\\.\\DISPLAY2',
  bounds: { x: -1920, y: -120, width: 1920, height: 1080 },
  physicalBounds: { x: -2400, y: -150, width: 2400, height: 1350 },
  scaleFactor: 1.25,
  isPrimary: false
};

describe('Zod action protocol validation', () => {
  it('accepts valid actions and edge normalized coordinates 0 and 1000', () => {
    expect(parseAgentAction({ type: 'click', x: 0, y: 1000 }).ok).toBe(true);
    expect(parseAgentAction({ type: 'double_click', x: 1000, y: 0 }).ok).toBe(true);
    expect(parseAgentAction({ type: 'right_click', x: 500, y: 500 }).ok).toBe(true);
    expect(parseAgentAction({ type: 'move', x: 12, y: 34 }).ok).toBe(true);

    const dragRes = parseAgentAction({ type: 'drag', fromX: 100, fromY: 200, toX: 800, toY: 900 });
    expect(dragRes.ok).toBe(true);
    if (dragRes.ok && dragRes.action.type === 'drag') {
      expect(dragRes.action.durationMs).toBe(ACTION_BOUNDS.dragDurationDefaultMs);
    }

    expect(parseAgentAction({ type: 'scroll', dx: 0, dy: 5 }).ok).toBe(true);
    expect(parseAgentAction({ type: 'scroll', dx: -3, dy: 0, x: 500, y: 500 }).ok).toBe(true);
    expect(parseAgentAction({ type: 'type', text: 'Xin chào tiếng Việt 123\nLine 2' }).ok).toBe(true);

    const pressRes = parseAgentAction({ type: 'press', keys: ['ctrl', 'a'] });
    expect(pressRes.ok).toBe(true);
    if (pressRes.ok && pressRes.action.type === 'press') {
      expect(pressRes.action.keys).toEqual(['Ctrl', 'A']);
    }

    expect(parseAgentAction({ type: 'wait', ms: 500 }).ok).toBe(true);
    expect(parseAgentAction({ type: 'ask_user', message: 'Confirm saving file?' }).ok).toBe(true);
    expect(parseAgentAction({ type: 'done', message: 'Completed task.' }).ok).toBe(true);
  });

  it('rejects out-of-range, non-integer, and non-finite coordinates without clamping', () => {
    expect(parseAgentAction({ type: 'click', x: -1, y: 500 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'click', x: 1001, y: 500 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'click', x: 500.5, y: 500 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'click', x: Number.NaN, y: 500 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'click', x: Number.POSITIVE_INFINITY, y: 500 }).ok).toBe(false);
  });

  it('enforces duration, scroll, and text bounds', () => {
    expect(parseAgentAction({ type: 'drag', fromX: 0, fromY: 0, toX: 100, toY: 100, durationMs: 10 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'drag', fromX: 0, fromY: 0, toX: 100, toY: 100, durationMs: 5000 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'scroll', dx: 0, dy: 0 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'scroll', dx: 0, dy: 25 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'scroll', dx: 0, dy: 3, x: 500 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'type', text: '' }).ok).toBe(false);
    expect(parseAgentAction({ type: 'type', text: 'a'.repeat(ACTION_BOUNDS.typeMaxLength + 1) }).ok).toBe(false);
    expect(parseAgentAction({ type: 'type', text: 'bad\u0000nul' }).ok).toBe(false);
    expect(parseAgentAction({ type: 'wait', ms: 10 }).ok).toBe(false);
    expect(parseAgentAction({ type: 'wait', ms: 60000 }).ok).toBe(false);
  });

  it('rejects disallowed keys, multi-key sequences, and the emergency shortcut Ctrl+Shift+F12', () => {
    expect(parseAgentAction({ type: 'press', keys: ['Ctrl', 'Shift', 'F12'] }).ok).toBe(false);
    expect(parseAgentAction({ type: 'press', keys: ['f12', 'control', 'shift'] }).ok).toBe(false);
    expect(isEmergencyShortcutChord(['Shift', 'F12', 'Ctrl'])).toBe(true);
    expect(parseAgentAction({ type: 'press', keys: ['A', 'B'] }).ok).toBe(false);
    expect(parseAgentAction({ type: 'press', keys: ['Ctrl', 'Ctrl'] }).ok).toBe(false);
    expect(parseAgentAction({ type: 'press', keys: ['NotAKey'] }).ok).toBe(false);
    expect(parseAgentAction({ type: 'click', x: 10, y: 10, extra: 1 }).ok).toBe(false);
  });
});

describe('Monitor matching and DPI coordinate mapping', () => {
  it('maps boundary and center coordinates accurately under 100% and 150% DPI', () => {
    const tl = mapNormalizedToMonitor(0, 0, PRIMARY_1080P, 1920, 1080, 'physical');
    expect(tl.ok).toBe(true);
    if (tl.ok) {
      expect(tl.mapped.physical).toEqual({ x: 0, y: 0 });
      expect(tl.mapped.logical).toEqual({ x: 0, y: 0 });
    }

    const br = mapNormalizedToMonitor(1000, 1000, PRIMARY_1080P, 1920, 1080, 'physical');
    expect(br.ok).toBe(true);
    if (br.ok) {
      expect(br.mapped.physical).toEqual({ x: 1919, y: 1079 });
    }

    const scaledPhys = mapNormalizedToMonitor(500, 500, SCALED_150_MONITOR, 1920, 1080, 'physical');
    expect(scaledPhys.ok).toBe(true);
    if (scaledPhys.ok) {
      expect(scaledPhys.mapped.physical).toEqual({ x: 960, y: 540 });
      expect(scaledPhys.mapped.logical).toEqual({ x: 640, y: 360 });
      expect(scaledPhys.mapped.input).toEqual({ x: 960, y: 540 });
    }

    const scaledLog = mapNormalizedToMonitor(1000, 1000, SCALED_150_MONITOR, 1920, 1080, 'logical');
    expect(scaledLog.ok).toBe(true);
    if (scaledLog.ok) {
      expect(scaledLog.mapped.physical).toEqual({ x: 1919, y: 1079 });
      expect(scaledLog.mapped.logical).toEqual({ x: 1279, y: 719 });
      expect(scaledLog.mapped.input).toEqual({ x: 1279, y: 719 });
    }
  });

  it('handles negative secondary monitor origins without cross-monitor bleed', () => {
    const tl = mapNormalizedToMonitor(0, 0, NEGATIVE_LEFT_MONITOR, 2400, 1350, 'physical');
    expect(tl.ok).toBe(true);
    if (tl.ok) {
      expect(tl.mapped.physical).toEqual({ x: -2400, y: -150 });
      expect(tl.mapped.logical).toEqual({ x: -1920, y: -120 });
    }

    const br = mapNormalizedToMonitor(1000, 1000, NEGATIVE_LEFT_MONITOR, 2400, 1350, 'physical');
    expect(br.ok).toBe(true);
    if (br.ok) {
      expect(br.mapped.physical).toEqual({ x: -1, y: 1199 });
      expect(br.mapped.logical).toEqual({ x: -1, y: 959 });
    }
  });

  it('fails closed on mismatched capture dimensions, unknown input space, and unmatched displays', () => {
    const badGeom = mapNormalizedToMonitor(500, 500, PRIMARY_1080P, 1280, 720, 'physical');
    expect(badGeom.ok).toBe(false);

    expect(detectInputCoordinateSpace(SCALED_150_MONITOR, 1920, 1080)).toBe('physical');
    expect(detectInputCoordinateSpace(SCALED_150_MONITOR, 1280, 720)).toBe('logical');
    expect(detectInputCoordinateSpace(SCALED_150_MONITOR, 800, 600)).toBeNull();

    const matched = matchDisplays(
      [
        { id: 10, bounds: { x: 0, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 },
        { id: 20, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }
      ],
      [
        { id: '\\\\.\\DISPLAY1', left: 0, top: 0, width: 1920, height: 1080, dpiScale: 1.5 },
        { id: '\\\\.\\DISPLAY2', left: -1920, top: 0, width: 1920, height: 1080, dpiScale: 1 }
      ],
      10
    );
    expect(matched.ok).toBe(true);
    if (matched.ok) {
      expect(matched.monitors).toHaveLength(2);
      expect(matched.monitors[0]!.isPrimary).toBe(true);
      expect(matched.monitors[1]!.physicalBounds.x).toBe(-1920);
    }

    const unmatched = matchDisplays(
      [
        { id: 10, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
        { id: 20, bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, scaleFactor: 1 }
      ],
      [{ id: '\\\\.\\DISPLAY1', left: 0, top: 0, width: 1920, height: 1080, dpiScale: 1 }]
    );
    expect(unmatched.ok).toBe(false);

    expect(isMonitorGeometryEqual(PRIMARY_1080P, SCALED_150_MONITOR)).toBe(false);
    expect(isPointInRect({ x: 100, y: 50 }, { x: 100, y: 50, width: 200, height: 40 })).toBe(true);
    expect(isPointInRect({ x: 300, y: 50 }, { x: 100, y: 50, width: 200, height: 40 })).toBe(false);
  });
});

describe('DesktopActionExecutor safety, cleanup, and cancellation', () => {
  it('executes dry-run with zero OS input calls', async () => {
    const mock = new MockNativeInputAdapter();
    const executor = new DesktopActionExecutor(mock);

    const res = await executor.execute(
      { type: 'click', x: 500, y: 500 },
      {
        monitor: PRIMARY_1080P,
        imageWidth: 1920,
        imageHeight: 1080,
        inputSpace: 'physical',
        dryRun: true
      }
    );

    expect(res.ok).toBe(true);
    expect(res.dryRun).toBe(true);
    expect(res.mappedPoints?.[0]?.input).toEqual({ x: 960, y: 540 });
    expect(mock.calls).toHaveLength(0);
  });

  it('blocks actions intersecting excluded overlay/control window rects and changed geometry', async () => {
    const mock = new MockNativeInputAdapter();
    const executor = new DesktopActionExecutor(mock);

    const excludedRes = await executor.execute(
      { type: 'click', x: 500, y: 10 },
      {
        monitor: PRIMARY_1080P,
        imageWidth: 1920,
        imageHeight: 1080,
        inputSpace: 'physical',
        excludedRects: [{ x: 760, y: 0, width: 400, height: 50 }]
      }
    );
    expect(excludedRes.ok).toBe(false);
    expect(excludedRes.error).toContain('excluded UI region');
    expect(mock.calls).toHaveLength(0);

    const staleGeomRes = await executor.execute(
      { type: 'click', x: 500, y: 500 },
      {
        monitor: PRIMARY_1080P,
        currentMonitor: SCALED_150_MONITOR,
        imageWidth: 1920,
        imageHeight: 1080,
        inputSpace: 'physical'
      }
    );
    expect(staleGeomRes.ok).toBe(false);
    expect(staleGeomRes.error).toContain('Display geometry changed');
    expect(mock.calls).toHaveLength(0);
  });

  it('releases mouse button in finally when drag is cancelled mid-flight', async () => {
    const mock = new MockNativeInputAdapter();
    const ac = new AbortController();
    let moveCount = 0;
    mock.onCall = (op) => {
      if (op === 'setMousePos') {
        moveCount++;
        if (moveCount === 3) {
          ac.abort();
        }
      }
    };

    const executor = new DesktopActionExecutor(mock, { dragStepIntervalMs: 10 });
    const res = await executor.execute(
      { type: 'drag', fromX: 100, fromY: 100, toX: 900, toY: 900, durationMs: 200 },
      {
        monitor: PRIMARY_1080P,
        imageWidth: 1920,
        imageHeight: 1080,
        inputSpace: 'physical',
        signal: ac.signal
      }
    );

    expect(res.ok).toBe(false);
    expect(res.cancelled).toBe(true);
    expect(mock.heldButtons.size).toBe(0);
    expect(mock.calls.some((c) => c.op === 'releaseMouseBtn')).toBe(true);
  });

  it('releases modifier keys in reverse order in finally even when chord is aborted or errors', async () => {
    const mock = new MockNativeInputAdapter();
    const ac = new AbortController();
    mock.onCall = (op) => {
      if (op === 'pressKey') {
        // Abort right after Ctrl is pressed, before S is pressed
        ac.abort();
      }
    };

    const executor = new DesktopActionExecutor(mock, { keyChordHoldMs: 5 });
    const res = await executor.execute(
      { type: 'press', keys: ['Ctrl', 'S'] },
      {
        monitor: PRIMARY_1080P,
        imageWidth: 1920,
        imageHeight: 1080,
        inputSpace: 'physical',
        signal: ac.signal
      }
    );

    expect(res.ok).toBe(false);
    expect(res.cancelled).toBe(true);
    expect(mock.heldKeys).toHaveLength(0);
    expect(mock.calls.filter((c) => c.op === 'releaseKey').map((c) => c.args[0])).toEqual(['Ctrl']);
  });

  it('uses clipboard paste for Unicode, preserves prior text clipboard, and discloses empty clipboard', async () => {
    const mock = new MockNativeInputAdapter();
    mock.clipboardText = 'Keep me safe!';
    const executor = new DesktopActionExecutor(mock, { keyChordHoldMs: 1, pasteSettleMs: 1 });

    const res = await executor.execute(
      { type: 'type', text: 'Xin chào tiếng Việt — 2026' },
      {
        monitor: PRIMARY_1080P,
        imageWidth: 1920,
        imageHeight: 1080,
        inputSpace: 'physical'
      }
    );

    expect(res.ok).toBe(true);
    expect(mock.clipboardText).toBe('Keep me safe!');
    expect(mock.heldKeys).toHaveLength(0);
    expect(res.notes.some((n) => n.includes('Unicode'))).toBe(true);
    expect(res.notes.some((n) => n.includes('Restored prior'))).toBe(true);

    // Non-text / empty clipboard disclosure
    mock.clipboardText = null;
    const res2 = await executor.execute(
      { type: 'type', text: 'Tiếng Việt' },
      {
        monitor: PRIMARY_1080P,
        imageWidth: 1920,
        imageHeight: 1080,
        inputSpace: 'physical'
      }
    );
    expect(res2.ok).toBe(true);
    expect(res2.notes.some((n) => n.includes('empty or non-text'))).toBe(true);
  });

  it('rejects overlapping concurrent execute calls (strict serialization)', async () => {
    const mock = new MockNativeInputAdapter();
    const executor = new DesktopActionExecutor(mock);

    const p1 = executor.execute(
      { type: 'wait', ms: 120 },
      {
        monitor: PRIMARY_1080P,
        imageWidth: 1920,
        imageHeight: 1080,
        inputSpace: 'physical'
      }
    );
    const p2 = executor.execute(
      { type: 'click', x: 100, y: 100 },
      {
        monitor: PRIMARY_1080P,
        imageWidth: 1920,
        imageHeight: 1080,
        inputSpace: 'physical'
      }
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain('serialized');
    expect(mock.calls).toHaveLength(0);
  });
});

describe('Screenshot aspect-ratio downscaling', () => {
  it('computes exact aspect-ratio dimensions for landscape and portrait and never upscales', () => {
    expect(computeDownscaledDimensions(1920, 1080, 0)).toEqual({
      width: 1920,
      height: 1080,
      downscaled: false
    });
    expect(computeDownscaledDimensions(1920, 1080, 1280)).toEqual({
      width: 1280,
      height: 720,
      downscaled: true
    });
    expect(computeDownscaledDimensions(1920, 1080, 1024)).toEqual({
      width: 1024,
      height: 576,
      downscaled: true
    });
    expect(computeDownscaledDimensions(1920, 1080, 768)).toEqual({
      width: 768,
      height: 432,
      downscaled: true
    });
    expect(computeDownscaledDimensions(1080, 1920, 1280)).toEqual({
      width: 720,
      height: 1280,
      downscaled: true
    });
    // Never upscales smaller image
    expect(computeDownscaledDimensions(800, 600, 1280)).toEqual({
      width: 800,
      height: 600,
      downscaled: false
    });
  });

  it('downscales real PNG buffers via sharp while preserving aspect ratio', async () => {
    const png1080p = await sharp({
      create: { width: 1920, height: 1080, channels: 3, background: { r: 20, g: 30, b: 40 } }
    })
      .png()
      .toBuffer();

    const resized = await downscaleScreenshotBuffer(png1080p, 1280);
    expect(resized.downscaled).toBe(true);
    expect(resized.width).toBe(1280);
    expect(resized.height).toBe(720);
    const meta = await sharp(resized.buffer).metadata();
    expect(meta.width).toBe(1280);
    expect(meta.height).toBe(720);

    // Original preset (0) returns buffer unchanged
    const unchanged = await downscaleScreenshotBuffer(png1080p, 0);
    expect(unchanged.downscaled).toBe(false);
    expect(unchanged.width).toBe(1920);
    expect(unchanged.height).toBe(1080);
  });
});
