import { normalizedToPixel } from '../vision/mesh.js';
import { ACTION_BOUNDS } from './actions.js';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point2D {
  x: number;
  y: number;
}

/**
 * Minimal descriptor matching Electron's Display shape without requiring runtime import of `electron`.
 */
export interface ElectronDisplayLike {
  id: number;
  label?: string;
  bounds: Rect;
  workArea?: Rect;
  scaleFactor: number;
  internal?: boolean;
}

/**
 * Minimal descriptor matching `screenshot-desktop`'s listDisplays() entry on Windows.
 */
export interface ScreenshotDisplayLike {
  id: string | number;
  name?: string;
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  width?: number;
  height?: number;
  dpiScale?: number;
}

export type InputCoordinateSpace = 'physical' | 'logical';

/**
 * Unified monitor descriptor holding both logical (DIP) and physical pixel geometry.
 * Supports multi-monitor setups with negative origins and mixed DPI scale factors.
 */
export interface MonitorInfo {
  /** Stable unique identifier used across UI and agent sessions. */
  id: string;
  /** Human-readable display label (e.g., "Display 1 (1920x1080 @ 100%)"). */
  name: string;
  /** Electron numeric display ID when matched against Electron screen API. */
  electronId?: number;
  /** Display identifier passed to `screenshot-desktop({ screen })`. */
  screenshotId: string | number;
  /** Logical DIP bounds on the virtual desktop (may have negative x/y). */
  bounds: Rect;
  /** Physical pixel bounds on the virtual desktop (may have negative x/y). */
  physicalBounds: Rect;
  /** Display DPI scale factor (e.g., 1, 1.25, 1.5, 2). */
  scaleFactor: number;
  /** Whether this monitor is the primary display (origin at 0,0). */
  isPrimary: boolean;
}

export interface MappedMonitorPoint {
  /** Normalized input coordinate (0..1000 integer). */
  normalized: Point2D;
  /** Pixel inside the captured screenshot image ([0..imageWidth-1] x [0..imageHeight-1]). */
  imagePixel: Point2D;
  /** Physical desktop coordinate on the virtual desktop. */
  physical: Point2D;
  /** Logical DIP coordinate on the virtual desktop. */
  logical: Point2D;
  /** Coordinate to send to the OS input driver, matching its verified coordinate space. */
  input: Point2D;
  inputSpace: InputCoordinateSpace;
}

export type CoordinateMappingResult =
  | { ok: true; mapped: MappedMonitorPoint }
  | { ok: false; error: string };

const GEOMETRY_TOLERANCE_PX = 2;

