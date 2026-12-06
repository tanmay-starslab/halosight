import type {
  ColormapId,
  DustLawId,
  EmissionLineId,
  FieldId,
  LayerState,
  RayGeometry,
  RenderMode,
  SpectraControls,
  TransferPresetId,
  TransferState,
} from '../types';
import type { WorkspaceId } from '../state/workspaceRouter';
import { DUST_OPACITY_RANGE, STAR_MU0_RANGE } from './layerSync';

export const VALID_FIELD_IDS: ReadonlySet<string> = new Set<FieldId>([
  'nH',
  'T',
  'Z',
  'Pth',
  'K',
  'EM',
  'tcool',
  'Mach',
  'HI',
  'MgII',
  'CIV',
  'OVI',
  'NeVIII',
  'OVII',
  'OVIII',
]);

export const VALID_COLORMAPS: ReadonlySet<string> = new Set<ColormapId>([
  'inferno',
  'viridis',
  'plasma',
  'magma',
  'cividis',
  'tng_dusk',
  'ice',
  'coolwarm',
  'grayscale',
]);

export const VALID_RENDER_MODES: ReadonlySet<string> = new Set<RenderMode>([
  'absorption',
  'emission',
  'volume',
  'slice',
]);

export const VALID_TRANSFER_PRESETS: ReadonlySet<string> = new Set<TransferPresetId>([
  'ramp',
  'thor',
  'nelson16',
  'iso',
  'clouds',
]);

export const VALID_DUST_LAWS: ReadonlySet<string> = new Set<DustLawId>([
  'skirt',
  'temet',
  'calzetti',
  'cardelli',
  'pei',
]);

export const VALID_BAND_FILTERS: ReadonlySet<string> = new Set<SpectraControls['bandFilter']>([
  'ALL',
  'UV',
  'EUV',
  'X-ray',
]);

export const VALID_UV_LSFS: ReadonlySet<string> = new Set<NonNullable<SpectraControls['uvLsf']>>([
  'cos_g130m_lp4',
  'cos_g160m_lp4',
]);

function clampFinite(val: unknown, min: number, max: number): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return Math.max(min, Math.min(max, val));
}

/**
 * Resolves the expected origin for the hosted 3D viewport iframe.
 * In browser mode (`apiBase === ''`), this matches `hostOrigin` (or `iframeSrc`'s origin).
 * In Tauri desktop mode (`tauri://localhost` / `http://tauri.localhost`), `Viewport3D` loads
 * the iframe from `API_BASE` (e.g. `http://127.0.0.1:8790`), so the expected origin is derived
 * from `apiBase` / `iframeSrc` instead of `window.location.origin`.
 */
export function resolveViewportExpectedOrigin(
  hostOrigin: string,
  iframeSrc?: string | null,
  apiBase?: string,
): string {
  if (apiBase) {
    try {
      const parsed = new URL(apiBase);
      if (parsed.origin && parsed.origin !== 'null') {
        return parsed.origin;
      }
    } catch {
      // fall through to iframeSrc / hostOrigin
    }
  }
  if (iframeSrc) {
    try {
      const parsed =
        hostOrigin && hostOrigin !== 'null'
          ? new URL(iframeSrc, hostOrigin)
          : new URL(iframeSrc);
      if (parsed.origin && parsed.origin !== 'null') {
        return parsed.origin;
      }
    } catch {
      // fall through to hostOrigin
    }
  }
  return hostOrigin;
}

/**
 * Strict origin + source check for `cgs:keydown` postMessage events from the hosted 3D viewport iframe.
 * Requires a mounted iframe whose `contentWindow` strictly matches `ev.source`, and requires exact
 * origin match against the resolved viewport origin (handling Tauri desktop `API_BASE` cross-origin
 * iframes while still rejecting sandboxed `'null'` and untrusted origins).
 */
