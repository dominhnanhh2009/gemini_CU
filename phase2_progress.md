# Phase 2 Progress — Desktop Computer Use

Read SPEC.md, progress_phase1.md and SPEC_COMPUTER_USE.md first. Inspect the repository and preserve Phase 1 results. Mark tasks complete only with evidence. Do not expand scope or invent test results.

## 1. Dependencies and compatibility
- [x] Verify Phase 1 build/tests and audited normalized 0..1000 path.
  - Verified `npm run typecheck` (`tsc --noEmit`: 0 errors), `npm test` (`vitest run`: 3 files, 14/14 passed), and `npm run cli -- validate-dataset` (`valid: true`, 22 targets across 6 images).
  - Verified audited `0..1000` pipeline in `src/vision/mesh.ts` (`normalizedToPixel` rejects non-finite/out-of-range coordinates without clamping; `applyMeshOverlay` preserves original image dimensions) and `src/vision/gemini.ts` (`parseAndValidateModelOutput` baseline path, verbatim audit logging, `results/audit/audit_report.md`).
- [x] Install Electron and any missing existing dependencies; retain TypeScript, no Playwright or UI framework.
  - Installed `electron@45.8.2` as a `devDependency` (`package.json` / `package-lock.json`); retained existing `@google/genai@3.12.0`, `sharp@0.35.6`, `zod@4.6.7`, `screenshot-desktop@1.15.8`, `@nut-tree-fork/nut-js@4.2.6`, `typescript@7.1.2`, `tsx@4.23.16`, `vitest@3.2.4`. No Playwright or frontend framework added.
  - Install note on MSYS2 UCRT64 Node (`C:\msys64\ucrt64\bin\node.exe`, `v26.13.1`, ABI `147`): `@electron-internal/extract-zip@1.0.11` checks `process.config.variables.shlib_suffix === 'dll.a'` and looks for `index.win32-x64-gnu.node`; running `node node_modules/electron/install.js` once with `NAPI_RS_NATIVE_LIBRARY_PATH=node_modules/@electron-internal/extract-zip/index.win32-x64-msvc.node` extracted `electron@45.8.2` cleanly. Afterward `npx electron --version` returns `v45.8.2` with no env override needed.
  - Re-verified `npm run typecheck` (0 errors) and `npm test` (14/14 passed) after installation.
- [x] Smoke-test screenshot-desktop and nut-js fork on Windows under Electron/Node; record versions and native ABI issues. Use separate Node input worker if necessary.
  - **System Node (`v26.13.1`, MSYS2 UCRT64, ABI `147`, x64):**
    - `screenshot-desktop@1.15.8` + `sharp@0.35.6`: PASS (`listDisplays()` -> `\\.\DISPLAY1`, `1920x1080`, `dpiScale: 1`; PNG capture `1920x1080`, `159,452` bytes).
    - `@nut-tree-fork/nut-js@4.2.6` (`@nut-tree-fork/libnut-win32@2.7.5`): FAIL (`exit 3228369023` / `0xC06D007F` `ERROR_PROC_NOT_FOUND` delay-load symbol mismatch with MSYS2 UCRT64 `node.exe`).
  - **Electron (`v45.8.2`, embedded MSVC Node `v24.24.0`, Chromium `156.0.8078.159`, ABI `150`, x64):**
    - `electron.screen.getAllDisplays()`: PASS (`id: 206806704`, `bounds: 0,0,1920,1080`, `workArea: 0,0,1920,1032`, `scaleFactor: 1`).
    - `screenshot-desktop@1.15.8` + `sharp@0.35.6`: PASS (`listDisplays()` -> `\\.\DISPLAY1`, `1920x1080`; PNG capture `1920x1080`, `159,886` bytes).
    - `@nut-tree-fork/nut-js@4.2.6` (`libnut-win32@2.7.5`): PASS both **directly in Electron main process** (`exit 0`, `mouse.getPosition()` -> `{"x":1319,"y":778}`) and **in a separate worker spawned via Electron with `ELECTRON_RUN_AS_NODE=1`** (`exit 0`, `mouse.getPosition()` -> `{"x":1319,"y":778}`).
    - Verified `@google/genai`, `zod`, `sharp`, `screenshot-desktop`, and `@nut-tree-fork/nut-js` all load cleanly under Electron (`ELECTRON_RUN_AS_NODE=1`).
  - **Architecture decision for Step 2/3:** Keep `@nut-tree-fork/nut-js` (no replacement needed under Electron) and isolate native OS input execution in a dedicated worker spawned using Electron's own binary (`process.execPath` with `ELECTRON_RUN_AS_NODE=1` or `utilityProcess`) so native calls never block Electron's main event loop or emergency stop handling.

