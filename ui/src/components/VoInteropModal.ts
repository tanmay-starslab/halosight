import { DEFAULT_B_TURB_KMS } from '../data/catalog';
import { API_BASE, unitToKpcFactor } from '../api/client';
import { objectR200cKpc } from '../lib/objectFilter';
import { copyTextToClipboard } from '../lib/kinematics';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { store } from '../state/store';
import { drawnCosLsf, UV_LSF_NAMES } from '../lib/mapSpectraRules';
import type { IonSpectrum } from '../types';
import { formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import { triggerBlobDownload as triggerDownload } from '../lib/exportUtils';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type VoInteropTabId = 'votable' | 'samp' | 'session' | 'bibtex';
export type VoTableKind = 'components' | 'absorber_summary' | 'radial_profiles' | 'catalog';

export interface VoInteropContext {
  serializeSession: () => Record<string, unknown>;
  getActiveSpectra: () => IonSpectrum[];
  getCatalogRows: () => Array<Record<string, string | number>>;
  getShareableUrl: () => string;
  getCloudyModel?: () => string;
}

export interface VoInteropModalOptions {
  getContext: () => VoInteropContext;
  onImportSession: (session: Record<string, unknown>) => Promise<void> | void;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface VotableFieldMeta {
  id: string;
  name: string;
  datatype: string;
  ucd?: string;
  unit?: string;
  description?: string;
}

interface VotableJsonEnvelope {
  kind: string;
  filename: string;
  table_name: string;
  description: string;
  row_count: number;
  field_count: number;
  fields: VotableFieldMeta[];
  xml: string;
}

interface SampPeerInfo {
  client_id: string;
  name: string;
  description?: string;
}

interface SampStatusPayload {
  hub_detected: boolean;
  connected: boolean;
  hub_url?: string;
  profile_version?: string;
  peers: SampPeerInfo[];
  status_message: string;
}

interface SampBroadcastPayload {
  ok: boolean;
  hub_detected: boolean;
  mtype: string;
  staged_url?: string;
  filename?: string;
  hub_url?: string;
  recipients_notified: number;
  status_message: string;
}

interface SessionBundleResponse {
  schema: string;
  schemaVersion: number;
  bundle_version: string;
  cgs_version: string;
  created_at_utc: string;
  sha256_fingerprint: string;
  state: Record<string, unknown>;
}

interface SessionValidationResponse {
  valid: boolean;
  integrity_verified: boolean;
  computed_sha256: string;
  declared_sha256?: string | null;
  warnings: string[];
  errors: string[];
  normalized_bundle?: SessionBundleResponse | null;
}

interface BibtexEntryMeta {
  key: string;
  category: string;
  short_label: string;
  bibcode: string;
  reason: string;
  bibtex: string;
}

interface CitationsPayload {
  entries: BibtexEntryMeta[];
  bibtex: string;
  methods_latex: string;
  software_latex: string;
}

const STYLE_ID = 'cgs-vo-interop-modal-styles';

function sanitizeSlug(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'cgs-session';
}

function ensureVoInteropStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .vo-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 200);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: var(--modal-scrim);
      backdrop-filter: blur(10px);
    }
    .vo-backdrop.open {
      display: flex;
    }
    .vo-card {
      width: min(1040px, 95vw);
      max-height: min(86vh, 780px);
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-modal);
      color: var(--text-primary);
      overflow: hidden;
    }
    .vo-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 13px 18px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-wrap: wrap;
    }
    .vo-title-group {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .vo-title {
      font-size: 14.5px;
      font-weight: 650;
      letter-spacing: -0.01em;
      color: var(--text-primary);
    }
    .vo-subtitle {
      font-size: 11.5px;
      color: var(--text-muted);
    }
    .vo-header-right {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .vo-tabs {
      display: inline-flex;
      padding: 3px;
      border-radius: 8px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      gap: 2px;
    }
    .vo-tab-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 12px;
      font-weight: 560;
      padding: 5px 11px;
      min-height: 28px;
      min-width: 28px;
      border-radius: 6px;
      cursor: pointer;
      transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .vo-tab-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .vo-tab-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .vo-body {
      flex: 1 1 auto;
      overflow-y: auto;
      padding: 16px 18px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .vo-panel {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .vo-panel[hidden] {
      display: none !important;
    }
    .vo-section-card {
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      padding: 13px 15px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .vo-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .vo-section-title {
      font-size: 12.5px;
      font-weight: 640;
      color: var(--text-primary);
    }
    .vo-section-desc {
      font-size: 12px;
      color: var(--text-secondary);
      line-height: 1.45;
    }
    .vo-kind-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 820px) {
      .vo-kind-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @media (max-width: 560px) {
      .vo-kind-grid {
        grid-template-columns: 1fr;
      }
    }
    .vo-kind-btn {
      appearance: none;
      text-align: left;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      color: var(--text-primary);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 3px;
      transition: border-color 140ms ease, background 140ms ease;
    }
    .vo-kind-btn:hover {
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }
    .vo-kind-btn.active {
      border-color: var(--accent-border);
      background: var(--accent-soft);
    }
    .vo-kind-title {
      font-size: 12.5px;
      font-weight: 620;
      color: var(--text-primary);
    }
    .vo-kind-meta {
      font-size: 11px;
      color: var(--text-muted);
    }
    .vo-pill-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .vo-ucd-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 11px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      color: var(--text-secondary);
    }
    .vo-ucd-pill strong {
      color: var(--text-primary);
      font-weight: 600;
    }
    .vo-code-box {
      margin: 0;
      padding: 11px 13px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--canvas-bg);
      color: var(--text-primary);
      font-family: var(--font-mono);
      font-size: 11.2px;
      line-height: 1.48;
      max-height: 230px;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
      user-select: text;
    }
    .vo-samp-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 5px 11px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface);
      color: var(--text-secondary);
    }
    .vo-samp-pill.online {
      border-color: rgba(74, 222, 128, 0.45);
      background: rgba(74, 222, 128, 0.12);
      color: var(--emerald);
    }
    .vo-samp-pill.offline {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .vo-status-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: currentColor;
      flex-shrink: 0;
    }
    .vo-broadcast-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 780px) {
      .vo-broadcast-grid {
        grid-template-columns: 1fr;
      }
    }
    .vo-broadcast-card {
      padding: 12px;
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      display: flex;
      flex-direction: column;
      gap: 8px;
      justify-content: space-between;
    }
    .vo-broadcast-mtype {
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--accent-text);
    }
    .vo-select {
      height: 28px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      padding: 0 8px;
      font-size: 12px;
    }
    .vo-kv-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 760px) {
      .vo-kv-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .vo-kv-cell {
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .vo-kv-label {
      font-size: 10.5px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .vo-kv-val {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .vo-dropzone {
      border: 1.5px dashed var(--border-strong);
      border-radius: 10px;
      padding: 14px;
      background: var(--bg-surface);
      display: flex;
      flex-direction: column;
      gap: 8px;
      transition: border-color 140ms ease, background 140ms ease;
    }
    .vo-dropzone.dragover {
      border-color: var(--gold);
      background: var(--accent-soft);
    }
    .vo-textarea {
      width: 100%;
      min-height: 76px;
      resize: vertical;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--canvas-bg);
      color: var(--text-primary);
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 8px 10px;
      user-select: text;
    }
    .vo-chip-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .vo-toggle-chip {
      appearance: none;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      color: var(--text-secondary);
      border-radius: 999px;
      padding: 4px 10px;
      min-height: 26px;
      font-size: 11.5px;
      cursor: pointer;
      transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    .vo-toggle-chip:hover {
      border-color: var(--border-strong);
      color: var(--text-primary);
    }
    .vo-toggle-chip.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
      font-weight: 600;
    }
    .vo-cite-list {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 7px;
    }
    @media (max-width: 720px) {
      .vo-cite-list {
        grid-template-columns: 1fr;
      }
    }
    .vo-cite-item {
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .vo-cite-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-weight: 620;
      color: var(--text-primary);
    }
    .vo-cite-tag {
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--bg-surface-2);
      color: var(--accent-text);
      border: 1px solid var(--border-hairline);
    }
    .vo-cite-reason {
      font-size: 11px;
      color: var(--text-muted);
    }
    .vo-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 18px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      font-size: 11.5px;
      color: var(--text-muted);
      flex-wrap: wrap;
    }
    .vo-status-msg {
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .vo-status-msg.ok {
      color: var(--emerald);
    }
    .vo-status-msg.warn {
      color: var(--accent-text);
    }
    .vo-hash-badge {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 3px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--canvas-bg);
      color: var(--accent-text);
      user-select: text;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .vo-tab-btn,
      .vo-kind-btn,
      .vo-dropzone,
      .vo-toggle-chip {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

const SURVEY_TOGGLES = [
  { id: 'COS-Halos', label: 'COS-Halos (Tumlinson+13 / Werk+14)' },
  { id: 'CGM2', label: 'CGM\u00B2 (Wilde+21)' },
  { id: 'CUBS', label: 'CUBS (Chen+20)' },
  { id: 'ACCEPT', label: 'ACCEPT ICM (Cavagnolo+09)' },
  { id: 'Planck SZ', label: 'Planck SZ (2013)' },
  { id: 'SPARC', label: 'SPARC BTFR (Lelli+16)' },
] as const;

const MODULE_TOGGLES = [
  { id: 'radial', label: 'Radial Profiles (Voit+15 / Mazzotta+04)' },
  { id: 'voronoi', label: 'Voronoi Ray-Stepping (Nelson+26)' },
  { id: 'radio', label: 'Radio Faraday (Burn 1966)' },
  { id: 'shocks', label: 'Mach Shocks (Kang+07)' },
  { id: 'rps', label: 'Ram Pressure (Gunn & Gott 1972)' },
  { id: 'hih2', label: 'Disk HI/H2 (BR06)' },
  { id: 'morph', label: 'Morphology (Lotz+04)' },
] as const;

export const MAX_VO_SESSION_BYTES = 2 * 1024 * 1024;
export const MAX_VOTABLE_UPLOAD_BYTES = 16 * 1024 * 1024;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteOr(value: unknown, fallback: number): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function normalizeVoTabId(tab: VoInteropTabId | string): Exclude<VoInteropTabId, 'samp'> {
  if (tab === 'session' || tab === 'bibtex') return tab;
  return 'votable';
}

function safeJsonFromResponse(res: Response): Promise<unknown> {
  if (!res || typeof res.json !== 'function') return Promise.resolve(null);
  return res.json().catch(() => null);
}

/** An opened file is the server's own snapshot, not an object it can look up by id. */
function serverObjectId(obj: { id: string; hdf5Path?: string | null }): { object_id?: string } {
  return obj.hdf5Path || obj.id.startsWith('native-') ? {} : { object_id: obj.id };
}

export class VoInteropModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openState = false;
  private destroyed = false;
  private openerEl: HTMLElement | null = null;
  private activeTab: VoInteropTabId = 'votable';
  private votableKind: VoTableKind = 'components';
  private macroOutputPath: string | null = null;
  private lastVotable: VotableJsonEnvelope | null = null;
  private lastSampStatus: SampStatusPayload | null = null;
  private lastSessionBundle: SessionBundleResponse | null = null;
  private lastCitations: CitationsPayload | null = null;

  private activeSurveys = new Set<string>(['COS-Halos']);
  private activeModules = new Set<string>(['radial', 'voronoi']);
  private includeVoInterop = true;
  private abortCtrls = new Map<string, AbortController>();
  private reqSeqs = new Map<string, number>();
  private cleanupFns: Array<() => void> = [];

  private subtitleEl!: HTMLElement;
  private footerStatusEl!: HTMLElement;
  private votMetaEl!: HTMLElement;
  private votUcdRowEl!: HTMLElement;
  private votPreviewEl!: HTMLElement;
  private votParseStatusEl!: HTMLElement;
  private sampPillEl!: HTMLElement;
  private sampPeersEl!: HTMLElement;
  private sampLogEl!: HTMLElement;
  private sampTableKindSel!: HTMLSelectElement;
  private sampMapKindSel!: HTMLSelectElement;
  private sessionKvEl!: HTMLElement;
  private sessionHashEl!: HTMLElement;
  private sessionPreviewEl!: HTMLElement;
  private sessionPasteEl!: HTMLTextAreaElement;
  private sessionValStatusEl!: HTMLElement;
  private bibSurveyRowEl!: HTMLElement;
  private bibModuleRowEl!: HTMLElement;
  private bibListEl!: HTMLElement;
  private bibMethodsEl!: HTMLElement;
  private bibSoftwareEl!: HTMLElement;
  private bibPreEl!: HTMLElement;

  constructor(private opts: VoInteropModalOptions) {
    ensureVoInteropStyles();
    this.el = document.createElement('div');
    this.el.className = 'vo-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.bindEvents();
  }

  isOpen(): boolean {
    return this.openState;
  }

  getActiveTab(): VoInteropTabId {
    return this.activeTab;
  }

  open(tab: VoInteropTabId = 'votable'): void {
    if (this.destroyed) return;
    const wasOpen = this.openState;
    if (!wasOpen) {
      this.openerEl =
        typeof document !== 'undefined' &&
        typeof HTMLElement !== 'undefined' &&
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    }
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        if (!hasOpenModalOverlay(this.el)) this.close();
      },
    })).activate();
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (!wasOpen) {
      this.el.querySelector<HTMLElement>('.vo-card')?.focus({ preventScroll: true });
    }
    uisfx.play('popover-open');
    this.syncDefaultsFromActiveScale();
    this.updateSubtitle();
    this.setTab(tab);
    void this.refreshAll();
  }

  /** Apply recorded macro parameters (kind, output_path, broadcast_samp) and refresh preview. */
  applyMacroParams(params: {
    kind?: string;
    outputPath?: string;
    broadcastSamp?: boolean;
  }): void {
    if (this.destroyed) return;
    if (typeof params.kind === 'string' && params.kind.trim()) {
      const k = params.kind.trim().toLowerCase();
      if (k === 'components' || k === 'absorber_summary' || k === 'radial_profiles' || k === 'catalog') {
        this.votableKind = k;
        this.el.querySelectorAll<HTMLButtonElement>('[data-vot-kind]').forEach((b) => {
          const active = b.dataset.votKind === k;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
      }
    }
    this.macroOutputPath =
      typeof params.outputPath === 'string' && params.outputPath.trim()
        ? params.outputPath.trim()
        : null;
    if (this.openState) {
      void this.fetchVotablePreview();
      if (params.broadcastSamp) {
        this.setFooterStatus(
          `SAMP broadcast queued for ${this.macroOutputPath ?? `${this.votableKind}.vot`}`,
          'ok',
        );
      } else if (this.macroOutputPath) {
        this.setFooterStatus(`VOTable target: ${this.macroOutputPath}`, 'ok');
      }
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.abortAllRequests();
    if (!this.openState) {
      this.openerEl = null;
      return;
    }
    this.openState = false;
    this.el?.classList?.remove('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    const opener = this.openerEl;
    this.openerEl = null;
    if (
      !opts?.silent &&
      opener &&
      typeof document !== 'undefined' &&
      document.contains(opener) &&
      typeof opener.focus === 'function'
    ) {
      opener.focus();
    }
    this.opts?.onClose?.();
  }

  dispose(): void {
    this.destroyed = true;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.openState = false;
    this.openerEl = null;
    this.el?.classList?.remove('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
    this.abortAllRequests();
    this.cleanupListeners();
  }

  private cleanupListeners(): void {
    if (!Array.isArray(this.cleanupFns)) return;
    while (this.cleanupFns.length > 0) {
      const fn = this.cleanupFns.pop();
      try {
        fn?.();
      } catch {
        // Ignore teardown errors during unmount
      }
    }
  }

  private beginFetch(channel: string): { ctrl: AbortController; seq: number } {
    if (!this.abortCtrls) this.abortCtrls = new Map<string, AbortController>();
    if (!this.reqSeqs) this.reqSeqs = new Map<string, number>();
    this.abortCtrls.get(channel)?.abort();
    const ctrl = new AbortController();
    this.abortCtrls.set(channel, ctrl);
    const seq = (this.reqSeqs.get(channel) ?? 0) + 1;
    this.reqSeqs.set(channel, seq);
    return { ctrl, seq };
  }

  private isFetchCurrent(channel: string, ctrl: AbortController, seq: number): boolean {
    if (this.destroyed) return false;
    return !ctrl.signal.aborted && this.reqSeqs?.get(channel) === seq;
  }

  private abortAllRequests(): void {
    if (!this.abortCtrls) return;
    if (!this.reqSeqs) this.reqSeqs = new Map<string, number>();
    for (const [channel, ctrl] of this.abortCtrls) {
      ctrl.abort();
      this.reqSeqs.set(channel, (this.reqSeqs.get(channel) ?? 0) + 1);
    }
    this.abortCtrls.clear();
  }

  private syncDefaultsFromActiveScale(): void {
    const st = store.get();
    const scale = st.activeScale;
    if (scale === 'ICM') {
      this.activeSurveys = new Set(['ACCEPT', 'Planck SZ']);
      this.activeModules = new Set(['radial', 'shocks']);
    } else if (scale === 'ISM') {
      this.activeSurveys = new Set(['SPARC']);
      this.activeModules = new Set(['hih2', 'radio']);
    } else {
      this.activeSurveys = new Set(['COS-Halos']);
      this.activeModules = new Set(['radial', 'voronoi']);
    }
    this.renderCitationChips();
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="vo-card" role="dialog" aria-modal="true" tabindex="-1" aria-labelledby="cgs-vo-modal-title">
        <div class="vo-header">
          <div class="vo-title-group">
            <div id="cgs-vo-modal-title" class="vo-title">Virtual Observatory, Session Bundles &amp; Auto-BibTeX</div>
            <div class="vo-subtitle mono" data-vo-subtitle>IVOA VOTable 1.4, SAMP 1.3 Hub Bridge, Reproducible .cgs.json, ADS Citations</div>
          </div>
          <div class="vo-header-right">
            <div class="vo-tabs" role="tablist" aria-label="VO Interoperability sections">
              <button type="button" id="cgs-vo-tab-votable" class="vo-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="cgs-vo-panel-votable" data-vo-tab="votable" data-cursor="pointer">IVOA VOTable &amp; SAMP Hub</button>
              <button type="button" id="cgs-vo-tab-session" class="vo-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="cgs-vo-panel-session" data-vo-tab="session" data-cursor="pointer">Session Bundle (.cgs.json)</button>
              <button type="button" id="cgs-vo-tab-bibtex" class="vo-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="cgs-vo-panel-bibtex" data-vo-tab="bibtex" data-cursor="pointer">Auto-BibTeX &amp; Methods</button>
            </div>
            <button type="button" class="icon-btn" data-vo-close data-cursor="pointer" aria-label="Close Virtual Observatory" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="vo-body">
          <!-- TAB 1: IVOA VOTable 1.4 & Live SAMP 1.3 Hub Bridge -->
          <section id="cgs-vo-panel-votable" class="vo-panel" role="tabpanel" aria-labelledby="cgs-vo-tab-votable" data-vo-panel="votable">
            <div class="vo-section-card">
              <div class="vo-row">
                <div>
                  <div class="vo-section-title">Local IVOA SAMP 1.3 Hub Bridge (TOPCAT / Aladin / SAOImageDS9)</div>
                  <div class="vo-section-desc">
                    Detects loopback-only <span class="mono">~/.samp</span> lockfiles (127.0.0.1 / localhost) for 1-click XML-RPC broadcast, with offline <span class="mono">.vot</span> download fallback.
                  </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="vo-samp-pill offline" data-samp-pill role="status" aria-live="polite">
                    <span class="vo-status-dot" aria-hidden="true"></span>
                    <span>Checking ~/.samp...</span>
                  </span>
                  <button type="button" class="mini-pill-btn" data-samp-refresh data-cursor="pointer">
                    ${iconSvg('refresh', 12)}
                    <span>Refresh Hub</span>
                  </button>
                </div>
              </div>
              <div class="vo-section-desc" data-samp-peers>${renderSkeletonLines({ label: 'Checking local IVOA SAMP 1.3 hub', widths: [56, 72], compact: true })}</div>

              <div class="vo-broadcast-grid">
                <div class="vo-broadcast-card">
                  <div style="display:flex;flex-direction:column;gap:5px;">
                    <div class="vo-broadcast-mtype">table.load.votable</div>
                    <div class="vo-section-title">Send Table to TOPCAT / Aladin</div>
                    <select class="vo-select" data-samp-table-kind data-cursor="pointer" aria-label="SAMP table dataset">
                      <option value="components">Active Sightline Voigt Components</option>
                      <option value="absorber_summary">Active Absorber Summary</option>
                      <option value="radial_profiles">Radial Thermodynamic Profiles</option>
                      <option value="catalog">Sightline / Atlas Catalog</option>
                    </select>
                  </div>
                  <button type="button" class="primary-btn" style="height:29px;font-size:12px;" data-samp-send="table.load.votable" data-cursor="pointer">
                    Send via SAMP
                  </button>
                </div>

                <div class="vo-broadcast-card">
                  <div style="display:flex;flex-direction:column;gap:5px;">
                    <div class="vo-broadcast-mtype">image.load.fits</div>
                    <div class="vo-section-title">Send 2D FITS to DS9 / Aladin</div>
                    <select class="vo-select" data-samp-map-kind data-cursor="pointer" aria-label="SAMP 2D FITS map">
                      <option value="xray_sb">Soft X-Ray Surface Brightness</option>
                      <option value="compton_y">Thermal SZ Compton-y</option>
                      <option value="frb_dm">FRB Dispersion Measure (DM)</option>
                      <option value="faraday_rm">Faraday Rotation Measure (RM)</option>
                    </select>
                  </div>
                  <button type="button" class="primary-btn" style="height:29px;font-size:12px;" data-samp-send="image.load.fits" data-cursor="pointer">
                    Send 2D FITS
                  </button>
                </div>

                <div class="vo-broadcast-card">
                  <div style="display:flex;flex-direction:column;gap:5px;">
                    <div class="vo-broadcast-mtype">spectrum.load.ssa-generic</div>
                    <div class="vo-section-title">Send 1D Spectrum to SPLAT-VO</div>
                    <div class="vo-section-desc">Stages active sightline 1D absorption spectrum FITS table on loopback HTTP.</div>
                  </div>
                  <button type="button" class="primary-btn" style="height:29px;font-size:12px;" data-samp-send="spectrum.load.ssa-generic" data-cursor="pointer">
                    Send 1D Spectrum
                  </button>
                </div>
              </div>
              <div class="vo-status-msg mono" data-samp-log role="status" aria-live="polite">Ready to broadcast via ~/.samp XML-RPC or download IVOA VOTable 1.4 below.</div>
            </div>

            <div class="vo-section-card">
              <div class="vo-row">
                <div>
                  <div class="vo-section-title">IVOA VOTable 1.4 XML Exporter &amp; Inspector</div>
                  <div class="vo-section-desc">
                    Schema-valid <span class="mono">VOTable 1.4</span> XML with <span class="mono">&lt;COOSYS&gt;</span>, IVOA UCD1+ semantic tags, and VOUnits ready for TOPCAT, Aladin, and Astropy.
                  </div>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="mini-pill-btn" data-vo-copy-xml data-cursor="pointer">Copy XML</button>
                  <button type="button" class="primary-btn" style="height:29px;padding:0 12px;font-size:12px;" data-vo-download-vot data-cursor="pointer">Download .vot</button>
                </div>
              </div>

              <div class="vo-kind-grid">
                <button type="button" class="vo-kind-btn active" aria-pressed="true" data-vot-kind="components" data-cursor="pointer">
                  <span class="vo-kind-title">Voigt Components</span>
                  <span class="vo-kind-meta">${formatMathHtml('log N, b_D, v_0, W_r')}</span>
                </button>
                <button type="button" class="vo-kind-btn" aria-pressed="false" data-vot-kind="absorber_summary" data-cursor="pointer">
                  <span class="vo-kind-title">Absorber Summary</span>
                  <span class="vo-kind-meta">${formatMathHtml('HI..OVII, Delta v_90')}</span>
                </button>
                <button type="button" class="vo-kind-btn" aria-pressed="false" data-vot-kind="radial_profiles" data-cursor="pointer">
                  <span class="vo-kind-title">Radial Profiles</span>
                  <span class="vo-kind-meta">${formatMathHtml('n_e, T_mw, K, t_cool / t_ff')}</span>
                </button>
                <button type="button" class="vo-kind-btn" aria-pressed="false" data-vot-kind="catalog" data-cursor="pointer">
                  <span class="vo-kind-title">Atlas / Catalog</span>
                  <span class="vo-kind-meta">Subhalos &amp; sightlines</span>
                </button>
              </div>

              <div class="vo-row" style="margin-top:2px;">
                <div class="vo-section-title" data-vot-meta>Generating IVOA VOTable 1.4...</div>
                <div style="display:flex;align-items:center;gap:6px;">
                  <input type="file" accept=".vot,.xml,.votable" data-vot-upload-input hidden />
                  <button type="button" class="mini-pill-btn" data-vot-upload-btn data-cursor="pointer">Inspect Local .vot / .xml</button>
                </div>
              </div>
              <div class="vo-pill-row" data-vot-ucds></div>
              <pre class="vo-code-box" data-vot-preview>${renderSkeletonLines({ label: 'Loading IVOA VOTable 1.4 XML', includeTitle: true, widths: [48, 92, 84, 76, 62] })}</pre>
              <div class="vo-status-msg" data-vot-parse-status role="status" aria-live="polite"></div>
            </div>
          </section>

          <!-- TAB 2: Reproducible .cgs.json Session Bundle -->
          <section id="cgs-vo-panel-session" class="vo-panel" role="tabpanel" aria-labelledby="cgs-vo-tab-session" data-vo-panel="session" hidden>
            <div class="vo-section-card">
              <div class="vo-row">
                <div>
                  <div class="vo-section-title">Deterministic .cgs.json Session Bundle (v1.0)</div>
                  <div class="vo-section-desc">
                    Captures scale, simulation object, 3D field, transfer function, layers, sightline geometry, spectrograph R &amp; S/N, and SHA-256 fingerprint.
                  </div>
                </div>
                <span class="vo-hash-badge" data-session-hash>SHA-256: computing...</span>
              </div>

              <div class="vo-kv-grid" data-session-kv><div style="grid-column:1/-1;">${renderSkeletonCardStack({ label: 'Loading session summary metadata', cards: [{ titleWidth: 46, lineWidths: [72], compact: true }, { titleWidth: 42, lineWidths: [68], compact: true }] })}</div></div>

              <div class="vo-row">
                <div style="display:flex;gap:7px;flex-wrap:wrap;">
                  <button type="button" class="primary-btn" style="height:30px;padding:0 13px;font-size:12px;" data-session-export-file data-cursor="pointer">Export .cgs.json</button>
                  <button type="button" class="mini-pill-btn" data-session-copy-json data-cursor="pointer">Copy Bundle JSON</button>
                  <button type="button" class="mini-pill-btn" data-session-copy-link data-cursor="pointer">Copy Shareable State Link</button>
                </div>
              </div>

              <pre class="vo-code-box" style="max-height:150px;" data-session-preview>${renderSkeletonLines({ label: 'Building reproducible session bundle', includeTitle: true, widths: [52, 86, 74, 60] })}</pre>
            </div>

            <div class="vo-dropzone" data-session-dropzone>
              <div class="vo-row">
                <div>
                  <div class="vo-section-title">Restore Session from .cgs.json</div>
                  <div class="vo-section-desc">Drag &amp; drop a .cgs.json file here, browse from disk, or paste JSON below to validate SHA-256 integrity and restore exact studio state.</div>
                </div>
                <div style="display:flex;gap:6px;">
                  <input type="file" accept=".json,.cgs.json,.cgs-session.json" data-session-file-input hidden />
                  <button type="button" class="mini-pill-btn" data-session-browse data-cursor="pointer">Choose .cgs.json</button>
                  <button type="button" class="primary-btn" style="height:29px;padding:0 11px;font-size:12px;" data-session-restore-paste data-cursor="pointer">Validate &amp; Restore</button>
                </div>
              </div>
              <textarea class="vo-textarea" data-session-paste aria-label="Paste .cgs.json session bundle contents" placeholder='Paste .cgs.json bundle contents here...'></textarea>
              <div class="vo-status-msg" data-session-val-status role="status" aria-live="polite"></div>
            </div>
          </section>

          <!-- TAB 4: Auto-BibTeX & AAS Methods -->
          <section id="cgs-vo-panel-bibtex" class="vo-panel" role="tabpanel" aria-labelledby="cgs-vo-tab-bibtex" data-vo-panel="bibtex" hidden>
            <div class="vo-section-card">
              <div class="vo-row">
                <div>
                  <div class="vo-section-title">Context-Aware Active Session Citations</div>
                  <div class="vo-section-desc">
                    Strictly cites only the active simulation suite, CLOUDY ionization tables, observational surveys, and diagnostic modules enabled below.
                  </div>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="mini-pill-btn" data-bib-copy-methods data-cursor="pointer">Copy LaTeX Methods</button>
                  <button type="button" class="mini-pill-btn" data-bib-copy-bib data-cursor="pointer">Copy .bib</button>
                  <button type="button" class="primary-btn" style="height:29px;padding:0 12px;font-size:12px;" data-bib-download data-cursor="pointer">Download cosmic_gas_studio.bib</button>
                </div>
              </div>

              <div style="display:flex;flex-direction:column;gap:6px;">
                <div class="vo-kv-label">Observational Overlays</div>
                <div class="vo-chip-row" data-bib-survey-chips></div>
                <div class="vo-kv-label" style="margin-top:4px;">Active Diagnostic Models &amp; Standards</div>
                <div class="vo-chip-row" data-bib-module-chips></div>
              </div>
            </div>

            <div class="vo-section-card">
              <div class="vo-section-title">Matched Verified ADS References</div>
              <div class="vo-cite-list" data-bib-list><div style="grid-column:1/-1;">${renderSkeletonCardStack({ label: 'Loading verified ADS references', cards: [{ titleWidth: 54, lineWidths: [82], compact: true }, { titleWidth: 46, lineWidths: [74], compact: true }] })}</div></div>
            </div>

            <div class="vo-section-card">
              <div class="vo-section-title">Ready-to-Paste AAS LaTeX Methods Paragraph &amp; \software{}</div>
              <pre class="vo-code-box" style="max-height:130px;" data-bib-methods>${renderSkeletonLines({ label: 'Generating AAS LaTeX methods paragraph', widths: [88, 94, 72], compact: true })}</pre>
              <pre class="vo-code-box" style="max-height:54px;" data-bib-software></pre>
            </div>

            <div class="vo-section-card">
              <div class="vo-section-title">BibTeX (cosmic_gas_studio.bib)</div>
              <pre class="vo-code-box" style="max-height:200px;" data-bib-pre>${renderSkeletonLines({ label: 'Generating BibTeX entries', includeTitle: true, widths: [44, 86, 78, 66] })}</pre>
            </div>
          </section>
        </div>

        <div class="vo-footer">
          <span class="vo-status-msg" data-vo-footer-status role="status" aria-live="polite">IVOA VOTable 1.4 / SAMP 1.3 / Reproducible Provenance Engine</span>
          <span class="mono">Loopback-Only SAMP Security, Pure-Rust Core</span>
        </div>
      </div>
    `;

    this.subtitleEl = this.el.querySelector('[data-vo-subtitle]')!;
    this.footerStatusEl = this.el.querySelector('[data-vo-footer-status]')!;
    this.votMetaEl = this.el.querySelector('[data-vot-meta]')!;
    this.votUcdRowEl = this.el.querySelector('[data-vot-ucds]')!;
    this.votPreviewEl = this.el.querySelector('[data-vot-preview]')!;
    this.votParseStatusEl = this.el.querySelector('[data-vot-parse-status]')!;
    this.sampPillEl = this.el.querySelector('[data-samp-pill]')!;
    this.sampPeersEl = this.el.querySelector('[data-samp-peers]')!;
    this.sampLogEl = this.el.querySelector('[data-samp-log]')!;
    this.sampTableKindSel = this.el.querySelector('[data-samp-table-kind]')!;
    this.sampMapKindSel = this.el.querySelector('[data-samp-map-kind]')!;
    this.sessionKvEl = this.el.querySelector('[data-session-kv]')!;
    this.sessionHashEl = this.el.querySelector('[data-session-hash]')!;
    this.sessionPreviewEl = this.el.querySelector('[data-session-preview]')!;
    this.sessionPasteEl = this.el.querySelector('[data-session-paste]')!;
    this.sessionValStatusEl = this.el.querySelector('[data-session-val-status]')!;
    this.bibSurveyRowEl = this.el.querySelector('[data-bib-survey-chips]')!;
    this.bibModuleRowEl = this.el.querySelector('[data-bib-module-chips]')!;
    this.bibListEl = this.el.querySelector('[data-bib-list]')!;
    this.bibMethodsEl = this.el.querySelector('[data-bib-methods]')!;
    this.bibSoftwareEl = this.el.querySelector('[data-bib-software]')!;
    this.bibPreEl = this.el.querySelector('[data-bib-pre]')!;
  }

  private bindEvents(): void {
    this.cleanupFns.push(bindBackdropClickGuard(this.el, () => this.close()));
    this.el.querySelector('[data-vo-close]')?.addEventListener('click', () => this.close());

    this.cleanupFns.push(
      bindRovingTablist(this.el.querySelector<HTMLElement>('.vo-tabs[role="tablist"]')),
    );
    this.el.querySelectorAll<HTMLButtonElement>('[data-vo-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.voTab as VoInteropTabId;
        if (tab) {
          uisfx.play('click');
          this.setTab(tab);
        }
      });
    });

    // VOTable kind switcher
    this.el.querySelectorAll<HTMLButtonElement>('[data-vot-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.votKind as VoTableKind;
        if (!kind) return;
        this.votableKind = kind;
        this.el.querySelectorAll<HTMLButtonElement>('[data-vot-kind]').forEach((b) => {
          const active = b.dataset.votKind === kind;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        uisfx.play('click');
        void this.fetchVotablePreview();
      });
    });

    this.el.querySelector('[data-vo-download-vot]')?.addEventListener('click', () => {
      void this.downloadVotable();
    });
    this.el.querySelector('[data-vo-copy-xml]')?.addEventListener('click', () => {
      void this.copyVotableXml();
    });

    const votFileInput = this.el.querySelector<HTMLInputElement>('[data-vot-upload-input]');
    if (votFileInput) {
      this.el.querySelector('[data-vot-upload-btn]')?.addEventListener('click', () => {
        votFileInput.value = '';
        votFileInput.click();
      });
      votFileInput.addEventListener('change', () => {
        const f = votFileInput.files?.[0];
        if (f) void this.inspectUploadedVotable(f);
      });
    }

    // SAMP actions
    this.el.querySelector('[data-samp-refresh]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.fetchSampStatus();
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-samp-send]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mtype = btn.dataset.sampSend;
        if (mtype) void this.broadcastSamp(mtype);
      });
    });

    // Session Bundle actions
    this.el.querySelector('[data-session-export-file]')?.addEventListener('click', () => {
      void this.downloadSessionBundle();
    });
    this.el.querySelector('[data-session-copy-json]')?.addEventListener('click', () => {
      void this.copySessionJson();
    });
    this.el.querySelector('[data-session-copy-link]')?.addEventListener('click', () => {
      void this.copyShareableStateLink();
    });

    const sessFileInput = this.el.querySelector<HTMLInputElement>('[data-session-file-input]');
    if (sessFileInput) {
      this.el.querySelector('[data-session-browse]')?.addEventListener('click', () => {
        sessFileInput.value = '';
        sessFileInput.click();
      });
      sessFileInput.addEventListener('change', () => {
        const f = sessFileInput.files?.[0];
        if (f) void this.restoreFromFile(f);
      });
    }
    this.el.querySelector('[data-session-restore-paste]')?.addEventListener('click', () => {
      void this.validateAndRestoreJsonText(this.sessionPasteEl?.value ?? '', 'pasted JSON');
    });

    const dropzone = this.el.querySelector<HTMLElement>('[data-session-dropzone]');
    if (dropzone) {
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('dragover');
      });
      dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('dragover');
      });
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('dragover');
        const f = e.dataTransfer?.files?.[0];
        if (f) void this.restoreFromFile(f);
      });
    }

    // Delegated citation chip toggles preserve keyboard focus across updates
    this.bibSurveyRowEl?.addEventListener('click', (e) => {
      const target = e.target as Element | null;
      const btn = target?.closest?.<HTMLButtonElement>('[data-bib-survey]');
      const id = btn?.dataset.bibSurvey;
      if (!btn || !id) return;
      if (this.activeSurveys.has(id)) this.activeSurveys.delete(id);
      else this.activeSurveys.add(id);
      const active = this.activeSurveys.has(id);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      uisfx.play('click');
      void this.fetchCitations();
    });

    this.bibModuleRowEl?.addEventListener('click', (e) => {
      const target = e.target as Element | null;
      const modBtn = target?.closest?.<HTMLButtonElement>('[data-bib-module]');
      if (modBtn?.dataset.bibModule) {
        const id = modBtn.dataset.bibModule;
        if (this.activeModules.has(id)) this.activeModules.delete(id);
        else this.activeModules.add(id);
        const active = this.activeModules.has(id);
        modBtn.classList.toggle('active', active);
        modBtn.setAttribute('aria-pressed', String(active));
        uisfx.play('click');
        void this.fetchCitations();
        return;
      }
      const voBtn = target?.closest?.<HTMLButtonElement>('[data-bib-vo-toggle]');
      if (voBtn) {
        this.includeVoInterop = !this.includeVoInterop;
        voBtn.classList.toggle('active', this.includeVoInterop);
        voBtn.setAttribute('aria-pressed', String(this.includeVoInterop));
        uisfx.play('click');
        void this.fetchCitations();
      }
    });

    // BibTeX actions
    this.el.querySelector('[data-bib-copy-methods]')?.addEventListener('click', () => {
      void this.copyLatexMethods();
    });
    this.el.querySelector('[data-bib-copy-bib]')?.addEventListener('click', () => {
      void this.copyBibtex();
    });
    this.el.querySelector('[data-bib-download]')?.addEventListener('click', () => {
      this.downloadBibtex();
    });
  }

  private setTab(tab: VoInteropTabId): void {
    const resolved = normalizeVoTabId(tab);
    this.activeTab = resolved;
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-vo-tab]')),
      (btn) => btn.dataset.voTab === resolved,
    );
    this.el.querySelectorAll<HTMLElement>('[data-vo-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.voPanel !== resolved;
    });
  }

  private updateSubtitle(): void {
    if (!this.subtitleEl) return;
    const st = store.get();
    const obj = st.activeObject;
    const z = finiteOr(obj?.redshift, 0);
    this.subtitleEl.textContent = `${obj?.name ?? 'Sightline'} (${obj?.suite ?? 'Simulation'}, ${st.activeScale}, z = ${z.toFixed(2)})`;
  }

  private setFooterStatus(msg: string, tone: 'default' | 'ok' | 'warn' = 'default'): void {
    if (!this.footerStatusEl) return;
    this.footerStatusEl.textContent = msg;
    this.footerStatusEl.classList.remove('ok', 'warn');
    if (tone === 'ok') this.footerStatusEl.classList.add('ok');
    if (tone === 'warn') this.footerStatusEl.classList.add('warn');
  }

  private async refreshAll(): Promise<void> {
    if (this.destroyed) return;
    this.renderCitationChips();
    await Promise.all([
      this.fetchVotablePreview(),
      this.fetchSampStatus(),
      this.fetchSessionBundle(),
      this.fetchCitations(),
    ]);
  }

  private buildActiveVoigtPayload(): Array<Record<string, unknown>> {
    const ctx = this.opts.getContext();
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = Math.max(0, finiteOr(unitToKpcFactor(obj.unit), 1));
    const impactB = Math.max(0, finiteOr(st.ray?.impactB, 0));
    const boxSize = Math.max(0, finiteOr(obj?.boxSize, 0));
    const bKpc = Math.max(0, impactB * boxSize * 0.5 * toKpc);
    const sid = store.getSelectedSightlineId() || `${sanitizeSlug(obj?.name ?? 'session')}_b${bKpc.toFixed(0)}kpc`;
    const rawSpectra = ctx.getActiveSpectra();
    const spectra = Array.isArray(rawSpectra) ? rawSpectra : [];
    const rows: Array<Record<string, unknown>> = [];
    for (const sp of spectra) {
      if (!sp) continue;
      const waveA = Math.max(0, finiteOr(sp.wavelengthA, 0));
      const ewMa = finiteOr(sp.ewMilliA, 0.0);
      const logNTotal = finiteOr(sp.logNTotal, 0.0);
      const comps = Array.isArray(sp.components) ? sp.components : [];
      if (comps.length === 0) {
        rows.push({
          sightline_id: sid,
          ion: sp.ionId,
          rest_wavelength_a: waveA,
          component_index: 1,
          v_center_kms: 0.0,
          log_n_cm2: logNTotal,
          b_doppler_kms: 20.0,
          ew_ma: ewMa,
          log_n_total_cm2: logNTotal,
          reduced_chi2: 1.0,
          impact_b_kpc: bKpc,
        });
      } else {
        comps.forEach((c, idx) => {
          const bRaw = finiteOr(c?.bDoppler, 20.0);
          rows.push({
            sightline_id: sid,
            ion: sp.ionId,
            rest_wavelength_a: waveA,
            component_index: idx + 1,
            v_center_kms: finiteOr(c?.vCenter, 0.0),
            log_n_cm2: finiteOr(c?.logN, 0.0),
            b_doppler_kms: bRaw > 0 ? bRaw : 20.0,
            ew_ma: ewMa,
            log_n_total_cm2: logNTotal,
            reduced_chi2: 1.0,
            impact_b_kpc: bKpc,
          });
        });
      }
    }
    return rows;
  }

  private buildActiveAbsorberSummaryPayload(): Array<Record<string, unknown>> {
    const ctx = this.opts.getContext();
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = Math.max(0, finiteOr(unitToKpcFactor(obj.unit), 1));
    const impactB = Math.max(0, finiteOr(st.ray?.impactB, 0));
    const boxSize = Math.max(0, finiteOr(obj?.boxSize, 0));
    const bKpc = Math.max(0, impactB * boxSize * 0.5 * toKpc);
    const sid = store.getSelectedSightlineId() || `${sanitizeSlug(obj?.name ?? 'session')}_b${bKpc.toFixed(0)}kpc`;
    const rawSpectra = ctx.getActiveSpectra();
    const spectra = Array.isArray(rawSpectra) ? rawSpectra : [];
    return spectra.map((sp) => {
      const ew = finiteOr(sp.ewMilliA, 0.0);
      const logN = finiteOr(sp.logNTotal, 0.0);
      const comps = Array.isArray(sp.components) ? sp.components : [];
      let vCent = 0.0;
      let dv90 = 0.0;
      if (comps.length > 0) {
        let vMin = Infinity;
        let vMax = -Infinity;
        let sumV = 0;
        let validCount = 0;
        for (const c of comps) {
          if (!c || !Number.isFinite(c.vCenter) || !Number.isFinite(c.bDoppler)) continue;
          const b = Math.max(0, c.bDoppler);
          sumV += c.vCenter;
          validCount += 1;
          vMin = Math.min(vMin, c.vCenter - 1.645 * b);
          vMax = Math.max(vMax, c.vCenter + 1.645 * b);
        }
        if (validCount > 0 && Number.isFinite(vMin) && Number.isFinite(vMax)) {
          vCent = sumV / validCount;
          dv90 = Math.max(0, vMax - vMin);
        }
      }
      const flag = ew >= 30 ? (logN >= 14.8 ? 'SATURATED' : 'DETECTED') : 'UPPER_LIMIT';
      return {
        sightline_id: sid,
        ion: sp.ionId,
        rest_wavelength_a: Math.max(0, finiteOr(sp.wavelengthA, 0)),
        log_n_total_cm2: logN,
        ew_ma: ew,
        n_components: comps.length,
        v_centroid_kms: vCent,
        delta_v90_kms: dv90,
        impact_b_kpc: bKpc,
        detection_flag: flag,
      };
    });
  }

  private buildVotableRequestBody(kind: VoTableKind, responseFormat: 'json' | 'xml'): Record<string, unknown> {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = Math.max(0, finiteOr(unitToKpcFactor(obj.unit), 1));
    const impactB = Math.max(0, finiteOr(st.ray?.impactB, 0));
    const boxSize = Math.max(0, finiteOr(obj?.boxSize, 0));
    const bKpc = Math.max(0, impactB * boxSize * 0.5 * toKpc);
    const ctx = this.opts.getContext();

    const body: Record<string, unknown> = {
      kind,
      response_format: responseFormat,
      ...serverObjectId(obj),
      object_name: obj.name,
      scale: st.activeScale,
      suite: obj.suite,
      redshift: finiteOr(obj.redshift, 0),
      impact_b_kpc: bKpc,
      resolving_power: Math.max(0, finiteOr(st.spectraControls?.rUV, 0)),
      snr: Math.max(0, finiteOr(st.spectraControls?.snr, 0)),
      b_turb_kms: finiteOr(st.spectraControls?.bTurbKms, DEFAULT_B_TURB_KMS),
    };

    // Rows come from the spectra on screen: name what those were made with, not the current settings.
    const describeShown = (): void => {
      const shown = ctx.getActiveSpectra();
      const same = <T>(values: T[]): T | undefined => (values.every((v) => v === values[0]) ? values[0] : undefined);
      body.b_turb_kms = same(shown.map((s) => s.bTurbKms));
      body.estimator = same(shown.map((s) => s.estimator));
    };

    if (kind === 'components') {
      const comps = this.buildActiveVoigtPayload();
      if (comps.length > 0) {
        body.components = comps;
        describeShown();
      }
    } else if (kind === 'absorber_summary') {
      const summary = this.buildActiveAbsorberSummaryPayload();
      if (summary.length > 0) {
        body.absorber_summary = summary;
        describeShown();
      }
    } else if (kind === 'catalog') {
      const rawRows = ctx.getCatalogRows();
      const rows = Array.isArray(rawRows) ? rawRows : [];
      if (rows.length > 0) body.catalog_rows = rows.slice(0, 500);
    }
    return body;
  }

  private async fetchVotablePreview(): Promise<void> {
    if (this.destroyed) return;
    const { ctrl, seq } = this.beginFetch('votable');
    if (this.votMetaEl) this.votMetaEl.textContent = 'Building IVOA VOTable 1.4 XML...';
    if (!this.lastVotable && this.votPreviewEl) {
      this.votPreviewEl.innerHTML = renderSkeletonLines({
        label: 'Loading IVOA VOTable 1.4 XML',
        includeTitle: true,
        widths: [48, 92, 84, 76, 62],
      });
    }
    try {
      const res = await fetch(`${API_BASE}/api/vo/votable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildVotableRequestBody(this.votableKind, 'json')),
      });
      if (!this.isFetchCurrent('votable', ctrl, seq)) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await safeJsonFromResponse(res);
      if (!this.isFetchCurrent('votable', ctrl, seq)) return;
      if (!isPlainRecord(raw) || typeof raw.xml !== 'string') {
        throw new Error('Malformed VOTable response payload');
      }
      const fields: VotableFieldMeta[] = Array.isArray(raw.fields)
        ? raw.fields.filter((f): f is VotableFieldMeta => isPlainRecord(f) && typeof f.name === 'string')
        : [];
      const data: VotableJsonEnvelope = {
        kind: typeof raw.kind === 'string' ? raw.kind : this.votableKind,
        filename: typeof raw.filename === 'string' ? raw.filename : `${this.votableKind}.vot`,
        table_name: typeof raw.table_name === 'string' ? raw.table_name : 'VOTable',
        description: typeof raw.description === 'string' ? raw.description : '',
        row_count: Math.max(0, finiteOr(raw.row_count, 0)),
        field_count: Math.max(0, finiteOr(raw.field_count, fields.length)),
        fields,
        xml: raw.xml,
      };
      this.lastVotable = data;
      if (this.votMetaEl) {
        this.votMetaEl.textContent = `${data.table_name}, ${data.row_count} rows, ${data.field_count} IVOA fields (${data.filename})`;
      }
      if (this.votUcdRowEl) {
        this.votUcdRowEl.innerHTML = data.fields
          .map((f) => {
            const ucd = typeof f.ucd === 'string' && f.ucd ? ` ${escapeHtml(f.ucd)}` : '';
            const unit = typeof f.unit === 'string' && f.unit ? ` [${escapeHtml(f.unit)}]` : '';
            return `<span class="vo-ucd-pill"><strong>${escapeHtml(f.name)}</strong><span>${ucd}${unit}</span></span>`;
          })
          .join('');
      }
      if (this.votPreviewEl) {
        const preview =
          data.xml.length > 5200
            ? `${data.xml.slice(0, 5200)}\n<!-- ... truncated preview (${data.xml.length} bytes total) ... -->`
            : data.xml;
        this.votPreviewEl.textContent = preview;
      }
    } catch (err) {
      if (!this.isFetchCurrent('votable', ctrl, seq)) return;
      this.lastVotable = null;
      const msg = err instanceof Error ? err.message : String(err);
      if (this.votUcdRowEl) this.votUcdRowEl.innerHTML = '';
      if (this.votMetaEl) this.votMetaEl.textContent = `VOTable generation unavailable (${msg})`;
      if (this.votPreviewEl) this.votPreviewEl.textContent = `Could not contact /api/vo/votable: ${msg}`;
    }
  }

  private async downloadVotable(): Promise<void> {
    if (this.destroyed) return;
    if (!this.lastVotable?.xml || this.lastVotable.kind !== this.votableKind) {
      await this.fetchVotablePreview();
      if (this.destroyed) return;
    }
    if (this.lastVotable?.xml && this.lastVotable.kind === this.votableKind) {
      const outName = this.macroOutputPath || this.lastVotable.filename;
      const blob = new Blob([this.lastVotable.xml], { type: 'application/x-votable+xml;charset=utf-8' });
      triggerDownload(blob, outName);
      uisfx.play('select');
      this.setFooterStatus(`Downloaded IVOA VOTable 1.4 (${outName})`, 'ok');
      this.opts.onNotify?.('Exported IVOA VOTable 1.4', outName);
    }
  }

  private async copyVotableXml(): Promise<void> {
    if (!this.lastVotable?.xml || this.lastVotable.kind !== this.votableKind) {
      this.setFooterStatus('VOTable XML not loaded yet', 'warn');
      return;
    }
    const ok = await copyTextToClipboard(this.lastVotable.xml).catch(() => false);
    this.setFooterStatus(
      ok ? 'Copied IVOA VOTable 1.4 XML to clipboard' : 'Clipboard unavailable — use Download .vot',
      ok ? 'ok' : 'warn',
    );
  }

  private async inspectUploadedVotable(file: File): Promise<void> {
    if (this.destroyed || !file) return;
    if (file.size > MAX_VOTABLE_UPLOAD_BYTES) {
      if (this.votParseStatusEl) {
        this.votParseStatusEl.textContent = `Rejected ${file.name}: exceeds maximum allowed size of ${Math.round(MAX_VOTABLE_UPLOAD_BYTES / (1024 * 1024))} MiB (${file.size} bytes).`;
        this.votParseStatusEl.className = 'vo-status-msg warn';
      }
      return;
    }
    const { ctrl, seq } = this.beginFetch('votable-parse');
    try {
      const xml = await file.text();
      if (!this.isFetchCurrent('votable-parse', ctrl, seq)) return;
      const textBytes = new TextEncoder().encode(xml).byteLength;
      if (textBytes > MAX_VOTABLE_UPLOAD_BYTES) {
        if (this.votParseStatusEl) {
          this.votParseStatusEl.textContent = `Rejected ${file.name}: exceeds maximum allowed size of ${Math.round(MAX_VOTABLE_UPLOAD_BYTES / (1024 * 1024))} MiB (${textBytes} bytes).`;
          this.votParseStatusEl.className = 'vo-status-msg warn';
        }
        return;
      }
      const res = await fetch(`${API_BASE}/api/vo/votable/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ xml, max_preview_rows: 15 }),
      });
      if (!this.isFetchCurrent('votable-parse', ctrl, seq)) return;
      const rawJson = await safeJsonFromResponse(res);
      if (!this.isFetchCurrent('votable-parse', ctrl, seq)) return;
      const json = isPlainRecord(rawJson) ? rawJson : null;
      if (!res.ok || !json || !json.ok) {
        const errText =
          json && typeof json.error === 'string' && json.error ? json.error : `HTTP ${res.status}`;
        if (this.votParseStatusEl) {
          this.votParseStatusEl.textContent = `Parse error: ${errText}`;
          this.votParseStatusEl.className = 'vo-status-msg warn';
        }
        return;
      }
      const fieldCount = Array.isArray(json.fields) ? json.fields.length : 0;
      const tableName = typeof json.table_name === 'string' && json.table_name ? json.table_name : 'Table';
      const rowCount = Math.max(0, finiteOr(json.row_count, 0));
      if (this.votParseStatusEl) {
        this.votParseStatusEl.textContent = `Validated "${file.name}": ${tableName}, ${rowCount} rows, ${fieldCount} fields`;
        this.votParseStatusEl.className = 'vo-status-msg ok';
      }
      this.setFooterStatus(`Parsed uploaded VOTable (${file.name})`, 'ok');
    } catch (err) {
      if (!this.isFetchCurrent('votable-parse', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (this.votParseStatusEl) {
        this.votParseStatusEl.textContent = `Failed to read VOTable: ${msg}`;
        this.votParseStatusEl.className = 'vo-status-msg warn';
      }
    }
  }

  private async fetchSampStatus(): Promise<void> {
    if (this.destroyed) return;
    const { ctrl, seq } = this.beginFetch('samp-status');
    if (!this.lastSampStatus && this.sampPeersEl) {
      this.sampPeersEl.innerHTML = renderSkeletonLines({
        label: 'Checking local IVOA SAMP 1.3 hub',
        widths: [56, 72],
        compact: true,
      });
    }
    try {
      const res = await fetch(`${API_BASE}/api/vo/samp/status`, { signal: ctrl.signal });
      if (!this.isFetchCurrent('samp-status', ctrl, seq)) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await safeJsonFromResponse(res);
      if (!this.isFetchCurrent('samp-status', ctrl, seq)) return;
      if (
        !isPlainRecord(raw) ||
        (typeof raw.hub_detected !== 'boolean' &&
          typeof raw.connected !== 'boolean' &&
          typeof raw.status_message !== 'string' &&
          !Array.isArray(raw.peers))
      ) {
        throw new Error('Malformed SAMP status response');
      }
      const peers: SampPeerInfo[] = Array.isArray(raw.peers)
        ? raw.peers
            .filter((p): p is Record<string, unknown> => isPlainRecord(p))
            .map((p) => ({
              client_id: typeof p.client_id === 'string' ? p.client_id : '',
              name: typeof p.name === 'string' ? p.name : 'Unknown peer',
              description: typeof p.description === 'string' ? p.description : undefined,
            }))
        : [];
      const status: SampStatusPayload = {
        hub_detected: Boolean(raw.hub_detected),
        connected: Boolean(raw.connected),
        hub_url: typeof raw.hub_url === 'string' ? raw.hub_url : undefined,
        profile_version: typeof raw.profile_version === 'string' ? raw.profile_version : undefined,
        peers,
        status_message:
          typeof raw.status_message === 'string' ? raw.status_message : 'SAMP hub status unavailable',
      };
      this.lastSampStatus = status;
      this.renderSampStatus(status);
    } catch (err) {
      if (!this.isFetchCurrent('samp-status', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.renderSampStatus({
        hub_detected: false,
        connected: false,
        peers: [],
        status_message: `SAMP hub status check failed (${msg})`,
      });
    }
  }

  private renderSampStatus(status: SampStatusPayload): void {
    const online = Boolean(status.hub_detected && status.connected);
    if (this.sampPillEl) {
      this.sampPillEl.className = `vo-samp-pill ${online ? 'online' : 'offline'}`;
      this.sampPillEl.setAttribute('role', 'status');
      this.sampPillEl.setAttribute('aria-live', 'polite');
      this.sampPillEl.innerHTML = `<span class="vo-status-dot" aria-hidden="true"></span><span>${escapeHtml(
        online ? 'SAMP 1.3 Hub Connected' : 'SAMP Hub Offline',
      )}</span>`;
    }
    if (!this.sampPeersEl) return;

    if (online) {
      const peers = Array.isArray(status.peers) ? status.peers : [];
      const peerHtml =
        peers.length > 0
          ? peers
              .map(
                (p) =>
                  `<span class="vo-ucd-pill"><strong>${escapeHtml(String(p?.name ?? 'Peer'))}</strong><span>${escapeHtml(String(p?.client_id ?? ''))}</span></span>`,
              )
              .join(' ')
          : '<span>No external VO desktop apps registered yet — open TOPCAT, Aladin, or SAOImageDS9.</span>';
      this.sampPeersEl.innerHTML = `<div style="display:flex;flex-direction:column;gap:6px;">
        <div>Hub endpoint: <span class="mono">${escapeHtml(status.hub_url || 'loopback')}</span> (profile v${escapeHtml(status.profile_version || '1.3')})</div>
        <div class="vo-pill-row">${peerHtml}</div>
      </div>`;
    } else {
      this.sampPeersEl.textContent = status.status_message || 'SAMP hub offline';
    }
  }

  private async broadcastSamp(mtype: string): Promise<void> {
    if (this.destroyed || !mtype.trim()) return;
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = Math.max(0, finiteOr(unitToKpcFactor(obj.unit), 1));
    const impactB = Math.max(0, finiteOr(st.ray?.impactB, 0));
    const boxSize = Math.max(0, finiteOr(obj?.boxSize, 0));
    const bKpc = Math.max(0, impactB * boxSize * 0.5 * toKpc);
    const votKind = (this.sampTableKindSel?.value as VoTableKind) || 'components';
    const mapKind = this.sampMapKindSel?.value || 'xray_sb';

    if (this.sampLogEl) {
      this.sampLogEl.textContent = `Staging payload and calling samp.hub.notifyAll (${mtype})...`;
    }

    const payload: Record<string, unknown> = {
      mtype,
      votable_kind: votKind,
      map_kind: mapKind,
      ...serverObjectId(obj),
      object_name: obj.name,
      scale: st.activeScale,
      suite: obj.suite,
      redshift: finiteOr(obj.redshift, 0),
      impact_b_kpc: bKpc,
      name: `CGS ${obj.name} (${mtype})`,
    };
    if (mtype === 'table.load.votable' && votKind === 'components') {
      const comps = this.buildActiveVoigtPayload();
      if (comps.length > 0) payload.components = comps;
    } else if (mtype === 'table.load.votable' && votKind === 'catalog') {
      const rawRows = this.opts.getContext().getCatalogRows();
      const rows = Array.isArray(rawRows) ? rawRows : [];
      if (rows.length > 0) payload.catalog_rows = rows.slice(0, 500);
    }

    const { ctrl, seq } = this.beginFetch('samp-broadcast');
    try {
      const res = await fetch(`${API_BASE}/api/vo/samp/broadcast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(payload),
      });
      if (!this.isFetchCurrent('samp-broadcast', ctrl, seq)) return;
      const raw = await safeJsonFromResponse(res);
      if (!this.isFetchCurrent('samp-broadcast', ctrl, seq)) return;
      if (!isPlainRecord(raw)) {
        const errMsg = res.ok ? 'Malformed SAMP broadcast response' : `HTTP ${res.status}`;
        if (this.sampLogEl) this.sampLogEl.textContent = `SAMP broadcast failed: ${errMsg}`;
        this.setFooterStatus(`SAMP broadcast error: ${errMsg}`, 'warn');
        return;
      }
      const data: SampBroadcastPayload = {
        ok: Boolean(raw.ok),
        hub_detected: Boolean(raw.hub_detected),
        mtype: typeof raw.mtype === 'string' ? raw.mtype : mtype,
        staged_url: typeof raw.staged_url === 'string' ? raw.staged_url : undefined,
        filename: typeof raw.filename === 'string' ? raw.filename : undefined,
        hub_url: typeof raw.hub_url === 'string' ? raw.hub_url : undefined,
        recipients_notified: Math.max(0, finiteOr(raw.recipients_notified, 0)),
        status_message:
          typeof raw.status_message === 'string'
            ? raw.status_message
            : res.ok
              ? 'Broadcast completed'
              : `HTTP ${res.status}`,
      };
      const lines = [
        `MType: ${data.mtype}`,
        `Status: ${data.status_message}`,
      ];
      if (data.staged_url) lines.push(`Staged Loopback URL: ${data.staged_url}`);
      if (data.hub_url) lines.push(`Hub XML-RPC: ${data.hub_url}`);
      if (this.sampLogEl) this.sampLogEl.textContent = lines.join('\n');

      if (res.ok && data.ok) {
        uisfx.play('select');
        this.setFooterStatus(`SAMP broadcast succeeded (${mtype})`, 'ok');
        this.opts.onNotify?.('Broadcasted to SAMP Hub', data.status_message);
      } else {
        this.setFooterStatus(data.status_message, 'warn');
      }
      if (this.lastSampStatus && this.lastSampStatus.hub_detected !== data.hub_detected) {
        void this.fetchSampStatus();
      }
    } catch (err) {
      if (!this.isFetchCurrent('samp-broadcast', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (this.sampLogEl) this.sampLogEl.textContent = `SAMP broadcast request failed: ${msg}`;
      this.setFooterStatus(`SAMP request error: ${msg}`, 'warn');
    }
  }

  private buildSessionStatePayload(): Record<string, unknown> {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = Math.max(0, finiteOr(unitToKpcFactor(obj.unit), 1));
    const impactB = Math.max(0, finiteOr(st.ray?.impactB, 0));
    const boxSize = Math.max(0, finiteOr(obj?.boxSize, 0));
    const bKpc = Math.max(0, impactB * boxSize * 0.5 * toKpc);
    const r200cKpc = objectR200cKpc(obj);
    const ctx = this.opts.getContext();
    const maybeRaw = ctx.serializeSession();
    const rawSess = isPlainRecord(maybeRaw) ? maybeRaw : {};

    return {
      scale: st.activeScale,
      object_id: obj.id,
      galaxy_label: obj.name,
      suite: obj.suite,
      snapshot_source: obj.hdf5Path || `atlas:${obj.id}`,
      redshift: finiteOr(obj.redshift, 0),
      r200c_kpc: Number.isFinite(r200cKpc) ? Number(r200cKpc.toFixed(2)) : null,
      active_field: st.activeField,
      render_mode: st.renderMode,
      active_emission_line: st.activeEmissionLine,
      theme: st.theme,
      layout_mode: st.layoutMode,
      active_tab: String(rawSess.activeTab ?? 'spectra'),
      camera: {
        projection: 'perspective',
        fov: 45.0,
        azimuth_deg: 38.0,
        elevation_deg: 26.0,
        distance: 1.85,
      },
      sightline: {
        impact_b: impactB,
        b_kpc: Number(bKpc.toFixed(2)),
        azimuth_deg: finiteOr(st.ray?.azimuthDeg, 0),
        inclination_deg: finiteOr(st.ray?.inclinationDeg, 0),
        selected_sightline_id: store.getSelectedSightlineId(),
        custom_ray_active: store.isCustomRayActive(),
      },
      instrument: {
        r_uv: Math.max(0, finiteOr(st.spectraControls?.rUV, 0)),
        r_euv: Math.max(0, finiteOr(st.spectraControls?.rEUV, 0)),
        r_xray: Math.max(0, finiteOr(st.spectraControls?.rXray, 0)),
        snr: Math.max(0, finiteOr(st.spectraControls?.snr, 0)),
        vel_window_kms: Math.max(0, finiteOr(st.spectraControls?.velWindow, 0)),
        b_turb_kms: finiteOr(st.spectraControls?.bTurbKms, DEFAULT_B_TURB_KMS),
        estimator: st.spectraControls?.estimator ?? 'auto',
        cloudy_model: ctx.getCloudyModel?.() || 'c23-fg20',
        show_intrinsic: st.spectraControls.showIntrinsic,
        show_noise: st.spectraControls.showNoise,
        show_voigt_fit: st.spectraControls.showVoigtFit,
      },
      layers: st.layers,
      transfer: st.transfer,
      active_overlays: Array.from(this.activeSurveys),
      active_modules: Array.from(this.activeModules),
      filters: { bandFilter: st.spectraControls.bandFilter },
      favorites: Array.isArray(rawSess.favorites) ? rawSess.favorites : [],
      extra: rawSess,
    };
  }

  private async fetchSessionBundle(): Promise<void> {
    if (this.destroyed) return;
    const payload = this.buildSessionStatePayload();
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = Math.max(0, finiteOr(unitToKpcFactor(obj.unit), 1));
    const impactB = Math.max(0, finiteOr(st.ray?.impactB, 0));
    const boxSize = Math.max(0, finiteOr(obj?.boxSize, 0));
    const bKpc = Math.max(0, impactB * boxSize * 0.5 * toKpc);
    const rUv = Math.max(0, finiteOr(st.spectraControls?.rUV, 0));
    const cos = drawnCosLsf(this.opts.getContext().getActiveSpectra());
    const snr = Math.max(0, finiteOr(st.spectraControls?.snr, 0));
    const z = finiteOr(obj?.redshift, 0);

    if (this.sessionKvEl) {
      this.sessionKvEl.innerHTML = [
        ['Object', obj.name],
        ['Suite / Scale', `${obj.suite} (${st.activeScale})`],
        ['3D Field', `${st.activeField} (${st.renderMode})`],
        ['Sightline', `b = ${bKpc.toFixed(1)} kpc`],
        ['Spectrograph', `${cos ? UV_LSF_NAMES[cos] : `R = ${rUv.toLocaleString()}`} / SNR ${snr}`],
        ['Transfer', `${st.transfer.preset} / ${st.transfer.colormap}`],
        ['Redshift', `z = ${z.toFixed(3)}`],
        ['Theme / Layout', `${st.theme} / ${st.layoutMode}`],
      ]
        .map(
          ([k, v]) => `<div class="vo-kv-cell">
            <span class="vo-kv-label">${escapeHtml(k)}</span>
            <span class="vo-kv-val mono">${escapeHtml(v)}</span>
          </div>`,
        )
        .join('');
    }

    const { ctrl, seq } = this.beginFetch('session-export');
    if (!this.lastSessionBundle && this.sessionPreviewEl) {
      this.sessionPreviewEl.innerHTML = renderSkeletonLines({
        label: 'Building reproducible session bundle',
        includeTitle: true,
        widths: [52, 86, 74, 60],
      });
    }
    try {
      const res = await fetch(`${API_BASE}/api/vo/session/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(payload),
      });
      if (!this.isFetchCurrent('session-export', ctrl, seq)) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await safeJsonFromResponse(res);
      if (!this.isFetchCurrent('session-export', ctrl, seq)) return;
      if (!isPlainRecord(raw) || typeof raw.sha256_fingerprint !== 'string') {
        throw new Error('Malformed session bundle response');
      }
      const bundle = raw as unknown as SessionBundleResponse;
      this.lastSessionBundle = bundle;
      if (this.sessionHashEl) {
        this.sessionHashEl.textContent = `SHA-256: ${bundle.sha256_fingerprint.slice(0, 16)}...`;
        this.sessionHashEl.dataset.tooltip = bundle.sha256_fingerprint;
      }
      if (this.sessionPreviewEl) {
        this.sessionPreviewEl.textContent = JSON.stringify(bundle, null, 2);
      }
    } catch (err) {
      if (!this.isFetchCurrent('session-export', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (this.sessionHashEl) {
        this.sessionHashEl.textContent = 'SHA-256: offline fallback';
        this.sessionHashEl.removeAttribute('data-tooltip');
      }
      if (this.sessionPreviewEl) {
        this.sessionPreviewEl.textContent = JSON.stringify(
          { schema: 'cgs-session-bundle', schemaVersion: 1, state: payload },
          null,
          2,
        );
      }
      this.setFooterStatus(`Session bundle export fallback (${msg})`, 'warn');
    }
  }

  private async downloadSessionBundle(): Promise<void> {
    if (this.destroyed) return;
    if (!this.lastSessionBundle) {
      await this.fetchSessionBundle();
      if (this.destroyed) return;
    }
    const obj = store.get().activeObject;
    const filename = `halosight-session-${sanitizeSlug(obj.name)}.cgs.json`;
    const text = this.lastSessionBundle
      ? JSON.stringify(this.lastSessionBundle, null, 2)
      : this.sessionPreviewEl?.textContent || '{}';
    triggerDownload(new Blob([`${text}\n`], { type: 'application/json;charset=utf-8' }), filename);
    uisfx.play('select');
    this.setFooterStatus(`Saved reproducible session bundle (${filename})`, 'ok');
    this.opts.onNotify?.('Exported .cgs.json Session Bundle', filename);
  }

  private async copySessionJson(): Promise<void> {
    const text = this.lastSessionBundle
      ? JSON.stringify(this.lastSessionBundle, null, 2)
      : this.sessionPreviewEl?.textContent || '';
    if (!text) {
      this.setFooterStatus('Session bundle not ready yet', 'warn');
      return;
    }
    const ok = await copyTextToClipboard(text).catch(() => false);
    this.setFooterStatus(
      ok ? 'Copied .cgs.json session bundle to clipboard' : 'Clipboard unavailable',
      ok ? 'ok' : 'warn',
    );
  }

  private async copyShareableStateLink(): Promise<void> {
    const url = this.opts.getContext().getShareableUrl();
    const ok = await copyTextToClipboard(url).catch(() => false);
    uisfx.play(ok ? 'select' : 'click');
    this.setFooterStatus(
      ok ? `Copied shareable workspace link (${url})` : 'Clipboard unavailable',
      ok ? 'ok' : 'warn',
    );
  }

  private async restoreFromFile(file: File): Promise<void> {
    if (this.destroyed || !file) return;
    if (file.size > MAX_VO_SESSION_BYTES) {
      if (this.sessionValStatusEl) {
        this.sessionValStatusEl.textContent = `Rejected ${file.name}: exceeds maximum allowed size of ${Math.round(MAX_VO_SESSION_BYTES / (1024 * 1024))} MiB (${file.size} bytes).`;
        this.sessionValStatusEl.className = 'vo-status-msg warn';
      }
      return;
    }
    try {
      const text = await file.text();
      if (this.destroyed) return;
      const textBytes = new TextEncoder().encode(text).byteLength;
      if (textBytes > MAX_VO_SESSION_BYTES) {
        if (this.sessionValStatusEl) {
          this.sessionValStatusEl.textContent = `Rejected ${file.name}: exceeds maximum allowed size of ${Math.round(MAX_VO_SESSION_BYTES / (1024 * 1024))} MiB (${textBytes} bytes).`;
          this.sessionValStatusEl.className = 'vo-status-msg warn';
        }
        return;
      }
      if (this.sessionPasteEl) this.sessionPasteEl.value = text;
      await this.validateAndRestoreJsonText(text, file.name);
    } catch (err) {
      if (this.destroyed) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (this.sessionValStatusEl) {
        this.sessionValStatusEl.textContent = `Could not read ${file.name}: ${msg}`;
        this.sessionValStatusEl.className = 'vo-status-msg warn';
      }
    }
  }

  private async validateAndRestoreJsonText(rawText: string, sourceLabel: string): Promise<void> {
    if (this.destroyed) return;
    const trimmed = rawText.trim();
    if (!trimmed) {
      if (this.sessionValStatusEl) {
        this.sessionValStatusEl.textContent = 'Paste or drop a .cgs.json file first.';
        this.sessionValStatusEl.className = 'vo-status-msg warn';
      }
      return;
    }
    const byteLength = new TextEncoder().encode(trimmed).byteLength;
    if (byteLength > MAX_VO_SESSION_BYTES) {
      if (this.sessionValStatusEl) {
        this.sessionValStatusEl.textContent = `Rejected ${sourceLabel}: exceeds maximum allowed size of ${Math.round(MAX_VO_SESSION_BYTES / (1024 * 1024))} MiB (${byteLength} bytes).`;
        this.sessionValStatusEl.className = 'vo-status-msg warn';
      }
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      if (this.sessionValStatusEl) {
        this.sessionValStatusEl.textContent = `Invalid JSON in ${sourceLabel}.`;
        this.sessionValStatusEl.className = 'vo-status-msg warn';
      }
      return;
    }

    const { ctrl, seq } = this.beginFetch('session-validate');
    try {
      const res = await fetch(`${API_BASE}/api/vo/session/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(parsed),
      });
      if (!this.isFetchCurrent('session-validate', ctrl, seq)) return;
      const rawReport = await safeJsonFromResponse(res);
      if (!this.isFetchCurrent('session-validate', ctrl, seq)) return;
      if (!res.ok || !isPlainRecord(rawReport)) {
        const errText =
          isPlainRecord(rawReport) && Array.isArray(rawReport.errors) && rawReport.errors.length > 0
            ? rawReport.errors.map(String).join('; ')
            : `HTTP ${res.status}`;
        if (this.sessionValStatusEl) {
          this.sessionValStatusEl.textContent = `Validation failed: ${errText}`;
          this.sessionValStatusEl.className = 'vo-status-msg warn';
        }
        return;
      }
      const report = rawReport as unknown as SessionValidationResponse;
      const errors = Array.isArray(report.errors) ? report.errors.map(String) : [];
      const warnings = Array.isArray(report.warnings) ? report.warnings.map(String) : [];
      const normBundle = isPlainRecord(report.normalized_bundle) ? report.normalized_bundle : null;
      const normState = normBundle && isPlainRecord(normBundle.state) ? normBundle.state : null;
      if (!report.valid || !normState) {
        if (this.sessionValStatusEl) {
          this.sessionValStatusEl.textContent = `Validation failed: ${errors.join('; ') || 'Invalid bundle'}`;
          this.sessionValStatusEl.className = 'vo-status-msg warn';
        }
        return;
      }

      const flatRestore = this.normalizeBundleToFlatSession(normState);
      await this.opts.onImportSession(flatRestore);
      if (!this.isFetchCurrent('session-validate', ctrl, seq)) return;
      uisfx.play('select');
      const computedSha = typeof report.computed_sha256 === 'string' ? report.computed_sha256 : '';
      const integrityTag =
        report.integrity_verified && computedSha
          ? `SHA-256 verified (${computedSha.slice(0, 12)})`
          : warnings[0] || 'Restored without signature match';
      if (this.sessionValStatusEl) {
        this.sessionValStatusEl.textContent = `Restored ${sourceLabel}, ${integrityTag}`;
        this.sessionValStatusEl.className = 'vo-status-msg ok';
      }
      this.setFooterStatus(`Restored session from ${sourceLabel}`, 'ok');
      this.updateSubtitle();
      void this.fetchSessionBundle();
    } catch (err) {
      if (!this.isFetchCurrent('session-validate', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (this.sessionValStatusEl) {
        this.sessionValStatusEl.textContent = `Validation error: ${msg}`;
        this.sessionValStatusEl.className = 'vo-status-msg warn';
      }
    }
  }

  private normalizeBundleToFlatSession(stateObj: Record<string, unknown>): Record<string, unknown> {
    const extra =
      stateObj.extra && typeof stateObj.extra === 'object' && !Array.isArray(stateObj.extra)
        ? (stateObj.extra as Record<string, unknown>)
        : {};
    const sightline =
      stateObj.sightline && typeof stateObj.sightline === 'object'
        ? (stateObj.sightline as Record<string, unknown>)
        : {};
    const inst =
      stateObj.instrument && typeof stateObj.instrument === 'object'
        ? (stateObj.instrument as Record<string, unknown>)
        : {};

    return {
      ...extra,
      schema: 'cgs-session',
      schemaVersion: 1,
      scale: stateObj.scale,
      objectId: stateObj.object_id,
      galaxyLabel: stateObj.galaxy_label,
      suite: stateObj.suite,
      theme: stateObj.theme,
      layoutMode: stateObj.layout_mode,
      activeTab: stateObj.active_tab,
      activeField: stateObj.active_field,
      renderMode: stateObj.render_mode,
      activeEmissionLine: stateObj.active_emission_line,
      ray: {
        impactB: sightline.impact_b,
        azimuthDeg: sightline.azimuth_deg,
        inclinationDeg: sightline.inclination_deg,
      },
      selectedSightlineId: sightline.selected_sightline_id ?? null,
      customRayActive: Boolean(sightline.custom_ray_active),
      spectraControls: {
        rUV: inst.r_uv,
        rEUV: inst.r_euv,
        rXray: inst.r_xray,
        snr: inst.snr,
        velWindow: inst.vel_window_kms,
        ...(inst.b_turb_kms !== undefined ? { bTurbKms: inst.b_turb_kms } : {}),
        ...(inst.estimator !== undefined ? { estimator: inst.estimator } : {}),
        showIntrinsic: inst.show_intrinsic,
        showNoise: inst.show_noise,
        showVoigtFit: inst.show_voigt_fit,
      },
      layers: stateObj.layers,
      transfer: stateObj.transfer,
      favorites: stateObj.favorites,
    };
  }

  private renderCitationChips(): void {
    if (this.bibSurveyRowEl) {
      this.bibSurveyRowEl.innerHTML = SURVEY_TOGGLES.map((s) => {
        const active = this.activeSurveys.has(s.id);
        return `<button type="button" class="vo-toggle-chip ${active ? 'active' : ''}" aria-pressed="${String(active)}" data-bib-survey="${escapeHtml(s.id)}" data-cursor="pointer">${escapeHtml(s.label)}</button>`;
      }).join('');
    }
    if (this.bibModuleRowEl) {
      this.bibModuleRowEl.innerHTML = [
        ...MODULE_TOGGLES.map((m) => {
          const active = this.activeModules.has(m.id);
          return `<button type="button" class="vo-toggle-chip ${active ? 'active' : ''}" aria-pressed="${String(active)}" data-bib-module="${escapeHtml(m.id)}" data-cursor="pointer">${escapeHtml(m.label)}</button>`;
        }),
        `<button type="button" class="vo-toggle-chip ${this.includeVoInterop ? 'active' : ''}" aria-pressed="${String(this.includeVoInterop)}" data-bib-vo-toggle data-cursor="pointer">IVOA VOTable &amp; SAMP Standards</button>`,
      ].join('');
    }
  }

  private async fetchCitations(): Promise<void> {
    if (this.destroyed) return;
    const { ctrl, seq } = this.beginFetch('citations');
    if (!this.lastCitations) {
      if (this.bibListEl) {
        this.bibListEl.innerHTML = `<div style="grid-column:1/-1;">${renderSkeletonCardStack({
          label: 'Loading verified ADS references',
          cards: [
            { titleWidth: 54, lineWidths: [82], compact: true },
            { titleWidth: 46, lineWidths: [74], compact: true },
          ],
        })}</div>`;
      }
      if (this.bibMethodsEl) {
        this.bibMethodsEl.innerHTML = renderSkeletonLines({
          label: 'Generating AAS LaTeX methods paragraph',
          widths: [88, 94, 72],
          compact: true,
        });
      }
      if (this.bibPreEl) {
        this.bibPreEl.innerHTML = renderSkeletonLines({
          label: 'Generating BibTeX entries',
          includeTitle: true,
          widths: [44, 86, 78, 66],
        });
      }
    }
    const st = store.get();
    const obj = st.activeObject;
    const ctx = this.opts.getContext();
    try {
      const res = await fetch(`${API_BASE}/api/vo/citations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          suite: obj.suite,
          scale: st.activeScale,
          galaxy_label: obj.name,
          redshift: finiteOr(obj.redshift, 0),
          cloudy_model: ctx.getCloudyModel?.() || 'c23-fg20',
          render_mode: st.renderMode,
          active_overlays: Array.from(this.activeSurveys),
          active_modules: Array.from(this.activeModules),
          include_vo_interop: this.includeVoInterop,
        }),
      });
      if (!this.isFetchCurrent('citations', ctrl, seq)) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await safeJsonFromResponse(res);
      if (!this.isFetchCurrent('citations', ctrl, seq)) return;
      if (!isPlainRecord(raw)) {
        throw new Error('Malformed citations response');
      }
      const entries: BibtexEntryMeta[] = Array.isArray(raw.entries)
        ? raw.entries
            .filter((e): e is Record<string, unknown> => isPlainRecord(e))
            .map((e) => ({
              key: typeof e.key === 'string' ? e.key : '',
              category: typeof e.category === 'string' ? e.category : 'reference',
              short_label: typeof e.short_label === 'string' ? e.short_label : 'Reference',
              bibcode: typeof e.bibcode === 'string' ? e.bibcode : '',
              reason: typeof e.reason === 'string' ? e.reason : '',
              bibtex: typeof e.bibtex === 'string' ? e.bibtex : '',
            }))
        : [];
      const data: CitationsPayload = {
        entries,
        bibtex: typeof raw.bibtex === 'string' ? raw.bibtex : '',
        methods_latex: typeof raw.methods_latex === 'string' ? raw.methods_latex : '',
        software_latex: typeof raw.software_latex === 'string' ? raw.software_latex : '',
      };
      this.lastCitations = data;

      if (this.bibListEl) {
        this.bibListEl.innerHTML =
          data.entries.length > 0
            ? data.entries
                .map(
                  (e) => `<div class="vo-cite-item">
                    <div class="vo-cite-head">
                      <span>${escapeHtml(e.short_label)}</span>
                      <span class="vo-cite-tag">${escapeHtml(e.category)}</span>
                    </div>
                    <div class="vo-cite-reason">${escapeHtml(e.reason)}, <span class="mono">${escapeHtml(e.bibcode)}</span></div>
                  </div>`,
                )
                .join('')
            : '<div class="vo-section-desc">No citations matched the active toggles.</div>';
      }

      if (this.bibMethodsEl) this.bibMethodsEl.textContent = data.methods_latex;
      if (this.bibSoftwareEl) this.bibSoftwareEl.textContent = data.software_latex;
      if (this.bibPreEl) this.bibPreEl.textContent = data.bibtex;
    } catch (err) {
      if (!this.isFetchCurrent('citations', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.lastCitations) {
        if (this.bibListEl) this.bibListEl.innerHTML = '';
        if (this.bibMethodsEl) this.bibMethodsEl.textContent = `Citations unavailable: ${msg}`;
      }
      if (this.bibPreEl) this.bibPreEl.textContent = `Could not generate citations: ${msg}`;
      this.setFooterStatus(`Citations unavailable (${msg})`, 'warn');
    }
  }

  private async copyLatexMethods(): Promise<void> {
    if (!this.lastCitations) {
      this.setFooterStatus('Citations not loaded yet', 'warn');
      return;
    }
    const combined = `${this.lastCitations.methods_latex}\n\n${this.lastCitations.software_latex}`;
    const ok = await copyTextToClipboard(combined).catch(() => false);
    uisfx.play(ok ? 'select' : 'click');
    this.setFooterStatus(
      ok ? 'Copied AAS LaTeX Methods & \\software{} paragraph' : 'Clipboard unavailable',
      ok ? 'ok' : 'warn',
    );
  }

  private async copyBibtex(): Promise<void> {
    if (!this.lastCitations) {
      this.setFooterStatus('Citations not loaded yet', 'warn');
      return;
    }
    const ok = await copyTextToClipboard(this.lastCitations.bibtex).catch(() => false);
    uisfx.play(ok ? 'select' : 'click');
    this.setFooterStatus(
      ok ? `Copied ${this.lastCitations.entries.length} BibTeX entries to clipboard` : 'Clipboard unavailable',
      ok ? 'ok' : 'warn',
    );
  }

  private downloadBibtex(): void {
    if (!this.lastCitations || !this.lastCitations.bibtex) {
      this.setFooterStatus('No BibTeX entries available to download', 'warn');
      return;
    }
    triggerDownload(
      new Blob([`${this.lastCitations.bibtex}\n`], { type: 'application/x-bibtex;charset=utf-8' }),
      'cosmic_gas_studio.bib',
    );
    uisfx.play('select');
    this.setFooterStatus('Downloaded cosmic_gas_studio.bib', 'ok');
    this.opts.onNotify?.('Downloaded Auto-BibTeX', 'cosmic_gas_studio.bib');
  }

  destroy(): void {
    this.destroyed = true;
    this.close({ silent: true });
    this.abortAllRequests();
    this.cleanupListeners();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.openerEl = null;
    this.el?.remove?.();
  }
}
