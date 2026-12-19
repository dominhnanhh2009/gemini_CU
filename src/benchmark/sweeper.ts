import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { applyMeshOverlay, parseMeshConfig, type MeshConfig } from '../vision/mesh.js';
import type { GeminiLocator, LocalizationMode } from '../vision/gemini.js';
import type { LoadedTarget } from './dataset.js';
import { centerErrorPx, isHit, type BenchmarkRunRecord } from './evaluator.js';

export interface ExperimentConfig {
  id: string;
  mode: LocalizationMode;
  meshConfig?: MeshConfig;
  description?: string;
}

export interface SweepOptions {
  locator: Pick<GeminiLocator, 'model' | 'locate'>;
  targets: LoadedTarget[];
  configs: ExperimentConfig[];
  jsonlPath: string;
  debugDir?: string;
  writeDebugImages?: boolean;
  maxRpm?: number;
  budget?: number;
  repeats?: number;
  retryApiErrors?: boolean;
  requestTimeoutMs?: number;
  onProgress?: (info: {
    completedInRun: number;
    skippedResume: number;
    budget: number;
    record: BenchmarkRunRecord;
  }) => void;
}

export interface SweepSummary {
  executedRequests: number;
  skippedResume: number;
  stoppedReason: 'completed' | 'budget_exhausted' | 'quota_exhausted';
  records: BenchmarkRunRecord[];
}

export function createBaselineConfig(id = 'baseline'): ExperimentConfig {
  return {
    id,
    mode: 'baseline',
    description: 'No mesh overlay; normalized 0-1000 coordinates'
  };
}

export function createMeshExperimentConfig(
  id: string,
  meshInput: Parameters<typeof parseMeshConfig>[0],
  description?: string
): ExperimentConfig {
  return {
    id,
    mode: 'mesh',
    meshConfig: parseMeshConfig(meshInput),
    description
  };
}

/**
 * Default Stage 1 sweep per progress_phase1.md:
 * baseline + cell sizes 16, 24, 32, 48, 64 px with starting point:
 * stroke 1px, opacity 100%, red, major every 5 cells, major labels, solid lines.
 */
export function getStage1Configs(): ExperimentConfig[] {
  const cellSizes = [16, 24, 32, 48, 64];
  return [
    createBaselineConfig('baseline'),
    ...cellSizes.map((cellSize) =>
      createMeshExperimentConfig(
        `mesh_c${cellSize}`,
        {
          cellSize,
          strokeWidth: 1,
          opacity: 1,
          color: '#ff0000',
          majorEvery: 5,
          labels: 'major',
          dashed: false
        },
        `Cell ${cellSize}px, 1px red, opacity 1.0, major/5 + major labels`
      )
    )
  ];
}

/**
 * Targeted style ablations around a selected cell size (not a full Cartesian product).
 */
export function getStyleAblationConfigs(cellSize: number): ExperimentConfig[] {
  const base = {
    cellSize,
    strokeWidth: 1,
    opacity: 1,
    color: '#ff0000',
    majorEvery: 5,
    labels: 'major' as const,
    dashed: false
  };
  return [
    createMeshExperimentConfig(
      `mesh_c${cellSize}_op50`,
      { ...base, opacity: 0.5 },
      `Cell ${cellSize}px, opacity 0.5`
    ),
    createMeshExperimentConfig(
      `mesh_c${cellSize}_dashed`,
      { ...base, dashed: true },
      `Cell ${cellSize}px, dashed minor lines`
    ),
    createMeshExperimentConfig(
      `mesh_c${cellSize}_blue`,
      { ...base, color: '#0066ff' },
      `Cell ${cellSize}px, blue lines`
    ),
    createMeshExperimentConfig(
      `mesh_c${cellSize}_labels_all`,
      { ...base, labels: 'all' },
      `Cell ${cellSize}px, label every cell`
    )
  ];
}

export function recordResumeKey(rec: {
  model: string;
  split: string;
  configId: string;
  targetId: string;
  repeat: number;
}): string {
  return `${rec.model}|${rec.split}|${rec.configId}|${rec.targetId}|${rec.repeat}`;
}