## 2. Desktop primitives
- [x] Implement capture and selected-monitor coordinate mapping, including DPI and edge coordinates.
  - Implemented `src/desktop/monitors.ts` (`matchDisplays`, `monitorsFromScreenshotDisplays`, `detectInputCoordinateSpace`, `verifyCaptureGeometry`, `isMonitorGeometryEqual`, `mapNormalizedToMonitor`, `isPointInRect`) and `src/desktop/capture.ts` (`listScreenshotDisplays`, `captureMonitor` with optional Phase 1 in-memory SVG mesh overlay).
  - Reuses Phase 1 `normalizedToPixel` (`0..1000` integer coordinates, no clamping on out-of-range inputs; valid endpoints `0` and `1000` map cleanly to `[origin, origin + size - 1]`). Accounts for DPI scaling (`100%`, `125%`, `150%`, etc.), negative secondary monitor origins, capture/input coordinate space detection, and fails closed on geometry mismatch or display change.
- [x] Implement click, double/right click, move, drag, scroll, type and key chords.
  - Implemented isolated native worker `src/desktop/nut-worker.cjs` (runs under Electron `ELECTRON_RUN_AS_NODE=1` using `@nut-tree-fork/nut-js` with `autoDelayMs = 0`, Win32 `WHEEL_DELTA = 120` per scroll notch, and worker-level held button/key tracking + `releaseAll` on shutdown/exit), client `src/desktop/nut-worker-client.ts`, and serialized cancellable executor `src/desktop/executor.ts` (`src/desktop/index.ts`).
  - Supports `click`, `double_click`, `right_click`, `move`, interpolated cancellable `drag`, chunked `scroll` (1 unit = 1 wheel notch = 120 Win32 delta; positive `dy` down, negative `dy` up; positive `dx` right, negative `dx` left), `type` (ASCII keyboard typing + configurable `Ctrl+V` clipboard paste for Unicode/long text with plain-text clipboard preservation; limitation disclosed when prior clipboard is empty or non-text), `press` (single chord with modifier ordering), `wait`, `ask_user`, and `done`.
- [x] Validate actions with Zod; bound durations and text; release held input in finally.
  - Implemented `src/desktop/actions.ts` with strict Zod discriminated union (`AgentActionSchema`), finite integer `0..1000` coordinates (rejecting floats/NaN/out-of-range without clamping), bounded `drag.durationMs` (`50..2000`), `wait.ms` (`50..10000`), `scroll` (`-20..20`, non-zero), `type.text` (`1..500`, rejecting NUL/ASCII control chars), allowlisted `press.keys` (`1..4`, single chord, explicitly rejecting emergency shortcut `Ctrl+Shift+F12`).
  - Verified in unit tests (`tests/desktop.test.ts`, 13/13 passed): dry-run produces zero OS calls; excluded UI rects & changed display geometry fail closed; mid-drag abort releases left mouse button in `finally`; mid-chord abort releases held modifiers in reverse order in `finally`; Unicode paste restores prior plain-text clipboard and discloses empty/non-text clipboard limitation; concurrent `execute()` calls are rejected.
