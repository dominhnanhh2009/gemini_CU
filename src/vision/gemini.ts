import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { GoogleGenAI, Type } from '@google/genai';
import { z } from 'zod';
import {
  applyMeshOverlay,
  cellToCenterPixel,
  normalizedToPixel,
  type GridDimensions,
  type MeshConfig,
  type PixelPoint
} from './mesh.js';

export type LocalizationMode = 'baseline' | 'mesh';
export type LocalizationErrorType = 'api_error' | 'invalid_response';

export interface TokenUsage {
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
}

export interface LocateRequest {
  imageBuffer: Buffer;
  imageWidth: number;
  imageHeight: number;
  instruction: string;
  mode: LocalizationMode;
  meshConfig?: MeshConfig;
  timeoutMs?: number;
}

export interface RequestAuditInfo {
  model: string;
  mode: LocalizationMode;
  prompt: string;
  temperature: number;
  responseMimeType: string;
  responseSchema: Record<string, unknown>;
}

export interface LocateResponse {
  ok: boolean;
  mode: LocalizationMode;
  model: string;
  errorType: LocalizationErrorType | null;
  errorMessage: string | null;
  httpStatus: number | null;
  rawText: string | null;
  rawPrediction: { x: number; y: number } | { col: number; row: number } | null;
  pixel: PixelPoint | null;
  latencyMs: number;
  usage: TokenUsage | null;
  /** The exact PNG buffer sent to Gemini (useful for debug visualization). */
  sentImageBuffer: Buffer;
  grid?: GridDimensions;
  /** Exact prompt, schema, and inference config sent to Gemini for auditability. */
  requestAudit: RequestAuditInfo;
  /** Raw API response metadata and candidates returned by Gemini SDK. */
  rawApiResponse: Record<string, unknown> | null;
}

const BaselinePredictionSchema = z.object({
  x: z.number(),
  y: z.number()
});

const MeshPredictionSchema = z.object({
  col: z.number(),
  row: z.number()
});

export function loadEnvFileIfPresent(cwd = process.cwd()): void {
  const envPath = path.join(cwd, '.env');
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

export function resolveGeminiConfig(overrides?: { apiKey?: string; model?: string }): {
  apiKey: string;
  model: string;
} {
  loadEnvFileIfPresent();
  const apiKey = (overrides?.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  const model = (overrides?.model ?? process.env.GEMINI_MODEL ?? '').trim();

  if (!apiKey) {
    throw new Error('Missing GEMINI_API_KEY. Configure it in environment variables or .env.');
  }
  if (!model) {
    throw new Error('Missing GEMINI_MODEL. Configure a verified model ID in environment variables or .env.');
  }
  return { apiKey, model };
}

export function buildBaselinePrompt(instruction: string): string {
  return [
    'You are locating a GUI target on a screenshot.',
    `Target: ${instruction}`,
    'Return ONLY JSON with normalized coordinates {"x": number, "y": number} for the center of the target element, where x is in [0, 1000] (0=left, 1000=right) and y is in [0, 1000] (0=top, 1000=bottom).'
  ].join('\n');
}

export function buildMeshPrompt(instruction: string, grid: GridDimensions, meshConfig: MeshConfig): string {
  const labelDesc =
    meshConfig.labels === 'none'
      ? 'Grid lines have no numeric labels; count cells starting from 0 at the top-left.'
      : meshConfig.labels === 'all'
        ? 'Every column (top edge) and row (left edge) is labeled with its 0-based index placed inside the cell.'
        : `Major lines appear every ${meshConfig.majorEvery} cells, with 0-based column indices along the top edge and row indices along the left edge placed inside the corresponding cell.`;

  return [
    'You are locating a GUI target on a screenshot overlaid with a coordinate grid mesh.',
    `Grid dimensions: ${grid.cols} columns (col: 0 to ${grid.cols - 1}, left to right) and ${grid.rows} rows (row: 0 to ${grid.rows - 1}, top to bottom). Cell size is ${grid.cellSize}x${grid.cellSize} px.`,
    labelDesc,
    `Target: ${instruction}`,
    'Return ONLY JSON {"col": integer, "row": integer} for the 0-based grid cell containing the center of the target element.'
  ].join('\n');
}

export function parseAndValidateModelOutput(
  rawText: string,
  mode: LocalizationMode,
  width: number,
  height: number,
  cellSize?: number
):
  | { ok: true; rawPrediction: { x: number; y: number } | { col: number; row: number }; pixel: PixelPoint }
  | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON response: ${err instanceof Error ? err.message : String(err)}`
    };
  }

  if (mode === 'baseline') {
    const parsed = BaselinePredictionSchema.safeParse(json);
    if (!parsed.success) {
      return {
        ok: false,
        error: `Baseline schema validation failed: ${parsed.error.issues.map((i) => i.message).join('; ')}`
      };
    }
    const conv = normalizedToPixel(parsed.data.x, parsed.data.y, width, height);
    if (!conv.ok) {
      return { ok: false, error: conv.error };
    }
    return { ok: true, rawPrediction: parsed.data, pixel: conv.pixel };
  }

  if (!cellSize) {
    return { ok: false, error: 'Missing cellSize for mesh validation' };
  }
  const parsed = MeshPredictionSchema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      error: `Mesh schema validation failed: ${parsed.error.issues.map((i) => i.message).join('; ')}`
    };
  }
  const conv = cellToCenterPixel(parsed.data.col, parsed.data.row, width, height, cellSize);
  if (!conv.ok) {
    return { ok: false, error: conv.error };
  }
  return { ok: true, rawPrediction: parsed.data, pixel: conv.pixel };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms (${label})`)), ms);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function extractHttpStatus(err: unknown): number | null {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status: unknown }).status;
    if (typeof status === 'number') return status;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/"code"\s*:\s*(\d{3})/);
  return match ? Number(match[1]) : null;
}