export function isTrustedViewportKeydownMessage(
  ev: Pick<MessageEvent, 'origin' | 'source'>,
  iframeWindow: Window | null | undefined,
  hostOrigin: string,
  iframeSrc?: string | null,
  apiBase?: string,
): boolean {
  if (!iframeWindow || ev.source !== iframeWindow) {
    return false;
  }
  const expectedOrigin = resolveViewportExpectedOrigin(hostOrigin, iframeSrc, apiBase);
  if (expectedOrigin !== 'null' && ev.origin !== expectedOrigin) {
    return false;
  }
  if (expectedOrigin === 'null' && ev.origin && ev.origin !== 'null') {
    return false;
  }
  return true;
}

/**
 * Origin and source verification for `cgs-ray-selected` window messages handled by `SpectraPane`.
 * Delegates to `isTrustedViewportMessage` when wired by `main.ts`, and otherwise verifies
 * origin + source against the mounted viewport iframe or host origin.
 */
export function isTrustedViewportRayMessage(
  ev: MessageEvent,
  opts?: {
    isTrustedViewportMessage?: (ev: MessageEvent) => boolean;
    documentRef?: Document | null;
    windowRef?: Window | null;
    apiBase?: string;
  },
): boolean {
  if (opts?.isTrustedViewportMessage) {
    return opts.isTrustedViewportMessage(ev);
  }
  const win = opts?.windowRef ?? (typeof window !== 'undefined' ? window : null);
  const doc = opts?.documentRef ?? (typeof document !== 'undefined' ? document : null);
  const iframe = doc?.querySelector?.<HTMLIFrameElement>('.viewport-iframe, iframe[src*="unified3d"]') ?? null;
  const hostOrigin = win?.location ? win.location.origin : '';
  const iframeSrc = iframe?.getAttribute?.('src') ?? iframe?.src;
  const expectedOrigin = resolveViewportExpectedOrigin(hostOrigin, iframeSrc, opts?.apiBase);
  const winMsgCtor =
    (win as (Window & { MessageEvent?: typeof MessageEvent }) | null)?.MessageEvent ??
    (typeof MessageEvent === 'function' ? MessageEvent : undefined);
  const isMsgEvent = typeof winMsgCtor === 'function' && ev instanceof winMsgCtor;
  if (typeof ev.origin === 'string' && ev.origin.length > 0) {
    if (expectedOrigin && expectedOrigin !== 'null') {
      if (ev.origin !== expectedOrigin) return false;
    } else if (ev.origin !== 'null') {
      return false;
    }
  } else if (win && isMsgEvent && expectedOrigin && expectedOrigin !== 'null') {
    return false;
  }
  if (iframe?.contentWindow) {
    if (ev.source !== iframe.contentWindow) return false;
  } else if (win && (ev.source === win || (isMsgEvent && !ev.source))) {
    return false;
  }
  return true;
}

export interface TauriListenerBag {
  disposed: boolean;
  unlisteners: Array<() => void>;
}

/**
 * Safely attaches a Tauri event listener (sync or Promise-returning) with disposal-race
 * protection and unhandled-rejection suppression.
 */
export function bindTauriEventSafe<T = unknown>(
  tauriListen: (event: string, handler: (ev: { payload?: T }) => void) => unknown,
  eventName: string,
  handler: (ev: { payload?: T }) => void,
  bag: TauriListenerBag,
): void {
  if (bag.disposed) return;
  try {
    const res = tauriListen(eventName, handler);
    if (typeof res === 'function') {
      const unsub = res as () => void;
      if (bag.disposed) {
        try {
          unsub();
        } catch {
          // ignore
        }
      } else {
        bag.unlisteners.push(unsub);
      }
    } else if (res && typeof (res as Promise<unknown>).then === 'function') {
      void (res as Promise<unknown>)
        .then((unsub) => {
          if (typeof unsub !== 'function') return;
          if (bag.disposed) {
            try {
              (unsub as () => void)();
            } catch {
              // ignore
            }
          } else {
            bag.unlisteners.push(unsub as () => void);
          }
        })
        .catch(() => {
          // ignore if Tauri event bridge rejects
        });
    }
  } catch {
    // ignore if event bridge unavailable
  }
}

export function disposeTauriListenerBag(bag: TauriListenerBag): void {
  bag.disposed = true;
  const list = bag.unlisteners.splice(0, bag.unlisteners.length);
  for (const unsub of list) {
    try {
      unsub();
    } catch {
      // ignore
    }
  }
}