export async function loadJsonlRecords(jsonlPath: string): Promise<BenchmarkRunRecord[]> {
  try {
    const content = await fs.readFile(jsonlPath, 'utf8');
    const records: BenchmarkRunRecord[] = [];
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      records.push(JSON.parse(trimmed) as BenchmarkRunRecord);
    }
    return records;
  } catch (err: unknown) {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') {
      return [];
    }
    throw err;
  }
}

/**
 * Keeps only the latest record per resume key (useful when --retry-errors appends a retry).
 */
export function deduplicateRecords(records: BenchmarkRunRecord[]): BenchmarkRunRecord[] {
  const byKey = new Map<string, BenchmarkRunRecord>();
  for (const rec of records) {
    byKey.set(recordResumeKey(rec), rec);
  }
  return [...byKey.values()];
}

export async function appendJsonlRecord(
  jsonlPath: string,
  record: BenchmarkRunRecord
): Promise<void> {
  await fs.mkdir(path.dirname(jsonlPath), { recursive: true });
  await fs.appendFile(jsonlPath, JSON.stringify(record) + '\n', 'utf8');
}

export async function renderDebugImage(
  baseImageBuffer: Buffer,
  record: BenchmarkRunRecord,
  outPath: string
): Promise<void> {
  let canvas = baseImageBuffer;
  if (record.mode === 'mesh' && record.meshConfig) {
    const overlaid = await applyMeshOverlay(baseImageBuffer, record.meshConfig);
    canvas = overlaid.buffer;
  }

  const [left, top, right, bottom] = record.bbox;
  const w = record.imageWidth;
  const h = record.imageHeight;
  const bw = right - left;
  const bh = bottom - top;

  const predSvg = record.pixel
    ? [
        `<line x1="${(record.pixel.x - 10).toFixed(1)}" y1="${record.pixel.y.toFixed(1)}" x2="${(record.pixel.x + 10).toFixed(1)}" y2="${record.pixel.y.toFixed(1)}" stroke="#ef4444" stroke-width="2.5"/>`,
        `<line x1="${record.pixel.x.toFixed(1)}" y1="${(record.pixel.y - 10).toFixed(1)}" x2="${record.pixel.x.toFixed(1)}" y2="${(record.pixel.y + 10).toFixed(1)}" stroke="#ef4444" stroke-width="2.5"/>`,
        `<circle cx="${record.pixel.x.toFixed(1)}" cy="${record.pixel.y.toFixed(1)}" r="4.5" fill="#ef4444" stroke="#ffffff" stroke-width="1.5"/>`
      ].join('\n')
    : '';

  const statusText = record.errorType
    ? record.errorType.toUpperCase()
    : record.hit
      ? `HIT (${record.centerErrorPx?.toFixed(1) ?? '?'}px)`
      : `MISS (${record.centerErrorPx?.toFixed(1) ?? '?'}px)`;
  const badgeColor = record.errorType ? '#f59e0b' : record.hit ? '#16a34a' : '#dc2626';

  const overlaySvg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
    <rect x="${left}" y="${top}" width="${bw}" height="${bh}" fill="#22c55e" fill-opacity="0.18" stroke="#22c55e" stroke-width="2.5"/>
    ${predSvg}
    <rect x="${Math.max(0, w - 210)}" y="8" width="202" height="28" rx="5" fill="#0f172a" fill-opacity="0.85"/>
    <text x="${Math.max(10, w - 109)}" y="27" text-anchor="middle" font-family="Arial, sans-serif" font-size="13" font-weight="bold" fill="${badgeColor}">${statusText}</text>
  </svg>`;

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await sharp(canvas)
    .composite([{ input: Buffer.from(overlaySvg), top: 0, left: 0 }])
    .png()
    .toFile(outPath);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isQuotaError(httpStatus: number | null, message: string | null): boolean {
  if (httpStatus === 429) return true;
  if (!message) return false;
  return /RESOURCE_EXHAUSTED|quota|rate limit/i.test(message);
}

export async function runSweep(options: SweepOptions): Promise<SweepSummary> {
  const maxRpm = options.maxRpm ?? 6;
  const budget = options.budget ?? 150;
  const repeats = options.repeats ?? 1;
  const minIntervalMs = maxRpm > 0 ? Math.ceil(60_000 / maxRpm) : 0;

  const existingRaw = await loadJsonlRecords(options.jsonlPath);
  const existingMap = new Map<string, BenchmarkRunRecord>();
  for (const rec of existingRaw) {
    existingMap.set(recordResumeKey(rec), rec);
  }

  let executedRequests = 0;
  let skippedResume = 0;
  let lastRequestStart = 0;
  let consecutiveQuotaErrors = 0;
  let stoppedReason: SweepSummary['stoppedReason'] = 'completed';

  outer: for (let repeat = 0; repeat < repeats; repeat++) {
    for (const cfg of options.configs) {
      for (const target of options.targets) {
        const key = recordResumeKey({
          model: options.locator.model,
          split: target.split,
          configId: cfg.id,
          targetId: target.id,
          repeat
        });

        const prev = existingMap.get(key);
        if (prev && !(options.retryApiErrors && prev.errorType === 'api_error')) {
          skippedResume++;
          continue;
        }

        if (executedRequests >= budget) {
          stoppedReason = 'budget_exhausted';
          break outer;
        }

        if (lastRequestStart > 0 && minIntervalMs > 0) {
          const elapsed = Date.now() - lastRequestStart;
          if (elapsed < minIntervalMs) {
            await sleep(minIntervalMs - elapsed);
          }
        }
        lastRequestStart = Date.now();

        const resp = await options.locator.locate({
          imageBuffer: target.imageBuffer,
          imageWidth: target.width,
          imageHeight: target.height,
          instruction: target.instruction,
          mode: cfg.mode,
          meshConfig: cfg.meshConfig,
          timeoutMs: options.requestTimeoutMs
        });

        const hit = resp.ok && resp.pixel !== null ? isHit(resp.pixel, target.bbox) : false;
        const errPx =
          resp.ok && resp.pixel !== null
            ? Number(centerErrorPx(resp.pixel, target.bbox).toFixed(2))
            : null;

        const record: BenchmarkRunRecord = {
          timestamp: new Date().toISOString(),
          model: resp.model,
          configId: cfg.id,
          mode: cfg.mode,
          meshConfig: cfg.meshConfig,
          split: target.split,
          repeat,
          targetId: target.id,
          image: target.image,
          category: target.category,
          instruction: target.instruction,
          bbox: target.bbox,
          imageWidth: target.width,
          imageHeight: target.height,
          ok: resp.ok,
          errorType: resp.errorType,
          errorMessage: resp.errorMessage,
          httpStatus: resp.httpStatus,
          rawText: resp.rawText,
          rawPrediction: resp.rawPrediction,
          pixel: resp.pixel,
          hit,
          centerErrorPx: errPx,
          latencyMs: resp.latencyMs,
          usage: resp.usage,
          requestAudit: resp.requestAudit,
          rawApiResponse: resp.rawApiResponse
        };

        await appendJsonlRecord(options.jsonlPath, record);
        existingMap.set(key, record);
        executedRequests++;

        if (options.writeDebugImages && options.debugDir) {
          const repeatSuffix = repeats > 1 ? `_r${repeat}` : '';
          const debugOut = path.join(
            options.debugDir,
            `${target.split}_${cfg.id}`,
            `${target.id}${repeatSuffix}.png`
          );
          await renderDebugImage(target.imageBuffer, record, debugOut);
        }

        options.onProgress?.({
          completedInRun: executedRequests,
          skippedResume,
          budget,
          record
        });

        if (record.errorType === 'api_error' && isQuotaError(record.httpStatus, record.errorMessage)) {
          consecutiveQuotaErrors++;
          if (consecutiveQuotaErrors >= 3) {
            stoppedReason = 'quota_exhausted';
            break outer;
          }
        } else {
          consecutiveQuotaErrors = 0;
        }
      }
    }
  }

  return {
    executedRequests,
    skippedResume,
    stoppedReason,
    records: [...existingMap.values()]
  };
}
