import sharp from 'sharp';
import { z } from 'zod';

export const MeshLabelModeSchema = z.enum(['major', 'all', 'none']);
export type MeshLabelMode = z.infer<typeof MeshLabelModeSchema>;

export const MeshScaleSchema = z.enum(['pixel', '0-1000']);
export type MeshScale = z.infer<typeof MeshScaleSchema>;

export const MeshConfigSchema = z.object({
  scale: MeshScaleSchema.default('pixel'),
  cellSize: z.number().positive(),
  strokeWidth: z.number().positive().default(1),
  opacity: z.number().gt(0).lte(1).default(1),
  majorOpacity: z.number().gt(0).lte(1).optional(),
  color: z.string().min(1).default('#ff0000'),
  majorEvery: z.number().int().nonnegative().default(5),
  majorStep: z.number().nonnegative().optional(),
  majorStrokeWidth: z.number().positive().optional(),
  labels: MeshLabelModeSchema.default('major'),
  dashed: z.boolean().default(false),
  dashArray: z.string().min(1).optional()
});

export const DEFAULT_NORMALIZED_MESH_STEP = 25;
export const DEFAULT_NORMALIZED_MESH_MAJOR_STEP = 100;

/**
 * Default normalized 0-1000 visual ruler preset (`norm_step25_0_1000`):
 * minor lines every 25/1000 (opacity 0.45), major lines & labels every 100/1000 (opacity 0.85).
 */
export const DEFAULT_NORMALIZED_MESH_CONFIG: MeshConfigInput = {
  scale: '0-1000',
  cellSize: DEFAULT_NORMALIZED_MESH_STEP,
  majorStep: DEFAULT_NORMALIZED_MESH_MAJOR_STEP,
  strokeWidth: 1,
  majorStrokeWidth: 1.5,
  opacity: 0.45,
  majorOpacity: 0.85,
  color: '#ff0000',
  labels: 'major',
  dashed: false
};

export type MeshConfigInput = z.input<typeof MeshConfigSchema>;
export type MeshConfig = z.output<typeof MeshConfigSchema>;

export interface GridDimensions {
  width: number;
  height: number;
  cellSize: number;
  cols: number;
  rows: number;
}

export interface PixelPoint {
  x: number;
  y: number;
}

export type CoordinateConversionResult =
  | { ok: true; pixel: PixelPoint }
  | { ok: false; error: string };

export function parseMeshConfig(input: MeshConfigInput): MeshConfig {
  return MeshConfigSchema.parse(input);
}

export function getGridDimensions(width: number, height: number, cellSize: number): GridDimensions {
  if (!Number.isInteger(width) || width <= 0) {
    throw new Error(`Invalid image width: ${width}`);
  }
  if (!Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid image height: ${height}`);
  }
  if (!Number.isInteger(cellSize) || cellSize <= 0) {
    throw new Error(`Invalid cellSize: ${cellSize}`);
  }
  return {
    width,
    height,
    cellSize,
    cols: Math.ceil(width / cellSize),
    rows: Math.ceil(height / cellSize)
  };
}

/**
 * Converts a 0-based grid cell (col, row) to the pixel center of that cell.
 * Handles clipped cells along the right and bottom image edges.
 * Out-of-range or non-integer values are rejected without clamping.
 */
export function cellToCenterPixel(
  col: number,
  row: number,
  width: number,
  height: number,
  cellSize: number
): CoordinateConversionResult {
  const { cols, rows } = getGridDimensions(width, height, cellSize);

  if (!Number.isInteger(col) || !Number.isInteger(row)) {
    return {
      ok: false,
      error: `Cell coordinates must be integers; received col=${col}, row=${row}`
    };
  }
  if (col < 0 || col >= cols || row < 0 || row >= rows) {
    return {
      ok: false,
      error: `Cell (${col}, ${row}) out of bounds for grid ${cols}x${rows} (valid col: 0..${cols - 1}, row: 0..${rows - 1})`
    };
  }

  const left = col * cellSize;
  const right = Math.min((col + 1) * cellSize, width);
  const top = row * cellSize;
  const bottom = Math.min((row + 1) * cellSize, height);

  return {
    ok: true,
    pixel: {
      x: (left + right) / 2,
      y: (top + bottom) / 2
    }
  };
}

/**
 * Converts normalized [0, 1000] coordinates to valid integer pixel coordinates
 * within [0, width - 1] x [0, height - 1].
 * Values outside [0, 1000] are rejected without clamping.
 */
export function normalizedToPixel(
  x: number,
  y: number,
  width: number,
  height: number
): CoordinateConversionResult {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid image dimensions: ${width}x${height}`);
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return {
      ok: false,
      error: `Normalized coordinates must be finite numbers; received x=${x}, y=${y}`
    };
  }
  if (x < 0 || x > 1000 || y < 0 || y > 1000) {
    return {
      ok: false,
      error: `Normalized coordinate (${x}, ${y}) out of range [0, 1000]`
    };
  }

  const px = Math.min(width - 1, Math.floor((x / 1000) * width));
  const py = Math.min(height - 1, Math.floor((y / 1000) * height));

  return {
    ok: true,
    pixel: { x: px, y: py }
  };
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function isMultipleOf(value: number, step: number): boolean {
  if (step <= 0) return false;
  const scaledVal = Math.round(value * 1000);
  const scaledStep = Math.round(step * 1000);
  if (scaledStep <= 0) return false;
  return scaledVal % scaledStep === 0;
}

