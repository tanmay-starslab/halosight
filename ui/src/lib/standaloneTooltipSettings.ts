export interface StandaloneTooltipSettings {
  tooltipsEnabled: boolean;
  tooltipDelayMs: number;
  tooltipShowShortcuts: boolean;
  tooltipShowPhysics: boolean;
  tooltipShowDetails: boolean;
  reducedMotion: boolean;
  mathTypography: 'latex' | 'plain';
}

export type TooltipSettingKey = keyof StandaloneTooltipSettings;
type Listener = (
  settings: StandaloneTooltipSettings,
  changed: Set<TooltipSettingKey>,
) => void;

const STORAGE_KEY = 'cgs_studio_settings_v1';
const MAX_TOOLTIP_DELAY_MS = 10_000;
const MAX_STORAGE_BYTES = 1_048_576;

const DEFAULTS: Readonly<StandaloneTooltipSettings> = Object.freeze({
  tooltipsEnabled: true,
  tooltipDelayMs: 350,
  tooltipShowShortcuts: true,
  tooltipShowPhysics: false,
  tooltipShowDetails: false,
  reducedMotion: false,
  mathTypography: 'latex',
});

function readOwnProp(obj: Record<string, unknown>, key: string): unknown {
  try {
    return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
  } catch {
    return undefined;
  }
}

function parseSettingsJson(raw: unknown): unknown {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_STORAGE_BYTES) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readInitialSettings(): StandaloneTooltipSettings {
  const next: StandaloneTooltipSettings = { ...DEFAULTS };
  try {
    const storage = typeof localStorage !== 'undefined' ? localStorage : null;
    if (storage && typeof storage.getItem === 'function') {
      const parsed = parseSettingsJson(storage.getItem(STORAGE_KEY));
      if (parsed !== null) {
        applyPatchObject(next, parsed);
      }
    }
  } catch {
    // Ignore unavailable, throwing, or malformed localStorage
  }
  try {
    const search = typeof location !== 'undefined' ? location?.search : undefined;
    if (typeof search === 'string') {
      const param = new URLSearchParams(search).get('tooltips');
      if (param === '0' || param === 'false') {
        next.tooltipsEnabled = false;
      } else if (param === '1' || param === 'true') {
        next.tooltipsEnabled = true;
      }
    }
  } catch {
    // Ignore unavailable or malformed location/search string
  }
  return next;
}

function applyPatchObject(
  target: StandaloneTooltipSettings,
  patch: unknown,
): Set<TooltipSettingKey> {
  const changed = new Set<TooltipSettingKey>();
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return changed;
  const p = patch as Record<string, unknown>;

  const tooltipsEnabled = readOwnProp(p, 'tooltipsEnabled');
  if (typeof tooltipsEnabled === 'boolean' && tooltipsEnabled !== target.tooltipsEnabled) {
    target.tooltipsEnabled = tooltipsEnabled;
    changed.add('tooltipsEnabled');
  }
  const tooltipDelayMs = readOwnProp(p, 'tooltipDelayMs');
  if (
    typeof tooltipDelayMs === 'number' &&
    Number.isFinite(tooltipDelayMs) &&
    tooltipDelayMs >= 0 &&
    tooltipDelayMs <= MAX_TOOLTIP_DELAY_MS &&
    tooltipDelayMs !== target.tooltipDelayMs
  ) {
    target.tooltipDelayMs = tooltipDelayMs;
    changed.add('tooltipDelayMs');
  }
  const tooltipShowShortcuts = readOwnProp(p, 'tooltipShowShortcuts');
  if (
    typeof tooltipShowShortcuts === 'boolean' &&
    tooltipShowShortcuts !== target.tooltipShowShortcuts
  ) {
    target.tooltipShowShortcuts = tooltipShowShortcuts;
    changed.add('tooltipShowShortcuts');
  }
  const tooltipShowPhysics = readOwnProp(p, 'tooltipShowPhysics');
  if (
    typeof tooltipShowPhysics === 'boolean' &&
    tooltipShowPhysics !== target.tooltipShowPhysics
  ) {
    target.tooltipShowPhysics = tooltipShowPhysics;
    changed.add('tooltipShowPhysics');
  }
  const tooltipShowDetails = readOwnProp(p, 'tooltipShowDetails');
  if (
    typeof tooltipShowDetails === 'boolean' &&
    tooltipShowDetails !== target.tooltipShowDetails
  ) {
    target.tooltipShowDetails = tooltipShowDetails;
    changed.add('tooltipShowDetails');
  }
  const reducedMotion = readOwnProp(p, 'reducedMotion');
  if (typeof reducedMotion === 'boolean' && reducedMotion !== target.reducedMotion) {
    target.reducedMotion = reducedMotion;
    changed.add('reducedMotion');
  }
  const mathTypography = readOwnProp(p, 'mathTypography');
  if (
    (mathTypography === 'plain' || mathTypography === 'latex') &&
    mathTypography !== target.mathTypography
  ) {
    target.mathTypography = mathTypography;
    changed.add('mathTypography');
  }
  return changed;
}

