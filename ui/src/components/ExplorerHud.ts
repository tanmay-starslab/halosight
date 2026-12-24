import '../styles/explorer-mode-shell.css';
import '../styles/explorer-hud.css';
import { CATALOG_OBJECTS, NATIVE_BENCHMARK_CLUSTER, NATIVE_BENCHMARK_GALAXY } from '../data/catalog';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { fetchHostedCatalog, hostedEntryInclinationDeg, hostedSelectionRay, selectHostedSightlineEntry } from '../api/client';
import { store } from '../state/store';
import {
  activityStore,
  BACKGROUND_ACTIVITY_DRAWER_ID,
  type ActivitySnapshot,
} from '../state/activityStore';
import type { CosmicObject, FieldId, StudioState } from '../types';
import { escapeHtml } from '../utils/mathFormat';
import {
  gateControl,
  latestView3dRules,
  VIEW3D_RULES_EVENT,
  type View3dRulesMessage,
  type View3dView,
} from '../lib/controlGate';
import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import { uisfx } from '../utils/uisfx';
import type { CameraPreset, ExplorerLayerId } from './Viewport3D';
import {
  beamCardState,
  buildActivityChipReadout,
  buildBeamReadout,
  buildLayerLegendReadout,
  EXPLORER_LAYER_STORE_FIELD,
  explorerEntryLayer,
  layerIsDrawn,
  nextPickerOptionIndex,
  SPECTRA_CAST_EVENT,
  type SpectraCastDetail,
} from './explorerHudModel';
import { setInlineParts } from '../lib/inlineParts';

export interface ExplorerHudActions {
  onCameraPreset: (preset: CameraPreset) => void;
  onExplorerLayer: (layer: ExplorerLayerId) => void;
  /** Starts a cast; the beam card fills from the SPECTRA_CAST_EVENT it settles with. */
  onShootBeam: () => void;
  onInspectInResearch: () => void;
  onSwitchToResearch: () => void;
  onOpenWorkflows?: () => void;
  onOpenScaleLadder?: () => void;
  onOpenProjectBundler?: () => void;
}

interface CuratedStop {
  key: string;
  objectId: string;
  title: string;
  subtitle: string;
  environmentTag: string;
  scaleSummary: string;
  story: string;
  fallbackScale: CosmicObject['scale'];
}

interface LayerSpec {
  id: ExplorerLayerId;
  label: string;
  blurb: string;
}

interface TourStep {
  title: string;
  body: string;
  layer: ExplorerLayerId;
  camera: CameraPreset;
  stopKey?: string;
  shootBeam?: boolean;
}

const CURATED_STOPS: readonly CuratedStop[] = [
  {
    key: 'milky-way',
    objectId: 'cgm-488530',
    title: 'Milky Way Analog',
    subtitle: 'TNG50 Spiral Galaxy',
    environmentTag: 'Spiral Galaxy Halo',
    scaleSummary: '1.6M ly across',
    story:
      'A spiral galaxy much like our own Milky Way, wrapped in a vast invisible atmosphere of swirling hydrogen and oxygen gas extending hundreds of thousands of light-years into space.',
    fallbackScale: 'CGM',
  },
  {
    key: 'starburst',
    objectId: 'cgm-m12f',
    title: 'Starburst Spiral',
    subtitle: 'FIRE-2 Active Disk',
    environmentTag: 'Star-Forming Spiral',
    scaleSummary: '1.4M ly across',
    story:
      'A fiercely star-forming spiral galaxy where clusters of supernovae launch towering fountains of hot enriched gas far above and below the starry disk.',
    fallbackScale: 'CGM',
  },
  {
    key: 'cluster',
    objectId: 'icm-tngc_h14258311',
    title: 'Galaxy Cluster',
    subtitle: 'TNG-Cluster Super-Halo',
    environmentTag: 'Giant Galaxy Cluster',
    scaleSummary: '26M ly across',
    story:
      'Hundreds of galaxies bound together inside one of the largest structures in the cosmos, swimming through a 50-million-degree sea of X-ray glowing plasma.',
    fallbackScale: 'ICM',
  },
  {
    key: 'cosmic-web',
    objectId: 'igm-tng100_cosmic_web',
    title: 'Cosmic Web',
    subtitle: 'TNG100 Intergalactic Filaments',
    environmentTag: 'Intergalactic Web',
    scaleSummary: '361M ly across',
    story:
      'Immense spiderweb filaments of pristine intergalactic gas and dark matter stretching across hundreds of millions of light-years, funneling fresh fuel into growing galaxies.',
    fallbackScale: 'IGM',
  },
  {
    key: 'dwarf',
    objectId: 'cgm-AuD9',
    title: 'Dwarf Galaxy',
    subtitle: 'Auriga Satellite Galaxy',
    environmentTag: 'Dwarf Satellite Halo',
    scaleSummary: '675k ly across',
    story:
      'A small, ancient dwarf galaxy with gentle gravity, where even a single generation of exploding stars can reshape its entire surrounding gas halo.',
    fallbackScale: 'CGM',
  },
  {
    key: 'nursery',
    objectId: 'ism-bundle_dhandha_m57_s1000',
    title: 'Stellar Nursery',
    subtitle: 'Molecular Cloud',
    environmentTag: 'Molecular Cloud',
    scaleSummary: '6.5 ly across',
    story:
      'Zoomed deep inside a cold, turbulent molecular cloud, where gas collapses under its own gravity into the dense cores that go on to form stars.',
    fallbackScale: 'ISM',
  },
];

const LAYER_SPECS: readonly LayerSpec[] = [
  {
    id: 'density',
    label: 'Gas Density',
    blurb: 'Bright knots trace cold, dense clouds where new stars are born; softer curtains reveal the diffuse halo.',
  },
  {
    id: 'temperature',
    label: 'Temperature',
    blurb: 'Dark cool pockets hold star-forming fuel, while glowing amber regions are heated above a million degrees.',
  },
  {
    id: 'starlight',
    label: 'Starlight',
    blurb: 'Shows the golden spiral arms, young blue star clusters, and dark cosmic dust lanes in optical light.',
  },
  {
    id: 'metals',
    label: 'Heavy Elements',
    blurb: 'Highlights oxygen, carbon, and iron forged inside stars and blown outward into the surrounding halo.',
  },
  {
    id: 'velocity',
    label: 'Gas Velocity',
    blurb: 'Reveals how fast cosmic gas rotates in the disk, falls inward along streams, or rockets out in galactic winds.',
  },
  {
    id: 'magnetic',
    label: 'Magnetic Fields',
    blurb: 'Traces pressurized and magnetized structures that thread through spiral arms and support cosmic gas clouds.',
  },
];

