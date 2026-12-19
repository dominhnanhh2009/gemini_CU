import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDataset } from '../src/benchmark/dataset.js';
import { createBaselineConfig, createMeshExperimentConfig, loadJsonlRecords, runSweep } from '../src/benchmark/sweeper.js';
import { generateReports } from '../src/benchmark/report.js';
import type { LocateRequest, LocateResponse } from '../src/vision/gemini.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('dataset and sweeper integration', () => {
  it('loads and validates the bundled samples/targets.json dataset', async () => {
    const all = await loadDataset(path.resolve(process.cwd(), 'samples', 'targets.json'), 'all');
    const tuning = await loadDataset(path.resolve(process.cwd(), 'samples', 'targets.json'), 'tuning');
    const val = await loadDataset(path.resolve(process.cwd(), 'samples', 'targets.json'), 'validation');

    expect(all.length).toBeGreaterThanOrEqual(18);
    expect(tuning.length).toBeGreaterThan(0);
    expect(val.length).toBeGreaterThan(0);
    expect(tuning.length + val.length).toBe(all.length);
  });

  it('supports budget stop, JSONL persistence, resume, debug images, and reporting', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-cu-test-'));
    tempDirs.push(tmpDir);
    const jsonlPath = path.join(tmpDir, 'runs.jsonl');
    const debugDir = path.join(tmpDir, 'debug');

    const targets = (await loadDataset(path.resolve(process.cwd(), 'samples', 'targets.json'), 'tuning')).slice(0, 3);
    const configs = [
      createBaselineConfig('baseline'),
      createMeshExperimentConfig('mesh_c32', { cellSize: 32 })
    ];

    let callCount = 0;
    const mockLocator = {
      model: 'mock-model',
      async locate(req: LocateRequest): Promise<LocateResponse> {
        callCount++;
        return {
          ok: true,
          mode: req.mode,
          model: 'mock-model',
          errorType: null,
          errorMessage: null,
          httpStatus: null,
          rawText: '{"x":500,"y":500}',
          rawPrediction: { x: 500, y: 500 },
          pixel: { x: 640, y: 360 },
          latencyMs: 120,
          usage: { promptTokens: 100, candidatesTokens: 10, totalTokens: 110 },
          sentImageBuffer: req.imageBuffer,
          requestAudit: {
            model: 'mock-model',
            mode: req.mode,
            prompt: 'mock',
            temperature: 0,
            responseMimeType: 'application/json',
            responseSchema: {}
          },
          rawApiResponse: { mock: true }
        };
      }
    };

    // First run with budget=4 out of 6 total pairs -> stops at budget_exhausted
    const run1 = await runSweep({
      locator: mockLocator,
      targets,
      configs,
      jsonlPath,
      debugDir,
      writeDebugImages: true,
      maxRpm: 0,
      budget: 4
    });

    expect(run1.stoppedReason).toBe('budget_exhausted');
    expect(run1.executedRequests).toBe(4);
    expect(callCount).toBe(4);

    // Resume second run -> skips 4, executes remaining 2
    const run2 = await runSweep({
      locator: mockLocator,
      targets,
      configs,
      jsonlPath,
      debugDir,
      writeDebugImages: true,
      maxRpm: 0,
      budget: 10
    });

    expect(run2.stoppedReason).toBe('completed');
    expect(run2.skippedResume).toBe(4);
    expect(run2.executedRequests).toBe(2);
    expect(callCount).toBe(6);

    const persisted = await loadJsonlRecords(jsonlPath);
    expect(persisted).toHaveLength(6);

    const rep = await generateReports(persisted, tmpDir);
    const md = await fs.readFile(rep.reportMd, 'utf8');
    const summaryCsv = await fs.readFile(rep.summaryCsv, 'utf8');
    expect(md).toContain('baseline');
    expect(md).toContain('mesh_c32');
    expect(summaryCsv).toContain('hit_rate_end_to_end');
  });

  it('stops early after 3 consecutive quota 429 errors', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-cu-quota-'));
    tempDirs.push(tmpDir);
    const targets = (await loadDataset(path.resolve(process.cwd(), 'samples', 'targets.json'), 'tuning')).slice(0, 5);

    let calls = 0;
    const quotaLocator = {
      model: 'mock-model',
      async locate(req: LocateRequest): Promise<LocateResponse> {
        calls++;
        return {
          ok: false,
          mode: req.mode,
          model: 'mock-model',
          errorType: 'api_error',
          errorMessage: 'RESOURCE_EXHAUSTED: quota exceeded',
          httpStatus: 429,
          rawText: null,
          rawPrediction: null,
          pixel: null,
          latencyMs: 50,
          usage: null,
          sentImageBuffer: req.imageBuffer,
          requestAudit: {
            model: 'mock-model',
            mode: req.mode,
            prompt: 'mock',
            temperature: 0,
            responseMimeType: 'application/json',
            responseSchema: {}
          },
          rawApiResponse: null
        };
      }
    };

    const res = await runSweep({
      locator: quotaLocator,
      targets,
      configs: [createBaselineConfig('baseline')],
      jsonlPath: path.join(tmpDir, 'runs.jsonl'),
      maxRpm: 0,
      budget: 10
    });

    expect(res.stoppedReason).toBe('quota_exhausted');
    expect(calls).toBe(3);
  });
});
