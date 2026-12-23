import { runFeedbackCommand, type FeedbackCommand } from '../lib/feedbackReport';
import '../styles/palette-card-shell.css';
import '../styles/command-palette.css';
import { isTauriRuntime, toServerAssetUrl } from '../api/coreClient';
import {
  CATALOG_OBJECTS,
  EMISSION_LINES_12,
  FIELDS,
  NATIVE_BENCHMARK_CLUSTER,
  NATIVE_BENCHMARK_GALAXY,
  SCALE_ORDER,
  SCALES,
  ensureFullCatalogLoaded,
  isFullCatalogLoaded,
} from '../data/catalog';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { cameraPresetsApply } from '../lib/controlRules';
import { settingsStore } from '../state/settings';
import { store } from '../state/store';
import { SCIENCE_WORKFLOWS } from '../state/workflowEngine';
import { listWorkspacePresets } from '../state/workspacePresets';
import {
  WORKSPACES,
  resolveEffectiveSplitLayout,
  workspaceRouter,
  type WorkspaceId,
} from '../state/workspaceRouter';
import type { CosmicObject } from '../types';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { requestUpdateCheck } from '../lib/updateBus';
import { formatShortcutLabel } from '../lib/shortcutKeys';

interface PaletteItem {
  group: string;
  title: string;
  subtitle: string;
  titleLower: string;
  subtitleLower: string;
  haystack: string;
  priority: number;
  run: () => void;
  /** Runs in Explorer without switching to Research first. */
  explorerSafe: boolean;
  /** Hidden from results while this returns false. */
  visible?: () => boolean;
  /** Shown as unavailable and skipped by keyboard navigation / activation while this returns true. */
  disabled?: () => boolean;
}

const cameraVisible = (): boolean =>
  cameraPresetsApply(
    workspaceRouter.getActive(),
    resolveEffectiveSplitLayout(workspaceRouter.getActive(), store.get().layoutMode),
  );

/**
 * Context rules for Actions items, keyed by title (one table instead of per-call flags).
 * Objects and Cosmic Scales are Explorer-safe by group; everything else switches to Research first.
 */
export const PALETTE_ITEM_CONTEXT: Record<
  string,
  { explorerSafe?: true; visible?: () => boolean; disabled?: () => boolean }
> = {
  'Switch to Guided Mode': {
    explorerSafe: true,
    visible: () => store.get().experienceMode !== 'guided',
  },
  'Switch to Advanced Mode': {
    explorerSafe: true,
    visible: () => store.get().experienceMode !== 'advanced',
  },
  'Switch to Explorer Mode (3D Discovery)': {
    explorerSafe: true,
    visible: () => store.get().uiMode !== 'explorer',
  },
  'Switch to Research Mode (Full Observatory)': {
    explorerSafe: true,
    visible: () => store.get().uiMode === 'explorer',
  },
  'Studio Settings & Preferences…': { explorerSafe: true },
  'Keyboard Shortcuts (?)': { explorerSafe: true },
  'Toggle dark/light theme': { explorerSafe: true },
  'Cast Sightline Ray (16-Ion Voigt Spectra)': { explorerSafe: true },
  'Camera: Face-on': { explorerSafe: true, visible: cameraVisible },
  'Camera: Edge-on': { explorerSafe: true, visible: cameraVisible },
  'Camera: Isometric': { explorerSafe: true, visible: cameraVisible },
  'Camera: Reset': { explorerSafe: true, visible: cameraVisible },
};

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * How a match must end: anywhere, at a word end, or after more roman-numeral letters
 * (so a half-typed "o v" or "ne vi" still reaches "o vi" / "ne viii").
 */
type WordEnd = 'any' | 'word' | 'numeral';
const NUMERAL_TAIL = /^[ivx]+(?![\p{L}\p{N}])/u;

/** First index where `token` starts a word and ends as `end` requires, else -1. */
function wordIndex(text: string, token: string, end: WordEnd): number {
  if (!token) return -1;
  for (let i = text.indexOf(token); i >= 0; i = text.indexOf(token, i + 1)) {
    if (isWordChar(text[i - 1])) continue;
    const j = i + token.length;
    if (end === 'any' || (end === 'word' ? !isWordChar(text[j]) : NUMERAL_TAIL.test(text.slice(j, j + 6)))) {
      return i;
    }
  }
  return -1;
}

/** Lower-cases and folds Greek letters so ASCII queries reach them ("lya" finds "Lyα"). */
const foldForSearch = (s: string): string => s.toLowerCase().replace(/α/g, 'a').replace(/β/g, 'b');

const ROMAN_NUMERAL = /^x{0,3}(ix|iv|v?i{0,3})$/;

/** One search term: any of `alts` may match; `whole` terms must match whole words only. */
export interface PaletteQueryTerm {
  alts: string[];
  whole: boolean;
}

/**
 * Splits a query into terms. Element plus roman numeral ("o vi", "Mg II") becomes one
 * whole-word term matching either the spaced or the compact ion name ("o vi" or "ovi").
 */
export function paletteQueryTerms(query: string): PaletteQueryTerm[] {
  const toks = foldForSearch(query).split(/\s+/).filter(Boolean);
  const terms: PaletteQueryTerm[] = [];
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    if (b && /^[a-z]{1,2}$/.test(a) && ROMAN_NUMERAL.test(b)) {
      terms.push({ alts: [`${a} ${b}`, a + b], whole: true });
      i += 1;
    } else {
      terms.push({ alts: [a], whole: false });
    }
  }
  return terms;
}

/**
 * Scores one token: title prefix (102-126) > title word (88-106) > title substring (80) >
 * subtitle prefix (70) > other word match (64) > substring (50) > ordered subsequence (<= 48).
 * Title tiers sit more than the largest priority bonus (34 x 0.25) above subtitle tiers.
 * Returns -1 for no match.
 */
function fuzzyTokenScore(
  token: string,
  titleLower: string,
  subtitleLower: string,
  haystack: string,
  end: WordEnd,
): number {
  if (!token) return -1;
  const titleWord = wordIndex(titleLower, token, end);
  const subLead = wordIndex(subtitleLower, token, end) === 0;
  // A title match whose subtitle also leads with the term is about that term ("Neutral Hydrogen (HI)", "HI ...").
  const lead = subLead ? 6 : 0;
  if (titleWord === 0) return 120 - Math.min(18, titleLower.length - token.length) + lead;
  // Within a title tier, a match covering more of a shorter title ranks higher.
  if (titleWord > 0) return 100 - Math.min(12, (titleLower.length - token.length) * 0.25) + lead;
  // One letter, or a whole-word term, never matches inside a word: "o" would hit nearly every item.
  const partial = end === 'any' && token.length > 1;
  if (partial && titleLower.includes(token)) return 80;
  if (subLead) return 70;
  if (wordIndex(haystack, token, end) >= 0) return 64;
  if (!partial) return -1;
  if (haystack.includes(token)) return 50;

  // Ordered fuzzy subsequence match on title first, then full haystack
  const subseq = (target: string, bonus: number): number => {
    let ti = 0;
    let consecutive = 0;
    let maxConsecutive = 0;
    let firstHit = -1;
    let lastHit = -1;
    for (let i = 0; i < target.length && ti < token.length; i++) {
      if (target.charCodeAt(i) === token.charCodeAt(ti)) {
        if (firstHit < 0) firstHit = i;
        if (lastHit === i - 1) {
          consecutive += 1;
          if (consecutive > maxConsecutive) maxConsecutive = consecutive;
        } else {
          consecutive = 1;
        }
        lastHit = i;
        ti += 1;
      }
    }
    if (ti < token.length) return -1;
    const spanPenalty = Math.min(24, (lastHit - firstHit - token.length + 1) * 0.6);
    return Math.max(8, bonus + maxConsecutive * 5 - spanPenalty);
  };

  const titleSub = subseq(titleLower, 40);
  if (titleSub >= 0) return Math.min(titleSub, 48);
  return Math.min(subseq(haystack, 22), 40);
}

/** Benchmark label built from the object that loads, so the ID shown is the ID selected. */
export function benchmarkSubtitle(obj: CosmicObject): string {
  const name = obj.name.startsWith(obj.suite) ? obj.name : `${obj.suite} ${obj.name}`;
  return `${name}, ${obj.scale}, z=${obj.redshift.toFixed(1)}`;
}

function termScore(term: PaletteQueryTerm, it: PaletteItem, end: WordEnd): number {
  return Math.max(...term.alts.map((alt) => fuzzyTokenScore(alt, it.titleLower, it.subtitleLower, it.haystack, end)));
}

export interface CommandPaletteActions {
  onPinCompare?: () => void;
  onClearCompare?: () => void;
  onOpenExport?: () => void;
  onSaveSnapshot?: () => void;
  onTogglePerfHud?: () => void;
  onResetSplitRatio?: () => void;
  onCameraPreset?: (preset: 'face-on' | 'edge-on' | 'iso' | 'reset') => void;
  onToggleRoiProbe?: () => void;
  onToggleProjection?: () => void;
  onResetDepthSlab?: () => void;
  onCopyLatexTable?: () => void;
  onCopyCitationsBibtex?: () => void;
  onOpenShortcuts?: () => void;
  onOpenDocs?: () => void;
  onOpenDreams?: () => void;
  onFeedback?: (cmd: FeedbackCommand) => void;
  onHistoryBack?: () => void;
  onHistoryForward?: () => void;
  onSelectObservatoryPreset?: (presetId: string, zObs: number) => void;
  onToggleDarkMatterHalo?: () => void;
  onToggleSmbhMarker?: () => void;
  onToggleDopplerRay?: () => void;
  onSwitchCloudyModel?: (model: 'c17-fg11' | 'c23-fg20') => void;
  onToggleVoronoiSuperres?: () => void;
  onToggleAsk?: () => void;
  onOpenAgentDashboard?: () => void;
  onToggleLocalTerminal?: () => void;
  onOpenLocalDataBrowser?: () => void;
  onOpenUpstreamDynamicsWorkbench?: () => void;
  onOpenExplainer?: () => void;
  onOpenScalingExplorer?: () => void;
  onOpenDiskIsm?: () => void;
  onOpenMergerHistory?: () => void;
  onOpenFigureComposer?: () => void;
  onApplyWorkspacePreset?: (presetId: string) => void;
  onSaveWorkspacePreset?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onOpenIfuViewer?: () => void;
  onOpenMorphEnv?: () => void;
  onOpenMultiMessenger?: () => void;
  onOpenXrismSz?: () => void;
  onOpenGwSmbh?: () => void;
  onOpenTransients?: () => void;
  onOpenNeutronStar?: () => void;
  onOpenXrayBinary?: () => void;
  onOpenGrbAfterglow?: () => void;
  onOpenBlazarNeutrino?: () => void;
  onOpenPdrAstrochem?: () => void;
  onOpenHabitabilityEbm?: () => void;
  onOpenShocksCavities?: () => void;
  onOpenTimeSeries?: () => void;
  onOpenRadioObservatory?: () => void;
  onOpenMhdTopology?: () => void;
  onOpenDustPolarization?: () => void;
  onOpenFrbTomography?: () => void;
  onOpenMultiSimCompare?: () => void;
  onOpenVoigtLab?: () => void;
  onOpenUpstreamSpecPipeline?: () => void;
  onOpenBlindFinder?: () => void;
  onOpenBayesianLab?: () => void;
  onOpenVoInterop?: (tab?: 'votable' | 'samp' | 'session' | 'bibtex') => void;
  onOpenLensingPhaseSpace?: () => void;
  onOpenJwstAlma?: () => void;
  onOpenMockSps?: () => void;
  onOpenSubstructureLab?: () => void;
  onOpenDmHaloLab?: () => void;
  onOpenIgmEor?: () => void;
  onOpenReionization?: () => void;
  onOpenOutflowsLab?: () => void;
  onOpenMlPhaseSpace?: () => void;
  onOpenAgnSmbh?: () => void;
  onOpenStarforgeGmc?: () => void;
  onOpenStellarEvo?: () => void;
  onOpenStellarWind?: () => void;
  onOpenCosmoEvolution?: () => void;
  onOpenGalacticDynamics?: () => void;
  onOpenProtoDisk?: () => void;
  onOpenExoplanetSpec?: () => void;
  onOpenLssBao?: () => void;
  onOpenCmbSpectra?: () => void;
  onOpenCosmicRays?: () => void;
  onOpenChemEvo?: () => void;
  onOpenRemoteCompute?: () => void;
  onOpenUniversalImporter?: () => void;
  onToggleNotebookConsole?: () => void;
  onOpenMacroRecorder?: (tab?: 'ipynb' | 'python' | 'batch' | 'json') => void;
  onToggleMacroRecording?: () => void;
  onOpenAdaptiveLod?: () => void;
  onOpenLyaMcrt?: () => void;
  onOpenPerfProfiler?: () => void;
  onOpenArchiveCollector?: () => void;
  onOpenWorkflowWorkbench?: () => void;
  onOpenScaleLadder?: () => void;
  onOpenProjectBundler?: () => void;
  onOpenLabsHub?: () => void;
  onLaunchWorkflow?: (workflowId: string) => void;
  onToggleSightlineFinder?: () => void;
  onCastLocalSurvey?: (nRays?: number) => void;
  onRecenterGalaxy?: () => void;
  onOpenSettings?: () => void;
  onSetUiMode?: (mode: 'explorer' | 'research') => void;
  onSelectWorkspace?: (workspace: WorkspaceId) => void;
  onPopOutWorkspace?: (workspace?: WorkspaceId) => void;
  onOpenSedFitter?: () => void;
  onOpenUpstreamSedWorkbench?: () => void;
  onOpenCamelsSuite?: () => void;
  onOpenArepoSublinkToolkit?: () => void;
  onOpenAthenaToolkit?: () => void;
  onOpenBagpipesToolkit?: () => void;
  onOpenCambClassToolkit?: () => void;
  onOpenCigaleToolkit?: () => void;
  onOpenCloudyToolkit?: () => void;
  onOpenColossusToolkit?: () => void;
  onOpenEazySextractor?: () => void;
  onOpenEmceeDynestyToolkit?: () => void;
  onOpenEnzoGrackleToolkit?: () => void;
  onOpenGalfitToolkit?: () => void;
  onOpenGalpyToolkit?: () => void;
  onOpenGalapyToolkit?: () => void;
  onOpenRbcodesToolkit?: () => void;
  onOpenGalaxToolkit?: () => void;
  onOpenPyigmToolkit?: () => void;
  onOpenPianistpyToolkit?: () => void;
  onOpenAgamaToolkit?: () => void;
  onOpenLinetoolsToolkit?: () => void;
  onOpenRascasToolkit?: () => void;
  onOpenSmartToolkit?: () => void;
  onOpenThorToolkit?: () => void;
  onOpenGizmoFireToolkit?: () => void;
  onOpenHalotoolsToolkit?: () => void;
  onOpenHaloxToolkit?: () => void;
  onOpenDspsToolkit?: () => void;
  onOpenPowderdayToolkit?: () => void;
  onOpenGrizliToolkit?: () => void;
  onOpenLenstronomyToolkit?: () => void;
  onOpenMesaToolkit?: () => void;
  onOpenMsaexpToolkit?: () => void;
  onOpenPhoebeToolkit?: () => void;
  onOpenPpxfToolkit?: () => void;
  onOpenProspectorToolkit?: () => void;
  onOpenPynbodyToolkit?: () => void;
  onOpenPynebToolkit?: () => void;
  onOpenUpstreamRtWorkbench?: () => void;
  onOpenRadexToolkit?: () => void;
  onOpenRamsesToolkit?: () => void;
  onOpenReboundToolkit?: () => void;
  onOpenRockstarToolkit?: () => void;
  onOpenSkirtToolkit?: () => void;
  onOpenSwiftToolkit?: () => void;
  onOpenTridentYtToolkit?: () => void;
  onOpenYtWorkbenchToolkit?: () => void;
  onOpenVoigtfitToolkit?: () => void;
  onOpenVpfitToolkit?: () => void;
  onOpenXspecToolkit?: () => void;
}

