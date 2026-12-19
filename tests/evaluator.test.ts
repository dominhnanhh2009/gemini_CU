import { describe, expect, it } from 'vitest';
import {
  aggregateMetrics,
  bboxCenter,
  centerErrorPx,
  isHit,
  type BenchmarkRunRecord
} from '../src/benchmark/evaluator.js';
import { parseAndValidateModelOutput } from '../src/vision/gemini.js';

describe('evaluator hit/miss and validation', () => {
  it('evaluates bbox hits with inclusive left/top and exclusive right/bottom', () => {
    const bbox: [number, number, number, number] = [100, 200, 150, 240];
    // Inside
    expect(isHit({ x: 125, y: 220 }, bbox)).toBe(true);
    // Inclusive top-left corner
    expect(isHit({ x: 100, y: 200 }, bbox)).toBe(true);
    // Just inside right/bottom
    expect(isHit({ x: 149.9, y: 239.9 }, bbox)).toBe(true);
    // Exclusive right/bottom boundaries -> MISS
    expect(isHit({ x: 150, y: 220 }, bbox)).toBe(false);
    expect(isHit({ x: 125, y: 240 }, bbox)).toBe(false);
    expect(isHit({ x: 150, y: 240 }, bbox)).toBe(false);
    // Outside left/top
    expect(isHit({ x: 99.9, y: 220 }, bbox)).toBe(false);
    expect(isHit({ x: 125, y: 199.9 }, bbox)).toBe(false);
  });

  it('computes bbox center and Euclidean pixel error', () => {
    const bbox: [number, number, number, number] = [100, 200, 160, 240];
    expect(bboxCenter(bbox)).toEqual({ x: 130, y: 220 });
    expect(centerErrorPx({ x: 130, y: 220 }, bbox)).toBe(0);
    expect(centerErrorPx({ x: 133, y: 224 }, bbox)).toBeCloseTo(5, 6);
  });

  it('validates baseline and mesh JSON responses strictly', () => {
    const okBase = parseAndValidateModelOutput('{"x": 500, "y": 250}', 'baseline', 1000, 800);
    expect(okBase.ok).toBe(true);
    if (okBase.ok) {
      expect(okBase.pixel).toEqual({ x: 500, y: 200 });
    }

    expect(parseAndValidateModelOutput('not json', 'baseline', 1000, 800).ok).toBe(false);
    expect(parseAndValidateModelOutput('{"x": 1005, "y": 250}', 'baseline', 1000, 800).ok).toBe(false);
    expect(parseAndValidateModelOutput('{"x": -1, "y": 250}', 'baseline', 1000, 800).ok).toBe(false);
    expect(parseAndValidateModelOutput('{"col": 1, "row": 1}', 'baseline', 1000, 800).ok).toBe(false);

    const okMesh = parseAndValidateModelOutput('{"col": 2, "row": 3}', 'mesh', 100, 100, 32);
    expect(okMesh.ok).toBe(true);
    if (okMesh.ok) {
      // col 2: [64, 96) -> 80; row 3: [96, 100) -> 98
      expect(okMesh.pixel).toEqual({ x: 80, y: 98 });
    }

    // Out-of-bounds cell (cols=4 -> valid 0..3)
    expect(parseAndValidateModelOutput('{"col": 4, "row": 0}', 'mesh', 100, 100, 32).ok).toBe(false);
    // Float col rejected
    expect(parseAndValidateModelOutput('{"col": 1.2, "row": 0}', 'mesh', 100, 100, 32).ok).toBe(false);
  });

  it('separates API errors, invalid responses, and valid hit rates with clear denominators', () => {
    const baseRec: Omit<BenchmarkRunRecord, 'targetId' | 'ok' | 'errorType' | 'hit' | 'pixel' | 'centerErrorPx' | 'latencyMs' | 'usage'> = {
      timestamp: '2026-12-19T00:00:00Z',
      model: 'gemini-3.1-flash-lite',
      configId: 'baseline',
      mode: 'baseline',
      split: 'tuning',
      repeat: 0,
      image: '01_dashboard.png',
      category: 'large_button',
      instruction: 'Click button',
      bbox: [100, 100, 200, 140],
      imageWidth: 1280,
      imageHeight: 720,
      errorMessage: null,
      httpStatus: null,
      rawText: null,
      rawPrediction: null
    };

    const records: BenchmarkRunRecord[] = [
      // 1: valid hit
      {
        ...baseRec,
        targetId: 't1',
        ok: true,
        errorType: null,
        hit: true,
        pixel: { x: 150, y: 120 },
        centerErrorPx: 0,
        latencyMs: 1000,
        usage: { promptTokens: 100, candidatesTokens: 10, totalTokens: 110 }
      },
      // 2: valid miss
      {
        ...baseRec,
        targetId: 't2',
        ok: true,
        errorType: null,
        hit: false,
        pixel: { x: 210, y: 120 },
        centerErrorPx: 60,
        latencyMs: 1400,
        usage: { promptTokens: 100, candidatesTokens: 10, totalTokens: 110 }
      },
      // 3: invalid response (API completed, bad coords)
      {
        ...baseRec,
        targetId: 't3',
        ok: false,
        errorType: 'invalid_response',
        hit: false,
        pixel: null,
        centerErrorPx: null,
        latencyMs: 1200,
        usage: { promptTokens: 100, candidatesTokens: 10, totalTokens: 110 }
      },
      // 4: API error (429)
      {
        ...baseRec,
        targetId: 't4',
        ok: false,
        errorType: 'api_error',
        httpStatus: 429,
        hit: false,
        pixel: null,
        centerErrorPx: null,
        latencyMs: 500,
        usage: null
      }
    ];

    const [m] = aggregateMetrics(records);
    expect(m).toBeDefined();
    expect(m!.totalRequests).toBe(4);
    expect(m!.apiErrorCount).toBe(1);
    expect(m!.apiErrorRate).toBeCloseTo(0.25);
    expect(m!.apiCompletedCount).toBe(3);
    expect(m!.invalidResponseCount).toBe(1);
    expect(m!.invalidResponseRate).toBeCloseTo(1 / 3);
    expect(m!.validCount).toBe(2);
    expect(m!.hitCount).toBe(1);
    expect(m!.hitRateEndToEnd).toBeCloseTo(0.25); // 1 / 4
    expect(m!.hitRateOnValid).toBeCloseTo(0.5); // 1 / 2
    expect(m!.meanCenterErrorPx).toBeCloseTo(30);
    expect(m!.meanLatencyMs).toBeCloseTo(1200); // excludes api_error
    expect(m!.totalTokens).toBe(330);
  });
});
