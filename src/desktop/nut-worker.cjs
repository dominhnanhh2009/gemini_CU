'use strict';

/**
 * Isolated native OS input worker powered by @nut-tree-fork/nut-js.
 * Runs under Electron's MSVC runtime (ELECTRON_RUN_AS_NODE=1) so native Win32 calls
 * never block Electron's main event loop and remain ABI-compatible on Windows.
 *
 * Protocol: newline-delimited JSON (NDJSON) over stdin/stdout.
 *   Request:  { id: number, cmd: string, args?: object }
 *   Response: { id: number, ok: true, result?: any } | { id: number, ok: false, error: string }
 */

const readline = require('node:readline');
const { mouse, keyboard, screen, clipboard, Button, Key, Point } = require('@nut-tree-fork/nut-js');

// Disable nut-js internal delays so the TypeScript executor controls bounded timing & cancellation.
mouse.config.autoDelayMs = 0;
keyboard.config.autoDelayMs = 0;

const BUTTON_MAP = {
  left: Button.LEFT,
  right: Button.RIGHT,
  middle: Button.MIDDLE
};

const KEY_MAP = {
  Ctrl: Key.LeftControl,
  Shift: Key.LeftShift,
  Alt: Key.LeftAlt,
  Meta: Key.LeftWin,
  Enter: Key.Return,
  Tab: Key.Tab,
  Escape: Key.Escape,
  Backspace: Key.Backspace,
  Delete: Key.Delete,
  Insert: Key.Insert,
  Space: Key.Space,
  Home: Key.Home,
  End: Key.End,
  PageUp: Key.PageUp,
  PageDown: Key.PageDown,
  Up: Key.Up,
  Down: Key.Down,
  Left: Key.Left,
  Right: Key.Right,
  F1: Key.F1,
  F2: Key.F2,
  F3: Key.F3,
  F4: Key.F4,
  F5: Key.F5,
  F6: Key.F6,
  F7: Key.F7,
  F8: Key.F8,
  F9: Key.F9,
  F10: Key.F10,
  F11: Key.F11,
  F12: Key.F12,
  A: Key.A,
  B: Key.B,
  C: Key.C,
  D: Key.D,
  E: Key.E,
  F: Key.F,
  G: Key.G,
  H: Key.H,
  I: Key.I,
  J: Key.J,
  K: Key.K,
  L: Key.L,
  M: Key.M,
  N: Key.N,
  O: Key.O,
  P: Key.P,
  Q: Key.Q,
  R: Key.R,
  S: Key.S,
  T: Key.T,
  U: Key.U,
  V: Key.V,
  W: Key.W,
  X: Key.X,
  Y: Key.Y,
  Z: Key.Z,
  '0': Key.Num0,
  '1': Key.Num1,
  '2': Key.Num2,
  '3': Key.Num3,
  '4': Key.Num4,
  '5': Key.Num5,
  '6': Key.Num6,
  '7': Key.Num7,
  '8': Key.Num8,
  '9': Key.Num9,
  Minus: Key.Minus,
  Equal: Key.Equal,
  LeftBracket: Key.LeftBracket,
  RightBracket: Key.RightBracket,
  Backslash: Key.Backslash,
  Semicolon: Key.Semicolon,
  Quote: Key.Quote,
  Comma: Key.Comma,
  Period: Key.Period,
  Slash: Key.Slash,
  Grave: Key.Grave
};

const ALL_MODIFIER_NUT_KEYS = [
  Key.LeftControl,
  Key.RightControl,
  Key.LeftShift,
  Key.RightShift,
  Key.LeftAlt,
  Key.RightAlt,
  Key.LeftWin,
  Key.RightWin
];

const heldButtons = new Set();
const heldKeys = [];

function trackKeyDown(nutKey) {
  if (!heldKeys.includes(nutKey)) {
    heldKeys.push(nutKey);
  }
}

function trackKeyUp(nutKey) {
  const idx = heldKeys.lastIndexOf(nutKey);
  if (idx !== -1) {
    heldKeys.splice(idx, 1);
  }
}

async function releaseAllInputs(forceModifiers = false) {
  const releasedButtons = [];
  const releasedKeys = [];

  for (const btn of Array.from(heldButtons)) {
    try {
      await mouse.releaseButton(btn);
      releasedButtons.push(btn);
    } catch {
      // Best-effort release during emergency cleanup
    }
    heldButtons.delete(btn);
  }

  while (heldKeys.length > 0) {
    const nutKey = heldKeys.pop();
    try {
      await keyboard.releaseKey(nutKey);
      releasedKeys.push(nutKey);
    } catch {
      // Best-effort release
    }
  }

  if (forceModifiers) {
    for (const modKey of ALL_MODIFIER_NUT_KEYS) {
      try {
        await keyboard.releaseKey(modKey);
      } catch {
        // Ignore
      }
    }
  }

  return {
    releasedButtonsCount: releasedButtons.length,
    releasedKeysCount: releasedKeys.length,
    forcedModifiers: Boolean(forceModifiers)
  };
}

function resolveButton(name) {
  const btn = BUTTON_MAP[name];
  if (btn === undefined) {
    throw new Error(`Unknown mouse button: ${String(name)}`);
  }
  return btn;
}

