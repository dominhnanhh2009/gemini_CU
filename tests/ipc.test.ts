import { describe, expect, it } from 'vitest';
import {
  ConfirmationResponsePayloadSchema,
  OverlayMoveDeltaPayloadSchema,
  OverlayVisibilityPayloadSchema,
  SelectMonitorPayloadSchema,
  StartSessionPayloadSchema,
  StopRequestPayloadSchema
} from '../src/electron/ipc-schemas.js';

describe('Electron IPC Zod payload validation', () => {
  it('accepts valid start payload and applies defaults (dryRun=false, meshCellSize=32, maxImageLongEdge=0, interval>=10s)', () => {
    const parsed = StartSessionPayloadSchema.safeParse({
      task: 'Open Notepad and type hello',
      model: 'gemini-3.1-flash-lite',
      monitorId: '\\\\.\\DISPLAY1'
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.dryRun).toBe(false);
      expect(parsed.data.meshEnabled).toBe(true);
      expect(parsed.data.meshCellSize).toBe(32);
      expect(parsed.data.maxImageLongEdge).toBe(0);
      expect(parsed.data.confirmationLevel).toBe('balanced');
      expect(parsed.data.requestIntervalMs).toBe(10_000);
      expect(parsed.data.maxSteps).toBe(30);
      expect(parsed.data.maxRuntimeMs).toBe(600_000);
      expect(parsed.data.saveScreenshots).toBe(false);
    }

    const downscaled = StartSessionPayloadSchema.safeParse({
      task: 'Open Notepad',
      model: 'gemini-3.1-flash-lite',
      monitorId: '\\\\.\\DISPLAY1',
      maxImageLongEdge: 1280,
      confirmationLevel: 'off'
    });
    expect(downscaled.success).toBe(true);
    if (downscaled.success) {
      expect(downscaled.data.maxImageLongEdge).toBe(1280);
      expect(downscaled.data.confirmationLevel).toBe('off');
    }
  });

  it('rejects invalid or out-of-bounds IPC payloads strictly', () => {
    // Empty task or unknown extra fields (e.g. injecting apiKey)
    expect(
      StartSessionPayloadSchema.safeParse({
        task: '   ',
        model: 'gemini-3.1-flash-lite',
        monitorId: '\\\\.\\DISPLAY1'
      }).success
    ).toBe(false);

    expect(
      StartSessionPayloadSchema.safeParse({
        task: 'Test',
        model: 'gemini-3.1-flash-lite',
        monitorId: '\\\\.\\DISPLAY1',
        apiKey: 'should-be-rejected'
      }).success
    ).toBe(false);

    // Request interval below 1000ms or maxSteps > 100
    expect(
      StartSessionPayloadSchema.safeParse({
        task: 'Test',
        model: 'gemini-3.1-flash-lite',
        monitorId: '\\\\.\\DISPLAY1',
        requestIntervalMs: 100
      }).success
    ).toBe(false);

    expect(
      StartSessionPayloadSchema.safeParse({
        task: 'Test',
        model: 'gemini-3.1-flash-lite',
        monitorId: '\\\\.\\DISPLAY1',
        maxSteps: 999
      }).success
    ).toBe(false);

    // Invalid maxImageLongEdge (negative, too small, or above limit)
    expect(
      StartSessionPayloadSchema.safeParse({
        task: 'Test',
        model: 'gemini-3.1-flash-lite',
        monitorId: '\\\\.\\DISPLAY1',
        maxImageLongEdge: 200
      }).success
    ).toBe(false);

    expect(
      StartSessionPayloadSchema.safeParse({
        task: 'Test',
        model: 'gemini-3.1-flash-lite',
        monitorId: '\\\\.\\DISPLAY1',
        maxImageLongEdge: -100
      }).success
    ).toBe(false);

    expect(
      StartSessionPayloadSchema.safeParse({
        task: 'Test',
        model: 'gemini-3.1-flash-lite',
        monitorId: '\\\\.\\DISPLAY1',
        confirmationLevel: 'invalid'
      }).success
    ).toBe(false);

    // Other schemas
    expect(StopRequestPayloadSchema.safeParse({ source: 'overlay' }).success).toBe(true);
    expect(StopRequestPayloadSchema.safeParse({ source: 'unknown' }).success).toBe(false);
    expect(ConfirmationResponsePayloadSchema.safeParse({ approved: true, userMessage: 'ok' }).success).toBe(true);
    expect(OverlayVisibilityPayloadSchema.safeParse({ visible: false }).success).toBe(true);
    expect(SelectMonitorPayloadSchema.safeParse({ monitorId: '\\\\.\\DISPLAY1' }).success).toBe(true);
    expect(OverlayMoveDeltaPayloadSchema.safeParse({ dx: 25, dy: -10 }).success).toBe(true);
    expect(OverlayMoveDeltaPayloadSchema.safeParse({ dx: 5000, dy: 0 }).success).toBe(false);
  });
});