export interface ResilientAsyncCache<T> {
  get: () => Promise<T>;
  reset: () => void;
}

/**
 * Caches an in-flight/resolved async loader promise while clearing failed attempts
 * on rejection so subsequent calls can retry cleanly after transient chunk errors.
 */
export function createResilientAsyncCache<T>(loader: () => Promise<T>): ResilientAsyncCache<T> {
  let pending: Promise<T> | null = null;
  let resolved: T | null = null;
  let hasResolved = false;

  return {
    get: () => {
      if (hasResolved) return Promise.resolve(resolved as T);
      if (!pending) {
        pending = loader()
          .then((val) => {
            resolved = val;
            hasResolved = true;
            return val;
          })
          .catch((err) => {
            pending = null;
            throw err;
          });
      }
      return pending;
    },
    reset: () => {
      pending = null;
      resolved = null;
      hasResolved = false;
    },
  };
}

export interface PaletteOpenStoreLike {
  get: () => { paletteOpen: boolean };
  patch: (partial: { paletteOpen: boolean }) => void;
  subscribe: (
    fn: (state: { paletteOpen: boolean }, changed: ReadonlySet<string>) => void,
  ) => () => void;
}

/**
 * Subscribe to `paletteOpen` transitions and ensure chunk-load failures reset
 * `paletteOpen: false` without raising unhandled promise rejections.
 */
export function bindPaletteLoaderToStore<T>(
  storeLike: PaletteOpenStoreLike,
  ensurePaletteLoaded: () => Promise<T>,
): () => void {
  return storeLike.subscribe((st, changed) => {
    if (changed.has('paletteOpen') && st.paletteOpen) {
      void ensurePaletteLoaded().catch(() => {
        if (storeLike.get().paletteOpen) {
          storeLike.patch({ paletteOpen: false });
        }
      });
    }
  });
}

/**
 * Safely find a button inside `container` by matching a `dataset` property without
 * interpolating untrusted strings into a CSS attribute selector.
 */
export function findButtonByDataset(
  container: Pick<HTMLElement, 'querySelectorAll'>,
  attrSelector: string,
  datasetKey: string,
  expectedValue: string,
): HTMLButtonElement | null {
  const buttons = container.querySelectorAll<HTMLButtonElement>(attrSelector);
  for (const btn of Array.from(buttons)) {
    if (btn.dataset[datasetKey] === expectedValue) {
      return btn;
    }
  }
  return null;
}

export function sanitizeSpectraControlsImport(raw: unknown): Partial<SpectraControls> {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<SpectraControls> = {};

  const rUV = clampFinite(obj.rUV, 300, 150000);
  if (rUV !== null) out.rUV = rUV;
  const rEUV = clampFinite(obj.rEUV, 300, 150000);
  if (rEUV !== null) out.rEUV = rEUV;
  const rXray = clampFinite(obj.rXray, 300, 150000);
  if (rXray !== null) out.rXray = rXray;
  const snr = clampFinite(obj.snr, 2, 100);
  if (snr !== null) out.snr = Math.round(snr);
  const velWindow = clampFinite(obj.velWindow, 50, 5000);
  if (velWindow !== null) out.velWindow = velWindow;

  if (typeof obj.uvLsf === 'string' && VALID_UV_LSFS.has(obj.uvLsf)) {
    out.uvLsf = obj.uvLsf as NonNullable<SpectraControls['uvLsf']>;
  } else if (obj.uvLsf === undefined || obj.uvLsf === null) {
    if ('uvLsf' in obj) out.uvLsf = undefined;
  }

  if (typeof obj.showIntrinsic === 'boolean') out.showIntrinsic = obj.showIntrinsic;
  if (typeof obj.showNoise === 'boolean') out.showNoise = obj.showNoise;
  if (typeof obj.showVoigtFit === 'boolean') out.showVoigtFit = obj.showVoigtFit;
  if (typeof obj.bandFilter === 'string' && VALID_BAND_FILTERS.has(obj.bandFilter)) {
    out.bandFilter = obj.bandFilter as SpectraControls['bandFilter'];
  }

  return out;
}

