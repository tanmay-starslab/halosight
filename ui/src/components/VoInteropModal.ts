import { API_BASE, unitToKpcFactor } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { store } from '../state/store';
import type { IonSpectrum } from '../types';
import { formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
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

const MAX_VO_SESSION_BYTES = 2 * 1024 * 1024;

export class VoInteropModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openState = false;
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
    const wasOpen = this.openState;
    if (!wasOpen) {
      this.openerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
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
    if (typeof params.kind === 'string' && params.kind.trim()) {
      const k = params.kind.trim().toLowerCase();
      if (k === 'components' || k === 'absorber_summary' || k === 'radial_profiles' || k === 'catalog') {
        this.votableKind = k;
        this.el.querySelectorAll<HTMLButtonElement>('[data-vot-kind]').forEach((b) => {
          b.classList.toggle('active', b.dataset.votKind === k);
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
    if (!this.openState) return;
    this.openState = false;
    this.abortAllRequests();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    const opener = this.openerEl;
    this.openerEl = null;
    if (opener && document.contains(opener)) {
      opener.focus();
    }
    this.opts.onClose?.();
  }

  dispose(): void {
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.openState = false;
    this.abortAllRequests();
  }

  private beginFetch(channel: string): { ctrl: AbortController; seq: number } {
    this.abortCtrls.get(channel)?.abort();
    const ctrl = new AbortController();
    this.abortCtrls.set(channel, ctrl);
    const seq = (this.reqSeqs.get(channel) ?? 0) + 1;
    this.reqSeqs.set(channel, seq);
    return { ctrl, seq };
  }

  private isFetchCurrent(channel: string, ctrl: AbortController, seq: number): boolean {
    return !ctrl.signal.aborted && this.reqSeqs.get(channel) === seq;
  }

  private abortAllRequests(): void {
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
            <div class="vo-subtitle mono" data-vo-subtitle>IVOA VOTable 1.4 | SAMP 1.3 Hub Bridge | Reproducible .cgs.json | ADS Citations</div>
          </div>
          <div class="vo-header-right">
            <div class="vo-tabs" role="tablist" aria-label="VO Interoperability sections">
              <button type="button" class="vo-tab-btn active" role="tab" tabindex="0" aria-selected="true" data-vo-tab="votable" data-cursor="pointer">IVOA VOTable &amp; SAMP Hub</button>
              <button type="button" class="vo-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-vo-tab="session" data-cursor="pointer">Session Bundle (.cgs.json)</button>
              <button type="button" class="vo-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-vo-tab="bibtex" data-cursor="pointer">Auto-BibTeX &amp; Methods</button>
            </div>
            <button type="button" class="icon-btn" data-vo-close data-cursor="pointer" aria-label="Close Virtual Observatory Studio" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="vo-body">
          <!-- TAB 1: IVOA VOTable 1.4 & Live SAMP 1.3 Hub Bridge -->
          <section class="vo-panel" role="tabpanel" data-vo-panel="votable">
            <div class="vo-section-card">
              <div class="vo-row">
                <div>
                  <div class="vo-section-title">Local IVOA SAMP 1.3 Hub Bridge (TOPCAT / Aladin / SAOImageDS9)</div>
                  <div class="vo-section-desc">
                    Detects loopback-only <span class="mono">~/.samp</span> lockfiles (127.0.0.1 / localhost) for 1-click XML-RPC broadcast, with offline <span class="mono">.vot</span> download fallback.
                  </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span class="vo-samp-pill offline" data-samp-pill>
                    <span class="vo-status-dot" role="status" aria-live="polite"></span>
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
                <button type="button" class="vo-kind-btn active" data-vot-kind="components" data-cursor="pointer">
                  <span class="vo-kind-title">Voigt Components</span>
                  <span class="vo-kind-meta">${formatMathHtml('log N, b_D, v_0, W_r')}</span>
                </button>
                <button type="button" class="vo-kind-btn" data-vot-kind="absorber_summary" data-cursor="pointer">
                  <span class="vo-kind-title">Absorber Summary</span>
                  <span class="vo-kind-meta">${formatMathHtml('HI..OVII, Delta v_90')}</span>
                </button>
                <button type="button" class="vo-kind-btn" data-vot-kind="radial_profiles" data-cursor="pointer">
                  <span class="vo-kind-title">Radial Profiles</span>
                  <span class="vo-kind-meta">${formatMathHtml('n_e, T_mw, K, t_cool / t_ff')}</span>
                </button>
                <button type="button" class="vo-kind-btn" data-vot-kind="catalog" data-cursor="pointer">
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
          <section class="vo-panel" role="tabpanel" data-vo-panel="session" hidden>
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
          <section class="vo-panel" role="tabpanel" data-vo-panel="bibtex" hidden>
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
          <span class="mono">Loopback-Only SAMP Security | Pure-Rust Core</span>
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
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });
    this.el.querySelector('[data-vo-close]')?.addEventListener('click', () => this.close());

    bindRovingTablist(this.el.querySelector<HTMLElement>('.vo-tabs[role="tablist"]'));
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
          b.classList.toggle('active', b.dataset.votKind === kind);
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

    const votFileInput = this.el.querySelector<HTMLInputElement>('[data-vot-upload-input]')!;
    this.el.querySelector('[data-vot-upload-btn]')?.addEventListener('click', () => {
      votFileInput.value = '';
      votFileInput.click();
    });
    votFileInput.addEventListener('change', () => {
      const f = votFileInput.files?.[0];
      if (f) void this.inspectUploadedVotable(f);
    });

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

    const sessFileInput = this.el.querySelector<HTMLInputElement>('[data-session-file-input]')!;
    this.el.querySelector('[data-session-browse]')?.addEventListener('click', () => {
      sessFileInput.value = '';
      sessFileInput.click();
    });
    sessFileInput.addEventListener('change', () => {
      const f = sessFileInput.files?.[0];
      if (f) void this.restoreFromFile(f);
    });
    this.el.querySelector('[data-session-restore-paste]')?.addEventListener('click', () => {
      void this.validateAndRestoreJsonText(this.sessionPasteEl.value, 'pasted JSON');
    });

    const dropzone = this.el.querySelector<HTMLElement>('[data-session-dropzone]')!;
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
    const resolved: VoInteropTabId = tab === 'samp' ? 'votable' : tab;
    this.activeTab = resolved;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-vo-tab]')), (btn) => btn.dataset.voTab === resolved);
    this.el.querySelectorAll<HTMLElement>('[data-vo-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.voPanel !== resolved;
    });
  }

  private updateSubtitle(): void {
    const st = store.get();
    const obj = st.activeObject;
    this.subtitleEl.textContent = `${obj.name} (${obj.suite} | ${st.activeScale} | z = ${obj.redshift.toFixed(2)})`;
  }

  private setFooterStatus(msg: string, tone: 'default' | 'ok' | 'warn' = 'default'): void {
    this.footerStatusEl.textContent = msg;
    this.footerStatusEl.classList.remove('ok', 'warn');
    if (tone === 'ok') this.footerStatusEl.classList.add('ok');
    if (tone === 'warn') this.footerStatusEl.classList.add('warn');
  }

  private async refreshAll(): Promise<void> {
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
    const toKpc = unitToKpcFactor(obj.unit);
    const bKpc = Math.max(0, st.ray.impactB * obj.boxSize * 0.5 * toKpc);
    const sid = store.getSelectedSightlineId() || `${sanitizeSlug(obj.name)}_b${bKpc.toFixed(0)}kpc`;
    const spectra = ctx.getActiveSpectra();
    const rows: Array<Record<string, unknown>> = [];
    for (const sp of spectra) {
      if (!sp.components || sp.components.length === 0) {
        rows.push({
          sightline_id: sid,
          ion: sp.ionId,
          rest_wavelength_a: sp.wavelengthA,
          component_index: 1,
          v_center_kms: 0.0,
          log_n_cm2: Number.isFinite(sp.logNTotal) ? sp.logNTotal : 0.0,
          b_doppler_kms: 20.0,
          ew_ma: Number.isFinite(sp.ewMilliA) ? sp.ewMilliA : 0.0,
          log_n_total_cm2: Number.isFinite(sp.logNTotal) ? sp.logNTotal : 0.0,
          reduced_chi2: 1.0,
          impact_b_kpc: bKpc,
        });
      } else {
        sp.components.forEach((c, idx) => {
          rows.push({
            sightline_id: sid,
            ion: sp.ionId,
            rest_wavelength_a: sp.wavelengthA,
            component_index: idx + 1,
            v_center_kms: c.vCenter,
            log_n_cm2: c.logN,
            b_doppler_kms: c.bDoppler,
            ew_ma: Number.isFinite(sp.ewMilliA) ? sp.ewMilliA : 0.0,
            log_n_total_cm2: Number.isFinite(sp.logNTotal) ? sp.logNTotal : 0.0,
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
    const toKpc = unitToKpcFactor(obj.unit);
    const bKpc = Math.max(0, st.ray.impactB * obj.boxSize * 0.5 * toKpc);
    const sid = store.getSelectedSightlineId() || `${sanitizeSlug(obj.name)}_b${bKpc.toFixed(0)}kpc`;
    const spectra = ctx.getActiveSpectra();
    return spectra.map((sp) => {
      const ew = Number.isFinite(sp.ewMilliA) ? sp.ewMilliA : 0.0;
      const logN = Number.isFinite(sp.logNTotal) ? sp.logNTotal : 0.0;
      const comps = sp.components || [];
      let vCent = 0.0;
      let dv90 = 0.0;
      if (comps.length > 0) {
        let vMin = Infinity;
        let vMax = -Infinity;
        let sumV = 0;
        for (const c of comps) {
          sumV += c.vCenter;
          vMin = Math.min(vMin, c.vCenter - 1.645 * c.bDoppler);
          vMax = Math.max(vMax, c.vCenter + 1.645 * c.bDoppler);
        }
        vCent = sumV / comps.length;
        dv90 = Math.max(0, vMax - vMin);
      }
      const flag = ew >= 30 ? (logN >= 14.8 ? 'SATURATED' : 'DETECTED') : 'UPPER_LIMIT';
      return {
        sightline_id: sid,
        ion: sp.ionId,
        rest_wavelength_a: sp.wavelengthA,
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
    const toKpc = unitToKpcFactor(obj.unit);
    const bKpc = Math.max(0, st.ray.impactB * obj.boxSize * 0.5 * toKpc);
    const ctx = this.opts.getContext();

    const body: Record<string, unknown> = {
      kind,
      response_format: responseFormat,
      object_id: obj.id,
      object_name: obj.name,
      scale: st.activeScale,
      suite: obj.suite,
      redshift: obj.redshift,
      impact_b_kpc: bKpc,
      resolving_power: st.spectraControls.rUV,
      snr: st.spectraControls.snr,
    };

    if (kind === 'components') {
      const comps = this.buildActiveVoigtPayload();
      if (comps.length > 0) body.components = comps;
    } else if (kind === 'absorber_summary') {
      const summary = this.buildActiveAbsorberSummaryPayload();
      if (summary.length > 0) body.absorber_summary = summary;
    } else if (kind === 'catalog') {
      const rows = ctx.getCatalogRows();
      if (rows.length > 0) body.catalog_rows = rows.slice(0, 500);
    }
    return body;
  }

  private async fetchVotablePreview(): Promise<void> {
    const { ctrl, seq } = this.beginFetch('votable');
    this.votMetaEl.textContent = 'Building IVOA VOTable 1.4 XML...';
    if (!this.lastVotable) {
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
      const data = (await res.json()) as VotableJsonEnvelope;
      if (!this.isFetchCurrent('votable', ctrl, seq)) return;
      this.lastVotable = data;
      this.votMetaEl.textContent = `${data.table_name} | ${data.row_count} rows | ${data.field_count} IVOA fields (${data.filename})`;
      this.votUcdRowEl.innerHTML = data.fields
        .map((f) => {
          const ucd = f.ucd ? ` ${escapeHtml(f.ucd)}` : '';
          const unit = f.unit ? ` [${escapeHtml(f.unit)}]` : '';
          return `<span class="vo-ucd-pill"><strong>${escapeHtml(f.name)}</strong><span>${ucd}${unit}</span></span>`;
        })
        .join('');
      const preview =
        data.xml.length > 5200
          ? `${data.xml.slice(0, 5200)}\n<!-- ... truncated preview (${data.xml.length} bytes total) ... -->`
          : data.xml;
      this.votPreviewEl.textContent = preview;
    } catch (err) {
      if (!this.isFetchCurrent('votable', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.votMetaEl.textContent = `VOTable generation unavailable (${msg})`;
      this.votPreviewEl.textContent = `Could not contact /api/vo/votable: ${msg}`;
    }
  }

  private async downloadVotable(): Promise<void> {
    if (this.lastVotable?.xml) {
      const outName = this.macroOutputPath || this.lastVotable.filename;
      const blob = new Blob([this.lastVotable.xml], { type: 'application/x-votable+xml;charset=utf-8' });
      triggerDownload(blob, outName);
      uisfx.play('select');
      this.setFooterStatus(`Downloaded IVOA VOTable 1.4 (${outName})`, 'ok');
      this.opts.onNotify?.('Exported IVOA VOTable 1.4', outName);
      return;
    }
    await this.fetchVotablePreview();
    if (this.lastVotable?.xml) {
      const outName = this.macroOutputPath || this.lastVotable.filename;
      const blob = new Blob([this.lastVotable.xml], { type: 'application/x-votable+xml;charset=utf-8' });
      triggerDownload(blob, outName);
    }
  }

  private async copyVotableXml(): Promise<void> {
    if (!this.lastVotable?.xml) return;
    const ok = await copyTextToClipboard(this.lastVotable.xml);
    this.setFooterStatus(
      ok ? 'Copied IVOA VOTable 1.4 XML to clipboard' : 'Clipboard unavailable — use Download .vot',
      ok ? 'ok' : 'warn',
    );
  }

  private async inspectUploadedVotable(file: File): Promise<void> {
    const { ctrl, seq } = this.beginFetch('votable-parse');
    try {
      const xml = await file.text();
      if (!this.isFetchCurrent('votable-parse', ctrl, seq)) return;
      const res = await fetch(`${API_BASE}/api/vo/votable/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ xml, max_preview_rows: 15 }),
      });
      if (!this.isFetchCurrent('votable-parse', ctrl, seq)) return;
      const json = (await res.json()) as {
        ok?: boolean;
        table_name?: string;
        row_count?: number;
        fields?: VotableFieldMeta[];
        error?: string;
      };
      if (!this.isFetchCurrent('votable-parse', ctrl, seq)) return;
      if (!res.ok || !json.ok) {
        this.votParseStatusEl.textContent = `Parse error: ${json.error || `HTTP ${res.status}`}`;
        this.votParseStatusEl.className = 'vo-status-msg warn';
        return;
      }
      const fieldCount = json.fields?.length ?? 0;
      this.votParseStatusEl.textContent = `Validated "${file.name}": ${json.table_name || 'Table'} | ${json.row_count ?? 0} rows | ${fieldCount} fields`;
      this.votParseStatusEl.className = 'vo-status-msg ok';
      this.setFooterStatus(`Parsed uploaded VOTable (${file.name})`, 'ok');
    } catch (err) {
      if (!this.isFetchCurrent('votable-parse', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.votParseStatusEl.textContent = `Failed to read VOTable: ${msg}`;
      this.votParseStatusEl.className = 'vo-status-msg warn';
    }
  }

  private async fetchSampStatus(): Promise<void> {
    const { ctrl, seq } = this.beginFetch('samp-status');
    if (!this.lastSampStatus) {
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
      const status = (await res.json()) as SampStatusPayload;
      if (!this.isFetchCurrent('samp-status', ctrl, seq)) return;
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
    const online = status.hub_detected && status.connected;
    this.sampPillEl.className = `vo-samp-pill ${online ? 'online' : 'offline'}`;
    this.sampPillEl.innerHTML = `<span class="vo-status-dot" role="status" aria-live="polite"></span><span>${escapeHtml(
      online ? 'SAMP 1.3 Hub Connected' : 'SAMP Hub Offline',
    )}</span>`;

    if (online) {
      const peerHtml =
        status.peers.length > 0
          ? status.peers
              .map(
                (p) =>
                  `<span class="vo-ucd-pill"><strong>${escapeHtml(p.name)}</strong><span>${escapeHtml(p.client_id)}</span></span>`,
              )
              .join(' ')
          : '<span>No external VO desktop apps registered yet — open TOPCAT, Aladin, or SAOImageDS9.</span>';
      this.sampPeersEl.innerHTML = `<div style="display:flex;flex-direction:column;gap:6px;">
        <div>Hub endpoint: <span class="mono">${escapeHtml(status.hub_url || 'loopback')}</span> (profile v${escapeHtml(status.profile_version || '1.3')})</div>
        <div class="vo-pill-row">${peerHtml}</div>
      </div>`;
    } else {
      this.sampPeersEl.textContent = status.status_message;
    }
  }

  private async broadcastSamp(mtype: string): Promise<void> {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const bKpc = Math.max(0, st.ray.impactB * obj.boxSize * 0.5 * toKpc);
    const votKind = (this.sampTableKindSel?.value as VoTableKind) || 'components';
    const mapKind = this.sampMapKindSel?.value || 'xray_sb';

    this.sampLogEl.textContent = `Staging payload and calling samp.hub.notifyAll (${mtype})...`;

    const payload: Record<string, unknown> = {
      mtype,
      votable_kind: votKind,
      map_kind: mapKind,
      object_id: obj.id,
      object_name: obj.name,
      scale: st.activeScale,
      suite: obj.suite,
      redshift: obj.redshift,
      impact_b_kpc: bKpc,
      name: `CGS ${obj.name} (${mtype})`,
    };
    if (mtype === 'table.load.votable' && votKind === 'components') {
      const comps = this.buildActiveVoigtPayload();
      if (comps.length > 0) payload.components = comps;
    } else if (mtype === 'table.load.votable' && votKind === 'catalog') {
      const rows = this.opts.getContext().getCatalogRows();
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
      const data = (await res.json()) as SampBroadcastPayload;
      if (!this.isFetchCurrent('samp-broadcast', ctrl, seq)) return;
      const lines = [
        `MType: ${data.mtype}`,
        `Status: ${data.status_message}`,
      ];
      if (data.staged_url) lines.push(`Staged Loopback URL: ${data.staged_url}`);
      if (data.hub_url) lines.push(`Hub XML-RPC: ${data.hub_url}`);
      this.sampLogEl.textContent = lines.join('\n');

      if (data.ok) {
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
      this.sampLogEl.textContent = `SAMP broadcast request failed: ${msg}`;
      this.setFooterStatus(`SAMP request error: ${msg}`, 'warn');
    }
  }

  private buildSessionStatePayload(): Record<string, unknown> {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const bKpc = Math.max(0, st.ray.impactB * obj.boxSize * 0.5 * toKpc);
    const r200cKpc = (obj.r200c ?? obj.boxSize * 0.5) * toKpc;
    const ctx = this.opts.getContext();
    const rawSess = ctx.serializeSession();

    return {
      scale: st.activeScale,
      object_id: obj.id,
      galaxy_label: obj.name,
      suite: obj.suite,
      snapshot_source: obj.hdf5Path || `atlas:${obj.id}`,
      redshift: obj.redshift,
      r200c_kpc: Number(r200cKpc.toFixed(2)),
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
        impact_b: st.ray.impactB,
        b_kpc: Number(bKpc.toFixed(2)),
        azimuth_deg: st.ray.azimuthDeg,
        inclination_deg: st.ray.inclinationDeg,
        selected_sightline_id: store.getSelectedSightlineId(),
        custom_ray_active: store.isCustomRayActive(),
      },
      instrument: {
        r_uv: st.spectraControls.rUV,
        r_euv: st.spectraControls.rEUV,
        r_xray: st.spectraControls.rXray,
        snr: st.spectraControls.snr,
        vel_window_kms: st.spectraControls.velWindow,
        cloudy_model: ctx.getCloudyModel?.() || 'c17-fg11',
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
    const payload = this.buildSessionStatePayload();
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const bKpc = Math.max(0, st.ray.impactB * obj.boxSize * 0.5 * toKpc);

    this.sessionKvEl.innerHTML = [
      ['Object', obj.name],
      ['Suite / Scale', `${obj.suite} (${st.activeScale})`],
      ['3D Field', `${st.activeField} (${st.renderMode})`],
      ['Sightline', `b = ${bKpc.toFixed(1)} kpc`],
      ['Spectrograph', `R = ${st.spectraControls.rUV.toLocaleString()} / SNR ${st.spectraControls.snr}`],
      ['Transfer', `${st.transfer.preset} / ${st.transfer.colormap}`],
      ['Redshift', `z = ${obj.redshift.toFixed(3)}`],
      ['Theme / Layout', `${st.theme} / ${st.layoutMode}`],
    ]
      .map(
        ([k, v]) => `<div class="vo-kv-cell">
          <span class="vo-kv-label">${escapeHtml(k)}</span>
          <span class="vo-kv-val mono">${escapeHtml(v)}</span>
        </div>`,
      )
      .join('');

    const { ctrl, seq } = this.beginFetch('session-export');
    if (!this.lastSessionBundle) {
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
      const bundle = (await res.json()) as SessionBundleResponse;
      if (!this.isFetchCurrent('session-export', ctrl, seq)) return;
      this.lastSessionBundle = bundle;
      this.sessionHashEl.textContent = `SHA-256: ${bundle.sha256_fingerprint.slice(0, 16)}...`;
      this.sessionHashEl.dataset.tooltip = bundle.sha256_fingerprint;
      this.sessionPreviewEl.textContent = JSON.stringify(bundle, null, 2);
    } catch (err) {
      if (!this.isFetchCurrent('session-export', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.sessionHashEl.textContent = 'SHA-256: offline fallback';
      this.sessionPreviewEl.textContent = JSON.stringify(
        { schema: 'cgs-session-bundle', schemaVersion: 1, state: payload },
        null,
        2,
      );
      this.setFooterStatus(`Session bundle export fallback (${msg})`, 'warn');
    }
  }

  private async downloadSessionBundle(): Promise<void> {
    if (!this.lastSessionBundle) await this.fetchSessionBundle();
    const obj = store.get().activeObject;
    const filename = `halosight-session-${sanitizeSlug(obj.name)}.cgs.json`;
    const text = this.lastSessionBundle
      ? JSON.stringify(this.lastSessionBundle, null, 2)
      : this.sessionPreviewEl.textContent || '{}';
    triggerDownload(new Blob([`${text}\n`], { type: 'application/json;charset=utf-8' }), filename);
    uisfx.play('select');
    this.setFooterStatus(`Saved reproducible session bundle (${filename})`, 'ok');
    this.opts.onNotify?.('Exported .cgs.json Session Bundle', filename);
  }

  private async copySessionJson(): Promise<void> {
    const text = this.lastSessionBundle
      ? JSON.stringify(this.lastSessionBundle, null, 2)
      : this.sessionPreviewEl.textContent || '';
    const ok = await copyTextToClipboard(text);
    this.setFooterStatus(
      ok ? 'Copied .cgs.json session bundle to clipboard' : 'Clipboard unavailable',
      ok ? 'ok' : 'warn',
    );
  }

  private async copyShareableStateLink(): Promise<void> {
    const url = this.opts.getContext().getShareableUrl();
    const ok = await copyTextToClipboard(url);
    uisfx.play(ok ? 'select' : 'click');
    this.setFooterStatus(
      ok ? `Copied shareable workspace link (${url})` : 'Clipboard unavailable',
      ok ? 'ok' : 'warn',
    );
  }

  private async restoreFromFile(file: File): Promise<void> {
    if (file.size > MAX_VO_SESSION_BYTES) {
      this.sessionValStatusEl.textContent = `Rejected ${file.name}: exceeds maximum allowed size of ${Math.round(MAX_VO_SESSION_BYTES / (1024 * 1024))} MiB (${file.size} bytes).`;
      this.sessionValStatusEl.className = 'vo-status-msg warn';
      return;
    }
    try {
      const text = await file.text();
      const textBytes = new TextEncoder().encode(text).byteLength;
      if (textBytes > MAX_VO_SESSION_BYTES) {
        this.sessionValStatusEl.textContent = `Rejected ${file.name}: exceeds maximum allowed size of ${Math.round(MAX_VO_SESSION_BYTES / (1024 * 1024))} MiB (${textBytes} bytes).`;
        this.sessionValStatusEl.className = 'vo-status-msg warn';
        return;
      }
      this.sessionPasteEl.value = text;
      await this.validateAndRestoreJsonText(text, file.name);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.sessionValStatusEl.textContent = `Could not read ${file.name}: ${msg}`;
      this.sessionValStatusEl.className = 'vo-status-msg warn';
    }
  }

  private async validateAndRestoreJsonText(rawText: string, sourceLabel: string): Promise<void> {
    const trimmed = rawText.trim();
    if (!trimmed) {
      this.sessionValStatusEl.textContent = 'Paste or drop a .cgs.json file first.';
      this.sessionValStatusEl.className = 'vo-status-msg warn';
      return;
    }
    const byteLength = new TextEncoder().encode(trimmed).byteLength;
    if (byteLength > MAX_VO_SESSION_BYTES) {
      this.sessionValStatusEl.textContent = `Rejected ${sourceLabel}: exceeds maximum allowed size of ${Math.round(MAX_VO_SESSION_BYTES / (1024 * 1024))} MiB (${byteLength} bytes).`;
      this.sessionValStatusEl.className = 'vo-status-msg warn';
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      this.sessionValStatusEl.textContent = `Invalid JSON in ${sourceLabel}.`;
      this.sessionValStatusEl.className = 'vo-status-msg warn';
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
      const report = (await res.json()) as SessionValidationResponse;
      if (!this.isFetchCurrent('session-validate', ctrl, seq)) return;
      if (!report.valid || !report.normalized_bundle) {
        this.sessionValStatusEl.textContent = `Validation failed: ${report.errors.join(' | ') || 'Invalid bundle'}`;
        this.sessionValStatusEl.className = 'vo-status-msg warn';
        return;
      }

      const normState = report.normalized_bundle.state;
      const flatRestore = this.normalizeBundleToFlatSession(normState);
      await this.opts.onImportSession(flatRestore);
      if (!this.isFetchCurrent('session-validate', ctrl, seq)) return;
      uisfx.play('select');
      const integrityTag = report.integrity_verified
        ? `SHA-256 verified (${report.computed_sha256.slice(0, 12)})`
        : report.warnings[0] || 'Restored without signature match';
      this.sessionValStatusEl.textContent = `Restored ${sourceLabel} | ${integrityTag}`;
      this.sessionValStatusEl.className = 'vo-status-msg ok';
      this.setFooterStatus(`Restored session from ${sourceLabel}`, 'ok');
      this.updateSubtitle();
      void this.fetchSessionBundle();
    } catch (err) {
      if (!this.isFetchCurrent('session-validate', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.sessionValStatusEl.textContent = `Validation error: ${msg}`;
      this.sessionValStatusEl.className = 'vo-status-msg warn';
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
    this.bibSurveyRowEl.innerHTML = SURVEY_TOGGLES.map(
      (s) =>
        `<button type="button" class="vo-toggle-chip ${this.activeSurveys.has(s.id) ? 'active' : ''}" data-bib-survey="${escapeHtml(s.id)}" data-cursor="pointer">${escapeHtml(s.label)}</button>`,
    ).join('');

    this.bibModuleRowEl.innerHTML = [
      ...MODULE_TOGGLES.map(
        (m) =>
          `<button type="button" class="vo-toggle-chip ${this.activeModules.has(m.id) ? 'active' : ''}" data-bib-module="${escapeHtml(m.id)}" data-cursor="pointer">${escapeHtml(m.label)}</button>`,
      ),
      `<button type="button" class="vo-toggle-chip ${this.includeVoInterop ? 'active' : ''}" data-bib-vo-toggle data-cursor="pointer">IVOA VOTable &amp; SAMP Standards</button>`,
    ].join('');

    this.bibSurveyRowEl.querySelectorAll<HTMLButtonElement>('[data-bib-survey]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.bibSurvey;
        if (!id) return;
        if (this.activeSurveys.has(id)) this.activeSurveys.delete(id);
        else this.activeSurveys.add(id);
        uisfx.play('click');
        this.renderCitationChips();
        void this.fetchCitations();
      });
    });

    this.bibModuleRowEl.querySelectorAll<HTMLButtonElement>('[data-bib-module]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.bibModule;
        if (!id) return;
        if (this.activeModules.has(id)) this.activeModules.delete(id);
        else this.activeModules.add(id);
        uisfx.play('click');
        this.renderCitationChips();
        void this.fetchCitations();
      });
    });

    this.bibModuleRowEl.querySelector<HTMLButtonElement>('[data-bib-vo-toggle]')?.addEventListener('click', () => {
      this.includeVoInterop = !this.includeVoInterop;
      uisfx.play('click');
      this.renderCitationChips();
      void this.fetchCitations();
    });
  }

  private async fetchCitations(): Promise<void> {
    const { ctrl, seq } = this.beginFetch('citations');
    if (!this.lastCitations) {
      this.bibListEl.innerHTML = `<div style="grid-column:1/-1;">${renderSkeletonCardStack({
        label: 'Loading verified ADS references',
        cards: [
          { titleWidth: 54, lineWidths: [82], compact: true },
          { titleWidth: 46, lineWidths: [74], compact: true },
        ],
      })}</div>`;
      this.bibMethodsEl.innerHTML = renderSkeletonLines({
        label: 'Generating AAS LaTeX methods paragraph',
        widths: [88, 94, 72],
        compact: true,
      });
      this.bibPreEl.innerHTML = renderSkeletonLines({
        label: 'Generating BibTeX entries',
        includeTitle: true,
        widths: [44, 86, 78, 66],
      });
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
          redshift: obj.redshift,
          cloudy_model: ctx.getCloudyModel?.() || 'c17-fg11',
          render_mode: st.renderMode,
          active_overlays: Array.from(this.activeSurveys),
          active_modules: Array.from(this.activeModules),
          include_vo_interop: this.includeVoInterop,
        }),
      });
      if (!this.isFetchCurrent('citations', ctrl, seq)) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as CitationsPayload;
      if (!this.isFetchCurrent('citations', ctrl, seq)) return;
      this.lastCitations = data;

      this.bibListEl.innerHTML = data.entries
        .map(
          (e) => `<div class="vo-cite-item">
            <div class="vo-cite-head">
              <span>${escapeHtml(e.short_label)}</span>
              <span class="vo-cite-tag">${escapeHtml(e.category)}</span>
            </div>
            <div class="vo-cite-reason">${escapeHtml(e.reason)} | <span class="mono">${escapeHtml(e.bibcode)}</span></div>
          </div>`,
        )
        .join('');

      this.bibMethodsEl.textContent = data.methods_latex;
      this.bibSoftwareEl.textContent = data.software_latex;
      this.bibPreEl.textContent = data.bibtex;
    } catch (err) {
      if (!this.isFetchCurrent('citations', ctrl, seq)) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.lastCitations) {
        this.bibListEl.innerHTML = '';
        this.bibMethodsEl.textContent = `Citations unavailable: ${msg}`;
      }
      this.bibPreEl.textContent = `Could not generate citations: ${msg}`;
    }
  }

  private async copyLatexMethods(): Promise<void> {
    if (!this.lastCitations) return;
    const combined = `${this.lastCitations.methods_latex}\n\n${this.lastCitations.software_latex}`;
    const ok = await copyTextToClipboard(combined);
    uisfx.play(ok ? 'select' : 'click');
    this.setFooterStatus(
      ok ? 'Copied AAS LaTeX Methods & \\software{} paragraph' : 'Clipboard unavailable',
      ok ? 'ok' : 'warn',
    );
  }

  private async copyBibtex(): Promise<void> {
    if (!this.lastCitations) return;
    const ok = await copyTextToClipboard(this.lastCitations.bibtex);
    uisfx.play(ok ? 'select' : 'click');
    this.setFooterStatus(
      ok ? `Copied ${this.lastCitations.entries.length} BibTeX entries to clipboard` : 'Clipboard unavailable',
      ok ? 'ok' : 'warn',
    );
  }

  private downloadBibtex(): void {
    if (!this.lastCitations) return;
    triggerDownload(
      new Blob([`${this.lastCitations.bibtex}\n`], { type: 'application/x-bibtex;charset=utf-8' }),
      'cosmic_gas_studio.bib',
    );
    uisfx.play('select');
    this.setFooterStatus('Downloaded cosmic_gas_studio.bib', 'ok');
    this.opts.onNotify?.('Downloaded Auto-BibTeX', 'cosmic_gas_studio.bib');
  }

  destroy(): void {
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.el.remove();
  }
}
