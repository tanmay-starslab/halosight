import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import {
  fetchObsSurveys,
  getCachedObsSurveys,
  subscribeObsSurveys,
  uploadObsSurvey,
  type ObsCrossmatchResult,
  type ObsDomain,
  type ObsEnvelopeBand,
  type ObsPoint,
  type ObsSurvey,
} from '../api/client';
import {
  convertLiteratureTableToObsUploadCsv,
  detectLiteratureTableFormat,
  exportLiteratureTableToCsv,
  getCuratedLiteratureTables,
} from '../lib/literatureTables';
import { uisfx } from '../utils/uisfx';
import { formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';

const OBS_STYLES_ID = 'cgs-obs-overlay-w36a-styles';

export function ensureObsOverlayStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(OBS_STYLES_ID)) return;
  const style = document.createElement('style');
  style.id = OBS_STYLES_ID;
  style.textContent = `
    button.obs-picker-btn {
      display: inline-flex;
      align-items: center;
      gap: 3.5px;
      height: 23px;
      min-height: 0;
      padding: 0 6px;
      border-radius: 6px;
      font-family: ${UI_SANS};
      font-size: 11px;
      font-weight: 500;
      line-height: 1;
      box-sizing: border-box;
      color: var(--text-secondary);
      background: var(--bg-hover);
      border: 1px solid var(--border-hairline);
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
      transition: background 110ms ease, border-color 110ms ease, color 110ms ease;
    }
    .obs-picker-btn:hover {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-active);
    }
    .obs-picker-btn.active {
      border-color: rgba(244, 63, 94, 0.50);
      background: rgba(244, 63, 94, 0.14);
      color: #fda4af;
      font-weight: 600;
    }
    [data-theme='light'] .obs-picker-btn.active {
      border-color: rgba(190, 18, 60, 0.44);
      background: rgba(225, 29, 72, 0.10);
      color: #9f1239;
    }
    .obs-picker-dot {
      width: 6px;
      height: 6px;
      border-radius: 2px;
      transform: rotate(45deg);
      background: currentColor;
      flex-shrink: 0;
    }
    .obs-picker-caret {
      font-size: 9px;
      opacity: 0.78;
      margin-left: 1px;
    }
    .obs-popover {
      position: fixed;
      z-index: var(--z-modal-top, 220);
      min-width: 268px;
      max-width: 340px;
      padding: 6px;
      border-radius: 10px;
      background: var(--bg-glass-strong, #141720);
      border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.16));
      box-shadow: var(--shadow-float, 0 14px 34px rgba(0, 0, 0, 0.45));
      color: var(--text-primary, #f4f5f7);
      font-family: ${UI_SANS};
      font-size: 12px;
      backdrop-filter: blur(16px);
    }
    .obs-popover[hidden] {
      display: none !important;
    }
    .obs-pop-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 7px 6px;
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      border-bottom: 1px solid var(--border-hairline);
      margin-bottom: 4px;
    }
    .obs-pop-item {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      width: 100%;
      padding: 6px 8px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-primary);
      text-align: left;
      cursor: pointer;
    }
    .obs-pop-item:hover {
      background: var(--bg-hover);
      border-color: var(--border-hairline);
    }
    .obs-pop-item.active {
      background: rgba(244, 63, 94, 0.14);
      border-color: rgba(244, 63, 94, 0.44);
    }
    [data-theme='light'] .obs-pop-item.active {
      background: rgba(225, 29, 72, 0.09);
      border-color: rgba(190, 18, 60, 0.36);
    }
    .obs-pop-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      width: 100%;
    }
    .obs-pop-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .obs-pop-tag {
      font-family: ${UI_MONO};
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.06));
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .obs-pop-sub {
      font-size: 10.5px;
      color: var(--text-muted);
      line-height: 1.3;
    }
    .obs-pop-subsamples {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
      padding: 6px 7px 4px;
      margin-top: 4px;
      border-top: 1px solid var(--border-hairline);
    }
    .obs-pop-sub-lbl {
      font-size: 10.5px;
      color: var(--text-muted);
      margin-right: 2px;
    }
    .obs-sub-pill {
      height: 24px;
      padding: 0 7px;
      border-radius: 5px;
      font-size: 10.5px;
      font-weight: 500;
      border: 1px solid var(--border-hairline);
      background: var(--bg-hover);
      color: var(--text-secondary);
      cursor: pointer;
    }
    .obs-sub-pill.active {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
      font-weight: 600;
    }
    .obs-pop-sep {
      height: 1px;
      background: var(--border-hairline);
      margin: 5px 4px;
    }
    .obs-pop-upload-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      width: 100%;
      height: 28px;
      border-radius: 7px;
      border: 1px dashed var(--border-strong);
      background: var(--bg-hover);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .obs-pop-upload-btn:hover {
      border-color: var(--accent-border);
      color: var(--accent-text);
      background: var(--accent-soft);
    }

    /* Inline Goodness-of-Fit Scorecard Pill */
    .obs-scorecard-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 26px;
      height: auto;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid rgba(244, 63, 94, 0.42);
      background: rgba(15, 18, 26, 0.90);
      color: #f4f5f7;
      font-family: ${UI_MONO};
      font-size: 10.5px;
      font-weight: 500;
      white-space: nowrap;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
      pointer-events: auto;
    }
    [data-theme='light'] .obs-scorecard-pill {
      border-color: rgba(190, 18, 60, 0.38);
      background: rgba(252, 252, 249, 0.95);
      color: #111318;
      box-shadow: 0 2px 8px rgba(17, 19, 24, 0.09);
    }
    .obs-scorecard-pill[hidden] {
      display: none !important;
    }
    .obs-scorecard-pill.is-inline {
      box-shadow: none;
      background: rgba(244, 63, 94, 0.11);
    }
    [data-theme='light'] .obs-scorecard-pill.is-inline {
      background: rgba(225, 29, 72, 0.08);
    }
    .obs-scorecard-val {
      font-weight: 600;
      color: #fda4af;
    }
    [data-theme='light'] .obs-scorecard-val {
      color: #9f1239;
    }
    .obs-scorecard-sep {
      opacity: 0.45;
    }
    .obs-bibtex-btn {
      min-width: 24px;
      min-height: 24px;
      height: 24px;
      padding: 0 7px;
      border-radius: 4px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.08));
      color: var(--text-primary);
      font-family: ${UI_SANS};
      font-size: 10px;
      font-weight: 600;
      cursor: pointer;
    }
    .obs-bibtex-btn:hover {
      border-color: var(--accent-border);
      color: var(--accent-text);
    }

    /* Custom CSV/TSV Upload Modal */
    .obs-upload-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal-top, 220);
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(5, 7, 12, 0.62);
      backdrop-filter: blur(6px);
      padding: 16px;
    }
    .obs-upload-card {
      width: min(560px, 100%);
      max-height: 90vh;
      overflow-y: auto;
      border-radius: 12px;
      background: var(--bg-chrome, #11141c);
      border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.16));
      box-shadow: var(--shadow-float, 0 20px 54px rgba(0, 0, 0, 0.55));
      color: var(--text-primary);
      font-family: ${UI_SANS};
      padding: 16px 18px;
      display: flex;
      flex-direction: column;
      gap: 11px;
    }
    .obs-upload-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .obs-upload-title {
      font-size: 14.5px;
      font-weight: 600;
      margin: 0;
    }
    .obs-upload-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px 10px;
    }
    .obs-upload-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .obs-upload-input,
    .obs-upload-select,
    .obs-upload-textarea {
      width: 100%;
      box-sizing: border-box;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.04));
      color: var(--text-primary);
      font-family: ${UI_SANS};
      font-size: 12px;
      padding: 6px 8px;
    }
    .obs-upload-textarea {
      font-family: ${UI_MONO};
      font-size: 11px;
      min-height: 126px;
      resize: vertical;
      line-height: 1.45;
    }
    .obs-upload-err {
      padding: 7px 10px;
      border-radius: 7px;
      font-size: 11.5px;
      background: rgba(244, 63, 94, 0.14);
      border: 1px solid rgba(244, 63, 94, 0.45);
      color: #fda4af;
    }
    [data-theme='light'] .obs-upload-err {
      background: rgba(225, 29, 72, 0.09);
      color: #9f1239;
    }
    .obs-upload-err[hidden] {
      display: none !important;
    }
    .obs-upload-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 4px;
    }
    .obs-upload-actions {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .obs-btn-sec,
    .obs-btn-pri {
      height: 29px;
      padding: 0 12px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .obs-btn-sec {
      border: 1px solid var(--border-strong);
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .obs-btn-pri {
      border: 1px solid var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .obs-btn-pri:hover {
      filter: brightness(1.08);
    }
  
    @media (prefers-reduced-motion: reduce) {
      button.obs-picker-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export async function copyBibtexSafe(bibtex: string): Promise<boolean> {
  if (typeof bibtex !== 'string' || !bibtex) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(bibtex);
      return true;
    } catch {
      // fallback below
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement('textarea');
    ta.value = bibtex;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta?.remove();
  }
}

export interface ObsOverlaySelection {
  survey: ObsSurvey | null;
  subSample: string | null;
}

export interface ObsOverlayPickerOptions {
  label: string;
  domains: ObsDomain[];
  defaultUploadDomain?: ObsDomain;
  showSubsamplePills?: boolean;
  onChange: (selection: ObsOverlaySelection) => void;
}

const DEFAULT_CSV_TEMPLATES: Record<ObsDomain, string> = {
  cgm_radial: [
    '# Custom CGM Observational Table (comma or tab separated)',
    '# citation: Custom Survey (2026)',
    'b_kpc,log_n,y_err_lo,y_err_hi,limit,ion,label',
    '25,14.72,0.10,0.09,=,OVI,QSO-01',
    '58,14.45,0.12,0.11,=,OVI,QSO-02',
    '96,14.18,0.14,0.13,=,OVI,QSO-03',
    '142,13.80,0.15,0.15,<,OVI,QSO-04',
  ].join('\n'),
  cgm_covering: [
    '# Custom Covering Fraction Table',
    'b_kpc,fc,y_err_lo,y_err_hi,limit,ion,label',
    '35,0.88,0.11,0.08,=,OVI,Inner',
    '90,0.70,0.13,0.12,=,OVI,Mid',
    '155,0.40,0.15,0.15,=,OVI,Outer',
  ].join('\n'),
  icm_profile: [
    '# Custom ICM Radial Entropy Table',
    'r_over_r500,k_kev_cm2,y_err_lo,y_err_hi,limit,ion,label',
    '0.02,22,7,10,=,K,Core',
    '0.10,110,25,35,=,K,Inner',
    '0.40,460,100,130,=,K,Mid',
    '0.90,1150,240,300,=,K,R500',
  ].join('\n'),
  sz_scaling: [
    '# Custom Scaling Relation Table',
    'log_m500,log_y500,y_err_lo,y_err_hi,limit,label',
    '13.5,-6.60,0.14,0.13,=,Group-Bin',
    '14.2,-5.28,0.10,0.10,=,LowM-Cluster',
    '14.8,-4.20,0.09,0.09,=,Rich-Cluster',
  ].join('\n'),
};

const VALID_OBS_DOMAINS = new Set<ObsDomain>([
  'cgm_radial',
  'cgm_covering',
  'icm_profile',
  'sz_scaling',
]);

function normalizeObsSurvey(raw: unknown): ObsSurvey | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  if (!id) return null;
  const isCustom = Boolean(rec.is_custom);
  const rawDomain = typeof rec.domain === 'string' ? (rec.domain.trim() as ObsDomain) : null;
  const domain: ObsDomain | null =
    rawDomain && VALID_OBS_DOMAINS.has(rawDomain)
      ? rawDomain
      : isCustom
        ? 'cgm_radial'
        : null;
  if (!domain) return null;
  const rawName = typeof rec.name === 'string' ? rec.name.trim() : '';
  const rawShort = typeof rec.short_label === 'string' ? rec.short_label.trim() : '';
  const name = rawName || rawShort || id;
  const shortLabel = rawShort || rawName || id;
  const ions = Array.isArray(rec.ions)
    ? rec.ions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const subSamples = Array.isArray(rec.sub_samples)
    ? rec.sub_samples.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      )
    : [];
  const points = Array.isArray(rec.points)
    ? rec.points
        .filter(
          (p): p is ObsPoint =>
            Boolean(p) &&
            typeof p === 'object' &&
            !Array.isArray(p) &&
            Number.isFinite((p as ObsPoint).x) &&
            Number.isFinite((p as ObsPoint).y),
        )
        .map((p) => {
          const lf = p.limit_flag;
          const limit_flag: ObsPoint['limit_flag'] =
            lf === 'detection' || lf === 'upper_limit' || lf === 'lower_limit'
              ? lf
              : 'detection';
          return lf === limit_flag ? p : { ...p, limit_flag };
        })
    : [];
  const bands = Array.isArray(rec.bands)
    ? rec.bands.filter(
        (b): b is ObsEnvelopeBand =>
          Boolean(b) &&
          typeof b === 'object' &&
          !Array.isArray(b) &&
          Array.isArray((b as ObsEnvelopeBand).band_x) &&
          Array.isArray((b as ObsEnvelopeBand).band_lo) &&
          Array.isArray((b as ObsEnvelopeBand).band_med) &&
          Array.isArray((b as ObsEnvelopeBand).band_hi),
      )
    : [];
  return {
    id,
    name,
    short_label: shortLabel,
    citation: typeof rec.citation === 'string' ? rec.citation.trim() : '',
    bibcode: typeof rec.bibcode === 'string' ? rec.bibcode.trim() : '',
    doi: typeof rec.doi === 'string' ? rec.doi : null,
    bibtex: typeof rec.bibtex === 'string' ? rec.bibtex : '',
    redshift_range: typeof rec.redshift_range === 'string' ? rec.redshift_range.trim() : '',
    domain,
    x_label: typeof rec.x_label === 'string' ? rec.x_label : '',
    y_label: typeof rec.y_label === 'string' ? rec.y_label : '',
    x_unit: typeof rec.x_unit === 'string' ? rec.x_unit : '',
    x_alt_unit: typeof rec.x_alt_unit === 'string' ? rec.x_alt_unit : null,
    y_unit: typeof rec.y_unit === 'string' ? rec.y_unit : '',
    ions,
    sub_samples: subSamples,
    is_custom: isCustom,
    points,
    bands,
  };
}

function normalizeObsSurveyList(raw: unknown): ObsSurvey[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ObsSurvey[] = [];
  for (const item of raw) {
    const normalized = normalizeObsSurvey(item);
    if (!normalized || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    out.push(normalized);
  }
  return out;
}

const bibtexResetTimers = new WeakMap<HTMLButtonElement, number>();

export class ObsOverlayPicker {
  readonly btnEl: HTMLButtonElement;
  private popoverEl: HTMLElement;
  private readonly opts: ObsOverlayPickerOptions;
  private surveys: ObsSurvey[] = normalizeObsSurveyList(getCachedObsSurveys());
  private selectedId: string | null = null;
  private selectedSubSample: string | null = null;
  private isOpen = false;
  private loadingSurveys = false;
  private disposed = false;
  private openGen = 0;
  private unsubSurveys: (() => void) | null = null;
  private closeActiveUploadModal: (() => void) | null = null;
  private btnClickHandler: (e: MouseEvent) => void;
  private btnKeyDownHandler: (e: KeyboardEvent) => void;
  private popoverKeyDownHandler: (e: KeyboardEvent) => void;
  private popoverFocusOutHandler: (e: FocusEvent) => void;
  private docClickHandler: (e: MouseEvent) => void;
  private keyDownHandler: (e: KeyboardEvent) => void;
  private resizeHandler: () => void;

  constructor(opts: ObsOverlayPickerOptions) {
    ensureObsOverlayStyles();
    this.opts = opts;

    this.btnEl = document.createElement('button');
    this.btnEl.type = 'button';
    this.btnEl.className = 'obs-picker-btn';
    this.btnEl.setAttribute('data-obs-picker', opts.label.toLowerCase().replace(/\s+/g, '-'));
    this.btnEl.setAttribute('aria-haspopup', 'true');
    this.btnEl.setAttribute('aria-expanded', 'false');
    this.btnEl.dataset.tipTitle = 'Observational Benchmarks Overlay';
    this.btnEl.dataset.tip =
      'Overlay published HST/COS, ACCEPT, or Planck literature datasets or upload a custom CSV/TSV.';
    this.btnEl.dataset.tipPhysics = 'COS-Halos ,  COS-GASS ,  ACCEPT ,  KS-test scorecard';

    this.popoverEl = document.createElement('div');
    this.popoverEl.className = 'obs-popover';
    this.popoverEl.hidden = true;
    this.popoverEl.setAttribute('role', 'dialog');
    this.popoverEl.setAttribute('aria-label', `${opts.label} selector`);

    this.docClickHandler = (e: MouseEvent) => {
      if (!this.isOpen) return;
      const t = e.target as Node | null;
      if (t && (this.btnEl.contains(t) || this.popoverEl.contains(t))) return;
      this.close();
    };

    this.keyDownHandler = (e: KeyboardEvent) => {
      if (this.isOpen && e.key === 'Escape' && !e.defaultPrevented && !hasOpenModalOverlay(this.popoverEl)) {
        consumeEscapeEvent(e);
        this.close();
        this.btnEl.focus();
      }
    };

    this.resizeHandler = () => {
      if (this.isOpen && !this.disposed) this.positionPopover();
    };

    this.popoverKeyDownHandler = (e: KeyboardEvent) => {
      if (!this.isOpen || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
        return;
      }
      const items = this.getPopoverFocusableButtons();
      if (items.length === 0) return;
      e.preventDefault();
      const active = document.activeElement as HTMLElement | null;
      const idx = active ? items.indexOf(active as HTMLButtonElement) : -1;
      let nextIdx = 0;
      if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = items.length - 1;
      } else if (e.key === 'ArrowDown') {
        nextIdx = idx < 0 ? 0 : (idx + 1) % items.length;
      } else {
        nextIdx = idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length;
      }
      items[nextIdx]?.focus({ preventScroll: true });
    };

    this.popoverFocusOutHandler = (e: FocusEvent) => {
      if (!this.isOpen) return;
      const next = e.relatedTarget;
      if (
        next &&
        typeof Node !== 'undefined' &&
        next instanceof Node &&
        !this.popoverEl.contains(next) &&
        !this.btnEl.contains(next)
      ) {
        this.close();
      }
    };

    this.btnClickHandler = (e: MouseEvent) => {
      e.stopPropagation();
      uisfx.play('click');
      if (this.isOpen) this.close();
      else this.open();
    };

    this.btnKeyDownHandler = (e: KeyboardEvent) => {
      if (this.disposed || this.isOpen || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) {
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      this.open();
      const items = this.getPopoverFocusableButtons();
      if (items.length > 0) {
        const target = e.key === 'ArrowUp' ? items[items.length - 1] : items[0];
        target?.focus({ preventScroll: true });
      }
    };

    this.btnEl.addEventListener('click', this.btnClickHandler);
    this.btnEl.addEventListener('keydown', this.btnKeyDownHandler);
    this.popoverEl.addEventListener('keydown', this.popoverKeyDownHandler);
    this.popoverEl.addEventListener('focusout', this.popoverFocusOutHandler);

    this.unsubSurveys = subscribeObsSurveys((list) => {
      if (this.disposed) return;
      this.surveys = normalizeObsSurveyList(list);
      this.loadingSurveys = false;
      if (this.isOpen) this.renderPopover();
      this.syncButtonLabel();
    });

    this.syncButtonLabel();
    if (this.surveys.length === 0) {
      this.loadingSurveys = true;
    }
    void fetchObsSurveys()
      .catch(() => {
        // handled gracefully if offline
      })
      .finally(() => {
        if (this.disposed) return;
        this.loadingSurveys = false;
        if (this.isOpen) this.renderPopover();
      });
  }

  private getPopoverFocusableButtons(): HTMLButtonElement[] {
    return Array.from(
      this.popoverEl.querySelectorAll<HTMLButtonElement>(
        '[data-obs-select]:not(:disabled), [data-obs-sub]:not(:disabled), [data-obs-open-upload]:not(:disabled)',
      ),
    ).filter((btn) => !btn.hidden);
  }

  getSelection(): ObsOverlaySelection {
    const survey = this.selectedId
      ? this.surveys.find((s) => s.id === this.selectedId) ?? null
      : null;
    return { survey, subSample: survey ? this.selectedSubSample : null };
  }

  setSelection(surveyId: string | null, subSample: string | null = null, emit = true): void {
    if (this.disposed) return;
    this.selectedId = surveyId;
    this.selectedSubSample = surveyId ? subSample : null;
    this.syncButtonLabel();
    if (this.isOpen) this.renderPopover();
    if (emit) {
      this.opts.onChange(this.getSelection());
    }
  }

  private getFilteredSurveys(): ObsSurvey[] {
    const allowed = new Set(this.opts.domains);
    return this.surveys.filter((s) => allowed.has(s.domain) || s.is_custom);
  }

  private syncButtonLabel(): void {
    const active = this.selectedId
      ? this.surveys.find((s) => s.id === this.selectedId) ?? null
      : null;
    this.btnEl.classList.toggle('active', Boolean(active));
    if (active) {
      const short = active.short_label.replace(/\s*\([^)]*\)$/, '');
      const subTag =
        this.selectedSubSample && this.selectedSubSample !== 'All'
          ? ` ${this.selectedSubSample}`
          : '';
      this.btnEl.innerHTML = `<span class="obs-picker-dot" aria-hidden="true"></span><span>${escapeHtml(short)}${escapeHtml(subTag)}</span><span class="obs-picker-caret" aria-hidden="true">▾</span>`;
      const citSuffix = active.citation ? ` (${active.citation})` : '';
      this.btnEl.setAttribute('data-tooltip', `Active Overlay: ${active.name}${citSuffix}`);
    } else {
      this.btnEl.innerHTML = `<span>${escapeHtml(this.opts.label)}</span><span class="obs-picker-caret" aria-hidden="true">▾</span>`;
      this.btnEl.setAttribute('data-tooltip', 'Overlay literature observational benchmarks or upload custom CSV/TSV');
    }
  }

  open(): void {
    if (this.isOpen || this.disposed) return;
    this.isOpen = true;
    this.openGen += 1;
    const gen = this.openGen;
    this.btnEl.setAttribute('aria-expanded', 'true');
    if (!this.popoverEl.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.popoverEl);
    }
    if (this.surveys.length === 0) {
      this.loadingSurveys = true;
    }
    this.renderPopover();
    this.popoverEl.hidden = false;
    this.positionPopover();
    document.addEventListener('mousedown', this.docClickHandler);
    document.addEventListener('keydown', this.keyDownHandler, true);
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.resizeHandler, { passive: true });
    }
    const activeItem =
      this.popoverEl.querySelector<HTMLButtonElement>('.obs-pop-item.active') ??
      this.getPopoverFocusableButtons()[0];
    activeItem?.focus({ preventScroll: true });
    if (this.surveys.length === 0) {
      void fetchObsSurveys(true)
        .catch(() => {})
        .finally(() => {
          if (this.disposed || !this.isOpen || gen !== this.openGen) return;
          this.loadingSurveys = false;
          this.renderPopover();
        });
    }
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.openGen += 1;
    this.btnEl.setAttribute('aria-expanded', 'false');
    this.popoverEl.hidden = true;
    document.removeEventListener('mousedown', this.docClickHandler);
    document.removeEventListener('keydown', this.keyDownHandler, true);
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.resizeHandler);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.closeActiveUploadModal?.();
    this.closeActiveUploadModal = null;
    this.disposed = true;
    this.close();
    this.btnEl.removeEventListener('click', this.btnClickHandler);
    this.btnEl.removeEventListener('keydown', this.btnKeyDownHandler);
    this.popoverEl.removeEventListener('keydown', this.popoverKeyDownHandler);
    this.popoverEl.removeEventListener('focusout', this.popoverFocusOutHandler);
    this.unsubSurveys?.();
    this.unsubSurveys = null;
    this.surveys = [];
    this.popoverEl.remove();
  }

  private positionPopover(): void {
    const br = this.btnEl.getBoundingClientRect();
    const popW = Math.max(272, this.popoverEl.offsetWidth || 280);
    const popH = this.popoverEl.offsetHeight || 260;
    const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 768;
    const brLeft = Number.isFinite(br.left) ? br.left : 10;
    const brRight = Number.isFinite(br.right) ? br.right : brLeft;
    const brTop = Number.isFinite(br.top) ? br.top : 10;
    const brBottom = Number.isFinite(br.bottom) ? br.bottom : brTop;
    let left = brLeft;
    if (left + popW > vw - 10) {
      left = Math.max(10, brRight - popW);
    }
    let top = brBottom + 5;
    if (top + popH > vh - 10 && brTop - popH - 6 > 10) {
      top = brTop - popH - 5;
    }
    this.popoverEl.style.left = `${Math.round(Math.max(0, left))}px`;
    this.popoverEl.style.top = `${Math.round(Math.max(0, top))}px`;
  }

  private renderPopover(): void {
    const prevActive =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusRestore: { attr: string; value: string } | null =
      prevActive && this.popoverEl.contains(prevActive)
        ? prevActive.hasAttribute('data-obs-select')
          ? { attr: 'data-obs-select', value: prevActive.getAttribute('data-obs-select') ?? '' }
          : prevActive.hasAttribute('data-obs-sub')
            ? { attr: 'data-obs-sub', value: prevActive.getAttribute('data-obs-sub') ?? '' }
            : prevActive.hasAttribute('data-obs-open-upload')
              ? { attr: 'data-obs-open-upload', value: prevActive.getAttribute('data-obs-open-upload') ?? '' }
              : null
        : null;

    const list = this.getFilteredSurveys();
    const activeSurvey = this.selectedId
      ? list.find((s) => s.id === this.selectedId) ?? null
      : null;

    const itemsHtml = [
      `
        <button type="button" class="obs-pop-item${!this.selectedId ? ' active' : ''}" data-obs-select=""${!this.selectedId ? ' aria-current="true"' : ''}>
          <div class="obs-pop-row">
            <span class="obs-pop-title">Off (Simulation Only)</span>
            <span class="obs-pop-tag">None</span>
          </div>
        </button>
      `,
      ...list.map((s) => {
        const isAct = this.selectedId === s.id;
        const ionsBadge = s.ions.length > 0 ? s.ions.slice(0, 4).join(' ') : s.y_unit || 'Table';
        const tag = s.is_custom ? 'Custom' : s.redshift_range ? `z ${s.redshift_range}` : 'Survey';
        const metaParts = [ionsBadge, `${s.points.length} pts`];
        if (s.bibcode) metaParts.push(s.bibcode);
        return `
          <button type="button" class="obs-pop-item${isAct ? ' active' : ''}" data-obs-select="${escapeHtml(s.id)}"${isAct ? ' aria-current="true"' : ''}>
            <div class="obs-pop-row">
              <span class="obs-pop-title">${escapeHtml(s.short_label)}</span>
              <span class="obs-pop-tag">${escapeHtml(tag)}</span>
            </div>
            <div class="obs-pop-sub">${escapeHtml(metaParts.join(', '))}</div>
          </button>
        `;
      }),
    ].join('');

    const visibleSubsamples = (activeSurvey?.sub_samples ?? []).filter(
      (sub) => sub !== 'fc' && sub !== 'azimuthal' && sub !== 'All',
    );
    const subHtml =
      this.opts.showSubsamplePills !== false && activeSurvey && visibleSubsamples.length >= 2
        ? `
          <div class="obs-pop-subsamples">
            <span class="obs-pop-sub-lbl">Subsample:</span>
            ${['All', ...visibleSubsamples]
              .map((sub) => {
                const isAct =
                  (sub === 'All' && !this.selectedSubSample) || this.selectedSubSample === sub;
                return `<button type="button" class="obs-sub-pill${isAct ? ' active' : ''}" data-obs-sub="${escapeHtml(sub)}" aria-pressed="${String(isAct)}">${escapeHtml(sub)}</button>`;
              })
              .join('')}
          </div>
        `
        : '';

    const isColdLoading = this.loadingSurveys && list.length === 0;
    const emptyHtml =
      !isColdLoading && list.length === 0
        ? '<div class="obs-pop-sub" style="padding:6px 8px;" role="status" data-obs-empty>No observational benchmarks available.</div>'
        : '';
    const skeletonHtml = isColdLoading
      ? renderSkeletonCardStack({
          label: 'Loading observational benchmarks',
          cards: [
            { titleWidth: 56, lineWidths: [82], compact: true },
            { titleWidth: 44, lineWidths: [74], compact: true },
            { titleWidth: 50, lineWidths: [68], compact: true },
          ],
        })
      : '';

    this.popoverEl.innerHTML = `
      <div class="obs-pop-head">
        <span>Observational Benchmarks</span>
        <span>${isColdLoading ? 'Syncing…' : `${list.length} available`}</span>
      </div>
      <div>${itemsHtml}${emptyHtml}${skeletonHtml}</div>
      ${subHtml}
      <div class="obs-pop-sep"></div>
      <button type="button" class="obs-pop-upload-btn" data-obs-open-upload>
        <span>+ Upload Custom CSV / TSV...</span>
      </button>
    `;

    this.popoverEl.querySelectorAll<HTMLButtonElement>('[data-obs-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.disposed) return;
        const nextId = btn.dataset.obsSelect || null;
        uisfx.play('select');
        const nextSurvey = nextId ? list.find((s) => s.id === nextId) ?? null : null;
        // Default ICM profile overlays to SCC if available, otherwise All
        let nextSub: string | null = null;
        if (nextSurvey && nextSurvey.domain === 'icm_profile' && nextSurvey.sub_samples.includes('SCC')) {
          nextSub = null; // Show both SCC + NCC bands cleanly by default
        }
        this.selectedId = nextId;
        this.selectedSubSample = nextSub;
        this.syncButtonLabel();
        this.opts.onChange(this.getSelection());
        this.close();
        if (!this.disposed) {
          this.btnEl.focus({ preventScroll: true });
        }
      });
    });

    this.popoverEl.querySelectorAll<HTMLButtonElement>('[data-obs-sub]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        if (this.disposed) return;
        e.stopPropagation();
        const raw = btn.dataset.obsSub || 'All';
        uisfx.play('click');
        this.selectedSubSample = raw === 'All' ? null : raw;
        this.syncButtonLabel();
        this.renderPopover();
        this.opts.onChange(this.getSelection());
      });
    });

    this.popoverEl
      .querySelector<HTMLButtonElement>('[data-obs-open-upload]')
      ?.addEventListener('click', (e) => {
        if (this.disposed) return;
        e.stopPropagation();
        this.close();
        this.openUploadModal();
      });

    if (focusRestore) {
      const target = this.getPopoverFocusableButtons().find(
        (btn) => (btn.getAttribute(focusRestore.attr) ?? '') === focusRestore.value && btn.hasAttribute(focusRestore.attr),
      );
      target?.focus({ preventScroll: true });
    }

    this.positionPopover();
  }

  openUploadModal(): void {
    if (this.disposed) return;
    this.closeActiveUploadModal?.();
    this.closeActiveUploadModal = null;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const defaultDomain = this.opts.defaultUploadDomain ?? this.opts.domains[0] ?? 'cgm_radial';
    const backdrop = document.createElement('div');
    backdrop.className = 'obs-upload-backdrop';
    const rawCurated = getCuratedLiteratureTables();
    const curatedTables = Array.isArray(rawCurated)
      ? rawCurated.filter((t) => {
          if (!t || typeof t !== 'object') return false;
          const { id, title: entryTitle } = t as { id?: unknown; title?: unknown };
          return typeof id === 'string' && typeof entryTitle === 'string';
        })
      : [];
    const curatedOptionsHtml = curatedTables
      .map(
        (t) =>
          `<option value="${escapeHtml(t.id)}">${escapeHtml(t.title)} (${escapeHtml(typeof t.regime === 'string' ? t.regime : '')})</option>`,
      )
      .join('');

    backdrop.setAttribute('data-obs-upload-modal', '');
    backdrop.innerHTML = `
      <div class="obs-upload-card" role="dialog" aria-modal="true" aria-label="Upload Custom Observational Table">
        <div class="obs-upload-head">
          <h3 class="obs-upload-title">Upload Observational / Literature Table</h3>
          <button type="button" class="obs-btn-sec" data-obs-up-close style="height:24px;padding:0 8px;">Close</button>
        </div>
        <div class="obs-upload-grid">
          <label class="obs-upload-field">
            <span>Survey / Table Name</span>
            <input type="text" class="obs-upload-input" data-obs-up-name value="Custom Obs Table" placeholder="e.g. MEGA-CGM 2026" />
          </label>
          <label class="obs-upload-field">
            <span>Chart Domain</span>
            <select class="obs-upload-select" data-obs-up-domain>
              <option value="cgm_radial"${defaultDomain === 'cgm_radial' ? ' selected' : ''}>CGM Radial / Azimuthal</option>
              <option value="cgm_covering"${defaultDomain === 'cgm_covering' ? ' selected' : ''}>CGM Covering Fraction</option>
              <option value="icm_profile"${defaultDomain === 'icm_profile' ? ' selected' : ''}>ICM Thermodynamic Profile</option>
              <option value="sz_scaling"${defaultDomain === 'sz_scaling' ? ' selected' : ''}>Scaling Relation (SZ / Halo)</option>
            </select>
          </label>
          <label class="obs-upload-field">
            <span>Default Ion / Quantity (optional)</span>
            <input type="text" class="obs-upload-input" data-obs-up-ion placeholder="e.g. OVI, HI, K, Y500" />
          </label>
          <label class="obs-upload-field">
            <span>Citation / Reference (optional)</span>
            <input type="text" class="obs-upload-input" data-obs-up-cit placeholder="Author et al. 2026, ApJ" />
          </label>
        </div>
        <label class="obs-upload-field">
          <span>Curated Literature Starter (optional — prefills table with ADS provenance)</span>
          <select class="obs-upload-select" data-obs-up-curated>
            <option value="">— Paste custom CSV / TSV / Markdown / JSON below —</option>
            ${curatedOptionsHtml}
          </select>
        </label>
        <label class="obs-upload-field">
          <span>CSV, TSV, Markdown Pipe Table, or JSON (supports +/- error bars, +hi -lo, and &lt;/&gt; limits)</span>
          <textarea class="obs-upload-textarea" data-obs-up-csv>${escapeHtml(DEFAULT_CSV_TEMPLATES[defaultDomain])}</textarea>
        </label>
        <div class="obs-upload-err" data-obs-up-err role="alert" aria-live="polite" hidden></div>
        <div class="obs-upload-footer">
          <button type="button" class="obs-btn-sec" data-obs-up-file-btn>Load File...</button>
          <input type="file" accept=".csv,.tsv,.txt,.md,.markdown,.json" data-obs-up-file hidden tabindex="-1" aria-hidden="true" />
          <div class="obs-upload-actions">
            <button type="button" class="obs-btn-sec" data-obs-up-cancel>Cancel</button>
            <button type="button" class="obs-btn-pri" data-obs-up-submit>Ingest &amp; Overlay</button>
          </div>
        </div>
      </div>
    `;

    let closed = false;
    const uploadAc = new AbortController();
    const focusTrap = new ModalFocusTrap(backdrop);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        consumeEscapeEvent(e);
        closeModal();
      }
    };

    const isFocusableTarget = (el: HTMLElement | null): el is HTMLElement =>
      Boolean(
        el &&
          el.isConnected &&
          !this.popoverEl.contains(el) &&
          !el.closest('[hidden], [inert]') &&
          !el.hasAttribute('disabled'),
      );

    const closeModal = (restoreFocus = true) => {
      if (closed) return;
      closed = true;
      uploadAc.abort();
      focusTrap.destroy();
      if (this.closeActiveUploadModal === disposeModal) {
        this.closeActiveUploadModal = null;
      }
      window.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      if (restoreFocus) {
        const target = isFocusableTarget(previousFocus) ? previousFocus : this.btnEl;
        if (target && target.isConnected) {
          target.focus({ preventScroll: true });
        }
      }
    };

    const disposeModal = () => closeModal(false);
    this.closeActiveUploadModal = disposeModal;

    window.addEventListener('keydown', onKeyDown, true);
    focusTrap.activate({ focusFirst: false });

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
    backdrop.querySelector('[data-obs-up-close]')?.addEventListener('click', () => closeModal());
    backdrop.querySelector('[data-obs-up-cancel]')?.addEventListener('click', () => closeModal());

    const nameInput = backdrop.querySelector<HTMLInputElement>('[data-obs-up-name]')!;
    const domainSelect = backdrop.querySelector<HTMLSelectElement>('[data-obs-up-domain]')!;
    const ionInput = backdrop.querySelector<HTMLInputElement>('[data-obs-up-ion]')!;
    const citInput = backdrop.querySelector<HTMLInputElement>('[data-obs-up-cit]')!;
    const curatedSelect = backdrop.querySelector<HTMLSelectElement>('[data-obs-up-curated]')!;
    const csvArea = backdrop.querySelector<HTMLTextAreaElement>('[data-obs-up-csv]')!;
    const fileBtn = backdrop.querySelector<HTMLButtonElement>('[data-obs-up-file-btn]')!;
    const fileInput = backdrop.querySelector<HTMLInputElement>('[data-obs-up-file]')!;
    const errBox = backdrop.querySelector<HTMLElement>('[data-obs-up-err]')!;
    const submitBtn = backdrop.querySelector<HTMLButtonElement>('[data-obs-up-submit]')!;

    fileBtn.addEventListener('click', () => {
      fileInput.click();
    });

    curatedSelect.addEventListener('change', () => {
      const selected = curatedTables.find((t) => t.id === curatedSelect.value);
      if (!selected) return;
      nameInput.value = selected.title;
      domainSelect.value = selected.provenance?.domain ?? defaultDomain;
      ionInput.value = selected.defaultMapping?.defaultIon ?? '';
      citInput.value = selected.provenance?.citation ?? '';
      csvArea.value = exportLiteratureTableToCsv(selected, { includeProvenanceComments: true });
      errBox.hidden = true;
    });

    domainSelect.addEventListener('change', () => {
      const dom = domainSelect.value as ObsDomain;
      if (DEFAULT_CSV_TEMPLATES[dom]) {
        csvArea.value = DEFAULT_CSV_TEMPLATES[dom];
      }
    });

    fileInput.addEventListener('change', () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      if (!nameInput.value.trim() || nameInput.value === 'Custom Obs Table') {
        nameInput.value = f.name.replace(/\.(csv|tsv|txt|md|markdown|json)$/i, '');
      }
      void f
        .text()
        .then((txt) => {
          if (closed || this.disposed || uploadAc.signal.aborted) return;
          errBox.hidden = true;
          csvArea.value = txt;
        })
        .catch((err) => {
          if (closed || this.disposed || uploadAc.signal.aborted) return;
          const msg = err instanceof Error ? err.message : String(err);
          errBox.textContent = `Failed to read file: ${msg}`;
          errBox.hidden = false;
        });
    });

    submitBtn.addEventListener('click', () => {
      if (closed || this.disposed || uploadAc.signal.aborted) return;
      errBox.hidden = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Parsing...';

      let uploadCsv = csvArea.value;
      let uploadName = nameInput.value.trim() || 'Custom Obs Table';
      let uploadCitation = citInput.value.trim() || undefined;
      const uploadDomain = domainSelect.value as ObsDomain;
      const uploadIon = ionInput.value.trim() || undefined;

      try {
        const detectedFmt = detectLiteratureTableFormat(uploadCsv);
        const hasInlineLitSyntax =
          detectedFmt === 'markdown' ||
          detectedFmt === 'json' ||
          /(?:\+\/-|±|\\pm|\+\d[^\s,]*\s+-\d)/.test(uploadCsv);
        if (hasInlineLitSyntax) {
          const converted = convertLiteratureTableToObsUploadCsv(uploadCsv, {
            title: uploadName !== 'Custom Obs Table' ? uploadName : undefined,
            domain: uploadDomain,
            defaultIon: uploadIon,
            citation: uploadCitation,
          });
          uploadCsv = converted.csvText;
          if (uploadName === 'Custom Obs Table' && converted.title) {
            uploadName = converted.title;
          }
          if (!uploadCitation && converted.citation) {
            uploadCitation = converted.citation;
          }
        }
      } catch (err) {
        errBox.textContent = err instanceof Error ? err.message : String(err);
        errBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Ingest & Overlay';
        return;
      }

      void uploadObsSurvey({
        name: uploadName,
        csv_text: uploadCsv,
        domain: uploadDomain,
        ion: uploadIon,
        citation: uploadCitation,
      })
        .then((survey) => {
          if (closed || this.disposed || uploadAc.signal.aborted) return;
          const normalized = normalizeObsSurvey(survey);
          if (!normalized) {
            errBox.textContent = 'Uploaded survey payload was invalid.';
            errBox.hidden = false;
            return;
          }
          uisfx.play('select');
          this.selectedId = normalized.id;
          this.selectedSubSample = null;
          this.syncButtonLabel();
          this.opts.onChange({ survey: normalized, subSample: null });
          closeModal();
        })
        .catch((err) => {
          if (closed || this.disposed || uploadAc.signal.aborted) return;
          errBox.textContent = err instanceof Error ? err.message : String(err);
          errBox.hidden = false;
        })
        .finally(() => {
          if (closed || this.disposed || uploadAc.signal.aborted) return;
          submitBtn.disabled = false;
          submitBtn.textContent = 'Ingest & Overlay';
        });
    });

    document.body.appendChild(backdrop);
    nameInput.focus({ preventScroll: true });
  }
}

// ============================================================================
// Shared Canvas Overlay Renderers (CVD-Safe Markers, Error Bars, Limit Arrows)
// ============================================================================

export interface ObsScreenHit {
  pt: ObsPoint;
  sx: number;
  sy: number;
  survey: ObsSurvey;
}

export interface ObsDrawPalette {
  isLight: boolean;
  primaryStroke: string;
  primaryFill: string;
  secondaryStroke: string;
  secondaryFill: string;
  bandFill: string;
  bandStroke: string;
  bandAltFill: string;
  bandAltStroke: string;
  cardBg: string;
}

export function getObsDrawPalette(isLight: boolean, cvd = false): ObsDrawPalette {
  if (cvd) {
    return isLight
      ? {
          isLight: true,
          primaryStroke: '#b84c00', // Okabe-Ito vermilion
          primaryFill: '#d55e00',
          secondaryStroke: '#005285', // Okabe-Ito blue
          secondaryFill: '#0072b2',
          bandFill: 'rgba(213, 94, 0, 0.12)',
          bandStroke: 'rgba(184, 76, 0, 0.52)',
          bandAltFill: 'rgba(0, 114, 178, 0.11)',
          bandAltStroke: 'rgba(0, 82, 133, 0.50)',
          cardBg: '#fcfcf9',
        }
      : {
          isLight: false,
          primaryStroke: '#ff8a4c',
          primaryFill: '#e69f00',
          secondaryStroke: '#56b4e9',
          secondaryFill: '#56b4e9',
          bandFill: 'rgba(230, 159, 0, 0.15)',
          bandStroke: 'rgba(230, 159, 0, 0.58)',
          bandAltFill: 'rgba(86, 180, 233, 0.14)',
          bandAltStroke: 'rgba(86, 180, 233, 0.55)',
          cardBg: '#101218',
        };
  }
  return isLight
    ? {
        isLight: true,
        primaryStroke: '#be123c', // crisp crimson rose (high WCAG contrast on alabaster)
        primaryFill: '#e11d48',
        secondaryStroke: '#0f766e', // deep teal for Passive / NCC
        secondaryFill: '#0d9488',
        bandFill: 'rgba(225, 29, 72, 0.11)',
        bandStroke: 'rgba(190, 18, 60, 0.48)',
        bandAltFill: 'rgba(13, 148, 136, 0.11)',
        bandAltStroke: 'rgba(15, 118, 110, 0.48)',
        cardBg: '#fcfcf9',
      }
    : {
        isLight: false,
        primaryStroke: '#fb7185', // luminous coral-rose (high contrast on obsidian)
        primaryFill: '#f43f5e',
        secondaryStroke: '#2dd4bf', // crisp teal for Passive / NCC
        secondaryFill: '#14b8a6',
        bandFill: 'rgba(244, 63, 94, 0.15)',
        bandStroke: 'rgba(251, 113, 133, 0.58)',
        bandAltFill: 'rgba(45, 212, 191, 0.14)',
        bandAltStroke: 'rgba(45, 212, 191, 0.55)',
        cardBg: '#101218',
      };
}

export function drawObsEnvelopeBand(
  ctx: CanvasRenderingContext2D,
  band: ObsEnvelopeBand,
  mapX: (xVal: number) => number,
  mapY: (yVal: number) => number,
  pal: ObsDrawPalette,
  opts: {
    isSecondary?: boolean;
    xTransform?: (x: number) => number;
    yTransform?: (y: number) => number;
  } = {},
): void {
  if (
    !band ||
    !Array.isArray(band.band_x) ||
    !Array.isArray(band.band_lo) ||
    !Array.isArray(band.band_hi) ||
    !Array.isArray(band.band_med)
  ) {
    return;
  }
  const n = Math.min(band.band_x.length, band.band_lo.length, band.band_hi.length, band.band_med.length);
  if (n < 2) return;
  const tx = opts.xTransform ?? ((v: number) => v);
  const ty = opts.yTransform ?? ((v: number) => v);
  const pts: Array<{ sx: number; syLo: number; syMed: number; syHi: number }> = [];
  for (let i = 0; i < n; i++) {
    const xv = tx(band.band_x[i]);
    const yLo = ty(band.band_lo[i]);
    const yMed = ty(band.band_med[i]);
    const yHi = ty(band.band_hi[i]);
    if (!Number.isFinite(xv) || !Number.isFinite(yLo) || !Number.isFinite(yMed) || !Number.isFinite(yHi)) {
      continue;
    }
    const sx = mapX(xv);
    const syLo = mapY(yLo);
    const syMed = mapY(yMed);
    const syHi = mapY(yHi);
    if (!Number.isFinite(sx) || !Number.isFinite(syLo) || !Number.isFinite(syMed) || !Number.isFinite(syHi)) {
      continue;
    }
    pts.push({ sx, syLo, syMed, syHi });
  }
  if (pts.length < 2) return;

  ctx.save();
  ctx.fillStyle = opts.isSecondary ? pal.bandAltFill : pal.bandFill;
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i].sx, pts[i].syHi);
    else ctx.lineTo(pts[i].sx, pts[i].syHi);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    ctx.lineTo(pts[i].sx, pts[i].syLo);
  }
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = opts.isSecondary ? pal.bandAltStroke : pal.bandStroke;
  ctx.lineWidth = 1.5;
  ctx.setLineDash(opts.isSecondary ? [5, 3] : [3, 2]);
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i].sx, pts[i].syMed);
    else ctx.lineTo(pts[i].sx, pts[i].syMed);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

export function drawObsPoints(
  ctx: CanvasRenderingContext2D,
  points: ObsPoint[],
  survey: ObsSurvey,
  mapX: (xVal: number) => number,
  mapY: (yVal: number) => number,
  pal: ObsDrawPalette,
  opts: {
    xTransform?: (pt: ObsPoint) => number;
    yTransform?: (y: number) => number;
    yErrTransform?: (y: number, errLo: number, errHi: number) => [number, number];
    hoveredPt?: ObsPoint | null;
    markerRadius?: number;
  } = {},
): ObsScreenHit[] {
  const hits: ObsScreenHit[] = [];
  if (!Array.isArray(points) || points.length === 0) return hits;
  const rBase = opts.markerRadius ?? 4.4;
  const xFn = opts.xTransform ?? ((p: ObsPoint) => p.x);
  const yFn = opts.yTransform ?? ((y: number) => y);

  ctx.save();
  for (const pt of points) {
    if (!pt || typeof pt !== 'object') continue;
    const xVal = xFn(pt);
    const yVal = yFn(pt.y);
    if (!Number.isFinite(xVal) || !Number.isFinite(yVal)) continue;
    const sx = mapX(xVal);
    const sy = mapY(yVal);
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;

    hits.push({ pt, sx, sy, survey });

    const sub = typeof pt.sub_sample === 'string' ? pt.sub_sample.toLowerCase() : '';
    const isSecondary = sub === 'passive' || sub === 'ncc';
    const strokeCol = isSecondary ? pal.secondaryStroke : pal.primaryStroke;
    const fillCol = isSecondary ? pal.secondaryFill : pal.primaryFill;
    const isHov = opts.hoveredPt === pt;
    const r = isHov ? rBase + 1.8 : rBase;

    if (pt.limit_flag === 'detection') {
      // Asymmetric vertical error bar + crisp end caps
      const errLo = Number.isFinite(pt.y_err_lo) ? Math.max(0, pt.y_err_lo) : 0;
      const errHi = Number.isFinite(pt.y_err_hi) ? Math.max(0, pt.y_err_hi) : 0;
      const [yLoVal, yHiVal] = opts.yErrTransform
        ? opts.yErrTransform(pt.y, errLo, errHi)
        : [yVal - errLo, yVal + errHi];
      const syLo = mapY(yLoVal);
      const syHi = mapY(yHiVal);

      if (Number.isFinite(syLo) && Number.isFinite(syHi)) {
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = isHov ? 1.8 : 1.3;
        ctx.beginPath();
        ctx.moveTo(sx, syHi);
        ctx.lineTo(sx, syLo);
        ctx.moveTo(sx - 3, syHi);
        ctx.lineTo(sx + 3, syHi);
        ctx.moveTo(sx - 3, syLo);
        ctx.lineTo(sx + 3, syLo);
        ctx.stroke();
      }

      // CVD-safe marker: diamond for primary (SF/SCC/All), hollow square for secondary (Passive/NCC)
      ctx.beginPath();
      if (isSecondary) {
        const s = r * 0.92;
        ctx.rect(sx - s, sy - s, s * 2, s * 2);
        ctx.fillStyle = pal.cardBg;
        ctx.fill();
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = isHov ? 2.1 : 1.65;
        ctx.stroke();
      } else {
        const d = r * 1.15;
        ctx.moveTo(sx, sy - d);
        ctx.lineTo(sx + d, sy);
        ctx.lineTo(sx, sy + d);
        ctx.lineTo(sx - d, sy);
        ctx.closePath();
        ctx.fillStyle = fillCol;
        ctx.fill();
        ctx.strokeStyle = isHov ? '#ffffff' : pal.cardBg;
        ctx.lineWidth = isHov ? 1.8 : 1.3;
        ctx.stroke();
      }
    } else if (pt.limit_flag === 'upper_limit') {
      // Upper limit: horizontal bar + downward arrow stem + downward triangle (↓)
      const arrowLen = 13;
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = isHov ? 2.0 : 1.45;
      ctx.beginPath();
      ctx.moveTo(sx - 4.5, sy);
      ctx.lineTo(sx + 4.5, sy);
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy + arrowLen);
      ctx.stroke();

      // Downward arrowhead
      ctx.fillStyle = pal.cardBg;
      ctx.beginPath();
      ctx.moveTo(sx, sy + arrowLen + 3.5);
      ctx.lineTo(sx - 3.6, sy + arrowLen - 2.5);
      ctx.lineTo(sx + 3.6, sy + arrowLen - 2.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (pt.limit_flag === 'lower_limit') {
      // Lower limit: horizontal bar + upward arrow stem + upward triangle (↑)
      const arrowLen = 13;
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = isHov ? 2.0 : 1.45;
      ctx.beginPath();
      ctx.moveTo(sx - 4.5, sy);
      ctx.lineTo(sx + 4.5, sy);
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy - arrowLen);
      ctx.stroke();

      // Upward arrowhead
      ctx.fillStyle = pal.cardBg;
      ctx.beginPath();
      ctx.moveTo(sx, sy - arrowLen - 3.5);
      ctx.lineTo(sx - 3.6, sy - arrowLen + 2.5);
      ctx.lineTo(sx + 3.6, sy - arrowLen + 2.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
  return hits;
}

export function resolveObsXAltUnit(survey: Pick<ObsSurvey, 'domain' | 'x_alt_unit'>): string {
  const explicit = survey.x_alt_unit?.trim();
  if (explicit) return explicit;
  switch (survey.domain) {
    case 'icm_profile':
      return 'R_200c';
    case 'sz_scaling':
      return 'log10 M_200c';
    case 'cgm_radial':
    case 'cgm_covering':
    default:
      return 'kpc';
  }
}

export function formatObsPointTooltip(hit: ObsScreenHit): string {
  const { pt, survey } = hit;
  const limPrefix =
    pt.limit_flag === 'upper_limit' ? '< ' : pt.limit_flag === 'lower_limit' ? '> ' : '';
  const hasErrHi = Number.isFinite(pt.y_err_hi);
  const hasErrLo = Number.isFinite(pt.y_err_lo);
  const errStr =
    pt.limit_flag === 'detection'
      ? hasErrHi || hasErrLo
        ? ` (+${hasErrHi ? pt.y_err_hi.toFixed(2) : 'N/A'}/-${hasErrLo ? pt.y_err_lo.toFixed(2) : 'N/A'})`
        : ''
      : pt.limit_flag === 'upper_limit'
        ? ' (Upper Limit)'
        : pt.limit_flag === 'lower_limit'
          ? ' (Lower Limit)'
          : '';
  const nameTag = pt.label ? `${pt.label}, ` : '';
  const subTag = pt.sub_sample && pt.sub_sample !== 'All' ? ` [${pt.sub_sample}]` : '';
  const ionTag = pt.ion ? `${pt.ion} ` : '';
  const xAltUnit = resolveObsXAltUnit(survey);
  const xAltDigits = xAltUnit.toLowerCase() === 'kpc' ? 1 : 2;
  const xAltStr =
    typeof pt.x_alt === 'number' && Number.isFinite(pt.x_alt)
      ? ` (${pt.x_alt.toFixed(xAltDigits)}${xAltUnit ? ` ${xAltUnit}` : ''})`
      : '';
  const xFmt = Number.isFinite(pt.x) ? pt.x.toFixed(2) : 'N/A';
  const yFmt = !Number.isFinite(pt.y)
    ? 'N/A'
    : Math.abs(pt.y) >= 1e-2 && Math.abs(pt.y) < 1e4
      ? pt.y.toFixed(2)
      : pt.y.toExponential(2);
  return `${survey.short_label}${subTag}\n${nameTag}x = ${xFmt} ${survey.x_unit}${xAltStr}, ${ionTag}${limPrefix}${yFmt}${errStr}\n${survey.citation}`;
}

export function renderScorecardIntoElement(
  el: HTMLElement,
  result: ObsCrossmatchResult | null,
  unitSuffix = 'dex',
): void {
  if (
    !result ||
    !Number.isFinite(result.n_det) ||
    !Number.isFinite(result.n_limits) ||
    (result.n_det <= 0 && result.n_limits <= 0)
  ) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const ksDStr = Number.isFinite(result.ks_d) ? result.ks_d.toFixed(2) : 'N/A';
  const ksDDetailStr = Number.isFinite(result.ks_d) ? result.ks_d.toFixed(3) : 'N/A';
  const pStr = Number.isFinite(result.ks_p)
    ? result.ks_p < 0.001
      ? '<0.001'
      : result.ks_p.toFixed(2)
    : 'N/A';
  const pDetailStr = Number.isFinite(result.ks_p) ? result.ks_p.toExponential(2) : 'N/A';
  const chi2Str = Number.isFinite(result.chi2_red) ? result.chi2_red.toFixed(2) : 'N/A';
  const safeUnit = unitSuffix ? ` ${unitSuffix}` : '';
  const offStr = Number.isFinite(result.median_offset)
    ? `${result.median_offset >= 0 ? '+' : ''}${result.median_offset.toFixed(2)}${safeUnit}`
    : 'N/A';
  const madStr = Number.isFinite(result.mad_scatter)
    ? `${result.mad_scatter.toFixed(2)}${safeUnit}`
    : 'N/A';
  const dofStr = Number.isFinite(result.dof) ? String(result.dof) : 'N/A';
  const nSimStr = Number.isFinite(result.n_sim) ? String(result.n_sim) : 'N/A';
  const limFracStr = Number.isFinite(result.limit_satisfaction_frac)
    ? `${(result.limit_satisfaction_frac * 100).toFixed(0)}%`
    : 'N/A';
  el.hidden = false;
  el.setAttribute(
    'data-tooltip',
    [
      `${result.survey_name ?? ''} (${result.survey_citation ?? ''})`,
      `2-Sample KS: D = ${ksDDetailStr}, p = ${pDetailStr} (N_sim=${nSimStr}, N_det=${result.n_det}, N_lim=${result.n_limits})`,
      `Survival-Aware Chi2_nu = ${chi2Str} (dof=${dofStr}, limits satisfied ${limFracStr})`,
      `Median Offset = ${offStr}, MAD Scatter = ${madStr}`,
      `ApJ LaTeX: ${result.latex_row ?? ''}`,
    ].join('\n'),
  );

  el.innerHTML = `
    <span>KS <span class="obs-scorecard-val cgs-math"><var class="cgs-var">D</var>=${ksDStr} <var class="cgs-var">p</var>=${escapeHtml(pStr)}</span></span>
    <span class="obs-scorecard-sep">|</span>
    <span>${formatMathHtml('chi^2_nu')}=<span class="obs-scorecard-val">${chi2Str}</span></span>
    <span class="obs-scorecard-sep">|</span>
    <span>Δ=<span class="obs-scorecard-val">${escapeHtml(offStr)}</span></span>
    <span class="obs-scorecard-sep">|</span>
    <button type="button" class="obs-bibtex-btn" data-obs-copy-bibtex data-tooltip="Copy BibTeX citation & ApJ LaTeX row">BibTeX</button>
  `;

  const btn = el.querySelector<HTMLButtonElement>('[data-obs-copy-bibtex]');
  btn?.addEventListener('click', (e) => {
    e.stopPropagation();
    uisfx.play('click');
    const payload = `${typeof result.bibtex === 'string' ? result.bibtex : ''}\n% ${typeof result.latex_row === 'string' ? result.latex_row : ''}\n`;
    void copyBibtexSafe(payload).then((ok) => {
      if (!btn || !btn.isConnected || !ok) return;
      const prevTimer = bibtexResetTimers.get(btn);
      if (prevTimer !== undefined) window.clearTimeout(prevTimer);
      btn.textContent = 'Copied';
      const timerId = window.setTimeout(() => {
        bibtexResetTimers.delete(btn);
        if (btn.isConnected) btn.textContent = 'BibTeX';
      }, 1200);
      bibtexResetTimers.set(btn, timerId);
    });
  });
}