- [x] Test Unicode, Ctrl+A/Ctrl+S or safe equivalent, drag and scroll in a disposable test window. No destructive actions.
  - Verified live on Windows 11 (`1920x1080 @ 100%`, `inputSpace: physical`) against a disposable Electron test window (`10/10` live assertions passed, exit `0`, zero destructive actions):
    - Capture: clean `1920x1080` PNG (`185 KB`) and mesh `cellSize=32` (`60x34`, `252 KB`).
    - Pointer: `move`, `click` (4 recorded), `double_click` (1 recorded), `right_click` (1 recorded, context menu prevented).
    - Keyboard & chords: ASCII `type` -> `"Hello ASCII 123"`; `Ctrl+A` selected `[0, 15]`; `Ctrl+S` received and prevented cleanly.
    - Unicode & clipboard: `type` -> `"Xin chào tiếng Việt — 2026!"` matched verbatim via clipboard paste; sentinel prior plain-text clipboard restored intact.
    - Drag & scroll: `drag` moved handle from `x=16` to `x=365` across `16` substeps and released left button cleanly; `scroll` (`dy=5` then `dy=-2`) moved `scrollTop` `0 -> 231 -> 36 px`.
    - Cleanup: final modifier check confirmed `ctrl/shift/alt/meta` all `false` (no stuck keys/buttons).
  - Note: DPI scaling (`150%`) and negative multi-monitor origins were verified in unit tests (`tests/desktop.test.ts`); this machine currently has a single `1920x1080 @ 100%` display attached.

## 3. Agent and safety
- [x] Reuse Gemini client and optional mesh; one action per request, bounded history.
  - Implemented `src/agent/gemini-agent.ts` (`GeminiAgentClient`, `listAvailableGeminiModels`, `buildAgentSystemPrompt`, `buildAgentUserPrompt`, `parseAgentModelText`) reusing Phase 1 `resolveGeminiConfig`/`loadEnvFileIfPresent`/`TokenUsage` (`src/vision/gemini.ts`) and optional in-memory SVG mesh (`src/vision/mesh.ts` via `captureMonitor`).
  - Uses normalized `0..1000` integer coordinates only (never `col`/`row`), structured JSON output returning strictly one validated `AgentAction` per request, bounded action history (`historyLimit = 10` default, no screenshot history growth), `AbortSignal` + `timeoutMs` cancellation, and explicit prompt-injection defense treating screenshot text as untrusted data.
- [x] Implement state machine, dry-run, confirmation, request pacing, timeout and session limits.
  - Implemented `src/agent/controller.ts` (`AgentController`) and `src/agent/safety.ts` (`assessActionSafety`, `redactActionForLog`, `redactSecretsInString`, `SessionLogger`).
  - Full state machine: `IDLE`, `RUNNING`, `PAUSED`, `AWAITING_CONFIRMATION`, `STOPPING`, `STOPPED`, `DONE`, `ERROR`.
  - Defaults match spec: `dryRun: true`, `meshEnabled: true`, `meshCellSize: 32`, `requestIntervalMs: 10000`, `maxSteps: 30`, `maxRuntimeMs: 600000` (10 min), `requestTimeoutMs: 30000`, `maxConsecutiveErrors: 3`, HTTP 429 exponential backoff (cancellable; no stale-action retries).
  - Confirmation pauses in `AWAITING_CONFIRMATION` for both `ask_user` and sensitive/irreversible actions (combining deterministic chord/verb/secret heuristics with optional model hint) and redacts secrets/tokens in logs.
- [x] Implement cancellation/session ID, late-response rejection, serialized input and cleanup.
  - Every `start()` creates a unique UUID `sessionId`, `AbortController`, and monotonic `stepGeneration`.
  - `stop()` invalidates `activeSessionId` immediately, increments `stepGeneration`, aborts session/step `AbortController`s, races in-flight capture/model calls with `AbortSignal` (`raceWithAbort`) so hung requests never block STOP, discards any late responses, awaits `executor.waitForQuiescent()`, runs `executor.emergencyReleaseAll(true)`, and blocks new starts until quiescent.
  - `pause()` aborts the in-flight step and discards any late pre-pause response; `resume()` always captures a fresh screenshot.
- [x] Register global Ctrl+Shift+F12; disable Start if registration fails.
  - Implemented `src/agent/emergency-hotkey.ts` (`EmergencyHotkeyManager` for `CommandOrControl+Shift+F12` / `Ctrl+Shift+F12`) wired into `AgentController.canStart()` / `start()` and per-step `verifyHotkeyRegistered()` fail-closed guard.
  - Verified in unit tests (`tests/agent.test.ts`): registration failure disables `canStart()` and rejects `start()`. Verified live under Electron `v45.8.2` on Windows 11: `globalShortcut.register('CommandOrControl+Shift+F12')` returned `true`, `isRegistered` verified `true`, and `unregister` cleaned up cleanly.
