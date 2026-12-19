import fs from 'node:fs/promises';
import path from 'node:path';
import type { BenchmarkRunRecord, ConfigMetrics } from './evaluator.js';
import { aggregateMetrics } from './evaluator.js';
import { deduplicateRecords } from './sweeper.js';

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

function fmtPct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function fmtNum(val: number | null, digits = 1): string {
  return val === null ? 'n/a' : val.toFixed(digits);
}

function describeMesh(m: ConfigMetrics): string {
  if (m.mode === 'baseline' || !m.meshConfig) return 'none (normalized 0-1000)';
  const c = m.meshConfig;
  return `cell=${c.cellSize}px, stroke=${c.strokeWidth}px, op=${c.opacity}, color=${c.color}, major=${c.majorEvery}, labels=${c.labels}, dashed=${c.dashed}`;
}

export async function writeSummaryCsv(metrics: ConfigMetrics[], outPath: string): Promise<void> {
  const headers = [
    'model',
    'split',
    'config_id',
    'mode',
    'mesh_params',
    'total_requests',
    'api_completed',
    'api_errors',
    'api_error_rate',
    'invalid_responses',
    'invalid_response_rate',
    'valid_predictions',
    'hits',
    'hit_rate_end_to_end',
    'hit_rate_on_valid',
    'mean_center_error_px',
    'median_center_error_px',
    'mean_latency_ms',
    'p95_latency_ms',
    'total_prompt_tokens',
    'total_candidates_tokens',
    'total_tokens',
    'mean_total_tokens'
  ];

  const rows = metrics.map((m) => [
    m.model,
    m.split,
    m.configId,
    m.mode,
    describeMesh(m),
    m.totalRequests,
    m.apiCompletedCount,
    m.apiErrorCount,
    m.apiErrorRate.toFixed(4),
    m.invalidResponseCount,
    m.invalidResponseRate.toFixed(4),
    m.validCount,
    m.hitCount,
    m.hitRateEndToEnd.toFixed(4),
    m.hitRateOnValid.toFixed(4),
    m.meanCenterErrorPx !== null ? m.meanCenterErrorPx.toFixed(2) : '',
    m.medianCenterErrorPx !== null ? m.medianCenterErrorPx.toFixed(2) : '',
    m.meanLatencyMs !== null ? m.meanLatencyMs.toFixed(1) : '',
    m.p95LatencyMs !== null ? m.p95LatencyMs.toFixed(1) : '',
    m.totalPromptTokens,
    m.totalCandidatesTokens,
    m.totalTokens,
    m.meanTotalTokens !== null ? m.meanTotalTokens.toFixed(1) : ''
  ]);

  const lines = [headers.join(','), ...rows.map((r) => r.map(csvEscape).join(','))];
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, lines.join('\n') + '\n', 'utf8');
}

export async function writePredictionsCsv(
  records: BenchmarkRunRecord[],
  outPath: string
): Promise<void> {
  const headers = [
    'timestamp',
    'model',
    'split',
    'config_id',
    'mode',
    'repeat',
    'target_id',
    'image',
    'category',
    'bbox',
    'ok',
    'error_type',
    'http_status',
    'error_message',
    'raw_prediction',
    'pred_x',
    'pred_y',
    'hit',
    'center_error_px',
    'latency_ms',
    'prompt_tokens',
    'candidates_tokens',
    'total_tokens'
  ];

  const rows = records.map((r) => [
    r.timestamp,
    r.model,
    r.split,
    r.configId,
    r.mode,
    r.repeat,
    r.targetId,
    r.image,
    r.category,
    r.bbox.join(' '),
    r.ok,
    r.errorType ?? '',
    r.httpStatus ?? '',
    r.errorMessage ?? '',
    r.rawPrediction ? JSON.stringify(r.rawPrediction) : '',
    r.pixel ? r.pixel.x.toFixed(2) : '',
    r.pixel ? r.pixel.y.toFixed(2) : '',
    r.hit,
    r.centerErrorPx !== null ? r.centerErrorPx.toFixed(2) : '',
    r.latencyMs,
    r.usage?.promptTokens ?? '',
    r.usage?.candidatesTokens ?? '',
    r.usage?.totalTokens ?? ''
  ]);

  const lines = [headers.join(','), ...rows.map((r) => r.map(csvEscape).join(','))];
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, lines.join('\n') + '\n', 'utf8');
}

