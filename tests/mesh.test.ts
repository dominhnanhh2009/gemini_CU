import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import {
  applyMeshOverlay,
  buildMeshSvg,
  cellToCenterPixel,
  DEFAULT_NORMALIZED_MESH_CONFIG,
  getGridDimensions,
  normalizedToPixel
} from '../src/vision/mesh.js';

describe('mesh coordinate conversion', () => {
  it('computes grid dimensions including partial edge cells', () => {
    expect(getGridDimensions(1280, 720, 32)).toEqual({
      width: 1280,
      height: 720,
      cellSize: 32,
      cols: 40,
      rows: 23 // 720 / 32 = 22.5 -> 23 rows (last row is 16px tall)
    });
    expect(getGridDimensions(100, 70, 32)).toEqual({
      width: 100,
      height: 70,
      cellSize: 32,
      cols: 4,
      rows: 3
    });
  });

  it('converts interior cells to exact pixel centers', () => {
    expect(cellToCenterPixel(0, 0, 1280, 720, 32)).toEqual({
      ok: true,
      pixel: { x: 16, y: 16 }
    });
    expect(cellToCenterPixel(10, 5, 1280, 720, 32)).toEqual({
      ok: true,
      pixel: { x: 336, y: 176 }
    });
  });

  it('computes center of clipped right/bottom edge cells accurately', () => {
    // 100x70 with cellSize=32 -> cols=4 (last col: x=[96,100)), rows=3 (last row: y=[64,70))
    expect(cellToCenterPixel(3, 2, 100, 70, 32)).toEqual({
      ok: true,
      pixel: { x: 98, y: 67 }
    });

    // 1280x720 with cellSize=32 -> last row index 22 spans y=[704, 720) -> center y=712
    expect(cellToCenterPixel(39, 22, 1280, 720, 32)).toEqual({
      ok: true,
      pixel: { x: 1264, y: 712 }
    });

    // 1px clipped edge cell: width=33, cellSize=32 -> col 1 spans [32, 33) -> center 32.5 (< 33)
    const edge1px = cellToCenterPixel(1, 0, 33, 32, 32);
    expect(edge1px).toEqual({ ok: true, pixel: { x: 32.5, y: 16 } });
  });

  it('rejects out-of-range or non-integer cell coordinates without clamping', () => {
    expect(cellToCenterPixel(-1, 0, 1280, 720, 32).ok).toBe(false);
    expect(cellToCenterPixel(0, -1, 1280, 720, 32).ok).toBe(false);
    expect(cellToCenterPixel(40, 0, 1280, 720, 32).ok).toBe(false);
    expect(cellToCenterPixel(0, 23, 1280, 720, 32).ok).toBe(false);
    expect(cellToCenterPixel(1.5, 2, 1280, 720, 32).ok).toBe(false);
    expect(cellToCenterPixel(Number.NaN, 0, 1280, 720, 32).ok).toBe(false);
  });

  it('converts valid normalized 0-1000 coordinates to valid pixel coordinates', () => {
    expect(normalizedToPixel(0, 0, 1280, 720)).toEqual({ ok: true, pixel: { x: 0, y: 0 } });
    expect(normalizedToPixel(500, 500, 1280, 720)).toEqual({ ok: true, pixel: { x: 640, y: 360 } });
    expect(normalizedToPixel(800, 750, 800, 600)).toEqual({ ok: true, pixel: { x: 640, y: 450 } });
    // Upper bound 1000 maps to last valid pixel index (width - 1, height - 1)
    expect(normalizedToPixel(1000, 1000, 1280, 720)).toEqual({
      ok: true,
      pixel: { x: 1279, y: 719 }
    });
  });

  it('rejects out-of-range or non-finite normalized coordinates without clamping', () => {
    expect(normalizedToPixel(-1, 500, 1280, 720).ok).toBe(false);
    expect(normalizedToPixel(500, -0.01, 1280, 720).ok).toBe(false);
    expect(normalizedToPixel(1000.1, 500, 1280, 720).ok).toBe(false);
    expect(normalizedToPixel(500, 1001, 1280, 720).ok).toBe(false);
    expect(normalizedToPixel(Number.NaN, 500, 1280, 720).ok).toBe(false);
    expect(normalizedToPixel(Number.POSITIVE_INFINITY, 500, 1280, 720).ok).toBe(false);
  });

  it('preserves exact screenshot dimensions when applying SVG mesh overlay', async () => {
    const base = await sharp({
      create: { width: 320, height: 180, channels: 4, background: { r: 240, g: 240, b: 240, alpha: 1 } }
    })
      .png()
      .toBuffer();

    const { buffer, grid } = await applyMeshOverlay(base, {
      cellSize: 32,
      strokeWidth: 1,
      opacity: 0.75,
      color: '#ff0000',
      majorEvery: 5,
      labels: 'major',
      dashed: true
    });

    const meta = await sharp(buffer).metadata();
    expect(meta.width).toBe(320);
    expect(meta.height).toBe(180);
    expect(grid.cols).toBe(10);
    expect(grid.rows).toBe(6);

    const svgNoLabels = buildMeshSvg(320, 180, { cellSize: 32, labels: 'none' });
    expect(svgNoLabels).not.toContain('<text');
  });

  it('renders normalized 0-1000 visual ruler (25/1000 minor, 100/1000 major & labels) accurately', async () => {
    const svg = buildMeshSvg(1920, 1080, DEFAULT_NORMALIZED_MESH_CONFIG);
    // Minor lines (25/1000 -> x=48, y=27 on 1920x1080) with opacity 0.45
    expect(svg).toContain('stroke-opacity="0.45"');
    expect(svg).toContain('x1="48.00" y1="0" x2="48.00" y2="1080"');
    expect(svg).toContain('x1="0" y1="27.00" x2="1920" y2="27.00"');
    // Major lines (100/1000 -> x=192, y=108) with opacity 0.85
    expect(svg).toContain('stroke-opacity="0.85"');
    expect(svg).toContain('x1="192.00" y1="0" x2="192.00" y2="1080"');
    expect(svg).toContain('x1="0" y1="108.00" x2="1920" y2="108.00"');
    // Major labels 0..900
    expect(svg).toContain('>0</text>');
    expect(svg).toContain('>100</text>');
    expect(svg).toContain('>500</text>');
    expect(svg).toContain('>900</text>');
    expect(svg).not.toContain('>25</text>');

    const base = await sharp({
      create: { width: 320, height: 180, channels: 4, background: { r: 30, g: 30, b: 30, alpha: 1 } }
    })
      .png()
      .toBuffer();

    const { buffer, grid } = await applyMeshOverlay(base, DEFAULT_NORMALIZED_MESH_CONFIG);
    const meta = await sharp(buffer).metadata();
    expect(meta.width).toBe(320);
    expect(meta.height).toBe(180);
    expect(grid.cols).toBe(40);
    expect(grid.rows).toBe(40);
    expect(grid.cellSize).toBe(25);
  });
});
