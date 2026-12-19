import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { GeminiLocator } from './vision/gemini.js';
import { MeshLabelModeSchema } from './vision/mesh.js';
import { loadDataset, type DatasetSplit } from './benchmark/dataset.js';
import {
  createBaselineConfig,
  createMeshExperimentConfig,
  getStage1Configs,
  getStyleAblationConfigs,
  loadJsonlRecords,
  renderDebugImage,
  runSweep,
  type ExperimentConfig
} from './benchmark/sweeper.js';
import { generateReports } from './benchmark/report.js';

function printHelp(): void {
  console.log(`Usage: npm run cli -- <command> [options]

Commands:
  validate-dataset     Validate samples/targets.json and verify image bboxes
  baseline             Run baseline (no mesh) on dataset split
  mesh                 Run a single mesh configuration on dataset split
  sweep                Run predefined sweep stage (stage1 | stage2 | validate)
  report               Regenerate summary.csv, predictions.csv, report.md from JSONL

Common options:
  --dataset <path>     Path to targets.json (default: samples/targets.json)
  --split <name>       tuning | validation | all (default: tuning)
  --out-dir <path>     Output directory (default: results)
  --jsonl <path>       JSONL log path (default: <out-dir>/runs.jsonl)
  --model <id>         Override GEMINI_MODEL from .env
  --budget <n>         Max live API requests in this run (default: 150)
  --rpm <n>            Max requests per minute (default: 6)
  --repeat <n>         Number of repeats per (config, target) (default: 1)
  --retry-errors       Retry entries that previously failed with api_error
  --debug-images       Save debug overlays (green bbox, red prediction)

Mesh options (for "mesh" command):
  --config-id <id>     Config identifier (default: mesh_c<cellSize>)
  --cell-size <px>     Cell size in px (default: 32)
  --stroke-width <px>  Minor line width in px (default: 1)
  --opacity <0..1>     Line opacity (default: 1)
  --color <css>        Line/label color (default: #ff0000)
  --major-every <n>    Major line interval in cells (default: 5)
  --labels <mode>      major | all | none (default: major)
  --dashed             Use dashed minor lines

Sweep options (for "sweep" command):
  --stage <name>       stage1 | stage2 | validate (default: stage1)
  --cell-sizes <list>  Comma-separated cell sizes for stage2 (e.g. 24,32)
  --best-config <json> JSON string of ExperimentConfig for validate stage
`);
}

