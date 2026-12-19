# Phase 1 Benchmark Report — Mesh Localization vs Baseline

- **Generated**: 2026-12-19T09:28:46.233Z
- **Model(s)**: `gemini-3.1-flash-lite`
- **Inference settings**: `temperature = 0`, `responseMimeType = application/json`, single target per request
- **Total deduplicated requests**: 144 (API errors: 4, Invalid responses: 8, Total tokens: 175,924)

## 1. Tuning Split Results

| Config | Mode / Mesh | Hit (E2E) | vs Baseline | Hit (Valid) | Mean / Median Err (px) | Mean / P95 Latency (ms) | Mean Tokens | Invalid | API Err |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `baseline` | none (normalized 0-1000) | 14/14 (100.0%) | 0.0 pp | 14/14 (100.0%) | 1.7 / 1.4 | 1489 / 2250 | 1224 | 0/14 (0.0%) | 0/14 (0.0%) |
| `mesh_c64_labels_all` | cell=64px, stroke=1px, op=1, color=#ff0000, major=5, labels=all, dashed=false | 3/14 (21.4%) | -78.6 pp | 3/12 (25.0%) | 49.9 / 38.7 | 3692 / 13192 | 1260 | 1/13 (7.7%) | 1/14 (7.1%) |
| `mesh_c64` | cell=64px, stroke=1px, op=1, color=#ff0000, major=5, labels=major, dashed=false | 3/14 (21.4%) | -78.6 pp | 3/14 (21.4%) | 79.9 / 62.7 | 1519 / 2166 | 1265 | 0/14 (0.0%) | 0/14 (0.0%) |
| `mesh_c64_op50` | cell=64px, stroke=1px, op=0.5, color=#ff0000, major=5, labels=major, dashed=false | 3/14 (21.4%) | -78.6 pp | 3/13 (23.1%) | 104.5 / 65.4 | 1548 / 2423 | 1265 | 0/13 (0.0%) | 1/14 (7.1%) |
| `mesh_c32` | cell=32px, stroke=1px, op=1, color=#ff0000, major=5, labels=major, dashed=false | 3/14 (21.4%) | -78.6 pp | 3/11 (27.3%) | 226.7 / 50.7 | 1686 / 2640 | 1266 | 2/13 (15.4%) | 1/14 (7.1%) |
| `mesh_c24` | cell=24px, stroke=1px, op=1, color=#ff0000, major=5, labels=major, dashed=false | 2/14 (14.3%) | -85.7 pp | 2/11 (18.2%) | 58.8 / 35.0 | 1712 / 2152 | 1266 | 3/14 (21.4%) | 0/14 (0.0%) |
| `mesh_c16` | cell=16px, stroke=1px, op=1, color=#ff0000, major=5, labels=major, dashed=false | 2/14 (14.3%) | -85.7 pp | 2/12 (16.7%) | 114.0 / 67.1 | 1564 / 2171 | 1267 | 2/14 (14.3%) | 0/14 (0.0%) |
| `mesh_c48` | cell=48px, stroke=1px, op=1, color=#ff0000, major=5, labels=major, dashed=false | 1/14 (7.1%) | -92.9 pp | 1/13 (7.7%) | 59.6 / 44.4 | 1548 / 2224 | 1265 | 0/13 (0.0%) | 1/14 (7.1%) |

### Tuning Breakdown by Target Category

| Config | large_button | small_icon | checkbox | adjacent_target |
|---|---:|---:|---:|---:|
| `baseline` | 3/3 (100.0%) | 4/4 (100.0%) | 3/3 (100.0%) | 4/4 (100.0%) |
| `mesh_c16` | 2/3 (66.7%) | 0/4 (0.0%) | 0/3 (0.0%) | 0/4 (0.0%) |
| `mesh_c24` | 1/3 (33.3%) | 0/4 (0.0%) | 0/3 (0.0%) | 1/4 (25.0%) |
| `mesh_c32` | 2/3 (66.7%) | 1/4 (25.0%) | 0/3 (0.0%) | 0/4 (0.0%) |
| `mesh_c48` | 1/3 (33.3%) | 0/4 (0.0%) | 0/3 (0.0%) | 0/4 (0.0%) |
| `mesh_c64` | 2/3 (66.7%) | 0/4 (0.0%) | 0/3 (0.0%) | 1/4 (25.0%) |
| `mesh_c64_labels_all` | 2/3 (66.7%) | 0/4 (0.0%) | 0/3 (0.0%) | 1/4 (25.0%) |
| `mesh_c64_op50` | 2/3 (66.7%) | 0/4 (0.0%) | 0/3 (0.0%) | 1/4 (25.0%) |

