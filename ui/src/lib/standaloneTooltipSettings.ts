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

const DEFAULTS: StandaloneTooltipSettings = {
  tooltipsEnabled: true,
  tooltipDelayMs: 350,
  tooltipShowShortcuts: true,
  tooltipShowPhysics: false,
  tooltipShowDetails: false,
  reducedMotion: false,
  mathTypography: 'latex',
};

function readInitialSettings(): StandaloneTooltipSettings {
  const next: StandaloneTooltipSettings = { ...DEFAULTS };
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        applyPatchObject(next, JSON.parse(raw) as Record<string, unknown>);
      }
    } catch {
      // Ignore unavailable or malformed localStorage
    }
  }
  if (typeof location !== 'undefined' && typeof location.search === 'string') {
    try {
      const param = new URLSearchParams(location.search).get('tooltips');
      if (param === '0' || param === 'false') {
        next.tooltipsEnabled = false;
      } else if (param === '1' || param === 'true') {
        next.tooltipsEnabled = true;
      }
    } catch {
      // Ignore malformed search string
    }
  }
  return next;
}

function applyPatchObject(
  target: StandaloneTooltipSettings,
  patch: unknown,
): Set<TooltipSettingKey> {
  const changed = new Set<TooltipSettingKey>();
  if (!patch || typeof patch !== 'object') return changed;
  const p = patch as Record<string, unknown>;

  if (typeof p.tooltipsEnabled === 'boolean' && p.tooltipsEnabled !== target.tooltipsEnabled) {
    target.tooltipsEnabled = p.tooltipsEnabled;
    changed.add('tooltipsEnabled');
  }
  if (
    typeof p.tooltipDelayMs === 'number' &&
    Number.isFinite(p.tooltipDelayMs) &&
    p.tooltipDelayMs >= 0 &&
    p.tooltipDelayMs !== target.tooltipDelayMs
  ) {
    target.tooltipDelayMs = p.tooltipDelayMs;
    changed.add('tooltipDelayMs');
  }
  if (
    typeof p.tooltipShowShortcuts === 'boolean' &&
    p.tooltipShowShortcuts !== target.tooltipShowShortcuts
  ) {
    target.tooltipShowShortcuts = p.tooltipShowShortcuts;
    changed.add('tooltipShowShortcuts');
  }
  if (
    typeof p.tooltipShowPhysics === 'boolean' &&
    p.tooltipShowPhysics !== target.tooltipShowPhysics
  ) {
    target.tooltipShowPhysics = p.tooltipShowPhysics;
    changed.add('tooltipShowPhysics');
  }
  if (
    typeof p.tooltipShowDetails === 'boolean' &&
    p.tooltipShowDetails !== target.tooltipShowDetails
  ) {
    target.tooltipShowDetails = p.tooltipShowDetails;
    changed.add('tooltipShowDetails');
  }
  if (typeof p.reducedMotion === 'boolean' && p.reducedMotion !== target.reducedMotion) {
    target.reducedMotion = p.reducedMotion;
    changed.add('reducedMotion');
  }
  if (
    (p.mathTypography === 'plain' || p.mathTypography === 'latex') &&
    p.mathTypography !== target.mathTypography
  ) {
    target.mathTypography = p.mathTypography;
    changed.add('mathTypography');
  }
  return changed;
}

function syncDomSettingsAttributes(settings: StandaloneTooltipSettings): void {
  if (typeof document === 'undefined') return;
  const apply = (el: HTMLElement | null) => {
    if (!el || !el.dataset) return;
    el.dataset.tooltipsEnabled = String(settings.tooltipsEnabled);
    el.dataset.reducedMotion = String(settings.reducedMotion);
    el.dataset.mathMode = settings.mathTypography;
  };
  apply(document.documentElement);
  apply(document.body);
}

function isAllowedSyncOrigin(origin: string): boolean {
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
}

class StandaloneTooltipSettingsStore {
  private current: StandaloneTooltipSettings = readInitialSettings();
  private listeners = new Set<Listener>();
  private bridgeAttached = false;

  private ensureBridge(): void {
    if (this.bridgeAttached || typeof window === 'undefined') return;
    this.bridgeAttached = true;
    syncDomSettingsAttributes(this.current);
    if (typeof document !== 'undefined' && !document.body && typeof document.addEventListener === 'function') {
      document.addEventListener(
        'DOMContentLoaded',
        () => syncDomSettingsAttributes(this.current),
        { once: true },
      );
    }

    if (typeof window.addEventListener === 'function') {
      window.addEventListener('message', (ev: Event) => {
        const msgEv = ev as MessageEvent;
        if (msgEv.source && msgEv.source !== window.parent && msgEv.source !== window) return;
        if (!isAllowedSyncOrigin(msgEv.origin)) return;
        const msg = msgEv.data;
        if (msg && typeof msg === 'object' && (msg as { type?: unknown }).type === 'cgs-settings-sync') {
          this.update(msg);
        }
      });

      window.addEventListener('storage', (ev: Event) => {
        const storageEv = ev as StorageEvent;
        if (storageEv.key !== STORAGE_KEY || !storageEv.newValue) return;
        try {
          this.update(JSON.parse(storageEv.newValue));
        } catch {
          // Ignore malformed storage payload
        }
      });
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
      listener(snap, changed);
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
