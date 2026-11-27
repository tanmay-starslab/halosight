import { APP_VERSION, CATALOG_OBJECTS } from '../data/catalog';
import { macroStore, type MacroStoreState } from '../state/macroStore';
import { store } from '../state/store';
import type { LayoutMode, ScaleId, StudioState, UiMode } from '../types';
import { uisfx } from '../utils/uisfx';
import { escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

export const GITHUB_REPO_URL = 'https://github.com/tanmay-starslab/cosmic-gas-studio';

const GITHUB_ICON_SVG = iconSvg('github', 14);
const SOUND_ON_SVG = iconSvg('sound-on', 13);
const SOUND_OFF_SVG = iconSvg('sound-off', 13);
const THEME_SUN_SVG = iconSvg('sun', 13);
const THEME_MOON_SVG = iconSvg('moon', 13);
const UPDATE_ICON_SVG = iconSvg('refresh', 13);
const ASK_ICON_SVG = iconSvg('ask', 13);
const TERMINAL_ICON_SVG = iconSvg('terminal', 13);
const SETTINGS_ICON_SVG = iconSvg('settings', 14);
const HELP_ICON_SVG = iconSvg('help', 14);
const SIDEBAR_ICON_SVG = iconSvg('sidebar', 14);

export const COSMIC_LOGO_SVG = `
<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <ellipse cx="12" cy="12" rx="9.5" ry="5.6" transform="rotate(-24 12 12)" stroke="currentColor" stroke-width="1.35" opacity="0.88"/>
  <ellipse cx="12" cy="12" rx="5.2" ry="3.0" transform="rotate(-24 12 12)" stroke="var(--gold)" stroke-width="1.15" opacity="0.85"/>
  <line x1="2.5" y1="18.2" x2="21.5" y2="5.8" stroke="var(--gold)" stroke-width="1.35" stroke-linecap="round"/>
  <line x1="7.2" y1="13.8" x2="8.5" y2="15.8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
  <line x1="11.4" y1="11.0" x2="12.7" y2="13.0" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
  <line x1="15.6" y1="8.3" x2="16.9" y2="10.3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
  <circle cx="12" cy="12" r="1.7" fill="currentColor"/>
</svg>
`;

export interface TopHeaderActions {
  onRecenter: () => void;
  onExportCsv: () => void;
  onSavePng: () => void;
  onToggleHandsFree: () => void;
  onToggleAsk?: () => void;
  onOpenSettings?: () => void;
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
  onOpenPerfProfiler?: () => void;
  onOpenArchiveCollector?: () => void;
  onOpenMacroRecorder?: (tab?: 'ipynb' | 'python' | 'batch' | 'json') => void;
  onOpenAdaptiveLod?: () => void;
  onOpenIonZoom?: () => void;
  onOpenLyaMcrt?: () => void;
  onOpenWorkflowWorkbench?: () => void;
  onOpenScaleLadder?: () => void;
  onOpenProjectBundler?: () => void;
  onSetUiMode?: (mode: UiMode) => void;
}

type MenuName = 'file' | 'view' | 'window' | 'help' | null;
type OpenMenuName = Exclude<MenuName, null>;

const MENU_ORDER: readonly OpenMenuName[] = ['file', 'view', 'window', 'help'];

let topHeaderStylesInjected = false;
function ensureTopHeaderStyles(): void {
  if (topHeaderStylesInjected || typeof document === 'undefined') return;
  topHeaderStylesInjected = true;
  if (document.getElementById('cgs-topheader-ux-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-topheader-ux-styles';
  style.textContent = `
    .header-breadcrumb .crumb-sep:empty {
      display: inline-block;
      width: 1px;
      height: 12px;
      background: var(--border-strong);
      opacity: 0.7;
      flex-shrink: 0;
    }
    .menu-option:focus-visible {
      background: var(--bg-active);
      outline: 2px solid var(--accent-border, var(--gold));
      outline-offset: -2px;
    }
    .header-macro-pill {
      gap: 5px;
      padding: 0 8px;
    }
    .header-macro-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--text-muted);
      flex-shrink: 0;
      transition: background-color 180ms ease, box-shadow 180ms ease;
    }
    .header-macro-pill.has-steps:not(.is-recording) .header-macro-dot {
      background: var(--gold);
    }
    .header-macro-pill.is-recording {
      border-color: rgba(239, 68, 68, 0.72);
      background: rgba(220, 38, 38, 0.16);
      color: var(--text-primary);
    }
    .header-macro-pill.is-recording .header-macro-dot {
      background: #ef4444;
      box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.28);
      animation: cgsMacroHeaderPulse 1.3s ease-in-out infinite;
    }
    .header-macro-count {
      font-family: var(--font-mono);
      font-size: 10.5px;
      padding: 0 4px;
      border-radius: 4px;
      background: var(--bg-surface-2);
      color: var(--text-primary);
    }
    @keyframes cgsMacroHeaderPulse {
      0%, 100% { box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.34); }
      50% { box-shadow: 0 0 0 5px rgba(239, 68, 68, 0.08); }
    }
    @media (max-width: 1180px) {
      .header-macro-pill {
        padding: 0 6.5px;
      }
    }
    @media (max-width: 1100px) {
      .header-macro-label {
        display: none;
      }
    }
  `;
  document.head.appendChild(style);
}

export class TopHeader {
  readonly el: HTMLElement;
  private layoutBtns = new Map<LayoutMode, HTMLButtonElement>();
  private uiModeBtns = new Map<UiMode, HTMLButtonElement>();
  private breadcrumbEl!: HTMLButtonElement;
  private soundBtn!: HTMLButtonElement;
  private themeBtn!: HTMLButtonElement;
  private askBtn!: HTMLButtonElement;
  private notebookBtn!: HTMLButtonElement;
  private computePillBtn!: HTMLButtonElement;
  private computePillLabelEl!: HTMLElement;
  private macroPillBtn!: HTMLButtonElement;
  private macroPillLabelEl!: HTMLElement;
  private macroPillCountEl!: HTMLElement;
  private openMenu: MenuName = null;
  private actions: TopHeaderActions;

  constructor(actions: TopHeaderActions) {
    ensureTopHeaderStyles();
    this.actions = actions;
    this.el = document.createElement('header');
    this.el.className = 'top-header';
    this.render();
    this.sync(store.get());
    this.syncSound(uisfx.isEnabled());
    this.syncMacro(macroStore.get());
    store.subscribe((state) => this.sync(state));
    uisfx.subscribe((enabled) => this.syncSound(enabled));
    macroStore.subscribe((mState) => this.syncMacro(mState));
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="header-left">
        <button
          class="icon-btn-flat"
          data-action="toggle-rail"
          data-tip-title="Toggle Object Sidebar"
          data-tip="Show or collapse the 901-object Cosmic Atlas & simulation rail."
          data-tip-shortcut="⌘B"
          aria-label="Toggle Object Sidebar"
        >
          ${SIDEBAR_ICON_SVG}
        </button>

        <div
          class="brand-mark"
          data-tip-title="Cosmic Gas Studio"
          data-tip="Unified 3D volume raymarcher & synthetic absorption/emission spectroscopy across ISM, CGM, ICM, and IGM."
          data-tip-physics="1 pc to 100 Mpc  |  SALSA Voronoi + CLOUDY c17.03 / c23.01"
        >
          <span class="brand-logo">${COSMIC_LOGO_SVG}</span>
          <span class="brand-title">Cosmic Gas Studio</span>
          <span class="explorer-mode-badge" aria-hidden="true">Explorer</span>
        </div>

        <nav class="menu-bar" aria-label="Application menu">
          <div class="menu-item-wrap">
            <button
              class="menu-trigger"
              data-menu="file"
              data-tip-title="File Menu"
              data-tip="Open local simulations, export spectra/figures, save sessions, or open Settings."
              aria-haspopup="menu"
              aria-expanded="false"
            >File</button>
            <div class="menu-dropdown" data-dropdown="file" role="menu">
              <button class="menu-option" role="menuitem" data-cmd="open-hdf5">
                <span>Open Simulation / Snapshot…</span>
                <span class="menu-kbd">⌘O</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-universal-importer">
                <span>Universal Multi-Code Importer…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-remote-compute">
                <span>Remote SSH &amp; HPC Cluster…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="export-csv">
                <span>Export Spectrum (CSV)</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="save-png">
                <span>Save 3D Snapshot (PNG)</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-figure-composer">
                <span>Publication Figure Composer…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-vo-interop">
                <span>Virtual Observatory, SAMP &amp; Auto-BibTeX…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-macro-recorder">
                <span>Python Macro &amp; Jupyter (.ipynb) Studio…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-project-bundler">
                <span>Project Bundler (.cgsproj) &amp; Deep Links…</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitem" data-cmd="open-settings">
                <span>Settings…</span>
                <span class="menu-kbd">⌘,</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="check-updates">
                <span>Check for Updates…</span>
              </button>
            </div>
          </div>

          <div class="menu-item-wrap">
            <button
              class="menu-trigger"
              data-menu="view"
              data-tip-title="View Menu"
              data-tip="Control 3D layers, camera recentering, colorblind-safe palette, theme, audio, and Settings."
              aria-haspopup="menu"
              aria-expanded="false"
            >View</button>
            <div class="menu-dropdown" data-dropdown="view" role="menu">
              <button class="menu-option" role="menuitem" data-cmd="toggle-rail">
                <span>Toggle Object Sidebar</span>
                <span class="menu-kbd">\\ / ⌘B</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="recenter" data-tip-title="Re-center 3D Camera" data-tip="Restore home camera framing (1 Face-on, 2 Edge-on, 3 Iso, 0 Reset)." data-tip-shortcut="R">
                <span>Re-center 3D Camera</span>
                <span class="menu-kbd">0 / R</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-handsfree">
                <span>Hands-Free (Head &amp; Hand)</span>
                <span class="menu-meta">
                  <span class="menu-check" data-check="handsFree"></span>
                  <span class="menu-kbd">H</span>
                </span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-orbit">
                <span data-label="orbit-check">Auto-Orbit</span>
                <span class="menu-meta">
                  <span class="menu-check" data-check="autoOrbit"></span>
                  <span class="menu-kbd">O</span>
                </span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitem" data-cmd="toggle-stars">
                <span data-label="stars-check">Stars / Stellar Light</span>
                <span class="menu-check" data-check="stars"></span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-dust">
                <span data-label="dust-check">Dust Lanes / Extinction</span>
                <span class="menu-check" data-check="dust"></span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-virial">
                <span>${formatMathHtml('Virial R_200c Shell')}</span>
                <span class="menu-check" data-check="virialShell"></span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-sightline">
                <span>3D Sightline Ray</span>
                <span class="menu-check" data-check="sightline"></span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitem" data-cmd="toggle-cvd">
                <span>Colorblind-Safe Palette (Cividis / Okabe-Ito)</span>
                <span class="menu-check" data-check="colorblindSafe"></span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-sound">
                <span>UI Sound Effects (uisfx)</span>
                <span class="menu-check" data-check="sound"></span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-theme">
                <span data-label="theme-mode">Switch to Light Alabaster</span>
                <span class="menu-kbd">T</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="toggle-ui-mode">
                <span data-label="ui-mode-toggle">Switch to Explorer Mode</span>
                <span class="menu-kbd">⇧E</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitem" data-cmd="open-settings">
                <span>Studio Settings…</span>
                <span class="menu-kbd">⌘,</span>
              </button>
            </div>
          </div>

          <div class="menu-item-wrap">
            <button
              class="menu-trigger"
              data-menu="window"
              data-tip-title="Labs &amp; Window Menu"
              data-tip="Launch all 19 astrophysics labs by category, switch cosmic scales, and change workspace layouts."
              aria-label="Labs and Window Menu"
              aria-haspopup="menu"
              aria-expanded="false"
            >Labs</button>
            <div class="menu-dropdown menu-dropdown-labs" data-dropdown="window" role="menu">
              <div class="menu-labs-strip">
                <div class="menu-strip-group" role="group" aria-label="Jump to cosmic scale">
                  <span class="menu-strip-label">Scale</span>
                  <button class="menu-chip" role="menuitem" data-cmd="scale-ism">
                    <span>ISM</span><span class="menu-chip-count">6</span><span class="menu-check menu-chip-check" data-scale-check="ISM"></span>
                  </button>
                  <button class="menu-chip" role="menuitem" data-cmd="scale-cgm">
                    <span>CGM</span><span class="menu-chip-count">507</span><span class="menu-check menu-chip-check" data-scale-check="CGM"></span>
                  </button>
                  <button class="menu-chip" role="menuitem" data-cmd="scale-icm">
                    <span>ICM</span><span class="menu-chip-count">382</span><span class="menu-check menu-chip-check" data-scale-check="ICM"></span>
                  </button>
                  <button class="menu-chip" role="menuitem" data-cmd="scale-igm">
                    <span>IGM</span><span class="menu-chip-count">6</span><span class="menu-check menu-chip-check" data-scale-check="IGM"></span>
                  </button>
                  <button
                    class="menu-chip"
                    role="menuitem"
                    data-cmd="open-scale-ladder"
                    title="Open Interactive 16-Order-of-Magnitude Cosmic Scale Ladder Navigator"
                    style="border-color: var(--accent-border, var(--gold)); color: var(--accent-text, var(--gold));"
                  >
                    <span>Scale Ladder</span>
                  </button>
                </div>
                <div class="menu-strip-sep" aria-hidden="true"></div>
                <div class="menu-strip-group" role="group" aria-label="Workspace layout">
                  <span class="menu-strip-label">Layout</span>
                  <button class="menu-chip" role="menuitem" data-cmd="layout-split" title="Split 3D + Spectra (Alt+1)">
                    <span>Split</span><span class="menu-check menu-chip-check" data-layout-check="split"></span>
                  </button>
                  <button class="menu-chip" role="menuitem" data-cmd="layout-3d" title="3D Focus (Alt+2)">
                    <span>3D</span><span class="menu-check menu-chip-check" data-layout-check="3d"></span>
                  </button>
                  <button class="menu-chip" role="menuitem" data-cmd="layout-spectra" title="Spectra Focus (Alt+3)">
                    <span>Spectra</span><span class="menu-check menu-chip-check" data-layout-check="spectra"></span>
                  </button>
                </div>
              </div>

              <div class="menu-labs-grid">
                <div class="menu-labs-col">
                  <div class="menu-cat-group" role="group" aria-label="Spectroscopy and Fitting">
                    <div class="menu-cat-head">Spectroscopy &amp; Fitting</div>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-voigt-lab">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('explainer', 13)}</span><span>Voigt &amp; AOD Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-blind-finder">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('search', 13)}</span><span>Blind Line Finder &amp; BIC Voigt Fitter</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-bayesian-lab">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('scatter', 13)}</span><span>Bayesian Photoionization &amp; MCMC Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-ion-zoom">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('search', 13)}</span><span>Ion Zoom &amp; Multi-Component Analysis</span></span>
                      <span class="menu-kbd">↵</span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-ifu-viewer">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('ifu-cube', 13)}</span><span>3D FITS IFU Viewer</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-igm-eor">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('morph-web', 13)}</span><span>${formatMathHtml('IGM Ly$\\alpha$ $P_{\\rm 1D}(k)$ & 21 cm EoR Observatory')}</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-reionization">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('morph-web', 13)}</span><span>Cosmic Dawn, JWST UVLF &amp; Reionization Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-lya-mcrt">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('explainer', 13)}</span><span>${formatMathHtml('Lyα Resonant MCRT & CGM Halo Studio')}</span></span>
                    </button>
                  </div>

                  <div class="menu-cat-group" role="group" aria-label="ISM, Disks and Multi-Messenger">
                    <div class="menu-cat-head">ISM, Disks &amp; Multi-Messenger</div>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-starforge-gmc">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('star', 13)}</span><span>STARFORGE Sub-pc GMC &amp; Star Formation</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-stellar-evo">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('star', 13)}</span><span>Stellar Evolution, Gaia DR3 CMD &amp; Asteroseismology</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-proto-disk">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('radio-dish', 13)}</span><span>Protoplanetary Disks, Snowlines &amp; ALMA DSHARP</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-exoplanet-spec">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('jwst-prism', 13)}</span><span>Exoplanet Spectroscopy &amp; JWST Biosignatures</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-habitability-ebm">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('star', 13)}</span><span>Habitable Zones, 1D Climate EBM &amp; Snowball Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-stellar-wind">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('star', 13)}</span><span>Parker Stellar Winds &amp; Exoplanet Space Weather Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-disk-ism">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('sliders', 13)}</span><span>Disk / ISM &amp; HI–H<sub>2</sub> Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-jwst-alma">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('jwst-prism', 13)}</span><span>JWST / ALMA Nebular &amp; SED Observatory</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-pdr-astrochem">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('jwst-prism', 13)}</span><span>PDR / XDR Astrochemistry &amp; Non-LTE CO SLED Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-mock-sps">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('star', 13)}</span><span>Mock SPS, Lick Indices &amp; JWST / LSST Studio</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-outflows-lab">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('shockwave', 13)}</span><span>Galactic Outflows &amp; Winds Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-cosmic-rays">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('shockwave', 13)}</span><span>Cosmic Ray Transport &amp; Feedback</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-chem-evo">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('scatter', 13)}</span><span>Chemical Evolution &amp; Nucleosynthesis Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-radio-observatory">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('radio-dish', 13)}</span><span>Radio Synchrotron &amp; HI 21 cm</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-mhd-topology">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('mhd-field', 13)}</span><span>3D MHD Topology, LIC &amp; RM Synthesis</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-dust-polarization">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('mhd-field', 13)}</span><span>${formatMathHtml('Dust Polarization, Zeeman $B_{\\rm LOS}$ & ALMA / Planck')}</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-frb-tomography">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('radio-dish', 13)}</span><span>FRB Tomography &amp; Missing Baryons</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-multimessenger">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('eye', 13)}</span><span>Multi-Messenger &amp; X-Ray Microcalorimeter</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-xrism-sz">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('explainer', 13)}</span><span>XRISM Fe-K, SZ &amp; Hydrostatic Bias Lab</span></span>
                    </button>
                  </div>

                  <div class="menu-cat-group" role="group" aria-label="Comparison, Brushing and Movies">
                    <div class="menu-cat-head">Comparison, Brushing &amp; Movies</div>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-multisim-compare">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('compare', 13)}</span><span>Multi-Sim Comparison Studio</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-timeseries">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('timeseries', 13)}</span><span>Time-Series &amp; Subbox Movie Studio</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-scaling-explorer">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('scatter', 13)}</span><span>Scaling Relations Explorer</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-ml-phase-space">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('scatter', 13)}</span><span>ML Phase-Space &amp; Anomaly Studio</span></span>
                    </button>
                  </div>
                </div>

                <div class="menu-labs-col">
                  <div class="menu-cat-group" role="group" aria-label="Dynamics, Clusters and Lensing">
                    <div class="menu-cat-head">Dynamics, Clusters &amp; Lensing</div>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-dm-halo-lab">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('scatter', 13)}</span><span>Dark Matter Halo &amp; SPARC Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-lensing-phase-space">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('hex', 13)}</span><span>Gravitational Lensing &amp; Phase-Space Infall</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-lss-bao">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('morph-web', 13)}</span><span>Large-Scale Structure, BAO &amp; RSD (DESI / Euclid)</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-cmb-spectra">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('morph-web', 13)}</span><span>CMB Power Spectra &amp; Inflationary Polarization</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-substructure-lab">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('morph-web', 13)}</span><span>Substructure &amp; Satellites Lab (SHMF / TBTF)</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-shocks-cavities">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('shockwave', 13)}</span><span>3D Shocks, RPS &amp; X-Ray Cavities</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-morph-env">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('morph-web', 13)}</span><span>Morphology &amp; Cosmic Web</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-merger-history">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('history-tree', 13)}</span><span>Merger Tree &amp; SubLink History</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-cosmo-evolution">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('history-tree', 13)}</span><span>Cosmological Halo Assembly &amp; Baryon-Cycle Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-galactic-dynamics">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('morph-web', 13)}</span><span>Galactic Dynamics, 3D Orbits &amp; Gaia DR3 Streams</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-agn-smbh">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('morph-web', 13)}</span><span>AGN Disk, Reverberation &amp; SMBH Scaling</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-gw-smbh">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('shockwave', 13)}</span><span>GW SMBH Binary Merger &amp; Host Studio</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-transients">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('star', 13)}</span><span>Supernova, Kilonova &amp; TDE Transients Studio</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-neutron-star">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('star', 13)}</span><span>Neutron Star EoS, NICER M-R &amp; Pulsar Observatory</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-xray-binary">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('shockwave', 13)}</span><span>Black Hole X-Ray Binaries &amp; Relativistic Fe K&#945; Spin Lab</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-grb-afterglow">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('shockwave', 13)}</span><span>GRB Relativistic Jets &amp; Afterglow Observatory</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-blazar-neutrino">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('shockwave', 13)}</span><span>Multi-Messenger Blazar &amp; IceCube Neutrino Lab</span></span>
                    </button>
                  </div>

                  <div class="menu-cat-group" role="group" aria-label="Workflow, Compute and Interop">
                    <div class="menu-cat-head">Workflow, Compute &amp; Interop</div>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-workflow-workbench">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('history-tree', 13)}</span><span>Guided Science Workflows &amp; Workbench</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-project-bundler">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('folder-layers', 13)}</span><span>Project Bundler (.cgsproj) &amp; Deep Links</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-universal-importer">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('folder-layers', 13)}</span><span>Universal Multi-Code Simulation Importer</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-macro-recorder">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('file', 13)}</span><span>Python Macro &amp; Jupyter (.ipynb) Studio</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-adaptive-lod">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('ifu-cube', 13)}</span><span>Adaptive Spatial LOD Studio (SVO)</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-remote-compute">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('server-cluster', 13)}</span><span>Remote SSH &amp; HPC Cluster Compute</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="toggle-notebook-console">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('terminal', 13)}</span><span>Live Python &amp; Jupyter Console</span></span>
                      <span class="menu-kbd">⇧⌘J</span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-perf-profiler">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('sliders', 13)}</span><span>Performance &amp; Memory Profiler Studio</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-vo-interop">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('folder-layers', 13)}</span><span>Virtual Observatory (VOTable / SAMP / BibTeX)</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-archive-collector">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('search', 13)}</span><span>IVOA TAP Archive Collector &amp; Galaxy–QSO Studio</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-figure-composer">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('file', 13)}</span><span>Publication Figure Composer</span></span>
                    </button>
                    <button class="menu-option menu-lab-opt" role="menuitem" data-cmd="open-settings">
                      <span class="menu-opt-lead"><span class="menu-opt-icon">${iconSvg('settings', 13)}</span><span>Studio Settings</span></span>
                      <span class="menu-kbd">⌘,</span>
                    </button>
                  </div>

                  <div class="menu-cat-group menu-presets-group" role="group" aria-label="Workspace Presets">
                    <div class="menu-cat-head">Workspace Presets</div>
                    <div class="menu-preset-pills">
                      <button class="menu-chip" role="menuitem" data-cmd="preset-spectroscopy-lab">
                        <span>Spectroscopy</span><span class="menu-check menu-chip-check" data-preset-check="spectroscopy-lab"></span>
                      </button>
                      <button class="menu-chip" role="menuitem" data-cmd="preset-cluster-icm-xray">
                        <span>Cluster X-Ray</span><span class="menu-check menu-chip-check" data-preset-check="cluster-icm-xray"></span>
                      </button>
                      <button class="menu-chip" role="menuitem" data-cmd="preset-catalog-explorer">
                        <span>Catalog</span><span class="menu-check menu-chip-check" data-preset-check="catalog-explorer"></span>
                      </button>
                      <button class="menu-chip" role="menuitem" data-cmd="preset-3d-presentation">
                        <span>3D Stage</span><span class="menu-check menu-chip-check" data-preset-check="3d-presentation"></span>
                      </button>
                      <button class="menu-chip" role="menuitem" data-cmd="preset-save-current">
                        <span>Save Layout…</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div class="menu-labs-footer">
                <button class="menu-footer-btn" role="menuitem" data-cmd="open-hdf5">
                  <span>Open Sim…</span><span class="menu-kbd">⌘O</span>
                </button>
                <button class="menu-footer-btn" role="menuitem" data-cmd="undo-nav">
                  <span>Undo</span><span class="menu-kbd">⌘Z</span>
                </button>
                <button class="menu-footer-btn" role="menuitem" data-cmd="redo-nav">
                  <span>Redo</span><span class="menu-kbd">⇧⌘Z</span>
                </button>
                <button class="menu-footer-btn menu-footer-btn-right" role="menuitem" data-cmd="open-palette">
                  <span>Command Palette</span><span class="menu-kbd">⌘K</span>
                </button>
              </div>
            </div>
          </div>

          <div class="menu-item-wrap">
            <button
              class="menu-trigger"
              data-menu="help"
              data-tip-title="Help Menu"
              data-tip="Documentation, keyboard shortcuts, radiative-transfer explainer, and BibTeX citations."
              aria-haspopup="menu"
              aria-expanded="false"
            >Help</button>
            <div class="menu-dropdown" data-dropdown="help" role="menu">
              <button class="menu-option" role="menuitem" data-cmd="toggle-ask">
                <span>Ask Cosmic Gas Studio</span>
                <span class="menu-kbd">A</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="open-explainer">
                <span>How Was This Spectrum Made?</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="help-docs">
                <span>Documentation &amp; User Guide</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="help-shortcuts">
                <span>Keyboard Shortcuts</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="help-credits">
                <span>Data Credits &amp; Citations</span>
              </button>
              <div class="menu-divider"></div>
              <button class="menu-option" role="menuitem" data-cmd="open-github">
                <span>GitHub Repository &amp; Issues ↗</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="check-updates">
                <span>Check for Updates…</span>
              </button>
              <button class="menu-option" role="menuitem" data-cmd="help-about">
                <span>About Cosmic Gas Studio v${APP_VERSION}</span>
              </button>
            </div>
          </div>
        </nav>
      </div>

      <button
        type="button"
        class="header-breadcrumb"
        data-slot="breadcrumb"
        data-action="open-palette"
        data-tip-title="Command Palette &amp; Fuzzy Search"
        data-tip="Jump across all 901 galaxies/clusters, TEMET fields, CLOUDY emission lines, and studio commands."
        data-tip-shortcut="⌘K"
        aria-label="Open Command Palette"
      ></button>

      <div class="header-right">
        <div
          class="segmented ui-mode-segmented"
          role="group"
          aria-label="Workspace mode"
          data-ui-mode-toggle
        >
          <button
            type="button"
            class="segmented-btn ui-mode-btn"
            data-ui-mode-btn="explorer"
            aria-pressed="false"
            data-tip-title="Explorer Mode (Guided 3D Discovery)"
            data-tip="Calm full-bleed 3D universe discovery with plain-English stories, visual layers, camera presets, and interactive starlight beams."
            data-tip-shortcut="Shift+E"
          >Explorer</button>
          <button
            type="button"
            class="segmented-btn ui-mode-btn"
            data-ui-mode-btn="research"
            aria-pressed="true"
            data-tip-title="Research Mode (Full Observatory)"
            data-tip="Complete astrophysics studio with 901 galaxies & clusters, 19 labs, Voigt/MCMC fitting, and multi-panel spectroscopy."
            data-tip-shortcut="Shift+E"
          >Research</button>
        </div>

        <div class="segmented" role="group" aria-label="Workspace layout">
          <button
            class="segmented-btn"
            data-layout="split"
            data-tip-title="Split Workspace"
            data-tip="View the interactive 3D gas volume side-by-side with live synthetic spectra and analysis."
            data-tip-shortcut="Alt+1"
          >Split</button>
          <button
            class="segmented-btn"
            data-layout="3d"
            data-tip-title="3D Volume Focus"
            data-tip="Expand the WebGL2 multi-level 3D renderer and Voronoi inspector to full width."
            data-tip-shortcut="Alt+2"
          >3D</button>
          <button
            class="segmented-btn"
            data-layout="spectra"
            data-tip-title="Spectra &amp; Analysis Focus"
            data-tip="Expand multi-ion absorption spectra, detectability curves, and phase diagnostics to full width."
            data-tip-shortcut="Alt+3"
          >Spectra</button>
        </div>

        <button
          type="button"
          class="header-pill-btn header-compute-pill"
          data-cmd="open-remote-compute"
          data-slot="compute-pill"
          title="Compute Target: Local Workstation — Connect to Remote SSH or HPC Cluster (Slurm / PBS / LSF)"
          aria-label="Compute Target and Remote HPC Cluster Connector"
        >
          <span class="compute-status-dot" aria-hidden="true"></span>
          <span class="compute-pill-label" data-slot="compute-pill-label">Local</span>
        </button>

        <button
          type="button"
          class="header-pill-btn header-macro-pill"
          data-cmd="open-macro-recorder"
          data-slot="macro-pill"
          data-tip-title="Python Macro Recorder &amp; Jupyter (.ipynb)"
          data-tip="Record studio actions into a reproducible PEP 8 Python script or nbformat 4.5 Jupyter Notebook."
          aria-label="Python Macro Recorder and Jupyter Notebook Studio"
        >
          <span class="header-macro-dot" aria-hidden="true"></span>
          <span class="header-macro-label" data-slot="macro-pill-label">Macro</span>
          <span class="header-macro-count" data-slot="macro-pill-count" hidden>0</span>
        </button>

        <button
          type="button"
          class="header-pill-btn"
          data-cmd="open-disk-ism"
          data-tip-title="Disk Kinematics &amp; HI/H₂ Lab"
          data-tip="Inspect stellar circularities, rotation curves, and resolved Kennicutt-Schmidt star formation."
          data-tip-physics="ε = Jz / J(E)  |  κ_rot  |  BR06 / K13 / GK11 HI/H₂"
          aria-label="Disk and ISM Lab"
        >Disk/ISM</button>

        <button
          type="button"
          class="header-pill-btn"
          data-cmd="open-hdf5"
          data-tip-title="Open Simulation or Snapshot"
          data-tip="Load local HDF5/snapdir simulations, FITS 3D cubes, NPZ volumes, or query the IllustrisTNG Web API."
          data-tip-shortcut="⌘O"
          data-tip-physics="AREPO / TNG  |  FIRE-2  |  SIMBA  |  EAGLE  |  SWIFT"
          aria-label="Open Simulation"
        >Open Sim</button>

        <button
          type="button"
          class="header-pill-btn header-ask-btn"
          data-action="toggle-ask"
          data-tip-title="Ask Cosmic Gas Studio (Claude AI)"
          data-tip="Context-aware astrophysics assistant that inspects your active halo, sightline ions, and CLOUDY physics."
          data-tip-shortcut="A"
          data-tip-physics="Tool-grounded on active sightline log N, b [kpc] &amp; R/SNR"
          aria-label="Ask Cosmic Gas Studio"
          aria-expanded="false"
        >
          ${ASK_ICON_SVG}
          <span class="header-ask-label">Ask</span>
        </button>

        <button
          type="button"
          class="icon-btn"
          data-action="toggle-notebook"
          data-tip-title="Live Python &amp; Jupyter Console"
          data-tip="Run local Python / NumPy / Astropy / Matplotlib cells with pre-injected cgs_client v2 SDK."
          data-tip-shortcut="⇧⌘J"
          data-tip-physics="Loopback Local Python | Env Secrets Redacted"
          aria-label="Live Python and Jupyter Console"
          aria-expanded="false"
        >
          ${TERMINAL_ICON_SVG}
        </button>

        <button
          class="icon-btn"
          data-action="open-update"
          data-tip-title="Check for Updates"
          data-tip="Query GitHub Releases for newer Cosmic Gas Studio desktop &amp; CLI builds."
          aria-label="Check for Updates"
        >
          ${UPDATE_ICON_SVG}
        </button>

        <button
          class="icon-btn"
          data-action="toggle-theme"
          data-tip-title="Switch Workspace Theme"
          data-tip="Toggle between Dark Obsidian and Light Alabaster liquid-glass themes."
          data-tip-shortcut="T"
          aria-label="Switch Dark / Light Theme"
        >
          ${THEME_SUN_SVG}
        </button>

        <button
          class="icon-btn"
          data-action="toggle-sound"
          data-tip-title="UI Sound Effects"
          data-tip="Toggle subtle Web Audio tactile micro-clicks across the studio."
          aria-label="Toggle Subtle UI Sounds"
          aria-pressed="true"
        >
          ${SOUND_ON_SVG}
        </button>

        <button
          class="icon-btn"
          data-action="open-settings"
          data-tip-title="Studio Settings"
          data-tip="Configure tooltips on/off, hover delay, typography, accessibility, audio, and API diagnostics."
          data-tip-shortcut="⌘,"
          aria-label="Studio Settings"
        >
          ${SETTINGS_ICON_SVG}
        </button>

        <a
          class="icon-btn github-btn"
          href="${GITHUB_REPO_URL}"
          target="_blank"
          rel="noopener noreferrer"
          data-tip-title="GitHub Repository"
          data-tip="Open source code, release notes, and issue tracker on GitHub."
          aria-label="GitHub Repository"
        >
          ${GITHUB_ICON_SVG}
        </a>

        <button
          class="icon-btn"
          data-action="open-help"
          data-tip-title="Documentation &amp; Citations"
          data-tip="Browse the 9-tab User Guide, CLOUDY methodology, keyboard shortcuts, and BibTeX credits."
          aria-label="Documentation &amp; Help"
        >
          ${HELP_ICON_SVG}
        </button>
      </div>
    `;

    this.breadcrumbEl = this.el.querySelector('[data-slot="breadcrumb"]')!;
    this.soundBtn = this.el.querySelector('[data-action="toggle-sound"]')!;
    this.themeBtn = this.el.querySelector('[data-action="toggle-theme"]')!;
    this.askBtn = this.el.querySelector('[data-action="toggle-ask"]')!;
    this.notebookBtn = this.el.querySelector('[data-action="toggle-notebook"]')!;
    this.computePillBtn = this.el.querySelector('[data-slot="compute-pill"]')!;
    this.computePillLabelEl = this.el.querySelector('[data-slot="compute-pill-label"]')!;
    this.macroPillBtn = this.el.querySelector('[data-slot="macro-pill"]')!;
    this.macroPillLabelEl = this.el.querySelector('[data-slot="macro-pill-label"]')!;
    this.macroPillCountEl = this.el.querySelector('[data-slot="macro-pill-count"]')!;

    this.breadcrumbEl.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.closeAllModals();
      store.patch({ paletteOpen: true });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ui-mode-btn]').forEach((btn) => {
      const mode = btn.dataset.uiModeBtn as UiMode;
      this.uiModeBtns.set(mode, btn);
      btn.addEventListener('click', () => {
        if (store.get().uiMode !== mode) {
          uisfx.play('select');
          if (this.actions.onSetUiMode) {
            this.actions.onSetUiMode(mode);
          } else {
            store.setUiMode(mode);
          }
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-layout]').forEach((btn) => {
      const mode = btn.dataset.layout as LayoutMode;
      this.layoutBtns.set(mode, btn);
      btn.addEventListener('click', () => {
        if (store.get().layoutMode !== mode) uisfx.play('select');
        store.patch({ layoutMode: mode });
      });
    });

    this.soundBtn.addEventListener('click', () => {
      uisfx.toggle();
    });

    this.themeBtn.addEventListener('click', () => {
      uisfx.play('click');
      const cur = store.get().theme;
      store.patch({ theme: cur === 'dark' ? 'light' : 'dark' });
    });

    this.el.querySelector('[data-action="toggle-rail"]')?.addEventListener('click', () => {
      uisfx.play('click');
      store.patch({ railCollapsed: !store.get().railCollapsed });
    });

    this.el.querySelector('[data-action="open-update"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.openUpdateModal();
    });

    this.el.querySelector('[data-action="open-help"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      store.openHelp('quickstart');
    });

    this.el.querySelector('[data-action="open-settings"]')?.addEventListener('click', () => {
      this.actions.onOpenSettings?.();
    });

    this.askBtn?.addEventListener('click', () => {
      this.actions.onToggleAsk?.();
    });

    this.notebookBtn?.addEventListener('click', () => {
      this.actions.onToggleNotebookConsole?.();
    });

    this.el.querySelector('.github-btn')?.addEventListener('click', () => {
      uisfx.play('click');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((btn) => {
      const menu = btn.dataset.menu as OpenMenuName;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextMenu = this.openMenu === menu ? null : menu;
        this.setMenu(nextMenu);
        if (nextMenu && e.detail === 0) {
          this.focusMenuItem(nextMenu, 0);
        }
      });
      btn.addEventListener('mouseenter', () => {
        if (this.openMenu && this.openMenu !== menu) {
          this.setMenu(menu);
        }
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          this.setMenu(menu);
          this.focusMenuItem(menu, 0);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          this.setMenu(menu);
          this.focusMenuItem(menu, -1);
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          const delta = e.key === 'ArrowRight' ? 1 : -1;
          const nextMenu = this.adjacentMenu(menu, delta);
          if (this.openMenu) {
            this.setMenu(nextMenu);
            this.focusMenuItem(nextMenu, 0);
          } else {
            this.focusMenuTrigger(nextMenu);
          }
        } else if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          e.stopPropagation();
          const targetMenu = e.key === 'Home' ? MENU_ORDER[0] : MENU_ORDER[MENU_ORDER.length - 1];
          if (this.openMenu) {
            this.setMenu(targetMenu);
            this.focusMenuItem(targetMenu, 0);
          } else {
            this.focusMenuTrigger(targetMenu);
          }
        } else if (e.key === 'Escape' && this.openMenu) {
          e.preventDefault();
          e.stopPropagation();
          this.closeMenuAndRestoreFocus();
        }
      });
    });

    this.el.querySelectorAll<HTMLElement>('[data-dropdown]').forEach((dd) => {
      const menu = dd.dataset.dropdown as OpenMenuName;
      dd.addEventListener('keydown', (e) => {
        const items = this.getMenuItems(menu);
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.closeMenuAndRestoreFocus(menu);
          return;
        }
        if (e.key === 'Tab') {
          this.setMenu(null);
          return;
        }
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          const nextMenu = this.adjacentMenu(menu, e.key === 'ArrowRight' ? 1 : -1);
          this.setMenu(nextMenu);
          this.focusMenuItem(nextMenu, 0);
          return;
        }
        if (items.length === 0) return;
        const activeIdx = items.findIndex((item) => item === document.activeElement);
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          const nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length;
          items[nextIdx]?.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          const prevIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1;
          items[prevIdx]?.focus();
        } else if (e.key === 'Home') {
          e.preventDefault();
          e.stopPropagation();
          items[0]?.focus();
        } else if (e.key === 'End') {
          e.preventDefault();
          e.stopPropagation();
          items[items.length - 1]?.focus();
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cmd = btn.dataset.cmd!;
        this.setMenu(null, false);
        this.runCommand(cmd);
      });
    });

    window.addEventListener('click', () => {
      if (this.openMenu) this.setMenu(null);
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.openMenu) {
        e.preventDefault();
        this.closeMenuAndRestoreFocus();
      }
    });
  }

  private adjacentMenu(current: OpenMenuName, delta: -1 | 1): OpenMenuName {
    const idx = MENU_ORDER.indexOf(current);
    const nextIdx = (idx + delta + MENU_ORDER.length) % MENU_ORDER.length;
    return MENU_ORDER[nextIdx];
  }

  private getMenuItems(menu: OpenMenuName): HTMLButtonElement[] {
    const dd = this.el.querySelector<HTMLElement>(`[data-dropdown="${menu}"]`);
    if (!dd) return [];
    return Array.from(dd.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'));
  }

  private focusMenuTrigger(menu: OpenMenuName): void {
    const trigger = this.el.querySelector<HTMLButtonElement>(`[data-menu="${menu}"]`);
    trigger?.focus({ preventScroll: true });
  }

  private focusMenuItem(menu: OpenMenuName, index: number): void {
    const items = this.getMenuItems(menu);
    if (items.length === 0) return;
    const resolved = index < 0 ? items.length - 1 : Math.min(index, items.length - 1);
    items[resolved]?.focus({ preventScroll: true });
  }

  private closeMenuAndRestoreFocus(fallbackMenu?: OpenMenuName): void {
    const targetMenu = this.openMenu ?? fallbackMenu ?? null;
    this.setMenu(null);
    if (targetMenu) {
      this.focusMenuTrigger(targetMenu);
    }
  }

  private setMenu(name: MenuName, playCloseSound = true): void {
    const wasOpen = this.openMenu !== null;
    this.openMenu = name;
    if (!wasOpen && name !== null) {
      uisfx.play('popover-open');
    } else if (wasOpen && name === null && playCloseSound) {
      uisfx.play('popover-close');
    }
    this.el.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((btn) => {
      const isOpen = btn.dataset.menu === name;
      btn.classList.toggle('open', isOpen);
      btn.setAttribute('aria-expanded', String(isOpen));
    });
    this.el.querySelectorAll<HTMLElement>('[data-dropdown]').forEach((dd) => {
      dd.classList.toggle('open', dd.dataset.dropdown === name);
    });
  }

  private syncSound(enabled: boolean): void {
    if (this.soundBtn) {
      this.soundBtn.innerHTML = enabled ? SOUND_ON_SVG : SOUND_OFF_SVG;
      this.soundBtn.setAttribute('aria-pressed', String(enabled));
      this.soundBtn.classList.toggle('muted', !enabled);
      this.soundBtn.dataset.tipTitle = enabled ? 'UI Sound Effects: On' : 'UI Sound Effects: Muted';
      this.soundBtn.dataset.tip = enabled
        ? 'Click to mute subtle Web Audio feedback across the studio.'
        : 'Click to re-enable subtle Web Audio feedback.';
    }
    const check = this.el.querySelector('[data-check="sound"]');
    if (check) check.textContent = enabled ? '✓' : '';
  }

  private jumpScale(scale: ScaleId): void {
    uisfx.play('scale');
    const st = store.get();
    const first = [...st.nativeSnapshots, ...CATALOG_OBJECTS].find((o) => o.scale === scale);
    if (first) {
      store.selectObject(first);
    } else {
      store.patch({ activeScale: scale, suiteFilter: 'ALL' });
    }
  }

  private runCommand(cmd: string): void {
    const st = store.get();
    switch (cmd) {
      case 'open-hdf5':
        uisfx.play('popover-open');
        store.patch({ hdf5ModalOpen: true });
        break;
      case 'export-csv':
        uisfx.play('click');
        this.actions.onExportCsv();
        break;
      case 'save-png':
        uisfx.play('click');
        this.actions.onSavePng();
        break;
      case 'check-updates':
        uisfx.play('popover-open');
        store.openUpdateModal();
        break;
      case 'open-settings':
        this.actions.onOpenSettings?.();
        break;
      case 'toggle-rail':
        uisfx.play('click');
        store.patch({ railCollapsed: !st.railCollapsed });
        break;
      case 'recenter':
        uisfx.play('click');
        this.actions.onRecenter();
        break;
      case 'toggle-handsfree':
        uisfx.play(st.handsFree ? 'toggle-off' : 'toggle-on');
        this.actions.onToggleHandsFree();
        break;
      case 'toggle-orbit':
        uisfx.play(st.autoOrbit ? 'toggle-off' : 'toggle-on');
        store.patch({ autoOrbit: !st.autoOrbit });
        break;
      case 'toggle-stars':
        uisfx.play(st.layers.stars ? 'toggle-off' : 'toggle-on');
        store.updateLayers({ stars: !st.layers.stars });
        break;
      case 'toggle-dust':
        uisfx.play(st.layers.dust ? 'toggle-off' : 'toggle-on');
        store.updateLayers({ dust: !st.layers.dust });
        break;
      case 'toggle-virial':
        uisfx.play(st.layers.virialShell ? 'toggle-off' : 'toggle-on');
        store.updateLayers({ virialShell: !st.layers.virialShell });
        break;
      case 'toggle-sightline':
        uisfx.play(st.layers.sightline ? 'toggle-off' : 'toggle-on');
        store.updateLayers({ sightline: !st.layers.sightline });
        break;
      case 'toggle-cvd':
        uisfx.play(st.colorblindSafe ? 'toggle-off' : 'toggle-on');
        store.patch({ colorblindSafe: !st.colorblindSafe });
        break;
      case 'toggle-sound':
        uisfx.toggle();
        break;
      case 'toggle-theme':
        uisfx.play('click');
        store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
        break;
      case 'toggle-ui-mode': {
        uisfx.play('select');
        const nextMode: UiMode = st.uiMode === 'explorer' ? 'research' : 'explorer';
        if (this.actions.onSetUiMode) {
          this.actions.onSetUiMode(nextMode);
        } else {
          store.setUiMode(nextMode);
        }
        break;
      }
      case 'open-github':
        uisfx.play('click');
        window.open(GITHUB_REPO_URL, '_blank', 'noopener,noreferrer');
        break;
      case 'scale-ism':
        this.jumpScale('ISM');
        break;
      case 'scale-cgm':
        this.jumpScale('CGM');
        break;
      case 'scale-icm':
        this.jumpScale('ICM');
        break;
      case 'scale-igm':
        this.jumpScale('IGM');
        break;
      case 'layout-split':
        uisfx.play('select');
        store.patch({ layoutMode: 'split' });
        break;
      case 'layout-3d':
        uisfx.play('select');
        store.patch({ layoutMode: '3d' });
        break;
      case 'layout-spectra':
        uisfx.play('select');
        store.patch({ layoutMode: 'spectra' });
        break;
      case 'open-palette':
        uisfx.play('popover-open');
        store.closeAllModals();
        store.patch({ paletteOpen: true });
        break;
      case 'toggle-ask':
        this.actions.onToggleAsk?.();
        break;
      case 'open-explainer':
        this.actions.onOpenExplainer?.();
        break;
      case 'open-scaling-explorer':
        this.actions.onOpenScalingExplorer?.();
        break;
      case 'open-disk-ism':
        this.actions.onOpenDiskIsm?.();
        break;
      case 'open-merger-history':
        this.actions.onOpenMergerHistory?.();
        break;
      case 'open-figure-composer':
        this.actions.onOpenFigureComposer?.();
        break;
      case 'preset-spectroscopy-lab':
        this.actions.onApplyWorkspacePreset?.('spectroscopy-lab');
        break;
      case 'preset-cluster-icm-xray':
        this.actions.onApplyWorkspacePreset?.('cluster-icm-xray');
        break;
      case 'preset-catalog-explorer':
        this.actions.onApplyWorkspacePreset?.('catalog-explorer');
        break;
      case 'preset-3d-presentation':
        this.actions.onApplyWorkspacePreset?.('3d-presentation');
        break;
      case 'preset-save-current':
        this.actions.onSaveWorkspacePreset?.();
        break;
      case 'undo-nav':
        this.actions.onUndo?.();
        break;
      case 'redo-nav':
        this.actions.onRedo?.();
        break;
      case 'open-ifu-viewer':
        this.actions.onOpenIfuViewer?.();
        break;
      case 'open-morph-env':
        this.actions.onOpenMorphEnv?.();
        break;
      case 'open-multimessenger':
        this.actions.onOpenMultiMessenger?.();
        break;
      case 'open-xrism-sz':
        this.actions.onOpenXrismSz?.();
        break;
      case 'open-gw-smbh':
        this.actions.onOpenGwSmbh?.();
        break;
      case 'open-transients':
        this.actions.onOpenTransients?.();
        break;
      case 'open-shocks-cavities':
        this.actions.onOpenShocksCavities?.();
        break;
      case 'open-timeseries':
        this.actions.onOpenTimeSeries?.();
        break;
      case 'open-radio-observatory':
        this.actions.onOpenRadioObservatory?.();
        break;
      case 'open-mhd-topology':
        this.actions.onOpenMhdTopology?.();
        break;
      case 'open-dust-polarization':
        this.actions.onOpenDustPolarization?.();
        break;
      case 'open-frb-tomography':
        this.actions.onOpenFrbTomography?.();
        break;
      case 'open-multisim-compare':
        this.actions.onOpenMultiSimCompare?.();
        break;
      case 'open-voigt-lab':
        this.actions.onOpenVoigtLab?.();
        break;
      case 'open-blind-finder':
        this.actions.onOpenBlindFinder?.();
        break;
      case 'open-bayesian-lab':
        this.actions.onOpenBayesianLab?.();
        break;
      case 'open-ion-zoom':
        uisfx.play('popover-open');
        if (this.actions.onOpenIonZoom) {
          this.actions.onOpenIonZoom();
        } else {
          if (st.layoutMode === '3d') {
            store.patch({ layoutMode: 'split' });
          }
          const spectraTab = document.querySelector<HTMLButtonElement>('.pane-tab[data-tab="spectra"]');
          if (spectraTab && !spectraTab.classList.contains('active')) {
            spectraTab.click();
          }
          window.requestAnimationFrame(() => {
            const canvas = document.querySelector<HTMLCanvasElement>('.spectra-canvas');
            canvas?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
          });
        }
        break;
      case 'open-vo-interop':
        this.actions.onOpenVoInterop?.('votable');
        break;
      case 'open-lensing-phase-space':
        this.actions.onOpenLensingPhaseSpace?.();
        break;
      case 'open-jwst-alma':
        this.actions.onOpenJwstAlma?.();
        break;
      case 'open-mock-sps':
        this.actions.onOpenMockSps?.();
        break;
      case 'open-substructure-lab':
        this.actions.onOpenSubstructureLab?.();
        break;
      case 'open-dm-halo-lab':
        this.actions.onOpenDmHaloLab?.();
        break;
      case 'open-igm-eor':
        this.actions.onOpenIgmEor?.();
        break;
      case 'open-reionization':
        this.actions.onOpenReionization?.();
        break;
      case 'open-neutron-star':
        this.actions.onOpenNeutronStar?.();
        break;
      case 'open-xray-binary':
        this.actions.onOpenXrayBinary?.();
        break;
      case 'open-grb-afterglow':
        this.actions.onOpenGrbAfterglow?.();
        break;
      case 'open-blazar-neutrino':
        this.actions.onOpenBlazarNeutrino?.();
        break;
      case 'open-pdr-astrochem':
        this.actions.onOpenPdrAstrochem?.();
        break;
      case 'open-outflows-lab':
        this.actions.onOpenOutflowsLab?.();
        break;
      case 'open-ml-phase-space':
        this.actions.onOpenMlPhaseSpace?.();
        break;
      case 'open-agn-smbh':
        this.actions.onOpenAgnSmbh?.();
        break;
      case 'open-starforge-gmc':
        this.actions.onOpenStarforgeGmc?.();
        break;
      case 'open-stellar-evo':
        this.actions.onOpenStellarEvo?.();
        break;
      case 'open-stellar-wind':
        this.actions.onOpenStellarWind?.();
        break;
      case 'open-cosmo-evolution':
        this.actions.onOpenCosmoEvolution?.();
        break;
      case 'open-galactic-dynamics':
        this.actions.onOpenGalacticDynamics?.();
        break;
      case 'open-proto-disk':
        this.actions.onOpenProtoDisk?.();
        break;
      case 'open-exoplanet-spec':
        this.actions.onOpenExoplanetSpec?.();
        break;
      case 'open-habitability-ebm':
        this.actions.onOpenHabitabilityEbm?.();
        break;
      case 'open-lss-bao':
        this.actions.onOpenLssBao?.();
        break;
      case 'open-cmb-spectra':
        this.actions.onOpenCmbSpectra?.();
        break;
      case 'open-cosmic-rays':
        this.actions.onOpenCosmicRays?.();
        break;
      case 'open-chem-evo':
        this.actions.onOpenChemEvo?.();
        break;
      case 'open-remote-compute':
        this.actions.onOpenRemoteCompute?.();
        break;
      case 'open-universal-importer':
        this.actions.onOpenUniversalImporter?.();
        break;
      case 'toggle-notebook-console':
        this.actions.onToggleNotebookConsole?.();
        break;
      case 'open-macro-recorder':
        this.actions.onOpenMacroRecorder?.('ipynb');
        break;
      case 'open-adaptive-lod':
        this.actions.onOpenAdaptiveLod?.();
        break;
      case 'open-lya-mcrt':
        this.actions.onOpenLyaMcrt?.();
        break;
      case 'open-perf-profiler':
        this.actions.onOpenPerfProfiler?.();
        break;
      case 'open-archive-collector':
        this.actions.onOpenArchiveCollector?.();
        break;
      case 'open-workflow-workbench':
        this.actions.onOpenWorkflowWorkbench?.();
        break;
      case 'open-scale-ladder':
        this.actions.onOpenScaleLadder?.();
        break;
      case 'open-project-bundler':
        this.actions.onOpenProjectBundler?.();
        break;
      case 'help-docs':
      case 'help-about':
        uisfx.play('popover-open');
        store.openHelp('quickstart');
        break;
      case 'help-shortcuts':
        uisfx.play('popover-open');
        store.openHelp('shortcuts');
        break;
      case 'help-credits':
        uisfx.play('popover-open');
        store.openHelp('credits');
        break;
    }
  }

  private sync(state: StudioState): void {
    for (const [mode, btn] of this.layoutBtns) {
      btn.classList.toggle('active', state.layoutMode === mode);
    }

    for (const [mode, btn] of this.uiModeBtns) {
      const active = state.uiMode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    const uiModeMenuLabel = this.el.querySelector('[data-label="ui-mode-toggle"]');
    if (uiModeMenuLabel) {
      uiModeMenuLabel.textContent =
        state.uiMode === 'explorer' ? 'Switch to Research Mode' : 'Switch to Explorer Mode';
    }

    const obj = state.activeObject;
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const localPathLower = (obj.hdf5Path ?? '').toLowerCase();
    const localBadge = /\.(fits|fit|fts)$/.test(localPathLower)
      ? 'Local FITS'
      : /\.(npz|npy)$/.test(localPathLower)
        ? 'Local NPZ'
        : 'Local HDF5';
    this.breadcrumbEl.dataset.source = isLocal ? 'rust-local' : 'catalog';
    this.breadcrumbEl.innerHTML = `
      <span class="crumb-track">
        <span class="crumb-scale">${escapeHtml(obj.scale)}</span>
        <span class="crumb-sep" aria-hidden="true"></span>
        <span class="crumb-name">${escapeHtml(obj.name)}</span>${
          isLocal
            ? `<span class="crumb-sep" aria-hidden="true"></span><span class="crumb-src">${escapeHtml(localBadge)}</span>`
            : ''
        }
      </span>
      <kbd class="kbd crumb-kbd">⌘K</kbd>
    `;

    if (this.themeBtn) {
      const nextLabel =
        state.theme === 'dark' ? 'Switch to Light Alabaster Glass' : 'Switch to Dark Obsidian Glass';
      this.themeBtn.innerHTML = state.theme === 'dark' ? THEME_SUN_SVG : THEME_MOON_SVG;
      this.themeBtn.dataset.tipTitle = nextLabel;
      this.themeBtn.dataset.tip = 'Toggle high-contrast Obsidian Dark and Alabaster Light workspace surfaces.';
      this.themeBtn.dataset.tipShortcut = 'T';
      this.themeBtn.setAttribute('aria-label', `${nextLabel} (T)`);
    }

    const themeMenuLabel = this.el.querySelector('[data-label="theme-mode"]');
    if (themeMenuLabel) {
      themeMenuLabel.textContent =
        state.theme === 'dark' ? 'Switch to Light Alabaster' : 'Switch to Dark Obsidian';
    }

    const setCheck = (key: 'stars' | 'dust' | 'virialShell' | 'sightline') => {
      const node = this.el.querySelector(`[data-check="${key}"]`);
      if (node) node.textContent = state.layers[key] ? '✓' : '';
    };
    setCheck('stars');
    setCheck('dust');
    setCheck('virialShell');
    setCheck('sightline');

    const orbitNode = this.el.querySelector('[data-check="autoOrbit"]');
    if (orbitNode) orbitNode.textContent = state.autoOrbit ? '✓' : '';

    const hfNode = this.el.querySelector('[data-check="handsFree"]');
    if (hfNode) hfNode.textContent = state.handsFree ? '✓' : '';

    const cvdNode = this.el.querySelector('[data-check="colorblindSafe"]');
    if (cvdNode) cvdNode.textContent = state.colorblindSafe ? '✓' : '';

    this.el.querySelectorAll<HTMLElement>('[data-scale-check]').forEach((node) => {
      node.textContent = node.dataset.scaleCheck === state.activeScale ? '✓' : '';
    });

    this.el.querySelectorAll<HTMLElement>('[data-layout-check]').forEach((node) => {
      node.textContent = node.dataset.layoutCheck === state.layoutMode ? '✓' : '';
    });
  }

  setAskOpen(open: boolean): void {
    if (!this.askBtn) return;
    this.askBtn.classList.toggle('active', open);
    this.askBtn.setAttribute('aria-expanded', String(open));
  }

  setNotebookConsoleOpen(open: boolean): void {
    if (!this.notebookBtn) return;
    this.notebookBtn.classList.toggle('active', open);
    this.notebookBtn.setAttribute('aria-expanded', String(open));
  }

  setComputeTarget(opts: {
    mode: 'local' | 'remote';
    host?: string | null;
    cpus?: number | null;
    ramGb?: number | null;
    jobId?: string | null;
  }): void {
    if (!this.computePillBtn || !this.computePillLabelEl) return;
    const isRemote = opts.mode === 'remote' && Boolean(opts.host);
    this.computePillBtn.classList.toggle('is-remote', isRemote);
    if (isRemote && opts.host) {
      this.computePillLabelEl.textContent = `Remote: ${opts.host}`;
      const details: string[] = [`Remote SSH Cluster: ${opts.host}`];
      if (opts.cpus) details.push(`${opts.cpus} CPUs`);
      if (opts.ramGb) details.push(`${opts.ramGb} GB RAM`);
      if (opts.jobId) details.push(`Job ${opts.jobId}`);
      this.computePillBtn.title = details.join(' | ');
    } else {
      this.computePillLabelEl.textContent = 'Local';
      this.computePillBtn.title =
        'Compute Target: Local Workstation — Connect to Remote SSH or HPC Cluster (Slurm / PBS / LSF)';
    }
  }

  syncActivePreset(presetId: string | null): void {
    this.el.querySelectorAll<HTMLElement>('[data-preset-check]').forEach((node) => {
      node.textContent = presetId && node.dataset.presetCheck === presetId ? '✓' : '';
    });
  }

  private syncMacro(mState: MacroStoreState): void {
    if (!this.macroPillBtn || !this.macroPillLabelEl || !this.macroPillCountEl) return;
    const enabledCount = mState.steps.filter((s) => s.enabled).length;
    this.macroPillBtn.classList.toggle('is-recording', mState.isRecording);
    this.macroPillBtn.classList.toggle('has-steps', enabledCount > 0);
    this.macroPillLabelEl.textContent = mState.isRecording ? 'Rec' : 'Macro';
    if (enabledCount > 0) {
      this.macroPillCountEl.hidden = false;
      this.macroPillCountEl.textContent = String(enabledCount);
    } else {
      this.macroPillCountEl.hidden = true;
    }
  }
}
