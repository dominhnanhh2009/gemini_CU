# Gemini Computer Use (Windows-First Desktop Agent & Mesh Localization Benchmark)

This repository implements a two-phase Windows-first computer-use agent built on TypeScript, Electron, `@google/genai`, `sharp`, `zod`, `screenshot-desktop`, and `@nut-tree-fork/nut-js` — with no Playwright, OCR, local vision models, or frontend UI frameworks.

- **Phase 1 (Benchmark):** Screenshot localization benchmark comparing clean `0..1000` normalized coordinates against visual mesh overlays (`src/vision/`, `src/benchmark/`, `src/cli.ts`). See `results/report.md` and `results/audit/audit_report.md`.
- **Phase 2 (Desktop Computer Use):** Supervised Electron desktop agent with isolated native OS input worker, strict Zod single-action protocol, DPI-aware selected-monitor coordinate mapping, always-on-top non-focus-stealing STOP overlay, and global emergency stop shortcut (`src/desktop/`, `src/agent/`, `src/electron/`). See `results/phase2_report.md`.

---

## Configuration

1. Copy `.env.example` to `.env` (never commit `.env`):
   ```env
   GEMINI_API_KEY=your_api_key_here
   GEMINI_MODEL=gemini-3.1-flash-lite
   ```
2. `GEMINI_API_KEY` stays strictly inside the Electron main process environment and is never exposed to renderer windows, preload APIs, or logs.

---

## Install & Launch Commands

```bash
# Install dependencies
npm install

# Type-check main, tests, and renderer
npm run typecheck

# Run unit tests (Phase 1 + Phase 2; 38 tests, zero live OS input)
npm test

# Build Electron app (main, sandboxed CJS preload, plain TS/HTML/CSS renderer)
npm run build:electron

# Build and launch Desktop Computer Use UI
npm start
```

### Phase 1 Benchmark CLI (preserved unchanged)
```bash
npm run cli -- validate-dataset
npm run cli -- baseline --split validation
npm run cli -- mesh --cell-size 32 --split validation
npm run cli -- report
```

### Windows MSYS2 / UCRT64 Node Note
If your system `node.exe` is an MSYS2 UCRT64 build (`shlib_suffix === 'dll.a'`):
- `@nut-tree-fork/libnut-win32` fails under MSYS2 `node.exe` (`0xC06D007F`) but runs natively under **Electron's official MSVC runtime (`v45.8.2`)**. The app automatically runs native OS input inside an isolated worker spawned via Electron (`ELECTRON_RUN_AS_NODE=1`).
- During initial Electron binary extraction, if `@electron-internal/extract-zip` looks for `index.win32-x64-gnu.node`, run once in PowerShell:
  ```powershell
  $env:NAPI_RS_NATIVE_LIBRARY_PATH = (Resolve-Path "node_modules/@electron-internal/extract-zip/index.win32-x64-msvc.node").Path
  node node_modules/electron/install.js
  ```
  After extraction, `npx electron` and `npm start` work with no environment override.

---

## Emergency Stop & Safety Controls

- **Global Emergency Shortcut:** **`Ctrl+Shift+F12`** (`CommandOrControl+Shift+F12`). Registered before Start is enabled; if registration fails (e.g., claimed by another app), Start is disabled (fail closed).
- **Floating Overlay `STOP`:** Compact always-on-top status strip (`470×54`, `focusable: false`) near top-center of the selected monitor with a clickable red **STOP** button and optional **Pause/Resume**. Automatically hidden during capture (`45 ms` settle) and restored via `showInactive()` in `finally`.
- **Main Window `STOP`:** Prominent red **STOP** button invoking the exact same cancellation path.
- **Safe Defaults:**
  - `Dry-run` is available right beside **Start** (off by default for live supervised runs; enable it anytime for zero-OS-input preview).
  - Visual mesh overlay enabled (`cellSize = 32 px`), strictly normalized integer `0..1000` coordinates (never `col`/`row`).
  - Optional aspect-ratio screenshot downscaling (`Original`, `1600 px`, `1280 px`, `1024 px`, `768 px`, `640 px` max long edge) in **Settings** to reduce image token usage while keeping full-resolution coordinate mapping intact.
  - Configurable **Confirmation level** in **Settings**: `Balanced` (default — prompts on dangerous chords, secrets/credentials, and model-flagged irreversible actions), `Strict` (prompts on any sensitive context keyword), or `Off` (supervised mode — pauses only on explicit `ask_user`).
  - Main window automatically minimizes on live runs (and re-minimizes after confirmation to restore target window focus) and restores on completion, stop, error, or confirmation (`AWAITING_CONFIRMATION`).
  - Minimum request pacing interval: `10 seconds` between consecutive request starts.
  - Limits: `maxSteps = 30`, `maxRuntime = 10 minutes`, `requestTimeout = 30 seconds`.
  - Local session audit logs are written to `results/sessions/<sessionId>.jsonl` with automatic secret redaction (screenshot saving is opt-in, disabled by default).

---

## Dependencies & Verified Versions

| Package | Version | Role |
|---|---|---|
| `electron` | `45.8.2` (Node `24.24.0`, ABI `150`, MSVC x64) | Main/preload/renderer UI, global shortcut, isolated input worker runtime |
| `@google/genai` | `3.12.0` | Gemini API client (`gemini-3.1-flash-lite` verified) |
| `sharp` | `0.35.6` | Screenshot metadata inspection & in-memory SVG mesh overlay |
| `zod` | `4.6.7` | Strict single-action protocol & IPC message validation |
| `screenshot-desktop` | `1.15.8` | Selected-monitor PNG capture |
| `@nut-tree-fork/nut-js` | `4.2.6` (`libnut-win32@2.7.5`) | Native mouse/keyboard/clipboard primitives (in Electron worker) |
| `typescript` / `tsx` / `vitest` | `7.1.2` / `4.23.16` / `3.2.4` | TypeScript toolchain and unit tests |

---

## Known Limitations

1. **Non-instantaneous atomic native stop latency:** Stopping mid-drag or mid-type waits for the currently executing atomic Win32 call + `emergencyReleaseAll(true)` cleanup across held keys/buttons. Measured real stop latency on Windows 11 is **`82–129 ms`** (`0` subsequent OS input after STOP, `0` stuck modifiers).
2. **Unicode clipboard preservation:** Typing non-ASCII/Unicode text (e.g., Vietnamese) uses `Ctrl+V` clipboard paste by default and preserves/restores prior **plain-text** clipboard contents in `finally`. If the prior clipboard was empty or held non-text data (images/files), restoration is skipped and disclosed in action notes.
3. **Scroll calibration on Windows:** `libnut.scrollMouse` sends raw Win32 `dwData`; `src/desktop/nut-worker.cjs` multiplies each protocol scroll unit by `WHEEL_DELTA = 120` on `win32` so `1` unit equals `1` standard wheel notch.
4. **Single-monitor live verification:** Multi-monitor negative origins and `150%` DPI scaling were verified via unit tests (`tests/desktop.test.ts`) and renderer DPI zoom (`150%`); physical live OS capture/input testing was conducted on the single attached `1920×1080 @ 100%` display.
5. **Single-monitor supervised scope:** One selected monitor per session, no cross-monitor actions, no autonomous background operation, and no browser-specific automation.
