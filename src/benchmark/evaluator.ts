import type { BBox, DatasetSplit, TargetCategory } from './dataset.js';
import type {
  LocalizationErrorType,
  LocalizationMode,
  RequestAuditInfo,
  TokenUsage
} from '../vision/gemini.js';
import type { MeshConfig, PixelPoint } from '../vision/mesh.js';

export interface BenchmarkRunRecord {
  timestamp: string;
  model: string;
  configId: string;
  mode: LocalizationMode;
  meshConfig?: MeshConfig;
  split: DatasetSplit;
  repeat: number;
  targetId: string;
  image: string;
  category: TargetCategory;
  instruction: string;
  bbox: BBox;
  imageWidth: number;
  imageHeight: number;
  ok: boolean;
  errorType: LocalizationErrorType | null;
  errorMessage: string | null;
  httpStatus: number | null;
  rawText: string | null;
  rawPrediction: { x: number; y: number } | { col: number; row: number } | null;
  pixel: PixelPoint | null;
  hit: boolean;
  centerErrorPx: number | null;
  latencyMs: number;
  usage: TokenUsage | null;
  requestAudit?: RequestAuditInfo;
  rawApiResponse?: Record<string, unknown> | null;
}

export interface CategoryBreakdown {
  total: number;
  valid: number;
  hits: number;
  hitRateEndToEnd: number;
}

export interface ConfigMetrics {
  model: string;
  split: DatasetSplit;
  configId: string;
  mode: LocalizationMode;
  meshConfig?: MeshConfig;
  totalRequests: number;
  apiCompletedCount: number;
  apiErrorCount: number;
  apiErrorRate: number;
  invalidResponseCount: number;
  invalidResponseRate: number;
  validCount: number;
  hitCount: number;
  hitRateEndToEnd: number;
  hitRateOnValid: number;
  meanCenterErrorPx: number | null;
  medianCenterErrorPx: number | null;
  meanLatencyMs: number | null;
  p95LatencyMs: number | null;
  totalPromptTokens: number;
  totalCandidatesTokens: number;
  totalTokens: number;
  meanTotalTokens: number | null;
  byCategory: Record<TargetCategory, CategoryBreakdown>;
}

/**
 * Checks whether pixel point lies inside bbox [left, top, right, bottom].
 * Right and bottom boundaries are exclusive per SPEC.md.
 */
export function isHit(point: PixelPoint, bbox: BBox): boolean {
  const [left, top, right, bottom] = bbox;
  return point.x >= left && point.x < right && point.y >= top && point.y < bottom;
}

export function bboxCenter(bbox: BBox): PixelPoint {
  const [left, top, right, bottom] = bbox;
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2
  };
}

export function centerErrorPx(point: PixelPoint, bbox: BBox): number {
  const center = bboxCenter(bbox);
  return Math.hypot(point.x - center.x, point.y - center.y);
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const vLo = sorted[lo]!;
  const vHi = sorted[hi]!;
  if (lo === hi) return vLo;
  return vLo + (vHi - vLo) * (idx - lo);
}

export function aggregateMetrics(records: BenchmarkRunRecord[]): ConfigMetrics[] {
  const groups = new Map<string, BenchmarkRunRecord[]>();
  for (const rec of records) {
    const key = `${rec.model}|${rec.split}|${rec.configId}`;
    const list = groups.get(key);
    if (list) {
      list.push(rec);
    } else {
      groups.set(key, [rec]);
    }
  }

  const results: ConfigMetrics[] = [];

  for (const list of groups.values()) {
    const first = list[0]!;
    const totalRequests = list.length;
    const apiErrorCount = list.filter((r) => r.errorType === 'api_error').length;
    const apiCompletedCount = totalRequests - apiErrorCount;
    const invalidResponseCount = list.filter((r) => r.errorType === 'invalid_response').length;
    const validRecords = list.filter((r) => r.ok && r.pixel !== null);
    const validCount = validRecords.length;
    const hitCount = validRecords.filter((r) => r.hit).length;

    const errors = validRecords
      .map((r) => r.centerErrorPx)
      .filter((v): v is number => typeof v === 'number');
    const latencies = list
      .filter((r) => r.errorType !== 'api_error')
      .map((r) => r.latencyMs);

    const tokenRecords = list.filter((r) => r.usage !== null);
    const totalPromptTokens = tokenRecords.reduce((s, r) => s + (r.usage?.promptTokens ?? 0), 0);
    const totalCandidatesTokens = tokenRecords.reduce(
      (s, r) => s + (r.usage?.candidatesTokens ?? 0),
      0
    );
    const totalTokens = tokenRecords.reduce((s, r) => s + (r.usage?.totalTokens ?? 0), 0);

    const categories: TargetCategory[] = [
      'large_button',
      'small_icon',
      'checkbox',
      'adjacent_target'
    ];
    const byCategory = {} as Record<TargetCategory, CategoryBreakdown>;
    for (const cat of categories) {
      const catRecs = list.filter((r) => r.category === cat);
      const catValid = catRecs.filter((r) => r.ok && r.pixel !== null).length;
      const catHits = catRecs.filter((r) => r.ok && r.hit).length;
      byCategory[cat] = {
        total: catRecs.length,
        valid: catValid,
        hits: catHits,
        hitRateEndToEnd: catRecs.length > 0 ? catHits / catRecs.length : 0
      };
    }

    results.push({
      model: first.model,
      split: first.split,
      configId: first.configId,
      mode: first.mode,
      meshConfig: first.meshConfig,
      totalRequests,
      apiCompletedCount,
      apiErrorCount,
      apiErrorRate: totalRequests > 0 ? apiErrorCount / totalRequests : 0,
      invalidResponseCount,
      invalidResponseRate: apiCompletedCount > 0 ? invalidResponseCount / apiCompletedCount : 0,
      validCount,
      hitCount,
      hitRateEndToEnd: totalRequests > 0 ? hitCount / totalRequests : 0,
      hitRateOnValid: validCount > 0 ? hitCount / validCount : 0,
      meanCenterErrorPx: mean(errors),
      medianCenterErrorPx: percentile(errors, 0.5),
      meanLatencyMs: mean(latencies),
      p95LatencyMs: percentile(latencies, 0.95),
      totalPromptTokens,
      totalCandidatesTokens,
      totalTokens,
      meanTotalTokens: tokenRecords.length > 0 ? totalTokens / tokenRecords.length : null,
      byCategory
    });
  }

  return results;
}
