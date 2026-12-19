import fs from 'node:fs';
import path from 'node:path';
import type { AgentAction, AllowedKeyName } from '../desktop/actions.js';
import type { TokenUsage } from '../vision/gemini.js';

export const CONFIRMATION_LEVELS = ['strict', 'balanced', 'off'] as const;
export type ConfirmationLevel = (typeof CONFIRMATION_LEVELS)[number];

export interface SafetyAssessment {
  requiresConfirmation: boolean;
  reasons: string[];
  containsPotentialSecret: boolean;
}

const SENSITIVE_VERB_PATTERN =
  /\b(delete|remove|erase|trash|rm\s+-rf|uninstall|format|wipe|send|submit|post|publish|email|message|purchase|buy|pay|checkout|order|transfer|wire|bank|password|passcode|credential|secret|token|api[_\s-]?key|otp|2fa|login|sign\s*in|admin|administrator|permission|privilege|grant|revoke|shutdown|restart|reboot|factory\s*reset)\b/i;

const DESTRUCTIVE_VERB_PATTERN =
  /\b(delete|remove|erase|trash|rm\s+-rf|uninstall|format|wipe)\b/i;

const SECRET_TEXT_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z\-_]{20,}/g,
  /\bsk-[A-Za-z0-9\-_]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._\-]{16,}\b/gi,
  /\b(?:\d[ -]*?){13,19}\b/g // Potential payment card number
];

function normalizeChordSet(keys: readonly AllowedKeyName[]): Set<string> {
  return new Set(keys);
}

/**
 * Evaluates whether an action is sensitive or potentially irreversible and should pause
 * for explicit user confirmation, respecting the selected `confirmationLevel`:
 * - `'strict'`: flags model hints, dangerous chords (including Ctrl+Enter), secrets, and any sensitive context verb.
 * - `'balanced'`: flags model hints, destructive/system chords (Alt+F4, Shift+Delete, Win+R, destructive Delete), and secrets/credentials.
 * - `'off'`: bypasses automatic confirmation prompts (still detects secrets for log redaction).
 */
export function assessActionSafety(
  action: AgentAction,
  contextText?: string,
  modelRequiresConfirmation?: boolean,
  modelConfirmationReason?: string,
  level: ConfirmationLevel = 'strict'
): SafetyAssessment {
  const reasons: string[] = [];
  let containsPotentialSecret = false;
  const ctx = (contextText ?? '').trim();

  // Always detect potential secrets regardless of confirmationLevel so logs stay redacted
  if (action.type === 'type') {
    for (const pat of SECRET_TEXT_PATTERNS) {
      pat.lastIndex = 0;
      if (pat.test(action.text)) {
        containsPotentialSecret = true;
        reasons.push('Typed text resembles a secret, API key, token, or card number.');
        break;
      }
    }
    if (/\b(password|passcode|pin|secret|token|api[_\s-]?key|credential|cvv|card)\b/i.test(ctx)) {
      containsPotentialSecret = true;
      reasons.push('Typing into a suspected credential or payment field.');
    }
  }

  if (level === 'off') {
    return {
      requiresConfirmation: false,
      reasons: [],
      containsPotentialSecret
    };
  }

  if (modelRequiresConfirmation) {
    reasons.push(
      modelConfirmationReason?.trim()
        ? `Model flagged sensitive action: ${modelConfirmationReason.trim()}`
        : 'Model flagged action as sensitive or irreversible.'
    );
  }

  if (action.type === 'press') {
    const set = normalizeChordSet(action.keys);
    if (set.has('Alt') && set.has('F4')) {
      reasons.push('Key chord Alt+F4 closes the active application window.');
    }
    if (set.has('Shift') && set.has('Delete')) {
      reasons.push('Key chord Shift+Delete permanently deletes items without Recycle Bin.');
    }
    if (level === 'strict' && set.has('Ctrl') && set.has('Enter')) {
      reasons.push('Key chord Ctrl+Enter commonly sends messages or submits forms.');
    }
    if (set.has('Meta') && set.has('R')) {
      reasons.push('Key chord Win+R opens the OS Run command dialog.');
    }
    if (set.has('Delete') && (level === 'strict' ? SENSITIVE_VERB_PATTERN : DESTRUCTIVE_VERB_PATTERN).test(ctx)) {
      reasons.push('Delete key with sensitive context.');
    }
  }

  if (
    level === 'strict' &&
    (action.type === 'click' ||
      action.type === 'double_click' ||
      action.type === 'right_click' ||
      action.type === 'press' ||
      action.type === 'type') &&
    SENSITIVE_VERB_PATTERN.test(ctx)
  ) {
    const match = ctx.match(SENSITIVE_VERB_PATTERN);
    reasons.push(`Action context references sensitive operation ("${match?.[0] ?? 'sensitive'}").`);
  }

  // Deduplicate reasons
  const uniqueReasons = Array.from(new Set(reasons));
  return {
    requiresConfirmation: uniqueReasons.length > 0,
    reasons: uniqueReasons,
    containsPotentialSecret
  };
}

