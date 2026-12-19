import screenshot from 'screenshot-desktop';
import sharp from 'sharp';
import { applyMeshOverlay, type GridDimensions, type MeshConfigInput } from '../vision/mesh.js';
import {
  verifyCaptureGeometry,
  type InputCoordinateSpace,
  type MonitorInfo,
  type ScreenshotDisplayLike
} from './monitors.js';

export interface CaptureMonitorOptions {
  meshConfig?: MeshConfigInput;
}

export interface CapturedMonitorFrame {
  /** Original un-overlaid PNG buffer captured from the selected monitor. */
  rawBuffer: Buffer;
  /** PNG buffer to send to the model (equals rawBuffer when mesh is disabled). */
  sentBuffer: Buffer;
  width: number;
  height: number;
  captureSpace: InputCoordinateSpace;
  monitor: MonitorInfo;
  capturedAtMs: number;
  grid?: GridDimensions;
}

export async function listScreenshotDisplays(): Promise<ScreenshotDisplayLike[]> {
  const raw = await screenshot.listDisplays();
  return raw as unknown as ScreenshotDisplayLike[];
}

/**
 * Captures a PNG screenshot of the selected monitor, validates that its pixel dimensions
 * match the monitor's expected geometry (fail closed), and optionally applies a Phase 1
 * SVG mesh overlay in memory without altering dimensions.
 */
export async function captureMonitor(
  monitor: MonitorInfo,
  options?: CaptureMonitorOptions
): Promise<CapturedMonitorFrame> {
  const capturedAtMs = Date.now();
  const rawBuffer = await screenshot({
    screen: monitor.screenshotId,
    format: 'png'
  });

  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
    throw new Error(`Empty screenshot buffer returned for monitor "${monitor.name}"`);
  }

  const meta = await sharp(rawBuffer).metadata();
  if (!meta.width || !meta.height) {
    throw new Error(`Could not determine PNG dimensions for monitor "${monitor.name}"`);
  }

  const geomCheck = verifyCaptureGeometry(monitor, meta.width, meta.height);
  if (!geomCheck.ok) {
    throw new Error(geomCheck.error);
  }

  let sentBuffer = rawBuffer;
  let grid: GridDimensions | undefined;
  if (options?.meshConfig) {
    const overlaid = await applyMeshOverlay(rawBuffer, options.meshConfig);
    sentBuffer = overlaid.buffer;
    grid = overlaid.grid;
  }

  return {
    rawBuffer,
    sentBuffer,
    width: meta.width,
    height: meta.height,
    captureSpace: geomCheck.captureSpace,
    monitor: {
      ...monitor,
      bounds: { ...monitor.bounds },
      physicalBounds: { ...monitor.physicalBounds }
    },
    capturedAtMs,
    grid
  };
}
