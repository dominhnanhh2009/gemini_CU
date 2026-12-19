import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { AllowedKeyName } from './actions.js';
import type { Point2D } from './monitors.js';

export type MouseButtonName = 'left' | 'right' | 'middle';

export interface ClipboardReadResult {
  available: boolean;
  text?: string;
  error?: string;
}

export interface ReleaseAllResult {
  releasedButtonsCount: number;
  releasedKeysCount: number;
  forcedModifiers: boolean;
}

/**
 * Low-level atomic OS input interface.
 * Implemented by NutWorkerClient in production and mocked in Vitest unit tests.
 */
export interface NativeInputAdapter {
  getScreenSize(): Promise<{ width: number; height: number }>;
  getMousePos(): Promise<Point2D>;
  setMousePos(x: number, y: number): Promise<void>;
  clickMouseBtn(button: MouseButtonName): Promise<void>;
  doubleClickMouseBtn(button: MouseButtonName): Promise<void>;
  pressMouseBtn(button: MouseButtonName): Promise<void>;
  releaseMouseBtn(button: MouseButtonName): Promise<void>;
  scroll(dx: number, dy: number): Promise<void>;
  pressKey(key: AllowedKeyName): Promise<void>;
  releaseKey(key: AllowedKeyName): Promise<void>;
  typeChar(char: string): Promise<void>;
  getClipboard(): Promise<ClipboardReadResult>;
  setClipboard(text: string): Promise<void>;
  releaseAll(forceModifiers?: boolean): Promise<ReleaseAllResult>;
  shutdown(): Promise<void>;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface NutWorkerClientOptions {
  /** Override Electron executable path; defaults to process.execPath inside Electron or require('electron') in Node. */
  electronExecPath?: string;
  /** Override path to nut-worker.cjs. */
  workerScriptPath?: string;
  /** Timeout per individual atomic worker RPC call (default 8000ms). */
  commandTimeoutMs?: number;
}

function resolveElectronBinaryPath(): string {
  if (process.versions.electron) {
    return process.execPath;
  }
  const req = createRequire(import.meta.url);
  const resolved = req('electron');
  if (typeof resolved !== 'string' || resolved.length === 0) {
    throw new Error('Could not resolve Electron binary path for native input worker');
  }
  return resolved;
}

function defaultWorkerScriptPath(): string {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  return path.join(dir, 'nut-worker.cjs');
}

/**
 * Manages an isolated Electron-Node child process running `nut-worker.cjs`.
 * Serializes commands, tracks quiescence, and guarantees cleanup on shutdown/failure.
 */
export class NutWorkerClient implements NativeInputAdapter {
  private readonly electronExecPath: string;
  private readonly workerScriptPath: string;
  private readonly commandTimeoutMs: number;

  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private stderrTail = '';
  private startingPromise: Promise<void> | null = null;
  private closed = false;

  constructor(options?: NutWorkerClientOptions) {
    this.electronExecPath = options?.electronExecPath ?? resolveElectronBinaryPath();
    this.workerScriptPath = options?.workerScriptPath ?? defaultWorkerScriptPath();
    this.commandTimeoutMs = options?.commandTimeoutMs ?? 8000;
  }

  public isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.child.killed;
  }

  public getPendingCount(): number {
    return this.pending.size;
  }