// Each scale names its own close and wide framings (an ISM patch has no halo); the preset ids stay the same.
const CAMERA_LABELS: Record<CosmicObject['scale'], { 'zoom-core': string; 'wide-halo': string }> = {
  ISM: { 'zoom-core': 'Zoom In', 'wide-halo': 'Whole Patch' },
  CGM: { 'zoom-core': 'Zoom to Core', 'wide-halo': 'Wide Halo' },
  ICM: { 'zoom-core': 'Cluster Core', 'wide-halo': 'Whole Cluster' },
  IGM: { 'zoom-core': 'Zoom In', 'wide-halo': 'Whole Box' },
};

const TOUR_STEPS: readonly TourStep[] = [
  {
    title: 'A simulated Milky Way-like galaxy',
    body: 'Drag to rotate, scroll to zoom.',
    layer: 'starlight',
    camera: 'wide-halo',
    stopKey: 'milky-way',
  },
  {
    title: 'Gas in the disk',
    body: 'Face-on, the density map shows the spiral arms where gas forms stars.',
    layer: 'density',
    camera: 'face-on',
  },
  {
    title: 'Hot halo gas',
    body: 'Edge-on, the temperature map shows the hot halo around the cooler disk.',
    layer: 'temperature',
    camera: 'edge-on',
  },
  {
    title: 'Metals in the halo',
    body: 'Oxygen, carbon and magnesium made in stars are carried out into the halo.',
    layer: 'metals',
    camera: 'zoom-core',
  },
  {
    title: 'Sightline through the halo',
    body: 'A sightline has been cast through the galaxy. The beam card lists the strongest ion columns along it.',
    layer: 'density',
    camera: 'iso',
    shootBeam: true,
  },
];

const BEAM_PRESETS: ReadonlyArray<{ impactB: number; azimuthDeg: number; inclinationDeg: number }> = [
  { impactB: 0.24, azimuthDeg: 38, inclinationDeg: 64 },
  { impactB: 0.14, azimuthDeg: 112, inclinationDeg: 78 },
  { impactB: 0.36, azimuthDeg: 215, inclinationDeg: 52 },
  { impactB: 0.48, azimuthDeg: 304, inclinationDeg: 68 },
  { impactB: 0.19, azimuthDeg: 165, inclinationDeg: 44 },
];

function unitToLightYears(value: number, unit: CosmicObject['unit']): number {
  if (unit === 'Mpc') return value * 3_261_563.78;
  if (unit === 'kpc') return value * 3_261.56378;
  if (unit === 'pc') return value * 3.26156378;
  return value * 1.58125e-5; // AU
}

function unitToKpc(value: number, unit: CosmicObject['unit']): number {
  if (unit === 'Mpc') return value * 1000;
  if (unit === 'pc') return value / 1000;
  if (unit === 'AU') return value * 4.8481368e-9;
  return value;
}

function formatLightYears(ly: number): string {
  if (!Number.isFinite(ly) || ly <= 0) return 'unknown distance';
  if (ly >= 1e9) return `${(ly / 1e9).toFixed(2)} billion light-years`;
  if (ly >= 1e6) return `${(ly / 1e6).toFixed(ly >= 1e7 ? 1 : 2)} million light-years`;
  if (ly >= 1e3) return `${Math.round(ly).toLocaleString()} light-years`;
  return `${ly.toFixed(1)} light-years`;
}

function formatPhysicalSpan(val: number, unit: CosmicObject['unit']): string {
  const kpc = unitToKpc(val, unit);
  if (kpc >= 1500) return `${(kpc / 1000).toFixed(1)} Mpc`;
  if (kpc >= 1) return `${Math.round(kpc).toLocaleString()} kpc`;
  const pc = kpc * 1000;
  return `${Math.round(pc).toLocaleString()} pc`;
}

function resolveCuratedObject(stop: CuratedStop): CosmicObject {
  const exact = CATALOG_OBJECTS.find((o) => o.id === stop.objectId);
  if (exact) return exact;
  if (stop.fallbackScale === 'CGM') return NATIVE_BENCHMARK_GALAXY;
  if (stop.fallbackScale === 'ICM') return NATIVE_BENCHMARK_CLUSTER;
  return CATALOG_OBJECTS.find((o) => o.scale === stop.fallbackScale) ?? NATIVE_BENCHMARK_GALAXY;
}

function findStopForObject(obj: CosmicObject): CuratedStop | null {
  return CURATED_STOPS.find((s) => s.objectId === obj.id) ?? null;
}

function buildFallbackStory(obj: CosmicObject): { tag: string; title: string; story: string } {
  if (obj.scale === 'ISM') {
    return {
      tag: 'Interstellar Medium',
      title: obj.name,
      story: obj.provenance ? `A real simulation volume: ${obj.provenance.physics}.` :
        'A high-resolution look inside a galaxy disk where dense molecular clouds, star formation, and supernova blastwaves continuously sculpt interstellar gas.',
    };
  }
  if (obj.scale === 'ICM') {
    return {
      tag: 'Giant Galaxy Cluster',
      title: obj.name,
      story:
        'A massive cluster of hundreds of galaxies embedded in tens-of-millions-of-degrees plasma, shaped by mergers and central black hole jets.',
    };
  }
  if (obj.scale === 'IGM') {
    return {
      tag: 'Cosmic Web Filaments',
      title: obj.name,
      story:
        'Vast filaments and voids of intergalactic hydrogen gas forming the large-scale skeleton of our universe across tens of millions of light-years.',
    };
  }
  return {
    tag: 'Galaxy Halo',
    title: obj.name,
    story:
      'A simulated galaxy surrounded by its circumgalactic gas halo, where inflowing cosmic fuel mixes with outflows launched by stars and supernovae.',
  };
}

export class ExplorerHud {
  readonly el: HTMLElement;
  private actions: ExplorerHudActions;
  private activeLayer: ExplorerLayerId = 'density';
  private activeCamera: CameraPreset | null = null;
  private pickerOpen = false;
  private storyCollapsed = false;
  private tourStepIndex = 0;
  private beamCardOpen = false;
  private beamStepIndex = 0;
  /** activeField when the current layer was picked; a later research-side change re-derives the layer on entry. */
  private fieldAtLayerSelect: FieldId | null = null;
  /** Last settled cast; the beam card shows it only while it belongs to the active object. */
  private lastCast: SpectraCastDetail | null = null;
  private beamPending = false;

