import { z } from 'zod';
import type { ActivityEvent, AgentSnapshot, StepPreviewEvent } from '../agent/controller.js';
import type { ConfirmationLevel } from '../agent/safety.js';
import type { MonitorInfo, Point2D } from '../desktop/monitors.js';

export const IPC_CHANNELS = {
  getInit: 'cu:get-init',
  refreshModels: 'cu:refresh-models',
  refreshMonitors: 'cu:refresh-monitors',
  start: 'cu:start',
  pause: 'cu:pause',
  resume: 'cu:resume',
  stop: 'cu:stop',
  confirm: 'cu:confirm',
  setOverlayVisible: 'cu:set-overlay-visible',
  selectMonitor: 'cu:select-monitor',
  moveOverlay: 'cu:move-overlay',
  // Main -> Renderer push events
  stateChanged: 'cu:state-changed',
  activity: 'cu:activity',
  preview: 'cu:preview',
  monitorsUpdated: 'cu:monitors-updated',
  markerShow: 'cu:marker-show',
  markerClear: 'cu:marker-clear'
} as const;

export const StartSessionPayloadSchema = z
  .object({
    task: z.string().trim().min(1, 'Task instruction is required').max(2000),
    model: z.string().trim().min(1, 'Model selection is required').max(120),
    monitorId: z.string().trim().min(1, 'Monitor selection is required').max(120),
    dryRun: z.boolean().default(false),
    meshEnabled: z.boolean().default(false),
    meshCellSize: z.number().min(5).max(250).default(25),
    maxImageLongEdge: z
      .number()
      .int()
      .refine((v) => v === 0 || (v >= 320 && v <= 4096), {
        message: 'maxImageLongEdge must be 0 (original) or between 320 and 4096'
      })
      .default(0),
    historyImageCount: z.number().int().min(0).max(5).default(3),
    requestIntervalMs: z.number().int().min(1000).max(120_000).default(10_000),
    maxSteps: z.number().int().min(1).max(100).default(30),
    maxRuntimeMs: z.number().int().min(10_000).max(3_600_000).default(600_000),
    overlayVisible: z.boolean().default(true),
    minimizeMainOnRun: z.boolean().default(true),
    showTargetMarker: z.boolean().default(true),
    allowClipboardPaste: z.boolean().default(true),
    confirmationLevel: z.enum(['strict', 'balanced', 'off']).default('balanced'),
    saveScreenshots: z.boolean().default(false)
  })
  .strict();

export type StartSessionPayload = z.output<typeof StartSessionPayloadSchema>;

export const ConfirmationResponsePayloadSchema = z
  .object({
    approved: z.boolean(),
    userMessage: z.string().trim().max(500).optional()
  })
  .strict();

export type ConfirmationResponsePayload = z.output<typeof ConfirmationResponsePayloadSchema>;

export const StopRequestPayloadSchema = z
  .object({
    source: z.enum(['main', 'overlay']),
    reason: z.string().trim().max(200).optional()
  })
  .strict();

export type StopRequestPayload = z.output<typeof StopRequestPayloadSchema>;

export const OverlayVisibilityPayloadSchema = z
  .object({
    visible: z.boolean()
  })
  .strict();

export const SelectMonitorPayloadSchema = z
  .object({
    monitorId: z.string().trim().min(1).max(120)
  })
  .strict();

export const OverlayMoveDeltaPayloadSchema = z
  .object({
    dx: z.number().int().min(-2000).max(2000),
    dy: z.number().int().min(-2000).max(2000)
  })
  .strict();

export interface MarkerDrawPayload {
  kind: 'point' | 'drag';
  points: Point2D[];
  label: string;
  durationMs: number;
}

export interface InitPayload {
  appName: string;
  hasApiKey: boolean;
  connectionStatus: 'connected' | 'missing_key' | 'error';
  connectionMessage: string;
  defaultModel: string;
  availableModels: string[];
  monitors: MonitorInfo[];
  selectedMonitorId: string | null;
  hotkeyLabel: string;
  hotkeyRegistered: boolean;
  hotkeyError?: string;
  overlayVisible: boolean;
  snapshot: AgentSnapshot;
  defaults: {
    dryRun: boolean;
    meshEnabled: boolean;
    meshCellSize: number;
    maxImageLongEdge: number;
    historyImageCount: number;
    requestIntervalMs: number;
    maxSteps: number;
    maxRuntimeMs: number;
    overlayVisible: boolean;
    minimizeMainOnRun: boolean;
    showTargetMarker: boolean;
    allowClipboardPaste: boolean;
    confirmationLevel: ConfirmationLevel;
    saveScreenshots: boolean;
  };
}

export interface IpcActionResult {
  ok: boolean;
  error?: string;
  sessionId?: string;
  stopLatencyMs?: number;
}

export type { ActivityEvent, AgentSnapshot, MonitorInfo, StepPreviewEvent };
