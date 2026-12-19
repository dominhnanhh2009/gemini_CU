export const EMERGENCY_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+F12';
export const EMERGENCY_SHORTCUT_LABEL = 'Ctrl+Shift+F12';

/**
 * Minimal subset of Electron's `globalShortcut` API for dependency injection & unit testing.
 */
export interface GlobalShortcutApi {
  register(accelerator: string, callback: () => void): boolean;
  isRegistered(accelerator: string): boolean;
  unregister(accelerator: string): void;
}

export interface HotkeyRegistrationResult {
  registered: boolean;
  accelerator: string;
  label: string;
  error?: string;
}

/**
 * Manages global Ctrl+Shift+F12 emergency stop registration.
 * Fails closed: Start must be disabled whenever `isRegistered()` is false.
 */
export class EmergencyHotkeyManager {
  private readonly api: GlobalShortcutApi;
  private readonly accelerator: string;
  private registered = false;
  private lastError: string | undefined;

  constructor(api: GlobalShortcutApi, accelerator = EMERGENCY_SHORTCUT_ACCELERATOR) {
    this.api = api;
    this.accelerator = accelerator;
  }

  public getAccelerator(): string {
    return this.accelerator;
  }

  public getLabel(): string {
    return EMERGENCY_SHORTCUT_LABEL;
  }

  public getLastError(): string | undefined {
    return this.lastError;
  }

  /**
   * Registers the global emergency shortcut and verifies registration succeeded.
   */
  public register(onTrigger: () => void): HotkeyRegistrationResult {
    this.lastError = undefined;
    try {
      const ok = this.api.register(this.accelerator, onTrigger);
      const verified = ok && this.api.isRegistered(this.accelerator);
      this.registered = verified;
      if (!verified) {
        this.lastError = `Failed to register global emergency shortcut ${EMERGENCY_SHORTCUT_LABEL} (may already be claimed by another application).`;
      }
    } catch (err) {
      this.registered = false;
      this.lastError = `Error registering global shortcut ${EMERGENCY_SHORTCUT_LABEL}: ${err instanceof Error ? err.message : String(err)}`;
    }

    return {
      registered: this.registered,
      accelerator: this.accelerator,
      label: EMERGENCY_SHORTCUT_LABEL,
      error: this.lastError
    };
  }

  /**
   * Checks both cached state and live OS registration status.
   */
  public verifyStillRegistered(): boolean {
    if (!this.registered) return false;
    try {
      const live = this.api.isRegistered(this.accelerator);
      if (!live) {
        this.registered = false;
        this.lastError = `Global emergency shortcut ${EMERGENCY_SHORTCUT_LABEL} is no longer registered.`;
      }
      return live;
    } catch (err) {
      this.registered = false;
      this.lastError = `Failed to verify shortcut ${EMERGENCY_SHORTCUT_LABEL}: ${err instanceof Error ? err.message : String(err)}`;
      return false;
    }
  }

  public isRegistered(): boolean {
    return this.registered;
  }

  public unregister(): void {
    try {
      this.api.unregister(this.accelerator);
    } catch {
      // Best-effort cleanup on exit
    } finally {
      this.registered = false;
    }
  }
}