export class CommandPalette {
  readonly el: HTMLElement;
  private input!: HTMLInputElement;
  private resultsEl!: HTMLElement;
  private metaEl!: HTMLElement;
  private items: PaletteItem[] = [];
  private filtered: PaletteItem[] = [];
  private totalMatches = 0;
  private selectedIndex = 0;
  private unsubStore: (() => void) | null = null;
  private focusTrap: ModalFocusTrap | null = null;
  private focusRafId: number | null = null;
  private listenerCleanups: Array<() => void> = [];
  private disposed = false;

  constructor(
    private onCastRay: () => void,
    private extraActions: CommandPaletteActions = {},
  ) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop palette-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.rebuildCatalogItems();

    const applyPaletteOpen = (isOpen: boolean): void => {
      if (this.disposed) return;
      this.el.classList.toggle('open', isOpen);
      this.el.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
      if (isOpen) {
        (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });
        this.input.setAttribute('aria-expanded', 'true');
        this.input.value = '';
        this.selectedIndex = 0;
        this.filterAndRender('');
        this.cancelFocusRaf();
        if (typeof requestAnimationFrame === 'function') {
          let ranSync = false;
          const rafId = requestAnimationFrame(() => {
            ranSync = true;
            this.focusRafId = null;
            if (this.disposed || !store.get().paletteOpen) return;
            this.input.focus();
          });
          if (!ranSync) {
            this.focusRafId = rafId;
          }
        } else {
          this.input.focus();
        }
        if (!isFullCatalogLoaded()) {
          ensureFullCatalogLoaded()
            .then(() => {
              if (this.disposed) return;
              this.rebuildCatalogItems();
            })
            .catch((err: unknown) => {
              if (this.disposed) return;
              // The seed catalog stays listed; catalog.ts clears the failed promise so the next open retries.
              console.warn('[palette] full catalog failed to load', err);
            });
        }
      } else {
        this.cancelFocusRaf();
        this.focusTrap?.deactivate();
        this.input.setAttribute('aria-expanded', 'false');
        this.input.removeAttribute('aria-activedescendant');
      }
    };

    if (store.get().paletteOpen) {
      applyPaletteOpen(true);
    }

    this.unsubStore = store.subscribe((state, changed) => {
      if (this.disposed) return;
      if (changed.has('nativeSnapshots') || changed.has('engineMode')) {
        this.rebuildCatalogItems();
      }
      if (changed.has('paletteOpen')) {
        applyPaletteOpen(state.paletteOpen);
      }
    });
  }

  private cancelFocusRaf(): void {
    if (this.focusRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.focusRafId);
      }
      this.focusRafId = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelFocusRaf();
    this.clearPendingWorkspaceAction();
    for (const cleanup of this.listenerCleanups.splice(0)) {
      cleanup();
    }
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.items = [];
    this.filtered = [];
    this.resultsEl.innerHTML = '';
    this.el.remove();
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="palette-card" role="dialog" aria-modal="true" aria-label="Command Palette">
        <div class="palette-input-wrap">
          ${renderShellGlassIcon('search-palette', 18, 'palette-search-icon')}
          <input
            type="text"
            class="palette-input"
            role="combobox"
            aria-label="Search commands, objects, fields, and lines"
            aria-autocomplete="list"
            aria-expanded="false"
            aria-controls="cgs-palette-results"
            placeholder="Search commands, objects, fields and lines"
            autocomplete="off"
            spellcheck="false"
          />
          <span class="kbd">ESC</span>
        </div>
        <div class="palette-results" id="cgs-palette-results" role="listbox" aria-label="Command palette results" data-slot="results"></div>
        <div class="palette-footer">
          <span class="palette-footer-hint" style="display:inline-flex;align-items:center;gap:8px;">
            <span>↑↓ Navigate</span>
            <span aria-hidden="true" style="width:1px;height:10px;background:var(--border-hairline);"></span>
            <span>↵ Select</span>
            <span aria-hidden="true" style="width:1px;height:10px;background:var(--border-hairline);"></span>
            <span>Esc Close</span>
          </span>
          <span class="mono palette-footer-meta" data-slot="meta" role="status" aria-live="polite" aria-atomic="true"></span>
        </div>
      </div>
    `;

    this.input = this.el.querySelector('.palette-input')!;
    this.resultsEl = this.el.querySelector('[data-slot="results"]')!;
    this.metaEl = this.el.querySelector('[data-slot="meta"]')!;

    const card = this.el.querySelector<HTMLElement>('.palette-card');
    if (card) {
      const onCardKeyDown = (e: KeyboardEvent) => {
        if (this.disposed || !store.get().paletteOpen) return;
        // Escape cancels IME composition; keep it from closing the palette here or in the global handler.
        if (e.isComposing || e.keyCode === 229) {
          e.stopPropagation();
          return;
        }
        if (e.key === 'Escape') {
          consumeEscapeEvent(e);
          e.stopPropagation();
          uisfx.play('popover-close');
          store.patch({ paletteOpen: false });
          return;
        }
        const isUnmodifiedEdge =
          (e.key === 'Home' || e.key === 'End') &&
          !e.shiftKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || isUnmodifiedEdge) {
          if (document.activeElement !== this.input && this.filtered.length > 0) {
            e.preventDefault();
            const rows = this.getRows();
            if (isUnmodifiedEdge) {
              this.selectedIndex = this.findEdgeEnabledIndex(e.key === 'Home' ? 'first' : 'last', rows);
            } else {
              const focusedIdx =
                document.activeElement instanceof HTMLButtonElement
                  ? rows.indexOf(document.activeElement)
                  : -1;
              const baseIdx = focusedIdx >= 0 ? focusedIdx : this.selectedIndex;
              const delta = e.key === 'ArrowDown' ? 1 : -1;
              this.selectedIndex = this.stepSelection(baseIdx, delta, rows);
            }
            this.syncSelectedRow(rows);
            if (this.selectedIndex >= 0) {
              rows[this.selectedIndex]?.focus({ preventScroll: true });
            }
            return;
          }
        }
        if (e.key === 'Enter' && document.activeElement !== this.input) {
          const rows = this.getRows();
          const focusedIdx =
            document.activeElement instanceof HTMLButtonElement
              ? rows.indexOf(document.activeElement)
              : -1;
          if (focusedIdx >= 0 && this.isIndexDisabled(focusedIdx, rows)) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
        }
        if (e.key !== 'Tab') return;
        const focusables = Array.from(
          card.querySelectorAll<HTMLElement>(
            'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !card.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !card.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      };
      card.addEventListener('keydown', onCardKeyDown);
      this.listenerCleanups.push(() => card.removeEventListener('keydown', onCardKeyDown));
    }

    const onBackdropClick = (e: MouseEvent) => {
      if (this.disposed || !store.get().paletteOpen) return;
      if (e.target === this.el) {
        uisfx.play('popover-close');
        store.patch({ paletteOpen: false });
      }
    };
    this.el.addEventListener('click', onBackdropClick);
    this.listenerCleanups.push(() => this.el.removeEventListener('click', onBackdropClick));

    const onInput = () => {
      if (this.disposed) return;
      this.selectedIndex = 0;
      this.filterAndRender(this.input.value);
    };
    this.input.addEventListener('input', onInput);
    this.listenerCleanups.push(() => this.input.removeEventListener('input', onInput));

    const onInputKeyDown = (e: KeyboardEvent) => {
      if (this.disposed || !store.get().paletteOpen) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.filtered.length === 0) return;
        const rows = this.getRows();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        this.selectedIndex = this.stepSelection(this.selectedIndex, delta, rows);
        this.syncSelectedRow(rows);
      } else if (
        (e.key === 'Home' || e.key === 'End') &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        if (this.filtered.length === 0) return;
        e.preventDefault();
        const rows = this.getRows();
        this.selectedIndex = this.findEdgeEnabledIndex(e.key === 'Home' ? 'first' : 'last', rows);
        this.syncSelectedRow(rows);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (e.repeat) return;
        const rows = this.getRows();
        if (this.selectedIndex < 0 || this.selectedIndex >= this.filtered.length) return;
        if (this.isIndexDisabled(this.selectedIndex, rows)) return;
        const item = this.filtered[this.selectedIndex];
        if (item) {
          uisfx.play('select');
          store.patch({ paletteOpen: false });
          this.runItem(item);
        }
      }
    };
    this.input.addEventListener('keydown', onInputKeyDown);
    this.listenerCleanups.push(() => this.input.removeEventListener('keydown', onInputKeyDown));
  }

  private pushItem(
    items: PaletteItem[],
    group: string,
    title: string,
    subtitle: string,
    keywords: string,
    priority: number,
    run: () => void,
  ): void {
    const titleLower = foldForSearch(title);
    const subtitleLower = foldForSearch(subtitle);
    const haystack = foldForSearch(`${title} ${subtitle} ${keywords}`);
    const ctx = PALETTE_ITEM_CONTEXT[title];
    const explorerSafe =
      ctx?.explorerSafe ?? (group.startsWith('Objects') || group === 'Cosmic Scales');
    items.push({
      group,
      title,
      subtitle,
      titleLower,
      subtitleLower,
      haystack,
      priority,
      run,
      explorerSafe,
      visible: ctx?.visible,
      disabled: ctx?.disabled,
    });
  }

  /** Research items started from Explorer switch to Research first (as launchWorkflowStep does). */
  private runItem(item: PaletteItem): void {
    if (this.disposed || item.disabled?.()) return;
    if (!item.explorerSafe && store.get().uiMode === 'explorer') {
      if (this.extraActions.onSetUiMode) this.extraActions.onSetUiMode('research');
      else store.setUiMode('research');
    }
    item.run();
  }

  private pendingWorkspaceActionRaf: number | null = null;
  private pendingWorkspaceActionTimer: ReturnType<typeof setTimeout> | null = null;

  private clearPendingWorkspaceAction(): void {
    if (this.pendingWorkspaceActionRaf !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.pendingWorkspaceActionRaf);
      }
      this.pendingWorkspaceActionRaf = null;
    }
    if (this.pendingWorkspaceActionTimer !== null) {
      clearTimeout(this.pendingWorkspaceActionTimer);
      this.pendingWorkspaceActionTimer = null;
    }
  }

  private ensureWorkspaceActive(
    workspace: WorkspaceId,
    opts: { paneView?: 'spectra' | 'analysis' } = {},
  ): boolean {
    const activeWs = workspaceRouter.getActive();
    const effectiveLayout = resolveEffectiveSplitLayout(activeWs, store.get().layoutMode);
    let needsWorkspaceSwitch = false;
    if (workspace === 'fits') {
      needsWorkspaceSwitch = activeWs !== 'fits';
    } else if (workspace === 'cgm') {
      needsWorkspaceSwitch = activeWs !== 'cgm';
      if (!needsWorkspaceSwitch && effectiveLayout === 'spectra') {
        store.patch({ layoutMode: 'split' });
        needsWorkspaceSwitch = true;
      }
    } else {
      // 'spectra' / Analysis requires the Spectra pane to be visible (not hidden by full-width 3D).
      const spectraVisible =
        activeWs === 'spectra' || (activeWs === 'cgm' && effectiveLayout !== '3d');
      needsWorkspaceSwitch = !spectraVisible;
    }
    if (needsWorkspaceSwitch) {
      if (this.extraActions.onSelectWorkspace) {
        this.extraActions.onSelectWorkspace(workspace);
      } else {
        workspaceRouter.setActive(workspace);
      }
    }
    let switchedTab = false;
    if (opts.paneView && typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      const tabBtn = document.querySelector<HTMLButtonElement>(
        `.pane-tab[data-view="${opts.paneView}"]`,
      );
      if (tabBtn && tabBtn.getAttribute('aria-selected') !== 'true') {
        tabBtn.click();
        switchedTab = true;
      }
    }
    return needsWorkspaceSwitch || switchedTab;
  }

  private waitForElementAndRun<T extends Element>(
    selector: string,
    switched: boolean,
    onFound: (el: T) => void,
    maxAttempts = 40,
    intervalMs = 50,
  ): void {
    this.clearPendingWorkspaceAction();
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return;

    const tryRun = (remaining: number) => {
      if (this.disposed) {
        this.pendingWorkspaceActionTimer = null;
        return;
      }
      const el = document.querySelector<T>(selector);
      if (el) {
        this.pendingWorkspaceActionTimer = null;
        onFound(el);
        return;
      }
      if (remaining <= 0) {
        this.pendingWorkspaceActionTimer = null;
        return;
      }
      const timer = setTimeout(() => tryRun(remaining - 1), intervalMs);
      if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
        timer.unref();
      }
      this.pendingWorkspaceActionTimer = timer;
    };

    if (!switched) {
      tryRun(0);
    } else if (typeof requestAnimationFrame === 'function') {
      let ranSync = false;
      const rafId = requestAnimationFrame(() => {
        ranSync = true;
        this.pendingWorkspaceActionRaf = null;
        if (this.disposed) return;
        tryRun(maxAttempts);
      });
      if (!ranSync) {
        this.pendingWorkspaceActionRaf = rafId;
      }
    } else {
      tryRun(maxAttempts);
    }
  }

  private runWorkspaceButtonAction(
    workspace: WorkspaceId,
    selector: string,
    opts: { paneView?: 'spectra' | 'analysis' } = {},
  ): void {
    const switched = this.ensureWorkspaceActive(workspace, opts);
    this.waitForElementAndRun<HTMLButtonElement>(selector, switched, (btn) => {
      if (!btn.disabled) {
        btn.click();
      }
    });
  }

  private focusWorkspacePane(
    workspace: WorkspaceId,
    selector: string,
    opts: { paneView?: 'spectra' | 'analysis' } = {},
  ): void {
    const switched = this.ensureWorkspaceActive(workspace, opts);
    this.waitForElementAndRun<HTMLElement>(selector, switched, (el) => {
      el.focus?.({ preventScroll: true });
    });
  }

  private rebuildCatalogItems(): void {
    if (this.disposed) return;
    const items: PaletteItem[] = [];

    this.pushItem(
      items,
      'Actions',
      'Switch to Guided Mode',
      'Physical Intuition cards on by default in Spectra and the Labs Hub',
      'experience mode guided beginner hints explanations intuition learning onboarding toggle',
      34,
      () => {
        uisfx.play('toggle-on');
        settingsStore.update({ experienceMode: 'guided' });
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Switch to Advanced Mode',
      'Physical Intuition cards off by default in Spectra and the Labs Hub',
      'experience mode advanced expert clean hide hints explanations intuition toggle',
      34,
      () => {
        uisfx.play('toggle-off');
        settingsStore.update({ experienceMode: 'advanced' });
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Switch to Explorer Mode (3D Discovery)',
      'Shift+E — Full-bleed 3D universe discovery with plain-English layers, tours & starlight beams',
      'explorer mode outreach 3d tour discovery simple clean toggle shift+e',
      33,
      () => {
        if (this.extraActions.onSetUiMode) {
          this.extraActions.onSetUiMode('explorer');
        } else {
          store.setUiMode('explorer');
        }
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Switch to Research Mode (Full Observatory)',
      'Shift+E — Full observatory, analysis labs, Voigt/MCMC fitting & multi-panel spectra',
      'research mode expert observatory full studio labs voigt mcmc spectra toggle shift+e',
      33,
      () => {
        if (this.extraActions.onSetUiMode) {
          this.extraActions.onSetUiMode('research');
        } else {
          store.setUiMode('research');
        }
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Studio Settings & Preferences…',
      `${formatShortcutLabel('Mod+,')} — Tooltips on/off, hover delay, typography, accessibility, audio & API status`,
      'settings preferences tooltips toggle disable enable delay math latex density audio api cache diagnostics',
      30,
      () => this.extraActions.onOpenSettings?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Tooltips (On / Off)',
      'Master switch for floating scientific tooltips & 3D stage tooltips',
      'tooltips toggle on off disable enable hover guidance help',
      28,
      () => {
        const next = !settingsStore.get().tooltipsEnabled;
        uisfx.play(next ? 'toggle-on' : 'toggle-off');
        settingsStore.update({ tooltipsEnabled: next });
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Ask HaloSight (Chat)',
      'A — Context-aware astrophysics assistant (ISM/CGM/ICM/IGM & CLOUDY)',
      'ask chat assistant ai help sightline cloudy ovi cie pie drawer',
      29,
      () => this.extraActions.onToggleAsk?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Agent Dashboard',
      'AI Science Workspace for tasks, artifacts, Markdown skills, automations, and BYO-AI tools',
      'agent dashboard ai workspace tasks artifacts skills automations mcp tools byo-ai ollama anthropic openai gemini',
      29,
      () => this.extraActions.onOpenAgentDashboard?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Local Terminal',
      'Ctrl+` — Opt-in local CLI and script drawer with Save as Artifact',
      'local terminal shell cli bash python squeue slurm drawer ctrl backtick artifact',
      29,
      () => this.extraActions.onToggleLocalTerminal?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Universal Local Data Browser & HPC Picker',
      'Browse confined local/HPC directories (/home, /scratch, CGS_DATA_DIR) and open datasets in yt, Spectroscopy, Dynamics, or JWST/SED',
      'local data browser picker hpc scratch home cgs_data_dir browse hdf5 h5 fits csv dat yt snapshot open workbench',
      30,
      () => this.extraActions.onOpenLocalDataBrowser?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Upstream Dynamics & DM Halo Workbench',
      'Wrap real Agama, galax, gala, galpy, halox, and colossus for orbits, actions, tidal streams, and HMF',
      'upstream dynamics workbench agama galax gala galpy halox colossus orbit actions stream hmf dark matter halo',
      29,
      () => this.extraActions.onOpenUpstreamDynamicsWorkbench?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Disk Kinematics & HI/H2 Lab',
      'On-the-fly stellar circularities (ε, κ_rot, b/a, c/a), BR06/K13/GK11 HI/H2 & Resolved KS',
      'disk ism lab kinematics circularity kappa rot axis ratio triaxiality hih2 h2 br06 k13 gk11 kennicutt schmidt sfr rotation curve',
      29,
      () => this.extraActions.onOpenDiskIsm?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Multi-Messenger Maps & X-Ray Microcalorimeter',
      '2x2 X-Ray SB, Compton-y, FRB DM, Faraday RM & XRISM/X-IFU/LEM',
      'multi messenger maps xray x-ray microcalorimeter xrism resolve athena xifu lem erosita chandra acis compton y sz ksz frb dm faraday rm fits mazzotta tsl',
      30,
      () => this.extraActions.onOpenMultiMessenger?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'XRISM Fe-K Microcalorimeter, SZ & Hydrostatic Bias Lab',
      'XRISM Resolve 5 eV Fe XXV/XXVI triplet, resonance scattering, tSZ/kSZ maps, 1-b(r) & Planck/ACT/SPT/eROSITA scaling',
      'xrism resolve fe-k fe25 fe26 fexxv fexxvi microcalorimeter hitomi perseus a2029 coma centaurus virgo resonance scattering tau_w tsz ksz compton y hydrostatic mass bias non-thermal pressure p_nt planck act spt erosita y500 m500 lx tx',
      31,
      () => this.extraActions.onOpenXrismSz?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Spatially Resolved SPS, Lick Indices & Mock JWST / HST / Rubin / Roman',
      'Charlot-Fall dust screen, Dn(4000)-Hdelta_A Kauffmann+03 plane, MaNGA/CALIFA gradients & PSF-convolved Lupton RGB',
      'sps stellar population synthesis lick indices dn4000 hdelta mgb mgfe mock image jwst nircam hst wfc3 rubin lsst roman wfi psf lupton asinh charlot fall manga califa sami sfh radial age metallicity',
      31,
      () => this.extraActions.onOpenMockSps?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'GW SMBH Binary Merger & Multi-Messenger Host-Galaxy',
      'PhenomA h_c(f) vs LISA / NANOGrav 15-yr PTA / LVK O4, Peters (1964) inspiral, Final-Parsec hardening & NR recoil kick',
      'gw gravitational wave smbh binary merger lisa nanograv pta epta ppta sgwb ligo virgo kagra lvk o4 gw150914 oj287 chirp mass strain phenoma peters final parsec recoil superkick cgm counterpart',
      31,
      () => this.extraActions.onOpenGwSmbh?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Supernova Feedback, Kilonovae (GW170817) & TDE Time-Domain',
      'Arnett/Popov ugrizy light curves vs Rubin LSST 5-sigma, AT2017gfo r-process kilonova, Hills mass TDE & SNR momentum',
      'supernova sn ia iip ibc arnett popov kilonova gw170817 at2017gfo metzger r-process lanthanide tde tidal disruption hills mass sedov taylor snowplow snr momentum feedback kim ostriker rubin lsst ztf ugrizy transient time domain multi messenger',
      31,
      () => this.extraActions.onOpenTransients?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Shocks, Jellyfish & X-Ray Cavities',
      '3D Rankine-Hugoniot Mach shocks (Kang+07), Gunn & Gott RPS lab & beta-model AGN cavities (4PV)',
      'shocks rankine hugoniot mach kang dissipation accretion merger jellyfish rps ram pressure stripping gunn gott xray x-ray cavities agn bubbles 4pv jet power beta model',
      30,
      () => this.extraActions.onOpenShocksCavities?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Multi-Epoch Time-Series & Movie',
      'IllustrisTNG subbox evolution, locked-colorbar scrubbing, sparklines & WebM / GIF / PNG movie export',
      'time series timeseries multi epoch subbox movie studio animation gif webm png evolution outflow agn bubble merger scrubber playback lookback redshift',
      30,
      () => this.extraActions.onOpenTimeSeries?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Radio Synchrotron & HI 21 cm Observatory',
      'LOFAR 150 MHz, VLA/MeerKAT 1.4 GHz, SKA 10 GHz Stokes Q/U Faraday Depolarization & BTFR',
      'radio synchrotron lofar 150 mhz vla meerkat 1.4 ghz ska 10 ghz stokes q u polarimetry faraday depolarization b-field evpa hi 21cm 21 cm double horned w50 w20 btfr baryonic tully fisher sparc fits',
      30,
      () => this.extraActions.onOpenRadioObservatory?.(),
    );
    this.pushItem(
      items,
      'Actions',
      '3D MHD Topology, LIC & Faraday RM Synthesis',
      'Cabral & Leedom LIC magnetic drapery, 3D RK4 streamlines, E_K(k)/E_B(k) Helmholtz turbulence & RM-CLEAN',
      'mhd magnetic field topology lic line integral convolution drapery rk4 streamlines helicity turbulence power spectrum kolmogorov burgers helmholtz solenoidal compressive faraday rm synthesis rm-clean rmtf rmsf brentjens de bruyn burn slab vla meerkat lofar ska plasma beta alfven mach',
      31,
      () => this.extraActions.onOpenMhdTopology?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Dust Polarization, Zeeman B_LOS & ALMA / Planck / SOFIA',
      'Thermal dust Stokes I/Q/U drapery, HRO ξ(Nₕ), RAT depolarization, DCF vs ST21 & Crutcher (2012) Zeeman plane',
      'dust polarization polarimetry stokes i q u alma band 6 band 7 planck 353 ghz sofia hawc jcmt pol2 pol-2 bistro zeeman b_los crutcher 2012 hro histogram relative orientations soler rat radiative torque depolarization dcf davis chandrasekhar fermi skalidis tassis st21 magnetic field orion starforge fire2',
      31,
      () => this.extraActions.onOpenDustPolarization?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Multi-Sim Comparison (Side-by-Side & Residual Δ)',
      'Synchronized TNG50-1 vs FIRE-2 / SIMBA / EAGLE / Cluster CC vs NCC, Swipe, Blink, Phase EMD & KS',
      'multi sim multisim compare comparison studio side by side tng50 fire2 fire-2 simba eagle cluster cool core residual delta swipe curtain blink wasserstein emd ks ssim covering fraction',
      31,
      () => this.extraActions.onOpenMultiSimCompare?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Interactive Voigt & AOD Fitting Lab',
      'Damped LM joint multiplet fitter, 1-sigma Jacobian errors, AIC/BIC, Savage & Sembach N_a(v), 1D FITS/CSV upload',
      'voigt lab specviz jdaviz lm levenberg marquardt joint doublet ovi mgii civ aod savage sembach saturation continuum spline fits csv line id catalog',
      31,
      () => this.extraActions.onOpenVoigtLab?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Bayesian Photoionization & MCMC Absorber Inference Lab',
      'CLOUDY c17.03 / c23.01 affine-invariant MCMC corner plots, censored upper/lower limits & Skilling nested-sampling Bayes factor',
      'bayesian mcmc cloudy photoionization absorber inference corner triangle plot nested sampling skilling emcee anesthetic fumagalli prochaska cos-halos ccc upper lower limit bayes factor evidence',
      32,
      () => this.extraActions.onOpenBayesianLab?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Send to Other Astronomy Tools (VOTable, SAMP)',
      'Export VOTable 1.4 XML (UCD1+/VOUnits) and 1-click SAMP broadcast to TOPCAT, Aladin & DS9',
      'virtual observatory vo ivoa votable 1.4 xml samp hub topcat aladin ds9 saoimageds9 broadcast fits table ucd vounit',
      31,
      () => this.extraActions.onOpenVoInterop?.('votable'),
    );
    this.pushItem(
      items,
      'Actions',
      'Session Bundle (.cgs.json) Export & Restore',
      'Deterministic studio snapshot with SHA-256 fingerprint, shareable link & drag-drop restore',
      'session bundle cgs json sha256 fingerprint reproducible export import restore workspace state',
      30,
      () => this.extraActions.onOpenVoInterop?.('session'),
    );
    this.pushItem(
      items,
      'Actions',
      'Cite This View: Auto-BibTeX & AAS Methods',
      'Context-aware ADS @article BibTeX & LaTeX Methods / \\software{} strictly for active session',
      'bibtex cite citation references ads latex methods software tng fire simba cloudy cos-halos accept sparc',
      31,
      () => this.extraActions.onOpenVoInterop?.('bibtex'),
    );
    this.pushItem(
      items,
      'Actions',
      'Gravitational Lensing & Cluster Phase-Space Lab',
      '2D FFT convergence, shear, Einstein rings, mock JWST lensed arcs, DeltaSigma(R) & Rhee+17 infall lab',
      'gravitational lensing kappa gamma magnification einstein ring radius jwst euclid arcs critical curves caustic delta sigma weak lensing nfw sie cluster phase space rhee17 rhee infall quenched escape velocity',
      30,
      () => this.extraActions.onOpenLensingPhaseSpace?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'JWST & ALMA Nebular / SED Observatory',
      'BPT/WHAN emission-line diagnostics, Balmer E(B-V), 12+log(O/H) gradients & UV-to-ALMA broadband SED',
      'jwst nirspec nircam miri alma bpt whan emission lines halpha hbeta oiii nii sii oi oii balmer decrement ebv av calzetti cardelli dust metallicity gradient o3n2 n2 r23 sed pah modified blackbody irx beta',
      30,
      () => this.extraActions.onOpenJwstAlma?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Substructure & Satellites Lab (SHMF / TBTF / 3D Planes)',
      'SHMF vs Aquarius/ELVIS/TNG50, Satellite LF vs MW/M31/SAGA, Too-Big-to-Fail & 3D Plane MC p-value',
      'substructure satellites shmf subhalo mass function luminosity function saga aquarius elvis tng50 fire2 fire-2 dmo baryonic too big to fail tbtf dsph fornax sculptor draco plane of satellites pawlowski inertia tensor c/a monte carlo quenched fraction',
      31,
      () => this.extraActions.onOpenSubstructureLab?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Dark Matter Halo & SPARC Lab',
      'NFW / Einasto / Read+16 Core-NFW / Burkert fitter, SPARC rotation curve decomposition, RAR & cusp-core slope',
      'dark matter halo nfw einasto corenfw core-nfw read16 burkert sparc rotation curve decomposition rar radial acceleration relation mcgaugh cusp core alpha_in dutton maccio concentration mass bic aic ddo154 ngc3198',
      31,
      () => this.extraActions.onOpenDmHaloLab?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'IGM Lyα P_1D(k) & 21 cm EoR Observatory',
      'Ly-alpha forest P_1D(k) vs DESI/eBOSS, tau_eff(z), T_0-gamma thermal state, 21 cm Delta^2_21(k) wedge & bubbles',
      'igm lya lyman alpha forest p1d power spectrum desi edr eboss dr14 xqr30 bosman becker tau eff thermal state t0 gamma hui gnedin dark gap heii 21cm eor reionization hera lofar mwa foreground wedge bubble tomography',
      31,
      () => this.extraActions.onOpenIgmEor?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Cosmic Dawn, JWST UVLF & Reionization Lab',
      'High-z UVLF (Schechter/DPL + bursty sigma_UV), Madau+99 Q_HII(z) ODE, Planck18 tau_e & 40-220 MHz 21 cm global signal',
      'cosmic dawn reionization jwst uvlf luminosity function schechter dpl bursty fire2 sigma_uv jades ceers glass bouwens harikane robertson madau x_hi neutral fraction planck18 tau_e optical depth f_esc xi_ion clumping 21cm global signal saras3 reach prizm ska low wouthuysen field spin temperature thesan',
      32,
      () => this.extraActions.onOpenReionization?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Neutron Star EoS, NICER M-R & Pulsar Observatory',
      'Relativistic TOV M(R), Hinderer tidal deformability Lambda(M), NICER/GW170817 contours, P-Pdot magnetars & dispersed radio pulses',
      'neutron star eos equation of state tov tolman oppenheimer volkoff tidal deformability lambda love number k2 hinderer sly4 ap4 mpa1 h4 dd2 nicer j0030 j0740 j0437 gw170817 buchdahl causal pulsar p pdot magnetar crab vela sgr 1935 atnf mcgill dispersion measure dm scattering radio waterfall',
      32,
      () => this.extraActions.onOpenNeutronStar?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Black Hole X-Ray Binaries & Relativistic Fe Kα Spin Lab',
      'Kerr BPT72 ISCO, ray-traced broad Fe Kα 6.4 keV red wing, diskbb + nthComp + Compton hump SED, HID Q-diagram & Merloni+03 Fundamental Plane',
      'black hole x-ray binary bhxrb xrb kerr spin isco bpt72 novikov thorne fe ka kalpha iron line relativistic reflection comptonization nthcomp diskbb compton hump nustar nicer xrism hid hardness intensity q diagram turtle head jet line fundamental plane merloni cygnus x-1 gx 339-4 grs 1915 maxi j1820 lmc x-1',
      33,
      () => this.extraActions.onOpenXrayBinary?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'GRB Relativistic Jets & Afterglow Observatory',
      'Blandford-McKee ISM/Wind blastwaves, GW170817 off-axis structured jet, BOAT 221009A & MAGIC 190114C TeV SSC, Closure Relations & Amati plane',
      'grb gamma ray burst afterglow relativistic jet structured off-axis gw170817 grb170817a boat grb221009a magic grb190114c grb130427a grb090510 blandford mckee sari piran narayan granot synchrotron ssc tev lhaaso cta vla chandra swift closure relations amati relation jet break',
      33,
      () => this.extraActions.onOpenGrbAfterglow?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Multi-Messenger Blazar & IceCube Neutrino Lab',
      'Lepto-hadronic jet & obscured Seyfert corona (TXS 0506+056, NGC 1068, Mrk 421, 3C 279, PKS 1424+240), IceCube effective area, Blazar Sequence & EBL horizon',
      'blazar neutrino icecube txs 0506 txs0506 ngc 1068 ngc1068 seyfert corona mrk 421 mrk421 3c 279 3c279 pks 1424 pks1424 fermi lat cta magic hadronic pgamma pp doppler beaming ssc ec ebl dominguez ghisellini blazar sequence multi messenger',
      33,
      () => this.extraActions.onOpenBlazarNeutrino?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'PDR / XDR Astrochemistry & Non-LTE CO SLED Lab',
      'Draine-Bertoldi H2 self-shielding, CO-dark H2 & alpha_CO, RADEX LVG CO(1-0 to 10-9), [C II]/FIR deficit & HCN/CO (Orion Bar / M82 / Arp 220)',
      'pdr xdr astrochemistry non-lte lvg radex co sled molecular excitation orion bar m82 arp220 ulirg lmc smc dwarf co-dark h2 alpha_co cii 158 oi 63 hcn hco+ alma herschel jwst draine bertoldi bakes tielens',
      33,
      () => this.extraActions.onOpenPdrAstrochem?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Stellar Evolution, Gaia DR3 CMD & Asteroseismology',
      'MIST/Hurley+00 isochrones, Gaia DR3 cluster CMDs (M67/Pleiades/Hyades/47 Tuc/NGC 6791) & Kepler/TESS Delta_nu / Delta_Pi_1 PSD',
      'stellar evolution gaia dr3 cmd isochrone hr diagram hertzsprung russell mist hurley asteroseismology kepler tess delta nu numax delta pi1 bedding mosser kjeldsen m67 pleiades hyades 47 tuc ngc6791 red clump rgb white dwarf main sequence turnoff',
      32,
      () => this.extraActions.onOpenStellarEvo?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Parker Stellar Winds & Exoplanet Space Weather Lab',
      'Exact Parker (1958) transonic wind, Weber-Davis Alfven surface, dipole magnetopause standoff & Owen-Wu/Fulton (2017) XUV photoevaporation valley',
      'parker stellar wind solar wind transonic alfven surface spiral weber davis magnetosphere magnetopause standoff ram pressure exoplanet space weather xuv photoevaporation erkaev roche tidal fulton radius valley owen wu super earth sub neptune trappist-1e proxima centauri b hd 209458b hot jupiter earth 1 au',
      33,
      () => this.extraActions.onOpenStellarWind?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Cosmological Halo Assembly & Baryon-Cycle Lab',
      'Fakhouri+10 halo growth (z=10 to 0), Dekel+06 cold streams, multiphase CGM/ISM/AGN baryon cycle, SFMS, SHMR & HDF5 snapshot scanner',
      'cosmological halo assembly baryon cycle redshift time slider fire2 m12i m11 tng50 simba agn jet cluster bcg fakhouri dekel birnboim cold stream virial shock speagle popesso sfms quenching behroozi moster shmr peeples tumlinson metal retention snapshot scanner',
      33,
      () => this.extraActions.onOpenCosmoEvolution?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Galactic Dynamics, 3D Orbits & Gaia DR3 Streams',
      '4th-order symplectic Yoshida 3D Milky Way orbits, Fardal+15 tidal stellar streams (GD-1, Pal 5, Sgr, GSE), (E, Lz) Lindblad & Toomre planes',
      'galactic dynamics 3d orbits milky way potential miyamoto nagai hernquist nfw flattened halo yoshida symplectic integrator tidal stellar streams fardal gd1 gd-1 palomar 5 pal5 sagittarius sgr gaia enceladus sausage gse solar orbit action angle jr jz lz energy lindblad toomre rotation curve eilers bovy galpy mcmillan',
      33,
      () => this.extraActions.onOpenGalacticDynamics?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Galactic Outflows & Winds Lab',
      'Multiphase loading factors (eta_M, eta_E, eta_Z), Bernoulli escape vs fountain & down-the-barrel P-Cygni spectroscopy',
      'outflows galactic winds loading factors eta_m eta_e eta_z eta_p bernoulli escape fountain down the barrel dtb p-cygni mgii siii civ ovi naid classy tng50 nelson tigress kim heckman biconical',
      31,
      () => this.extraActions.onOpenOutflowsLab?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'ML Phase-Space Clustering & Bayesian Anomaly',
      'Pure-Rust k-Means++, GMM (BIC), DBSCAN, Jacobi PCA biplot, Diffusion Manifold & Hogg+10 Bayesian outlier detector',
      'ml machine learning phase space clustering kmeans k-means gmm gaussian mixture bic aic dbscan pca biplot manifold spectral diffusion anomaly outlier bayesian isolation forest hogg bovy lang 3d highlight',
      32,
      () => this.extraActions.onOpenMlPhaseSpace?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'AGN Accretion Disk, Reverberation & SMBH Scaling',
      'Shakura-Sunyaev + clumpy torus SED, DRW/ICCF BLR reverberation mapping, M(BH)–σ★/M★ (JWST LRDs) & Bondi jet quenching',
      'agn smbh black hole accretion disk shakura sunyaev kerr spin isco radiative efficiency torus miri nircam alpha ox reverberation mapping blr drw iccf lag bentz virial m-sigma kormendy ho reines volonteri jwst little red dots lrd eht m87 sgr a gravity 3c 273 ngc 5548 bondi jet weinberger quenching',
      32,
      () => this.extraActions.onOpenAgnSmbh?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'STARFORGE Sub-pc GMC & Star Formation Lab',
      'Individual PartType5 protostars, bipolar jets, Chabrier/Kroupa IMF, N-PDF, alpha_vir, SFE(t) & starforge-tools',
      'starforge gmc giant molecular cloud sub-pc au protostar parttype5 sink jets bipolar imf chabrier kroupa npdf column density virial alpha_vir sfe feedback hii begrudic grudic guszejnov gizmo',
      32,
      () => this.extraActions.onOpenStarforgeGmc?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Protoplanetary Disks, Snowlines & ALMA DSHARP / MAPS',
      '0.1-300 AU flared disk, H2O/CO2/CO/N2 snowlines, Oberg+11 C/O, Kanagawa+15 planet gaps & Pinte+18 CO velocity kink',
      'protoplanetary disk proto disk alma dsharp maps hl tau as 209 hd 163296 tw hya elias 24 snowline h2o co2 co n2 oberg c/o ratio toomre q kanagawa gap depth stokes pebble trap radial drift pinte velocity kink channel map band 6 band 7',
      32,
      () => this.extraActions.onOpenProtoDisk?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Exoplanet Spectroscopy & JWST Biosignatures',
      '1D Guillot T(P), transmission & secondary eclipse RT, H2O/CO2/CH4/SO2/O3 opacity, NIRSpec PRISM/G395H & MIRI LRS (WASP-39b, K2-18b, TRAPPIST-1e)',
      'exoplanet atmosphere transmission emission spectroscopy jwst nirspec prism g395h miri lrs wasp39b wasp-39b k2-18b k218b trappist-1e trappist1e hd209458b wasp96b biosignature co2 4.3 so2 4.05 ch4 3.3 o3 9.6 h2o guillot tp profile secondary eclipse brightness temperature scale height cloud deck rayleigh haze',
      32,
      () => this.extraActions.onOpenExoplanetSpec?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Habitable Zones, 1D Climate EBM & Snowball Lab',
      'Kopparapu+13/14 HZ limits, 48-band Budyko-Sellers-North 1D climate EBM PDE, Snowball Earth hysteresis, obliquity seasons, ESI & tidal locking (Earth, TRAPPIST-1e, Proxima b, Kepler-186f, TOI-700 d)',
      'habitability habitable zone hz kopparapu 2013 2014 climate ebm energy balance model budyko sellers north snowball earth hysteresis bifurcation ice albedo feedback obliquity eccentricity seasons tidal locking esi earth similarity index trappist-1e trappist1e proxima b kepler-186f toi-700d astrobiology',
      33,
      () => this.extraActions.onOpenHabitabilityEbm?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Large-Scale Structure, BAO & RSD Observatory (DESI Y1 / Euclid / Planck18)',
      'Matter P(k), EH98 BAO sound horizon, baryonic feedback (TNG300 / SIMBA / FLAMINGO), 2D Kaiser+FoG RSD, ξ(r), fσ₈ & Tinker+08/10 HMF',
      'lss bao rsd large scale structure matter power spectrum pk sound horizon rd desi y1 euclid planck18 w0wa dark energy halofit baryonic feedback tng300 simba flamingo kaiser finger of god multipoles quadrupole correlation function xi fsigma8 growth rate halo mass function tinker bias',
      32,
      () => this.extraActions.onOpenLssBao?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'CMB Power Spectra & Inflationary Polarization Lab',
      'Planck 2018 / ACT DR6 / SPT-3G / BICEP-Keck BK18 / CMB-S4 / LiteBIRD TT, TE, EE, BB & Lensing spectra with acoustic peaks & neutrino mass',
      'cmb cosmic microwave background power spectra temperature polarization tt te ee bb lensing planck18 planck act dr6 spt-3g bicep keck bk18 cmb-s4 litebird acoustic peaks silk damping baryon loading reionization tau tensor r005 inflation neutrino mass neff hubble tension',
      32,
      () => this.extraActions.onOpenCmbSpectra?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Cosmic Ray Transport & Non-Thermal Feedback',
      'Radial P(CR)/P(th) support, Diffusion vs Alfvén Streaming, Fermi-LAT gamma-ray calorimetry, t(cool)/t(ff) & O VI / Mg II boost',
      'cosmic ray rays cr feedback non-thermal diffusion alfven streaming fermi lat cta gamma ray calorimetry hadronic coulomb fire2 ji20 hopkins butsky tcool tff ovi mgii',
      32,
      () => this.extraActions.onOpenCosmicRays?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Chemical Evolution & Nucleosynthesis Lab',
      '[alpha/Fe] vs [Fe/H] APOGEE knee, [N/O] & [C/O] vs JWST GN-z11, Peeples+14 CGM metal budget & CCSN/SN Ia/AGB yields',
      'chemical evolution nucleosynthesis yields alpha/fe fe/h apogee dr17 knee snia dtd maoz mannucci ccsn agb vms n/o c/o jwst gn-z11 ceers-1019 glass-z12 sdss peeples14 cgm metal budget missing metals closed box rk4',
      31,
      () => this.extraActions.onOpenChemEvo?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Remote SSH & HPC Cluster Compute',
      'Connect to Slurm / PBS / LSF / Direct SSH compute nodes with CPU, RAM, GPU sliders & auto-tunnel',
      'remote ssh hpc cluster compute slurm pbs lsf sbatch qsub bsub tunnel port forward sol bridges2 perlmutter raven rayon gpu partition',
      31,
      () => this.extraActions.onOpenRemoteCompute?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Import Simulation from Other Codes',
      'Auto-detect & load SWIFT, Gadget-4, AREPO, RAMSES, Enzo, ChaNGa/Tipsy, Astropy ECSV & CSV/TSV',
      'universal importer simulation schema mapper unit converter swift eagle gadget4 arepo gizmo ramses info enzo amr tipsy changa gasoline ecsv astropy csv tsv ipac',
      32,
      () => this.extraActions.onOpenUniversalImporter?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Adaptive Spatial LOD (SVO & Brick Atlas)',
      'Simulation-driven Sparse Voxel Octree, 18^3 ghost-apron bricks, empty-space skipping & 3D brick wireframe',
      'adaptive spatial lod svo sparse voxel octree brick atlas ghost apron frustum streaming empty space skipping beer lambert vram hotspots wireframe',
      32,
      () => this.extraActions.onOpenAdaptiveLod?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Blind Absorption-Line Finder & BIC Voigt Fitter',
      'VPFIT / linetools pipeline: sigma-clipped continuum, matched filter, doublet ranker & BIC auto-Voigt deblender',
      'blind absorption line finder vpfit linetools continuum matched filter doublet redshift ranker bic voigt deblender mgii civ siiv ovi nv feii',
      31,
      () => this.extraActions.onOpenBlindFinder?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Live Python & Jupyter Console Drawer',
      `${formatShortcutLabel('Mod+Shift+J')} — Interactive local Python REPL, Matplotlib plots & cgs_client v2 SDK snippets`,
      'python jupyter notebook console repl drawer matplotlib astropy numpy cgs_client sdk snippet execute code',
      31,
      () => this.extraActions.onToggleNotebookConsole?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Lyα Resonant-Line MCRT & Extended CGM Halo',
      'Monte Carlo Lyα scattering (RASCAS/COLT), double peaks (B/R, Δv_peak), LyC leakage (Izotov+18) & MUSE/KCWI halos',
      'lya lyman alpha mcrt monte carlo radiative transfer resonant scattering rascas colt tlac neufeld verhamme izotov lzlcs lyc leakage escape fraction muse leclercq wisotzki kcwi halo double peak',
      31,
      () => this.extraActions.onOpenLyaMcrt?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Performance & Memory Profiler',
      'Live RSS & Rayon telemetry, p50/p95 latency waterfall, Morton BVH benchmarks & streaming HDF5 planner',
      'performance memory profiler studio benchmark morton bvh rayon rss telemetry latency waterfall cache hit rate hdf5 streaming chunk stride speedup voigt fft',
      31,
      () => this.extraActions.onOpenPerfProfiler?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'IVOA TAP Observational Archive Collector & Galaxy–QSO Cross-Match',
      'Query SIMBAD, VizieR, MAST (HST/COS, JWST), Gaia DR3 & NED via ADQL and cross-match rho [kpc] pairs',
      'tap adql archive simbad vizier mast gaia dr3 ned cone search cos-halos cubs jwst nirspec qso galaxy crossmatch impact parameter rho votable bibtex',
      31,
      () => this.extraActions.onOpenArchiveCollector?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'FRB Tomography, Macquart Relation & Missing Baryons',
      'DM(cosmic)(z), CGM DM(halo)(ρ/R₂₀₀) feedback, FLIMFLAM DR1 f(IGM)/f(CGM) posterior & RM/scattering',
      'frb fast radio burst dispersion measure dm macquart flimflam missing baryons igm cgm rm faraday scattering dsa110 chime craft',
      31,
      () => this.extraActions.onOpenFrbTomography?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Cosmic Scale Ladder (18 Orders of Magnitude)',
      'Interactive logarithmic ruler from 10⁴ km exoplanets to 1 Gpc cosmic web with 1-click Science Lab launchers',
      'scale ladder cosmic ruler orders of magnitude powers of ten exoplanet protodisk gmc ism smbh cgm icm cosmic web navigator',
      34,
      () => this.extraActions.onOpenScaleLadder?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Labs Hub',
      `Browse built-in labs and standalone astrophysics toolkits (${formatShortcutLabel('Mod+Shift+L')})`,
      'labs hub all labs tools window browser launcher catalog',
      38,
      () => this.extraActions.onOpenLabsHub?.(),
    );

    // SED Fitter, CAMELS Suite & all Dual-Engine Toolkits
    this.pushItem(
      items,
      'Actions',
      'Panchromatic SED Fitter',
      'Multi-band UV-to-FIR SED synthesis, dust attenuation, SFH templates & chi-squared diagnostics',
      'sed fitter panchromatic photometry uv ir fir dust sfh stellar mass sfr',
      31,
      () => this.extraActions.onOpenSedFitter?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Upstream JWST, Broadband SED & Cosmology Workbench',
      'Real upstream msaexp, grizli, GalaPy, DSPS, Prospector, Bagpipes, pPXF, lenstronomy, emcee & dynesty workbench',
      'upstream jwst sed msaexp grizli galapy dsps prospector bagpipes ppxf lenstronomy emcee dynesty photometry fits corner',
      31,
      () => this.extraActions.onOpenUpstreamSedWorkbench?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'CAMELS Multi-Physics Simulation Suite',
      'Cosmology & Astrophysics with Machine Learning Simulations (TNG, SIMBA, Astrid, Swift-EAGLE)',
      'camels suite multi physics simulation cosmology feedback agn sn tng simba astrid swift eagle',
      31,
      () => this.extraActions.onOpenCamelsSuite?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'AREPO + SubLink Merger Tree Toolkit',
      'Dual-Engine Toolkit — Moving-mesh Voronoi hydro & SubLink/LHaloTree progenitor assembly histories',
      'arepo sublink toolkit dual engine voronoi merger tree tng illustris progenitor halo assembly',
      31,
      () => this.extraActions.onOpenArepoSublinkToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Athena++ MHD & Radiative Hydro Toolkit',
      'Dual-Engine Toolkit — Magnetohydrodynamic turbulence, shock tubes, cloud-crushing & athinput decks',
      'athena athena++ mhd hydro toolkit dual engine turbulence shock cloud crushing athinput',
      31,
      () => this.extraActions.onOpenAthenaToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'BAGPIPES Bayesian SED & SFH Toolkit',
      'Dual-Engine Toolkit — Bayesian Analysis of Galaxies for Physical Inference & Parameter Estimation',
      'bagpipes toolkit dual engine bayesian sed sfh spectroscopy photometry dust nebular',
      31,
      () => this.extraActions.onOpenBagpipesToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'CAMB / CLASS Boltzmann Cosmology Toolkit',
      'Dual-Engine Toolkit — Linear & Halofit matter power spectra P(k), CMB C_l & growth factor f sigma8',
      'camb class boltzmann cosmology toolkit dual engine pk matter power spectrum cmb cl sigma8',
      31,
      () => this.extraActions.onOpenCambClassToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'CIGALE Energy-Balance SED Toolkit',
      'Dual-Engine Toolkit — UV-to-radio energy balance SED modeling with AGN torus & Dale/Draine dust',
      'cigale toolkit dual engine sed energy balance agn torus dust fir radio pcigale',
      31,
      () => this.extraActions.onOpenCigaleToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'CLOUDY Photoionization & Nebular Toolkit',
      'Dual-Engine Toolkit — C17/C23 ionization balance, UVB/AGN SED tables & cloudy_model.in export',
      'cloudy toolkit dual engine photoionization cie pie uvb agn nebular c17 c23 ionization',
      32,
      () => this.extraActions.onOpenCloudyToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Colossus Cosmology & Halo Structure Toolkit',
      'Dual-Engine Toolkit — NFW/Einasto/DK14 profiles, c(M,z) concentration, splashback & halo bias',
      'colossus toolkit dual engine cosmology halo nfw einasto dk14 concentration splashback bias',
      31,
      () => this.extraActions.onOpenColossusToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'EAZY + SExtractor Photo-z & Photometry Toolkit',
      'Dual-Engine Toolkit — NNLS photometric redshifts, IGM attenuation & Kron aperture source extraction',
      'eazy sextractor sep toolkit dual engine photo-z photometry kron aperture segmap jwst',
      31,
      () => this.extraActions.onOpenEazySextractor?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'emcee + dynesty Bayesian Inference Toolkit',
      'Dual-Engine Toolkit — Affine-invariant MCMC ensemble & dynamic nested sampling with corner plots',
      'emcee dynesty toolkit dual engine mcmc nested sampling bayesian posterior evidence corner',
      31,
      () => this.extraActions.onOpenEmceeDynestyToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Enzo + Grackle AMR Cooling Toolkit',
      'Dual-Engine Toolkit — Non-equilibrium primordial/metal cooling curves, Jeans length & AMR decks',
      'enzo grackle toolkit dual engine amr cooling chemistry primordial foggie jeans',
      31,
      () => this.extraActions.onOpenEnzoGrackleToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'GALFIT 2D Galaxy Morphology Toolkit',
      'Dual-Engine Toolkit — Parametric 2D Sersic/bulge-disk surface brightness decomposition & feedme export',
      'galfit toolkit dual engine sersic morphology 2d bulge disk fits surface brightness feedme',
      31,
      () => this.extraActions.onOpenGalfitToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'galpy Galactic Dynamics & Orbits Toolkit',
      'Dual-Engine Toolkit — MWPotential2014 orbit integration, action-angle coordinates & tidal streams',
      'galpy toolkit dual engine galactic dynamics orbits mwpotential2014 action angle streams',
      31,
      () => this.extraActions.onOpenGalpyToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'GalaPy Panchromatic UV-to-Radio SED',
      'Dual-Engine Toolkit — In-situ/delayed/log-normal SFH, Charlot & Fall dust attenuation, energy-balanced MBB + PAH & radio continuum',
      'galapy panchromatic sed uv radio charlot fall dust mbb pah synchrotron free-free dsfg photometry',
      31,
      () => this.extraActions.onOpenGalapyToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'rbcodes CGM Absorption-Line Spectroscopy Toolkit',
      'Dual-Engine Toolkit — Legendre/Chebyshev continuum fitting, equivalent width, AODM column density & v90 kinematics',
      'rbcodes rb_spec bordoloi toolkit dual engine continuum legendre chebyshev aodm equivalent width v90 cos hires uves muse jwst',
      31,
      () => this.extraActions.onOpenRbcodesToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Upstream Absorption Spectroscopy Pipeline (FITS / ASCII)',
      '5-step real spectrum pipeline: Load FITS/ASCII, Continuum, linetools Line ID, VoigtFit/rbcodes/Trident/PIANISTpy, Export',
      'upstream spectroscopy pipeline fits x1d spec1d ascii hdf5 trident linetools voigtfit rbcodes pyigm pianistpy continuum aodm voigt',
      32,
      () => this.extraActions.onOpenUpstreamSpecPipeline?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'galax Differentiable Galactic Dynamics Toolkit',
      'Dual-Engine Toolkit — Symplectic Yoshida4/Leapfrog orbits, Chen+25/Fardal+15 streams & forward-mode JAX gradients',
      'galax toolkit dual engine jax autodiff jacfwd yoshida4 leapfrog symplectic tidal stream chen25 fardal15',
      31,
      () => this.extraActions.onOpenGalaxToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'msaexp JWST NIRSpec MSA Spectroscopy Toolkit',
      'Dual-Engine Toolkit — NIRSpec PRISM/G140M/G235M/G395M 1D extraction, z = 0 to 15 fitting & Balmer E(B-V)',
      'msaexp jwst nirspec msa toolkit dual engine prism g140m g235m g395m redshift z_spec balmer brammer',
      31,
      () => this.extraActions.onOpenMsaexpToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'pyigm IGM & CGM Absorber Statistics Toolkit',
      'Dual-Engine Toolkit — H I CDDF f(N_HI, X), pLLS/LLS/DLA incidence l(z), Worseck+14 mean free path & CGM covering fraction',
      'pyigm toolkit dual engine igm cgm cddf lls plls dla mean free path worseck inoue prochaska cos-halos covering fraction',
      31,
      () => this.extraActions.onOpenPyigmToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'linetools CGM Absorption Line',
      'Dual-Engine Toolkit — Morton 2003 / Cashman+17 catalog, velocity stacks, AODM N_a(v), W_r & multi-ion AbsSystem',
      'linetools pypeit morton cashman aodm equivalent width velocity stack abssystem cgm igm dla doublet absorption',
      31,
      () => this.extraActions.onOpenLinetoolsToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'RASCAS / COLT Resonant-Line MCRT & Mock IFU',
      'Dual-Engine Toolkit — Michel-Dansac+20 / Smith+15 Lyα, Mg II, C IV CGM halos, MUSE/KCWI cubes, moment maps & f_esc',
      'rascas colt mcrt lya lyman alpha mgii civ muse kcwi ifu cube moment map escape fraction cgm halo',
      31,
      () => this.extraActions.onOpenRascasToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'SMART JWST RT-SED MCMC Fitter',
      'Dual-Engine Toolkit — Radiative-transfer starburst, AGN torus, and cirrus-host Bayesian MCMC SED fitting across z = 0..15',
      'smart jwst nircam miri alma hst radiative transfer sed mcmc agn torus starburst cirrus silicate cygnus',
      31,
      () => this.extraActions.onOpenSmartToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'THOR Voronoi MCRT',
      'Dual-Engine Toolkit — Byrohl & Nelson Voronoi resonant-line MCRT (Ly-α, Mg II, C IV), core-skipping, f_esc & SB(r)',
      'thor byrohl nelson voronoi mcrt lya lyman mgii civ resonant radiative transfer f_esc surface brightness halo',
      31,
      () => this.extraActions.onOpenThorToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'GIZMO / FIRE-2 Feedback & CGM Toolkit',
      'Dual-Engine Toolkit — Meshless finite-mass hydro, supernovae/stellar feedback & multiphase CGM outflows',
      'gizmo fire fire-2 toolkit dual engine mfm feedback supernova cgm outflows latte',
      31,
      () => this.extraActions.onOpenGizmoFireToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Halotools HOD & Galaxy Clustering Toolkit',
      'Dual-Engine Toolkit — Zheng+07/Leauthaud HOD, 2-point correlation xi(r), wp(rp) & galaxy-galaxy lensing',
      'halotools toolkit dual engine hod clustering correlation wp xi galaxy lensing zheng',
      31,
      () => this.extraActions.onOpenHalotoolsToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'halox Differentiable HMF & Bias Toolkit',
      'Dual-Engine Toolkit — Tinker+08/10 HMF, linear bias b(M, z), Eisenstein-Hu P(k), c(M, z) & autodiff sensitivities',
      'halox jax autodiff toolkit dual engine hmf tinker08 tinker10 bias concentration diemer19 dutton14 sigma8 omega_m sensitivity',
      31,
      () => this.extraActions.onOpenHaloxToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'DSPS / Diffstar Differentiable SPS Toolkit',
      'Dual-Engine Toolkit — Diffstar SFH(t), SSP convolution, Calzetti/Charlot-Fall dust, JWST/HST/SDSS/LSST AB photometry & analytic gradients',
      'dsps diffstar jax autodiff toolkit dual engine sps sed sfh dust calzetti charlot fall jwst hst sdss lsst photometry quenching',
      31,
      () => this.extraActions.onOpenDspsToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Powderday / Firefly Dust-RT & Spectral Inversion Toolkit',
      'Dual-Engine Toolkit — FIRE-2/TNG/GIZMO FSPS SEDs, 3D dust-RT T_dust(r), UV/Optical/JWST/ALMA mock images & Firefly chi-squared inversion',
      'powderday firefly dust radiative transfer fsps fire2 tng gizmo jwst alma pah sed inversion age metallicity',
      31,
      () => this.extraActions.onOpenPowderdayToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'grizli JWST & HST Slitless Grism Toolkit',
      'Dual-Engine Toolkit — NIRISS GR150R/C, NIRCam WFSS, HST WFC3 G102/G141 multi-PA 2D beams, p(z) & 2D line maps',
      'grizli jwst hst niriss gr150r gr150c nircam wfss wfc3 g102 g141 grism slitless contamination redshift pz line map brammer',
      31,
      () => this.extraActions.onOpenGrizliToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'lenstronomy Strong Gravitational Lensing Toolkit',
      'Dual-Engine Toolkit — SIE/NFW lens modeling, Einstein rings, time delays H0 & caustic/critical curves',
      'lenstronomy toolkit dual engine gravitational lensing einstein ring caustic sie time delay h0',
      31,
      () => this.extraActions.onOpenLenstronomyToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'MESA 1D Stellar Evolution Toolkit',
      'Dual-Engine Toolkit — HR/Kiel evolutionary tracks, nucleosynthesis burning shells & inlist export',
      'mesa toolkit dual engine stellar evolution hr diagram kiel tracks burning inlist',
      31,
      () => this.extraActions.onOpenMesaToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'PHOEBE Eclipsing Binary & Roche Toolkit',
      'Dual-Engine Toolkit — Roche equipotentials, eclipsing binary light curves, radial velocities & limb darkening',
      'phoebe toolkit dual engine eclipsing binary roche light curve radial velocity limb darkening',
      31,
      () => this.extraActions.onOpenPhoebeToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'PIANISTpy Anisotropic Halo IC Toolkit',
      'Dual-Engine Toolkit — Osipkov-Merritt & Cuddeford equilibrium halos, Eddington DF f(E,L) & seeded N-body ICs',
      'pianistpy toolkit dual engine anisotropy osipkov merritt cuddeford eddington df nbody ic virial jeans nfw hernquist dehnen plummer',
      31,
      () => this.extraActions.onOpenPianistpyToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Agama Action-Angle Galaxy Toolkit',
      'Dual-Engine Toolkit — Staeckel-fudge actions (J_r, J_z, J_phi), DoublePowerLaw & QuasiIsothermal f(J) & self-consistent models',
      'agama toolkit dual engine vasiliev action angle staeckel fudge doublepowerlaw quasiisothermal distribution function rotation curve velocity ellipsoid',
      31,
      () => this.extraActions.onOpenAgamaToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'pPXF Full-Spectrum Kinematics Toolkit',
      'Dual-Engine Toolkit — Penalized pixel-fitting LOSVD (V, sigma, h3, h4) & stellar/gas population weights',
      'ppxf toolkit dual engine kinematics losvd velocity dispersion ifu muse stellar population',
      31,
      () => this.extraActions.onOpenPpxfToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Prospector + FSPS Bayesian SPS Toolkit',
      'Dual-Engine Toolkit — Non-parametric SFH, FSPS stellar populations & panchromatic SED inference',
      'prospector fsps toolkit dual engine sps sed bayesian sfh dust photometry',
      32,
      () => this.extraActions.onOpenProspectorToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'pynbody Simulation Snapshot Analysis Toolkit',
      'Dual-Engine Toolkit — Rotation curves, radial profiles, angular momentum & Tipsy/Gadget/Ramses loaders',
      'pynbody toolkit dual engine simulation snapshot rotation curve profile tipsy gadget ramses',
      31,
      () => this.extraActions.onOpenPynbodyToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'PyNeb 5-Level Nebular Diagnostics Toolkit',
      'Dual-Engine Toolkit — Te/ne diagnostic curves ([O III], [N II], [S II]), ionic abundances & ICFs',
      'pyneb toolkit dual engine nebular diagnostics oiii nii sii temperature density abundance icf',
      31,
      () => this.extraActions.onOpenPynebToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Upstream Photoionization & RT Workbench',
      'CLOUDY, PyNeb, RASCAS, Powderday, THOR, and SMART native deck generator and runner',
      'upstream rt photoionization cloudy pyneb rascas powderday thor smart deck cooling',
      31,
      () => this.extraActions.onOpenUpstreamRtWorkbench?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'RADEX / DESPOTIC Non-LTE Molecular Line Toolkit',
      'Dual-Engine Toolkit — Escape-probability LVG solver for CO SLED, HCN, HCO+, CS & radex.inp export',
      'radex despotic toolkit dual engine non-lte lvg molecular co sled hcn hco cs lamda',
      31,
      () => this.extraActions.onOpenRadexToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'RAMSES / Pymses AMR Octree Hydrodynamics Toolkit',
      'Dual-Engine Toolkit — Octree AMR refinement, Truelove Jeans floor, RT/MHD star formation & ramses.nml export',
      'ramses pymses osyris yt toolkit dual engine amr octree truelove jeans mhd rt namelist',
      31,
      () => this.extraActions.onOpenRamsesToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'REBOUND N-Body Orbital Integrator Toolkit',
      'Dual-Engine Toolkit — WHFast/IAS15 symplectic N-body integration, resonances, Kozai-Lidov & stability maps',
      'rebound toolkit dual engine n-body integrator whfast ias15 orbits resonance exoplanet',
      31,
      () => this.extraActions.onOpenReboundToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Rockstar 6D Phase-Space Halo Finder Toolkit',
      'Dual-Engine Toolkit — 6D friends-of-friends halo finding, subhalo mass function & spin/virial diagnostics',
      'rockstar toolkit dual engine halo finder 6d phase space fof subhalo mass function spin',
      31,
      () => this.extraActions.onOpenRockstarToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'SKIRT 3D Dust Radiative Transfer Toolkit',
      'Dual-Engine Toolkit — Monte Carlo dust attenuation, polarization, FIR re-emission & .ski config export',
      'skirt toolkit dual engine dust radiative transfer monte carlo polarization fir ski',
      31,
      () => this.extraActions.onOpenSkirtToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'SWIFT / COLIBRE Cosmological Hydro Toolkit',
      'Dual-Engine Toolkit — Task-based SPH hydro, COLIBRE/EAGLE subgrid physics & YAML parameter export',
      'swift colibre eagle toolkit dual engine sph cosmological hydro subgrid yaml',
      31,
      () => this.extraActions.onOpenSwiftToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Trident + yt Synthetic Absorption Spectra Toolkit',
      'Dual-Engine Toolkit — Multi-ion CGM sightline ray generation, COS/HIRES LSF & trident_ray.py export',
      'trident yt toolkit dual engine synthetic spectra absorption ray cgm salsa cos hires',
      32,
      () => this.extraActions.onOpenTridentYtToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Native yt Workbench GUI',
      'Persistent yt.load() Dataset Browser, Container and cut_region Builder, unyt Derived Fields & 6-Mode Plotter',
      'yt unyt workbench native enzo arepo gizmo ramses flash athena gadget nyx slice projection phase profile cut_region',
      32,
      () => this.extraActions.onOpenYtWorkbenchToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'VoigtFit QSO, CGM & DLA Multi-Component Fitter',
      'Dual-Engine Toolkit — Tied-kinematics multi-ion Faddeeva Voigt synthesis, LM fitting & thermal/turbulent b decomposition',
      'voigtfit jkrogager toolkit dual engine dla sub-dla cgm qso voigt profile levenberg marquardt thermal turbulent',
      32,
      () => this.extraActions.onOpenVoigtfitToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'VPFIT Multi-Component Voigt Profile Toolkit',
      'Dual-Engine Toolkit — Multi-component tied Voigt forward evaluation (log N, b, z), vpfit.f26 & run_voigtfit.py export',
      'vpfit voigtfit toolkit dual engine voigt profile absorption column density doppler quasar',
      32,
      () => this.extraActions.onOpenVpfitToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'XSPEC X-Ray Spectral Fitting Toolkit',
      'Dual-Engine Toolkit — APEC/MEKAL thermal plasma, phabs absorption, power-law/Fe-K & .xcm script export',
      'xspec toolkit dual engine x-ray spectral fitting apec mekal phabs fe-k chandra xmm xrism xcm',
      31,
      () => this.extraActions.onOpenXspecToolkit?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Save Project Bundle',
      'Save/restore verified .cgsproj.json sessions, copy shareable deep-link URLs, load 5 starter templates & export JOSS BibTeX',
      'project bundler cgsproj json save load restore share deep link url template reproducibility joss apj bibtex sha256 fingerprint',
      34,
      () => this.extraActions.onOpenProjectBundler?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Guided Science Workflows & Linked Research Workbench',
      `${SCIENCE_WORKFLOWS.length} curated multi-lab astrophysics pipelines across 21 orders of magnitude (10 km to 303+ Mpc) with floating stepper, ?workflow= links & Python export`,
      'guided science workflows linked research workbench pipeline multi-lab stepper deep link python cgs_client',
      33,
      () => this.extraActions.onOpenWorkflowWorkbench?.(),
    );
    for (const wf of SCIENCE_WORKFLOWS) {
      const stepChain = wf.steps.map((s) => s.shortLabel.replace(/\$/g, '')).join(' -> ');
      this.pushItem(
        items,
        'Workflows',
        `Workflow: ${wf.title}`,
        `${wf.targetScale}; ${stepChain}`,
        `workflow guided pipeline ${wf.id} ${wf.categoryLabel} ${wf.targetScale} ${wf.keywords}`,
        31,
        () => this.extraActions.onLaunchWorkflow?.(wf.id),
      );
    }
    this.pushItem(
      items,
      'Actions',
      'Python Macro Recorder & Jupyter (.ipynb)',
      'ParaView-style pipeline trace -> PEP 8 Python (.py), nbformat 4.5 Jupyter Notebook & Batch Sweep',
      'macro recorder python trace paraview jupyter notebook ipynb nbformat 4.5 script batch sweep reproducible pipeline export',
      32,
      () => this.extraActions.onOpenMacroRecorder?.('ipynb'),
    );
    this.pushItem(
      items,
      'Actions',
      'Export Macro Pipeline as Python (.py) Script',
      'Compile recorded HaloSight workflow into standalone PEP 8 cgs_client Python',
      'python script export py cgs_client macro pipeline reproducible',
      30,
      () => this.extraActions.onOpenMacroRecorder?.('python'),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Macro Recording (Start / Stop)',
      'Start or stop background tracing of studio actions into the Python & Jupyter pipeline',
      'macro record rec start stop toggle trace pipeline',
      30,
      () => this.extraActions.onToggleMacroRecording?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Open Catalog Scaling Explorer',
      'Interactive cross-suite scatter explorer: SHMR, R₂₀₀c, SFMS, z & sightlines',
      'scaling explorer scatter shmr behroozi moster mstar m200c r200c sfr sfms 905 catalog suites cross-suite',
      29,
      () => this.extraActions.onOpenScalingExplorer?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Cosmic History & Merger Tree (SubLink / SMBH)',
      'SubLink / LHaloTree DAG, mass assembly, quenching & Weinberger+17 AGN feedback timeline',
      'cosmic history merger tree sublink lhalotree mpb smbh agn kinetic feedback quenching eddington ex-situ',
      29,
      () => this.extraActions.onOpenMergerHistory?.(),
    );
    this.pushItem(
      items,
      'Actions',
      '3D FITS IFU Moment-Map Viewer',
      'MUSE / KCWI / iMaNGA / ALMA / VLA 3D FITS Moment-0/1/2 maps & 1D spaxel spectra',
      '3d fits ifu moment map viewer muse kcwi manga imanga alma vla m61 spaxel velocity dispersion channel scrubber',
      29,
      () => this.extraActions.onOpenIfuViewer?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Optical Morphology, UVJ & Cosmic Web',
      'CAS, Lotz+04 Gini-M20, Sersic n isophotes, Williams+09 UVJ/CMD & 3D T-Web / DisPerSE',
      'optical morphology uvj cmd cosmic web disperse t-web tidal tensor gini m20 cas sersic merger quiescent filament node void',
      29,
      () => this.extraActions.onOpenMorphEnv?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'How Was This Spectrum Made? (5-Case Explainer)',
      'Interactive ISM, CGM, ICM, IGM & SALSA Voronoi radiative-transfer lab',
      'how spectrum made explainer synthetic spectra voigt salsa voronoi cloudy tutorial walkthrough',
      29,
      () => this.extraActions.onOpenExplainer?.(),
    );
    this.pushItem(
      items,
      'Actions',
      '+ Open Simulation / Snapshot…',
      'Snapshots, multi-file snapdirs, FITS 3D cubes & NPZ (/api/simulation/open)',
      'open simulation hdf5 h5 fits fit npz npy snapdir multi-file cutout local native snapshot file load inspect',
      30,
      () => store.patch({ hdf5ModalOpen: true }),
    );
    this.pushItem(
      items,
      'Actions',
      'Open DREAMS Project',
      'Private Globus suites (CDM, WDM, ETHOS, Atomic DM) & local DREAMS folders',
      'dreams project globus suite cdm wdm h-peak k-peak ethos atomic dm mass varied zoom mw dwarf cosmobox ramses arepo hdf5 snap cgs1',
      30,
      () => {
        if (this.extraActions.onOpenDreams) {
          this.extraActions.onOpenDreams();
        } else {
          store.patch({ hdf5ModalOpen: true, hdf5ModalTab: 'dreams' });
        }
      },
    );
    if (store.get().engineMode === 'rust-local') {
      this.pushItem(
        items,
        'Actions',
        'Center on Galaxy',
        'Solve center, rest frame and face-on axis of the loaded simulation',
        'center centre recenter galaxy frame face-on edge-on rotate angular momentum shrinking sphere native',
        28,
        () => this.extraActions.onRecenterGalaxy?.(),
      );
    }
    this.pushItem(
      items,
      'Actions',
      'Load Native Benchmark Galaxy',
      benchmarkSubtitle(NATIVE_BENCHMARK_GALAXY),
      `benchmark galaxy native rust ${NATIVE_BENCHMARK_GALAXY.suite} ${NATIVE_BENCHMARK_GALAXY.rawId ?? ''}`,
      28,
      () => {
        store.patch({ engineMode: 'rust-local' });
        store.selectObject(NATIVE_BENCHMARK_GALAXY);
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Load Native Benchmark Cluster',
      benchmarkSubtitle(NATIVE_BENCHMARK_CLUSTER),
      `benchmark cluster native rust ${NATIVE_BENCHMARK_CLUSTER.suite} ${NATIVE_BENCHMARK_CLUSTER.rawId ?? ''}`,
      28,
      () => {
        store.patch({ engineMode: 'rust-local' });
        store.selectObject(NATIVE_BENCHMARK_CLUSTER);
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Open Smart Sightline Finder',
      `${formatShortcutLabel('Mod+J')} — Filter rays by Strong O VI, LLS/DLA, Multiphase, Outflow or Disk`,
      'smart sightline finder filter query dla lls strong ovi multiphase outflow disk azimuth impact ray step cmd+j ctrl+j',
      29,
      () => this.extraActions.onToggleSightlineFinder?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Cast Local Simulation Sightline Survey (64 rays)',
      'Rayon-parallel exact SALSA Voronoi survey (/api/simulation/cast-survey)',
      'cast local simulation sightline survey 64 rays 36 100 salsa rayon hdf5 radial azimuthal bimodal covering fraction',
      28,
      () => this.extraActions.onCastLocalSurvey?.(64),
    );
    this.pushItem(
      items,
      'Actions',
      'Cast Sightline Ray (16-Ion Voigt Spectra)',
      'Space — Rust /api/ray/cast',
      'ray cast spectra voigt absorption',
      26,
      () => {
        uisfx.play('ray');
        this.onCastRay();
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Camera: Face-on',
      '1 — Align 3D stage to disk normal (0° inclination)',
      'camera preset canonical view face-on face view disk normal 3d viewport stage 1',
      26,
      () => this.extraActions.onCameraPreset?.('face-on'),
    );
    this.pushItem(
      items,
      'Actions',
      'Camera: Edge-on',
      '2 — Align 3D stage edge-on (90° inclination)',
      'camera preset canonical view edge-on edge view inclination 3d viewport stage 2',
      26,
      () => this.extraActions.onCameraPreset?.('edge-on'),
    );
    this.pushItem(
      items,
      'Actions',
      'Camera: Isometric',
      '3 — 35°/45° isometric 3D projection',
      'camera preset canonical view isometric iso 3d viewport projection 3',
      26,
      () => this.extraActions.onCameraPreset?.('iso'),
    );
    this.pushItem(
      items,
      'Actions',
      'Camera: Reset',
      '0 / R — Restore scale-appropriate default home view',
      'camera preset canonical view reset home recenter 3d viewport stage 0 r',
      26,
      () => this.extraActions.onCameraPreset?.('reset'),
    );
    this.pushItem(
      items,
      'Actions',
      '3D ROI Probe: Histograms & n×n 16-Ion Bundle',
      'B / Alt+Drag — Interactive 2D/3D ROI histograms and 16-ion sightline bundle',
      'roi probe box selection histogram bundle 16-ion covering fraction thor b',
      27,
      () => this.extraActions.onToggleRoiProbe?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Ortho / Perspective Camera',
      'Switch 3D viewport between zero-parallax Orthographic & Perspective projection',
      'projection ortho orthographic perspective camera fov thor parallel',
      26,
      () => this.extraActions.onToggleProjection?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Dark Matter Halo Overlay',
      '3D PartType1 NFW iso-density shells & projected contours',
      'dark matter dm halo parttype1 nfw 3d overlay contours layer',
      27,
      () => this.extraActions.onToggleDarkMatterHalo?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle SMBH Marker',
      '3D PartType5 central supermassive black hole & photon ring',
      'smbh black hole bh parttype5 marker photon ring 3d overlay layer',
      27,
      () => this.extraActions.onToggleSmbhMarker?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle 3D Doppler Sightline Ribbon (vₗₒₛ)',
      'Velocity-encoded 3D ray (blue approaching to amber receding) with cloud beads',
      'doppler ray v_los vlos velocity ribbon 3d sightline beads approaching receding blueshift redshift',
      27,
      () => this.extraActions.onToggleDopplerRay?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Switch Ionization Grid: CLOUDY c23.01 / FG20',
      'Restore the default CLOUDY c23.01 / FG20 grid in Analysis & Spectra',
      'cloudy c23 c23.01 fg20 ionization grid switch model default phase ratio uvb',
      27,
      () => this.extraActions.onSwitchCloudyModel?.('c23-fg20'),
    );
    this.pushItem(
      items,
      'Actions',
      'Switch Ionization Grid: CLOUDY c17.03 / FG11',
      'Select CLOUDY c17.03 / FG11 in Analysis & Spectra',
      'cloudy c17 c17.03 fg11 ionization grid switch model phase ratio',
      25,
      () => this.extraActions.onSwitchCloudyModel?.('c17-fg11'),
    );
    this.pushItem(
      items,
      'Actions',
      'Reset 3D Depth Slab',
      'Restore full [0.00, 1.00] 3D line-of-sight depth slab bounds',
      'depth slab clip slice near far bounds reset thor projection',
      25,
      () => this.extraActions.onResetDepthSlab?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Copy 12-Ion LaTeX Table',
      'Copy publication-ready kinematics table (W_r, Δv₉₀, log N_AOD)',
      'copy latex table kinematics ew dv90 aod tex paper spectra 12-ion',
      26,
      () => this.extraActions.onCopyLatexTable?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Copy Citations (BibTeX)',
      'Copy verified NASA ADS BibTeX references for active halo and atomic data',
      'copy citations bibtex ads literature references morton cloudy tumlinson nelson bib paper',
      25,
      () => this.extraActions.onCopyCitationsBibtex?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Keyboard Shortcuts (?)',
      '? — Open frosted keyboard shortcuts reference overlay',
      'keyboard shortcuts hotkeys keybindings help cheatsheet question mark ?',
      27,
      () => this.extraActions.onOpenShortcuts?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'History: Back',
      'Alt+← — Restore previous galaxy, cosmic scale, or sightline',
      'history back previous undo navigation alt left',
      26,
      () => this.extraActions.onHistoryBack?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'History: Forward',
      'Alt+→ — Step forward in navigation history stack',
      'history forward next redo navigation alt right',
      25,
      () => this.extraActions.onHistoryForward?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Observatory: Keck/HIRES (z=2)',
      'Optical 3000–10000 Å, R 45,000 (z_obs = 2.00)',
      'observatory preset keck hires optical redshift z=2 z2 detectability high-z',
      26,
      () => this.extraActions.onSelectObservatoryPreset?.('keck-hires', 2.0),
    );
    this.pushItem(
      items,
      'Actions',
      'Observatory: HST/COS (z=0)',
      'FUV 1135–1795 Å, R 18,000 (z_obs = 0.00)',
      'observatory preset hst cos fuv uv redshift z=0 z0 detectability local',
      26,
      () => this.extraActions.onSelectObservatoryPreset?.('hst-cos', 0.0),
    );
    this.pushItem(
      items,
      'Actions',
      'Pin Reference for Comparison',
      'Overlay current galaxy & sightline on Radial, fc & Spectra',
      'pin reference compare comparison overlay benchmark galaxy sightline',
      26,
      () => this.extraActions.onPinCompare?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Clear Comparison Reference',
      'Remove pinned reference overlay from Analysis & Spectra',
      'clear remove unpin comparison reference overlay',
      24,
      () => this.extraActions.onClearCompare?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Publication Figure Composer',
      '2×2 Quad / 1+2 Hero / 3-Col ApJ & MNRAS Builder (300 DPI PNG, Vector SVG, LaTeX)',
      'publication figure composer multi-panel 2x2 quad hero strip apj mnras svg png 300 dpi latex',
      29,
      () => this.extraActions.onOpenFigureComposer?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Undo Navigation / View',
      `${formatShortcutLabel('Mod+Z')} — Step back across object, sightline, scale, and tab changes`,
      'undo history back cmd+z ctrl+z revert previous view',
      27,
      () => this.extraActions.onUndo?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Redo Navigation / View',
      `${formatShortcutLabel('Mod+Shift+Z')} / ${formatShortcutLabel('Mod+Y')} — Re-apply undone object, sightline, scale, or tab change`,
      'redo history forward shift+cmd+z ctrl+y',
      26,
      () => this.extraActions.onRedo?.(),
    );
    this.pushItem(
      items,
      'Workspaces',
      'Open Workspace in New Window',
      'Pop out the active workspace into a synced browser window',
      'pop out popout new window multi monitor workspace sync broadcast',
      32,
      () => this.extraActions.onPopOutWorkspace?.(),
    );
    for (const ws of WORKSPACES) {
      this.pushItem(
        items,
        'Workspaces',
        `Switch Workspace: ${ws.label}`,
        `${ws.description} (${ws.shortcutHint})`,
        `workspace switch ${ws.id} ${ws.label} ${ws.description}`,
        31,
        () => this.extraActions.onSelectWorkspace?.(ws.id),
      );
      this.pushItem(
        items,
        'Workspaces',
        `Pop Out ${ws.label} in New Window`,
        `Open ${ws.label} workspace in a synced browser window (?workspace=${ws.id})`,
        `pop out popout new window workspace ${ws.id} ${ws.label}`,
        28,
        () => this.extraActions.onPopOutWorkspace?.(ws.id),
      );
    }
    for (const preset of listWorkspacePresets()) {
      this.pushItem(
        items,
        'Workspace Presets',
        `Workspace Preset: ${preset.name}`,
        preset.description,
        `workspace preset layout ${preset.name} ${preset.id} ${preset.theme} ${preset.layoutMode} ${preset.rightTab}`,
        27,
        () => this.extraActions.onApplyWorkspacePreset?.(preset.id),
      );
    }
    this.pushItem(
      items,
      'Workspace Presets',
      'Save Current Workspace Layout',
      'Persist active split ratio, right tab, theme, and camera view in localStorage',
      'save workspace preset layout custom localStorage snapshot',
      25,
      () => this.extraActions.onSaveWorkspacePreset?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Export Publication Figure / Session',
      `${formatShortcutLabel('Mod+Shift+E')} / ${formatShortcutLabel('Mod+S')} — 2×/3× PNG Composite & .cgs-session.json`,
      'export publication figure png journal paper save load session json',
      27,
      () => this.extraActions.onOpenExport?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Native Voronoi Super-Res',
      'Switch 3D stage between Native Voronoi raytracer and Nested LOD volume',
      'voronoi superres super resolution raytrace clipmap nested lod slice salsa rust 3d render mode',
      27,
      () => this.extraActions.onToggleVoronoiSuperres?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle GPU/FPS Perf HUD',
      'Opt-in WebGL2 FPS, frame time, GPU renderer & Rust RSS pill',
      'perf hud fps gpu telemetry renderer performance monitor',
      23,
      () => this.extraActions.onTogglePerfHud?.(),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Colorblind-Safe Palette (Cividis / Okabe-Ito)',
      'Locks 3D colormaps to Cividis and 2D series to Okabe-Ito + hollow saturated markers',
      'colorblind cvd accessibility cividis okabe ito deuteranopia protanopia palette safe',
      26,
      () => {
        const next = !store.get().colorblindSafe;
        uisfx.play(next ? 'toggle-on' : 'toggle-off');
        store.patch({ colorblindSafe: next });
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle dark/light theme',
      'T',
      'theme dark light alabaster obsidian mode appearance',
      25,
      () => store.patch({ theme: store.get().theme === 'dark' ? 'light' : 'dark' }),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle UI Sound Effects (uisfx)',
      'Web Audio tactile clicks (persisted in localStorage)',
      'sound audio sfx mute unmute uisfx',
      22,
      () => uisfx.toggle(),
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Auto-Orbit',
      'O',
      'orbit auto rotate spin turn camera 3d',
      22,
      () => store.patch({ autoOrbit: !store.get().autoOrbit }),
    );
    if (this.extraActions.onSaveSnapshot) {
      const save = this.extraActions.onSaveSnapshot;
      this.pushItem(
        items,
        'Actions',
        'Save 3D Snapshot (PNG)',
        'Current 3D view as a PNG',
        'snapshot screenshot png save export image 3d capture',
        21,
        () => save(),
      );
    }
    this.pushItem(
      items,
      'Actions',
      'Switch Layout: Split 3D + Spectra / 3D Focus / Spectra Focus',
      'Alt+1 / Alt+2 / Alt+3 — Workspace Layout',
      'layout split 3d spectra focus pane',
      20,
      () => {
        const activeWs = workspaceRouter.getActive();
        const effective = resolveEffectiveSplitLayout(activeWs, store.get().layoutMode);
        const selectWs = (ws: WorkspaceId) => {
          if (this.extraActions.onSelectWorkspace) {
            this.extraActions.onSelectWorkspace(ws);
          } else {
            workspaceRouter.setActive(ws);
          }
        };
        if (effective === 'split') {
          if (activeWs !== 'cgm') selectWs('cgm');
          store.patch({ layoutMode: '3d' });
        } else if (effective === '3d') {
          selectWs('spectra');
        } else {
          if (activeWs !== 'cgm') selectWs('cgm');
          store.patch({ layoutMode: 'split' });
        }
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Swap 3D / Spectra Sides',
      'Alt+S — Put spectra on the left or right while keeping split ratio',
      'swap panes sides left right spectra 3d flip layout workspace',
      24,
      () => {
        const next = store.toggleSwapPanes();
        uisfx.play(next ? 'toggle-on' : 'toggle-off');
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Reset Split Ratio (42 / 58)',
      'Alt+0 — Restore default 58% spectra width (or double-click divider)',
      'reset split ratio divider width default 42 58 spectra',
      22,
      () => {
        uisfx.play('click');
        this.extraActions.onResetSplitRatio?.();
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Atlas Sidebar',
      `${formatShortcutLabel('Mod+B')} / \\ — Show or collapse the object sidebar`,
      'toggle atlas sidebar rail collapse hide show panel',
      22,
      () => {
        uisfx.play('click');
        store.toggleRail();
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle 3D Viewport',
      'Show or hide the 3D viewport pane',
      'toggle 3d viewport pane hide show workspace',
      21,
      () => {
        uisfx.play('select');
        store.toggle3DPane();
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Spectra Pane',
      'Show or hide the spectra pane',
      'toggle spectra pane hide show workspace',
      21,
      () => {
        uisfx.play('select');
        store.toggleSpectraPane();
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Toggle Status Bar',
      'Alt+B — Show or hide the bottom status bar',
      'toggle status bar footer hide show workspace',
      21,
      () => {
        const next = !settingsStore.get().showPerfFooter;
        uisfx.play(next ? 'toggle-on' : 'toggle-off');
        settingsStore.update({ showPerfFooter: next });
      },
    );
    const feedbackItems: [FeedbackCommand, string, string, string][] = [
      ['report-problem', 'Report a Problem', 'Open a pre-filled GitHub bug report', 'bug issue report problem error broken'],
      ['send-feedback', 'Send Feedback', 'Open a pre-filled GitHub feedback form', 'feedback suggestion idea request comment'],
      ['copy-diagnostics', 'Copy Diagnostics', 'Copy version, engine and view details as text', 'diagnostics copy debug info version system'],
    ];
    for (const [cmd, title, subtitle, keywords] of feedbackItems) {
      this.pushItem(items, 'Actions', title, subtitle, keywords, 21, () => {
        if (this.extraActions.onFeedback) this.extraActions.onFeedback(cmd);
        else void runFeedbackCommand(cmd);
      });
    }
    this.pushItem(
      items,
      'Actions',
      'Open Documentation Portal (/docs)',
      'Full searchable docs — Install, 3D Studio, Toolkits, SDK, CLI, MCP & API',
      'docs documentation portal guide api reference cli sdk mcp benchmarks search /docs',
      21,
      () => {
        if (this.extraActions.onOpenDocs) {
          this.extraActions.onOpenDocs();
        } else {
          window.open(
            toServerAssetUrl(isTauriRuntime() ? '/docs/?desktop=1' : '/docs/'),
            '_blank',
            'noopener,noreferrer',
          );
        }
      },
    );
    this.pushItem(
      items,
      'Actions',
      'Documentation, Shortcuts & Data Credits (BibTeX)',
      'Help — 9 Guide Tabs & Citations',
      'help docs documentation shortcuts credits bibtex citations',
      20,
      () => store.openHelp('credits'),
    );
    this.pushItem(
      items,
      'Actions',
      'Check for Software Updates…',
      'GitHub Releases (GET /api/check-update)',
      'update version release upgrade check',
      18,
      () => requestUpdateCheck(),
    );

    // Pro-Studio Workspace Shortcuts & Quick Actions (2D Maps, 3D Viewport, Spectra Pane, Analysis)
    this.pushItem(
      items,
      '2D Maps',
      '2D Maps: Aperture Undo',
      `${formatShortcutLabel('Mod+Z')} — Undo the last 2D aperture or region edit`,
      '2d maps fits observatory aperture region undo history ctrl+z cmd+z',
      23,
      () => this.runWorkspaceButtonAction('fits', '[data-obs2d-undo]'),
    );
    this.pushItem(
      items,
      '2D Maps',
      '2D Maps: Aperture Redo',
      `${formatShortcutLabel('Mod+Shift+Z')} / ${formatShortcutLabel('Mod+Y')} — Redo the last undone 2D aperture edit`,
      '2d maps fits observatory aperture region redo history ctrl+shift+z cmd+shift+z ctrl+y',
      22,
      () => this.runWorkspaceButtonAction('fits', '[data-obs2d-redo]'),
    );
    this.pushItem(
      items,
      '2D Maps',
      '2D Maps: Clear / Delete Aperture',
      'Delete / Backspace — Delete active 2D aperture or clear drawn regions',
      '2d maps fits observatory aperture region delete backspace clear remove',
      22,
      () => this.runWorkspaceButtonAction('fits', '[data-obs2d-clear]'),
    );
    this.pushItem(
      items,
      '2D Maps',
      '2D Maps: Toggle Colormap Invert (_r)',
      'Toolbar — Invert the active 2D map colormap LUT (_r)',
      '2d maps fits colormap invert reverse _r lut colorbar',
      22,
      () => this.runWorkspaceButtonAction('fits', '[data-action="cmap-invert"]'),
    );
    this.pushItem(
      items,
      '2D Maps',
      '2D Maps: Auto-Scale vmin / vmax',
      'Toolbar — Auto-scale 2D map vmin/vmax to 1st–99th percentiles',
      '2d maps fits auto scale vmin vmax percentile colorbar limits stretch',
      22,
      () => this.runWorkspaceButtonAction('fits', '[data-action="scale-auto-p1-99"]'),
    );
    this.pushItem(
      items,
      '2D Maps',
      '2D Maps: Toggle Right Rail Collapse',
      'Toolbar — Collapse or expand the 2D Maps cursor profiler right rail',
      '2d maps fits right rail collapse expand drawer profiler sidebar toggle',
      21,
      () => this.runWorkspaceButtonAction('fits', '[data-obs2d-toggle-drawer]'),
    );

    this.pushItem(
      items,
      '3D Viewport',
      '3D Viewport: Camera Undo',
      `${formatShortcutLabel('Mod+Z')} — Step back to the previous 3D camera viewpoint`,
      '3d viewport camera undo history viewpoint fly-to ctrl+z cmd+z',
      23,
      () => this.runWorkspaceButtonAction('cgm', '[data-camera-history="undo"]'),
    );
    this.pushItem(
      items,
      '3D Viewport',
      '3D Viewport: Camera Redo',
      `${formatShortcutLabel('Mod+Shift+Z')} / ${formatShortcutLabel('Mod+Y')} — Re-apply the undone 3D camera viewpoint`,
      '3d viewport camera redo history viewpoint fly-to ctrl+shift+z cmd+shift+z ctrl+y',
      22,
      () => this.runWorkspaceButtonAction('cgm', '[data-camera-history="redo"]'),
    );

    this.pushItem(
      items,
      'Spectra Pane',
      'Spectra: Undo Zoom / Pan',
      `${formatShortcutLabel('Mod+Z')} — Undo the last spectrum velocity zoom or pan step`,
      'spectra pane spectrum zoom pan undo history velocity ctrl+z cmd+z',
      23,
      () =>
        this.runWorkspaceButtonAction('spectra', '[data-action="spectra-history-undo"]', {
          paneView: 'spectra',
        }),
    );
    this.pushItem(
      items,
      'Spectra Pane',
      'Spectra: Redo Zoom / Pan',
      `${formatShortcutLabel('Mod+Shift+Z')} / ${formatShortcutLabel('Mod+Y')} — Redo the last undone spectrum zoom or pan step`,
      'spectra pane spectrum zoom pan redo history velocity ctrl+shift+z cmd+shift+z ctrl+y',
      22,
      () =>
        this.runWorkspaceButtonAction('spectra', '[data-action="spectra-history-redo"]', {
          paneView: 'spectra',
        }),
    );
    this.pushItem(
      items,
      'Spectra Pane',
      'Spectra: Reset Zoom',
      `${formatShortcutLabel('Mod+0')} — Restore full velocity range in the Spectra pane`,
      'spectra pane spectrum reset zoom full velocity window ctrl+0 cmd+0',
      23,
      () =>
        this.runWorkspaceButtonAction('spectra', '[data-action="spectra-reset-zoom"]', {
          paneView: 'spectra',
        }),
    );
    this.pushItem(
      items,
      'Spectra Pane',
      'Spectra: Wheel Zoom-to-Cursor',
      'Scroll — Zoom spectrum velocity window anchored at the pointer cursor',
      'spectra pane spectrum wheel scroll zoom cursor velocity pointer',
      20,
      () => this.focusWorkspacePane('spectra', '.spectra-canvas, #spectra-pane', { paneView: 'spectra' }),
    );
    this.pushItem(
      items,
      'Spectra Pane',
      'Spectra: Drag-to-Pan',
      'Drag — Pan zoomed spectrum velocity window horizontally',
      'spectra pane spectrum drag pan velocity window scroll',
      20,
      () => this.focusWorkspacePane('spectra', '.spectra-canvas, #spectra-pane', { paneView: 'spectra' }),
    );
    this.pushItem(
      items,
      'Spectra Pane',
      'Spectra: Velocity Brush (Shift+Drag)',
      'Shift+Drag — Brush a velocity range across spectra and 3D sightline',
      'spectra pane spectrum shift drag velocity brush caliper ew selection',
      21,
      () => this.focusWorkspacePane('spectra', '.spectra-canvas, #spectra-pane', { paneView: 'spectra' }),
    );

    this.pushItem(
      items,
      'Analysis Workspace',
      'Analysis: Undo View / Filter',
      `${formatShortcutLabel('Mod+Z')} — Undo the last Analysis workspace view or filter change`,
      'analysis workspace view filter undo history phase diagram ctrl+z cmd+z',
      23,
      () =>
        this.runWorkspaceButtonAction('spectra', '[data-analysis-undo]', {
          paneView: 'analysis',
        }),
    );
    this.pushItem(
      items,
      'Analysis Workspace',
      'Analysis: Redo View / Filter',
      `${formatShortcutLabel('Mod+Shift+Z')} / ${formatShortcutLabel('Mod+Y')} — Redo the last undone Analysis view or filter change`,
      'analysis workspace view filter redo history phase diagram ctrl+shift+z cmd+shift+z ctrl+y',
      22,
      () =>
        this.runWorkspaceButtonAction('spectra', '[data-analysis-redo]', {
          paneView: 'analysis',
        }),
    );
    this.pushItem(
      items,
      'Analysis Workspace',
      'Analysis: Phase-Diagram Colormap Invert (_r)',
      'Toolbar — Invert phase-diagram publication colormap LUT (_r)',
      'analysis workspace phase diagram colormap invert reverse _r lut colorbar',
      22,
      () =>
        this.runWorkspaceButtonAction('spectra', '[data-phase-cmap-invert]', {
          paneView: 'analysis',
        }),
    );
    this.pushItem(
      items,
      'Analysis Workspace',
      'Analysis: Phase-Diagram Auto vmin / vmax',
      'Toolbar — Auto-range phase-diagram colorbar vmin/vmax to active sightline data',
      'analysis workspace phase diagram auto scale range vmin vmax colorbar',
      22,
      () =>
        this.runWorkspaceButtonAction('spectra', '[data-phase-range-auto]', {
          paneView: 'analysis',
        }),
    );

    for (const scaleId of SCALE_ORDER) {
      const s = SCALES[scaleId];
      this.pushItem(
        items,
        'Cosmic Scales',
        `${s.id} — ${s.name}`,
        `${s.rangeLabel} (${s.statsLabel})`,
        `${s.id} ${s.name} ${s.rangeLabel} scale jump`,
        24,
        () => {
          uisfx.play('scale');
          const first = CATALOG_OBJECTS.find((o) => o.scale === scaleId);
          if (first) store.selectObject(first);
        },
      );
    }

    for (const field of FIELDS) {
      this.pushItem(
        items,
        `Fields / ${field.group}`,
        field.label,
        `${field.shortLabel} (${field.unit})`,
        `${field.id} ${field.label} ${field.group} temet ion gas`,
        16,
        () => store.patch({ activeField: field.id }),
      );
    }

    for (const line of EMISSION_LINES_12) {
      this.pushItem(
        items,
        `CLOUDY c17.03 Emission / ${line.band}`,
        `${line.label} Surface Brightness`,
        `SB_${line.id} — [${line.sb_min}, ${line.sb_max}] erg s⁻¹ cm⁻² arcsec⁻²`,
        `emission sb cloudy ${line.id} ${line.label} ${line.short} ${line.band}`,
        14,
        () => store.patch({ renderMode: 'emission', activeEmissionLine: line.id }),
      );
    }

    const allObjs = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
    for (const obj of allObjs) {
      const objPrio = obj.isNativeBenchmark ? 16 : obj.suite === 'TNG50-1' ? 12 : 10;
      this.pushItem(
        items,
        `Objects / ${obj.scale}`,
        obj.name,
        `${obj.suite} / ${obj.massLabel} / z=${obj.redshift.toFixed(1)}`,
        `${obj.id} ${obj.rawId ?? ''} ${obj.name} ${obj.suite} ${obj.scale} ${obj.massLabel}`,
        objPrio,
        () => store.selectObject(obj),
      );
    }

    this.items = items;
    // Rows hold closures over the old items; re-run the search so removed entries cannot be selected.
    if (store.get().paletteOpen) this.filterAndRender(this.input.value);
  }

  refreshPresets(): void {
    if (this.disposed) return;
    this.rebuildCatalogItems();
  }

  private getRows(): HTMLButtonElement[] {
    return Array.from(this.resultsEl.querySelectorAll<HTMLButtonElement>('.palette-row'));
  }

  private isRowDisabled(row: HTMLButtonElement | undefined): boolean {
    if (!row) return false;
    return Boolean(row.disabled) || row.getAttribute('aria-disabled') === 'true';
  }

  private isIndexDisabled(idx: number, rows?: readonly HTMLButtonElement[]): boolean {
    const item = this.filtered[idx];
    if (!item) return true;
    if (item.disabled?.()) return true;
    return this.isRowDisabled(rows?.[idx]);
  }

  private findEnabledIndexFrom(
    start: number,
    delta: 1 | -1,
    rows: readonly HTMLButtonElement[],
  ): number {
    const n = this.filtered.length;
    if (n === 0) return -1;
    for (let step = 0; step < n; step++) {
      const idx = ((start + delta * step) % n + n) % n;
      if (!this.isIndexDisabled(idx, rows)) return idx;
    }
    return -1;
  }

  private findEdgeEnabledIndex(
    edge: 'first' | 'last',
    rows: readonly HTMLButtonElement[],
  ): number {
    return edge === 'first'
      ? this.findEnabledIndexFrom(0, 1, rows)
      : this.findEnabledIndexFrom(this.filtered.length - 1, -1, rows);
  }

  private stepSelection(baseIdx: number, delta: 1 | -1, rows: readonly HTMLButtonElement[]): number {
    const n = this.filtered.length;
    if (n === 0) return -1;
    const start =
      baseIdx < 0 || baseIdx >= n
        ? delta === 1
          ? 0
          : n - 1
        : (baseIdx + delta + n) % n;
    return this.findEnabledIndexFrom(start, delta, rows);
  }

  private filterAndRender(query: string): void {
    if (this.disposed) return;
    const q = query.trim().toLowerCase();
    const totalCatalog = CATALOG_OBJECTS.length + store.get().nativeSnapshots.length;

    const shown = this.items.filter((it) => it.visible?.() !== false);
    if (!q) {
      this.filtered = shown.slice(0, 20);
      this.totalMatches = shown.length;
      this.metaEl.textContent = `${totalCatalog} objects, ${FIELDS.length} fields, ${EMISSION_LINES_12.length} lines`;
    } else {
      const terms = paletteQueryTerms(q).map((t) => ({
        ...t,
        // A complete ion that exists lists only that ion; a half-typed one ("o v", "ne vi") lists the ions it starts.
        end: (!t.whole ? 'any' : shown.some((it) => termScore(t, it, 'word') >= 0) ? 'word' : 'numeral') as WordEnd,
      }));
      const scored: Array<{ item: PaletteItem; score: number }> = [];

      for (const it of shown) {
        let totalScore = it.priority * 0.25;
        let matchedAll = true;
        for (const term of terms) {
          const s = termScore(term, it, term.end);
          if (s < 0) {
            matchedAll = false;
            break;
          }
          totalScore += s;
        }
        if (matchedAll) {
          scored.push({ item: it, score: totalScore });
        }
      }

      scored.sort((a, b) => b.score - a.score);
      this.totalMatches = scored.length;
      // One header per group: groups ordered by their best hit, so row 0 stays the top match.
      const top = scored.slice(0, 32).map((s) => s.item);
      const groupRank = new Map<string, number>();
      for (const it of top) if (!groupRank.has(it.group)) groupRank.set(it.group, groupRank.size);
      this.filtered = top.sort((a, b) => groupRank.get(a.group)! - groupRank.get(b.group)!);
      this.metaEl.textContent = `${this.totalMatches} result${this.totalMatches === 1 ? '' : 's'}`;
    }
    if (this.filtered.length === 0) {
      this.selectedIndex = -1;
    } else {
      const clamped = Math.max(0, Math.min(this.selectedIndex, this.filtered.length - 1));
      this.selectedIndex = this.isIndexDisabled(clamped)
        ? this.findEdgeEnabledIndex('first', [])
        : clamped;
    }

    this.renderRows();
  }

  private syncSelectedRow(rows: readonly HTMLButtonElement[] = this.getRows()): void {
    let activeId: string | null = null;
    rows.forEach((r, i) => {
      const isSelected = i === this.selectedIndex && !this.isIndexDisabled(i, rows);
      r.classList.toggle('selected', isSelected);
      r.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      if (isSelected) {
        activeId = r.id || null;
        r.scrollIntoView({ block: 'nearest' });
      }
    });
    if (activeId) {
      this.input.setAttribute('aria-activedescendant', activeId);
    } else {
      this.input.removeAttribute('aria-activedescendant');
    }
  }

  private renderRows(): void {
    this.resultsEl.innerHTML = '';
    if (this.filtered.length === 0) {
      this.input.removeAttribute('aria-activedescendant');
      this.resultsEl.innerHTML = `<div role="presentation" class="palette-empty">No results</div>`;
      return;
    }

    let lastGroup = '';
    const frag = document.createDocumentFragment();
    this.filtered.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        const header = document.createElement('div');
        header.className = 'palette-group-title';
        header.setAttribute('role', 'presentation');
        header.textContent = item.group;
        frag.appendChild(header);
      }

      const row = document.createElement('button');
      row.type = 'button';
      row.id = `cgs-palette-opt-${idx}`;
      row.setAttribute('role', 'option');
      const isDisabled = Boolean(item.disabled?.());
      const isSelected = !isDisabled && idx === this.selectedIndex;
      if (isDisabled) {
        row.disabled = true;
        row.setAttribute('aria-disabled', 'true');
      }
      row.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      row.className = `palette-row${isSelected ? ' selected' : ''}`;
      row.innerHTML = `
        <span class="palette-row-title">${escapeHtml(item.title)}</span>
        <span class="palette-row-sub mono">${escapeHtml(item.subtitle)}</span>
      `;
      const syncHighlight = () => {
        if (this.disposed || !store.get().paletteOpen || item.disabled?.() || this.isRowDisabled(row)) {
          return;
        }
        this.selectedIndex = idx;
        this.resultsEl.querySelectorAll('.palette-row').forEach((r, i) => {
          const active = i === idx;
          r.classList.toggle('selected', active);
          r.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        this.input.setAttribute('aria-activedescendant', row.id);
      };
      row.addEventListener('mouseenter', syncHighlight);
      row.addEventListener('focus', syncHighlight);
      row.addEventListener('click', () => {
        if (this.disposed || !store.get().paletteOpen || item.disabled?.() || this.isRowDisabled(row)) {
          return;
        }
        uisfx.play('select');
        store.patch({ paletteOpen: false });
        this.runItem(item);
      });
      frag.appendChild(row);
    });
    this.resultsEl.appendChild(frag);
    if (this.selectedIndex >= 0 && this.selectedIndex < this.filtered.length) {
      this.input.setAttribute('aria-activedescendant', `cgs-palette-opt-${this.selectedIndex}`);
    } else {
      this.input.removeAttribute('aria-activedescendant');
    }
  }
}