function syncDomSettingsAttributes(settings: StandaloneTooltipSettings): void {
  try {
    if (typeof document === 'undefined') return;
    const apply = (el: HTMLElement | null) => {
      if (!el || !el.dataset) return;
      el.dataset.tooltipsEnabled = String(settings.tooltipsEnabled);
      el.dataset.reducedMotion = String(settings.reducedMotion);
      el.dataset.mathMode = settings.mathTypography;
    };
    apply(document.documentElement);
    apply(document.body);
  } catch {
    // Ignore unavailable or throwing document/dataset access
  }
}

function isAllowedSyncOrigin(origin: string): boolean {
  if (typeof origin !== 'string') return false;
  try {
    if (typeof window === 'undefined' || !window.location) return false;
    const expected = window.location.origin;
    const host = window.location.hostname;
    const isLoopback =
      host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    const isTauriParent =
      isLoopback &&
      (origin === 'tauri://localhost' ||
        origin === 'http://tauri.localhost' ||
        origin === 'https://tauri.localhost');
    return expected === 'null' ? origin === 'null' : origin === expected || isTauriParent;
  } catch {
    return false;
  }
}

class StandaloneTooltipSettingsStore {
  private current: StandaloneTooltipSettings = readInitialSettings();
  private listeners = new Set<Listener>();
  private bridgeAttached = false;

  private ensureBridge(): void {
    if (this.bridgeAttached) return;
    let win: Window | undefined;
    try {
      win = typeof window !== 'undefined' ? window : undefined;
    } catch {
      return;
    }
    if (!win) return;
    this.bridgeAttached = true;
    syncDomSettingsAttributes(this.current);
    try {
      if (
        typeof document !== 'undefined' &&
        !document.body &&
        typeof document.addEventListener === 'function'
      ) {
        document.addEventListener(
          'DOMContentLoaded',
          () => syncDomSettingsAttributes(this.current),
          { once: true },
        );
      }
    } catch {
      // Ignore unavailable document listener API
    }

    try {
      if (typeof win.addEventListener === 'function') {
        win.addEventListener('message', (ev: Event) => {
          try {
            const msgEv = ev as MessageEvent;
            if (msgEv.source && msgEv.source !== win.parent && msgEv.source !== win) return;
            if (!isAllowedSyncOrigin(msgEv.origin)) return;
            const msg = msgEv.data;
            if (
              msg &&
              typeof msg === 'object' &&
              !Array.isArray(msg) &&
              readOwnProp(msg as Record<string, unknown>, 'type') === 'cgs-settings-sync'
            ) {
              this.update(msg);
            }
          } catch {
            // Ignore malformed or cross-origin message event
          }
        });

        win.addEventListener('storage', (ev: Event) => {
          try {
            const storageEv = ev as StorageEvent;
            if (storageEv.key !== STORAGE_KEY) return;
            const parsed = parseSettingsJson(storageEv.newValue);
            if (parsed !== null) {
              this.update(parsed);
            }
          } catch {
            // Ignore malformed storage payload
          }
        });
      }
    } catch {
      // Ignore unavailable window listener API
    }
  }

  get(): StandaloneTooltipSettings {
    this.ensureBridge();
    return { ...this.current };
  }

  update(patch: unknown): void {
    this.ensureBridge();
    const changed = applyPatchObject(this.current, patch);
    syncDomSettingsAttributes(this.current);
    if (changed.size === 0) return;
    const snap = { ...this.current };
    for (const listener of this.listeners) {
      try {
        listener(snap, changed);
      } catch {
        // Isolate subscriber errors so remaining listeners still receive updates
      }
    }
  }

  subscribe(listener: Listener): () => void {
    this.ensureBridge();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

// One store per page even when the standalone tooltip bundle is loaded as two module instances,
// so the live controller follows applyStandaloneTooltipSettings from either instance.
const STORE_KEY = Symbol.for('cgs.unifiedTooltip.standaloneSettings');
export const standaloneTooltipSettings = ((globalThis as Record<symbol, unknown>)[STORE_KEY] ??=
  new StandaloneTooltipSettingsStore()) as StandaloneTooltipSettingsStore;
export const settingsStore = standaloneTooltipSettings;

export function applyStandaloneTooltipSettings(patch: unknown): void {
  standaloneTooltipSettings.update(patch);
}