  private pickerWrapEl!: HTMLElement;
  private pickerTriggerEl!: HTMLButtonElement;
  private pickerTitleEl!: HTMLElement;
  private pickerSubEl!: HTMLElement;
  private pickerPopoverEl!: HTMLElement;
  private pickerItems: HTMLButtonElement[] = [];
  private storyCardEl!: HTMLElement;
  private storyCollapseBtn!: HTMLButtonElement;
  private storyBodyEl!: HTMLElement;
  private storyTagEl!: HTMLElement;
  private storyHeadingEl!: HTMLElement;
  private storyTextEl!: HTMLElement;
  private storyLayerBlurbEl!: HTMLElement;
  private scaleLyEl!: HTMLElement;
  private scaleKpcEl!: HTMLElement;
  private tourStartWrapEl!: HTMLElement;
  private tourPanelEl!: HTMLElement;
  private tourProgressFillEl!: HTMLElement;
  private tourStepLabelEl!: HTMLElement;
  private tourTitleEl!: HTMLElement;
  private tourBodyEl!: HTMLElement;
  private tourBackBtn!: HTMLButtonElement;
  private tourNextBtn!: HTMLButtonElement;
  private beamCardEl!: HTMLElement;
  private beamSummaryEl!: HTMLElement;
  private beamTempEl!: HTMLElement;
  private beamSourceEl!: HTMLElement;
  private beamElementsEl!: HTMLElement;
  private legendStripEl!: HTMLElement;
  private legendLowEl!: HTMLElement;
  private legendHighEl!: HTMLElement;
  private legendUnitEl!: HTMLElement;
  private legendBarEl!: HTMLElement;
  private activityChipBtn!: HTMLButtonElement;
  private activityLabelEl!: HTMLElement;
  private activityFillEl!: HTMLElement;
  private orbitBtn!: HTMLButtonElement;
  private camButtons = new Map<CameraPreset, HTMLButtonElement>();
  private layerButtons = new Map<ExplorerLayerId, HTMLButtonElement>();
  private view3dView: View3dView | null = null;
  private unsubStore: (() => void) | null = null;
  private unsubActivity: (() => void) | null = null;
  private activityPollTimer: number | null = null;
  private destroyed = false;
  private readonly domAbort = new AbortController();
  private readonly onSpectraCast = (ev: Event): void => {
    if (this.destroyed) return;
    const detail = (ev as CustomEvent<SpectraCastDetail>).detail;
    if (!detail) return;
    // Ignore stale casts for objects that are no longer active so they never clear beamPending.
    if (detail.objectId !== store.get().activeObject.id) return;
    this.lastCast = detail;
    this.beamPending = false;
    if (this.beamCardOpen) this.refreshBeamReadout();
  };
  /** Disable layers whose quantity this dataset lacks (view3d_rules "explorer:<layer>"); none is shown as another. */
  private readonly onView3dRules = (ev: Event): void => {
    if (this.destroyed) return;
    const detail = (ev as CustomEvent<View3dRulesMessage>).detail;
    if (!detail?.rules) return;
    this.view3dView = detail.view ?? null;
    for (const [id, btn] of this.layerButtons) gateControl(btn, detail.rules[`explorer:${id}`]);
    this.el.querySelectorAll<HTMLButtonElement>('[data-exp-cam]').forEach((btn) => gateControl(btn, detail.rules.halo));
    this.syncLayerUi();
  };

  private readonly onWindowClick = (ev: MouseEvent): void => {
    if (this.destroyed || !this.pickerOpen || store.get().uiMode !== 'explorer') return;
    const target = ev.target as Node | null;
    if (target && !this.pickerWrapEl?.contains(target)) {
      this.setPickerOpen(false);
    }
  };

  private readonly onWindowKeyDown = (ev: KeyboardEvent): void => {
    if (this.destroyed || store.get().uiMode !== 'explorer') return;
    if (ev.key !== 'Escape' || !this.pickerOpen || ev.defaultPrevented || hasOpenModalOverlay()) return;
    consumeEscapeEvent(ev);
    this.setPickerOpen(false, { restoreFocus: true });
  };

  constructor(actions: ExplorerHudActions) {
    this.actions = actions;
    this.el = document.createElement('div');
    this.el.className = 'explorer-hud';
    this.el.setAttribute('data-explorer-hud', '');
    this.el.setAttribute('aria-label', 'Explorer Mode Controls');
    this.render();
    this.sync(store.get());
    this.syncActivity(activityStore.get());

    this.unsubStore = store.subscribe((state, changed) => {
      if (this.destroyed) return;
      this.sync(state);
      // The ray or object moved: the shown ions belong to the old sightline until the recast settles.
      if ((changed.has('ray') || changed.has('activeObject')) && this.beamCardOpen) {
        this.beamPending = true;
        this.refreshBeamReadout();
      }
      if (changed.has('uiMode')) {
        if (state.uiMode === 'explorer') {
          this.setPickerOpen(false);
          this.applyEntryLayer();
          void activityStore.pollNow();
        } else {
          this.setPickerOpen(false);
          this.clearActivityPollTimer();
        }
      }
    });
    this.unsubActivity = activityStore.subscribe((snap) => this.syncActivity(snap));
    // Mounted after uiMode already flipped (hash, mission, ?mode=explorer): no uiMode change will follow.
    if (store.get().uiMode === 'explorer') {
      this.applyEntryLayer();
      void activityStore.pollNow();
    }

    window.addEventListener(SPECTRA_CAST_EVENT, this.onSpectraCast);
    window.addEventListener('click', this.onWindowClick);
    window.addEventListener('keydown', this.onWindowKeyDown);
    window.addEventListener(VIEW3D_RULES_EVENT, this.onView3dRules);
    const rules = latestView3dRules();
    if (rules) this.onView3dRules(new CustomEvent(VIEW3D_RULES_EVENT, { detail: rules }));
  }