- [x] Test stop during API wait, delayed response, pause, drag/type and shutdown. Measure actual stop latency and verify no subsequent input or stuck keys.
  - **Simulated / unit tests (`tests/agent.test.ts`, 9/9 passed):**
    - STOP during API wait + delayed response resolving 40 ms after STOP: late response discarded, `0` OS input calls.
    - STOP during `PAUSED` + pause/resume fresh capture check: stop latency `< 100 ms`, `0` OS input calls.
    - STOP during active `drag` and `type`: stop latency `< 100 ms`, `0` held buttons/keys, `0` subsequent ops after STOP.
    - Request pacing, HTTP 429/invalid JSON handling (`maxConsecutiveErrors`), confirmation rejection, dry-run zero OS input, and `shutdown()` all passed.
  - **Real Windows OS / Electron worker tests (live `NutWorkerClient` + disposable Electron window, exit `0`):**
    - Live STOP during 1500 ms real OS `drag` (interrupted at ~200 ms): measured **`stopLatencyMs = 99 ms`** (includes waiting for current atomic `setMousePos` + releasing left button + `emergencyReleaseAll(true)`), `dragReleased = true`, `dragDown = false`, `dragMoves` froze at `9` (`9` after 200 ms -> `0` subsequent moves).
    - Live STOP during 40-char real OS `type` (interrupted at ~180 ms): measured **`stopLatencyMs = 129 ms`**, typed text stopped cleanly at `"ABCDEFG"` (`"ABCDEFG"` after 200 ms -> `0` subsequent chars).
    - Final modifier check confirmed `ctrl/shift/alt/meta` all `false` (no stuck keys/buttons); `worker.shutdown()` completed in **`123 ms`**.

## 4. Electron UI
- [x] Create secure main/preload/renderer IPC and plain HTML/CSS/TS interface.
  - Implemented `src/electron/ipc-schemas.ts` (strict Zod validation for all IPC messages), `src/electron/preload.cts` (compiled to `dist/electron/preload.cjs` exposing narrow `window.cuApi` via `contextBridge`), and `src/electron/main.ts` (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, blocked external `will-navigate` and `setWindowOpenHandler`, API key kept strictly in main process env).
  - Added TypeScript build pipeline (`tsconfig.build.json`, `tsconfig.renderer.json`, `scripts/copy-electron-assets.mjs`, `npm run build:electron`, `npm start`) with zero frontend frameworks.
  - Verified renderer isolation live in Electron `v45.8.2` (`hasRequire: false`, `hasProcess: false`, `hasCuApi: true`, `containsApiKeySecret: false`) and IPC Zod schema rejection in `tests/ipc.test.ts` (2/2 passed).
- [x] Implement task input, model/monitor selectors, Start/Pause/Resume/Stop, settings, status and activity log.
  - Implemented `src/electron/renderer/index.html`, `styles.css`, `main-renderer.ts`, `api.d.ts` (default `760x620`, resizable down to `640x520`).
  - Includes header (app name, API connection badge, live state badge), prominent `Ctrl+Shift+F12` status banner, multiline task input, verified Gemini model & monitor selectors with refresh buttons, Start/Pause/Resume/Stop controls (state-gated), dry-run checkbox enabled by default, confirmation dialog panel (`AWAITING_CONFIRMATION`), collapsible Settings (mesh on/off, cell size 32 px, request interval ≥ 10 s, max steps 30, max runtime 10 min, overlay visibility, minimize-on-run, click-through target marker, Unicode clipboard paste, opt-in screenshot saving), telemetry cards (step, elapsed, latency, tokens, last action/status/error), scrollable activity log, and optional screenshot preview canvas with predicted click/drag marker.