export class GeminiLocator {
  private readonly ai: GoogleGenAI;
  public readonly model: string;

  constructor(options?: { apiKey?: string; model?: string }) {
    const cfg = resolveGeminiConfig(options);
    this.ai = new GoogleGenAI({ apiKey: cfg.apiKey });
    this.model = cfg.model;
  }

  async locate(req: LocateRequest): Promise<LocateResponse> {
    let sentImageBuffer = req.imageBuffer;
    let grid: GridDimensions | undefined;
    let prompt: string;

    if (req.mode === 'mesh') {
      if (!req.meshConfig) {
        throw new Error('meshConfig is required when mode is "mesh"');
      }
      const overlaid = await applyMeshOverlay(req.imageBuffer, req.meshConfig);
      sentImageBuffer = overlaid.buffer;
      grid = overlaid.grid;
      prompt = buildMeshPrompt(req.instruction, grid, req.meshConfig);
    } else {
      prompt = buildBaselinePrompt(req.instruction);
    }

    const responseSchema =
      req.mode === 'baseline'
        ? {
            type: Type.OBJECT,
            properties: {
              x: { type: Type.NUMBER },
              y: { type: Type.NUMBER }
            },
            required: ['x', 'y']
          }
        : {
            type: Type.OBJECT,
            properties: {
              col: { type: Type.INTEGER },
              row: { type: Type.INTEGER }
            },
            required: ['col', 'row']
          };

    const requestAudit: RequestAuditInfo = {
      model: this.model,
      mode: req.mode,
      prompt,
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema
    };

    const timeoutMs = req.timeoutMs ?? 30000;
    const start = performance.now();

    try {
      const response = await withTimeout(
        this.ai.models.generateContent({
          model: this.model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'image/png',
                    data: sentImageBuffer.toString('base64')
                  }
                },
                { text: prompt }
              ]
            }
          ],
          config: {
            temperature: requestAudit.temperature,
            responseMimeType: requestAudit.responseMimeType,
            responseSchema
          }
        }),
        timeoutMs,
        `${this.model}:${req.mode}`
      );

      const latencyMs = Math.round(performance.now() - start);
      const rawText = (response.text ?? '').trim();
      const rawApiResponse: Record<string, unknown> = {
        responseId: response.responseId ?? null,
        modelVersion: response.modelVersion ?? null,
        candidates: response.candidates ?? null,
        usageMetadata: response.usageMetadata ?? null
      };
      const usageMeta = response.usageMetadata;
      const usage: TokenUsage | null = usageMeta
        ? {
            promptTokens: usageMeta.promptTokenCount ?? 0,
            candidatesTokens: usageMeta.candidatesTokenCount ?? 0,
            totalTokens: usageMeta.totalTokenCount ?? 0
          }
        : null;

      const validated = parseAndValidateModelOutput(
        rawText,
        req.mode,
        req.imageWidth,
        req.imageHeight,
        req.meshConfig?.cellSize
      );

      if (!validated.ok) {
        return {
          ok: false,
          mode: req.mode,
          model: this.model,
          errorType: 'invalid_response',
          errorMessage: validated.error,
          httpStatus: null,
          rawText,
          rawPrediction: null,
          pixel: null,
          latencyMs,
          usage,
          sentImageBuffer,
          grid,
          requestAudit,
          rawApiResponse
        };
      }

      return {
        ok: true,
        mode: req.mode,
        model: this.model,
        errorType: null,
        errorMessage: null,
        httpStatus: null,
        rawText,
        rawPrediction: validated.rawPrediction,
        pixel: validated.pixel,
        latencyMs,
        usage,
        sentImageBuffer,
        grid,
        requestAudit,
        rawApiResponse
      };
    } catch (err) {
      const latencyMs = Math.round(performance.now() - start);
      return {
        ok: false,
        mode: req.mode,
        model: this.model,
        errorType: 'api_error',
        errorMessage: err instanceof Error ? err.message : String(err),
        httpStatus: extractHttpStatus(err),
        rawText: null,
        rawPrediction: null,
        pixel: null,
        latencyMs,
        usage: null,
        sentImageBuffer,
        grid,
        requestAudit,
        rawApiResponse: null
      };
    }
  }
}
