import { z } from 'zod';

/**
 * Bounded limits for all desktop actions.
 * Coordinates use normalized integers in [0, 1000] matching Phase 1's audited coordinate contract.
 */
export const ACTION_BOUNDS = {
  coordMin: 0,
  coordMax: 1000,
  dragDurationMinMs: 50,
  dragDurationMaxMs: 2000,
  dragDurationDefaultMs: 350,
  /**
   * Scroll delta bounds in OS wheel notches / steps.
   * On Windows via nut-js: 1 unit = 1 wheel notch (WHEEL_DELTA = 120, typically ~3 lines / ~100 px).
   * Positive dy scrolls down; negative dy scrolls up.
   * Positive dx scrolls right; negative dx scrolls left.
   */
  scrollMin: -20,
  scrollMax: 20,
  typeMaxLength: 500,
  pressMaxKeys: 4,
  waitMinMs: 50,
  waitMaxMs: 10_000,
  messageMaxLength: 500
} as const;

export const MODIFIER_KEYS = ['Ctrl', 'Shift', 'Alt', 'Meta'] as const;
export type ModifierKeyName = (typeof MODIFIER_KEYS)[number];

export const ALLOWED_KEYS = [
  // Modifiers
  'Ctrl',
  'Shift',
  'Alt',
  'Meta',
  // Navigation & editing
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'Insert',
  'Space',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Up',
  'Down',
  'Left',
  'Right',
  // Function keys
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  // Letters
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'L',
  'M',
  'N',
  'O',
  'P',
  'Q',
  'R',
  'S',
  'T',
  'U',
  'V',
  'W',
  'X',
  'Y',
  'Z',
  // Digits
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  // Common punctuation
  'Minus',
  'Equal',
  'LeftBracket',
  'RightBracket',
  'Backslash',
  'Semicolon',
  'Quote',
  'Comma',
  'Period',
  'Slash',
  'Grave'
] as const;

export type AllowedKeyName = (typeof ALLOWED_KEYS)[number];

const ALLOWED_KEY_SET = new Set<string>(ALLOWED_KEYS);
const MODIFIER_KEY_SET = new Set<string>(MODIFIER_KEYS);

const KEY_ALIASES: Record<string, AllowedKeyName> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  leftcontrol: 'Ctrl',
  rightcontrol: 'Ctrl',
  shift: 'Shift',
  leftshift: 'Shift',
  rightshift: 'Shift',
  alt: 'Alt',
  option: 'Alt',
  leftalt: 'Alt',
  rightalt: 'Alt',
  meta: 'Meta',
  win: 'Meta',
  windows: 'Meta',
  super: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  esc: 'Escape',
  escape: 'Escape',
  backspace: 'Backspace',
  bksp: 'Backspace',
  del: 'Delete',
  delete: 'Delete',
  ins: 'Insert',
  insert: 'Insert',
  space: 'Space',
  spacebar: 'Space',
  ' ': 'Space',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pgup: 'PageUp',
  pagedown: 'PageDown',
  pgdn: 'PageDown',
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  minus: 'Minus',
  '-': 'Minus',
  equal: 'Equal',
  '=': 'Equal',
  leftbracket: 'LeftBracket',
  '[': 'LeftBracket',
  rightbracket: 'RightBracket',
  ']': 'RightBracket',
  backslash: 'Backslash',
  '\\': 'Backslash',
  semicolon: 'Semicolon',
  ';': 'Semicolon',
  quote: 'Quote',
  "'": 'Quote',
  comma: 'Comma',
  ',': 'Comma',
  period: 'Period',
  '.': 'Period',
  slash: 'Slash',
  '/': 'Slash',
  grave: 'Grave',
  '`': 'Grave'
};

/**
 * Normalizes a raw key token to a canonical allowlisted key name, or returns null if disallowed.
 */
export function normalizeKeyName(raw: string): AllowedKeyName | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (ALLOWED_KEY_SET.has(trimmed)) {
    return trimmed as AllowedKeyName;
  }

  const lower = trimmed.toLowerCase();
  if (lower in KEY_ALIASES) {
    return KEY_ALIASES[lower]!;
  }

  // Single ASCII letter a-z
  if (/^[a-z]$/.test(lower)) {
    return lower.toUpperCase() as AllowedKeyName;
  }

  // Function keys f1..f12
  if (/^f([1-9]|1[0-2])$/.test(lower)) {
    return lower.toUpperCase() as AllowedKeyName;
  }

  return null;
}

export function isModifierKey(key: AllowedKeyName): key is ModifierKeyName {
  return MODIFIER_KEY_SET.has(key);
}

/**
 * Returns true if the chord matches the global emergency stop shortcut (Ctrl+Shift+F12).
 */
export function isEmergencyShortcutChord(keys: readonly AllowedKeyName[]): boolean {
  const unique = new Set(keys);
  return unique.size === 3 && unique.has('Ctrl') && unique.has('Shift') && unique.has('F12');
}

/**
 * Strict finite integer in [0, 1000]. Rejects floats, NaN, Infinity, and out-of-range values without clamping.
 */
const NormalizedCoordSchema = z
  .number()
  .refine((v) => Number.isFinite(v), { message: 'Coordinate must be finite' })
  .refine((v) => Number.isInteger(v), { message: 'Coordinate must be an integer' })
  .refine((v) => v >= ACTION_BOUNDS.coordMin && v <= ACTION_BOUNDS.coordMax, {
    message: `Coordinate must be in [${ACTION_BOUNDS.coordMin}, ${ACTION_BOUNDS.coordMax}]`
  });