- [x] Implement compact always-on-top overlay with clickable STOP, optional click-through target marker.
  - Implemented non-focus-stealing compact overlay (`470x54`, `focusable: false`, `alwaysOnTop: true`, `showInactive()`, drag-handle repositionable while idle via clamped IPC deltas, clickable Pause/Resume and prominent red STOP button) in `src/electron/renderer/overlay.html`, `overlay.css`, `overlay-renderer.ts`.
  - Implemented separate transparent click-through target marker (`setIgnoreMouseEvents(true)`, `focusable: false`) in `src/electron/renderer/marker.html`, `marker-renderer.ts`; never used for STOP.
  - Closing overlay during an active run triggers `controller.stop('Overlay closed during run')`.
- [x] Verify overlay does not steal focus, is excluded from screenshot, and cannot be clicked accidentally by agent. Verify main window minimize/restore.
  - Verified live in Electron `v45.8.2` on Windows 11 (`verify_electron_ui.cjs`, exit `0`):
    - Focus preservation: separate focused target window remained focused (`focusedBeforeOverlay: true`, `focusedAfterOverlayShowAndUpdate: true`, `focusedAfterRestore: true`) across overlay show, live state update, and capture restore.
    - Screenshot exclusion: real `screenshot-desktop` capture over a bright yellow (`#facc15` = `RGB 250,204,21`) background measured `RGB(46, 65, 114)` with overlay visible vs exact `RGB(250, 204, 21)` (delta `264`, zero overlay pixels) after `hide()` + `45 ms` settle while `Ctrl+Shift+F12` remained registered (`hotkeyDuringHide: true`), then restored via `showInactive()`.
    - Anti-self-click protection: `main.ts` supplies visible overlay & main window bounds in input coordinate space via `getExcludedRects()` into `DesktopActionExecutor` (tested in `tests/desktop.test.ts`).
    - Main window minimize/restore: `wasMinimized: true`, `wasRestored: true`; live compiled `electron .` boot test ran cleanly for 3.5 s with zero stderr errors.
- [x] Check visual layout at normal and scaled DPI, resize behavior and keyboard accessibility.
  - Verified live DOM metrics & visual screenshot inspection across 3 viewport/DPI configs:
    - `760x620 @ 100%`: `0 px` horizontal overflow, all controls visible with non-zero rects, `26` keyboard-focusable elements.
    - `760x620 @ 150%` zoom (with Settings expanded): `0 px` horizontal overflow, selectors stack cleanly into 1 column, all controls visible.
    - `640x520 @ 100%` (minimum resize): `0 px` horizontal overflow, all controls visible and accessible.

## 5. End-to-end validation
- [x] Dry-run a task using real Gemini API and confirm zero OS input.
  - Real API test (`gemini-3.1-flash-lite`, `meshEnabled: true`, `meshCellSize: 32`, `dryRun: true`, session `667a6682-df82-43dc-95d7-41a000f6419f`):
    - Predicted `click(500, 500)` inside the centered disposable `Sandbox Editor`, latency **`1,997 ms`**, tokens `1,869` prompt / `48` candidates / **`1,917` total**.
    - Verified **`osInputCalls = 0`**, `editorClicksAfterDry = 0`, `editorValueAfterDry = ""`; logged to `results/sessions/667a6682-df82-43dc-95d7-41a000f6419f.jsonl` (`0` secret hits).
- [x] With user authorization, run a short supervised task in a disposable app (e.g. open test editor, type sample text, select text using Ctrl+A). Do not send messages, delete files or modify sensitive data.
  - Real API + real OS supervised test (`gemini-3.1-flash-lite`, `meshEnabled: true`, `meshCellSize: 32`, `requestIntervalMs: 10000`, `dryRun: false`, session `cf087930-222b-4fe0-ad5a-db3544b1c520`) in disposable `Sandbox Editor` (non-destructive):
    - Completed cleanly with `finalState = DONE` in **4 steps** (`36,064 ms` elapsed including 10 s pacing), `0` errors, total tokens `7,767` prompt / `192` candidates / **`7,959` total**:
      1. `click(703, 457)` (`2,378 ms`) -> focused editor box
      2. `type("Hello Phase 2!")` (`3,287 ms`) -> typed exact string
      3. `press(Ctrl+A)` (`2,476 ms`) -> selected all `[0..14]`, status pill updated to `(ALL SELECTED)`
      4. `done(...)` (`2,329 ms`)
    - Verified DOM state: `value === "Hello Phase 2!"`, `selectionStart = 0`, `selectionEnd = 14`, `ctrlA = true`, `lastModifiers` all `false`. Logged to `results/sessions/cf087930-222b-4fe0-ad5a-db3544b1c520.jsonl` (`0` secret hits).