function renderSplitTable(metrics: ConfigMetrics[]): string {
  const baseline = metrics.find((m) => m.mode === 'baseline');
  const sorted = [...metrics].sort((a, b) => {
    if (a.mode === 'baseline' && b.mode !== 'baseline') return -1;
    if (b.mode === 'baseline' && a.mode !== 'baseline') return 1;
    if (b.hitRateEndToEnd !== a.hitRateEndToEnd) return b.hitRateEndToEnd - a.hitRateEndToEnd;
    return (a.meanCenterErrorPx ?? Infinity) - (b.meanCenterErrorPx ?? Infinity);
  });

  const lines = [
    '| Config | Mode / Mesh | Hit (E2E) | vs Baseline | Hit (Valid) | Mean / Median Err (px) | Mean / P95 Latency (ms) | Mean Tokens | Invalid | API Err |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|'
  ];

  for (const m of sorted) {
    const delta =
      baseline && m.configId !== baseline.configId
        ? `${m.hitRateEndToEnd - baseline.hitRateEndToEnd >= 0 ? '+' : ''}${((m.hitRateEndToEnd - baseline.hitRateEndToEnd) * 100).toFixed(1)} pp`
        : baseline && m.configId === baseline.configId
          ? '0.0 pp'
          : 'n/a';

    lines.push(
      `| \`${m.configId}\` | ${describeMesh(m)} | ${m.hitCount}/${m.totalRequests} (${fmtPct(m.hitRateEndToEnd)}) | ${delta} | ${m.hitCount}/${m.validCount} (${fmtPct(m.hitRateOnValid)}) | ${fmtNum(m.meanCenterErrorPx)} / ${fmtNum(m.medianCenterErrorPx)} | ${fmtNum(m.meanLatencyMs, 0)} / ${fmtNum(m.p95LatencyMs, 0)} | ${fmtNum(m.meanTotalTokens, 0)} | ${m.invalidResponseCount}/${m.apiCompletedCount} (${fmtPct(m.invalidResponseRate)}) | ${m.apiErrorCount}/${m.totalRequests} (${fmtPct(m.apiErrorRate)}) |`
    );
  }
  return lines.join('\n');
}

function renderCategoryTable(metrics: ConfigMetrics[]): string {
  const lines = [
    '| Config | large_button | small_icon | checkbox | adjacent_target |',
    '|---|---:|---:|---:|---:|'
  ];
  for (const m of metrics) {
    const cell = (cat: keyof ConfigMetrics['byCategory']) => {
      const c = m.byCategory[cat];
      return `${c.hits}/${c.total} (${fmtPct(c.hitRateEndToEnd)})`;
    };
    lines.push(
      `| \`${m.configId}\` | ${cell('large_button')} | ${cell('small_icon')} | ${cell('checkbox')} | ${cell('adjacent_target')} |`
    );
  }
  return lines.join('\n');
}