  public async start(): Promise<void> {
    if (this.isRunning()) return;
    if (this.startingPromise) return this.startingPromise;

    this.closed = false;
    this.startingPromise = (async () => {
      const child = spawn(this.electronExecPath, [this.workerScriptPath], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1'
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });

      this.child = child;
      this.stderrTail = '';

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-2000);
      });

      const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
      this.rl = rl;
      rl.on('line', (line) => this.handleStdoutLine(line));

      child.on('exit', (code, signal) => {
        const msg = `Input worker exited unexpectedly (code=${code}, signal=${signal})${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`;
        this.rejectAllPending(new Error(msg));
        this.cleanupProcessHandles();
      });

      child.on('error', (err) => {
        this.rejectAllPending(err);
        this.cleanupProcessHandles();
      });

      // Verify worker is alive and responsive
      await this.sendRaw('ping', {});
    })();

    try {
      await this.startingPromise;
    } finally {
      this.startingPromise = null;
    }
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: { id?: number | null; ok?: boolean; result?: unknown; error?: string };
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (typeof parsed.id !== 'number') return;
    const req = this.pending.get(parsed.id);
    if (!req) return;
    this.pending.delete(parsed.id);
    clearTimeout(req.timer);

    if (parsed.ok) {
      req.resolve(parsed.result);
    } else {
      req.reject(new Error(parsed.error ?? 'Unknown input worker error'));
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(err);
      this.pending.delete(id);
    }
  }

  private cleanupProcessHandles(): void {
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    this.child = null;
  }

  private async send<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) {
      throw new Error('Input worker client has been shut down');
    }
    if (!this.isRunning()) {
      await this.start();
    }
    return this.sendRaw<T>(cmd, args);
  }

  private sendRaw<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.killed) {
      return Promise.reject(new Error('Input worker process is not running'));
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Input worker command "${cmd}" timed out after ${this.commandTimeoutMs}ms`));
      }, this.commandTimeoutMs);
      timer.unref();

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer
      });

      const payload = `${JSON.stringify({ id, cmd, args })}\n`;
      child.stdin.write(payload, (err) => {
        if (err) {
          const p = this.pending.get(id);
          if (p) {
            clearTimeout(p.timer);
            this.pending.delete(id);
            p.reject(err);
          }
        }
      });
    });
  }

  async getScreenSize(): Promise<{ width: number; height: number }> {
    return this.send<{ width: number; height: number }>('getScreenSize');
  }

  async getMousePos(): Promise<Point2D> {
    return this.send<Point2D>('getMousePos');
  }

  async setMousePos(x: number, y: number): Promise<void> {
    await this.send('setMousePos', { x, y });
  }

  async clickMouseBtn(button: MouseButtonName): Promise<void> {
    await this.send('clickMouseBtn', { button });
  }

  async doubleClickMouseBtn(button: MouseButtonName): Promise<void> {
    await this.send('doubleClickMouseBtn', { button });
  }

  async pressMouseBtn(button: MouseButtonName): Promise<void> {
    await this.send('pressMouseBtn', { button });
  }

  async releaseMouseBtn(button: MouseButtonName): Promise<void> {
    await this.send('releaseMouseBtn', { button });
  }

  async scroll(dx: number, dy: number): Promise<void> {
    await this.send('scroll', { dx, dy });
  }

  async pressKey(key: AllowedKeyName): Promise<void> {
    await this.send('pressKey', { key });
  }

  async releaseKey(key: AllowedKeyName): Promise<void> {
    await this.send('releaseKey', { key });
  }

  async typeChar(char: string): Promise<void> {
    await this.send('typeChar', { char });
  }

  async getClipboard(): Promise<ClipboardReadResult> {
    return this.send<ClipboardReadResult>('getClipboard');
  }

  async setClipboard(text: string): Promise<void> {
    await this.send('setClipboard', { text });
  }

  async releaseAll(forceModifiers = false): Promise<ReleaseAllResult> {
    if (!this.isRunning()) {
      return { releasedButtonsCount: 0, releasedKeysCount: 0, forcedModifiers: forceModifiers };
    }
    return this.sendRaw<ReleaseAllResult>('releaseAll', { forceModifiers });
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    const child = this.child;
    if (!child || child.exitCode !== null) {
      this.cleanupProcessHandles();
      return;
    }

    const exitPromise = new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
    });

    try {
      await Promise.race([
        this.sendRaw('shutdown', {}),
        new Promise((resolve) => setTimeout(resolve, 1500))
      ]);
    } catch {
      // Force kill fallback below
    }

    await Promise.race([
      exitPromise,
      new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          if (child.exitCode === null && !child.killed) {
            child.kill('SIGKILL');
          }
          resolve();
        }, 1500);
        t.unref();
      })
    ]);

    this.rejectAllPending(new Error('Input worker shut down'));
    this.cleanupProcessHandles();
  }
}