function parseSplit(val?: string): DatasetSplit | 'all' {
  if (!val || val === 'tuning' || val === 'validation' || val === 'all') {
    return (val ?? 'tuning') as DatasetSplit | 'all';
  }
  throw new Error(`Invalid --split value "${val}". Expected tuning | validation | all.`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      dataset: { type: 'string', default: path.resolve(process.cwd(), 'samples', 'targets.json') },
      split: { type: 'string' },
      'out-dir': { type: 'string', default: path.resolve(process.cwd(), 'results') },
      jsonl: { type: 'string' },
      model: { type: 'string' },
      budget: { type: 'string', default: '150' },
      rpm: { type: 'string', default: '6' },
      repeat: { type: 'string', default: '1' },
      'retry-errors': { type: 'boolean', default: false },
      'debug-images': { type: 'boolean', default: false },
      'config-id': { type: 'string' },
      'cell-size': { type: 'string', default: '32' },
      'stroke-width': { type: 'string', default: '1' },
      opacity: { type: 'string', default: '1' },
      color: { type: 'string', default: '#ff0000' },
      'major-every': { type: 'string', default: '5' },
      labels: { type: 'string', default: 'major' },
      dashed: { type: 'boolean', default: false },
      stage: { type: 'string', default: 'stage1' },
      'cell-sizes': { type: 'string' },
      'best-config': { type: 'string' }
    }
  });

  const command = positionals[0];
  if (values.help || !command) {
    printHelp();
    return;
  }

  const outDir = path.resolve(values['out-dir']);
  const jsonlPath = values.jsonl ? path.resolve(values.jsonl) : path.join(outDir, 'runs.jsonl');

  if (command === 'validate-dataset') {
    const split = parseSplit(values.split ?? 'all');
    const targets = await loadDataset(path.resolve(values.dataset), split);
    const bySplit = new Map<string, number>();
    const byCat = new Map<string, number>();
    const images = new Set<string>();
    for (const t of targets) {
      bySplit.set(t.split, (bySplit.get(t.split) ?? 0) + 1);
      byCat.set(t.category, (byCat.get(t.category) ?? 0) + 1);
      images.add(t.image);
    }
    console.log(
      JSON.stringify(
        {
          valid: true,
          totalTargets: targets.length,
          uniqueImages: images.size,
          bySplit: Object.fromEntries(bySplit),
          byCategory: Object.fromEntries(byCat)
        },
        null,
        2
      )
    );
    return;
  }

  if (command === 'report') {
    const records = await loadJsonlRecords(jsonlPath);
    if (records.length === 0) {
      console.log(`No records found in ${jsonlPath}`);
      return;
    }
    const res = await generateReports(records, outDir);
    if (values['debug-images']) {
      const targets = await loadDataset(path.resolve(values.dataset), 'all');
      const targetMap = new Map(targets.map((t) => [t.id, t]));
      const debugDir = path.join(outDir, 'debug');
      for (const rec of records) {
        const target = targetMap.get(rec.targetId);
        if (!target) continue;
        const out = path.join(
          debugDir,
          `${rec.split}_${rec.configId}`,
          `${rec.targetId}_r${rec.repeat}.png`
        );
        await renderDebugImage(target.imageBuffer, rec, out);
      }
    }
    console.log(
      JSON.stringify(
        {
          records: records.length,
          summaryCsv: res.summaryCsv,
          predictionsCsv: res.predictionsCsv,
          reportMd: res.reportMd
        },
        null,
        2
      )
    );
    return;
  }

  const budget = Number(values.budget);
  const maxRpm = Number(values.rpm);
  const repeats = Number(values.repeat);
  if (!Number.isInteger(budget) || budget < 0) throw new Error(`Invalid --budget: ${values.budget}`);
  if (!Number.isFinite(maxRpm) || maxRpm < 0) throw new Error(`Invalid --rpm: ${values.rpm}`);
  if (!Number.isInteger(repeats) || repeats <= 0) throw new Error(`Invalid --repeat: ${values.repeat}`);

  const locator = new GeminiLocator({ model: values.model });
  let split: DatasetSplit | 'all' = parseSplit(values.split);
  let configs: ExperimentConfig[] = [];

  if (command === 'baseline') {
    configs = [createBaselineConfig(values['config-id'] ?? 'baseline')];
  } else if (command === 'mesh') {
    const cellSize = Number(values['cell-size']);
    const labels = MeshLabelModeSchema.parse(values.labels);
    configs = [
      createMeshExperimentConfig(values['config-id'] ?? `mesh_c${cellSize}`, {
        cellSize,
        strokeWidth: Number(values['stroke-width']),
        opacity: Number(values.opacity),
        color: values.color,
        majorEvery: Number(values['major-every']),
        labels,
        dashed: values.dashed
      })
    ];
  } else if (command === 'sweep') {
    if (values.stage === 'stage1') {
      split = parseSplit(values.split ?? 'tuning');
      configs = getStage1Configs();
    } else if (values.stage === 'stage2') {
      split = parseSplit(values.split ?? 'tuning');
      const sizes = (values['cell-sizes'] ?? '32')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (sizes.length === 0) throw new Error('Provide valid --cell-sizes for stage2');
      configs = sizes.flatMap((sz) => getStyleAblationConfigs(sz));
    } else if (values.stage === 'validate') {
      split = parseSplit(values.split ?? 'validation');
      configs = [createBaselineConfig('baseline')];
      if (values['best-config']) {
        const parsedCfg = JSON.parse(values['best-config']) as ExperimentConfig;
        configs.push(parsedCfg);
      } else {
        const cellSize = Number(values['cell-size']);
        configs.push(
          createMeshExperimentConfig(values['config-id'] ?? `mesh_c${cellSize}`, {
            cellSize,
            strokeWidth: Number(values['stroke-width']),
            opacity: Number(values.opacity),
            color: values.color,
            majorEvery: Number(values['major-every']),
            labels: MeshLabelModeSchema.parse(values.labels),
            dashed: values.dashed
          })
        );
      }
    } else {
      throw new Error(`Unknown --stage "${values.stage}". Expected stage1 | stage2 | validate.`);
    }
  } else {
    throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }

  const targets = await loadDataset(path.resolve(values.dataset), split);
  await fs.mkdir(outDir, { recursive: true });

  console.log(
    `Running ${command} | model=${locator.model} | split=${split} | configs=${configs.map((c) => c.id).join(',')} | targets=${targets.length} | repeats=${repeats} | budget=${budget} | maxRpm=${maxRpm}`
  );

  const summary = await runSweep({
    locator,
    targets,
    configs,
    jsonlPath,
    debugDir: path.join(outDir, 'debug'),
    writeDebugImages: values['debug-images'],
    maxRpm,
    budget,
    repeats,
    retryApiErrors: values['retry-errors'],
    onProgress: ({ completedInRun, budget: b, record }) => {
      const status = record.errorType
        ? `ERR(${record.errorType})`
        : record.hit
          ? `HIT(${record.centerErrorPx}px)`
          : `MISS(${record.centerErrorPx}px)`;
      console.log(
        `[${completedInRun}/${b}] ${record.split}/${record.configId}/${record.targetId} r${record.repeat} -> ${status} (${record.latencyMs}ms)`
      );
    }
  });

  const rep = await generateReports(summary.records, outDir);
  console.log(
    JSON.stringify(
      {
        stoppedReason: summary.stoppedReason,
        executedRequests: summary.executedRequests,
        skippedResume: summary.skippedResume,
        summaryCsv: rep.summaryCsv,
        predictionsCsv: rep.predictionsCsv,
        reportMd: rep.reportMd
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
