import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ACCENT_THEME_OPTIONS } from '../../state/settingsStore';
import { tactileSound } from '../../utils/tactileSound';

const uiRoot = process.cwd();
const readUi = (rel: string) => readFileSync(resolve(uiRoot, rel), 'utf8');

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got "${hex}"`);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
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

function extractRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm');
  const match = css.match(rx);
  assert.ok(match, `Expected CSS rule for selector "${selector}"`);
  return match[1];
}

function getVarValue(block: string, varName: string): string {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = block.match(new RegExp(`${escaped}\\s*:\\s*([^;]+);`));
  assert.ok(match, `Expected CSS variable "${varName}" to be defined`);
  return match[1].trim();
}

describe('Tactile Elevated Design System & Workbench Shell Revamp', () => {
  const indexHtml = readUi('index.html');
  const studioCss = readUi('src/styles/studio.css');
  const topHeaderSrc = readUi('src/components/TopHeader.ts');
  const scaleRailSrc = readUi('src/components/ScaleRail.ts');
  const statusBarSrc = readUi('src/components/StatusBar.ts');
  const workspaceBarSrc = readUi('src/components/WorkspaceBar.ts');

  it('retains a single top-left sidebar toggle in TopHeader with full ARIA and removes duplicate arrow button from ScaleRail', () => {
    assert.match(topHeaderSrc, /data-action="toggle-rail"/);
    assert.match(topHeaderSrc, /aria-controls="cgs-scale-rail"/);
    assert.match(topHeaderSrc, /aria-expanded="/);
    assert.match(topHeaderSrc, /data-tip-title="Toggle Sidebar"/);
    assert.match(topHeaderSrc, /data-tip-shortcut="⌘B"/);
    assert.match(topHeaderSrc, /SIDEBAR_ICON_SVG/);

    assert.ok(
      !scaleRailSrc.includes('rail-collapse-btn'),
      'Duplicate arrow collapse button class must be removed from ScaleRail.ts',
    );
    assert.ok(
      !scaleRailSrc.includes('data-action="collapse"'),
      'Duplicate data-action="collapse" button must be removed from ScaleRail.ts',
    );
    assert.ok(
      !scaleRailSrc.includes("iconSvg('chevron-left'"),
      'Duplicate chevron-left icon must be removed from ScaleRail.ts',
    );
  });

  it('declutters TopHeader by moving redundant theme and settings icon buttons to the bottom-left activity rail', () => {
    const rightStart = topHeaderSrc.indexOf('<div class="header-right">');
    const rightEnd = topHeaderSrc.indexOf('`;', rightStart);
    const headerRight = topHeaderSrc.slice(rightStart, rightEnd);
    assert.ok(
      !headerRight.includes('data-action="toggle-theme"'),
      'Redundant top-right theme button should live on bottom-left activity rail',
    );
    assert.ok(
      !headerRight.includes('data-action="open-settings"'),
      'Redundant top-right settings button should live on bottom-left activity rail',
    );
  });

  it('structures ScaleRail as a full-height left activity rail with top activities and bottom-pinned utilities', () => {
    assert.match(scaleRailSrc, /class="rail-activity-strip"/);
    assert.match(scaleRailSrc, /class="rail-activity-top"/);
    assert.match(scaleRailSrc, /class="rail-activity-bottom"/);

    for (const activity of ['explore', 'render3d', 'layers', 'favorites', 'shortcuts']) {
      assert.ok(
        scaleRailSrc.includes(`data-activity="${activity}"`),
        `Missing top activity button "${activity}" in ScaleRail.ts`,
      );
    }

    for (const util of [
      'command-palette',
      'keyboard-shortcuts',
      'toggle-sound',
      'toggle-theme',
      'open-help',
      'open-settings',
    ]) {
      assert.ok(
        scaleRailSrc.includes(`data-rail-util="${util}"`),
        `Missing bottom-pinned utility button "${util}" in ScaleRail.ts`,
      );
    }

    assert.match(
      studioCss,
      /\.rail-activity-bottom\s*\{[^}]*margin-top:\s*auto;/s,
      'Bottom utility group must be pinned to bottom with margin-top: auto',
    );
    assert.match(
      studioCss,
      /\.rail-activity-btn\.active::before\s*\{/,
      'Active activity rail icon must have a left-edge pill indicator',
    );
    assert.ok(
      !/(?<![A-Za-z0-9_-])title\s*=/.test(scaleRailSrc),
      'ScaleRail.ts must not use raw native title= attributes alongside custom tooltips',
    );
  });

  it('dynamically adapts StatusBar across 3D View, 2D Maps, Spectra, and Studio tabs with wired icon actions', () => {
    // 3D View (cgm)
    assert.match(statusBarSrc, /if \(ws === 'cgm'\)/);
    assert.match(statusBarSrc, /data-slot="gpu-fps"/);
    // Orbit and Snapshot live on the 3D stage (orbit pill, Save menu); the status bar does not copy them
    assert.doesNotMatch(statusBarSrc, /data-sb-cmd="toggle-orbit"/);
    assert.match(statusBarSrc, /data-sb-cmd="toggle-virial"/);
    assert.doesNotMatch(statusBarSrc, /data-sb-cmd="save-snapshot"/);

    // 2D Maps (fits)
    assert.match(statusBarSrc, /if \(ws === 'fits'\)/);
    assert.match(statusBarSrc, /data-sb-cmd="cycle-axis"/);
    assert.match(statusBarSrc, /data-slot="map-field"/);
    assert.match(statusBarSrc, /data-sb-cmd="toggle-live-sync"/);
    assert.match(statusBarSrc, /data-sb-cmd="toggle-pv-slit"/);
    assert.match(statusBarSrc, /data-sb-cmd="export-fits"/);
    assert.match(statusBarSrc, /data-sb-cmd="export-map-png"/);

    // Spectra (spectra)
    assert.match(statusBarSrc, /if \(ws === 'spectra'\)/);
    assert.match(statusBarSrc, /data-slot="spectra-ion"/);
    assert.match(statusBarSrc, /data-slot="spectra-lsf"/);
    assert.match(statusBarSrc, /data-sb-cmd="toggle-spectra-frame"/);
    assert.match(statusBarSrc, /data-sb-cmd="open-voigt-lab"/);
    assert.match(statusBarSrc, /data-sb-cmd="export-spectra-csv"/);

    // Studio (studio)
    assert.match(statusBarSrc, /data-slot="studio-labs"/);
    assert.match(statusBarSrc, /data-slot="studio-toolkits"/);
    assert.match(statusBarSrc, /data-sb-cmd="open-palette"/);
    assert.match(statusBarSrc, /data-sb-cmd="open-macro-recorder"/);

    // Sound lives in the activity bar only; Activity drawer stays in the status bar
    assert.doesNotMatch(statusBarSrc, /data-action="toggle-tactile-sound"/);
    assert.match(statusBarSrc, /data-action="toggle-bg-activity"/);

    // Zero native title attributes & zero dot separators
    assert.ok(
      !/(?<![A-Za-z0-9_-])title\s*=/.test(statusBarSrc),
      'StatusBar must never use native title=',
    );
    assert.ok(!/[\u00b7\u2022]/.test(statusBarSrc), 'StatusBar must contain zero dot separators');
  });

  it('self-hosts Plus Jakarta Sans + JetBrains Mono and defines tactile tokens, sliding tab indicator, and reduced-motion rules', () => {
    // No request to Google on launch (privacy, offline first paint): the faces ship as woff2 next to the UI.
    assert.doesNotMatch(indexHtml, /fonts\.(googleapis|gstatic)\.com/);
    const fontsCss = readUi('src/styles/fonts.css');
    assert.match(readUi('src/main.ts'), /^import '\.\/styles\/fonts\.css';/m);
    assert.doesNotMatch(fontsCss, /https?:\/\//);
    for (const family of ['Plus Jakarta Sans', 'JetBrains Mono']) {
      assert.match(fontsCss, new RegExp(`font-family: '${family}';`));
    }
    const fontUrls = [...fontsCss.matchAll(/url\('\.\.\/assets\/fonts\/([\w-]+\.woff2)'\)/g)].map((m) => m[1]);
    assert.ok(fontUrls.length >= 4, 'fonts.css references the self-hosted woff2 files');
    for (const file of fontUrls) {
      const head = readFileSync(resolve(uiRoot, 'src/assets/fonts', file), 'utf8').slice(0, 4);
      assert.equal(head, 'wOF2', `${file} is a woff2 file`);
    }
    assert.match(readUi('src/assets/fonts/OFL.txt'), /Plus Jakarta Sans Project Authors[\s\S]*SIL OPEN FONT LICENSE/);
    assert.match(readUi('src/assets/fonts/OFL.txt'), /JetBrains Mono Project Authors/);

    const darkBlock = extractRuleBody(studioCss, ":root,\n[data-theme='dark']");
    const lightBlock = extractRuleBody(studioCss, "[data-theme='light']");

    assert.match(getVarValue(darkBlock, '--font-sans'), /Plus Jakarta Sans/);
    assert.match(getVarValue(darkBlock, '--font-mono'), /JetBrains Mono/);
    for (const token of [
      '--radius-card',
      '--shadow-card',
      '--specular-top',
      '--ease-spring',
      '--accent-crimson',
    ]) {
      assert.ok(getVarValue(darkBlock, token).length > 0, `Dark theme missing ${token}`);
      assert.ok(getVarValue(lightBlock, token).length > 0, `Light theme missing ${token}`);
    }

    assert.match(workspaceBarSrc, /cgs-ws-tab-indicator/);
    assert.match(workspaceBarSrc, /cubic-bezier\(0\.22, 1, 0\.36, 1\)/);
    assert.match(workspaceBarSrc, /prefers-reduced-motion: reduce/);
  });

  it('provides tactileSound off by default and supports toggling and subscriptions safely in headless environments', () => {
    const initial = tactileSound.isEnabled();
    assert.equal(initial, false, 'tactileSound must be off by default');

    const observed: boolean[] = [];
    const unsub = tactileSound.subscribe((enabled) => observed.push(enabled));
    try {
      assert.equal(tactileSound.toggle(), true);
      assert.equal(tactileSound.isEnabled(), true);
      tactileSound.playClick();
      tactileSound.playTab();
      assert.equal(tactileSound.toggle(), false);
      assert.equal(tactileSound.isEnabled(), false);
      assert.deepEqual(observed, [true, false]);
    } finally {
      unsub();
      tactileSound.setEnabled(false);
    }
  });

  it('enforces WCAG 2.2 AA (>= 4.5:1) contrast for Crimson Coral and core accent text in both Dark and Light themes', () => {
    const darkBlock = extractRuleBody(studioCss, ":root,\n[data-theme='dark']");
    const lightBlock = extractRuleBody(studioCss, "[data-theme='light']");

    const darkSolid = parseHexRgb(getVarValue(darkBlock, '--bg-surface-solid'));
    const lightSolid = parseHexRgb(getVarValue(lightBlock, '--bg-surface-solid'));
    const lightCanvas = parseHexRgb(getVarValue(lightBlock, '--bg-canvas'));

    const crimson = ACCENT_THEME_OPTIONS.find((opt) => opt.id === 'crimson');
    assert.ok(crimson, 'Expected Crimson Coral accent option in ACCENT_THEME_OPTIONS');

    const darkRatio = contrastRatio(parseHexRgb(crimson.dark.accentText), darkSolid);
    assert.ok(
      darkRatio >= 4.5,
      `Expected Dark Crimson Coral accentText >= 4.5:1 on --bg-surface-solid, got ${darkRatio.toFixed(2)}:1`,
    );

    const lightRatioSolid = contrastRatio(parseHexRgb(crimson.light.accentText), lightSolid);
    const lightRatioCanvas = contrastRatio(parseHexRgb(crimson.light.accentText), lightCanvas);
    assert.ok(
      lightRatioSolid >= 4.5 && lightRatioCanvas >= 4.5,
      `Expected Light Crimson Coral accentText >= 4.5:1, got solid=${lightRatioSolid.toFixed(2)}:1 canvas=${lightRatioCanvas.toFixed(2)}:1`,
    );
  });

  it('wires StatusBar 2D map state, spectra velocityFrame, ref-counted telemetry, and a Tauri CSP without Google font hosts', () => {
    const mainSrc = readUi('src/main.ts');
    const fitsSrc = readUi('src/components/FitsWorkspace.ts');
    const viewportSrc = readUi('src/components/Viewport3D.ts');
    const tauriConf = readFileSync(resolve(uiRoot, '..', 'src-tauri', 'tauri.conf.json'), 'utf8');

    // P1: 2D status state driven from FitsWorkspace snapshot & PV slit toggles cleanly
    assert.match(fitsSrc, /getStatusSnapshot\(\)/);
    assert.match(fitsSrc, /togglePvSlit\(\)/);
    assert.match(mainSrc, /onStatusChange:\s*\(mapState\)\s*=>\s*statusBar\.setMap2DState\(mapState\)/);
    assert.match(mainSrc, /statusBar\.setMap2DState\((?:fitsWorkspace|fw)\.getStatusSnapshot\(\)\)/);
    assert.match(mainSrc, /onTogglePvSlit:\s*\(\)\s*=>\s*fitsWorkspaceRef\?\.togglePvSlit\(\)/);

    // P1: Spectra frame toggles real settingsStore.velocityFrame (no dead DOM selector)
    assert.match(mainSrc, /settingsStore\.update\(\{\s*velocityFrame:/);
    assert.ok(
      !mainSrc.includes('[data-spectra-frame]'),
      'Dead [data-spectra-frame] selector must not be used in main.ts',
    );
    assert.match(statusBarSrc, /settingsStore\.subscribe/);

    // P2: Ref-counted telemetry subscription keeps StatusBar FPS live across Perf HUD toggle
    assert.match(viewportSrc, /telemetryConsumerKeys/);
    assert.match(mainSrc, /viewport\.setTelemetrySubscribed\(true,\s*'status-bar'\)/);
    assert.match(mainSrc, /viewport\.setTelemetrySubscribed\(visible,\s*'perf-hud'\)/);

    // Desktop CSP no longer admits Google Fonts: the faces are self-hosted (src/styles/fonts.css)
    assert.doesNotMatch(tauriConf, /fonts\.(googleapis|gstatic)\.com/);
  });
});
