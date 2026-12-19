import screenshot from 'screenshot-desktop';
import sharp from 'sharp';
import { applyMeshOverlay, type GridDimensions, type MeshConfigInput } from '../vision/mesh.js';
import {
  verifyCaptureGeometry,
  type InputCoordinateSpace,
  type MonitorInfo,
  type ScreenshotDisplayLike
} from './monitors.js';

export const IMAGE_DOWNSCALE_PRESETS = [0, 1600, 1280, 1024, 768, 640] as const;

export interface CaptureMonitorOptions {
  meshConfig?: MeshConfigInput;
  /**
   * Optional max long-edge dimension in pixels for downscaling the image sent to the model
   * while preserving aspect ratio (0 or undefined = keep original resolution; never upscales).
   */
  maxImageLongEdge?: number;
}

export interface CapturedMonitorFrame {
  /** Original un-overlaid PNG buffer captured from the selected monitor. */
  rawBuffer: Buffer;
  /** PNG buffer to send to the model (may be downscaled and/or mesh-overlaid). */
  sentBuffer: Buffer;
  /** Original captured monitor width in pixels. */
  width: number;
  /** Original captured monitor height in pixels. */
  height: number;
  /** Width of `sentBuffer` sent to the model (equals `width` when not downscaled). */
  sentWidth?: number;
  /** Height of `sentBuffer` sent to the model (equals `height` when not downscaled). */
  sentHeight?: number;
  captureSpace: InputCoordinateSpace;
  monitor: MonitorInfo;
  capturedAtMs: number;
  grid?: GridDimensions;
}

/**
 * Computes aspect-ratio-preserving target dimensions capped at `maxLongEdge`.
 * Never upscales images whose long edge is already <= `maxLongEdge`.
 */
export function computeDownscaledDimensions(
  width: number,
  height: number,
  maxLongEdge?: number
): { width: number; height: number; downscaled: boolean } {
  if (!maxLongEdge || !Number.isFinite(maxLongEdge) || maxLongEdge <= 0) {
    return { width, height, downscaled: false };
  }
  const longEdge = Math.max(width, height);
  if (longEdge <= maxLongEdge) {
    return { width, height, downscaled: false };
  }
  const scale = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    downscaled: true
  };
}

/**
 * Downscales a PNG buffer so its longest edge does not exceed `maxLongEdge` while
 * strictly preserving aspect ratio and never enlarging smaller images.
 */
export async function downscaleScreenshotBuffer(
  pngBuffer: Buffer,
  maxLongEdge?: number
): Promise<{ buffer: Buffer; width: number; height: number; downscaled: boolean }> {
  const meta = await sharp(pngBuffer).metadata();
  if (!meta.width || !meta.height) {
    throw new Error('Could not determine PNG dimensions for downscaling');
  }

  const target = computeDownscaledDimensions(meta.width, meta.height, maxLongEdge);
  if (!target.downscaled) {
    return {
      buffer: pngBuffer,
      width: meta.width,
      height: meta.height,
      downscaled: false
    };
  }

  const { data, info } = await sharp(pngBuffer)
    .resize({
      width: maxLongEdge,
      height: maxLongEdge,
      fit: 'inside',
      withoutEnlargement: true,
      kernel: sharp.kernel.lanczos3
    })
    .png()
    .toBuffer({ resolveWithObject: true });

  return {
    buffer: data,
    width: info.width,
    height: info.height,
    downscaled: true
  };
}

export async function listScreenshotDisplays(): Promise<ScreenshotDisplayLike[]> {
  const raw = await screenshot.listDisplays();
  return raw as unknown as ScreenshotDisplayLike[];
}

/**
 * Captures a PNG screenshot of the selected monitor, validates that its pixel dimensions
 * match the monitor's expected geometry (fail closed), optionally downscales while
 * preserving aspect ratio to reduce model tokens, and optionally applies a Phase 1
 * SVG mesh overlay in memory at the final sent resolution.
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

  let workingBuffer = rawBuffer;
  let sentWidth = meta.width;
  let sentHeight = meta.height;

  if (options?.maxImageLongEdge && options.maxImageLongEdge > 0) {
    const resized = await downscaleScreenshotBuffer(rawBuffer, options.maxImageLongEdge);
    workingBuffer = resized.buffer;
    sentWidth = resized.width;
    sentHeight = resized.height;
  }

  let sentBuffer = workingBuffer;
  let grid: GridDimensions | undefined;
  if (options?.meshConfig) {
    const overlaid = await applyMeshOverlay(workingBuffer, options.meshConfig);
    sentBuffer = overlaid.buffer;
    grid = overlaid.grid;
  }

  return {
    rawBuffer,
    sentBuffer,
    width: meta.width,
    height: meta.height,
    sentWidth,
    sentHeight,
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