export async function generateReports(
  rawRecords: BenchmarkRunRecord[],
  outDir: string
): Promise<{ metrics: ConfigMetrics[]; summaryCsv: string; predictionsCsv: string; reportMd: string }> {
  const records = deduplicateRecords(rawRecords);
  const metrics = aggregateMetrics(records);

  const summaryCsv = path.join(outDir, 'summary.csv');
  const predictionsCsv = path.join(outDir, 'predictions.csv');
  const reportMd = path.join(outDir, 'report.md');

  await writeSummaryCsv(metrics, summaryCsv);
  await writePredictionsCsv(records, predictionsCsv);

  const models = [...new Set(records.map((r) => r.model))];
  const tuningMetrics = metrics.filter((m) => m.split === 'tuning');
  const valMetrics = metrics.filter((m) => m.split === 'validation');

  const totalApiCalls = records.length;
  const totalApiErrors = records.filter((r) => r.errorType === 'api_error').length;
  const totalInvalid = records.filter((r) => r.errorType === 'invalid_response').length;
  const totalTokensAll = records.reduce((s, r) => s + (r.usage?.totalTokens ?? 0), 0);

  const pickBest = (list: ConfigMetrics[]) =>
    [...list]
      .filter((m) => m.mode === 'mesh')
      .sort((a, b) => {
        if (b.hitRateEndToEnd !== a.hitRateEndToEnd) return b.hitRateEndToEnd - a.hitRateEndToEnd;
        return (a.meanCenterErrorPx ?? Infinity) - (b.meanCenterErrorPx ?? Infinity);
      })[0];

  const tuningBaseline = tuningMetrics.find((m) => m.mode === 'baseline');
  const tuningBestMesh = pickBest(tuningMetrics);
  const valBaseline = valMetrics.find((m) => m.mode === 'baseline');
  const valBestMesh = pickBest(valMetrics);

  const md: string[] = [
    '# Phase 1 Benchmark Report — Mesh Localization vs Baseline',
    '',
    `- **Generated**: ${new Date().toISOString()}`,
    `- **Model(s)**: ${models.map((m) => `\`${m}\``).join(', ') || 'none'}`,
    `- **Inference settings**: \`temperature = 0\`, \`responseMimeType = application/json\`, single target per request`,
    `- **Total deduplicated requests**: ${totalApiCalls} (API errors: ${totalApiErrors}, Invalid responses: ${totalInvalid}, Total tokens: ${totalTokensAll.toLocaleString('en-US')})`,
    ''
  ];

  if (tuningMetrics.length > 0) {
    md.push('## 1. Tuning Split Results', '', renderSplitTable(tuningMetrics), '');
    md.push('### Tuning Breakdown by Target Category', '', renderCategoryTable(tuningMetrics), '');
  }

  if (valMetrics.length > 0) {
    md.push('## 2. Held-out Validation Split Results', '', renderSplitTable(valMetrics), '');
    md.push('### Validation Breakdown by Target Category', '', renderCategoryTable(valMetrics), '');
  }

  md.push('## 3. Direct Comparison & Recommendation', '');
  if (tuningBaseline && tuningBestMesh) {
    const diffTuning = (tuningBestMesh.hitRateEndToEnd - tuningBaseline.hitRateEndToEnd) * 100;
    md.push(
      `- **Tuning**: Baseline hit rate \`${tuningBaseline.hitCount}/${tuningBaseline.totalRequests}\` (${fmtPct(tuningBaseline.hitRateEndToEnd)}, mean err ${fmtNum(tuningBaseline.meanCenterErrorPx)} px) vs Best mesh \`${tuningBestMesh.configId}\` \`${tuningBestMesh.hitCount}/${tuningBestMesh.totalRequests}\` (${fmtPct(tuningBestMesh.hitRateEndToEnd)}, mean err ${fmtNum(tuningBestMesh.meanCenterErrorPx)} px) — delta **${diffTuning >= 0 ? '+' : ''}${diffTuning.toFixed(1)} pp**.`
    );
  }
  if (valBaseline && valBestMesh) {
    const diffVal = (valBestMesh.hitRateEndToEnd - valBaseline.hitRateEndToEnd) * 100;
    md.push(
      `- **Validation (held-out)**: Baseline hit rate \`${valBaseline.hitCount}/${valBaseline.totalRequests}\` (${fmtPct(valBaseline.hitRateEndToEnd)}, mean err ${fmtNum(valBaseline.meanCenterErrorPx)} px) vs Mesh \`${valBestMesh.configId}\` \`${valBestMesh.hitCount}/${valBestMesh.totalRequests}\` (${fmtPct(valBestMesh.hitRateEndToEnd)}, mean err ${fmtNum(valBestMesh.meanCenterErrorPx)} px) — delta **${diffVal >= 0 ? '+' : ''}${diffVal.toFixed(1)} pp**.`
    );
    if (valBestMesh.hitRateEndToEnd > valBaseline.hitRateEndToEnd) {
      md.push(
        `- **Recommendation**: Prefer \`${valBestMesh.configId}\` (${describeMesh(valBestMesh)}) as primary locator while keeping baseline mode available for comparison.`
      );
    } else if (valBestMesh.hitRateEndToEnd < valBaseline.hitRateEndToEnd) {
      md.push(
        `- **Recommendation**: Mesh did **not** outperform baseline on the held-out validation split. Keep baseline (normalized 0–1000) as the default and retain mesh as optional.`
      );
    } else {
      md.push(
        `- **Recommendation**: Mesh and baseline tied on held-out validation hit rate; compare center error, latency, and UI occlusion before defaulting to mesh.`
      );
    }
  } else {
    md.push('- Validation split has not been run yet.');
  }

  const errorSamples = records.filter((r) => r.errorType !== null);
  md.push('', '## 4. Errors & Invalid Responses', '');
  if (errorSamples.length === 0) {
    md.push('No API errors or invalid responses occurred.');
  } else {
    md.push(`Recorded ${errorSamples.length} non-valid response(s):`, '');
    for (const e of errorSamples.slice(0, 20)) {
      md.push(
        `- \`${e.split}/${e.configId}/${e.targetId}\` (${e.errorType}, status=${e.httpStatus ?? 'n/a'}): ${e.errorMessage}`
      );
    }
  }

  md.push(
    '',
    '## 5. Limitations',
    '',
    '- Sample dataset is small (synthetic desktop GUI screenshots without private user data), so confidence intervals on hit rate are wide.',
    '- Results reflect single-model (`' + (models[0] ?? 'n/a') + '`), single-shot localization without real OS clicks or multi-step recovery.',
    '- Further validation on real third-party desktop applications and varying DPI/resolutions is needed before generalizing to Phase 2.',
    ''
  );

  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(reportMd, md.join('\n'), 'utf8');

  return { metrics, summaryCsv, predictionsCsv, reportMd };
}