/**
 * Redacts known secret/token patterns from freeform log strings.
 */
export function redactSecretsInString(text: string): string {
  let out = text;
  for (const pat of SECRET_TEXT_PATTERNS) {
    pat.lastIndex = 0;
    out = out.replace(pat, '[REDACTED]');
  }
  return out;
}

/**
 * Produces a safe, redacted representation of an action suitable for local logs and UI display.
 */
export function redactActionForLog(action: AgentAction, redactTypedText = false): Record<string, unknown> {
  if (action.type === 'type') {
    const containsSecret = SECRET_TEXT_PATTERNS.some((p) => {
      p.lastIndex = 0;
      return p.test(action.text);
    });
    if (redactTypedText || containsSecret) {
      return {
        type: 'type',
        text: `[REDACTED length=${action.text.length}]`
      };
    }
    return {
      type: 'type',
      text: action.text.length > 80 ? `${action.text.slice(0, 77)}...` : action.text
    };
  }

  if (action.type === 'ask_user' || action.type === 'done') {
    return {
      type: action.type,
      message: redactSecretsInString(action.message)
    };
  }

  return { ...action };
}

export function formatActionSummary(action: AgentAction, redactTypedText = false): string {
  switch (action.type) {
    case 'click':
    case 'double_click':
    case 'right_click':
    case 'move':
      return `${action.type}(${action.x}, ${action.y})`;
    case 'drag':
      return `drag(${action.fromX},${action.fromY} -> ${action.toX},${action.toY}, ${action.durationMs}ms)`;
    case 'scroll':
      return `scroll(dx=${action.dx}, dy=${action.dy}${action.x !== undefined ? ` @ ${action.x},${action.y}` : ''})`;
    case 'type': {
      const safe = redactActionForLog(action, redactTypedText).text as string;
      return `type(${JSON.stringify(safe)})`;
    }
    case 'press':
      return `press(${action.keys.join('+')})`;
    case 'wait':
      return `wait(${action.ms}ms)`;
    case 'ask_user':
      return `ask_user(${JSON.stringify(redactSecretsInString(action.message))})`;
    case 'done':
      return `done(${JSON.stringify(redactSecretsInString(action.message))})`;
  }
}

export interface SessionLogRecord {
  timestamp: string;
  sessionId: string;
  step: number;
  event: string;
  state: string;
  model?: string;
  action?: Record<string, unknown> | null;
  statusText?: string;
  outcome?: string;
  latencyMs?: number;
  usage?: TokenUsage | null;
  stopReason?: string;
  stopLatencyMs?: number;
  error?: string;
  notes?: string[];
  screenshotPath?: string;
}

export interface SessionLoggerOptions {
  baseDir?: string;
  enabled?: boolean;
  saveScreenshots?: boolean;
}

/**
 * Local append-only JSONL logger for agent sessions with secret redaction and opt-in screenshots.
 */
export class SessionLogger {
  private readonly baseDir: string;
  private readonly enabled: boolean;
  private saveScreenshots: boolean;

  constructor(options?: SessionLoggerOptions) {
    this.baseDir = options?.baseDir ?? path.join(process.cwd(), 'results', 'sessions');
    this.enabled = options?.enabled ?? true;
    this.saveScreenshots = options?.saveScreenshots ?? false;
  }

  public setSaveScreenshots(enabled: boolean): void {
    this.saveScreenshots = enabled;
  }

  public getSessionLogPath(sessionId: string): string {
    return path.join(this.baseDir, `${sessionId}.jsonl`);
  }

  public append(record: SessionLogRecord): void {
    if (!this.enabled) return;
    try {
      fs.mkdirSync(this.baseDir, { recursive: true });
      const safeRecord: SessionLogRecord = {
        ...record,
        statusText: record.statusText ? redactSecretsInString(record.statusText) : undefined,
        error: record.error ? redactSecretsInString(record.error) : undefined,
        stopReason: record.stopReason ? redactSecretsInString(record.stopReason) : undefined
      };
      fs.appendFileSync(this.getSessionLogPath(record.sessionId), `${JSON.stringify(safeRecord)}\n`, 'utf8');
    } catch {
      // Never crash safety-critical agent loop due to disk logging issues
    }
  }

  public maybeSaveScreenshot(sessionId: string, step: number, pngBuffer: Buffer): string | undefined {
    if (!this.enabled || !this.saveScreenshots) return undefined;
    try {
      const dir = path.join(this.baseDir, `${sessionId}_screenshots`);
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, `step_${String(step).padStart(3, '0')}.png`);
      fs.writeFileSync(filePath, pngBuffer);
      return filePath;
    } catch {
      return undefined;
    }
  }
}