export function sanitizeLayersImport(raw: unknown): Partial<LayerState> {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<LayerState> = {};

  if (typeof obj.gas === 'boolean') out.gas = obj.gas;
  if (typeof obj.stars === 'boolean') out.stars = obj.stars;
  const starMix = clampFinite(obj.starMix, 0, 1);
  if (starMix !== null) out.starMix = starMix;
  const starMu0 = clampFinite(obj.starMu0, ...STAR_MU0_RANGE);
  if (starMu0 !== null) out.starMu0 = starMu0;
  if (typeof obj.dust === 'boolean') out.dust = obj.dust;
  if (typeof obj.dustLaw === 'string' && VALID_DUST_LAWS.has(obj.dustLaw)) {
    out.dustLaw = obj.dustLaw as DustLawId;
  }
  const dustOpacity = clampFinite(obj.dustOpacity, ...DUST_OPACITY_RANGE);
  if (dustOpacity !== null) out.dustOpacity = dustOpacity;
  if (typeof obj.virialShell === 'boolean') out.virialShell = obj.virialShell;
  if (typeof obj.sightline === 'boolean') out.sightline = obj.sightline;
  if (typeof obj.boundingBox === 'boolean') out.boundingBox = obj.boundingBox;

  return out;
}

export function sanitizeTransferImport(raw: unknown): Partial<TransferState> {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<TransferState> = {};

  if (typeof obj.preset === 'string' && VALID_TRANSFER_PRESETS.has(obj.preset)) {
    out.preset = obj.preset as TransferPresetId;
  }
  const densityGain = clampFinite(obj.densityGain, 0.2, 4.0);
  if (densityGain !== null) out.densityGain = densityGain;
  const floor = clampFinite(obj.floor, 0.0, 0.6);
  if (floor !== null) out.floor = floor;
  const gamma = clampFinite(obj.gamma, 0.4, 2.5);
  if (gamma !== null) out.gamma = gamma;
  const shade = clampFinite(obj.shade, 0.0, 1.0);
  if (shade !== null) out.shade = shade;
  const gmax = clampFinite(obj.gmax, 0.1, 2.0);
  if (gmax !== null) out.gmax = gmax;
  if (typeof obj.colormap === 'string' && VALID_COLORMAPS.has(obj.colormap)) {
    out.colormap = obj.colormap as ColormapId;
  }
  if (typeof obj.sliceEnabled === 'boolean') out.sliceEnabled = obj.sliceEnabled;
  const slicePos = clampFinite(obj.slicePos, -0.5, 0.5);
  if (slicePos !== null) out.slicePos = slicePos;

  return out;
}

export function sanitizeSessionRenderState(
  session: Record<string, unknown>,
  validEmissionLines: Readonly<Record<string, unknown>>,
): {
  activeField?: FieldId;
  renderMode?: RenderMode;
  activeEmissionLine?: EmissionLineId;
} {
  const out: {
    activeField?: FieldId;
    renderMode?: RenderMode;
    activeEmissionLine?: EmissionLineId;
  } = {};

  if (typeof session.activeField === 'string' && VALID_FIELD_IDS.has(session.activeField)) {
    out.activeField = session.activeField as FieldId;
  }
  if (typeof session.renderMode === 'string' && VALID_RENDER_MODES.has(session.renderMode)) {
    out.renderMode = session.renderMode as RenderMode;
  }
  if (
    typeof session.activeEmissionLine === 'string' &&
    Object.prototype.hasOwnProperty.call(validEmissionLines, session.activeEmissionLine)
  ) {
    out.activeEmissionLine = session.activeEmissionLine as EmissionLineId;
  }

  return out;
}