  private render(): void {
    const curatedRows = CURATED_STOPS.map((stop) => {
      return `
        <button type="button" role="option" aria-selected="false" class="exp-picker-item" data-exp-stop="${escapeHtml(stop.key)}">
          <div class="exp-picker-item-head">
            <span class="exp-picker-item-title">${escapeHtml(stop.title)}</span>
            <span class="exp-picker-item-scale mono">${escapeHtml(stop.scaleSummary)}</span>
          </div>
          <div class="exp-picker-item-sub">${escapeHtml(stop.subtitle)}</div>
        </button>
      `;
    }).join('');

    const layerPills = LAYER_SPECS.map((layer) => {
      const isDefault = layer.id === this.activeLayer;
      return `
        <button
          type="button"
          class="exp-layer-pill${isDefault ? ' active' : ''}"
          data-exp-layer="${layer.id}"
          aria-pressed="${isDefault ? 'true' : 'false'}"
        >${escapeHtml(layer.label)}</button>
      `;
    }).join('');

    this.el.innerHTML = `
      <!-- Top-Left: Friendly Galaxy & Universe Picker -->
      <div class="exp-picker-wrap" data-slot="picker-wrap">
        <button
          type="button"
          class="exp-glass exp-picker-trigger"
          data-slot="picker-trigger"
          aria-haspopup="listbox"
          aria-controls="exp-picker-listbox"
          aria-expanded="false"
        >
          <span class="exp-picker-dot" aria-hidden="true"></span>
          <span class="exp-picker-labels">
            <span class="exp-picker-title" data-slot="picker-title">Milky Way Analog</span>
            <span class="exp-picker-sub mono cgs-parts" data-slot="picker-sub"><span>TNG50 Spiral Galaxy</span> <span>1.6M ly across</span></span>
          </span>
          <svg class="exp-chevron" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 6l4 4 4-4"/>
          </svg>
        </button>

        <div class="exp-glass exp-picker-popover" data-slot="picker-popover" hidden>
          <div id="exp-picker-listbox" class="exp-picker-list" role="listbox" aria-label="Choose a cosmic destination">${curatedRows}</div>
        </div>
      </div>

      <!-- Background Jobs Progress Chip (visible while jobs are running or drawer is open) -->
      <button
        type="button"
        class="exp-glass exp-activity-chip"
        data-slot="activity-chip"
        data-action="toggle-activity"
        aria-controls="${BACKGROUND_ACTIVITY_DRAWER_ID}"
        aria-expanded="false"
        data-tooltip="Background activity"
        hidden
      >
        <span class="exp-activity-dot" aria-hidden="true"></span>
        <span class="exp-activity-label" data-slot="activity-label">Activity</span>
        <span class="exp-activity-track" aria-hidden="true"><span class="exp-activity-fill" data-slot="activity-fill"></span></span>
      </button>

      <!-- Top-Right: Collapsible "What Am I Seeing?" Story Card & 5-Step Guided Tour -->
      <aside class="exp-glass exp-story-card" data-slot="story-card" aria-label="What am I seeing guide">
        <div class="exp-story-head">
          <div class="exp-story-head-left">
            <span class="exp-kicker" data-slot="story-tag">Spiral Galaxy Halo</span>
            <h2 class="exp-story-title">What Am I Seeing?</h2>
          </div>
          <button
            type="button"
            class="exp-icon-btn"
            data-slot="story-collapse"
            aria-expanded="true"
            aria-label="Collapse guide card"
            data-tooltip="Collapse or expand guide"
          >−</button>
        </div>

        <div class="exp-story-body" data-slot="story-body">
          <div class="exp-story-world-name" data-slot="story-heading">Milky Way Analog</div>
          <p class="exp-story-text" data-slot="story-text"></p>
          <p class="exp-story-layer-note" data-slot="story-layer-blurb"></p>

          <div class="exp-scale-box" aria-label="Physical scale">
            <div class="exp-scale-labels">
              <span class="exp-scale-ly" data-slot="scale-ly">1.60 million light-years</span>
              <span class="exp-scale-kpc mono" data-slot="scale-kpc">493 kpc</span>
            </div>
            <div class="exp-scale-bar" aria-hidden="true">
              <span class="exp-scale-cap"></span>
              <span class="exp-scale-line"></span>
              <span class="exp-scale-cap"></span>
            </div>
          </div>

          <div class="exp-tour-start-wrap" data-slot="tour-start-wrap">
            <button type="button" class="exp-tour-start-btn" data-action="start-tour">
              <span data-slot="tour-start-label">Take a 60s Guided Tour</span>
              <span class="exp-tour-steps-tag">5 steps</span>
            </button>
          </div>

          <div class="exp-tour-panel" data-slot="tour-panel" hidden>
            <div class="exp-tour-top">
              <span class="exp-tour-step-label mono" data-slot="tour-step-label">Step 1 of 5</span>
              <button type="button" class="exp-tour-skip" data-action="skip-tour">Skip</button>
            </div>
            <div class="exp-tour-progress" aria-hidden="true">
              <span class="exp-tour-progress-fill" data-slot="tour-progress-fill"></span>
            </div>
            <div class="exp-tour-title" data-slot="tour-title"></div>
            <p class="exp-tour-body" data-slot="tour-body"></p>
            <div class="exp-tour-actions">
              <button type="button" class="exp-btn-ghost" data-slot="tour-back">Back</button>
              <button type="button" class="exp-btn-gold" data-slot="tour-next">Next</button>
            </div>
          </div>

          <div class="exp-story-foot">
            <button type="button" class="exp-research-bridge exp-workflows-bridge" data-action="open-workflows">
              <span>Guided Research Workflows</span>
              <span aria-hidden="true">→</span>
            </button>
            <button type="button" class="exp-research-bridge" data-action="switch-research">
              <span>Switch to Research Mode</span>
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
      </aside>

      <!-- Starlight Beam Readout Card (appears cleanly above Bottom-Left dock when fired) -->
      <section class="exp-glass exp-beam-card" data-slot="beam-card" aria-label="Starlight beam readout" hidden>
        <div class="exp-beam-head">
          <span class="exp-beam-badge">Starlight Beam</span>
          <button type="button" class="exp-icon-btn" data-action="close-beam" aria-label="Close starlight beam card">×</button>
        </div>
        <p class="exp-beam-summary" data-slot="beam-summary"></p>
        <div class="exp-beam-temp" data-slot="beam-temp" hidden></div>
        <div class="exp-beam-elements-wrap">
          <span class="exp-beam-elements-label">Strongest columns</span>
          <div class="exp-beam-elements" data-slot="beam-elements"></div>
        </div>
        <p class="exp-beam-source mono" data-slot="beam-source"></p>
        <div class="exp-beam-actions">
          <button type="button" class="exp-btn-ghost" data-action="fire-another-beam">Fire Another Beam</button>
          <button type="button" class="exp-btn-gold" data-action="inspect-research">
            <span>Inspect Spectrum in Research Mode</span>
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </section>

      <!-- Bottom Bar: Left Camera & Beam Controls + Center Plain-English Layer Pills -->
      <div class="exp-bottom-bar">
        <div class="exp-camera-dock">
          <div class="exp-glass exp-camera-row" role="toolbar" aria-label="Camera views">
            <button type="button" class="exp-cam-btn" data-exp-cam="face-on">Face-On</button>
            <button type="button" class="exp-cam-btn" data-exp-cam="edge-on">Edge-On</button>
            <button type="button" class="exp-cam-btn" data-exp-cam="zoom-core">Zoom to Core</button>
            <button type="button" class="exp-cam-btn" data-exp-cam="wide-halo">Wide Halo</button>
            <span class="exp-dock-sep" aria-hidden="true"></span>
            <button type="button" class="exp-cam-btn" data-slot="orbit-btn" aria-pressed="false">Auto-Orbit</button>
          </div>
          <div class="exp-cta-row">
            <button type="button" class="exp-beam-cta" data-action="shoot-beam" data-exp-beam-btn>
              ${renderShellGlassIcon('action-beam', 16)}
              <span>Shoot Starlight Beam</span>
            </button>
            <button type="button" class="exp-glass exp-scale-ladder-btn" data-action="open-scale-ladder" data-exp-scale-ladder-btn>
              ${renderShellGlassIcon('rail-explore', 16)}
              <span>Scale Ladder</span>
            </button>
            <button type="button" class="exp-glass exp-scale-ladder-btn" data-action="open-project-bundler" data-exp-projects-btn>
              ${renderShellGlassIcon('action-share', 16)}
              <span>Save / Share</span>
            </button>
          </div>
        </div>

        <div class="exp-glass exp-layer-dock" role="region" aria-label="Visual layers and legend">
          <div class="exp-layer-pills" role="group" aria-label="Choose what to see">
            ${layerPills}
          </div>
          <div class="exp-legend-strip" data-slot="legend-strip">
            <span class="exp-legend-label mono" data-slot="legend-low">—</span>
            <span class="exp-legend-bar" data-slot="legend-bar" aria-hidden="true"></span>
            <span class="exp-legend-label exp-legend-label-hi mono" data-slot="legend-high">—</span>
            <span class="exp-legend-unit" data-slot="legend-unit"></span>
          </div>
        </div>
      </div>
    `;

    this.pickerWrapEl = this.el.querySelector('[data-slot="picker-wrap"]')!;
    this.pickerTriggerEl = this.el.querySelector('[data-slot="picker-trigger"]')!;
    this.pickerTitleEl = this.el.querySelector('[data-slot="picker-title"]')!;
    this.pickerSubEl = this.el.querySelector('[data-slot="picker-sub"]')!;
    this.pickerPopoverEl = this.el.querySelector('[data-slot="picker-popover"]')!;
    this.pickerItems = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-exp-stop]'));
    this.storyCardEl = this.el.querySelector('[data-slot="story-card"]')!;
    this.storyCollapseBtn = this.el.querySelector('[data-slot="story-collapse"]')!;
    this.storyBodyEl = this.el.querySelector('[data-slot="story-body"]')!;
    this.storyTagEl = this.el.querySelector('[data-slot="story-tag"]')!;
    this.storyHeadingEl = this.el.querySelector('[data-slot="story-heading"]')!;
    this.storyTextEl = this.el.querySelector('[data-slot="story-text"]')!;
    this.storyLayerBlurbEl = this.el.querySelector('[data-slot="story-layer-blurb"]')!;
    this.scaleLyEl = this.el.querySelector('[data-slot="scale-ly"]')!;
    this.scaleKpcEl = this.el.querySelector('[data-slot="scale-kpc"]')!;
    this.tourStartWrapEl = this.el.querySelector('[data-slot="tour-start-wrap"]')!;
    this.tourPanelEl = this.el.querySelector('[data-slot="tour-panel"]')!;
    this.tourProgressFillEl = this.el.querySelector('[data-slot="tour-progress-fill"]')!;
    this.tourStepLabelEl = this.el.querySelector('[data-slot="tour-step-label"]')!;
    this.tourTitleEl = this.el.querySelector('[data-slot="tour-title"]')!;
    this.tourBodyEl = this.el.querySelector('[data-slot="tour-body"]')!;
    this.tourBackBtn = this.el.querySelector('[data-slot="tour-back"]')!;
    this.tourNextBtn = this.el.querySelector('[data-slot="tour-next"]')!;
    this.beamCardEl = this.el.querySelector('[data-slot="beam-card"]')!;
    this.beamSummaryEl = this.el.querySelector('[data-slot="beam-summary"]')!;
    this.beamTempEl = this.el.querySelector('[data-slot="beam-temp"]')!;
    this.beamSourceEl = this.el.querySelector('[data-slot="beam-source"]')!;
    this.beamElementsEl = this.el.querySelector('[data-slot="beam-elements"]')!;
    this.legendStripEl = this.el.querySelector('[data-slot="legend-strip"]')!;
    this.legendLowEl = this.el.querySelector('[data-slot="legend-low"]')!;
    this.legendHighEl = this.el.querySelector('[data-slot="legend-high"]')!;
    this.legendUnitEl = this.el.querySelector('[data-slot="legend-unit"]')!;
    this.legendBarEl = this.el.querySelector('[data-slot="legend-bar"]')!;
    this.activityChipBtn = this.el.querySelector('[data-slot="activity-chip"]')!;
    this.activityLabelEl = this.el.querySelector('[data-slot="activity-label"]')!;
    this.activityFillEl = this.el.querySelector('[data-slot="activity-fill"]')!;
    this.orbitBtn = this.el.querySelector('[data-slot="orbit-btn"]')!;

