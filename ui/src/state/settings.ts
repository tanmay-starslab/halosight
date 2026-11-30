import type { ScaleId, ThemeMode } from '../types';
import { uisfx } from '../utils/uisfx';
import { store } from './store';

export type TooltipDelayMs = 120 | 350 | 650;
export type MathTypographyMode = 'latex' | 'plain';
export type UiDensityMode = 'compact' | 'standard';

export interface StudioSettings {
  // Tooltips & Guidance
  tooltipsEnabled: boolean;
  tooltipDelayMs: TooltipDelayMs;
  tooltipShowShortcuts: boolean;
  tooltipShowPhysics: boolean;
  /** Show the explanatory body text on hover, not just the title. */
  tooltipShowDetails: boolean;
  // Appearance & Accessibility
  theme: ThemeMode;
  colorblindSafe: boolean;
  mathTypography: MathTypographyMode;
  uiDensity: UiDensityMode;
  reducedMotion: boolean;
  // Audio & Feedback
  soundEnabled: boolean;
  // 3D & Performance Defaults
  defaultScale: ScaleId;
  showPerfFooter: boolean;
}

export type SettingsListener = (
  settings: StudioSettings,
  changedKeys: Set<keyof StudioSettings>,
) => void;

export const SETTINGS_STORAGE_KEY = 'cgs_studio_settings_v1';

function detectPrefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

function normalizeDelayMs(v: unknown): TooltipDelayMs {
  if (v === 120 || v === 350 || v === 650) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v <= 200) return 120;
    if (v >= 500) return 650;
  }
  return 350;
}

function isValidScale(v: unknown): v is ScaleId {
  return v === 'ISM' || v === 'CGM' || v === 'ICM' || v === 'IGM';
}

function isValidTheme(v: unknown): v is ThemeMode {
  return v === 'dark' || v === 'light';
}

function isValidMathMode(v: unknown): v is MathTypographyMode {
  return v === 'latex' || v === 'plain';
}

function isValidDensity(v: unknown): v is UiDensityMode {
  return v === 'compact' || v === 'standard';
}

export function getDefaultSettings(): StudioSettings {
  return {
    tooltipsEnabled: true,
    tooltipDelayMs: 350,
    tooltipShowShortcuts: true,
    tooltipShowPhysics: false,
    tooltipShowDetails: false,
    theme: 'dark',
    colorblindSafe: false,
    mathTypography: 'latex',
    uiDensity: 'standard',
    reducedMotion: detectPrefersReducedMotion(),
    soundEnabled: false,
    defaultScale: 'CGM',
    showPerfFooter: true,
  };
}

function readPersistedSettings(): Partial<StudioSettings> {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return {};

    const out: Partial<StudioSettings> = {};
    if (typeof parsed.tooltipsEnabled === 'boolean') out.tooltipsEnabled = parsed.tooltipsEnabled;
    if (parsed.tooltipDelayMs !== undefined) {
      out.tooltipDelayMs = normalizeDelayMs(parsed.tooltipDelayMs);
    }
    if (typeof parsed.tooltipShowShortcuts === 'boolean') {
      out.tooltipShowShortcuts = parsed.tooltipShowShortcuts;
    }
    if (typeof parsed.tooltipShowPhysics === 'boolean') {
      out.tooltipShowPhysics = parsed.tooltipShowPhysics;
    }
    if (typeof parsed.tooltipShowDetails === 'boolean') {
      out.tooltipShowDetails = parsed.tooltipShowDetails;
    }
    if (isValidTheme(parsed.theme)) out.theme = parsed.theme;
    if (typeof parsed.colorblindSafe === 'boolean') out.colorblindSafe = parsed.colorblindSafe;
    if (isValidMathMode(parsed.mathTypography)) out.mathTypography = parsed.mathTypography;
    if (isValidDensity(parsed.uiDensity)) out.uiDensity = parsed.uiDensity;
    if (typeof parsed.reducedMotion === 'boolean') out.reducedMotion = parsed.reducedMotion;
    if (typeof parsed.soundEnabled === 'boolean') out.soundEnabled = parsed.soundEnabled;
    if (isValidScale(parsed.defaultScale)) out.defaultScale = parsed.defaultScale;
    if (typeof parsed.showPerfFooter === 'boolean') out.showPerfFooter = parsed.showPerfFooter;
    return out;
  } catch {
    return {};
  }
}

export class SettingsStore {
  private state: StudioSettings;
  private listeners = new Set<SettingsListener>();
  private syncingStore = false;
  private syncingSound = false;

