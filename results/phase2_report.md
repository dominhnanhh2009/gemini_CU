# Phase 2 Report — Desktop Computer Use

- **Date:** 2026-12-19
- **Platform:** Windows 11 x64 (`1920×1080 @ 100%` primary display)
- **Runtime:** Electron `v45.8.2` (embedded MSVC Node `v24.24.0`, Chromium `156.0.8078.159`, ABI `150`); System Node `v26.13.1` (MSYS2 UCRT64, ABI `147`)
- **Verified Model:** `gemini-3.1-flash-lite` (normalized `0..1000` integer output, audited `32 px` visual mesh overlay)

---

## 1. Summary of Automated & Live Verification

| Category | Test / Task | Environment | Result | Key Measurement |
|---|---|---|---|---|
| **Build & Regression** | `npm run typecheck`, `npm run build:electron`, `npm test`, `validate-dataset` | Local toolchain (simulated / unit) | **PASS** | `0` TS errors; **38/38** unit tests pass (14 Phase 1 + 24 Phase 2); dataset valid (22 targets / 6 images) |
| **Desktop Primitives** | `move`, `click`, `double_click`, `right_click`, ASCII `type`, `Ctrl+A`, `Ctrl+S`, Unicode `type` + clipboard restore, `drag`, `scroll` | **Real Windows OS** + disposable Electron window | **PASS (10/10)** | Unicode `"Xin chào tiếng Việt — 2026!"` exact match; clipboard restored; drag `x=16→365` (16 substeps); scroll `0→231→36 px`; `0` stuck modifiers |
| **Coordinate & DPI Mapping** | `100%`, `150%` DPI (`physical`/`logical`), negative secondary monitor origin (`-2400,-150`), edge coords `0` & `1000`, geometry change fail-closed | Unit tests (`tests/desktop.test.ts`) + live `100%` capture | **PASS** | `0` clamping on out-of-range inputs; fail-closed on dimension/geometry mismatch |
| **Electron UI & Security** | Sandbox isolation, focus non-stealing, screenshot exclusion, minimize/restore, DPI `150%` & `640×520` resize, IPC Zod schemas | **Real Electron `v45.8.2`** + `tests/ipc.test.ts` | **PASS** | `hasRequire=false`, `hasProcess=false`, `0` secrets; overlay excluded (`RGB 46,65,114` → exact background `RGB 250,204,21`); `0 px` horizontal overflow; focus preserved |
| **E2E Dry-Run** | `"Click inside the blue-bordered 'Sandbox Editor' text box"` (`dryRun: true`) | **Real Gemini API** (`gemini-3.1-flash-lite`) + real capture | **PASS** | Predicted `click(500, 500)`; latency **`1,997 ms`**; **`1,917` tokens** (`1,869` prompt / `48` out); **`0` OS input calls** |
| **E2E Supervised Task** | Click `Sandbox Editor`, type `"Hello Phase 2!"`, press `Ctrl+A`, return `done` (`dryRun: false`, `10 s` pacing) | **Real Gemini API** + **Real Windows OS** | **PASS (4/4 steps)** | State `DONE` in `36,064 ms`; avg API latency **`2,618 ms`**; **`7,959` total tokens**; exact `"Hello Phase 2!"` selected `[0..14]`; `0` errors; `0` stuck modifiers |
| **Emergency STOP — Overlay** | Click real `#ovStopBtn` (`overlay.html` → preload → IPC `cu:stop`) during live 1500 ms OS `drag` | **Real Electron UI + Real Windows OS** | **PASS** | Measured stop latency **`106 ms`**; left button released; `0` subsequent drag moves after 200 ms |
| **Emergency STOP — Hotkey** | Real OS `Ctrl+Shift+F12` chord triggering Electron `globalShortcut` during live 40-char OS `type` | **Real Windows OS + Electron `globalShortcut`** | **PASS** | Measured stop latency **`82 ms`**; stopped at `"ABCDEFGHIJKLM"` (`0` subsequent chars after 200 ms); `0` stuck modifiers |
| **Emergency STOP — Direct & Shutdown** | `controller.stop()` during live OS `drag` / `type`, plus `worker.shutdown()` | **Real Windows OS** (`NutWorkerClient`) | **PASS** | Drag stop **`99 ms`**, type stop **`129 ms`**, worker shutdown **`123 ms`**, `0` stuck modifiers |
| **Emergency STOP — API Wait / Late Response / Pause** | STOP during pending API call with 40 ms delayed response; STOP during `PAUSED`; `pause`/`resume` fresh capture | Simulated (`tests/agent.test.ts`) | **PASS** | Late response discarded (`0` OS input); `< 100 ms` stop latency; fresh screenshot enforced on resume |
| **Error Handling** | API timeout (`30000 ms`), HTTP `429` exponential backoff, truncated invalid JSON | Simulated (`AgentController` + real `parseAgentModelText`) | **PASS** | Logged all 3 failures, applied `429` backoff (`256 ms` measured for `120 ms` base), stopped at `ERROR` after 3 consecutive failures with **`0` OS input** |

