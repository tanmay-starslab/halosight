import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const UI_ROOT = process.cwd();
const REPO_ROOT = resolve(UI_ROOT, '..');

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

function readRepo(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

function parseHexColor(hex: string): RGB {
  const clean = hex.replace('#', '').trim();
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got "${hex}"`);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function blendOver(fg: RGB, alpha: number, bg: RGB): RGB {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function relativeLuminance({ r, g, b }: RGB): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: RGB, b: RGB): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

describe('Wave 98C Audit 62A UI/UX Overlap, Contrast, State & Tooltip Regression Suite', () => {
  const unified3dHtml = readRepo('portals/unified3d/index.html');
  const viewport3dSrc = readUi('src/components/Viewport3D.ts');
  const studioCss = readUi('src/styles/studio.css');
  const workflowWorkbenchModalCss = readUi('src/styles/workflow-workbench-modal.css');
  const settingsModalCss = readUi('src/styles/settings-modal.css');
  const spectraObsCss = readUi('src/styles/spectra-observatory.css');
  const obs2dCss = readUi('src/styles/observatory-2d-inspector.css');
  const mainTs = readUi('src/main.ts');
  const fitsWorkspaceSrc = readUi('src/components/FitsWorkspace.ts');
  const obs2dInspectorSrc = readUi('src/components/Observatory2DInspector.ts');

  it('A62-01: offsets #v3d-subset-badge right of .cgs-cam-preset-pill and clamps pill on short viewports', () => {
    const subsetMatch = unified3dHtml.match(/#v3d-subset-badge\s*\{([^}]*)\}/);
    assert.ok(subsetMatch, 'Expected #v3d-subset-badge CSS rule in portals/unified3d/index.html');
    const subsetBody = subsetMatch[1];
    const leftMatch = subsetBody.match(/\bleft:\s*(\d+)px;/);
    assert.ok(leftMatch, 'Expected explicit px left offset on #v3d-subset-badge');
    const subsetLeft = Number(leftMatch[1]);
    // .cgs-cam-preset-pill sits at left: 12px with width: 44px (right edge = 56px)
    assert.ok(
      subsetLeft >= 64,
      `Expected #v3d-subset-badge left >= 64px to clear .cgs-cam-preset-pill (56px), got ${subsetLeft}px`,
    );

    assert.match(
      viewport3dSrc,
      /@media\s*\(max-height:\s*680px\)\s*\{\s*\.cgs-cam-preset-pill\s*\{[^}]*top:\s*clamp\(296px,\s*calc\(100%\s*-\s*172px\),\s*374px\);/,
      'Viewport3D.ts must clamp .cgs-cam-preset-pill vertical placement on short viewports (<= 680px)',
    );
    const shortHeightRe =
      /@media\s*\(max-height:\s*680px\)\s*\{\s*\.viewport-root\s+\.cgs-cam-preset-pill\s*\{[^}]*top:\s*clamp\(296px,\s*calc\(100%\s*-\s*172px\),\s*374px\);/;
    const shortHeightMatch = shortHeightRe.exec(studioCss);
    assert.ok(
      shortHeightMatch,
      'studio.css must clamp .viewport-root .cgs-cam-preset-pill vertical placement on short viewports (<= 680px)',
    );
    const narrowWidthRe =
      /@media\s*\(max-width:\s*1180px\)\s*\{\s*\.viewport-root\s+\.cgs-cam-preset-pill\s*\{/;
    const narrowWidthMatch = narrowWidthRe.exec(studioCss);
    if (narrowWidthMatch) {
      assert.ok(
        shortHeightMatch.index > narrowWidthMatch.index,
        'studio.css @media (max-height: 680px) rule for .cgs-cam-preset-pill must appear after @media (max-width: 1180px) so narrow+short viewports (e.g. 1024x640) are not overridden',
      );
    }
  });

  it('A62-02: hides .cgs-lod-hud and .perf-hud in Explorer Mode', () => {
    assert.match(
      studioCss,
      /\[data-ui-mode='explorer'\]\s+\.cgs-lod-hud[\s\S]*?display:\s*none\s*!important;/,
      'Explorer Mode must hide .cgs-lod-hud to prevent overlap with .exp-picker-wrap',
    );
    assert.match(
      studioCss,
      /\[data-ui-mode='explorer'\]\s+\.perf-hud[\s\S]*?display:\s*none\s*!important;/,
      'Explorer Mode must hide .perf-hud to prevent overlap with .exp-bottom-bar',
    );
  });

  it('A62-03: lifts .perf-hud above .wf-stepper when workflow stepper is visible', () => {
    const perfHudCss = readUi('src/styles/perf-hud.css');
    const liftMatch = perfHudCss.match(
      /body:has\(\.wf-stepper:not\(\[hidden\]\)\)\s+\.perf-hud\s*\{([^}]*)\}/,
    );
    assert.ok(liftMatch, 'Expected body:has(.wf-stepper:not([hidden])) .perf-hud rule in perf-hud.css');
    const bottomMatch = liftMatch[1].match(/\bbottom:\s*(\d+)px;/);
    assert.ok(bottomMatch, 'Expected explicit px bottom offset when .wf-stepper is visible');
    const liftedBottom = Number(bottomMatch[1]);
    // .wf-stepper is at bottom: 38px (~36-40px tall -> top ~78px from bottom)
    assert.ok(
      liftedBottom >= 84,
      `Expected lifted .perf-hud bottom >= 84px to clear .wf-stepper, got ${liftedBottom}px`,
    );
  });

  it('A62-04: activateWorkspace preserves active Spectra sub-tab (Detectability / Analysis)', () => {
    assert.doesNotMatch(
      mainTs,
      /if\s*\(\s*ws\s*===\s*'spectra'\s*\)\s*\{\s*setActiveRightTab\(spectra\.el,\s*'spectra'\);\s*\}/,
      'activateWorkspace must not unconditionally reset right-pane sub-tab to spectra',
    );
    assert.match(
      mainTs,
      /if\s*\(\s*ws\s*===\s*'spectra'\s*&&\s*!spectra\.el\.querySelector\('\[data-view\]\.active'\)\s*\)\s*\{\s*setActiveRightTab\(spectra\.el,\s*'spectra'\);\s*\}/,
      'activateWorkspace must only default to spectra when no [data-view].active sub-tab is active',
    );
  });

  it('A62-05: FitsWorkspace.redrawCanvas uses exact CSS dimensions without 180px/200px distortion clamp and compacts drawers on short viewports', () => {
    assert.doesNotMatch(
      fitsWorkspaceSrc,
      /const\s+cssH\s*=\s*Math\.max\(\s*180\s*,/,
      'FitsWorkspace.redrawCanvas must not clamp cssH to 180px',
    );
    assert.match(
      fitsWorkspaceSrc,
      /const\s+cssW\s*=\s*Math\.max\(\s*1\s*,\s*Math\.floor\(rect\.width\)\s*\);/,
      'FitsWorkspace.redrawCanvas must use Math.max(1, Math.floor(rect.width))',
    );
    assert.match(
      fitsWorkspaceSrc,
      /const\s+cssH\s*=\s*Math\.max\(\s*1\s*,\s*Math\.floor\(rect\.height\)\s*\);/,
      'FitsWorkspace.redrawCanvas must use Math.max(1, Math.floor(rect.height))',
    );
    assert.match(
      fitsWorkspaceSrc,
      /@media\s*\(max-height:\s*680px\)\s*\{\s*\.cgs-fits-body\s*>\s*\.obs2d-pv-panel\.visible\s*\{[^}]*height:\s*112px;/,
      'FitsWorkspace must tighten .obs2d-pv-panel.visible height at max-height: 680px',
    );
    assert.match(
      obs2dCss,
      /@media\s*\(max-height:\s*680px\)\s*\{\s*\.obs2d-drawer\s*\{[^}]*height:\s*92px;/,
      'observatory-2d-inspector.css must tighten .obs2d-drawer height at max-height: 680px',
    );
  });

  it('A62-06: settled .cgs-lod-hud maintains >= 4.5:1 WCAG contrast in dark and light themes', () => {
    const settledMatch = viewport3dSrc.match(
      /\.cgs-lod-hud\[data-settled="true"\]\s*\{([^}]*)\}/,
    );
    assert.ok(settledMatch, 'Expected .cgs-lod-hud[data-settled="true"] CSS rule');
    const opMatch = settledMatch[1].match(/\bopacity:\s*([0-9.]+);/);
    assert.ok(opMatch, 'Expected opacity declaration on settled .cgs-lod-hud');
    const opacity = Number(opMatch[1]);
    assert.ok(opacity >= 0.85, `Expected settled .cgs-lod-hud opacity >= 0.85, got ${opacity}`);

    // Verify WCAG AA contrast for composited text in dark (#05070b) and light (#ecece8) viewports
    const darkFg = blendOver(parseHexColor('#b4b4b4'), opacity, parseHexColor('#05070b'));
    const darkRatio = contrastRatio(darkFg, parseHexColor('#05070b'));
    assert.ok(darkRatio >= 4.5, `Expected dark settled LOD HUD contrast >= 4.5:1, got ${darkRatio.toFixed(2)}:1`);

    const lightFg = blendOver(parseHexColor('#18181b'), opacity, parseHexColor('#ecece8'));
    const lightRatio = contrastRatio(lightFg, parseHexColor('#ecece8'));
    assert.ok(lightRatio >= 4.5, `Expected light settled LOD HUD contrast >= 4.5:1, got ${lightRatio.toFixed(2)}:1`);
  });

  it('A62-07: light-theme .settings-tool-scope.is-hpc achieves >= 4.5:1 contrast on white and card surfaces', () => {
    const hpcMatch = settingsModalCss.match(
      /\[data-theme='light'\]\s+\.settings-tool-scope\.is-hpc\s*\{([^}]*)\}/,
    );
    assert.ok(hpcMatch, 'Expected [data-theme="light"] .settings-tool-scope.is-hpc rule');
    const colorMatch = hpcMatch[1].match(/\bcolor:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(colorMatch, 'Expected hex text color on light-theme .settings-tool-scope.is-hpc');
    const fg = parseHexColor(colorMatch[1]);
    const tint = parseHexColor('#f59e0b');

    for (const surfaceHex of ['#ffffff', '#f4f4f4']) {
      const bg = blendOver(tint, 0.16, parseHexColor(surfaceHex));
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `Expected .settings-tool-scope.is-hpc contrast >= 4.5:1 on ${surfaceHex}, got ${ratio.toFixed(2)}:1`,
      );
    }
  });

  it('A62-08: light-theme .spectra-xcorr-status.is-aligned and .wf-scale-igm achieve >= 4.5:1 contrast', () => {
    const xcorrMatch = studioCss.match(
      /\[data-theme='light'\]\s+\.spectra-xcorr-status\.is-aligned\s*\{([^}]*)\}/,
    );
    assert.ok(xcorrMatch, 'Expected [data-theme="light"] .spectra-xcorr-status.is-aligned rule');
    const xcorrColor = xcorrMatch[1].match(/\bcolor:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(xcorrColor, 'Expected hex color on .spectra-xcorr-status.is-aligned');

    const igmMatch = workflowWorkbenchModalCss.match(/\[data-theme='light'\]\s+\.wf-scale-igm\s*\{([^}]*)\}/);
    assert.ok(igmMatch, 'Expected [data-theme="light"] .wf-scale-igm rule');
    const igmColor = igmMatch[1].match(/\bcolor:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(igmColor, 'Expected hex color on .wf-scale-igm');

    const greenTint = parseHexColor('#15803d');
    for (const [label, hex, alpha] of [
      ['.spectra-xcorr-status.is-aligned', xcorrColor[1], 0.11],
      ['.wf-scale-igm', igmColor[1], 0.1],
    ] as const) {
      const fg = parseHexColor(hex);
      for (const surfaceHex of ['#ffffff', '#f4f4f4']) {
        const bg = blendOver(greenTint, alpha, parseHexColor(surfaceHex));
        const ratio = contrastRatio(fg, bg);
        assert.ok(
          ratio >= 4.5,
          `Expected ${label} contrast >= 4.5:1 on ${surfaceHex}, got ${ratio.toFixed(2)}:1`,
        );
      }
    }
  });

  it('A62-09: .obs-ion-row.is-out does not use low opacity that degrades WCAG contrast', () => {
    const rowMatch = spectraObsCss.match(/\.obs-ion-row\.is-out\s*\{([^}]*)\}/);
    assert.ok(rowMatch, 'Expected .obs-ion-row.is-out rule in spectra-observatory.css');
    assert.doesNotMatch(
      rowMatch[1],
      /\bopacity:\s*0\.[0-8]/,
      '.obs-ion-row.is-out must not use low opacity (< 0.9)',
    );
    assert.match(rowMatch[1], /\bborder-style:\s*dashed;/, '.obs-ion-row.is-out should use dashed border indicator');

    const lightRowMatch = studioCss.match(
      /\[data-theme='light'\]\s+\.spectra-root\s+\.obs-ion-row\.is-out\s*\{([^}]*)\}/,
    );
    assert.ok(lightRowMatch, 'Expected light-theme .spectra-root .obs-ion-row.is-out rule');
    assert.match(lightRowMatch[1], /\bopacity:\s*1;/, 'Light-theme .obs-ion-row.is-out must preserve opacity: 1');
  });

  it('A62-10: zero raw title= or .title = attributes remain in audited 3D/2D/Spectra controls (converted to data-tooltip)', () => {
    const auditedFiles = [
      'src/components/PerfHud.ts',
      'src/components/ExplorerHud.ts',
      'src/components/SplitPane.ts',
      'src/components/MapPanel.ts',
      'src/components/BrushOverlay.ts',
      'src/components/ObsOverlayPicker.ts',
    ];

    for (const relPath of auditedFiles) {
      const src = readUi(relPath);
      const rawTitleLines = src
        .split('\n')
        .map((line, idx) => ({ line, num: idx + 1 }))
        .filter(({ line }) => {
          if (line.includes('data-tip-title=')) return false;
          return /\btitle=/.test(line) || /\.title\s*=/.test(line);
        });
      assert.deepEqual(
        rawTitleLines,
        [],
        `Expected zero raw title= / .title = in ${relPath}, found: ${JSON.stringify(rawTitleLines)}`,
      );
      assert.ok(
        src.includes('data-tooltip'),
        `Expected ${relPath} to use data-tooltip for custom tooltip integration`,
      );
    }
  });

  it('A62-11: Observatory2DInspector exposes pauseBlink/resumeBlink and FitsWorkspace.setActive invokes them', () => {
    assert.match(
      obs2dInspectorSrc,
      /pauseBlink\(\):\s*void\s*\{[\s\S]*?this\.blinkPausedByDeactivation\s*=\s*true;[\s\S]*?this\.blinkCtrl\.stop\(\);[\s\S]*?this\.opts\.onBlinkStep\?\.\(0\);[\s\S]*?this\.syncBlinkUi\(\);/,
      'Observatory2DInspector.pauseBlink() must stop active blinkCtrl, synchronize frame index to 0 via onBlinkStep(0), and sync blink UI',
    );
    assert.match(
      obs2dInspectorSrc,
      /resumeBlink\(\):\s*void\s*\{[\s\S]*?if\s*\(!this\.blinkPausedByDeactivation\)\s*return;[\s\S]*?this\.blinkPausedByDeactivation\s*=\s*false;[\s\S]*?this\.blinkCtrl\.start\(\);/,
      'Observatory2DInspector.resumeBlink() must restart blinkCtrl only when paused by deactivation',
    );
    assert.match(
      fitsWorkspaceSrc,
      /setActive\(next:\s*boolean\):\s*void\s*\{[\s\S]*?this\.inspector\.resumeBlink\(\);[\s\S]*?\}\s*else\s*\{[\s\S]*?this\.inspector\.pauseBlink\(\);/,
      'FitsWorkspace.setActive(true/false) must resume/pause Observatory2DInspector blink timer',
    );
  });
});
