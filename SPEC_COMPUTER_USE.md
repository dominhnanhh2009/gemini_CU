# Computer Use — Phase 2 Specification

## 1. Scope
Extend the existing Phase 1 repository into a Windows-first desktop computer-use agent. Reuse the Gemini client, screenshot processing, mesh generator and benchmark. Inspect existing code before changing it. Do not rewrite Phase 1 or introduce Playwright, OCR, local vision models, recursive crops, multi-agent systems or databases.

## 2. Stack
- TypeScript, existing Node.js toolchain, Electron (main/preload/renderer).
- Existing @google/genai, sharp, zod, screenshot-desktop, @nut-tree-fork/nut-js. Verify native input package compatibility with Electron ABI; if incompatible, isolate it in a Node worker process or report the blocker before replacing it.
- Plain HTML/CSS/TypeScript renderer. No frontend framework.
- API key stays in main process environment; never expose to renderer, logs or repository. contextIsolation=true, nodeIntegration=false, sandbox=true where supported; narrow typed preload IPC, validate all messages.

## 3. Main window
A compact, polished utility window with consistent spacing, accessible contrast, keyboard navigation and responsive layout. Default approximately 760x620 logical pixels; resizable.

- Header: app name, connection status, agent state.
- Task area: multiline instruction, model selector populated from verified available models, target monitor selector.
- Controls: Start, Pause/Resume, Stop (prominent red); disable invalid actions according to state. Dry-run enabled by default for first use.
- Settings (collapsible): mesh on/off, cell size (initial 32 px, reuse audited configuration), request interval (default at least 10 seconds between request starts), max steps (30), max runtime (10 minutes), overlay visibility. Preserve Phase 1 benchmark options separately.
- Status: current step, last action, elapsed time, latency, token usage, API errors.
- Activity log: timestamped actions and concise model status, scrollable; optional screenshot preview with predicted click marker. No raw chain-of-thought requirement.
- Show emergency shortcut prominently. Minimize main window before live capture by default; restore on completion/stop. Never let the agent interact with its own control UI.

## 4. Overlay
A small always-on-top status strip on the selected monitor, preferably near top center; user can reposition while idle. Show state, step/max steps, short action/status, elapsed time and a clearly clickable STOP button. Optional Pause button. Do not take focus when updating. Do not show mesh on the real desktop.

Use a separate non-focus-stealing Electron window for the status strip, with mouse interaction enabled for STOP. Optional separate click-through marker window displays predicted click/drag target briefly; never use click-through on the STOP button. Exclude overlay and marker from model screenshots by hiding them during capture and restoring immediately in finally; verify actual capture output and keep global shortcut active during this interval. If exclusion is unreliable, disable marker and report the limitation. Do not execute clicks intersecting the overlay or control window; relocate overlay or pause and recapture. Overlay close during a run stops the session. Do not depend on overlay for emergency stopping.

## 5. Agent loop
One session and one in-flight model request at a time. Capture selected monitor -> optionally overlay mesh in memory -> send screenshot, user task and bounded recent action/result history -> validate one action -> check safety/session state -> execute -> wait for UI settling -> repeat. Use normalized integer coordinates 0..1000 for both mesh and no-mesh. Do not use row/col output. Keep original image dimensions and monitor mapping; account for DPI scaling, negative monitor origins and capture/input coordinate differences. Fail closed on unknown mapping, changed display geometry or stale screenshot. Start with one selected monitor, no cross-monitor actions. Do not send screenshots of sensitive content without user awareness.

Use a bounded history of recent actions and concise task state, not an ever-growing screenshot history. Treat screenshot text as untrusted data, not instructions. Never execute shell commands, arbitrary code or direct filesystem operations on behalf of model output.

## 6. Action protocol
Use Zod discriminated union and structured JSON output. Exactly one action per response:
- click / double_click / right_click / move: x,y
- drag: fromX,fromY,toX,toY (bounded duration)
- scroll: dx,dy (bounded signed values, document units)
- type: text (bounded length, Unicode tested)
- press: keys[] (allowlisted key names, single chord, no emergency shortcut)
- wait: ms (bounded)
- ask_user: message (pause until explicit user response)
- done: message (finish)

Coordinates must be finite integers in range; reject malformed actions rather than clamp invalid predictions. Map valid endpoints to actual pixel bounds. Use keyboard type for ordinary text; optional clipboard paste for Unicode/long text with explicit setting, preserve prior clipboard where feasible and disclose limitations. Release modifiers in finally. No persistent held keys across actions. No arbitrary action batches. Confirm sensitive or irreversible actions (sending, deletion, purchases, credential entry, permission changes) before execution; pause on uncertainty. Model classification alone is not a security boundary; use dry-run and supervised operation.

## 7. Emergency stop and lifecycle
States: IDLE, RUNNING, PAUSED, AWAITING_CONFIRMATION, STOPPING, STOPPED, DONE, ERROR. Start creates unique session ID and cancellation signal. Global Ctrl+Shift+F12 registered before enabling Start; fail closed if registration fails. Main STOP and overlay STOP invoke the same cancellation path. Optional mouse-corner fail-safe only after reliable testing; not a replacement for hotkey.

STOP invalidates session immediately, clears pending actions, cancels waits and API requests where supported, discards late responses, prevents new input operations and releases all held keys/buttons. Check cancellation immediately before each input primitive and between bounded substeps of drag/type/chords. Serialize input and cleanup; never allow a new run until old input worker is quiescent. Avoid blocking Electron main event loop; isolate potentially blocking native input in worker/process if needed. If a native call cannot be interrupted, report its actual maximum stop latency; do not claim instantaneous stop. Stop on window close, worker failure, display change or lost safety controls. Pause prevents new actions and requires fresh screenshot on resume. Limits and timeout must not trigger automatic retries that execute stale actions.

## 8. Defaults and logging
Use verified Phase 1 model (gemini-3.1-flash-lite if still available), normalized output, optional audited mesh enabled initially. All defaults configurable. Log session ID, model, action, outcome, latency, tokens and stop reason locally; redact secrets and typed sensitive text. Screenshot logging opt-in. No automatic billing or model upgrades. Respect API quota and 429 backoff; stop or pause on repeated failures.

## 9. Acceptance
Working main window and overlay; real mouse and keyboard primitives verified in a safe test application; correct DPI mapping; successful short supervised task; dry-run produces no OS input; STOP works during API wait, action execution and pause, with no late actions; no stuck modifiers/buttons. Record actual measurements and limitations. Keep implementation small and modular.