function buildNormalizedMeshSvg(width: number, height: number, cfg: MeshConfig): string {
  const minorStep = cfg.cellSize;
  const majorStep = cfg.majorStep ?? DEFAULT_NORMALIZED_MESH_MAJOR_STEP;
  const minorStroke = cfg.strokeWidth;
  const majorStroke = cfg.majorStrokeWidth ?? Math.max(minorStroke + 0.5, minorStroke * 1.5);
  const minorOpacity = cfg.opacity;
  const majorOpacity = cfg.majorOpacity ?? Math.min(1, Math.max(minorOpacity, 0.85));
  const dashAttr = cfg.dashed ? ` stroke-dasharray="${escapeXml(cfg.dashArray ?? '4,3')}"` : '';
  const color = escapeXml(cfg.color);

  const minorLines: string[] = [];
  const majorLines: string[] = [];

  for (let i = 0; ; i++) {
    const v = Number((i * minorStep).toFixed(6));
    if (v >= 1000) break;
    const x = (v / 1000) * width;
    const y = (v / 1000) * height;
    const isMajor = isMultipleOf(v, majorStep);
    const vLine = `<line x1="${x.toFixed(2)}" y1="0" x2="${x.toFixed(2)}" y2="${height}"/>`;
    const hLine = `<line x1="0" y1="${y.toFixed(2)}" x2="${width}" y2="${y.toFixed(2)}"/>`;
    if (isMajor) {
      majorLines.push(vLine, hLine);
    } else {
      minorLines.push(vLine, hLine);
    }
  }

  const labelElements: string[] = [];
  if (cfg.labels !== 'none') {
    const labelStep = cfg.labels === 'all' ? minorStep : majorStep > 0 ? majorStep : minorStep;
    const fontSize = Math.min(13, Math.max(9, Math.round(Math.min(width, height) * 0.011)));
    const labelOpacity = Math.min(1, Math.max(0.85, majorOpacity));

    for (let i = 0; ; i++) {
      const v = Number((i * labelStep).toFixed(6));
      if (v >= 1000) break;
      const x = (v / 1000) * width;
      const tx = Math.min(width - 24, x + 2);
      const ty = Math.min(height - 2, fontSize + 1);
      labelElements.push(
        `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="start">${v}</text>`
      );
    }

    for (let i = 1; ; i++) {
      const v = Number((i * labelStep).toFixed(6));
      if (v >= 1000) break;
      const y = (v / 1000) * height;
      const ty = Math.min(height - 2, y + fontSize);
      labelElements.push(
        `<text x="2" y="${ty.toFixed(1)}" text-anchor="start">${v}</text>`
      );
    }

    return [
      `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">`,
      `  <g stroke="${color}" stroke-width="${minorStroke}" stroke-opacity="${minorOpacity}"${dashAttr} fill="none">`,
      ...minorLines.map((l) => `    ${l}`),
      `  </g>`,
      `  <g stroke="${color}" stroke-width="${majorStroke}" stroke-opacity="${majorOpacity}" fill="none">`,
      ...majorLines.map((l) => `    ${l}`),
      `  </g>`,
      `  <g font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="bold" fill="${color}" fill-opacity="${labelOpacity}" stroke="#ffffff" stroke-opacity="${labelOpacity}" stroke-width="2.5" paint-order="stroke">`,
      ...labelElements.map((t) => `    ${t}`),
      `  </g>`,
      `</svg>`
    ].join('\n');
  }

  return [
    `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">`,
    `  <g stroke="${color}" stroke-width="${minorStroke}" stroke-opacity="${minorOpacity}"${dashAttr} fill="none">`,
    ...minorLines.map((l) => `    ${l}`),
    `  </g>`,
    `  <g stroke="${color}" stroke-width="${majorStroke}" stroke-opacity="${majorOpacity}" fill="none">`,
    ...majorLines.map((l) => `    ${l}`),
    `  </g>`,
    `</svg>`
  ].join('\n');
}