- [x] Test overlay STOP and global shortcut separately; simulate API timeout/429 and invalid JSON.
  - **Real Overlay STOP button test (Electron `overlay.html` -> `preload.cjs` -> IPC `cu:stop` -> `AgentController.stop` during live 1500 ms OS drag):**
    - `finalState = STOPPED`, `stopReason = "Stopped from overlay STOP button"`, measured **`stopLatencyMs = 106 ms`**, `dragReleased = true`, `dragDown = false`, `dragMoves` froze at `9` (`9` after 200 ms -> `0` subsequent moves).
  - **Real Global Shortcut `Ctrl+Shift+F12` test (real OS key chord via separate sender triggering Electron `globalShortcut` during live 40-char OS type):**
    - `finalState = STOPPED`, `stopReason = "Global emergency shortcut (Ctrl+Shift+F12)"`, measured **`stopLatencyMs = 82 ms`**, text stopped at `"ABCDEFGHIJKLM"` (`"ABCDEFGHIJKLM"` after 200 ms -> `0` subsequent chars), `noStuckModifiers = true`.
  - **Simulated API failure modes (`AgentController` + real `parseAgentModelText`):**
    - Step 1 simulated timeout (`30000 ms`) -> logged, `0` OS input.
    - Step 2 simulated HTTP `429` -> logged, triggered real exponential backoff (`backoff429GapMs = 256 ms` with `120 ms` base), `0` OS input.
    - Step 3 simulated truncated JSON (`"{truncated_json"`) -> rejected as `invalid_response`, hit `maxConsecutiveErrors = 3`, transitioned cleanly to `ERROR` with `0` OS input.
- [x] Re-run Phase 1 regression tests; do not repeat full sweeper unless needed to diagnose regression.
  - Re-ran `npm run typecheck` (0 errors), `npm run build:electron` (OK), `npm test` (**38/38 passed** across 6 files, including all 14 Phase 1 tests in `tests/mesh.test.ts`, `tests/evaluator.test.ts`, `tests/sweeper.test.ts`), and `npm run cli -- validate-dataset` (`valid: true`, 22 targets / 6 images). Phase 1 results preserved intact.

## 6. Report and finish
- [x] Document launch commands, configuration, shortcut, dependencies and known limitations.
  - Added `README.md` covering `.env` configuration, `npm run typecheck` / `npm test` / `npm run build:electron` / `npm start`, Phase 1 CLI preservation, `Ctrl+Shift+F12` emergency stop & safe defaults, verified package versions, MSYS2 UCRT64 Electron extract note, and known limitations.
- [x] Report tasks attempted/passed, model, actual latency/tokens, coordinate mapping tests, stop latency and failures. Separate simulated from real API/OS tests.
  - Added `results/phase2_report.md` summarizing all simulated/unit tests separately from real Gemini API (`gemini-3.1-flash-lite`) and real Windows 11 OS tests, including exact latency/token tables, coordinate/DPI tests, real stop latency measurements (`82–129 ms`), issues encountered and fixed, and remaining limitations.
- [x] Include UI screenshots without secrets; update this checklist with evidence and remaining blockers.
  - Added clean, secret-free UI screenshots in `results/ui_screenshots/` (`main_760x620.png`, `main_760x620_dpi150.png`, `overlay_running.png`) embedded in `results/phase2_report.md`. No remaining blockers for single-monitor supervised Windows use.
- [x] Review diff, run tests/build, commit Phase 2 if repository permissions and user authorization allow. Do not push automatically.
  - Final `npm run typecheck` (0 errors), `npm run build:electron` (OK), `npm test` (38/38 passed), `npm run cli -- validate-dataset` (valid), and secret scan (`0` hits) verified clean; committed and pushed with explicit user authorization.

Stop after Phase 2. No autonomous background operation, browser-specific automation, advanced planning or extra features.