export function sanitizeProjectBundleRay(
  bundle: unknown,
  halfBoxKpc: number,
): { sightlineEnabled?: boolean; rayPatch: Partial<RayGeometry> } {
  const rayPatch: Partial<RayGeometry> = {};
  if (!bundle || typeof bundle !== 'object') {
    return { rayPatch };
  }
  const b = bundle as Record<string, unknown>;
  const sightline =
    b.sightline && typeof b.sightline === 'object' ? (b.sightline as Record<string, unknown>) : null;
  const viewport =
    b.viewport && typeof b.viewport === 'object' ? (b.viewport as Record<string, unknown>) : null;

  const safeHalfBox = Number.isFinite(halfBoxKpc) && halfBoxKpc > 1e-6 ? halfBoxKpc : 1e-6;
  const sightlineEnabled =
    sightline && typeof sightline.enabled === 'boolean' ? sightline.enabled : undefined;

  if (sightline && typeof sightline.impact_kpc === 'number' && Number.isFinite(sightline.impact_kpc)) {
    rayPatch.impactB = Math.max(0, Math.min(0.95, sightline.impact_kpc / safeHalfBox));
  }
  if (sightline && typeof sightline.angle_deg === 'number' && Number.isFinite(sightline.angle_deg)) {
    rayPatch.azimuthDeg = ((sightline.angle_deg % 360) + 360) % 360;
  } else if (viewport && typeof viewport.azimuth_deg === 'number' && Number.isFinite(viewport.azimuth_deg)) {
    rayPatch.azimuthDeg = ((viewport.azimuth_deg % 360) + 360) % 360;
  }
  if (viewport && typeof viewport.elevation_deg === 'number' && Number.isFinite(viewport.elevation_deg)) {
    rayPatch.inclinationDeg = Math.max(5, Math.min(175, 90 - viewport.elevation_deg));
  }

  return { sightlineEnabled, rayPatch };
}

export function isCgmShortcutWorkspace(ws: WorkspaceId): boolean {
  return ws === 'cgm' || ws === 'spectra';
}

export function shouldAllowKeyInToolkitPopout(key: string): boolean {
  return key === 'Escape';
}

export interface MutationRecordLike {
  type: string;
  target: Node | null;
  addedNodes: ArrayLike<Node>;
  removedNodes: ArrayLike<Node>;
}

/**
 * Returns true only if at least one MutationRecord touches a modal backdrop/dialog
 * or disconnects a currently tracked open modal backdrop.
 */
export function hasModalRelevantMutation(
  records: ReadonlyArray<MutationRecordLike>,
  modalWatchSelector: string,
  trackedBackdrops: ReadonlyArray<HTMLElement>,
): boolean {
  for (const tracked of trackedBackdrops) {
    if (!tracked.isConnected) return true;
  }

  const isRelevantElement = (node: Node | null): boolean => {
    if (!node || node.nodeType !== 1) return false;
    const el = node as HTMLElement;
    if (typeof el.matches === 'function' && el.matches(modalWatchSelector)) {
      return true;
    }
    for (const tracked of trackedBackdrops) {
      if (tracked === el || (typeof el.contains === 'function' && el.contains(tracked))) {
        return true;
      }
    }
    return false;
  };

  const subtreeHasModal = (node: Node | null): boolean => {
    if (isRelevantElement(node)) return true;
    if (!node || node.nodeType !== 1) return false;
    const el = node as HTMLElement;
    return typeof el.querySelector === 'function' && el.querySelector(modalWatchSelector) !== null;
  };

  for (const rec of records) {
    if (rec.type === 'attributes') {
      if (isRelevantElement(rec.target)) return true;
      if (rec.target && rec.target.nodeType === 1) {
        const el = rec.target as HTMLElement;
        const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
        if (
          tag !== 'BODY' &&
          tag !== 'HTML' &&
          typeof el.querySelector === 'function' &&
          el.querySelector('[role="dialog"]') !== null
        ) {
          return true;
        }
      }
    } else if (rec.type === 'childList') {
      if (isRelevantElement(rec.target)) return true;
      for (let i = 0; i < rec.addedNodes.length; i++) {
        if (subtreeHasModal(rec.addedNodes[i])) return true;
      }
      for (let i = 0; i < rec.removedNodes.length; i++) {
        if (subtreeHasModal(rec.removedNodes[i])) return true;
      }
    }
  }
  return false;
}