export function buildMeshSvg(width: number, height: number, configInput: MeshConfigInput): string {
  const cfg = parseMeshConfig(configInput);
  if (cfg.scale === '0-1000') {
    if (!Number.isInteger(width) || width <= 0) {
      throw new Error(`Invalid image width: ${width}`);
    }
    if (!Number.isInteger(height) || height <= 0) {
      throw new Error(`Invalid image height: ${height}`);
    }
    return buildNormalizedMeshSvg(width, height, cfg);
  }
  const { cols, rows, cellSize } = getGridDimensions(width, height, cfg.cellSize);

  const majorEvery = cfg.majorEvery;
  const minorStroke = cfg.strokeWidth;
  const majorStroke = cfg.majorStrokeWidth ?? Math.max(minorStroke + 0.75, minorStroke * 1.6);
  const dashAttr = cfg.dashed ? ` stroke-dasharray="${escapeXml(cfg.dashArray ?? '4,3')}"` : '';
  const color = escapeXml(cfg.color);

  const minorLines: string[] = [];
  const majorLines: string[] = [];

  for (let col = 0; col < cols; col++) {
    const x = col * cellSize;
    const isMajor = majorEvery > 0 && col % majorEvery === 0;
    const line = `<line x1="${x}" y1="0" x2="${x}" y2="${height}"/>`;
    if (isMajor) {
      majorLines.push(line);
    } else {
      minorLines.push(line);
    }
  }

  for (let row = 0; row < rows; row++) {
    const y = row * cellSize;
    const isMajor = majorEvery > 0 && row % majorEvery === 0;
    const line = `<line x1="0" y1="${y}" x2="${width}" y2="${y}"/>`;
    if (isMajor) {
      majorLines.push(line);
    } else {
      minorLines.push(line);
    }
  }

  const labelElements: string[] = [];
  if (cfg.labels !== 'none') {
    const labelStep = cfg.labels === 'major' && majorEvery > 0 ? majorEvery : 1;
    const fontSize =
      cfg.labels === 'all'
        ? Math.min(11, Math.max(7, Math.floor(cellSize * 0.42)))
        : Math.min(12, Math.max(9, Math.floor(cellSize * 0.45)));
    const labelOpacity = Math.min(1, Math.max(0.7, cfg.opacity));

    // Column labels along top edge (placed inside each column cell to avoid off-by-1 ambiguity)
    for (let col = 0; col < cols; col += labelStep) {
      const left = col * cellSize;
      const right = Math.min((col + 1) * cellSize, width);
      const cx = (left + right) / 2;
      const ty = Math.min(height - 2, fontSize + 2);
      labelElements.push(
        `<text x="${cx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle">${col}</text>`
      );
    }

    // Row labels along left edge (skip row=0 to avoid colliding with col=0 label at top-left)
    for (let row = labelStep; row < rows; row += labelStep) {
      const top = row * cellSize;
      const bottom = Math.min((row + 1) * cellSize, height);
      const cy = (top + bottom) / 2 + fontSize * 0.35;
      const tx = 3;
      labelElements.push(
        `<text x="${tx}" y="${Math.min(height - 2, cy).toFixed(1)}" text-anchor="start">${row}</text>`
      );
    }

    return [
      `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">`,
      `  <g stroke="${color}" stroke-width="${minorStroke}" stroke-opacity="${cfg.opacity}"${dashAttr} fill="none">`,
      ...minorLines.map((l) => `    ${l}`),
      `  </g>`,
      `  <g stroke="${color}" stroke-width="${majorStroke}" stroke-opacity="${cfg.opacity}" fill="none">`,
      ...majorLines.map((l) => `    ${l}`),
      `  </g>`,
      `  <g font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="bold" fill="${color}" fill-opacity="${labelOpacity}" stroke="#ffffff" stroke-opacity="${labelOpacity}" stroke-width="2.5" paint-order="stroke">`,
      ...labelElements.map((t) => `    ${t}`),
      `  </g>`,
      `</svg>`
    ].join('\n');
  }

  return [
    `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">`,
    `  <g stroke="${color}" stroke-width="${minorStroke}" stroke-opacity="${cfg.opacity}"${dashAttr} fill="none">`,
    ...minorLines.map((l) => `    ${l}`),
    `  </g>`,
    `  <g stroke="${color}" stroke-width="${majorStroke}" stroke-opacity="${cfg.opacity}" fill="none">`,
    ...majorLines.map((l) => `    ${l}`),
    `  </g>`,
    `</svg>`
  ].join('\n');
}

export async function applyMeshOverlay(
  imageBuffer: Buffer,
  configInput: MeshConfigInput
): Promise<{ buffer: Buffer; grid: GridDimensions; svg: string }> {
  const meta = await sharp(imageBuffer).metadata();
  if (!meta.width || !meta.height) {
    throw new Error('Could not read image dimensions for mesh overlay');
  }
  const cfg = parseMeshConfig(configInput);
  const grid: GridDimensions =
    cfg.scale === '0-1000'
      ? {
          width: meta.width,
          height: meta.height,
          cellSize: cfg.cellSize,
          cols: Math.ceil(1000 / cfg.cellSize),
          rows: Math.ceil(1000 / cfg.cellSize)
        }
      : getGridDimensions(meta.width, meta.height, cfg.cellSize);
  const svg = buildMeshSvg(meta.width, meta.height, cfg);

  const buffer = await sharp(imageBuffer)
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png()
    .toBuffer();

  return { buffer, grid, svg };
}