const BoundedScrollDeltaSchema = z
  .number()
  .int()
  .min(ACTION_BOUNDS.scrollMin)
  .max(ACTION_BOUNDS.scrollMax);

const AllowedKeySchema = z
  .string()
  .min(1)
  .transform((val, ctx) => {
    const normalized = normalizeKeyName(val);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Key "${val}" is not in the allowlist`
      });
      return z.NEVER;
    }
    return normalized;
  });

export const ClickActionSchema = z
  .object({
    type: z.literal('click'),
    x: NormalizedCoordSchema,
    y: NormalizedCoordSchema
  })
  .strict();

export const DoubleClickActionSchema = z
  .object({
    type: z.literal('double_click'),
    x: NormalizedCoordSchema,
    y: NormalizedCoordSchema
  })
  .strict();

export const RightClickActionSchema = z
  .object({
    type: z.literal('right_click'),
    x: NormalizedCoordSchema,
    y: NormalizedCoordSchema
  })
  .strict();

export const MoveActionSchema = z
  .object({
    type: z.literal('move'),
    x: NormalizedCoordSchema,
    y: NormalizedCoordSchema
  })
  .strict();

export const DragActionSchema = z
  .object({
    type: z.literal('drag'),
    fromX: NormalizedCoordSchema,
    fromY: NormalizedCoordSchema,
    toX: NormalizedCoordSchema,
    toY: NormalizedCoordSchema,
    durationMs: z
      .number()
      .int()
      .min(ACTION_BOUNDS.dragDurationMinMs)
      .max(ACTION_BOUNDS.dragDurationMaxMs)
      .default(ACTION_BOUNDS.dragDurationDefaultMs)
  })
  .strict();

export const ScrollActionSchema = z
  .object({
    type: z.literal('scroll'),
    dx: BoundedScrollDeltaSchema,
    dy: BoundedScrollDeltaSchema,
    x: NormalizedCoordSchema.optional(),
    y: NormalizedCoordSchema.optional()
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.dx === 0 && val.dy === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Scroll action requires non-zero dx or dy'
      });
    }
    if ((val.x === undefined) !== (val.y === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Scroll optional coordinates must specify both x and y'
      });
    }
  });

export const TypeActionSchema = z
  .object({
    type: z.literal('type'),
    text: z
      .string()
      .min(1, 'Type text must not be empty')
      .max(ACTION_BOUNDS.typeMaxLength, `Type text must be at most ${ACTION_BOUNDS.typeMaxLength} characters`)
      .refine((s) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s), {
        message: 'Type text contains disallowed ASCII control characters'
      })
  })
  .strict();

export const PressActionSchema = z
  .object({
    type: z.literal('press'),
    keys: z.array(AllowedKeySchema).min(1).max(ACTION_BOUNDS.pressMaxKeys)
  })
  .strict()
  .superRefine((val, ctx) => {
    const unique = new Set(val.keys);
    if (unique.size !== val.keys.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Press chord must not contain duplicate keys'
      });
      return;
    }

    if (isEmergencyShortcutChord(val.keys)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Emergency stop shortcut (Ctrl+Shift+F12) is forbidden in press actions'
      });
      return;
    }

    const nonModifiers = val.keys.filter((k) => !isModifierKey(k));
    if (nonModifiers.length > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Press must be a single chord with at most one non-modifier key; received: ${nonModifiers.join(', ')}`
      });
    }
  });

export const WaitActionSchema = z
  .object({
    type: z.literal('wait'),
    ms: z.number().int().min(ACTION_BOUNDS.waitMinMs).max(ACTION_BOUNDS.waitMaxMs)
  })
  .strict();

export const AskUserActionSchema = z
  .object({
    type: z.literal('ask_user'),
    message: z.string().trim().min(1).max(ACTION_BOUNDS.messageMaxLength)
  })
  .strict();

export const DoneActionSchema = z
  .object({
    type: z.literal('done'),
    message: z.string().trim().min(1).max(ACTION_BOUNDS.messageMaxLength)
  })
  .strict();

export const AgentActionSchema = z.discriminatedUnion('type', [
  ClickActionSchema,
  DoubleClickActionSchema,
  RightClickActionSchema,
  MoveActionSchema,
  DragActionSchema,
  ScrollActionSchema,
  TypeActionSchema,
  PressActionSchema,
  WaitActionSchema,
  AskUserActionSchema,
  DoneActionSchema
]);

export type AgentAction = z.output<typeof AgentActionSchema>;
export type AgentActionInput = z.input<typeof AgentActionSchema>;
export type ActionType = AgentAction['type'];

export type ActionValidationResult =
  | { ok: true; action: AgentAction }
  | { ok: false; error: string };

/**
 * Validates an untrusted object or JSON string against the strict single-action protocol.
 */
export function parseAgentAction(input: unknown): ActionValidationResult {
  let candidate: unknown = input;
  if (typeof input === 'string') {
    try {
      candidate = JSON.parse(input);
    } catch (err) {
      return {
        ok: false,
        error: `Invalid action JSON: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  const parsed = AgentActionSchema.safeParse(candidate);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => {
        const pathStr = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${pathStr}${issue.message}`;
      })
      .join('; ');
    return { ok: false, error: `Action validation failed: ${details}` };
  }

  return { ok: true, action: parsed.data };
}

/**
 * Checks whether a string contains characters outside printable single-line ASCII
 * (e.g., accented Vietnamese, CJK, emoji, symbols) where Windows keyboard layout typing may fail.
 */
export function hasNonAsciiCharacters(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7e) {
      return true;
    }
  }
  return false;
}
