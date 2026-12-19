# Phase 1 Audit Report — Pipeline Verification, Control Experiment & Real Screenshots

- **Date**: 2026-12-19
- **Model**: `gemini-3.1-flash-lite` (`temperature = 0`, `responseMimeType = application/json`)
- **Audit logs (with verbatim prompt, responseSchema, and rawApiResponse)**:
  - Synthetic control experiment (18 requests): `results/audit/control_experiment.jsonl`
  - Real `1920x1080` screenshots experiment (64 requests, 8 conditions): `results/audit/real_experiment.jsonl`

## 1. Pipeline & Coordinate Audit

- **No ground-truth leakage, mock, hardcode, or config-specific fallback**:
  - `src/benchmark/sweeper.ts` passes only `imageBuffer`, `imageWidth`, `imageHeight`, `instruction`, `mode`, `meshConfig`, and `timeoutMs` into `GeminiLocator.locate()`.
  - `bbox`, `targetId`, and `category` are never included in prompts, schemas, or images sent to Gemini.
  - `src/vision/gemini.ts` now captures verbatim `requestAudit` (`model`, `mode`, `prompt`, `temperature`, `responseMimeType`, `responseSchema`) and `rawApiResponse` (`responseId`, `modelVersion`, `candidates`, `usageMetadata`) for every live call.
- **Coordinate transforms & evaluator verified**:
  - `col -> x` (`0..cols-1`), `row -> y` (`0..rows-1`), `normalizedToPixel(x, y, width, height)` maps `x -> width`, `y -> height` without clamping out-of-range coordinates.
  - `isHit(point, [left, top, right, bottom])` uses inclusive left/top and exclusive right/bottom boundaries.

## 2. Root Cause of Phase 1 Mesh Failure (`runs.jsonl` Evidence)

Inspecting `t02_notif_bell_icon` (`bbox = [1156, 16, 1184, 44]`, true center `(1170, 30)`, true normalized `0-1000` = `(914.1, 41.7)`):
- `baseline` (`0-1000`): `{"x": 914, "y": 40}` -> HIT (`2.24 px`)
- `mesh_c16` (`{col, row}`, true cell `(73, 1)` on `80x45`): `{"col": 913, "row": 41}` -> `invalid_response` (model emitted normalized `0-1000` coordinates into `col`/`row`).

Across all 114 mesh records in `results/runs.jsonl`, forcing `{"col", "row"}` output caused `gemini-3.1-flash-lite` to mix three coordinate systems (`0-1000`, `0-100` percentages, and cell indices) — including cases where leaked values fell inside `[0, cols-1]` (e.g., `mesh_c32/t04_autosync_checkbox`: `{"col": 32, "row": 14}` where `trueNormX = 32` and `trueCol = 1`, passing bounds validation and missing by `999 px`), alongside off-by-N cell counting errors and coarse cell-center quantization.

## 3. Synthetic Control Experiment (Mesh Image + Baseline `0-1000` Prompt/Schema/Evaluator)

6 representative synthetic targets (`t02`, `t03`, `t04`, `t10`, `v03`, `v04`) x 3 conditions (18 requests, `0` errors):

| Condition | Hit (E2E) | Mean Err (px) | Notes |
|---|---:|---:|---|
| `ctrl_clean_0_1000` | 6/6 (100.0%) | 1.95 | `t02` -> `(914, 40)` HIT `2.24 px` |
| `ctrl_mesh_c32_0_1000` | 6/6 (100.0%) | 2.13 | `t02` -> `(913, 41)` HIT `2.24 px` |
| `ctrl_mesh_c64_0_1000` | 6/6 (100.0%) | 1.99 | `t02` -> `(914, 40)` HIT `2.24 px` |

**Finding**: Overlaying a visual mesh does **not** degrade Gemini localization when keeping the native `0-1000` output contract. The Phase 1 collapse (`100% -> 12.5-21.4%`) was caused specifically by the `{col, row}` output contract. Synthetic `1280x720` screenshots also exhibited a ceiling effect (`100%` hit rate).

## 4. Real `1920x1080` Screenshots Experiment (`samples/real/targets_real.json`)

4 real Windows 11 screenshots (`1920x1080`), 8 diverse targets (large button, tiny adjacent icons, Windows Explorer toolbar/address bar icons, desktop icon over textured wallpaper, toast close button), 8 conditions (64 requests, `0` API errors, `0` invalid responses, all using the identical baseline `0-1000` prompt/schema/evaluator):

| Condition | Visual Overlay | Hit (E2E) | Mean Err (px) | Median Err (px) | Mean Hit Err (px) | Mean Latency (ms) |
|---|---|---:|---:|---:|---:|---:|
| `real_clean_0_1000` | None | 6/8 (75.0%) | 11.17 | 3.48 | 2.71 | 2404 |
| `real_mesh_c32_0_1000` | Pixel grid `32px` (cell indices) | 7/8 (87.5%) | 7.01 | 3.87 | 4.29 | 2239 |
| `real_mesh_c64_0_1000` | Pixel grid `64px` (cell indices) | 7/8 (87.5%) | 7.29 | 3.48 | 5.18 | 2469 |
| `real_norm_step50_0_1000` | `0-1000` ruler, minor `50`, labels `100` | 7/8 (87.5%) | 6.32 | 3.22 | 3.51 | 2473 |
| `real_norm_step25_0_1000` | `0-1000` ruler, minor `25`, labels `100` | **7/8 (87.5%)** | **5.53** | 3.22 | **3.17** | 2231 |
| `real_norm_step25_label50_0_1000` | `0-1000` ruler, minor `25`, labels `50` | **7/8 (87.5%)** | 6.21 | 3.18 | 3.94 | **2168** |
| `real_norm_step12_5_0_1000` | `0-1000` ruler, minor `12.5`, labels `100` | 6/8 (75.0%) | 10.73 | 3.12 | 2.79 | 4403 |
| `real_norm_step12_5_label50_0_1000` | `0-1000` ruler, minor `12.5`, subtle labels `50` + bold `100` | **7/8 (87.5%)** | 5.81 | **2.54** | 3.77 | 2479 |

### Key Takeaways
1. Real `1920x1080` screenshots broke the synthetic ceiling: clean baseline dropped from `100%` to `6/8 (75.0%)`, missing `r05_rename_icon` (clicking adjacent Paste, `51.04 px` off) and `r02_thumbs_up_icon` (clicking adjacent reply arrow, `22.05 px` off).
2. Aligning the visual ruler with Gemini's native `0-1000` output scale kept `0` invalid responses, identical token usage (`1231` tokens/request), and recovered `r05_rename_icon` (`7/8 = 87.5%`).
3. Adding subtle `50`-unit pivot labels on `step=12.5` recovered `r05_rename_icon` (`6/8 -> 7/8`, mean error `10.73 -> 5.81 px`, lowest median error `2.54 px`).
4. Strongest candidates for larger real-screenshot evaluation: `norm_step25` (labels every `100`) and `norm_step12.5` (subtle labels every `50` + bold `100`). Note that `n = 8` real targets is still too small for statistical significance on a `+1/8` hit-rate delta.