function resolveKey(name) {
  const nutKey = KEY_MAP[name];
  if (nutKey === undefined) {
    throw new Error(`Unknown allowlisted key: ${String(name)}`);
  }
  return nutKey;
}

async function handleCommand(cmd, args = {}) {
  switch (cmd) {
    case 'ping':
      return {
        pid: process.pid,
        nodeVersion: process.version,
        modulesAbi: process.versions.modules
      };

    case 'getScreenSize': {
      const [width, height] = await Promise.all([screen.width(), screen.height()]);
      return { width, height };
    }

    case 'getMousePos': {
      const pos = await mouse.getPosition();
      return { x: pos.x, y: pos.y };
    }

    case 'setMousePos': {
      const x = Math.round(Number(args.x));
      const y = Math.round(Number(args.y));
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error(`Invalid mouse coordinates: (${args.x}, ${args.y})`);
      }
      await mouse.setPosition(new Point(x, y));
      return { x, y };
    }

    case 'clickMouseBtn': {
      const btn = resolveButton(args.button || 'left');
      await mouse.click(btn);
      return { button: args.button || 'left' };
    }

    case 'doubleClickMouseBtn': {
      const btn = resolveButton(args.button || 'left');
      await mouse.doubleClick(btn);
      return { button: args.button || 'left' };
    }

    case 'pressMouseBtn': {
      const btn = resolveButton(args.button || 'left');
      heldButtons.add(btn);
      try {
        await mouse.pressButton(btn);
      } catch (err) {
        heldButtons.delete(btn);
        throw err;
      }
      return { button: args.button || 'left' };
    }

    case 'releaseMouseBtn': {
      const btn = resolveButton(args.button || 'left');
      try {
        await mouse.releaseButton(btn);
      } finally {
        heldButtons.delete(btn);
      }
      return { button: args.button || 'left' };
    }

    case 'scroll': {
      // On Windows, libnut.scrollMouse passes raw dwData directly to Win32 MOUSEEVENTF_WHEEL/HWHEEL.
      // 1 standard wheel notch = WHEEL_DELTA (120).
      const WHEEL_DELTA = process.platform === 'win32' ? 120 : 1;
      const dx = Math.trunc(Number(args.dx || 0));
      const dy = Math.trunc(Number(args.dy || 0));
      if (dy > 0) {
        await mouse.scrollDown(dy * WHEEL_DELTA);
      } else if (dy < 0) {
        await mouse.scrollUp(Math.abs(dy) * WHEEL_DELTA);
      }
      if (dx > 0) {
        await mouse.scrollRight(dx * WHEEL_DELTA);
      } else if (dx < 0) {
        await mouse.scrollLeft(Math.abs(dx) * WHEEL_DELTA);
      }
      return { dx, dy, wheelDeltaPerNotch: WHEEL_DELTA };
    }

    case 'pressKey': {
      const nutKey = resolveKey(args.key);
      trackKeyDown(nutKey);
      try {
        await keyboard.pressKey(nutKey);
      } catch (err) {
        trackKeyUp(nutKey);
        throw err;
      }
      return { key: args.key };
    }

    case 'releaseKey': {
      const nutKey = resolveKey(args.key);
      try {
        await keyboard.releaseKey(nutKey);
      } finally {
        trackKeyUp(nutKey);
      }
      return { key: args.key };
    }

    case 'typeChar': {
      const ch = String(args.char ?? '');
      if (ch.length === 0) {
        return { typed: '' };
      }
      await keyboard.type(ch);
      return { typed: ch };
    }

    case 'getClipboard': {
      try {
        const text = await clipboard.getContent();
        return { available: true, text: typeof text === 'string' ? text : '' };
      } catch (err) {
        return {
          available: false,
          error: err instanceof Error ? err.message : String(err)
        };
      }
    }

    case 'setClipboard': {
      const text = String(args.text ?? '');
      await clipboard.setContent(text);
      return { length: text.length };
    }

    case 'releaseAll': {
      return await releaseAllInputs(Boolean(args.forceModifiers));
    }

    case 'shutdown': {
      const summary = await releaseAllInputs(true);
      return { shuttingDown: true, ...summary };
    }

    default:
      throw new Error(`Unsupported worker command: ${String(cmd)}`);
  }
}

function sendResponse(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

let queue = Promise.resolve();
let shuttingDown = false;

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req;
  try {
    req = JSON.parse(trimmed);
  } catch (err) {
    sendResponse({ id: null, ok: false, error: `Invalid JSON request: ${err.message}` });
    return;
  }

  queue = queue.then(async () => {
    try {
      const result = await handleCommand(req.cmd, req.args);
      sendResponse({ id: req.id, ok: true, result });
      if (req.cmd === 'shutdown') {
        shuttingDown = true;
        process.exit(0);
      }
    } catch (err) {
      sendResponse({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
});

async function handleUnexpectedExit() {
  if (shuttingDown) return;
  shuttingDown = true;
  await releaseAllInputs(true);
  process.exit(0);
}

rl.on('close', () => {
  void handleUnexpectedExit();
});

process.on('SIGINT', () => {
  void handleUnexpectedExit();
});

process.on('SIGTERM', () => {
  void handleUnexpectedExit();
});