  constructor() {
    const defaults = getDefaultSettings();
    const persisted = readPersistedSettings();
    const liveStudio = store.get();

    this.state = {
      ...defaults,
      ...persisted,
      // Honor live store/uisfx state on initial boot if settings weren't explicitly persisted
      theme: persisted.theme ?? liveStudio.theme,
      colorblindSafe: persisted.colorblindSafe ?? liveStudio.colorblindSafe,
      soundEnabled: persisted.soundEnabled ?? uisfx.isEnabled(),
    };

    // If persisted settings differ from live store/uisfx (and URL hash didn't dictate otherwise), sync outward
    this.syncExternalStores(
      new Set<keyof StudioSettings>(['theme', 'colorblindSafe', 'soundEnabled']),
    );
    this.applyDomAttributes();
    this.persist();

    // Bidirectional sync from StudioStore -> SettingsStore
    store.subscribe((st, changed) => {
      if (this.syncingStore) return;
      const patch: Partial<StudioSettings> = {};
      if (changed.has('theme') && st.theme !== this.state.theme) {
        patch.theme = st.theme;
      }
      if (changed.has('colorblindSafe') && st.colorblindSafe !== this.state.colorblindSafe) {
        patch.colorblindSafe = st.colorblindSafe;
      }
      if (Object.keys(patch).length > 0) {
        this.applyInternalPatch(patch, { skipStoreSync: true });
      }
    });

    // Bidirectional sync from uisfx -> SettingsStore
    uisfx.subscribe((enabled) => {
      if (this.syncingSound) return;
      if (enabled !== this.state.soundEnabled) {
        this.applyInternalPatch({ soundEnabled: enabled }, { skipSoundSync: true });
      }
    });

    // Cross-tab localStorage sync
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (ev) => {
        if (ev.key !== SETTINGS_STORAGE_KEY || !ev.newValue) return;
        const fresh = readPersistedSettings();
        if (Object.keys(fresh).length > 0) {
          this.update(fresh);
        }
      });
    }
  }

  get(): StudioSettings {
    return this.state;
  }

  subscribe(fn: SettingsListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  update(partial: Partial<StudioSettings>): void {
    const normalized: Partial<StudioSettings> = { ...partial };
    if (normalized.tooltipDelayMs !== undefined) {
      normalized.tooltipDelayMs = normalizeDelayMs(normalized.tooltipDelayMs);
    }
    this.applyInternalPatch(normalized);
  }

  reset(): void {
    const defaults = getDefaultSettings();
    this.applyInternalPatch(defaults);
  }

  private applyInternalPatch(
    partial: Partial<StudioSettings>,
    opts: { skipStoreSync?: boolean; skipSoundSync?: boolean } = {},
  ): void {
    const changed = new Set<keyof StudioSettings>();
    for (const key of Object.keys(partial) as (keyof StudioSettings)[]) {
      const nextVal = partial[key];
      if (nextVal !== undefined && this.state[key] !== nextVal) {
        changed.add(key);
      }
    }
    if (changed.size === 0) return;

    this.state = { ...this.state, ...partial };
    this.applyDomAttributes();
    this.persist();
    this.syncExternalStores(changed, opts);

    for (const fn of this.listeners) {
      try {
        fn(this.state, changed);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private syncExternalStores(
    changed: Set<keyof StudioSettings>,
    opts: { skipStoreSync?: boolean; skipSoundSync?: boolean } = {},
  ): void {
    if (!opts.skipStoreSync) {
      const storePatch: Partial<ReturnType<typeof store.get>> = {};
      if (changed.has('theme') && store.get().theme !== this.state.theme) {
        storePatch.theme = this.state.theme;
      }
      if (
        changed.has('colorblindSafe') &&
        store.get().colorblindSafe !== this.state.colorblindSafe
      ) {
        storePatch.colorblindSafe = this.state.colorblindSafe;
      }
      if (Object.keys(storePatch).length > 0) {
        this.syncingStore = true;
        try {
          store.patch(storePatch);
        } finally {
          this.syncingStore = false;
        }
      }
    }

    if (!opts.skipSoundSync && changed.has('soundEnabled')) {
      if (uisfx.isEnabled() !== this.state.soundEnabled) {
        this.syncingSound = true;
        try {
          uisfx.setEnabled(this.state.soundEnabled);
        } finally {
          this.syncingSound = false;
        }
      }
    }
  }

  private applyDomAttributes(): void {
    if (typeof document === 'undefined') return;
    const s = this.state;
    const apply = (el: HTMLElement | null) => {
      if (!el) return;
      el.dataset.mathMode = s.mathTypography;
      el.dataset.density = s.uiDensity;
      el.dataset.reducedMotion = String(s.reducedMotion);
      el.dataset.tooltipsEnabled = String(s.tooltipsEnabled);
      el.dataset.perfFooter = String(s.showPerfFooter);
    };
    apply(document.documentElement);
    if (document.body) {
      apply(document.body);
    } else {
      window.addEventListener('DOMContentLoaded', () => apply(document.body), { once: true });
    }
  }

  private persist(): void {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // ignore quota / privacy errors
    }
  }

  /** Build the standardized postMessage payload for the 3D iframe. */
  getIframeSyncPayload(): {
    type: 'cgs-settings-sync';
    tooltipsEnabled: boolean;
    tooltipDelayMs: TooltipDelayMs;
    tooltipShowShortcuts: boolean;
    tooltipShowPhysics: boolean;
    reducedMotion: boolean;
    mathTypography: MathTypographyMode;
  } {
    const s = this.state;
    return {
      type: 'cgs-settings-sync',
      tooltipsEnabled: s.tooltipsEnabled,
      tooltipDelayMs: s.tooltipDelayMs,
      tooltipShowShortcuts: s.tooltipShowShortcuts,
      tooltipShowPhysics: s.tooltipShowPhysics,
      reducedMotion: s.reducedMotion,
      mathTypography: s.mathTypography,
    };
  }
}

export const settingsStore = new SettingsStore();
