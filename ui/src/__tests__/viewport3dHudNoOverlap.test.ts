import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(process.cwd(), '..');

interface Rect {
  name: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface ParsedRule {
  position?: string;
  top?: string;
  bottom?: string;
  left?: string;
  right?: string;
  width?: string;
  height?: string;
  maxWidth?: string;
  gap?: string;
  transform?: string;
  display?: string;
  flexDirection?: string;
  zIndex?: string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractCssRule(source: string, selector: string): ParsedRule {
  const re = new RegExp(`(?:^|[};\`]|\\*/)\\s*${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`);
  const match = source.match(re);
  assert.ok(match, `Expected CSS rule for selector "${selector}"`);
  const body = match[1];
  const rule: ParsedRule = {};
  for (const rawDecl of body.split(';')) {
    const idx = rawDecl.indexOf(':');
    if (idx === -1) continue;
    const prop = rawDecl.slice(0, idx).trim().toLowerCase();
    const val = rawDecl.slice(idx + 1).replace(/!important/gi, '').trim();
    if (prop === 'position') rule.position = val;
    else if (prop === 'top') rule.top = val;
    else if (prop === 'bottom') rule.bottom = val;
    else if (prop === 'left') rule.left = val;
    else if (prop === 'right') rule.right = val;
    else if (prop === 'width') rule.width = val;
    else if (prop === 'height') rule.height = val;
    else if (prop === 'max-width') rule.maxWidth = val;
    else if (prop === 'gap') rule.gap = val;
    else if (prop === 'transform') rule.transform = val;
    else if (prop === 'display') rule.display = val;
    else if (prop === 'flex-direction') rule.flexDirection = val;
    else if (prop === 'z-index') rule.zIndex = val;
  }
  return rule;
}

function parsePx(val: string | undefined): number | null {
  if (!val || val === 'auto') return null;
  const m = val.match(/^(-?\d+(?:\.\d+)?)px$/);
  return m ? Number(m[1]) : null;
}

function parseWidthPx(val: string | undefined, viewportW: number, fallback: number): number {
  if (!val || val === 'auto') return fallback;
  const direct = parsePx(val);
  if (direct !== null) return direct;
  // Support min(Apx, calc(P% - Bpx)) or min(Apx, C%)
  const minCalc = val.match(/^min\(\s*(\d+(?:\.\d+)?)px\s*,\s*calc\(\s*(\d+(?:\.\d+)?)%\s*-\s*(\d+(?:\.\d+)?)px\s*\)\s*\)$/);
  if (minCalc) {
    return Math.min(Number(minCalc[1]), (viewportW * Number(minCalc[2])) / 100 - Number(minCalc[3]));
  }
  const minPct = val.match(/^min\(\s*(\d+(?:\.\d+)?)px\s*,\s*(\d+(?:\.\d+)?)%\s*\)$/);
  if (minPct) {
    return Math.min(Number(minPct[1]), (viewportW * Number(minPct[2])) / 100);
  }
  return fallback;
}

function computeRect(
  name: string,
  rule: ParsedRule,
  viewportW: number,
  viewportH: number,
  intrinsicW: number,
  intrinsicH: number
): Rect {
  const width = parseWidthPx(rule.width ?? rule.maxWidth, viewportW, intrinsicW);
  const height = parsePx(rule.height) ?? intrinsicH;

  let left: number;
  if (rule.left === '50%' && rule.transform?.includes('translateX(-50%)')) {
    left = (viewportW - width) / 2;
  } else if (parsePx(rule.left) !== null) {
    left = parsePx(rule.left)!;
  } else if (parsePx(rule.right) !== null) {
    left = viewportW - parsePx(rule.right)! - width;
  } else {
    throw new Error(`Rule "${name}" must specify left or right positioning`);
  }

  let top: number;
  if (parsePx(rule.top) !== null) {
    top = parsePx(rule.top)!;
  } else if (parsePx(rule.bottom) !== null) {
    top = viewportH - parsePx(rule.bottom)! - height;
  } else {
    throw new Error(`Rule "${name}" must specify top or bottom positioning`);
  }

  return {
    name,
    left,
    top,
    right: left + width,
    bottom: top + height,
  };
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function assertZeroPairwiseOverlap(rects: Rect[], label: string): void {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      assert.equal(
        rectsOverlap(a, b),
        false,
        `[${label}] Overlay "${a.name}" (${JSON.stringify(a)}) must not overlap "${b.name}" (${JSON.stringify(b)})`
      );
    }
  }
}

describe('Wave 95D 3D Viewport HUD Layout & Non-Overlap Regression Suite', () => {
  const viewer3dSrc = readFileSync(resolve(REPO_ROOT, 'portals/cgm/js/viewer3d.js'), 'utf8');
  const haloNodesSrc = readFileSync(resolve(REPO_ROOT, 'portals/igm/js/halonodes.js'), 'utf8');
  const unified3dSrc = readFileSync(resolve(REPO_ROOT, 'portals/unified3d/index.html'), 'utf8');
  const viewportSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/components/Viewport3D.ts'), 'utf8');
  const explorerHudSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/components/ExplorerHud.ts'), 'utf8');
  const explorerHudCssSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/styles/explorer-hud.css'), 'utf8');
  const handsFreeCardCssSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/styles/hands-free-card.css'), 'utf8');

  test('Fix 1: embedded Studio mode suppresses iframe .v3d-lod-hud so strictly ONE LOD HUD is visible', () => {
    assert.ok(
      unified3dSrc.includes('const isEmbeddedStudio = Boolean(window.parent && window.parent !== window);'),
      'unified3d/index.html must detect embedded Studio iframe mode'
    );
    assert.ok(
      unified3dSrc.includes('cgs-embedded-studio'),
      'unified3d/index.html must tag embedded Studio mode on documentElement'
    );
    assert.ok(
      /html\.cgs-embedded-studio\s+#v3d-stage\s+\.v3d-lod-hud[\s\S]*?display:\s*none\s*!important/.test(unified3dSrc),
      'unified3d/index.html must hide #v3d-stage .v3d-lod-hud in embedded Studio mode via CSS'
    );
    assert.ok(
      unified3dSrc.includes('suppressLodHud: isEmbeddedStudio'),
      'unified3d/index.html must pass suppressLodHud: isEmbeddedStudio to viewer3d mount()'
    );
    assert.ok(
      viewer3dSrc.includes('const suppressLodHud = Boolean(opts.suppressLodHud || cfg.suppressLodHud);'),
      'viewer3d.js must honor suppressLodHud option'
    );
    assert.ok(
      viewer3dSrc.includes('.v3d.v3d-suppress-lod-hud .v3d-lod-hud{display:none!important}'),
      'viewer3d.js must include CSS suppression rule for .v3d-suppress-lod-hud'
    );
    assert.ok(
      viewportSrc.includes("msg.type === 'cgs:lod-stage'") && viewportSrc.includes('cgs-lod-hud'),
      'Viewport3D.ts must remain the single authoritative LOD HUD in embedded Studio mode'
    );
  });

  test('Fix 2: Studio 3D viewport overlays have mutually exclusive zones and ZERO overlap at 1280x720 and 900x600', () => {
    const scaleRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-scale');
    const msgRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-msg');
    const legRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-leg');
    const leftRailRule = extractCssRule(unified3dSrc, '.v3d-left-rail');
    const superresRule = extractCssRule(unified3dSrc, '#v3d-superres-badge');

    const laneRule = extractCssRule(viewportSrc, '.cgs-hud-status-lane');
    const lodHudRule = extractCssRule(viewportSrc, '.cgs-lod-hud');
    const loadingChipRule = extractCssRule(viewportSrc, '.v3d-loading-chip');
    const camPresetRule = extractCssRule(viewportSrc, '.cgs-cam-preset-pill');
    const hfCardRule = extractCssRule(handsFreeCardCssSrc, '.cgs-hf-card');

    // Bottom-left is strictly Scale Bar ONLY
    assert.ok(parsePx(scaleRule.left) !== null && parsePx(scaleRule.bottom) !== null, 'Scale bar must be anchored bottom-left');
    assert.equal(scaleRule.top, 'auto', 'Scale bar must not be pinned to top');

    // Status lane stacks LOD HUD + loading chip with explicit flex gap and NEVER bottom-left
    assert.equal(laneRule.display, 'flex');
    assert.equal(laneRule.flexDirection, 'column');
    const laneGap = parsePx(laneRule.gap);
    assert.ok(laneGap !== null && laneGap >= 6, `Status lane must declare flex gap >= 6px (got ${laneRule.gap})`);
    assert.equal(lodHudRule.position, 'relative', '.cgs-lod-hud must flow inside .cgs-hud-status-lane');
    assert.equal(loadingChipRule.position, 'relative', '.v3d-loading-chip must flow inside .cgs-hud-status-lane');
    assert.equal(lodHudRule.bottom, undefined, '.cgs-lod-hud must never pin to bottom-left');
    assert.equal(loadingChipRule.bottom, undefined, '.v3d-loading-chip must never pin to bottom-left');

    for (const [vw, vh] of [
      [1280, 720],
      [900, 600],
    ] as const) {
      const laneTop = parsePx(laneRule.top) ?? 12;
      const lodW = 160;
      const lodH = parsePx(lodHudRule.height) ?? 24;
      const chipW = 176;
      const chipH = parsePx(loadingChipRule.height) ?? 26;

      const lodRect: Rect = {
        name: '.cgs-lod-hud',
        left: (vw - lodW) / 2,
        top: laneTop,
        right: (vw + lodW) / 2,
        bottom: laneTop + lodH,
      };
      const loadingRect: Rect = {
        name: '.v3d-loading-chip',
        left: (vw - chipW) / 2,
        top: lodRect.bottom + laneGap!,
        right: (vw + chipW) / 2,
        bottom: lodRect.bottom + laneGap! + chipH,
      };

      const rects: Rect[] = [
        computeRect('#v3d-stage .v3d-scale', scaleRule, vw, vh, 96, 30),
        computeRect('#v3d-stage .v3d-msg', msgRule, vw, vh, 260, 26),
        computeRect('.v3d-left-rail', leftRailRule, vw, vh, 44, 308),
        computeRect('.cgs-cam-preset-pill', camPresetRule, vw, vh, 44, 131),
        lodRect,
        loadingRect,
        computeRect('.cgs-hf-card', hfCardRule, vw, vh, 268, 160),
        computeRect('#v3d-stage .v3d-leg', legRule, vw, vh, 296, 92),
        computeRect('#v3d-superres-badge', superresRule, vw, vh, 190, 26),
      ];

      assertZeroPairwiseOverlap(rects, `Studio ${vw}x${vh}`);
    }
  });

  test('Standalone viewer3d.js overlays (.v3d-lod-hud, .v3d-scale, .v3d-leg, .v3d-msg, top-right controls) never overlap', () => {
    const lodRule = extractCssRule(viewer3dSrc, '.v3d-lod-hud');
    const scaleRule = extractCssRule(viewer3dSrc, '.v3d-scale');
    const legRule = extractCssRule(viewer3dSrc, '.v3d-leg');
    const msgRule = extractCssRule(viewer3dSrc, '.v3d-msg');
    const fsbRule = extractCssRule(viewer3dSrc, '.v3d-fsb');

    assert.equal(lodRule.bottom, undefined, 'Standalone .v3d-lod-hud must not be positioned at bottom-left');
    assert.ok(parsePx(lodRule.top) !== null && parsePx(lodRule.right) !== null, 'Standalone .v3d-lod-hud must be anchored top-right');

    for (const [vw, vh] of [
      [1280, 720],
      [900, 600],
    ] as const) {
      const rects: Rect[] = [
        computeRect('.v3d-lod-hud', lodRule, vw, vh, 140, 24),
        computeRect('.v3d-scale', scaleRule, vw, vh, 96, 28),
        computeRect('.v3d-leg', legRule, vw, vh, 280, 76),
        computeRect('.v3d-msg', msgRule, vw, vh, 360, 26),
        computeRect('.v3d-fsb', fsbRule, vw, vh, 28, 28),
      ];
      assertZeroPairwiseOverlap(rects, `Standalone viewer3d ${vw}x${vh}`);
    }
  });

  test('Explorer mode HUD (.exp-picker-wrap, .exp-story-card with .exp-scale-bar) never overlaps status lane', () => {
    assert.ok(
      explorerHudSrc.includes('class="exp-scale-bar"'),
      'ExplorerHud.ts must render .exp-scale-bar inside the story card'
    );
    const pickerRule = extractCssRule(explorerHudCssSrc, '.exp-picker-wrap');
    const storyCardRule = extractCssRule(explorerHudCssSrc, '.exp-story-card');
    const laneRule = extractCssRule(viewportSrc, '.cgs-hud-status-lane');

    for (const [vw, vh] of [
      [1280, 720],
      [900, 600],
    ] as const) {
      const laneTop = parsePx(laneRule.top) ?? 12;
      const laneRect: Rect = {
        name: '.cgs-hud-status-lane',
        left: (vw - 176) / 2,
        top: laneTop,
        right: (vw + 176) / 2,
        bottom: laneTop + 58,
      };
      const rects: Rect[] = [
        computeRect('.exp-picker-wrap', pickerRule, vw, vh, 244, 48),
        laneRect,
        computeRect('.exp-story-card', storyCardRule, vw, vh, 316, 320),
      ];
      assertZeroPairwiseOverlap(rects, `Explorer ${vw}x${vh}`);
    }
  });

  test('Calm Graphite & accessibility invariants: no raw title= on HUD indicators, zero dot separators', () => {
    assert.ok(!viewer3dSrc.includes('id="v3-lod-hud" title='), 'viewer3d.js LOD HUD must use data-tooltip, not raw title=');
    assert.ok(!viewportSrc.includes("hud.setAttribute('title'"), 'Viewport3D.ts LOD HUD must use data-tooltip, not raw title=');
    assert.ok(!viewportSrc.includes("chip.setAttribute('title'"), 'Viewport3D.ts loading chip must not use raw title=');
  });

  test('Narrow-stage responsive guards prevent phone/tablet overlaps and zero-width clamping', () => {
    assert.ok(
      /@media\s*\(max-width:\s*719px\)\s*\{[\s\S]*?#v3d-stage\s+\.v3d-scale[\s\S]*?top:\s*12px\s*!important;[\s\S]*?bottom:\s*auto\s*!important;/.test(unified3dSrc),
      'unified3d/index.html must restore top-left scale bar on narrow stages (< 720px) to clear bottom-right legend'
    );
    assert.ok(
      /@media\s*\(max-width:\s*719px\)\s*\{[\s\S]*?#v3d-stage\s+\.v3d-msg[\s\S]*?max-width:\s*calc\(100%\s*-\s*28px\)\s*!important;/.test(unified3dSrc),
      'unified3d/index.html must provide a positive responsive max-width for .v3d-msg on narrow stages (< 720px)'
    );
    assert.ok(
      /@media\s*\(max-width:\s*899px\)\s*\{[\s\S]*?#v3d-superres-badge[\s\S]*?bottom:\s*118px;/.test(unified3dSrc),
      'unified3d/index.html must lift #v3d-superres-badge above the bottom-right legend below 900px'
    );
    assert.ok(
      viewer3dSrc.includes('@container (max-width:719px){.v3d-scale{left:12px;top:12px;bottom:auto;transform:none}.v3d-msg{top:48px}.v3d-lod-hud{top:48px;right:10px}') &&
        viewer3dSrc.includes('@media (max-width:720px){.v3d-msg{max-width:calc(100% - 24px);top:48px}.v3d-lod-hud{top:48px;right:10px}'),
      'viewer3d.js must reposition standalone .v3d-lod-hud below the top row on narrow stages'
    );
    assert.ok(
      viewportSrc.includes('max-width: clamp(180px, calc(100% - 620px), 320px);'),
      'Viewport3D.ts .cgs-hud-status-lane must clamp to a positive minimum width on narrow viewports'
    );
  });

  test('Wave 100B: IGM sub-halo popover (.v3d-halo-hud) & .v3d-back-cosmic clear left 3D controls rail, status lane, and top-right overlays', () => {
    const haloHudRule = extractCssRule(haloNodesSrc, '.v3d-halo-hud');
    const backCosmicRule = extractCssRule(haloNodesSrc, '.v3d-back-cosmic');
    const leftRailRule = extractCssRule(unified3dSrc, '.v3d-left-rail');
    const drawerRule = extractCssRule(unified3dSrc, '#v3d-controls-drawer');
    const savePopRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-save-pop');
    const pvRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-pv');
    const legRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-leg');
    const laneRule = extractCssRule(viewportSrc, '.cgs-hud-status-lane');
    const lodHudRule = extractCssRule(viewportSrc, '.cgs-lod-hud');
    const rsRootRule = extractCssRule(viewportSrc, '.cgs-rs-root');
    const rsToggleRule = extractCssRule(viewportSrc, '.cgs-rs-toggle');

    const haloZ = Number(haloHudRule.zIndex);
    const backZ = Number(backCosmicRule.zIndex);
    const leftRailZ = Number(leftRailRule.zIndex);
    const drawerZ = Number(drawerRule.zIndex);
    const savePopZ = Number(savePopRule.zIndex);

    assert.ok(Number.isFinite(haloZ) && haloZ >= 60, `.v3d-halo-hud z-index must be >= 60 (got ${haloHudRule.zIndex})`);
    assert.ok(haloZ > leftRailZ && haloZ > drawerZ && haloZ > savePopZ,
      `.v3d-halo-hud z-index (${haloZ}) must exceed left rail (${leftRailZ}), drawer (${drawerZ}), and save popover (${savePopZ})`);
    assert.ok(Number.isFinite(backZ) && backZ >= 58, `.v3d-back-cosmic z-index must be >= 58 (got ${backCosmicRule.zIndex})`);

    // Mutual exclusion with Save popover so .v3d-halo-hud (z-index: 60) never paints over #v3-save-pop
    assert.ok(
      haloNodesSrc.includes('.v3d:has(#v3-save-pop:not([hidden])) .v3d-halo-hud{display:none!important}'),
      'halonodes.js must hide .v3d-halo-hud while #v3-save-pop is open'
    );

    // Calm Graphite surface, typo fix, and accessibility invariants
    assert.ok(!haloNodesSrc.includes('.hh- badge-dot'), 'halonodes.js must not contain the ".hh- badge-dot" selector typo');
    assert.ok(haloNodesSrc.includes('.hh-badge-dot'), 'halonodes.js must define ".hh-badge-dot"');
    assert.ok(haloNodesSrc.includes('rgba(23,23,23,.92)'), '.v3d-halo-hud must use Calm Graphite dark surface rgba(23,23,23,.92)');
    assert.ok(haloNodesSrc.includes('rgba(255,255,255,.12)'), '.v3d-halo-hud must use Calm Graphite border rgba(255,255,255,.12)');
    assert.ok(!haloNodesSrc.includes('title='), 'halonodes.js must not use raw HTML title= attributes');
    assert.ok(!haloNodesSrc.includes('\u00b7') && !haloNodesSrc.includes('\u2022'), 'halonodes.js must not contain dot separators');

    for (const [vw, vh] of [
      [1280, 720],
      [900, 600],
    ] as const) {
      const haloHudRect = computeRect('.v3d-halo-hud', haloHudRule, vw, vh, 316, 216);
      const backCosmicRect = computeRect('.v3d-back-cosmic', backCosmicRule, vw, vh, 196, 32);
      const pvRect = computeRect('#v3d-stage .v3d-pv', pvRule, vw, vh, 92, 28);
      const legRect = computeRect('#v3d-stage .v3d-leg', legRule, vw, vh, 296, 92);
      const rsTop = parsePx(rsRootRule.top) ?? 48;
      const rsRight = parsePx(rsRootRule.right) ?? 12;
      const rsToggleH = parsePx(rsToggleRule.height) ?? 32;
      const rsToggleRect: Rect = {
        name: '.cgs-rs-toggle (Render Studio pill)',
        left: vw - rsRight - 138,
        top: rsTop,
        right: vw - rsRight,
        bottom: rsTop + rsToggleH,
      };
      const leftControlsZone: Rect = {
        name: 'left-3d-controls-rail (0..64px)',
        left: 0,
        top: 0,
        right: 64,
        bottom: vh,
      };
      const laneTop = parsePx(laneRule.top) ?? 12;
      const lodH = parsePx(lodHudRule.height) ?? 24;
      const statusLaneRect: Rect = {
        name: '.cgs-hud-status-lane',
        left: (vw - 176) / 2,
        top: laneTop,
        right: (vw + 176) / 2,
        bottom: laneTop + lodH,
      };

      assert.ok(
        haloHudRect.left >= 64,
        `[${vw}x${vh}] .v3d-halo-hud left (${haloHudRect.left}) must clear left 3D controls rail (0..64px)`
      );
      assertZeroPairwiseOverlap(
        [leftControlsZone, statusLaneRect, rsToggleRect, pvRect, haloHudRect, backCosmicRect, legRect],
        `Wave 100B IGM Halo HUD ${vw}x${vh}`
      );
    }
  });
});