function isValidRect(rect: Rect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function approxEqual(a: number, b: number, tol = GEOMETRY_TOLERANCE_PX): boolean {
  return Math.abs(a - b) <= tol;
}

/**
 * Extracts a physical-or-raw rect from a `screenshot-desktop` display entry.
 */
function screenshotDisplayToRect(d: ScreenshotDisplayLike): Rect | null {
  const left = typeof d.left === 'number' && Number.isFinite(d.left) ? d.left : 0;
  const top = typeof d.top === 'number' && Number.isFinite(d.top) ? d.top : 0;
  const width =
    typeof d.width === 'number' && d.width > 0
      ? d.width
      : typeof d.right === 'number' && Number.isFinite(d.right)
        ? d.right - left
        : 0;
  const height =
    typeof d.height === 'number' && d.height > 0
      ? d.height
      : typeof d.bottom === 'number' && Number.isFinite(d.bottom)
        ? d.bottom - top
        : 0;

  const rect = { x: left, y: top, width, height };
  return isValidRect(rect) ? rect : null;
}

/**
 * Builds MonitorInfo entries solely from `screenshot-desktop` display metadata
 * (used when Electron `screen` API is not available, such as CLI/Node scripts).
 */
export function monitorsFromScreenshotDisplays(displays: readonly ScreenshotDisplayLike[]): MonitorInfo[] {
  const result: MonitorInfo[] = [];

  for (let i = 0; i < displays.length; i++) {
    const d = displays[i]!;
    const rawRect = screenshotDisplayToRect(d);
    if (!rawRect) {
      continue;
    }

    const scaleFactor =
      typeof d.dpiScale === 'number' && Number.isFinite(d.dpiScale) && d.dpiScale > 0 ? d.dpiScale : 1;

    // On Windows, screenshot-desktop's listDisplays returns physical pixel bounds.
    const physicalBounds: Rect = {
      x: Math.round(rawRect.x),
      y: Math.round(rawRect.y),
      width: Math.round(rawRect.width),
      height: Math.round(rawRect.height)
    };
    const bounds: Rect = {
      x: Math.round(physicalBounds.x / scaleFactor),
      y: Math.round(physicalBounds.y / scaleFactor),
      width: Math.round(physicalBounds.width / scaleFactor),
      height: Math.round(physicalBounds.height / scaleFactor)
    };
    const isPrimary = physicalBounds.x === 0 && physicalBounds.y === 0;
    const rawName = (d.name ?? String(d.id)).replace(/^\\\\\.\\/, '');
    const pct = Math.round(scaleFactor * 100);

    result.push({
      id: String(d.id),
      name: `${rawName} (${physicalBounds.width}x${physicalBounds.height} @ ${pct}%)${isPrimary ? ' [Primary]' : ''}`,
      screenshotId: d.id,
      bounds,
      physicalBounds,
      scaleFactor,
      isPrimary
    });
  }

  return result;
}

/**
 * Matches Electron display descriptors with `screenshot-desktop` display descriptors.
 * Fails closed (returns `{ ok: false }`) if a display cannot be unambiguously matched.
 */
export function matchDisplays(
  electronDisplays: readonly ElectronDisplayLike[],
  screenshotDisplays: readonly ScreenshotDisplayLike[],
  primaryElectronId?: number
): { ok: true; monitors: MonitorInfo[] } | { ok: false; error: string } {
  if (electronDisplays.length === 0) {
    return { ok: false, error: 'No Electron displays reported' };
  }
  if (screenshotDisplays.length === 0) {
    return { ok: false, error: 'No screenshot-desktop displays reported' };
  }

  const remainingScreenshot = screenshotDisplays.map((sd, idx) => ({
    sd,
    idx,
    rect: screenshotDisplayToRect(sd)
  }));
  const usedIndices = new Set<number>();
  const monitors: MonitorInfo[] = [];

  for (let i = 0; i < electronDisplays.length; i++) {
    const ed = electronDisplays[i]!;
    if (!isValidRect(ed.bounds) || !Number.isFinite(ed.scaleFactor) || ed.scaleFactor <= 0) {
      return { ok: false, error: `Invalid Electron display geometry for id=${ed.id}` };
    }

    const expectedPhysWidth = Math.round(ed.bounds.width * ed.scaleFactor);
    const expectedPhysHeight = Math.round(ed.bounds.height * ed.scaleFactor);
    const expectedPhysX = Math.round(ed.bounds.x * ed.scaleFactor);
    const expectedPhysY = Math.round(ed.bounds.y * ed.scaleFactor);

    // 1. Exact physical rect match (origin + size)
    let matched = remainingScreenshot.find(
      (cand) =>
        !usedIndices.has(cand.idx) &&
        cand.rect !== null &&
        approxEqual(cand.rect.x, expectedPhysX) &&
        approxEqual(cand.rect.y, expectedPhysY) &&
        approxEqual(cand.rect.width, expectedPhysWidth) &&
        approxEqual(cand.rect.height, expectedPhysHeight)
    );

    // 2. Match by Electron logical origin + physical size (Windows mixed-DPI virtual desktop layouts
    //    can position secondary monitor origin at logical offset while reporting physical width/height)
    if (!matched) {
      matched = remainingScreenshot.find(
        (cand) =>
          !usedIndices.has(cand.idx) &&
          cand.rect !== null &&
          approxEqual(cand.rect.x, ed.bounds.x) &&
          approxEqual(cand.rect.y, ed.bounds.y) &&
          approxEqual(cand.rect.width, expectedPhysWidth) &&
          approxEqual(cand.rect.height, expectedPhysHeight)
      );
    }

    // 3. Match by logical rect (when screenshot-desktop reports logical dimensions)
    if (!matched) {
      matched = remainingScreenshot.find(
        (cand) =>
          !usedIndices.has(cand.idx) &&
          cand.rect !== null &&
          approxEqual(cand.rect.x, ed.bounds.x) &&
          approxEqual(cand.rect.y, ed.bounds.y) &&
          approxEqual(cand.rect.width, ed.bounds.width) &&
          approxEqual(cand.rect.height, ed.bounds.height)
      );
    }

    // 4. Single-monitor direct match when there is exactly 1 display on both sides
    if (!matched && electronDisplays.length === 1 && screenshotDisplays.length === 1) {
      matched = remainingScreenshot[0];
    }

    if (!matched || !matched.rect) {
      return {
        ok: false,
        error: `Failed to unambiguously match Electron display id=${ed.id} (${ed.bounds.x},${ed.bounds.y} ${ed.bounds.width}x${ed.bounds.height} @${ed.scaleFactor}x) with screenshot-desktop displays`
      };
    }

    usedIndices.add(matched.idx);

    const physicalBounds: Rect = {
      x: Math.round(matched.rect.x),
      y: Math.round(matched.rect.y),
      width: Math.round(matched.rect.width),
      height: Math.round(matched.rect.height)
    };
    const isPrimary =
      primaryElectronId !== undefined
        ? ed.id === primaryElectronId
        : ed.bounds.x === 0 && ed.bounds.y === 0;
    const labelBase = ed.label?.trim() || (matched.sd.name ?? `Display ${i + 1}`).replace(/^\\\\\.\\/, '');
    const pct = Math.round(ed.scaleFactor * 100);

    monitors.push({
      id: String(matched.sd.id),
      name: `${labelBase} (${physicalBounds.width}x${physicalBounds.height} @ ${pct}%)${isPrimary ? ' [Primary]' : ''}`,
      electronId: ed.id,
      screenshotId: matched.sd.id,
      bounds: { ...ed.bounds },
      physicalBounds,
      scaleFactor: ed.scaleFactor,
      isPrimary
    });
  }

  return { ok: true, monitors };
}

/**
 * Determines which coordinate space (physical vs logical) the OS input driver operates in,
 * given the primary monitor geometry and the screen dimensions reported by the input driver.
 * Fails closed (`null`) if the reported dimensions do not match either space.
 */
export function detectInputCoordinateSpace(
  primaryMonitor: MonitorInfo,
  driverScreenWidth: number,
  driverScreenHeight: number
): InputCoordinateSpace | null {
  if (
    !Number.isFinite(driverScreenWidth) ||
    !Number.isFinite(driverScreenHeight) ||
    driverScreenWidth <= 0 ||
    driverScreenHeight <= 0
  ) {
    return null;
  }

  const matchesPhysical =
    approxEqual(driverScreenWidth, primaryMonitor.physicalBounds.width) &&
    approxEqual(driverScreenHeight, primaryMonitor.physicalBounds.height);
  if (matchesPhysical) {
    return 'physical';
  }

  const matchesLogical =
    approxEqual(driverScreenWidth, primaryMonitor.bounds.width) &&
    approxEqual(driverScreenHeight, primaryMonitor.bounds.height);
  if (matchesLogical) {
    return 'logical';
  }

  return null;
}

/**
 * Checks whether a captured screenshot's dimensions match the selected monitor.
 * Rejects stale/mismatched captures (fail closed).
 */
export function verifyCaptureGeometry(
  monitor: MonitorInfo,
  imageWidth: number,
  imageHeight: number
): { ok: true; captureSpace: InputCoordinateSpace } | { ok: false; error: string } {
  if (!Number.isInteger(imageWidth) || imageWidth <= 0 || !Number.isInteger(imageHeight) || imageHeight <= 0) {
    return { ok: false, error: `Invalid captured image dimensions: ${imageWidth}x${imageHeight}` };
  }

  if (
    approxEqual(imageWidth, monitor.physicalBounds.width) &&
    approxEqual(imageHeight, monitor.physicalBounds.height)
  ) {
    return { ok: true, captureSpace: 'physical' };
  }

  if (approxEqual(imageWidth, monitor.bounds.width) && approxEqual(imageHeight, monitor.bounds.height)) {
    return { ok: true, captureSpace: 'logical' };
  }

  return {
    ok: false,
    error: `Captured screenshot (${imageWidth}x${imageHeight}) does not match selected monitor "${monitor.name}" (physical ${monitor.physicalBounds.width}x${monitor.physicalBounds.height}, logical ${monitor.bounds.width}x${monitor.bounds.height})`
  };
}

/**
 * Returns true if two MonitorInfo snapshots represent the exact same display geometry.
 */
export function isMonitorGeometryEqual(a: MonitorInfo, b: MonitorInfo): boolean {
  return (
    a.id === b.id &&
    a.scaleFactor === b.scaleFactor &&
    a.bounds.x === b.bounds.x &&
    a.bounds.y === b.bounds.y &&
    a.bounds.width === b.bounds.width &&
    a.bounds.height === b.bounds.height &&
    a.physicalBounds.x === b.physicalBounds.x &&
    a.physicalBounds.y === b.physicalBounds.y &&
    a.physicalBounds.width === b.physicalBounds.width &&
    a.physicalBounds.height === b.physicalBounds.height
  );
}

/**
 * Maps a normalized integer coordinate (0..1000) on a captured screenshot to virtual desktop
 * coordinates for the selected monitor, accounting for DPI scaling, negative monitor origins,
 * and valid edge coordinates (0 and 1000).
 *
 * Fails closed without clamping if coordinates are non-integer/out-of-range or if image geometry
 * does not match the monitor.
 */
export function mapNormalizedToMonitor(
  normX: number,
  normY: number,
  monitor: MonitorInfo,
  imageWidth: number,
  imageHeight: number,
  inputSpace: InputCoordinateSpace
): CoordinateMappingResult {
  if (!Number.isInteger(normX) || !Number.isInteger(normY)) {
    return {
      ok: false,
      error: `Normalized coordinates must be integers; received (${normX}, ${normY})`
    };
  }
  if (
    normX < ACTION_BOUNDS.coordMin ||
    normX > ACTION_BOUNDS.coordMax ||
    normY < ACTION_BOUNDS.coordMin ||
    normY > ACTION_BOUNDS.coordMax
  ) {
    return {
      ok: false,
      error: `Normalized coordinate (${normX}, ${normY}) out of range [${ACTION_BOUNDS.coordMin}, ${ACTION_BOUNDS.coordMax}]`
    };
  }

  const geomCheck = verifyCaptureGeometry(monitor, imageWidth, imageHeight);
  if (!geomCheck.ok) {
    return { ok: false, error: geomCheck.error };
  }

  // Reuse Phase 1 audited normalized-to-pixel conversion for image space
  const imgConv = normalizedToPixel(normX, normY, imageWidth, imageHeight);
  if (!imgConv.ok) {
    return { ok: false, error: imgConv.error };
  }

  // Map valid normalized endpoints [0..1000] directly to monitor physical & logical pixel bounds
  // so 0 maps to origin and 1000 maps to origin + size - 1 (valid inclusive last pixel).
  const physConv = normalizedToPixel(normX, normY, monitor.physicalBounds.width, monitor.physicalBounds.height);
  const logConv = normalizedToPixel(normX, normY, monitor.bounds.width, monitor.bounds.height);
  if (!physConv.ok || !logConv.ok) {
    return { ok: false, error: 'Failed to map normalized coordinates to monitor bounds' };
  }

  const physical: Point2D = {
    x: monitor.physicalBounds.x + physConv.pixel.x,
    y: monitor.physicalBounds.y + physConv.pixel.y
  };
  const logical: Point2D = {
    x: monitor.bounds.x + logConv.pixel.x,
    y: monitor.bounds.y + logConv.pixel.y
  };

  // Sanity-check mapped coordinates stay strictly inside the selected monitor (no cross-monitor bleed)
  if (
    physical.x < monitor.physicalBounds.x ||
    physical.x >= monitor.physicalBounds.x + monitor.physicalBounds.width ||
    physical.y < monitor.physicalBounds.y ||
    physical.y >= monitor.physicalBounds.y + monitor.physicalBounds.height
  ) {
    return { ok: false, error: 'Mapped physical point fell outside selected monitor bounds' };
  }
  if (
    logical.x < monitor.bounds.x ||
    logical.x >= monitor.bounds.x + monitor.bounds.width ||
    logical.y < monitor.bounds.y ||
    logical.y >= monitor.bounds.y + monitor.bounds.height
  ) {
    return { ok: false, error: 'Mapped logical point fell outside selected monitor bounds' };
  }

  const input = inputSpace === 'physical' ? physical : logical;

  return {
    ok: true,
    mapped: {
      normalized: { x: normX, y: normY },
      imagePixel: imgConv.pixel,
      physical,
      logical,
      input,
      inputSpace
    }
  };
}

/**
 * Checks whether a 2D point lies inside a rectangle (inclusive left/top, exclusive right/bottom).
 * Used to prevent the agent from clicking its own overlay or control window.
 */
export function isPointInRect(point: Point2D, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  );
}
