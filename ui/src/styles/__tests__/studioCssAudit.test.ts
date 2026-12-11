// Source-level on purpose: audits studio.css and sibling stylesheets rule by rule (45 tests; three already compute style in happy-dom); the rest regex-match rule text and were not converted to computed-style checks (see calmGraphiteModalsFloatingComputed.test.ts for the pattern); no covering test beyond e2e_a11y_smoke.py axe contrast and target size on its audited surfaces (e2e_hud_layout.py measures only the standalone 3D page).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

const stylesDir = resolve(process.cwd(), 'src/styles');
const allStyleFiles = readdirSync(stylesDir)
  .filter((name) => name.endsWith('.css'))
  .sort();
const allStylesByName = new Map<string, string>(
  allStyleFiles.map((name) => [name, readFileSync(resolve(stylesDir, name), 'utf8')]),
);
const readStyle = (name: string): string => {
  const css = allStylesByName.get(name);
  assert.ok(css !== undefined, `Expected stylesheet src/styles/${name} to exist`);
  return css;
};

const studioCss = readFileSync(resolve(process.cwd(), 'src/styles/studio.css'), 'utf8');
const hdf5ModalCss = readFileSync(resolve(process.cwd(), 'src/styles/hdf5-modal.css'), 'utf8');
const ionZoomModalCss = readFileSync(resolve(process.cwd(), 'src/styles/ion-zoom-modal.css'), 'utf8');
const exportModalCss = readFileSync(resolve(process.cwd(), 'src/styles/export-modal.css'), 'utf8');
const askChatDrawerCss = readFileSync(resolve(process.cwd(), 'src/styles/ask-chat-drawer.css'), 'utf8');
const labsHubModalCss = readFileSync(resolve(process.cwd(), 'src/styles/labs-hub-modal.css'), 'utf8');
const projectBundleModalCss = readFileSync(resolve(process.cwd(), 'src/styles/project-bundle-modal.css'), 'utf8');
const commandPaletteCss = readFileSync(resolve(process.cwd(), 'src/styles/command-palette.css'), 'utf8');
const perfProfilerModalCss = readFileSync(resolve(process.cwd(), 'src/styles/perf-profiler-modal.css'), 'utf8');
const helpModalCss = readFileSync(resolve(process.cwd(), 'src/styles/help-modal.css'), 'utf8');
const dmHaloLabModalCss = readFileSync(resolve(process.cwd(), 'src/styles/dm-halo-lab-modal.css'), 'utf8');
const starforgeGmcModalCss = readFileSync(resolve(process.cwd(), 'src/styles/starforge-gmc-modal.css'), 'utf8');
const mlPhaseSpaceModalCss = readFileSync(resolve(process.cwd(), 'src/styles/ml-phase-space-modal.css'), 'utf8');
const exoplanetSpecModalCss = readFileSync(resolve(process.cwd(), 'src/styles/exoplanet-spec-modal.css'), 'utf8');
const cosmoEvolutionModalCss = readFileSync(resolve(process.cwd(), 'src/styles/cosmo-evolution-modal.css'), 'utf8');
const xrayBinaryModalCss = readFileSync(resolve(process.cwd(), 'src/styles/xray-binary-modal.css'), 'utf8');
const grbAfterglowModalCss = readFileSync(resolve(process.cwd(), 'src/styles/grb-afterglow-modal.css'), 'utf8');
const blazarNeutrinoModalCss = readFileSync(resolve(process.cwd(), 'src/styles/blazar-neutrino-modal.css'), 'utf8');
const pdrAstrochemModalCss = readFileSync(resolve(process.cwd(), 'src/styles/pdr-astrochem-modal.css'), 'utf8');
const habitabilityEbmModalCss = readFileSync(resolve(process.cwd(), 'src/styles/habitability-ebm-modal.css'), 'utf8');
const dustPolarizationModalCss = readFileSync(resolve(process.cwd(), 'src/styles/dust-polarization-modal.css'), 'utf8');
const protoDiskModalCss = readFileSync(resolve(process.cwd(), 'src/styles/proto-disk-modal.css'), 'utf8');
const transientsModalCss = readFileSync(resolve(process.cwd(), 'src/styles/transients-modal.css'), 'utf8');
const reionizationModalCss = readFileSync(resolve(process.cwd(), 'src/styles/reionization-modal.css'), 'utf8');
const stellarEvoModalCss = readFileSync(resolve(process.cwd(), 'src/styles/stellar-evo-modal.css'), 'utf8');
const chemEvoModalCss = readFileSync(resolve(process.cwd(), 'src/styles/chem-evo-modal.css'), 'utf8');
const gwSmbhModalCss = readFileSync(resolve(process.cwd(), 'src/styles/gw-smbh-modal.css'), 'utf8');
const cmbSpectraModalCss = readFileSync(resolve(process.cwd(), 'src/styles/cmb-spectra-modal.css'), 'utf8');
const galacticDynamicsModalCss = readFileSync(resolve(process.cwd(), 'src/styles/galactic-dynamics-modal.css'), 'utf8');
const stellarWindModalCss = readFileSync(resolve(process.cwd(), 'src/styles/stellar-wind-modal.css'), 'utf8');
const athenaToolkitModalCss = readFileSync(resolve(process.cwd(), 'src/styles/athena-toolkit-modal.css'), 'utf8');
const cigaleToolkitModalCss = readFileSync(resolve(process.cwd(), 'src/styles/cigale-toolkit-modal.css'), 'utf8');
const arepoSublinkToolkitModalCss = readFileSync(resolve(process.cwd(), 'src/styles/arepo-sublink-toolkit-modal.css'), 'utf8');
const radexToolkitModalCss = readFileSync(resolve(process.cwd(), 'src/styles/radex-toolkit-modal.css'), 'utf8');
const enzoGrackleToolkitModalCss = readFileSync(resolve(process.cwd(), 'src/styles/enzo-grackle-toolkit-modal.css'), 'utf8');
const radioObservatoryModalCss = readFileSync(resolve(process.cwd(), 'src/styles/radio-observatory-modal.css'), 'utf8');
const jwstAlmaModalCss = readFileSync(resolve(process.cwd(), 'src/styles/jwst-alma-modal.css'), 'utf8');
const xrismSzModalCss = readFileSync(resolve(process.cwd(), 'src/styles/xrism-sz-modal.css'), 'utf8');
const agnSmbhModalCss = readFileSync(resolve(process.cwd(), 'src/styles/agn-smbh-modal.css'), 'utf8');
const neutronStarModalCss = readFileSync(resolve(process.cwd(), 'src/styles/neutron-star-modal.css'), 'utf8');
const mockSpsModalCss = readFileSync(resolve(process.cwd(), 'src/styles/mock-sps-modal.css'), 'utf8');
const camelsSuiteModalCss = readFileSync(resolve(process.cwd(), 'src/styles/camels-suite-modal.css'), 'utf8');
const prospectorToolkitModalCss = readFileSync(resolve(process.cwd(), 'src/styles/prospector-toolkit-modal.css'), 'utf8');
const lenstronomyToolkitModalCss = readFileSync(resolve(process.cwd(), 'src/styles/lenstronomy-toolkit-modal.css'), 'utf8');
const emceeDynestyToolkitModalCss = readFileSync(resolve(process.cwd(), 'src/styles/emcee-dynesty-toolkit-modal.css'), 'utf8');
const multiMessengerModalCss = readFileSync(resolve(process.cwd(), 'src/styles/multi-messenger-modal.css'), 'utf8');
const multiSimCompareModalCss = readFileSync(resolve(process.cwd(), 'src/styles/multi-sim-compare-modal.css'), 'utf8');
const outflowsLabModalCss = readFileSync(resolve(process.cwd(), 'src/styles/outflows-lab-modal.css'), 'utf8');
const mhdTopologyModalCss = readFileSync(resolve(process.cwd(), 'src/styles/mhd-topology-modal.css'), 'utf8');
const substructureLabModalCss = readFileSync(resolve(process.cwd(), 'src/styles/substructure-lab-modal.css'), 'utf8');
const analysisViewCss = readFileSync(resolve(process.cwd(), 'src/styles/analysis-view.css'), 'utf8');
const perfHudCss = readFileSync(resolve(process.cwd(), 'src/styles/perf-hud.css'), 'utf8');
const shortcutsModalCss = readFileSync(resolve(process.cwd(), 'src/styles/shortcuts-modal.css'), 'utf8');
const roiBundlePanelCss = readFileSync(resolve(process.cwd(), 'src/styles/roi-bundle-panel.css'), 'utf8');
const spectrumExplainerModalCss = readFileSync(resolve(process.cwd(), 'src/styles/spectrum-explainer-modal.css'), 'utf8');
const explorerHudCss = readFileSync(resolve(process.cwd(), 'src/styles/explorer-hud.css'), 'utf8');
const workflowWorkbenchModalCss = readFileSync(resolve(process.cwd(), 'src/styles/workflow-workbench-modal.css'), 'utf8');
const workflowStepperCss = readFileSync(resolve(process.cwd(), 'src/styles/workflow-stepper.css'), 'utf8');
const lssBaoModalCss = readFileSync(resolve(process.cwd(), 'src/styles/lss-bao-modal.css'), 'utf8');
const handsFreeCardCss = readFileSync(resolve(process.cwd(), 'src/styles/hands-free-card.css'), 'utf8');
const tngSalsaBannerCss = readFileSync(resolve(process.cwd(), 'src/styles/tng-salsa-banner.css'), 'utf8');
const dndOverlayCss = readFileSync(resolve(process.cwd(), 'src/styles/dnd-overlay.css'), 'utf8');
const localSurveyControlCss = readFileSync(resolve(process.cwd(), 'src/styles/local-survey-control.css'), 'utf8');
const settingsAccentThemeCss = readFileSync(resolve(process.cwd(), 'src/styles/settings-accent-theme.css'), 'utf8');
const physicalIntuitionStripCss = readFileSync(resolve(process.cwd(), 'src/styles/physical-intuition-strip.css'), 'utf8');
const spectraCaliperOverlayCss = readFileSync(resolve(process.cwd(), 'src/styles/spectra-caliper-overlay.css'), 'utf8');
const detectabilityStripCss = readFileSync(resolve(process.cwd(), 'src/styles/detectability-strip.css'), 'utf8');
const velocityStackXcorrCss = readFileSync(resolve(process.cwd(), 'src/styles/velocity-stack-xcorr.css'), 'utf8');
const sightlineFinderPopoverCss = readFileSync(resolve(process.cwd(), 'src/styles/sightline-finder-popover.css'), 'utf8');
const obsDetectabilityControlsCss = readFileSync(resolve(process.cwd(), 'src/styles/obs-detectability-controls.css'), 'utf8');
const unifiedTooltipCss = readFileSync(resolve(process.cwd(), 'src/styles/unified-tooltip.css'), 'utf8');
const railShortcutsCustomizerCss = readFileSync(resolve(process.cwd(), 'src/styles/rail-shortcuts-customizer.css'), 'utf8');
const spectraControlsPopoverCss = readFileSync(resolve(process.cwd(), 'src/styles/spectra-controls-popover.css'), 'utf8');
const cgsToastCss = readFileSync(resolve(process.cwd(), 'src/styles/cgs-toast.css'), 'utf8');
const topHeaderMenuDropdownCss = readFileSync(resolve(process.cwd(), 'src/styles/top-header-menu-dropdown.css'), 'utf8');
const spectraInspectorBarCss = readFileSync(resolve(process.cwd(), 'src/styles/spectra-inspector-bar.css'), 'utf8');
const paletteCardShellCss = readFileSync(resolve(process.cwd(), 'src/styles/palette-card-shell.css'), 'utf8');
const explorerModeShellCss = readFileSync(resolve(process.cwd(), 'src/styles/explorer-mode-shell.css'), 'utf8');
const labModalScrollabilityCss = readFileSync(resolve(process.cwd(), 'src/styles/lab-modal-scrollability.css'), 'utf8');
const modalBackdropShellCss = readFileSync(resolve(process.cwd(), 'src/styles/modal-backdrop-shell.css'), 'utf8');
const accentThemesOptionalCss = readFileSync(resolve(process.cwd(), 'src/styles/accent-themes-optional.css'), 'utf8');
const modalTableScrollMarginsCss = readFileSync(resolve(process.cwd(), 'src/styles/modal-table-scroll-margins.css'), 'utf8');
const spectraDockPopoverControlsCss = readFileSync(resolve(process.cwd(), 'src/styles/spectra-dock-popover-controls.css'), 'utf8');
const ionZoomExportGlassCss = readFileSync(resolve(process.cwd(), 'src/styles/ion-zoom-export-glass.css'), 'utf8');
const allModalCss = [
  studioCss,
  ...allStyleFiles.filter((name) => name !== 'studio.css').map((name) => readStyle(name)),
].join('\n');

function extractRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm');
  const match = css.match(rx);
  assert.ok(match, `Expected CSS rule for selector "${selector}"`);
  return match[1];
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got "${hex}"`);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function blendRgbaOver(
  fg: [number, number, number, number],
  bg: [number, number, number],
): [number, number, number] {
  const [r, g, b, a] = fg;
  return [
    r * a + bg[0] * (1 - a),
    g * a + bg[1] * (1 - a),
    b * a + bg[2] * (1 - a),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(
  c1: [number, number, number],
  c2: [number, number, number],
): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function getVarValue(block: string, varName: string): string {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = block.match(new RegExp(`${escaped}\\s*:\\s*([^;]+);`));
  assert.ok(match, `Expected CSS variable "${varName}" to be defined`);
  return match[1].trim();
}

describe('studio.css WCAG 2.2 AA contrast, z-index layering, and layout invariants', () => {
  const darkThemeBlock = extractRuleBody(studioCss, ":root,\n[data-theme='dark']");
  const lightThemeBlock = extractRuleBody(studioCss, "[data-theme='light']");

  it('defines theme variable aliases in both dark and light themes', () => {
    const requiredAliases: Array<[string, string]> = [
      ['--bg-panel', 'var(--bg-surface-solid)'],
      ['--bg-surface-1', 'var(--bg-surface)'],
      ['--surface-2', 'var(--bg-surface-2)'],
      ['--border-subtle', 'var(--border-hairline)'],
      ['--shadow-lg', 'var(--shadow-modal)'],
      ['--ease-out', 'var(--ease-flow)'],
    ];

    for (const [alias, target] of requiredAliases) {
      assert.equal(getVarValue(darkThemeBlock, alias), target);
      assert.equal(getVarValue(lightThemeBlock, alias), target);
    }
  });

  it('uses theme-aware surfaces and WCAG AA Light Mode active tab contrast for emcee/dynesty Studio', () => {
    const overlay = extractRuleBody(emceeDynestyToolkitModalCss, '.emcee-dynesty-overlay');
    const dialog = extractRuleBody(emceeDynestyToolkitModalCss, '.emcee-dynesty-dialog');
    const kpiCard = extractRuleBody(emceeDynestyToolkitModalCss, '.emcee-dynesty-main .kpi-card');
    const codePreview = extractRuleBody(emceeDynestyToolkitModalCss, '.emcee-dynesty-panels .code-preview');
    const lightActiveTab = extractRuleBody(
      emceeDynestyToolkitModalCss,
      '[data-theme=\'light\'] .emcee-dynesty-main .tablist-bar button[role="tab"].active',
    );

    assert.match(overlay, /background:\s*var\(--modal-scrim\);/);
    assert.match(dialog, /background:\s*var\(--bg-surface-solid\);/);
    assert.match(kpiCard, /background:\s*var\(--bg-surface-2\);/);
    assert.match(codePreview, /background:\s*var\(--bg-canvas\);/);

    const colorMatch = lightActiveTab.match(/color:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(colorMatch, 'Expected hex color on Light Mode emcee/dynesty active tab');
    const lightSolid = parseHexRgb(getVarValue(lightThemeBlock, '--bg-surface-solid'));
    const ratio = contrastRatio(parseHexRgb(colorMatch[1]), lightSolid);
    assert.ok(ratio >= 4.5, `Expected >= 4.5:1 contrast for Light Mode active tab, got ${ratio.toFixed(2)}:1`);
  });

  it('enforces a monotonic z-index scale across drawers, menus, modals, palette, DnD overlay, and toast', () => {
    const zDrawer = Number(getVarValue(darkThemeBlock, '--z-drawer'));
    const zMenu = Number(getVarValue(darkThemeBlock, '--z-menu'));
    const zModal = Number(getVarValue(darkThemeBlock, '--z-modal'));
    const zModalTop = Number(getVarValue(darkThemeBlock, '--z-modal-top'));
    const zPalette = Number(getVarValue(darkThemeBlock, '--z-palette'));
    const zDnd = Number(getVarValue(darkThemeBlock, '--z-dnd'));
    const zToast = Number(getVarValue(darkThemeBlock, '--z-toast'));
    const zTooltip = Number(getVarValue(darkThemeBlock, '--z-tooltip'));

    assert.ok(zDrawer < zMenu, 'drawers must stack below menus');
    assert.ok(zMenu < zModal, 'menus must stack below modals');
    assert.ok(zModal < zModalTop, 'standard modals must stack below top/nested modals');
    assert.ok(zModalTop < zPalette, 'modals must stack below Command Palette');
    assert.ok(zPalette < zDnd, 'Command Palette must stack below DnD overlay');
    assert.ok(zDnd < zToast, 'DnD overlay must stack below global toast');
    assert.ok(zToast < zTooltip, 'global toast must stack below unified tooltip');

    for (const sel of ['.nb-drawer', '.terminal-drawer', '.wf-stepper']) {
      assert.match(extractRuleBody(allModalCss, sel), /z-index:\s*var\(--z-drawer\);/);
    }
    assert.match(extractRuleBody(allModalCss, '.local-survey-menu'), /z-index:\s*var\(--z-menu\);/);

    const modalSelectors = [
      '.modal-backdrop',
      '.ms-backdrop',
      '.rcm-backdrop',
      '.mhd-backdrop',
      '.sfg-backdrop',
      '.mlps-backdrop',
      '.wf-backdrop',
      '.xrb-backdrop',
      '.grb-backdrop',
      '.blz-backdrop',
      '.pdr-backdrop',
      '.hab-backdrop',
      '.labs-hub-backdrop',
      '.agent-ws-backdrop',
      '.arepo-modal-backdrop',
      '.emcee-dynesty-overlay',
      '.enzo-backdrop',
    ];
    for (const sel of modalSelectors) {
      assert.match(extractRuleBody(allModalCss, sel), /z-index:\s*var\(--z-modal\);/);
    }

    assert.match(extractRuleBody(allModalCss, '.ion-zoom-backdrop'), /z-index:\s*var\(--z-modal-top\);/);
    assert.match(extractRuleBody(allModalCss, '.palette-backdrop'), /z-index:\s*var\(--z-palette\);/);
    const commandPaletteTs = readFileSync(
      resolve(process.cwd(), 'src/components/CommandPalette.ts'),
      'utf8',
    );
    assert.match(
      commandPaletteTs,
      /this\.el\.className\s*=\s*['"][^'"]*\bpalette-backdrop\b[^'"]*['"]/,
      'CommandPalette root backdrop must include the palette-backdrop class so --z-palette applies',
    );
    assert.match(extractRuleBody(allModalCss, '.cgs-dnd-overlay'), /z-index:\s*var\(--z-dnd\);/);
    assert.match(extractRuleBody(allModalCss, '.cgs-toast'), /z-index:\s*var\(--z-toast\);/);
    assert.match(extractRuleBody(allModalCss, '.cgs-tooltip-card'), /z-index:\s*var\(--z-tooltip\);/);
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) contrast for Light Mode --gold and --emerald tokens', () => {
    const canvas = parseHexRgb(getVarValue(lightThemeBlock, '--bg-canvas'));
    const solid = parseHexRgb(getVarValue(lightThemeBlock, '--bg-surface-solid'));
    const surface2Match = getVarValue(lightThemeBlock, '--bg-surface-2').match(
      /rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([0-9.]+)\s*\)/,
    );
    assert.ok(surface2Match, 'Expected rgba() for Light Mode --bg-surface-2');
    const surface2 = blendRgbaOver(
      [
        Number(surface2Match[1]),
        Number(surface2Match[2]),
        Number(surface2Match[3]),
        Number(surface2Match[4]),
      ],
      canvas,
    );

    const gold = parseHexRgb(getVarValue(lightThemeBlock, '--gold'));
    const emerald = parseHexRgb(getVarValue(lightThemeBlock, '--emerald'));

    for (const [label, fg] of [
      ['--gold', gold],
      ['--emerald', emerald],
    ] as const) {
      for (const [bgName, bg] of [
        ['--bg-canvas', canvas],
        ['--bg-surface-2', surface2],
        ['--bg-surface-solid', solid],
      ] as const) {
        const ratio = contrastRatio(fg, bg);
        assert.ok(
          ratio >= 4.5,
          `Expected Light Mode ${label} on ${bgName} >= 4.5:1, got ${ratio.toFixed(2)}:1`,
        );
      }
    }
  });

  it('prevents 1fr grid overflow clipping in .radex-body and .emcee-dynesty-body', () => {
    assert.match(
      extractRuleBody(radexToolkitModalCss, '.radex-body'),
      /grid-template-columns:\s*270px\s+minmax\(0,\s*1fr\);/,
    );
    assert.match(extractRuleBody(radexToolkitModalCss, '.radex-main'), /min-width:\s*0;/);

    assert.match(
      extractRuleBody(emceeDynestyToolkitModalCss, '.emcee-dynesty-body'),
      /grid-template-columns:\s*280px\s+minmax\(0,\s*1fr\);/,
    );
    assert.match(extractRuleBody(emceeDynestyToolkitModalCss, '.emcee-dynesty-main'), /min-width:\s*0;/);
  });

  it('applies visible 2px focus rings to inputs, textareas, summaries, and TNG SALSA filter/items', () => {
    assert.match(
      studioCss,
      /button:focus-visible,[\s\S]*?input:focus-visible,[\s\S]*?textarea:focus-visible,[\s\S]*?summary:focus-visible,[\s\S]*?\{\s*outline:\s*2px solid var\(--focus-ring\);/,
    );
    assert.match(
      studioCss,
      /\[data-theme='light'\] button:focus-visible,[\s\S]*?\[data-theme='light'\] input:focus-visible,[\s\S]*?\[data-theme='light'\] textarea:focus-visible,[\s\S]*?\[data-theme='light'\] summary:focus-visible,[\s\S]*?\{\s*outline-color:\s*var\(--focus-ring\);/,
    );

    const filterFocus = extractRuleBody(hdf5ModalCss, '.tng-salsa-files-filter:focus-visible');
    assert.doesNotMatch(filterFocus, /outline:\s*none;/);
    assert.match(filterFocus, /outline:\s*2px solid var\(--focus-ring\);/);

    const itemHoverFocus = extractRuleBody(
      hdf5ModalCss,
      '.tng-salsa-file-item:hover,\n.tng-salsa-file-item:focus-visible',
    );
    assert.doesNotMatch(itemHoverFocus, /outline:\s*none;/);

    const itemFocusMatches = [
      ...hdf5ModalCss.matchAll(/(?:^|\n)\.tng-salsa-file-item:focus-visible\s*\{([^}]*)\}/g),
    ].map((m) => m[1]);
    assert.ok(itemFocusMatches.length >= 1, 'Expected standalone .tng-salsa-file-item:focus-visible rule');
    const itemFocusCombined = itemFocusMatches.join('\n');
    assert.doesNotMatch(itemFocusCombined, /outline:\s*none;/);
    assert.match(itemFocusCombined, /outline:\s*2px solid var\(--focus-ring\);/);
  });

  it('meets WCAG 2.2 AA contrast for Light Mode .athena-status-bar.is-error and .ms-header-icon', () => {
    const canvas = parseHexRgb(getVarValue(lightThemeBlock, '--bg-canvas'));
    const surface2 = blendRgbaOver([233, 233, 226, 0.94], canvas);

    const athenaErr = extractRuleBody(athenaToolkitModalCss, "[data-theme='light'] .athena-status-bar.is-error");
    const athenaColor = athenaErr.match(/color:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(athenaColor, 'Expected Light Mode color override on .athena-status-bar.is-error');
    const athenaRatio = contrastRatio(parseHexRgb(athenaColor[1]), surface2);
    assert.ok(athenaRatio >= 4.5, `Expected >= 4.5:1 for Light Mode .athena-status-bar.is-error, got ${athenaRatio.toFixed(2)}:1`);

    const msIcon = extractRuleBody(multiSimCompareModalCss, "[data-theme='light'] .ms-header-icon");
    const msColor = msIcon.match(/color:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(msColor, 'Expected Light Mode color override on .ms-header-icon');
    const msRatio = contrastRatio(parseHexRgb(msColor[1]), surface2);
    assert.ok(msRatio >= 4.5, `Expected >= 4.5:1 for Light Mode .ms-header-icon, got ${msRatio.toFixed(2)}:1`);
  });

  it('defines base theme-aware .modal-card and .modal-card > .modal-header rules in modal-backdrop-shell.css', () => {
    const modalCard = extractRuleBody(modalBackdropShellCss, '.modal-card');
    assert.match(modalCard, /background:\s*var\(--bg-surface-solid\);/);
    assert.match(modalCard, /color:\s*var\(--text-primary\);/);
    assert.match(modalCard, /border:\s*1px solid var\(--border-strong\);/);
    assert.match(modalCard, /border-radius:\s*14px;/);
    assert.match(modalCard, /box-shadow:\s*var\(--shadow-modal\);/);
    assert.match(modalCard, /overflow:\s*hidden;/);

    const modalHeader = extractRuleBody(modalBackdropShellCss, '.modal-card > .modal-header');
    assert.match(modalHeader, /background:\s*var\(--bg-chrome\);/);
    assert.match(modalHeader, /padding:\s*12px 16px;/);
    assert.match(modalHeader, /border-bottom:\s*1px solid var\(--border-hairline\);/);
  });

  it('gives FitsWorkspace PV diagram panel and canvas wrapper non-zero visible heights', () => {
    const fitsSrc = readFileSync(resolve(process.cwd(), 'src/components/FitsWorkspace.ts'), 'utf8');
    const pvVisible = extractRuleBody(fitsSrc, '.cgs-fits-body > .obs2d-pv-panel.visible');
    assert.match(pvVisible, /height:\s*168px;/);
    assert.match(pvVisible, /min-height:\s*136px;/);
    assert.match(
      fitsSrc,
      /@media\s*\(max-height:\s*760px\)\s*\{\s*\.cgs-fits-body\s*>\s*\.obs2d-pv-panel\.visible\s*\{[^}]*height:\s*136px;[^}]*min-height:\s*112px;/,
    );

    const obs2dCss = readFileSync(
      resolve(process.cwd(), 'src/styles/observatory-2d-inspector.css'),
      'utf8',
    );
    const pvCanvasWrap = extractRuleBody(obs2dCss, '.obs2d-pv-panel.visible .obs2d-pv-canvas-wrap');
    assert.match(pvCanvasWrap, /flex:\s*1 1 auto;/);
    assert.match(pvCanvasWrap, /min-height:\s*96px;/);
  });

  it('prevents .spectra-row-primary clipping at 1280px with overflow-x and widened 1360px compact breakpoint', () => {
    const spectraSrc = readFileSync(resolve(process.cwd(), 'src/styles/spectra-observatory.css'), 'utf8');
    const rowPrimary = extractRuleBody(spectraSrc, '.spectra-row-primary');
    assert.match(rowPrimary, /overflow-x:\s*auto;/);
    assert.match(rowPrimary, /scrollbar-width:\s*none;/);
    assert.match(rowPrimary, /min-width:\s*0;/);

    assert.match(spectraSrc, /@media\s*\(max-width:\s*1360px\)\s*\{/);
    assert.doesNotMatch(spectraSrc, /@media\s*\(max-width:\s*1180px\)\s*\{/);
    assert.match(
      spectraSrc,
      /\.spectra-view-tabs \.segmented-btn,\s*\.studio-shell \.spectra-view-tabs \.segmented-btn\s*\{[^}]*height:\s*24px;[^}]*padding:\s*0 5px;/,
    );
    assert.match(
      spectraSrc,
      /\.spectra-bar-toggle,\s*\.studio-shell \.spectra-bar-toggle\s*\{[^}]*padding:\s*0 6px;[^}]*gap:\s*3px;/,
    );
    assert.match(
      studioCss,
      /@media\s*\(max-width:\s*1360px\)\s*\{[\s\S]*?\.studio-shell \.spectra-view-tabs \.segmented-btn\s*\{[^}]*height:\s*24px;[^}]*padding:\s*0 5px;[^}]*font-size:\s*11px;/,
    );
    assert.match(
      studioCss,
      /@media\s*\(max-width:\s*1360px\)\s*\{[\s\S]*?\.studio-shell \.spectra-bar-toggle\s*\{[^}]*padding:\s*0 6px;[^}]*gap:\s*3px;/,
    );
  });

  it('defines --accent-primary, --bg-elevated, and --bg-input in both Dark and Light themes with WCAG AA button contrast', () => {
    assert.equal(getVarValue(darkThemeBlock, '--bg-elevated'), 'var(--bg-surface-2)');
    assert.equal(getVarValue(lightThemeBlock, '--bg-elevated'), 'var(--bg-surface-2)');
    assert.equal(getVarValue(darkThemeBlock, '--bg-input'), 'var(--bg-surface-2)');
    assert.equal(getVarValue(lightThemeBlock, '--bg-input'), '#ffffff');

    const darkAccent = parseHexRgb(getVarValue(darkThemeBlock, '--accent-primary'));
    const lightAccent = parseHexRgb(getVarValue(lightThemeBlock, '--accent-primary'));
    const white: [number, number, number] = [255, 255, 255];

    const darkBtnRatio = contrastRatio(white, darkAccent);
    assert.ok(
      darkBtnRatio >= 4.5,
      `Expected Dark Mode --accent-primary button text contrast >= 4.5:1, got ${darkBtnRatio.toFixed(2)}:1`,
    );

    const lightBtnRatio = contrastRatio(white, lightAccent);
    assert.ok(
      lightBtnRatio >= 4.5,
      `Expected Light Mode --accent-primary button text contrast >= 4.5:1, got ${lightBtnRatio.toFixed(2)}:1`,
    );

    const ezsModalTs = readFileSync(
      resolve(process.cwd(), 'src/components/EazySextractorToolkitModal.ts'),
      'utf8',
    );
    const ezsActiveTab = extractRuleBody(ezsModalTs, '.ezs-tab.active');
    const ezsFgMatch = ezsActiveTab.match(/color:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(ezsFgMatch, 'Expected hex foreground color on .ezs-tab.active');
    const ezsRatio = contrastRatio(parseHexRgb(ezsFgMatch[1]), darkAccent);
    assert.ok(
      ezsRatio >= 4.5,
      `Expected Dark Mode .ezs-tab.active contrast >= 4.5:1 against --accent-primary, got ${ezsRatio.toFixed(2)}:1`,
    );

    // Foreground --accent-primary-text must achieve >= 4.5:1 on all Dark & Light surfaces
    const calmGraphiteCss = readFileSync(resolve(process.cwd(), 'src/styles/home-calm-graphite.css'), 'utf8');
    const calmDarkBlock = extractRuleBody(calmGraphiteCss, ":root,\n[data-theme='dark']");
    const darkAccentText = parseHexRgb(getVarValue(darkThemeBlock, '--accent-primary-text'));
    const lightAccentText = parseHexRgb(getVarValue(lightThemeBlock, '--accent-primary-text'));

    for (const [label, bgHex] of [
      ['--bg-card', getVarValue(darkThemeBlock, '--bg-card')],
      ['--bg-surface', getVarValue(darkThemeBlock, '--bg-surface')],
      ['--bg-rail', getVarValue(darkThemeBlock, '--bg-rail')],
      ['--calm-surface', getVarValue(calmDarkBlock, '--calm-surface')],
    ] as const) {
      const ratio = contrastRatio(darkAccentText, parseHexRgb(bgHex));
      assert.ok(
        ratio >= 4.5,
        `Expected Dark Mode --accent-primary-text contrast >= 4.5:1 on ${label} (${bgHex}), got ${ratio.toFixed(2)}:1`,
      );
    }

    for (const [label, bgHex] of [
      ['--bg-card', getVarValue(lightThemeBlock, '--bg-card')],
      ['--bg-surface', getVarValue(lightThemeBlock, '--bg-surface')],
      ['--bg-rail', getVarValue(lightThemeBlock, '--bg-rail')],
    ] as const) {
      const ratio = contrastRatio(lightAccentText, parseHexRgb(bgHex));
      assert.ok(
        ratio >= 4.5,
        `Expected Light Mode --accent-primary-text contrast >= 4.5:1 on ${label} (${bgHex}), got ${ratio.toFixed(2)}:1`,
      );
    }

    // Ensure no foreground color: or outline: uses --accent-primary directly across styles/components
    const cssSources = [
      allModalCss,
      readFileSync(resolve(process.cwd(), 'src/components/LocalDataBrowserModal.ts'), 'utf8'),
      readFileSync(resolve(process.cwd(), 'src/components/HalotoolsToolkitModal.ts'), 'utf8'),
      readFileSync(resolve(process.cwd(), 'src/components/LabView.ts'), 'utf8'),
      readFileSync(resolve(process.cwd(), 'src/components/PynebToolkitModal.ts'), 'utf8'),
      readFileSync(resolve(process.cwd(), 'src/components/ReboundToolkitModal.ts'), 'utf8'),
      readFileSync(resolve(process.cwd(), 'src/components/YtWorkbenchModal.ts'), 'utf8'),
    ].join('\n');
    assert.doesNotMatch(
      cssSources,
      /(?:^|[{;\s])color:\s*var\(--accent-primary(?:,|\))/m,
      'Foreground color: must use --accent-primary-text (not --accent-primary) for Dark Mode WCAG AA >= 4.5:1',
    );
    assert.doesNotMatch(
      cssSources,
      /outline:\s*[^;]*var\(--accent-primary(?:,|\))/,
      'Focus outline: must use --accent-primary-text or --focus-ring (not --accent-primary)',
    );

    // Complete [data-cvd='true'] Okabe-Ito overrides in both Dark and Light modes
    const darkCvdBlock = extractRuleBody(studioCss, "[data-cvd='true']");
    const lightCvdBlock = extractRuleBody(studioCss, "[data-theme='light'][data-cvd='true']");
    for (const [label, block] of [
      ['dark CVD', darkCvdBlock],
      ['light CVD', lightCvdBlock],
    ] as const) {
      for (const token of [
        '--gold',
        '--accent',
        '--accent-primary',
        '--accent-primary-text',
        '--accent-text',
        '--accent-border',
        '--accent-soft',
        '--emerald',
        '--focus-ring',
        '--focus-ring-soft',
      ]) {
        assert.ok(block.includes(`${token}:`), `Expected ${token} in ${label} block`);
      }
      const cvdBtnRatio = contrastRatio(white, parseHexRgb(getVarValue(block, '--accent-primary')));
      assert.ok(cvdBtnRatio >= 4.5, `Expected ${label} --accent-primary white text >= 4.5:1, got ${cvdBtnRatio.toFixed(2)}:1`);
    }
    const darkCvdFgRatio = contrastRatio(
      parseHexRgb(getVarValue(darkCvdBlock, '--accent-primary-text')),
      parseHexRgb(getVarValue(darkThemeBlock, '--bg-card')),
    );
    assert.ok(darkCvdFgRatio >= 4.5, `Expected dark CVD --accent-primary-text >= 4.5:1 on --bg-card, got ${darkCvdFgRatio.toFixed(2)}:1`);
  });

  it('gives FitsWorkspace .obs2d-pv-panel explicit height and min-height so PV canvas never collapses to 0px', () => {
    const fitsWorkspaceTs = readFileSync(
      resolve(process.cwd(), 'src/components/FitsWorkspace.ts'),
      'utf8',
    );
    const pvPanelRule = extractRuleBody(fitsWorkspaceTs, '.cgs-fits-body > .obs2d-pv-panel');
    assert.match(pvPanelRule, /height:\s*clamp\(/);
    assert.match(pvPanelRule, /min-height:\s*140px;/);
  });

  it('allows Spectra primary toolbar to wrap cleanly and never clips scrubber or Controls toggle', () => {
    const spectraPaneTs = readFileSync(
      resolve(process.cwd(), 'src/styles/spectra-observatory.css'),
      'utf8',
    );
    const rowPrimary = extractRuleBody(spectraPaneTs, '.spectra-row-primary');
    assert.match(rowPrimary, /flex-wrap:\s*wrap;/);
    assert.doesNotMatch(rowPrimary, /flex-wrap:\s*nowrap;/);

    const scrubberGroup = extractRuleBody(spectraPaneTs, '.spectra-scrubber-group');
    assert.match(scrubberGroup, /min-width:\s*0;/);
    assert.match(scrubberGroup, /flex-shrink:\s*1;/);

    const studioPrimaryRules = [
      ...studioCss.matchAll(/\.studio-shell\s+\.spectra-row-primary\s*\{([^}]*)\}/g),
    ].map((m) => m[1]);
    assert.ok(studioPrimaryRules.length >= 2, 'Expected responsive .studio-shell .spectra-row-primary rules');
    for (const body of studioPrimaryRules) {
      assert.doesNotMatch(body, /flex-wrap:\s*nowrap;/);
    }
  });

  it('prevents horizontal clipping in .labs-hub-controls and .labs-hub-search-wrap on narrow viewports', () => {
    const controls = extractRuleBody(labsHubModalCss, '.labs-hub-controls');
    assert.match(controls, /flex-wrap:\s*wrap;/);
    assert.match(controls, /min-width:\s*0;/);

    const searchWrap = extractRuleBody(labsHubModalCss, '.labs-hub-search-wrap');
    assert.match(searchWrap, /flex:\s*1\s+1\s+180px;/);
    assert.match(searchWrap, /min-width:\s*0;/);
    assert.match(searchWrap, /max-width:\s*340px;/);
  });

  it('prevents 1fr grid clipping and uses theme-aware code preview surface in Enzo/Grackle modal', () => {
    assert.match(
      extractRuleBody(enzoGrackleToolkitModalCss, '.enzo-body'),
      /grid-template-columns:\s*290px\s+minmax\(0,\s*1fr\);/,
    );
    assert.match(
      extractRuleBody(enzoGrackleToolkitModalCss, '.enzo-amr-grid'),
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\);/,
    );
    const amrWraps = extractRuleBody(enzoGrackleToolkitModalCss, '.enzo-amr-table-wrap,\n.enzo-export-wrap');
    assert.match(amrWraps, /min-width:\s*0;/);

    const codePre = extractRuleBody(enzoGrackleToolkitModalCss, '.enzo-code-pre');
    assert.match(codePre, /background:\s*var\(--bg-canvas\);/);
    assert.match(codePre, /border:\s*1px solid var\(--border-hairline\);/);
  });

  it('positions .terminal-drawer above .status-bar without overlap', () => {
    const terminalDrawerCss = readFileSync(
      resolve(process.cwd(), 'src/styles/terminal-drawer.css'),
      'utf8',
    );
    const drawer = extractRuleBody(terminalDrawerCss, '.terminal-drawer');
    const bottomMatch = drawer.match(/bottom:\s*(\d+)px;/);
    assert.ok(bottomMatch, 'Expected pixel bottom offset on .terminal-drawer');
    assert.ok(
      Number(bottomMatch[1]) >= 32,
      `Expected .terminal-drawer bottom >= 32px to clear .status-bar, got ${bottomMatch[1]}px`,
    );
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) contrast for Light Mode .arepo-badge-major and .arepo-badge-minor', () => {
    for (const sel of [
      "[data-theme='light'] .arepo-badge-major",
      "[data-theme='light'] .arepo-badge-minor",
    ]) {
      const rule = extractRuleBody(arepoSublinkToolkitModalCss, sel);
      const bgMatch = rule.match(/background:\s*(#[0-9a-fA-F]{6});/);
      const fgMatch = rule.match(/color:\s*(#[0-9a-fA-F]{6});/);
      assert.ok(bgMatch && fgMatch, `Expected hex background and color on ${sel}`);
      const ratio = contrastRatio(parseHexRgb(fgMatch[1]), parseHexRgb(bgMatch[1]));
      assert.ok(ratio >= 4.5, `Expected >= 4.5:1 contrast for ${sel}, got ${ratio.toFixed(2)}:1`);
    }
  });

  it('defines Light theme overrides with WCAG 2.2 AA contrast in RockstarToolkitModal and PynbodyToolkitModal', () => {
    const lightSolid = parseHexRgb(getVarValue(lightThemeBlock, '--bg-surface-solid'));

    const rockstarSrc = readFileSync(
      resolve(process.cwd(), 'src/components/RockstarToolkitModal.ts'),
      'utf8',
    );
    for (const sel of [
      "[data-theme='light'] .rockstar-tk-header",
      "[data-theme='light'] .rockstar-tk-sidebar",
      "[data-theme='light'] .rockstar-tk-kpi",
      "[data-theme='light'] .rockstar-tk-btn",
      "[data-theme='light'] .rockstar-tk-table th",
      "[data-theme='light'] .rockstar-tk-code",
      "[data-theme='light'] .rockstar-tk-tab[aria-selected=\"true\"]",
    ]) {
      assert.ok(rockstarSrc.includes(sel), `Expected ${sel} in RockstarToolkitModal.ts`);
    }
    const rockstarTabMatch = rockstarSrc.match(
      /\[data-theme='light'\] \.rockstar-tk-tab\[aria-selected="true"\]\s*\{[^}]*color:\s*(#[0-9a-fA-F]{6});/,
    );
    assert.ok(rockstarTabMatch, 'Expected hex color on Light Mode Rockstar active tab');
    const rockstarTabRatio = contrastRatio(parseHexRgb(rockstarTabMatch[1]), lightSolid);
    assert.ok(
      rockstarTabRatio >= 4.5,
      `Expected >= 4.5:1 contrast for Light Mode Rockstar active tab, got ${rockstarTabRatio.toFixed(2)}:1`,
    );

    const pynbodySrc = readFileSync(
      resolve(process.cwd(), 'src/components/PynbodyToolkitModal.ts'),
      'utf8',
    );
    for (const sel of [
      "[data-theme='light'] .pynbody-tk-header",
      "[data-theme='light'] .pynbody-tk-btn",
      "[data-theme='light'] .pynbody-tk-canvas-box",
      "[data-theme='light'] .pynbody-tk-canvas-title",
      "[data-theme='light'] .pynbody-tk-code",
      "[data-theme='light'] .pynbody-tk-tab[aria-selected=\"true\"]",
    ]) {
      assert.ok(pynbodySrc.includes(sel), `Expected ${sel} in PynbodyToolkitModal.ts`);
    }
    const pynbodyTabMatch = pynbodySrc.match(
      /\[data-theme='light'\] \.pynbody-tk-tab\[aria-selected="true"\]\s*\{[^}]*color:\s*(#[0-9a-fA-F]{6});/,
    );
    assert.ok(pynbodyTabMatch, 'Expected hex color on Light Mode Pynbody active tab');
    const pynbodyTabRatio = contrastRatio(parseHexRgb(pynbodyTabMatch[1]), lightSolid);
    assert.ok(
      pynbodyTabRatio >= 4.5,
      `Expected >= 4.5:1 contrast for Light Mode Pynbody active tab, got ${pynbodyTabRatio.toFixed(2)}:1`,
    );
  });

  it('unifies modal/popover z-indices across studio.css and all component stylesheets on the monotonic scale', () => {
    assert.match(extractRuleBody(modalBackdropShellCss, '.modal-overlay'), /z-index:\s*var\(--z-modal\);/);

    const ramsesSrc = readFileSync(
      resolve(process.cwd(), 'src/components/RamsesToolkitModal.ts'),
      'utf8',
    );
    assert.match(ramsesSrc, /\.ramses-backdrop\s*\{[^}]*z-index:\s*var\(--z-modal,\s*200\);/);

    const obsSrc = readFileSync(
      resolve(process.cwd(), 'src/components/ObsOverlayPicker.ts'),
      'utf8',
    );
    assert.match(obsSrc, /\.obs-popover\s*\{[^}]*z-index:\s*var\(--z-modal-top,\s*220\);/);
    assert.match(obsSrc, /\.obs-upload-backdrop\s*\{[^}]*z-index:\s*var\(--z-modal-top,\s*220\);/);

    const ionZoomSrc = readFileSync(
      resolve(process.cwd(), 'src/components/IonZoomModal.ts'),
      'utf8',
    );
    assert.match(
      ionZoomSrc,
      /\.ion-zoom-backdrop\s*\{[^}]*z-index:\s*var\(--z-modal-top,\s*220\);[^}]*backdrop-filter:\s*none;/s,
    );

    const componentsDir = resolve(process.cwd(), 'src/components');
    for (const file of readdirSync(componentsDir)) {
      if (!file.endsWith('.ts')) continue;
      const src = readFileSync(resolve(componentsDir, file), 'utf8');
      for (const match of src.matchAll(/\bz-index:\s*(\d+)\s*;/g)) {
        const value = Number(match[1]);
        assert.ok(
          value < 95,
          `${file} contains hardcoded z-index: ${value}; modals/popovers must use var(--z-menu), var(--z-modal), or var(--z-modal-top)`,
        );
      }
    }
  });

  it('prevents 1024px-1280px split grid clipping in CambClassToolkitModal and VpfitToolkitModal', () => {
    const lightSolid = parseHexRgb(getVarValue(lightThemeBlock, '--bg-surface-solid'));

    const cambSrc = readFileSync(
      resolve(process.cwd(), 'src/components/CambClassToolkitModal.ts'),
      'utf8',
    );
    assert.match(
      cambSrc,
      /\.camb-modal-body\s*\{[^}]*grid-template-columns:\s*310px\s+minmax\(0,\s*1fr\);/,
    );
    assert.match(cambSrc, /\.camb-main\s*\{[^}]*min-width:\s*0;/);
    assert.match(cambSrc, /\.camb-tabs\s*\{[^}]*flex-wrap:\s*wrap;/);
    assert.match(cambSrc, /\.camb-table-wrap\s*\{[^}]*overflow-x:\s*auto;/);
    assert.ok(cambSrc.includes("[data-theme='light'] .camb-canvas-wrap"));
    const cambErrMatch = cambSrc.match(
      /\[data-theme='light'\] \.camb-error\s*\{[^}]*color:\s*(#[0-9a-fA-F]{6});/,
    );
    assert.ok(cambErrMatch, 'Expected hex color on Light Mode .camb-error');
    const cambErrRatio = contrastRatio(parseHexRgb(cambErrMatch[1]), lightSolid);
    assert.ok(
      cambErrRatio >= 4.5,
      `Expected >= 4.5:1 contrast for Light Mode .camb-error, got ${cambErrRatio.toFixed(2)}:1`,
    );

    const vpfitSrc = readFileSync(
      resolve(process.cwd(), 'src/components/VpfitToolkitModal.ts'),
      'utf8',
    );
    assert.match(
      vpfitSrc,
      /\.vpfit-body\s*\{[^}]*grid-template-columns:\s*minmax\(430px,\s*46%\)\s+minmax\(0,\s*1fr\);/,
    );
    assert.match(vpfitSrc, /\.vpfit-left\s*\{[^}]*min-width:\s*0;/);
    assert.match(vpfitSrc, /\.vpfit-right\s*\{[^}]*min-width:\s*0;/);
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) contrast for all Science Lab pills on standard and active/highlighted rows in Dark and Light themes', () => {
    const parseCssColorBg = (
      ruleBody: string,
      rowBg: [number, number, number],
      selector: string,
    ): [number, number, number] => {
      const hexMatch = ruleBody.match(/background:\s*(#[0-9a-fA-F]{6});/);
      if (hexMatch) return parseHexRgb(hexMatch[1]);
      const rgbaMatch = ruleBody.match(
        /background:\s*rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([0-9.]+)\s*\);/,
      );
      assert.ok(rgbaMatch, `Expected hex or rgba() background on ${selector}`);
      return blendRgbaOver(
        [
          Number(rgbaMatch[1]),
          Number(rgbaMatch[2]),
          Number(rgbaMatch[3]),
          Number(rgbaMatch[4]),
        ],
        rowBg,
      );
    };

    const parseRgbaString = (val: string): [number, number, number, number] => {
      const m = val.match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([0-9.]+)\s*\)/);
      assert.ok(m, `Expected rgba() value, got "${val}"`);
      return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    };

    const darkStandardBg: [number, number, number] = [26, 28, 36];
    const lightStandardBg: [number, number, number] = [255, 255, 255];

    const darkRowSurfaces: Array<[string, [number, number, number]]> = [
      ['dark-standard', darkStandardBg],
      ['dark-default-active', blendRgbaOver(parseRgbaString(getVarValue(darkThemeBlock, '--accent-soft')), darkStandardBg)],
      ['dark-sapphire-active', blendRgbaOver([59, 130, 246, 0.16], darkStandardBg)],
      ['dark-solar-active', blendRgbaOver([217, 164, 65, 0.15], darkStandardBg)],
      ['dark-emerald-active', blendRgbaOver([16, 185, 129, 0.16], darkStandardBg)],
      ['dark-amethyst-active', blendRgbaOver([139, 92, 246, 0.18], darkStandardBg)],
      ['dark-graphite-active', blendRgbaOver([212, 212, 216, 0.14], darkStandardBg)],
    ];

    const lightRowSurfaces: Array<[string, [number, number, number]]> = [
      ['light-standard', lightStandardBg],
      ['light-default-active', blendRgbaOver(parseRgbaString(getVarValue(lightThemeBlock, '--accent-soft')), lightStandardBg)],
      ['light-sapphire-active', blendRgbaOver([29, 78, 216, 0.12], lightStandardBg)],
      ['light-solar-active', blendRgbaOver([154, 101, 8, 0.14], lightStandardBg)],
      ['light-emerald-active', blendRgbaOver([4, 120, 87, 0.13], lightStandardBg)],
      ['light-amethyst-active', blendRgbaOver([109, 40, 217, 0.12], lightStandardBg)],
      ['light-graphite-active', blendRgbaOver([39, 39, 42, 0.10], lightStandardBg)],
    ];

    const darkPillSelectors = [
      '.blz-pill-high',
      '.blz-pill-low',
      '.ns-pass',
      '.ns-fail',
      '.xrb-pill-soft',
      '.xrb-pill-hard',
      '.hab-pill-good',
      '.hab-pill-warn',
      '.hab-pill-cold',
      '.grb-pill-long',
      '.grb-pill-short',
      '.pdr-pill-pdr',
      '.pdr-pill-xdr',
      '.swind-pill-good',
      '.swind-pill-warn',
    ];

    for (const sel of darkPillSelectors) {
      const rule = extractRuleBody(allModalCss, sel);
      const fgMatch = rule.match(/color:\s*(#[0-9a-fA-F]{6});/);
      assert.ok(fgMatch, `Expected hex color on ${sel}`);
      const fg = parseHexRgb(fgMatch[1]);
      for (const [surfaceName, rowBg] of darkRowSurfaces) {
        const effectiveBg = parseCssColorBg(rule, rowBg, sel);
        const ratio = contrastRatio(fg, effectiveBg);
        assert.ok(
          ratio >= 4.5,
          `Expected >= 4.5:1 contrast for ${sel} on ${surfaceName}, got ${ratio.toFixed(2)}:1`,
        );
      }
    }

    const lightPillSelectors = darkPillSelectors.map((sel) => `[data-theme='light'] ${sel}`);
    for (const sel of lightPillSelectors) {
      const rule = extractRuleBody(allModalCss, sel);
      const fgMatch = rule.match(/color:\s*(#[0-9a-fA-F]{6});/);
      assert.ok(fgMatch, `Expected hex color on ${sel}`);
      const fg = parseHexRgb(fgMatch[1]);
      for (const [surfaceName, rowBg] of lightRowSurfaces) {
        const effectiveBg = parseCssColorBg(rule, rowBg, sel);
        const ratio = contrastRatio(fg, effectiveBg);
        assert.ok(
          ratio >= 4.5,
          `Expected >= 4.5:1 contrast for ${sel} on ${surfaceName}, got ${ratio.toFixed(2)}:1`,
        );
      }
    }

    const lightThemeModalFiles = [
      'src/components/CosmoEvolutionModal.ts',
      'src/components/ReionizationModal.ts',
      'src/components/StellarEvoModal.ts',
    ];
    for (const relPath of lightThemeModalFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      assert.match(
        src,
        /from\s+['"]\.\.\/utils\/plotTheme['"]/,
        `Expected ${relPath} to import canonical getPlotTheme from ../utils/plotTheme`,
      );
    }

    const plotThemeSrc = readFileSync(resolve(process.cwd(), 'src/utils/plotTheme.ts'), 'utf8');
    const lightBlockMatch = plotThemeSrc.match(/const\s+LIGHT_PLOT_THEME\s*:\s*PlotTheme\s*=\s*\{([\s\S]*?)\};/);
    assert.ok(lightBlockMatch, 'Expected LIGHT_PLOT_THEME block in src/utils/plotTheme.ts');
    const lightBlock = lightBlockMatch[1];

    for (const token of ['emerald', 'amber'] as const) {
      const tokenMatch = lightBlock.match(new RegExp(`${token}:\\s*'(#[0-9a-fA-F]{6})'`));
      assert.ok(tokenMatch, `Expected hex token "${token}" in LIGHT_PLOT_THEME of src/utils/plotTheme.ts`);
      const fg = parseHexRgb(tokenMatch[1]);
      for (const [surfaceName, rowBg] of lightRowSurfaces) {
        const ratio = contrastRatio(fg, rowBg);
        assert.ok(
          ratio >= 4.5,
          `Expected >= 4.5:1 contrast for plotTheme.ts light.${token} (${tokenMatch[1]}) on ${surfaceName}, got ${ratio.toFixed(2)}:1`,
        );
      }
    }
  });

  it('keeps Wave-79B lazy-modal stylesheets modular, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/Hdf5Modal.ts', '../styles/hdf5-modal.css', hdf5ModalCss, '.hdf5-dropzone'],
      ['src/components/IonZoomModal.ts', '../styles/ion-zoom-modal.css', ionZoomModalCss, '.ion-zoom-lsf-picker'],
      ['src/components/ExportModal.ts', '../styles/export-modal.css', exportModalCss, '.export-card [data-export-catalog-csv]'],
      ['src/components/AskChatDrawer.ts', '../styles/ask-chat-drawer.css', askChatDrawerCss, '#ask-chat-drawer'],
      ['src/components/LabsHubModal.ts', '../styles/labs-hub-modal.css', labsHubModalCss, '.labs-hub-window'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }

    // TNG SALSA banner & popover classes were extracted to tng-salsa-banner.css in Wave-106C
    assert.ok(tngSalsaBannerCss.includes('.spectra-salsa-banner {'), 'Expected .spectra-salsa-banner in tng-salsa-banner.css');
    assert.ok(tngSalsaBannerCss.includes('.tng-info-wrap {'), 'Expected .tng-info-wrap in tng-salsa-banner.css');
  });

  it('keeps Wave-82B lazy-modal stylesheets modular, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/ProjectBundleModal.ts', '../styles/project-bundle-modal.css', projectBundleModalCss, '.pb-card'],
      ['src/components/CommandPalette.ts', '../styles/command-palette.css', commandPaletteCss, '.palette-input-wrap'],
      ['src/components/PerfProfilerModal.ts', '../styles/perf-profiler-modal.css', perfProfilerModalCss, '.pp-card'],
      ['src/components/HelpModal.ts', '../styles/help-modal.css', helpModalCss, '.help-card'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }

    // Global modal scrollability rule must retain :not(.palette-backdrop) in lab-modal-scrollability.css
    assert.ok(
      labModalScrollabilityCss.includes('.modal-backdrop:not(.palette-backdrop)'),
      'Expected global .modal-backdrop:not(.palette-backdrop) rule in lab-modal-scrollability.css',
    );
    // Shared .palette-card shell (used by Hdf5Modal, HelpModal update dialog, and CommandPalette)
    // is extracted to palette-card-shell.css and imported directly by all three lazy modals
    assert.ok(
      paletteCardShellCss.includes('.palette-card {'),
      'Expected shared .palette-card shell rule in palette-card-shell.css',
    );
    assert.ok(
      paletteCardShellCss.includes('.modal-backdrop.open .palette-card'),
      'Expected shared .modal-backdrop.open .palette-card animation rule in palette-card-shell.css',
    );
    assert.ok(
      !commandPaletteCss.includes('.palette-card {'),
      'Expected .palette-card not to be duplicated in command-palette.css',
    );
  });

  it('extracts lazy-loaded modal stylesheets out of studio.css and imports them directly in their lazy modals', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const lazyCssModules: Array<{
      component: string;
      stylesheet: string;
      markerSelector: string;
    }> = [
      {
        component: 'src/components/SettingsModal.ts',
        stylesheet: 'settings-modal.css',
        markerSelector: '.settings-modal-backdrop',
      },
      {
        component: 'src/components/RemoteComputeModal.ts',
        stylesheet: 'remote-compute-modal.css',
        markerSelector: '.rcm-backdrop',
      },
      {
        component: 'src/components/NotebookConsoleDrawer.ts',
        stylesheet: 'notebook-console-drawer.css',
        markerSelector: '.nb-drawer',
      },
      {
        component: 'src/components/UniversalImporterModal.ts',
        stylesheet: 'universal-importer-modal.css',
        markerSelector: '.uimp-card',
      },
      {
        component: 'src/components/AgentDashboardModal.ts',
        stylesheet: 'agent-dashboard.css',
        markerSelector: '.agent-ws-backdrop',
      },
      {
        component: 'src/components/TerminalDrawer.ts',
        stylesheet: 'terminal-drawer.css',
        markerSelector: '.terminal-drawer',
      },
      {
        component: 'src/components/Observatory2DInspector.ts',
        stylesheet: 'observatory-2d-inspector.css',
        markerSelector: '.obs2d-drawer',
      },
      {
        component: 'src/components/ArchiveCollectorModal.ts',
        stylesheet: 'archive-collector-modal.css',
        markerSelector: '.arch-backdrop',
      },
      {
        component: 'src/components/VoigtLabModal.ts',
        stylesheet: 'voigt-lab-modal.css',
        markerSelector: '.vl-backdrop',
      },
      {
        component: 'src/components/BayesianAbsorberModal.ts',
        stylesheet: 'bayesian-absorber-modal.css',
        markerSelector: '.ba-backdrop',
      },
      {
        component: 'src/components/ScalingExplorerModal.ts',
        stylesheet: 'scaling-explorer-modal.css',
        markerSelector: '.scaling-explorer-backdrop',
      },
      {
        component: 'src/components/DmHaloLabModal.ts',
        stylesheet: 'dm-halo-lab-modal.css',
        markerSelector: '.dmh-card',
      },
      {
        component: 'src/components/StarforgeGmcModal.ts',
        stylesheet: 'starforge-gmc-modal.css',
        markerSelector: '.sfg-backdrop',
      },
      {
        component: 'src/components/MlPhaseSpaceModal.ts',
        stylesheet: 'ml-phase-space-modal.css',
        markerSelector: '.mlps-backdrop',
      },
      {
        component: 'src/components/ExoplanetSpecModal.ts',
        stylesheet: 'exoplanet-spec-modal.css',
        markerSelector: '.exospec-backdrop',
      },
      {
        component: 'src/components/CosmoEvolutionModal.ts',
        stylesheet: 'cosmo-evolution-modal.css',
        markerSelector: '.cosmo-evo-backdrop',
      },
      {
        component: 'src/components/DustPolarizationModal.ts',
        stylesheet: 'dust-polarization-modal.css',
        markerSelector: '.dustpol-card',
      },
      {
        component: 'src/components/ProtoDiskModal.ts',
        stylesheet: 'proto-disk-modal.css',
        markerSelector: '.pdisk-backdrop',
      },
      {
        component: 'src/components/TransientsModal.ts',
        stylesheet: 'transients-modal.css',
        markerSelector: '.trn-backdrop',
      },
      {
        component: 'src/components/ReionizationModal.ts',
        stylesheet: 'reionization-modal.css',
        markerSelector: '.reion-backdrop',
      },
      {
        component: 'src/components/StellarEvoModal.ts',
        stylesheet: 'stellar-evo-modal.css',
        markerSelector: '.stevo-backdrop',
      },
    ];

    for (const entry of lazyCssModules) {
      const compSrc = readFileSync(resolve(process.cwd(), entry.component), 'utf8');
      const cssSrc = readFileSync(resolve(process.cwd(), 'src/styles', entry.stylesheet), 'utf8');
      assert.ok(
        compSrc.includes(`import '../styles/${entry.stylesheet}';`),
        `${entry.component} must directly import ../styles/${entry.stylesheet}`,
      );
      assert.ok(
        !mainSrc.includes(entry.stylesheet),
        `src/main.ts must not eagerly import lazy stylesheet ${entry.stylesheet}`,
      );
      assert.ok(
        cssSrc.includes(entry.markerSelector),
        `${entry.stylesheet} must contain ${entry.markerSelector}`,
      );
      assert.ok(
        !studioCss.includes(`${entry.markerSelector} {`),
        `studio.css must not duplicate extracted rule ${entry.markerSelector}`,
      );
    }
  });

  it('keeps Wave-95B lazy-modal stylesheets balanced, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/DmHaloLabModal.ts', '../styles/dm-halo-lab-modal.css', dmHaloLabModalCss, '.dmh-card'],
      ['src/components/StarforgeGmcModal.ts', '../styles/starforge-gmc-modal.css', starforgeGmcModalCss, '.sfg-backdrop'],
      ['src/components/MlPhaseSpaceModal.ts', '../styles/ml-phase-space-modal.css', mlPhaseSpaceModalCss, '.mlps-backdrop'],
      ['src/components/ExoplanetSpecModal.ts', '../styles/exoplanet-spec-modal.css', exoplanetSpecModalCss, '.exospec-backdrop'],
      ['src/components/CosmoEvolutionModal.ts', '../styles/cosmo-evolution-modal.css', cosmoEvolutionModalCss, '.cosmo-evo-backdrop'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-97A lazy-modal stylesheets modular, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/XrayBinaryModal.ts', '../styles/xray-binary-modal.css', xrayBinaryModalCss, '.xrb-backdrop'],
      ['src/components/GrbAfterglowModal.ts', '../styles/grb-afterglow-modal.css', grbAfterglowModalCss, '.grb-backdrop'],
      ['src/components/BlazarNeutrinoModal.ts', '../styles/blazar-neutrino-modal.css', blazarNeutrinoModalCss, '.blz-backdrop'],
      ['src/components/PdrAstrochemModal.ts', '../styles/pdr-astrochem-modal.css', pdrAstrochemModalCss, '.pdr-backdrop'],
      ['src/components/HabitabilityEbmModal.ts', '../styles/habitability-ebm-modal.css', habitabilityEbmModalCss, '.hab-backdrop'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-98B lazy-modal stylesheets balanced, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/DustPolarizationModal.ts', '../styles/dust-polarization-modal.css', dustPolarizationModalCss, '.dustpol-card'],
      ['src/components/ProtoDiskModal.ts', '../styles/proto-disk-modal.css', protoDiskModalCss, '.pdisk-backdrop'],
      ['src/components/TransientsModal.ts', '../styles/transients-modal.css', transientsModalCss, '.trn-backdrop'],
      ['src/components/ReionizationModal.ts', '../styles/reionization-modal.css', reionizationModalCss, '.reion-backdrop'],
      ['src/components/StellarEvoModal.ts', '../styles/stellar-evo-modal.css', stellarEvoModalCss, '.stevo-backdrop'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-99A lazy-modal stylesheets modular, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/ChemEvoModal.ts', '../styles/chem-evo-modal.css', chemEvoModalCss, '.ce-backdrop'],
      ['src/components/GwSmbhModal.ts', '../styles/gw-smbh-modal.css', gwSmbhModalCss, '.gw-backdrop'],
      ['src/components/CmbSpectraModal.ts', '../styles/cmb-spectra-modal.css', cmbSpectraModalCss, '.cmb-backdrop'],
      ['src/components/GalacticDynamicsModal.ts', '../styles/galactic-dynamics-modal.css', galacticDynamicsModalCss, '.gal-dyn-card'],
      ['src/components/StellarWindModal.ts', '../styles/stellar-wind-modal.css', stellarWindModalCss, '.swind-card'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-99F lazy-modal stylesheets modular, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/AthenaToolkitModal.ts', '../styles/athena-toolkit-modal.css', athenaToolkitModalCss, '.athena-modal-card'],
      ['src/components/CigaleToolkitModal.ts', '../styles/cigale-toolkit-modal.css', cigaleToolkitModalCss, '.cigale-backdrop'],
      ['src/components/ArepoSublinkToolkitModal.ts', '../styles/arepo-sublink-toolkit-modal.css', arepoSublinkToolkitModalCss, '.arepo-modal-backdrop'],
      ['src/components/RadexToolkitModal.ts', '../styles/radex-toolkit-modal.css', radexToolkitModalCss, '.radex-modal-card'],
      ['src/components/EnzoGrackleToolkitModal.ts', '../styles/enzo-grackle-toolkit-modal.css', enzoGrackleToolkitModalCss, '.enzo-backdrop'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-101B lazy-modal stylesheets modular, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/RadioObservatoryModal.ts', '../styles/radio-observatory-modal.css', radioObservatoryModalCss, '.ro-backdrop'],
      ['src/components/JwstAlmaModal.ts', '../styles/jwst-alma-modal.css', jwstAlmaModalCss, '.ja-backdrop'],
      ['src/components/XrismSzModal.ts', '../styles/xrism-sz-modal.css', xrismSzModalCss, '.xrism-backdrop'],
      ['src/components/AgnSmbhModal.ts', '../styles/agn-smbh-modal.css', agnSmbhModalCss, '.agn-backdrop'],
      ['src/components/NeutronStarModal.ts', '../styles/neutron-star-modal.css', neutronStarModalCss, '.ns-backdrop'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-102E lazy-modal stylesheets modular, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/MockSpsModal.ts', '../styles/mock-sps-modal.css', mockSpsModalCss, '.sps-backdrop'],
      ['src/components/BagpipesToolkitModal.ts', '../styles/mock-sps-modal.css', mockSpsModalCss, '.sps-backdrop'],
      ['src/components/CamelsSuiteModal.ts', '../styles/camels-suite-modal.css', camelsSuiteModalCss, '.camels-card'],
      ['src/components/ProspectorToolkitModal.ts', '../styles/prospector-toolkit-modal.css', prospectorToolkitModalCss, '.prospector-modal-card'],
      ['src/components/LenstronomyToolkitModal.ts', '../styles/lenstronomy-toolkit-modal.css', lenstronomyToolkitModalCss, '.lenstronomy-modal'],
      ['src/components/EmceeDynestyToolkitModal.ts', '../styles/emcee-dynesty-toolkit-modal.css', emceeDynestyToolkitModalCss, '.emcee-dynesty-overlay'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-103E lazy-modal stylesheets modular, imported by their modals, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/MultiMessengerModal.ts', '../styles/multi-messenger-modal.css', multiMessengerModalCss, '.mm-studio-backdrop'],
      ['src/components/MultiSimCompareModal.ts', '../styles/multi-sim-compare-modal.css', multiSimCompareModalCss, '.ms-backdrop'],
      ['src/components/OutflowsLabModal.ts', '../styles/outflows-lab-modal.css', outflowsLabModalCss, '.of-backdrop'],
      ['src/components/MhdTopologyModal.ts', '../styles/mhd-topology-modal.css', mhdTopologyModalCss, '.mhd-backdrop'],
      ['src/components/SubstructureLabModal.ts', '../styles/substructure-lab-modal.css', substructureLabModalCss, '.sub-backdrop'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-104F lazy-component stylesheets modular, imported by their components, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/AnalysisView.ts', '../styles/analysis-view.css', analysisViewCss, '.analysis-toolbar'],
      ['src/components/PerfHud.ts', '../styles/perf-hud.css', perfHudCss, '.perf-hud-fps'],
      ['src/components/ShortcutsModal.ts', '../styles/shortcuts-modal.css', shortcutsModalCss, '#shortcuts-modal .shortcuts-card'],
      ['src/components/RoiBundlePanel.ts', '../styles/roi-bundle-panel.css', roiBundlePanelCss, '#roi-bundle-panel'],
      ['src/components/SpectrumExplainerModal.ts', '../styles/spectrum-explainer-modal.css', spectrumExplainerModalCss, '#spectrum-explainer-modal .explainer-card'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-105B lazy-component stylesheets modular, imported by their modules, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/ExplorerHud.ts', '../styles/explorer-hud.css', explorerHudCss, '.explorer-hud'],
      ['src/components/WorkflowWorkbenchModal.ts', '../styles/workflow-workbench-modal.css', workflowWorkbenchModalCss, '.wf-backdrop'],
      ['src/components/WorkflowStepper.ts', '../styles/workflow-stepper.css', workflowStepperCss, '.wf-stepper'],
      ['src/components/LssBaoModal.ts', '../styles/lss-bao-modal.css', lssBaoModalCss, '.lss-backdrop'],
      ['src/components/CamelsSuiteModal.ts', '../styles/lss-bao-modal.css', lssBaoModalCss, '.lss-backdrop'],
      ['src/lib/handsFreeBridge.ts', '../styles/hands-free-card.css', handsFreeCardCss, '.cgs-hf-card'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
    const camelsSrc = readFileSync(resolve(process.cwd(), 'src/components/CamelsSuiteModal.ts'), 'utf8');
    const lssImportIdx = camelsSrc.indexOf("import '../styles/lss-bao-modal.css';");
    const camelsImportIdx = camelsSrc.indexOf("import '../styles/camels-suite-modal.css';");
    assert.ok(
      lssImportIdx !== -1 && camelsImportIdx !== -1 && lssImportIdx < camelsImportIdx,
      'Expected CamelsSuiteModal.ts to import ../styles/lss-bao-modal.css before ../styles/camels-suite-modal.css so CAMELS overrides win the cascade',
    );
  });

  it('keeps Wave-106C lazy-component stylesheets modular, imported by their components, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/lib/tngSpectraClient.ts', '../styles/tng-salsa-banner.css', tngSalsaBannerCss, '.spectra-salsa-banner'],
      ['src/components/TngApiTab.ts', '../styles/tng-salsa-banner.css', tngSalsaBannerCss, '.tng-info-wrap'],
      ['src/lib/dndOverlay.ts', '../styles/dnd-overlay.css', dndOverlayCss, '.cgs-dnd-overlay'],
      ['src/components/Hdf5Modal.ts', '../styles/local-survey-control.css', localSurveyControlCss, '.local-survey-menu'],
      ['src/components/SettingsModal.ts', '../styles/settings-accent-theme.css', settingsAccentThemeCss, '.settings-accent-grid'],
      ['src/components/LabsHubModal.ts', '../styles/physical-intuition-strip.css', physicalIntuitionStripCss, '.physical-intuition-strip'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace('../styles/', '');
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-105D lazy component & SpectraPane sub-tool stylesheets modular, imported lazily, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/spectra/sightlineFinderTools.ts', '../../styles/sightline-finder-popover.css', sightlineFinderPopoverCss, '.sf-header'],
      ['src/components/spectra/detectabilityRenderer.ts', '../../styles/detectability-strip.css', detectabilityStripCss, '.studio-shell .spectra-root [data-emission-sb-strip]'],
      ['src/components/spectra/velocityStackRenderer.ts', '../../styles/velocity-stack-xcorr.css', velocityStackXcorrCss, '.spectra-xcorr-strip'],
      ['src/components/spectra/caliperExportTools.ts', '../../styles/spectra-caliper-overlay.css', spectraCaliperOverlayCss, '.spectra-caliper-badge'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.split('/').pop()!;
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }

    // Closed sightline-finder popover guard must remain in studio.css so initial render has zero flash
    assert.ok(
      studioCss.includes('.sightline-finder-popover:not(.open)'),
      'Expected .sightline-finder-popover:not(.open) closed-state guard to remain in studio.css',
    );
  });

  it('keeps Wave-107G lazy-overlay & control stylesheets modular, dynamically imported by their modules, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const pairs: Array<[string, string, string, string]> = [
      ['src/components/SpectraPane.ts', '../styles/obs-detectability-controls.css', obsDetectabilityControlsCss, '.spectra-root .obs-controls-strip'],
      ['src/lib/unifiedTooltip.ts', '../styles/unified-tooltip.css', unifiedTooltipCss, '.cgs-tooltip-card'],
      ['src/components/ScaleRail.ts', '../styles/rail-shortcuts-customizer.css', railShortcutsCustomizerCss, '.rail-shortcuts-customizer'],
      ['src/components/SpectraPane.ts', '../styles/spectra-controls-popover.css', spectraControlsPopoverCss, '.spectra-controls-popover'],
      ['src/main.ts', './styles/cgs-toast.css', cgsToastCss, '.cgs-toast'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of pairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import('${cssImport}')`),
        `Expected ${componentRel} to dynamically import '${cssImport}'`,
      );
      const stylesheetName = cssImport.replace(/^\.\.?\/styles\//, '');
      assert.ok(
        !mainSrc.includes(`import './styles/${stylesheetName}'`),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }
  });

  it('keeps Wave-108F lazy overlay, modal-shell, and inspector stylesheets modular, imported lazily, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const staticPairs: Array<[string, string, string, string]> = [
      ['src/components/CommandPalette.ts', '../styles/palette-card-shell.css', paletteCardShellCss, '.palette-card'],
      ['src/components/Hdf5Modal.ts', '../styles/palette-card-shell.css', paletteCardShellCss, '.palette-card'],
      ['src/components/HelpModal.ts', '../styles/palette-card-shell.css', paletteCardShellCss, '.palette-card'],
      ['src/components/ExplorerHud.ts', '../styles/explorer-mode-shell.css', explorerModeShellCss, "[data-ui-mode='explorer'] .top-header"],
      ['src/components/AnalysisView.ts', '../styles/lab-modal-scrollability.css', labModalScrollabilityCss, '.modal-backdrop > .sim-modal-card'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of staticPairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.split('/').pop()!;
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }

    const dynamicPairs: Array<[string, string, string, string]> = [
      ['src/components/TopHeader.ts', '../styles/top-header-menu-dropdown.css', topHeaderMenuDropdownCss, '.menu-dropdown'],
      ['src/components/SpectraPane.ts', '../styles/spectra-inspector-bar.css', spectraInspectorBarCss, '.spectra-inspector-bar'],
      ['src/state/modalManager.ts', '../styles/lab-modal-scrollability.css', labModalScrollabilityCss, '.modal-backdrop > .sim-modal-card'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of dynamicPairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import('${cssImport}')`),
        `Expected ${componentRel} to dynamically import '${cssImport}'`,
      );
      const stylesheetName = cssImport.split('/').pop()!;
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }

    // Minimal closed/hidden FOUC guards must remain in studio.css so initial render has zero flash
    assert.ok(
      studioCss.includes('.menu-dropdown:not(.open)'),
      'Expected .menu-dropdown:not(.open) closed-state guard to remain in studio.css',
    );
    assert.ok(
      studioCss.includes('.spectra-inspector-bar[hidden]'),
      'Expected .spectra-inspector-bar[hidden] hidden-state guard to remain in studio.css',
    );
  });

  it('keeps Wave-109F lazy modal-shell, accent-theme, table-scroll, dock-popover, and glass stylesheets modular, imported lazily, and non-duplicated in studio.css', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const staticPairs: Array<[string, string, string, string]> = [
      ['src/components/SettingsModal.ts', '../styles/accent-themes-optional.css', accentThemesOptionalCss, "[data-theme='dark'][data-accent-theme='solar']:not([data-cvd='true'])"],
      ['src/components/AnalysisView.ts', '../styles/modal-table-scroll-margins.css', modalTableScrollMarginsCss, '.tng-table-wrap'],
      ['src/components/AskChatDrawer.ts', '../styles/modal-table-scroll-margins.css', modalTableScrollMarginsCss, '.tng-table-wrap'],
      ['src/components/IonZoomModal.ts', '../styles/ion-zoom-export-glass.css', ionZoomExportGlassCss, '[data-zoom-copy-latex]'],
      ['src/components/ExportModal.ts', '../styles/ion-zoom-export-glass.css', ionZoomExportGlassCss, '[data-zoom-copy-latex]'],
      ['src/components/PerfHud.ts', '../styles/ion-zoom-export-glass.css', ionZoomExportGlassCss, '[data-zoom-copy-latex]'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of staticPairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import '${cssImport}';`),
        `Expected ${componentRel} to import '${cssImport}'`,
      );
      const stylesheetName = cssImport.split('/').pop()!;
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }

    const dynamicPairs: Array<[string, string, string, string]> = [
      ['src/state/modalManager.ts', '../styles/modal-backdrop-shell.css', modalBackdropShellCss, '.modal-backdrop'],
      ['src/state/modalManager.ts', '../styles/modal-table-scroll-margins.css', modalTableScrollMarginsCss, '.tng-table-wrap'],
      ['src/state/settingsStore.ts', '../styles/accent-themes-optional.css', accentThemesOptionalCss, "[data-theme='dark'][data-accent-theme='solar']:not([data-cvd='true'])"],
      ['src/components/SpectraPane.ts', '../styles/spectra-dock-popover-controls.css', spectraDockPopoverControlsCss, '.field-chip'],
      ['src/components/TopHeader.ts', '../styles/ion-zoom-export-glass.css', ionZoomExportGlassCss, '[data-zoom-copy-latex]'],
    ];

    for (const [componentRel, cssImport, cssText, sentinelSelector] of dynamicPairs) {
      const compSrc = readFileSync(resolve(process.cwd(), componentRel), 'utf8');
      assert.ok(
        compSrc.includes(`import('${cssImport}')`),
        `Expected ${componentRel} to dynamically import '${cssImport}'`,
      );
      const stylesheetName = cssImport.split('/').pop()!;
      assert.ok(
        !mainSrc.includes(stylesheetName),
        `src/main.ts must not eagerly import lazy stylesheet ${stylesheetName}`,
      );
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${cssImport}`);
      assert.ok(
        cssText.includes(sentinelSelector),
        `Expected sentinel selector "${sentinelSelector}" in ${cssImport}`,
      );
      assert.ok(
        !studioCss.includes(`${sentinelSelector} {`),
        `Expected "${sentinelSelector}" to be extracted out of studio.css into ${cssImport}`,
      );
    }

    // Eager display:none guard must remain in studio.css so unstyled modal backdrops never flash even if .open is added before modal-backdrop-shell.css finishes loading
    assert.ok(
      studioCss.includes('.modal-backdrop,\n.modal-overlay,\n.modal-overlay[hidden] {\n  display: none;\n}'),
      'Expected eager .modal-backdrop / .modal-overlay display:none guard to remain in studio.css',
    );
  });
});

interface ParsedCssRule {
  context: string | null;
  selector: string;
  props: Map<string, string>;
}

function parseCssRules(css: string): ParsedCssRule[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: ParsedCssRule[] = [];
  let pos = 0;

  const parseBlock = (endChar: string | null, context: string | null): void => {
    let buf = '';
    while (pos < clean.length) {
      const ch = clean[pos];
      if (endChar && ch === endChar) {
        pos += 1;
        return;
      }
      if (ch === '{') {
        const header = buf.trim();
        buf = '';
        pos += 1;
        if (
          header.startsWith('@media') ||
          header.startsWith('@container') ||
          header.startsWith('@supports')
        ) {
          parseBlock('}', header.replace(/\s+/g, ' '));
        } else if (
          header.startsWith('@keyframes') ||
          header.startsWith('@-webkit-keyframes') ||
          header.startsWith('@font-face')
        ) {
          let depth = 1;
          while (pos < clean.length && depth > 0) {
            if (clean[pos] === '{') depth += 1;
            else if (clean[pos] === '}') depth -= 1;
            pos += 1;
          }
        } else {
          const start = pos;
          let depth = 1;
          while (pos < clean.length && depth > 0) {
            if (clean[pos] === '{') depth += 1;
            else if (clean[pos] === '}') depth -= 1;
            pos += 1;
          }
          const body = clean.slice(start, pos - 1);
          const props = new Map<string, string>();
          for (const decl of body.split(';')) {
            const colonIdx = decl.indexOf(':');
            if (colonIdx === -1) continue;
            const prop = decl.slice(0, colonIdx).trim().toLowerCase();
            const val = decl.slice(colonIdx + 1).trim();
            if (prop) props.set(prop, val);
          }
          for (const rawSel of header.split(',')) {
            const selector = rawSel.replace(/\s+/g, ' ').trim();
            if (selector) {
              out.push({ context, selector, props });
            }
          }
        }
      } else if (ch === ';') {
        buf = '';
        pos += 1;
      } else {
        buf += ch;
        pos += 1;
      }
    }
  };

  parseBlock(null, null);
  return out;
}

function parseMaxConstraint(context: string | null): { kind: string; axis: string; px: number } | null {
  if (!context) return null;
  const m = context.match(/^@(media|container)\s*\(\s*max-(width|height)\s*:\s*(\d+)px\s*\)$/);
  if (!m) return null;
  return { kind: m[1], axis: m[2], px: Number(m[3]) };
}

describe('R22 CSS Audit: caliper deduplication, modal specificity/fallback, cascade ordering, and auto-discovery', () => {
  it('auto-discovers every stylesheet in src/styles/*.css including workspace, glass, and font sheets', () => {
    const required = [
      'fits-workspace-tactile.css',
      'floating-windows.css',
      'fonts.css',
      'glass-icons.css',
      'labs-hub-tactile-calm.css',
      'studio-workspace.css',
      'tactile-workspaces.css',
      'workspace-card-pills-stars.css',
    ];
    for (const name of required) {
      assert.ok(allStylesByName.has(name), `Expected auto-discovered stylesheet ${name}`);
    }
    assert.ok(allStyleFiles.length >= 105, `Expected >= 105 stylesheets, found ${allStyleFiles.length}`);
  });

  it('keeps .spectra-caliper-* rules exclusively in spectra-caliper-overlay.css with Wave-86A tokens, 24px targets, and reduced-motion parity', () => {
    const spectraObsCss = readStyle('spectra-observatory.css');
    assert.doesNotMatch(
      spectraObsCss,
      /\.spectra-caliper-|\.spectra-hover-readout\.caliper-offset/,
      'spectra-observatory.css must not duplicate .spectra-caliper-* rules',
    );
    assert.doesNotMatch(
      studioCss,
      /\.spectra-caliper-|\.spectra-hover-readout\.caliper-offset/,
      'studio.css must not duplicate .spectra-caliper-* rules',
    );
    assert.doesNotMatch(
      spectraCaliperOverlayCss,
      /rgba\(20,\s*18,\s*13,\s*0\.94\)|rgba\(255,\s*253,\s*247,\s*0\.96\)/,
      'spectra-caliper-overlay.css must use Wave-86A theme tokens instead of hardcoded caliper backdrops',
    );

    const badgeBody = extractRuleBody(spectraCaliperOverlayCss, '[data-caliper-readout],\n.spectra-caliper-badge');
    assert.match(badgeBody, /background:\s*var\(--bg-surface\);/);
    assert.match(badgeBody, /border:\s*1px solid var\(--border-subtle\);/);
    assert.match(badgeBody, /color:\s*var\(--accent-text\);/);

    assert.match(
      spectraCaliperOverlayCss,
      /\.spectra-caliper-clear,\s*\[data-caliper-latex\],\s*\.spectra-caliper-latex\s*\{[^}]*min-height:\s*24px;[^}]*min-width:\s*24px;/s,
    );
    assert.match(
      spectraCaliperOverlayCss,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.spectra-caliper-clear,[^}]*\.spectra-caliper-latex/s,
    );
  });

  it('preserves CommandPalette z-index and top alignment regardless of stylesheet load order, and keeps modal backdrops visible while modal-backdrop-shell.css is pending (happy-dom)', () => {
    // 1. Eager fallback when modal-backdrop-shell.css has not resolved or fails
    {
      const win = new Window();
      const styleEl = win.document.createElement('style');
      styleEl.textContent = studioCss;
      win.document.head.appendChild(styleEl);

      const closedBackdrop = win.document.createElement('div');
      closedBackdrop.className = 'modal-backdrop';
      const openBackdrop = win.document.createElement('div');
      openBackdrop.className = 'modal-backdrop open';
      const openOverlay = win.document.createElement('div');
      openOverlay.className = 'modal-overlay open';
      const hiddenOverlay = win.document.createElement('div');
      hiddenOverlay.className = 'modal-overlay open';
      hiddenOverlay.setAttribute('hidden', '');
      win.document.body.append(closedBackdrop, openBackdrop, openOverlay, hiddenOverlay);

      assert.equal(win.getComputedStyle(closedBackdrop).display, 'none');
      assert.equal(win.getComputedStyle(openBackdrop).display, 'flex');
      assert.equal(win.getComputedStyle(openBackdrop).position, 'fixed');
      assert.equal(win.getComputedStyle(openOverlay).display, 'flex');
      assert.equal(win.getComputedStyle(hiddenOverlay).display, 'none');
      void win.close();
    }

    // 2. CommandPalette loaded BEFORE modal-backdrop-shell.css and lab-modal-scrollability.css
    for (const order of [
      [studioCss, commandPaletteCss, modalBackdropShellCss, labModalScrollabilityCss],
      [studioCss, modalBackdropShellCss, labModalScrollabilityCss, commandPaletteCss],
    ]) {
      const win = new Window();
      for (const css of order) {
        const s = win.document.createElement('style');
        s.textContent = css;
        win.document.head.appendChild(s);
      }
      const paletteEl = win.document.createElement('div');
      paletteEl.className = 'modal-backdrop palette-backdrop open';
      win.document.body.appendChild(paletteEl);

      const cs = win.getComputedStyle(paletteEl);
      assert.equal(cs.display, 'flex');
      assert.equal(cs.zIndex, '1600', 'CommandPalette must retain --z-palette (1600) in any CSS chunk order');
      assert.equal(cs.alignItems, 'flex-start', 'CommandPalette must retain align-items: flex-start');
      assert.ok(parseFloat(cs.paddingTop) > 20, `Expected 9vh padding-top (>20px), got ${cs.paddingTop}`);
      void win.close();
    }

    // 3. LabsHub custom scrim is preserved regardless of load order vs modal-backdrop-shell.css
    for (const order of [
      [studioCss, labsHubModalCss, modalBackdropShellCss],
      [studioCss, modalBackdropShellCss, labsHubModalCss],
    ]) {
      const win = new Window();
      for (const css of order) {
        const s = win.document.createElement('style');
        s.textContent = css;
        win.document.head.appendChild(s);
      }
      const hubEl = win.document.createElement('div');
      hubEl.className = 'modal-backdrop labs-hub-backdrop open';
      win.document.body.appendChild(hubEl);
      const cs = win.getComputedStyle(hubEl);
      assert.equal(cs.backdropFilter, 'blur(6px)');
      void win.close();
    }
  });

  it('has zero @media/@container cascade inversions across all 105 stylesheets', () => {
    const violations: string[] = [];

    for (const [fname, css] of allStylesByName.entries()) {
      const rules = parseCssRules(css);
      const seenMax = new Map<string, Array<{ px: number; kind: string; axis: string; ctx: string }>>();

      for (const rule of rules) {
        const maxInfo = parseMaxConstraint(rule.context);
        if (rule.context === null) {
          for (const [prop, val] of rule.props.entries()) {
            if (val.includes('!important')) continue;
            const prev = seenMax.get(`${rule.selector}::${prop}`);
            if (prev && prev.length > 0) {
              violations.push(
                `${fname}: ${prev[0].ctx} ${rule.selector} { ${prop} } overridden by later base rule`,
              );
            }
          }
        } else if (maxInfo) {
          for (const [prop] of rule.props.entries()) {
            const key = `${rule.selector}::${prop}`;
            const list = seenMax.get(key) ?? [];
            for (const prev of list) {
              if (prev.kind === maxInfo.kind && prev.axis === maxInfo.axis && prev.px < maxInfo.px) {
                violations.push(
                  `${fname}: ${prev.ctx} ${rule.selector} { ${prop} } overridden by larger ${rule.context}`,
                );
              }
            }
            list.push({ ...maxInfo, ctx: rule.context });
            seenMax.set(key, list);
          }
        }
      }
    }

    assert.deepEqual(violations, [], `Cascade inversions detected:\n${violations.join('\n')}`);
  });

  it('removes orphaned selectors, fixes stale command-palette.css comment, and prevents unintended cross-file rule duplicates', () => {
    const orphanSelectors = [
      '.spectra-view-toggle',
      '.spectra-context-row',
      '.spectra-context-left .sightline-scrubber',
      '.rail-shortcut-primary',
      '.rail-suite-scroll-btn',
      '.ion-zoom-body',
    ];
    for (const [fname, css] of allStylesByName.entries()) {
      for (const sel of orphanSelectors) {
        assert.ok(!css.includes(sel), `Expected orphaned selector "${sel}" to be removed from ${fname}`);
      }
    }

    assert.ok(
      commandPaletteCss.includes('palette-card-shell.css'),
      'command-palette.css header comment must reference palette-card-shell.css',
    );
    assert.ok(
      !commandPaletteCss.includes('.modal-backdrop.open .palette-card remain in studio.css'),
      'command-palette.css header comment must not claim .palette-card remains in studio.css',
    );

    // Cross-file identical (context, selector, property) duplicate check
    const allowedSharedPairs = new Set([
      'analysis-view.css|modal-table-scroll-margins.css',
      'archive-collector-modal.css|lab-modal-scrollability.css',
      'dm-halo-lab-modal.css|modal-table-scroll-margins.css',
      'floating-windows.css|glass-icons.css',
      'floating-windows.css|home-calm-graphite.css',
      'floating-windows.css|studio.css',
      'floating-windows.css|tactile-workspaces.css',
      'galactic-dynamics-modal.css|modal-table-scroll-margins.css',
      'glass-icons.css|home-calm-graphite.css',
      'glass-icons.css|studio.css',
      'glass-icons.css|tactile-workspaces.css',
      'hdf5-modal.css|modal-table-scroll-margins.css',
      'home-calm-graphite.css|studio.css',
      'home-calm-graphite.css|tactile-workspaces.css',
      'ion-zoom-export-glass.css|ion-zoom-modal.css',
      'ion-zoom-export-glass.css|top-header-menu-dropdown.css',
      'ion-zoom-modal.css|lab-modal-scrollability.css',
      'jwst-alma-modal.css|modal-table-scroll-margins.css',
      'lab-modal-scrollability.css|modal-backdrop-shell.css',
      'labs-hub-modal.css|labs-hub-tactile-calm.css',
      'ml-phase-space-modal.css|modal-table-scroll-margins.css',
      'modal-backdrop-shell.css|studio.css',
      'modal-table-scroll-margins.css|stellar-wind-modal.css',
      'modal-table-scroll-margins.css|studio.css',
      'modal-table-scroll-margins.css|substructure-lab-modal.css',
      'modal-table-scroll-margins.css|universal-importer-modal.css',
      'spectra-observatory.css|studio.css',
      'studio.css|tactile-workspaces.css',
    ]);

    const propOwners = new Map<string, Set<string>>();
    for (const [fname, css] of allStylesByName.entries()) {
      for (const rule of parseCssRules(css)) {
        for (const prop of rule.props.keys()) {
          const key = `${rule.context ?? 'BASE'}::${rule.selector}::${prop}`;
          const files = propOwners.get(key) ?? new Set<string>();
          files.add(fname);
          propOwners.set(key, files);
        }
      }
    }

    const dupViolations: string[] = [];
    for (const [key, files] of propOwners.entries()) {
      if (files.size <= 1) continue;
      const sorted = Array.from(files).sort();
      for (let i = 0; i < sorted.length; i += 1) {
        for (let j = i + 1; j < sorted.length; j += 1) {
          const pair = `${sorted[i]}|${sorted[j]}`;
          if (!allowedSharedPairs.has(pair)) {
            dupViolations.push(`${key} duplicated across ${sorted[i]} and ${sorted[j]}`);
          }
        }
      }
    }

    assert.deepEqual(dupViolations, [], `Unintended cross-file CSS duplicates:\n${dupViolations.join('\n')}`);
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) Light Mode contrast on status/error/hover tokens across modal and drawer stylesheets', () => {
    const lightThemeBlock = extractRuleBody(studioCss, "[data-theme='light']");
    const canvas = parseHexRgb(getVarValue(lightThemeBlock, '--bg-canvas'));
    const lightSolid = parseHexRgb(getVarValue(lightThemeBlock, '--bg-surface-solid'));
    const surface2 = blendRgbaOver([233, 233, 226, 0.94], canvas);

    const checks: Array<{ file: string; selector: string }> = [
      { file: 'bayesian-absorber-modal.css', selector: "[data-theme='light'] .ba-status-pill.is-err" },
      { file: 'bayesian-absorber-modal.css', selector: "[data-theme='light'] .ba-del-btn:hover" },
      { file: 'enzo-grackle-toolkit-modal.css', selector: "[data-theme='light'] .enzo-icon" },
      { file: 'help-modal.css', selector: "[data-theme='light'] .help-cache-feedback.is-error" },
      { file: 'notebook-console-drawer.css', selector: "[data-theme='light'] .nb-btn-danger:hover:not(:disabled)" },
      { file: 'radex-toolkit-modal.css', selector: "[data-theme='light'] .radex-status-line.is-warning" },
      { file: 'voigt-lab-modal.css', selector: "[data-theme='light'] .vl-del-btn:hover" },
    ];

    for (const { file, selector } of checks) {
      const rule = extractRuleBody(readStyle(file), selector);
      const colorMatch = rule.match(/color:\s*(#[0-9a-fA-F]{6});/);
      assert.ok(colorMatch, `Expected explicit hex color in ${file} for ${selector}`);
      const fg = parseHexRgb(colorMatch[1]);
      const ratioSolid = contrastRatio(fg, lightSolid);
      const ratioSurf2 = contrastRatio(fg, surface2);
      assert.ok(
        ratioSolid >= 4.5 && ratioSurf2 >= 4.5,
        `Expected >= 4.5:1 Light Mode contrast for ${file} ${selector} (${colorMatch[1]}), got solid=${ratioSolid.toFixed(2)}:1, surface2=${ratioSurf2.toFixed(2)}:1`,
      );
    }
  });
});