    const listenerOpts = { signal: this.domAbort.signal };

    this.pickerTriggerEl.addEventListener('click', (ev) => {
      if (this.destroyed) return;
      ev.stopPropagation();
      uisfx.play('click');
      this.setPickerOpen(!this.pickerOpen);
    }, listenerOpts);

    this.pickerTriggerEl.addEventListener('keydown', (ev) => {
      if (this.destroyed) return;
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        ev.stopPropagation();
        if (!this.pickerOpen) {
          uisfx.play('click');
          this.setPickerOpen(true, { focusEdge: ev.key === 'ArrowUp' ? 'last' : 'first' });
        } else {
          this.focusPickerOption(ev.key === 'ArrowUp' ? this.pickerItems.length - 1 : 0);
        }
      }
    }, listenerOpts);

    this.pickerWrapEl.addEventListener('keydown', (ev) => {
      if (this.destroyed || !this.pickerOpen) return;
      if (ev.key === 'Escape') {
        if (hasOpenModalOverlay()) return;
        consumeEscapeEvent(ev);
        this.setPickerOpen(false, { restoreFocus: true });
        return;
      }
      if (this.pickerItems.length === 0) return;
      const activeIdx = this.pickerItems.findIndex((item) => item === document.activeElement);
      if (
        ev.key === 'ArrowDown' ||
        ev.key === 'ArrowUp' ||
        ev.key === 'Home' ||
        ev.key === 'End'
      ) {
        ev.preventDefault();
        ev.stopPropagation();
        this.focusPickerOption(nextPickerOptionIndex(activeIdx, this.pickerItems.length, ev.key));
      }
    }, listenerOpts);

    this.pickerWrapEl.addEventListener('focusout', (ev) => {
      if (this.destroyed || !this.pickerOpen) return;
      const next = ev.relatedTarget as Node | null;
      if (next && !this.pickerWrapEl.contains(next)) {
        this.setPickerOpen(false);
      }
    }, listenerOpts);

    this.pickerItems.forEach((btn) => {
      const key = btn.dataset.expStop!;
      btn.addEventListener('click', (ev) => {
        if (this.destroyed || btn.disabled) return;
        ev.stopPropagation();
        const stop = CURATED_STOPS.find((s) => s.key === key);
        if (!stop) return;
        uisfx.play('select');
        const targetObj = resolveCuratedObject(stop);
        store.selectObject(targetObj);
        this.setPickerOpen(false, { restoreFocus: true });
      }, listenerOpts);
    });

    this.activityChipBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      const opened = activityStore.toggle();
      uisfx.play(opened ? 'popover-open' : 'click');
    }, listenerOpts);

    this.storyCollapseBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      this.storyCollapsed = !this.storyCollapsed;
      this.storyCardEl.classList.toggle('is-collapsed', this.storyCollapsed);
      this.storyBodyEl.hidden = this.storyCollapsed;
      this.storyCollapseBtn.textContent = this.storyCollapsed ? '+' : '−';
      this.storyCollapseBtn.setAttribute('aria-expanded', String(!this.storyCollapsed));
      this.storyCollapseBtn.setAttribute(
        'aria-label',
        this.storyCollapsed ? 'Expand guide card' : 'Collapse guide card',
      );
    }, listenerOpts);

    this.el.querySelector('[data-action="start-tour"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      this.startTour();
    }, listenerOpts);

    this.el.querySelector('[data-action="skip-tour"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      this.stopTour();
    }, listenerOpts);

    this.tourBackBtn.addEventListener('click', () => {
      if (this.destroyed || this.tourStepIndex <= 0) return;
      uisfx.play('click');
      this.goToTourStep(this.tourStepIndex - 1);
    }, listenerOpts);

    this.tourNextBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      if (this.tourStepIndex < TOUR_STEPS.length - 1) {
        this.goToTourStep(this.tourStepIndex + 1);
      } else {
        this.stopTour();
      }
    }, listenerOpts);

    this.el.querySelector('[data-action="open-workflows"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      this.actions.onOpenWorkflows?.();
    }, listenerOpts);

    this.el.querySelector('[data-action="switch-research"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      this.actions.onSwitchToResearch();
    }, listenerOpts);

    const cameraRowEl = this.el.querySelector<HTMLElement>('.exp-camera-row');
    cameraRowEl?.addEventListener('keydown', (ev) => {
      if (this.destroyed) return;
      if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
      const enabled = Array.from(cameraRowEl.querySelectorAll<HTMLButtonElement>('button')).filter((b) => !b.disabled);
      if (enabled.length === 0) return;
      const activeIdx = enabled.findIndex((b) => b === document.activeElement);
      let nextIdx: number;
      if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = enabled.length - 1;
      else if (ev.key === 'ArrowRight') nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % enabled.length;
      else nextIdx = activeIdx <= 0 ? enabled.length - 1 : activeIdx - 1;
      ev.preventDefault();
      ev.stopPropagation();
      enabled[nextIdx]?.focus({ preventScroll: true });
    }, listenerOpts);

    this.el.querySelectorAll<HTMLButtonElement>('[data-exp-cam]').forEach((btn) => {
      const preset = btn.dataset.expCam as CameraPreset;
      this.camButtons.set(preset, btn);
      btn.addEventListener('click', () => {
        if (this.destroyed || btn.disabled) return;
        uisfx.play('click');
        this.activeCamera = preset;
        this.syncCameraButtons();
        this.actions.onCameraPreset(preset);
      }, listenerOpts);
    });

    this.orbitBtn.addEventListener('click', () => {
      if (this.destroyed || this.orbitBtn.disabled) return;
      const next = !store.get().autoOrbit;
      uisfx.play(next ? 'toggle-on' : 'toggle-off');
      store.patch({ autoOrbit: next });
    }, listenerOpts);

    this.el.querySelectorAll<HTMLButtonElement>('[data-exp-layer]').forEach((btn) => {
      const layerId = btn.dataset.expLayer as ExplorerLayerId;
      this.layerButtons.set(layerId, btn);
      btn.addEventListener('click', () => {
        if (this.destroyed || btn.disabled) return;
        uisfx.play('select');
        this.selectLayer(layerId);
      }, listenerOpts);
    });

    this.el.querySelector('[data-action="shoot-beam"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('ray');
      this.shootStarlightBeam();
    }, listenerOpts);

    this.el.querySelector('[data-action="open-scale-ladder"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      this.actions.onOpenScaleLadder?.();
    }, listenerOpts);

    this.el.querySelector('[data-action="open-project-bundler"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      this.actions.onOpenProjectBundler?.();
    }, listenerOpts);

    this.el.querySelector('[data-action="fire-another-beam"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('ray');
      this.shootStarlightBeam();
    }, listenerOpts);

    this.el.querySelector('[data-action="close-beam"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      const hadFocus = this.beamCardEl.contains(document.activeElement);
      this.beamCardOpen = false;
      this.beamCardEl.hidden = true;
      if (hadFocus) {
        this.el.querySelector<HTMLButtonElement>('[data-exp-beam-btn]')?.focus({ preventScroll: true });
      }
    }, listenerOpts);

    this.el.querySelector('[data-action="inspect-research"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      uisfx.play('select');
      this.actions.onInspectInResearch();
    }, listenerOpts);

    this.syncLayerUi();
  }

  private focusPickerOption(index: number): void {
    const target = this.pickerItems[index];
    target?.focus({ preventScroll: true });
  }

  private setPickerOpen(
    open: boolean,
    opts?: { restoreFocus?: boolean; focusEdge?: 'first' | 'last' },
  ): void {
    this.pickerOpen = open;
    this.pickerPopoverEl.hidden = !open;
    // The popover drops over the beam card at 1280x720; hide the card while choosing.
    this.beamCardEl.hidden = open || !this.beamCardOpen;
    this.pickerTriggerEl.setAttribute('aria-expanded', String(open));
    this.pickerTriggerEl.classList.toggle('open', open);
    if (open && this.pickerItems.length > 0) {
      let targetIdx = this.pickerItems.findIndex((btn) => btn.getAttribute('aria-selected') === 'true');
      if (opts?.focusEdge === 'last') targetIdx = this.pickerItems.length - 1;
      else if (opts?.focusEdge === 'first' && targetIdx < 0) targetIdx = 0;
      if (targetIdx < 0) targetIdx = 0;
      this.focusPickerOption(targetIdx);
    } else if (!open && opts?.restoreFocus) {
      this.pickerTriggerEl.focus({ preventScroll: true });
    }
  }

  getActiveLayer(): ExplorerLayerId {
    return this.activeLayer;
  }

  selectLayer(layerId: ExplorerLayerId): void {
    if (this.destroyed) return;
    this.activeLayer = layerId;
    this.syncLayerUi();
    const field = EXPLORER_LAYER_STORE_FIELD[layerId];
    // Velocity and magnetic layers have no store FieldId: leave activeField alone, never write a stand-in.
    if (field && store.get().activeField !== field) store.patch({ activeField: field });
    this.fieldAtLayerSelect = store.get().activeField;
    // Outside explorer (a ?layer= deep link in research) only the pill is set; entry applies it.
    if (store.get().uiMode === 'explorer') this.actions.onExplorerLayer(layerId);
  }

  /** On entry, match the pill to what research left in activeField, then show that layer. */
  private applyEntryLayer(): void {
    if (this.destroyed) return;
    const st = store.get();
    const next = explorerEntryLayer(this.activeLayer, st.activeField, this.fieldAtLayerSelect);
    this.activeLayer = next;
    this.fieldAtLayerSelect = st.activeField;
    this.syncLayerUi();
    this.actions.onExplorerLayer(next);
  }

  private syncLayerUi(): void {
    const spec = LAYER_SPECS.find((l) => l.id === this.activeLayer) ?? LAYER_SPECS[0];
    for (const [id, btn] of this.layerButtons) {
      const active = id === spec.id;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    const drawn = layerIsDrawn(spec.id, this.view3dView);
    const legend = buildLayerLegendReadout(spec.id, drawn ? this.view3dView : null);
    // starlight is a colour composite of the stars: the gas colour scale does not describe it
    this.legendStripEl.style.visibility = spec.id === 'starlight' ? 'hidden' : '';
    this.legendLowEl.textContent = drawn ? legend.lowLabel : 'Loading';
    this.legendHighEl.textContent = drawn ? legend.highLabel : '';
    this.legendUnitEl.textContent = legend.unitLabel;
    this.legendUnitEl.hidden = !legend.unitLabel;
    this.legendBarEl.style.background = legend.gradient;
    this.legendBarEl.classList.toggle('is-empty', !legend.hasData);
    this.legendStripEl.setAttribute('data-tooltip', legend.tooltip);
    this.storyLayerBlurbEl.textContent = spec.blurb;
  }

  private clearActivityPollTimer(): void {
    if (this.activityPollTimer !== null) {
      window.clearInterval(this.activityPollTimer);
      this.activityPollTimer = null;
    }
  }

  private syncActivity(snap: ActivitySnapshot): void {
    if (this.destroyed) {
      this.clearActivityPollTimer();
      return;
    }
    const readout = buildActivityChipReadout(snap);
    this.activityChipBtn.hidden = !readout.visible;
    this.activityChipBtn.setAttribute('aria-expanded', String(snap.isOpen));
    this.activityChipBtn.classList.toggle('is-busy', readout.busy);
    this.activityChipBtn.setAttribute('data-tooltip', readout.tooltip);
    this.activityLabelEl.textContent = readout.label || 'Activity';
    this.activityFillEl.classList.toggle('is-indeterminate', readout.busy && readout.progressPct === null);
    this.activityFillEl.style.width =
      readout.progressPct !== null ? `${readout.progressPct}%` : readout.busy ? '35%' : '0%';

    if (store.get().uiMode === 'explorer' && snap.totalActiveCount > 0 && !snap.isOpen) {
      if (this.activityPollTimer === null) {
        this.activityPollTimer = window.setInterval(() => {
          void activityStore.pollNow();
        }, 3000);
      }
    } else {
      this.clearActivityPollTimer();
    }
  }

  private syncCameraButtons(): void {
    for (const [preset, btn] of this.camButtons) {
      const active = this.activeCamera === preset;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  startTour(): void {
    if (this.destroyed) return;
    const hadStartFocus = this.tourStartWrapEl.contains(document.activeElement);
    this.storyCollapsed = false;
    this.storyCardEl.classList.remove('is-collapsed');
    this.storyBodyEl.hidden = false;
    this.storyCollapseBtn.textContent = '−';
    this.storyCollapseBtn.setAttribute('aria-expanded', 'true');
    this.storyCollapseBtn.setAttribute('aria-label', 'Collapse guide card');
    this.tourStartWrapEl.hidden = true;
    this.tourPanelEl.hidden = false;
    this.goToTourStep(0);
    if (hadStartFocus) {
      this.tourNextBtn.focus({ preventScroll: true });
    }
  }

  stopTour(): void {
    if (this.destroyed) return;
    const hadFocus = this.tourPanelEl.contains(document.activeElement);
    this.tourPanelEl.hidden = true;
    this.tourStartWrapEl.hidden = false;
    if (hadFocus) {
      this.el.querySelector<HTMLButtonElement>('[data-action="start-tour"]')?.focus({ preventScroll: true });
    }
  }

  private goToTourStep(index: number): void {
    const clamped = Math.max(0, Math.min(TOUR_STEPS.length - 1, index));
    this.tourStepIndex = clamped;
    const step = TOUR_STEPS[clamped];

    this.tourStepLabelEl.textContent = `Step ${clamped + 1} of ${TOUR_STEPS.length}`;
    this.tourProgressFillEl.style.width = `${((clamped + 1) / TOUR_STEPS.length) * 100}%`;
    this.tourTitleEl.textContent = step.title;
    this.tourBackBtn.disabled = clamped === 0;
    this.tourNextBtn.textContent = clamped === TOUR_STEPS.length - 1 ? 'Finish Tour' : 'Next';

    if (step.stopKey) {
      const stop = CURATED_STOPS.find((s) => s.key === step.stopKey);
      if (stop && store.get().activeObject.id !== stop.objectId) {
        store.selectObject(resolveCuratedObject(stop));
      }
    }

    // view3d_rules gates layers and halo cameras per dataset; a gated step is annotated, not forced.
    const layerGated = Boolean(this.layerButtons.get(step.layer)?.disabled);
    const cameraGated = Boolean(this.camButtons.get(step.camera)?.disabled);
    this.tourBodyEl.textContent = layerGated ? `${step.body} This simulation has no data for this layer.` : step.body;
    if (!layerGated) this.selectLayer(step.layer);
    if (!cameraGated) {
      this.activeCamera = step.camera;
      this.syncCameraButtons();
      this.actions.onCameraPreset(step.camera);
    }

    if (step.shootBeam) {
      this.shootStarlightBeam();
    }
  }

  shootStarlightBeam(): void {
    if (this.destroyed) return;
    const preset = BEAM_PRESETS[this.beamStepIndex % BEAM_PRESETS.length];
    this.beamStepIndex += 1;

    if (!store.get().layers.sightline) {
      store.updateLayers({ sightline: true });
    }
    this.beamCardOpen = true;
    this.beamCardEl.hidden = this.pickerOpen;
    this.beamPending = true;
    this.refreshBeamReadout();
    const obj = store.get().activeObject;
    void fetchHostedCatalog(obj)
      .catch(() => null)
      .then((catalog) => {
        if (this.destroyed || store.get().activeObject.id !== obj.id) return;
        const picked = catalog && selectHostedSightlineEntry(catalog, obj, preset, null, true);
        if (picked) {
          // One record for the 3D line, the card and Save / Share: the library sightline nearest the preset, as it is.
          const e = picked.entry;
          const azimuth = Number.isFinite(e.azimuth_deg) ? Number(e.azimuth_deg) : 0;
          store.selectSightline(e.id, hostedSelectionRay(obj, e.b_kpc, azimuth, hostedEntryInclinationDeg(e)));
        } else {
          store.updateRay({ ...preset });
        }
        this.actions.onShootBeam();
      });
  }

  private refreshBeamReadout(): void {
    const obj = store.get().activeObject;
    const cast = this.lastCast;
    const stop = findStopForObject(obj);
    const friendlyName = stop ? stop.title : obj.name;
    // Only a settled cast of this object fills the card; anything else is the previous sightline.
    const cardState = beamCardState(this.beamPending, cast, obj.id);
    if (cardState === 'pending' || !cast) {
      this.beamSummaryEl.textContent = 'Casting the beam…';
      this.beamTempEl.hidden = true;
      this.beamElementsEl.innerHTML = '';
      this.beamSourceEl.textContent = '';
      return;
    }
    if (cardState === 'error') {
      this.beamSummaryEl.textContent = `No spectrum for this beam: ${cast.error}`.slice(0, 120);
      this.beamTempEl.hidden = true;
      this.beamElementsEl.innerHTML = '';
      this.beamSourceEl.textContent = '';
      return;
    }
    const impactKpc =
      cast.hostedImpactKpc ?? unitToKpc(Math.max(0.01, store.get().ray.impactB * obj.boxSize * 0.5), obj.unit);
    const impactLy = unitToLightYears(impactKpc, 'kpc');
    this.beamSummaryEl.textContent = `Your beam passes ${formatLightYears(impactLy)} (${formatPhysicalSpan(impactKpc, 'kpc')}) from the centre of ${friendlyName}.`;

    const readout = buildBeamReadout(cast);
    this.beamTempEl.hidden = readout.temperature === null;
    this.beamTempEl.textContent = readout.temperature ? `Gas temperature along the beam: ${readout.temperature}` : '';
    this.beamElementsEl.innerHTML = readout.chips.length
      ? readout.chips
          .map((c) => `<span class="exp-el-chip" data-tooltip="${escapeHtml(c.tooltip)}">${escapeHtml(c.name)}</span>`)
          .join('')
      : '<span class="exp-beam-empty">No ion columns in this cast</span>';
    this.beamSourceEl.textContent = readout.sourceLabel;
  }

  private sync(state: StudioState): void {
    const obj = state.activeObject;
    const stop = findStopForObject(obj);
    const fallback = buildFallbackStory(obj);

    const spanLy = unitToLightYears(obj.boxSize, obj.unit);
    const spanPhys = formatPhysicalSpan(obj.boxSize, obj.unit);
    const shortLy =
      spanLy >= 1e6
        ? `${(spanLy / 1e6).toFixed(spanLy >= 1e7 ? 0 : 1)}M ly across`
        : `${Math.round(spanLy).toLocaleString()} ly across`;

    this.pickerTitleEl.textContent = stop ? stop.title : fallback.title;
    setInlineParts(this.pickerSubEl, [stop ? stop.subtitle : obj.suite, shortLy]);

    this.storyTagEl.textContent = stop ? stop.environmentTag : fallback.tag;
    this.storyHeadingEl.textContent = stop ? stop.title : fallback.title;
    this.storyTextEl.textContent = stop ? stop.story : fallback.story;
    this.scaleLyEl.textContent = formatLightYears(spanLy);
    this.scaleKpcEl.textContent = spanPhys;
    const camLabels = CAMERA_LABELS[obj.scale] ?? CAMERA_LABELS.CGM;
    for (const preset of ['zoom-core', 'wide-halo'] as const) {
      const btn = this.camButtons.get(preset);
      if (btn && btn.textContent !== camLabels[preset]) btn.textContent = camLabels[preset];
    }

    this.el.querySelectorAll<HTMLButtonElement>('[data-exp-stop]').forEach((btn) => {
      const isCurrent = Boolean(stop && btn.dataset.expStop === stop.key);
      btn.classList.toggle('active', isCurrent);
      btn.setAttribute('aria-selected', String(isCurrent));
    });

    this.orbitBtn.classList.toggle('active', state.autoOrbit);
    this.orbitBtn.setAttribute('aria-pressed', String(state.autoOrbit));
    // The tour opens the Milky Way analog; say so when that would replace the open object.
    const tourLabel = this.el.querySelector<HTMLElement>('[data-slot="tour-start-label"]');
    const tourStop = CURATED_STOPS.find((s) => s.key === TOUR_STEPS[0].stopKey);
    if (tourLabel && tourStop) {
      tourLabel.textContent = obj.id === tourStop.objectId ? 'Take a 60s Guided Tour' : `Tour the ${tourStop.title}`;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pickerOpen = false;
    this.beamPending = false;
    this.clearActivityPollTimer();
    this.domAbort.abort();
    this.unsubActivity?.();
    this.unsubActivity = null;
    window.removeEventListener(SPECTRA_CAST_EVENT, this.onSpectraCast);
    this.unsubStore?.();
    this.unsubStore = null;
    window.removeEventListener('click', this.onWindowClick);
    window.removeEventListener('keydown', this.onWindowKeyDown);
    window.removeEventListener(VIEW3D_RULES_EVENT, this.onView3dRules);
    this.camButtons.clear();
    this.layerButtons.clear();
    this.pickerItems = [];
    this.el.remove();
  }
}