## 2. Held-out Validation Split Results

| Config | Mode / Mesh | Hit (E2E) | vs Baseline | Hit (Valid) | Mean / Median Err (px) | Mean / P95 Latency (ms) | Mean Tokens | Invalid | API Err |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `baseline` | none (normalized 0-1000) | 16/16 (100.0%) | 0.0 pp | 16/16 (100.0%) | 1.5 / 1.4 | 1831 / 5825 | 1226 | 0/16 (0.0%) | 0/16 (0.0%) |
| `mesh_c64` | cell=64px, stroke=1px, op=1, color=#ff0000, major=5, labels=major, dashed=false | 2/16 (12.5%) | -87.5 pp | 2/16 (12.5%) | 70.3 / 70.4 | 1585 / 2460 | 1266 | 0/16 (0.0%) | 0/16 (0.0%) |

### Validation Breakdown by Target Category

| Config | large_button | small_icon | checkbox | adjacent_target |
|---|---:|---:|---:|---:|
| `baseline` | 4/4 (100.0%) | 4/4 (100.0%) | 4/4 (100.0%) | 4/4 (100.0%) |
| `mesh_c64` | 2/4 (50.0%) | 0/4 (0.0%) | 0/4 (0.0%) | 0/4 (0.0%) |

## 3. Direct Comparison & Recommendation

- **Tuning**: Baseline hit rate `14/14` (100.0%, mean err 1.7 px) vs Best mesh `mesh_c64_labels_all` `3/14` (21.4%, mean err 49.9 px) — delta **-78.6 pp**.
- **Validation (held-out)**: Baseline hit rate `16/16` (100.0%, mean err 1.5 px) vs Mesh `mesh_c64` `2/16` (12.5%, mean err 70.3 px) — delta **-87.5 pp**.
- **Recommendation**: Mesh did **not** outperform baseline on the held-out validation split. Keep baseline (normalized 0–1000) as the default and retain mesh as optional.

## 4. Errors & Invalid Responses

Recorded 12 non-valid response(s):

- `tuning/mesh_c16/t02_notif_bell_icon` (invalid_response, status=n/a): Cell (913, 41) out of bounds for grid 80x45 (valid col: 0..79, row: 0..44)
- `tuning/mesh_c16/t03_range_30d_btn` (invalid_response, status=n/a): Cell (63, 145) out of bounds for grid 80x45 (valid col: 0..79, row: 0..44)
- `tuning/mesh_c24/t03_range_30d_btn` (invalid_response, status=n/a): Cell (31, 142) out of bounds for grid 54x30 (valid col: 0..53, row: 0..29)
- `tuning/mesh_c24/t07_security_tab` (invalid_response, status=n/a): Cell (44, 192) out of bounds for grid 54x30 (valid col: 0..53, row: 0..29)
- `tuning/mesh_c24/t12_align_center_btn` (invalid_response, status=n/a): Cell (36, 106) out of bounds for grid 54x30 (valid col: 0..53, row: 0..29)
- `tuning/mesh_c32/t03_range_30d_btn` (invalid_response, status=n/a): Cell (24, 148) out of bounds for grid 40x23 (valid col: 0..39, row: 0..22)
- `tuning/mesh_c32/t11_page_3_btn` (api_error, status=n/a): Timeout after 30000ms (gemini-3.1-flash-lite:mesh)
- `tuning/mesh_c32/t12_align_center_btn` (invalid_response, status=n/a): Cell (16, 104) out of bounds for grid 40x23 (valid col: 0..39, row: 0..22)
- `tuning/mesh_c48/t09_row3_checkbox` (api_error, status=n/a): Timeout after 30000ms (gemini-3.1-flash-lite:mesh)
- `tuning/mesh_c64_labels_all/t04_autosync_checkbox` (invalid_response, status=n/a): Cell (31, 6) out of bounds for grid 20x12 (valid col: 0..19, row: 0..11)
- `tuning/mesh_c64_labels_all/t07_security_tab` (api_error, status=n/a): Timeout after 30000ms (gemini-3.1-flash-lite:mesh)
- `tuning/mesh_c64_op50/t11_page_3_btn` (api_error, status=n/a): Timeout after 30000ms (gemini-3.1-flash-lite:mesh)

## 5. Limitations

- Sample dataset is small (synthetic desktop GUI screenshots without private user data), so confidence intervals on hit rate are wide.
- Results reflect single-model (`gemini-3.1-flash-lite`), single-shot localization without real OS clicks or multi-step recovery.
- Further validation on real third-party desktop applications and varying DPI/resolutions is needed before generalizing to Phase 2.