---

## 2. Detailed Real Gemini API Measurements

### Dry-Run Session (`667a6682-df82-43dc-95d7-41a000f6419f`)
Log: `results/sessions/667a6682-df82-43dc-95d7-41a000f6419f.jsonl` (`0` secret hits)

| Step | Action | Outcome | API Latency | Prompt Tokens | Output Tokens | Total Tokens | OS Input Calls |
|---:|---|---|---:|---:|---:|---:|---:|
| 1 | `click(500, 500)` | `dry_run` | `1,997 ms` | `1,869` | `48` | `1,917` | `0` |

### Supervised Live Session (`cf087930-222b-4fe0-ad5a-db3544b1c520`)
Log: `results/sessions/cf087930-222b-4fe0-ad5a-db3544b1c520.jsonl` (`0` secret hits)

| Step | Action | Outcome | API Latency | Prompt Tokens | Output Tokens | Total Tokens |
|---:|---|---|---:|---:|---:|---:|
| 1 | `click(703, 457)` | `ok` | `2,378 ms` | `1,921` | `48` | `1,969` |
| 2 | `type("Hello Phase 2!")` | `ok` | `3,287 ms` | `1,935` | `39` | `1,974` |
| 3 | `press(Ctrl+A)` | `ok` | `2,476 ms` | `1,949` | `48` | `1,997` |
| 4 | `done("The text 'Hello Phase 2!' was typed and selected...")` | `done` | `2,329 ms` | `1,962` | `57` | `2,019` |
| **Total** | **4 steps (`DONE`, 0 errors)** | **PASS** | **Avg `2,618 ms`** | **`7,767`** | **`192`** | **`7,959`** |

---

## 3. UI Screenshots (No Secrets)

### Main Window (`760×620 @ 100%`)
![Main window at 760x620 normal DPI](ui_screenshots/main_760x620.png)

### Main Window at Scaled DPI (`760×620 @ 150%` with Settings Expanded)
![Main window at 150% DPI zoom](ui_screenshots/main_760x620_dpi150.png)

### Compact Always-On-Top STOP Overlay (`470×54`, Running State)
![Floating STOP overlay](ui_screenshots/overlay_running.png)

---

## 4. Failures Encountered & Resolved During Phase 2

1. **Electron binary extraction under MSYS2 UCRT64 Node (`v26.13.1`):** `@electron-internal/extract-zip@1.0.11` checks `process.config.variables.shlib_suffix === 'dll.a'` and fails looking for `index.win32-x64-gnu.node`. Resolved cleanly without patching `node_modules` by passing `NAPI_RS_NATIVE_LIBRARY_PATH` to the bundled `index.win32-x64-msvc.node` once during `install.js`; documented in `README.md`.
2. **Native ABI incompatibility of `@nut-tree-fork/nut-js` under MSYS2 Node:** Crashes with `0xC06D007F` under MSYS2 `node.exe`, but works cleanly under Electron `v45.8.2` MSVC runtime. Resolved by isolating OS input in `src/desktop/nut-worker.cjs` spawned with Electron (`ELECTRON_RUN_AS_NODE=1`).
3. **Windows scroll delta calibration:** Live testing revealed `libnut.scrollMouse(0, -5)` scrolled only `4 px` because Win32 `MOUSEEVENTF_WHEEL` expects `WHEEL_DELTA = 120` per notch. Fixed in `src/desktop/nut-worker.cjs` (`dy * 120` on `win32`); re-verified live (`0 → 231 → 36 px`).
4. **Hung API promise blocking STOP/PAUSE:** Caught by unit test (`tests/agent.test.ts`) when a mocked model promise ignored `AbortSignal`. Fixed in `src/agent/controller.ts` using `raceWithAbort()` around `captureFrame` and `modelClient.nextAction`, making STOP/PAUSE immediately disengage from stalled network calls while safely discarding late responses.

---

## 5. Remaining Limitations & Blockers

- **No blockers** for single-monitor supervised Windows operation.
- Multi-monitor negative-origin and physical `150%` Windows DPI scaling were verified via unit tests and Electron zoom (`150%`), as only one `1920×1080 @ 100%` physical display is attached to this test machine.
- Clipboard preservation during Unicode `Ctrl+V` typing restores plain-text clipboard entries only; empty or non-text clipboard contents (images/files) cannot be restored and are disclosed in action notes.
- Real OS STOP latency during active input primitives is bounded by one atomic Win32 call plus `emergencyReleaseAll(true)` (`82–129 ms` measured), not instantaneous `0 ms`.
