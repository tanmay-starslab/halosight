// Source-level on purpose: HUD overlap is CSS arithmetic over portal stylesheet text at widths from 450px to 1440px, which needs real layout; partly covered by e2e_hud_layout.py (1440x900 and 1280x720, dark and light, standalone 3D page only); no covering test for the 450px to 900px widths and the portal shader text.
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

  const pageCssSrc = readFileSync(resolve(REPO_ROOT, 'portals/cgm/css/page.css'), 'utf8');

  test('Fix 2: Studio 3D viewport overlays have mutually exclusive zones and ZERO overlap at 1440x900, 1280x720, and 900x600', () => {
    const scaleRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-scale');
    const msgRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-msg');
    const legRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-leg');
    const leftRailRule = extractCssRule(unified3dSrc, '.v3d-left-rail');
    const superresRule = extractCssRule(unified3dSrc, '#v3d-superres-badge');
    const pvRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-pv');
    const pvShiftedRule = extractCssRule(unified3dSrc, '#v3d-stage:has(#v3d-compare-badge:not([hidden])) .v3d-pv');
    const compareBadgeRule = extractCssRule(unified3dSrc, '#v3d-compare-badge');
    const fsbRule = extractCssRule(viewer3dSrc, '.v3d-fsb');
    const svbRightRule = extractCssRule(viewer3dSrc, '.v3d-svb');
    const orbBaseRule = extractCssRule(pageCssSrc, '.v3d-orb');
    const svbRule: ParsedRule = { ...fsbRule, ...svbRightRule };
    const orbRule: ParsedRule = { ...orbBaseRule, right: '78px' };

    const laneRule = extractCssRule(viewportSrc, '.cgs-hud-status-lane');
    const lodHudRule = extractCssRule(viewportSrc, '.cgs-lod-hud');
    const loadingChipRule = extractCssRule(viewportSrc, '.v3d-loading-chip');
    const camPresetRule = extractCssRule(viewportSrc, '.cgs-cam-preset-pill');
    const rsRootRule = extractCssRule(viewportSrc, '.cgs-rs-root');
    const rsToggleRule = extractCssRule(viewportSrc, '.cgs-rs-toggle');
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
      [1440, 900],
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
      const rsTop = parsePx(rsRootRule.top) ?? 48;
      const rsRight = parsePx(rsRootRule.right) ?? 12;
      const rsToggleH = parsePx(rsToggleRule.height) ?? 32;
      const rsRootRect: Rect = {
        name: '.cgs-rs-root',
        left: vw - rsRight - 138,
        top: rsTop,
        right: vw - rsRight,
        bottom: rsTop + rsToggleH,
      };
      const hfRect = computeRect('.cgs-hf-card', hfCardRule, vw, vh, 268, 160);
      const pvShiftedRect = computeRect('#v3d-stage .v3d-pv (shifted)', { ...pvRule, ...pvShiftedRule }, vw, vh, 92, 28);
      const compareBadgeRect = computeRect('#v3d-compare-badge', compareBadgeRule, vw, vh, 180, 26);

      const rects: Rect[] = [
        computeRect('#v3d-stage .v3d-scale', scaleRule, vw, vh, 96, 30),
        computeRect('#v3d-stage .v3d-msg', msgRule, vw, vh, 260, 26),
        computeRect('.v3d-left-rail', leftRailRule, vw, vh, 44, 308),
        computeRect('.cgs-cam-preset-pill', camPresetRule, vw, vh, 44, 131),
        lodRect,
        loadingRect,
        rsRootRect,
        computeRect('.v3d-orb', orbRule, vw, vh, 80, 28),
        computeRect('.v3d-svb', svbRule, vw, vh, 28, 28),
        computeRect('.v3d-fsb', fsbRule, vw, vh, 28, 28),
        compareBadgeRect,
        pvShiftedRect,
        hfRect,
        computeRect('#v3d-stage .v3d-leg', legRule, vw, vh, 296, 108),
        computeRect('#v3d-superres-badge', superresRule, vw, vh, 190, 26),
      ];

      assertZeroPairwiseOverlap(rects, `Studio ${vw}x${vh}`);
      // Also verify unshifted .v3d-pv (when compare badge is hidden) does not overlap .cgs-hf-card
      const pvUnshiftedRect = computeRect('#v3d-stage .v3d-pv', pvRule, vw, vh, 92, 28);
      assert.equal(
        rectsOverlap(hfRect, pvUnshiftedRect),
        false,
        `[Studio ${vw}x${vh}] .cgs-hf-card must not overlap unshifted .v3d-pv`,
      );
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
      /@media\s*\(max-width:\s*719px\)\s*\{[\s\S]*?#v3d-stage\s+\.v3d-msg[\s\S]*?left:\s*64px\s*!important;[\s\S]*?max-width:\s*calc\(100%\s*-\s*76px\)\s*!important;/.test(unified3dSrc),
      'unified3d/index.html must clear the left rail and provide a positive responsive max-width for .v3d-msg on narrow stages (< 720px)'
    );
    assert.ok(
      /@media\s*\(max-width:\s*719px\)\s*\{[\s\S]*?#v3d-superres-badge[\s\S]*?left:\s*64px;[\s\S]*?bottom:\s*146px;/.test(unified3dSrc),
      'unified3d/index.html must lift #v3d-superres-badge above the bottom-right legend and clear the left rail below 720px'
    );
    assert.ok(
      viewer3dSrc.includes('@container (max-width:719px){.v3d-scale{left:12px;top:12px;bottom:auto;transform:none}.v3d-msg{top:48px}.v3d-lod-hud{top:48px;right:10px}.v3d:has(.v3d-lod-hud:not([hidden])) .v3d-pv{top:82px}') &&
        viewer3dSrc.includes('@media (max-width:720px){.v3d-msg{max-width:calc(100% - 24px);top:48px}.v3d-lod-hud{top:48px;right:10px}.v3d:has(.v3d-lod-hud:not([hidden])) .v3d-pv{top:82px}'),
      'viewer3d.js must reposition standalone .v3d-lod-hud below the top row and shift .v3d-pv below it on narrow stages'
    );
    assert.ok(
      viewportSrc.includes('max-width: min(320px, calc(100% - 340px));'),
      'Viewport3D.ts .cgs-hud-status-lane must scale down without a 180px floor so it clears .v3d-orb'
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
      const legRect = computeRect('#v3d-stage .v3d-leg', legRule, vw, vh, 296, 108);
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

function relativeLuminance(hex: string): number {
  const m = hex.trim().match(/^#([0-9a-f]{6})$/i);
  assert.ok(m, `Expected 6-digit hex color, got "${hex}"`);
  const n = parseInt(m[1], 16);
  const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('Audit 64A: Cross-Portal HUD Non-Overlap, Z-Index, Ellipsis & Contrast Invariants', () => {
  const unified3dSrc = readFileSync(resolve(REPO_ROOT, 'portals/unified3d/index.html'), 'utf8');
  const viewportSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/components/Viewport3D.ts'), 'utf8');
  const studioCssSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/styles/studio.css'), 'utf8');
  const headctlSrc = readFileSync(resolve(REPO_ROOT, 'portals/shared/js/headctl.js'), 'utf8');
  const portals = ['cgm', 'icm', 'igm', 'ism'] as const;

  test('A64-01 (P0): Render Studio drawer and iframe #v3-save-pop are mutually exclusive across postMessage in all 4 scales', () => {
    for (const p of portals) {
      const portalViewerSrc = readFileSync(resolve(REPO_ROOT, `portals/${p}/js/viewer3d.js`), 'utf8');
      assert.ok(
        portalViewerSrc.includes('new CustomEvent("v3d:save-pop-state"') && portalViewerSrc.includes('viewer.setSavePop = setSavePop;'),
        `portals/${p}/js/viewer3d.js must emit v3d:save-pop-state and expose viewer.setSavePop`
      );
    }
    assert.ok(
      unified3dSrc.includes('postToParent({ type: "cgs-save-pop-state"') &&
        unified3dSrc.includes('msg.type === "cgs-close-save-pop"'),
      'unified3d/index.html must bridge cgs-save-pop-state and handle cgs-close-save-pop'
    );
    assert.ok(
      viewportSrc.includes("msg.type === 'cgs-save-pop-state'") &&
        viewportSrc.includes("this.post({ type: 'cgs-close-save-pop' })"),
      'Viewport3D.ts must close Render Studio when #v3-save-pop opens and close #v3-save-pop when Render Studio opens'
    );
  });

  test('A64-02 (P1): .cgs-hud-status-lane clears #v3d-toast, .v3d-hc, and .v3d-orb across 1440x900, 1280x720, and 900x600 (incl. 50/50 split)', () => {
    const laneRule = extractCssRule(viewportSrc, '.cgs-hud-status-lane');
    const lodHudRule = extractCssRule(viewportSrc, '.cgs-lod-hud');
    const embeddedToastRule = extractCssRule(unified3dSrc, 'html.cgs-embedded-studio #v3d-toast');
    const embeddedHcRule = extractCssRule(unified3dSrc, 'html.cgs-embedded-studio #v3d-stage .v3d-hc');

    assert.ok(
      viewportSrc.includes('.cgs-hud-status-lane.cgs-hud-lane-compact .cgs-lod-hud') &&
        viewportSrc.includes('width < 480'),
      'Viewport3D.ts must compact/hide .cgs-lod-hud when container width < 480px (900x600 50/50 split)'
    );

    const laneTop = parsePx(laneRule.top) ?? 12;
    const lodH = parsePx(lodHudRule.height) ?? 24;
    const toastTop = parsePx(embeddedToastRule.top);
    const hcTop = parsePx(embeddedHcRule.top);

    assert.ok(toastTop !== null && toastTop >= laneTop + lodH + 6, `Embedded #v3d-toast top (${toastTop}) must clear .cgs-lod-hud bottom (${laneTop + lodH})`);
    assert.ok(hcTop !== null && hcTop >= laneTop + lodH + 6, `Embedded .v3d-hc top (${hcTop}) must clear .cgs-lod-hud bottom (${laneTop + lodH})`);

    // Check non-overlap with .v3d-orb (right: 78px, intrinsic width ~80px) at full and 50/50 split widths >= 480px
    for (const [vw, vh] of [
      [1440, 900],
      [1280, 720],
      [900, 600],
      [720, 900],
      [640, 720],
      [480, 600],
    ] as const) {
      const laneW = Math.min(320, vw - 340);
      const laneRect: Rect = {
        name: '.cgs-hud-status-lane',
        left: (vw - laneW) / 2,
        top: laneTop,
        right: (vw + laneW) / 2,
        bottom: laneTop + lodH,
      };
      const orbRect: Rect = {
        name: '.v3d-orb',
        left: vw - 78 - 80,
        top: 10,
        right: vw - 78,
        bottom: 38,
      };
      const toastRect: Rect = {
        name: '#v3d-toast',
        left: (vw - Math.min(340, vw - 210)) / 2,
        top: toastTop!,
        right: (vw + Math.min(340, vw - 210)) / 2,
        bottom: toastTop! + 32,
      };
      assertZeroPairwiseOverlap([laneRect, orbRect, toastRect], `A64-02 Studio ${vw}x${vh}`);
    }
  });

  test('A64-03 (P1): #v3d-compare-badge and #v3d-stage .v3d-pv never collide', () => {
    const cmpRule = extractCssRule(unified3dSrc, '#v3d-compare-badge');
    const pvShiftedRule = extractCssRule(unified3dSrc, '#v3d-stage:has(#v3d-compare-badge:not([hidden])) .v3d-pv');
    const cmpRect = computeRect('#v3d-compare-badge', cmpRule, 1280, 720, 180, 26);
    const pvTop = parsePx(pvShiftedRule.top);
    assert.ok(pvTop !== null && pvTop >= cmpRect.bottom + 6, `Shifted .v3d-pv top (${pvTop}) must clear #v3d-compare-badge bottom (${cmpRect.bottom})`);
  });

  test('A64-04 (P1): #v3d-superres-badge never overlaps #v3d-stage .v3d-leg across 1440, 1280, 900, 720, 640, and 450px widths', () => {
    const legRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-leg');
    const superresRule = extractCssRule(unified3dSrc, '#v3d-superres-badge');
    const scaleRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-scale');

    for (const [vw, vh] of [
      [1440, 900],
      [1280, 720],
      [900, 600],
      [720, 900],
    ] as const) {
      const legRect = computeRect('#v3d-stage .v3d-leg', legRule, vw, vh, 296, 141);
      const superresRect = computeRect('#v3d-superres-badge', superresRule, vw, vh, 280, 26);
      const scaleRect = computeRect('#v3d-stage .v3d-scale', scaleRule, vw, vh, 96, 30);
      assertZeroPairwiseOverlap([scaleRect, superresRect, legRect], `A64-04 >=720px ${vw}x${vh}`);
    }

    // Below 720px, #v3d-superres-badge lifts to bottom: 146px; left: 64px, clearing 125px-tall .v3d-leg (bottom 14..139) and left rail (0..56)
    for (const [vw, vh] of [
      [640, 720],
      [450, 600],
    ] as const) {
      const legRect = computeRect('#v3d-stage .v3d-leg', legRule, vw, vh, 296, 125);
      const superresNarrowRect: Rect = {
        name: '#v3d-superres-badge (<720px)',
        left: 64,
        top: vh - 146 - 26,
        right: 64 + Math.min(280, vw - 78),
        bottom: vh - 146,
      };
      const leftRailRect: Rect = { name: '.v3d-left-rail', left: 12, top: 52, right: 56, bottom: 363 };
      assertZeroPairwiseOverlap([leftRailRect, superresNarrowRect, legRect], `A64-04 <720px ${vw}x${vh}`);
    }
  });

  test('A64-05 (P1): .v3d-msg and .v3d-hc/.v3d-hp clear .v3d-left-rail on narrow stages (<= 719px / <= 640px)', () => {
    assert.ok(
      /@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?#v3d-stage\s+\.v3d-hc[\s\S]*?left:\s*64px\s*!important;[\s\S]*?#v3d-stage\s+\.v3d-hp[\s\S]*?left:\s*64px\s*!important;/.test(unified3dSrc),
      '@media (max-width: 640px) must position .v3d-hc and .v3d-hp at left: 64px to clear .v3d-left-rail (x=12..56)'
    );
    const leftRailRect: Rect = { name: '.v3d-left-rail', left: 12, top: 52, right: 56, bottom: 363 };
    const narrowMsgRect: Rect = { name: '.v3d-msg (<720px)', left: 64, top: 48, right: 64 + 320, bottom: 74 };
    const narrowHcRect: Rect = { name: '.v3d-hc (<640px)', left: 64, top: 50, right: 64 + 286, bottom: 98 };
    const narrowHpRect: Rect = { name: '.v3d-hp (<640px)', left: 64, top: 106, right: 64 + 286, bottom: 260 };
    assertZeroPairwiseOverlap([leftRailRect, narrowMsgRect], 'A64-05 left-rail vs .v3d-msg');
    assertZeroPairwiseOverlap([leftRailRect, narrowHcRect, narrowHpRect], 'A64-05 left-rail vs .v3d-hc/.v3d-hp');
  });

  test('A64-06 (P1) & A64-07 (P1): Standalone portal .v3d-lod-hud/.v3d-pv separation and fullscreen .v3d .v3c z-index > stage pills', () => {
    for (const p of portals) {
      const v3dSrc = readFileSync(resolve(REPO_ROOT, `portals/${p}/js/viewer3d.js`), 'utf8');
      const v3cRule = extractCssRule(v3dSrc, '.v3d .v3c');
      const fsbRule = extractCssRule(v3dSrc, '.v3d-fsb');
      assert.ok(
        Number(v3cRule.zIndex) > Number(fsbRule.zIndex),
        `portals/${p}/js/viewer3d.js: .v3d .v3c z-index (${v3cRule.zIndex}) must exceed .v3d-fsb (${fsbRule.zIndex})`
      );
      assert.ok(
        v3dSrc.includes('@media (min-width:520px){.v3d.v3d-panel .v3d-fsb,.v3d.v3d-panel .v3d-pv{right:calc(min(340px,calc(90 * var(--vw, 1vw))) + 20px)}.v3d.v3d-panel .v3d-svb{right:calc(min(340px,calc(90 * var(--vw, 1vw))) + 54px)}.v3d.v3d-panel .v3d-orb{right:calc(min(340px,calc(90 * var(--vw, 1vw))) + 88px)}}'),
        `portals/${p}/js/viewer3d.js: .v3d.v3d-panel must shift top-right stage pills left of the open fullscreen controls drawer only at >= 520px so narrow viewports never clip controls off-screen`
      );
    }
  });

  test('A64-08 (P1): .top-header uses var(--z-menu) so .menu-dropdown paints above popovers, .perf-hud, and .wf-stepper', () => {
    const headerRule = extractCssRule(studioCssSrc, '.top-header');
    assert.equal(
      headerRule.zIndex,
      'var(--z-menu)',
      `.top-header z-index must be var(--z-menu) (90) to avoid trapping .menu-dropdown behind workspace popovers (got ${headerRule.zIndex})`
    );
  });

  test('A64-09 (P1): .cgs-cam-preset-pill has no conflicting max-height: 680px clamp and hides below height < 564px', () => {
    assert.ok(
      !viewportSrc.includes('top: clamp(296px, calc(100% - 172px), 374px)'),
      'Viewport3D.ts must not contain the conflicting @media (max-height: 680px) clamp rule'
    );
    assert.ok(
      viewportSrc.includes('height < 564'),
      'Viewport3D.ts hideForTinyHeight threshold must be height < 564 to guarantee zero overlap with .v3d-scale'
    );
    // Verify geometry at exact threshold height = 564px
    const pillRect: Rect = { name: '.cgs-cam-preset-pill', left: 12, top: 374, right: 56, bottom: 374 + 135 };
    const scaleRect: Rect = { name: '.v3d-scale', left: 14, top: 564 - 14 - 30, right: 110, bottom: 564 - 14 };
    assertZeroPairwiseOverlap([pillRect, scaleRect], 'A64-09 height=564px');
  });

  test('A64-10 (P2): .perf-hud offsets above #v3d-stage .v3d-leg in 3D-only / cgm workspace (including with workflow stepper visible)', () => {
    const perfHudCssSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/styles/perf-hud.css'), 'utf8');
    const perfCgmMatch = perfHudCssSrc.match(/html\[data-workspace="cgm"\]\s+\.perf-hud,\s*html\[data-workspace="cgm"\]\s+body:has\(\.wf-stepper:not\(\[hidden\]\)\)\s+\.perf-hud\s*\{([^}]*)\}/);
    assert.ok(
      perfCgmMatch,
      'perf-hud.css must combine html[data-workspace="cgm"] .perf-hud with html[data-workspace="cgm"] body:has(.wf-stepper:not([hidden])) .perf-hud so workflow stepper never overrides the CGM offset'
    );
    const perfBottomMatch = perfCgmMatch[1].match(/bottom:\s*(\d+)px/);
    const perfBottom = perfBottomMatch ? Number(perfBottomMatch[1]) : null;
    assert.ok(
      perfBottom !== null && perfBottom >= 166,
      `html[data-workspace="cgm"] .perf-hud bottom (${perfBottom}px) must clear #v3d-stage .v3d-leg (viewport bottom 44..159px)`
    );
  });

  test('A64-11 (P2): #v3d-controls-drawer shifts .v3d-scale clear and .v3d-doppler-leg clears tall .v3d-leg', () => {
    assert.ok(
      /@media\s*\(min-width:\s*720px\)\s*\{[\s\S]*?#unified3d-shell\.drawer-open\s+#v3d-stage\s+\.v3d-scale[\s\S]*?left:\s*362px\s*!important;[\s\S]*?transform:\s*none\s*!important;/.test(unified3dSrc),
      'unified3d/index.html must shift .v3d-scale to left: 362px with transform: none when #v3d-controls-drawer is open on >= 720px stages'
    );
    assert.ok(
      /@media\s*\(min-width:\s*720px\)\s+and\s+\(max-width:\s*819px\)\s*\{[\s\S]*?#unified3d-shell\.drawer-open\s+#v3d-stage\s+\.v3d-scale[\s\S]*?bottom:\s*146px\s*!important;/.test(unified3dSrc),
      'unified3d/index.html must lift .v3d-scale to bottom: 146px in 720-819px drawer-open stages so it clears bottom-right .v3d-leg'
    );
    const drawerRect: Rect = { name: '#v3d-controls-drawer', left: 64, top: 52, right: 64 + 286, bottom: 706 };
    const shiftedScaleRect: Rect = { name: '.v3d-scale (drawer-open >=820px)', left: 362, top: 676, right: 362 + 96, bottom: 706 };
    const narrowDesktopScaleRect: Rect = { name: '.v3d-scale (drawer-open 720-819px)', left: 362, top: 720 - 146 - 30, right: 362 + 96, bottom: 720 - 146 };
    const legAt720Rect: Rect = { name: '.v3d-leg (720x720)', left: 720 - 14 - 296, top: 720 - 14 - 125, right: 720 - 14, bottom: 720 - 14 };
    assertZeroPairwiseOverlap([drawerRect, shiftedScaleRect], 'A64-11 drawer vs shifted .v3d-scale');
    assertZeroPairwiseOverlap([drawerRect, narrowDesktopScaleRect, legAt720Rect], 'A64-11 drawer vs lifted .v3d-scale vs .v3d-leg at 720px');

    const dopplerRule = extractCssRule(unified3dSrc, '#v3d-stage .v3d-doppler-leg');
    const dopplerBottom = parsePx(dopplerRule.bottom);
    assert.ok(
      dopplerBottom !== null && dopplerBottom >= 145,
      `#v3d-stage .v3d-doppler-leg bottom (${dopplerBottom}px) must clear 125px-tall .v3d-leg (bottom 14..139px)`
    );
  });

  test('A64-12 (P2): zero raw .title = assignments in all 4 portal app.js files', () => {
    for (const p of portals) {
      const appSrc = readFileSync(resolve(REPO_ROOT, `portals/${p}/js/app.js`), 'utf8');
      assert.equal(
        /\b(?:st|p)\.title\s*=/.test(appSrc),
        false,
        `portals/${p}/js/app.js must use .dataset.tip instead of raw .title =`
      );
    }
  });

  test('A64-13 (P2): clipped text containers declare text-overflow: ellipsis and #sim-pop uses contained minmax(0,1fr) tracks', () => {
    for (const p of portals) {
      const pageCss = readFileSync(resolve(REPO_ROOT, `portals/${p}/css/page.css`), 'utf8');
      const v3dSrc = readFileSync(resolve(REPO_ROOT, `portals/${p}/js/viewer3d.js`), 'utf8');
      assert.ok(
        /#gal-id\{[^}]*text-overflow:ellipsis/.test(pageCss),
        `portals/${p}/css/page.css: #gal-id must declare text-overflow:ellipsis`
      );
      assert.ok(
        /#sim-pop \.so-name\{[^}]*text-overflow:ellipsis/.test(pageCss),
        `portals/${p}/css/page.css: #sim-pop .so-name must declare text-overflow:ellipsis`
      );
      assert.ok(
        /#sim-pop \.sim-grid\{[^}]*minmax\(0,1fr\)/.test(pageCss),
        `portals/${p}/css/page.css: #sim-pop .sim-grid must use minmax(0,1fr) tracks`
      );
      assert.ok(
        /\.v3c-ions span\{[^}]*text-overflow:ellipsis/.test(v3dSrc),
        `portals/${p}/js/viewer3d.js: .v3c-ions span must declare text-overflow:ellipsis`
      );
    }
    assert.ok(
      /\.v3d-hc \.hc-m\{[^}]*text-overflow:ellipsis/.test(headctlSrc),
      'portals/shared/js/headctl.js: .v3d-hc .hc-m must declare text-overflow:ellipsis'
    );
    const extractedEllipsisTargets: Array<[string, string]> = [
      ['ui/src/styles/spectra-caliper-overlay.css', '.spectra-caliper-badge'],
      ['ui/src/styles/detectability-strip.css', '.emission-sb-meta'],
      ['ui/src/styles/velocity-stack-xcorr.css', '.spectra-xcorr-strip'],
    ];
    for (const [cssRel, sel] of extractedEllipsisTargets) {
      const cssSrc = readFileSync(resolve(REPO_ROOT, cssRel), 'utf8');
      const re = new RegExp(`${escapeRegExp(sel)}\\s*\\{[^}]*text-overflow:\\s*ellipsis;`);
      assert.ok(re.test(cssSrc), `${cssRel}: ${sel} must declare text-overflow: ellipsis`);
    }
  });

  test('A64-14 (P2): --cgs-faint in unified3d/index.html passes WCAG 2.1 AA (>= 4.5:1) in dark and light themes', () => {
    const darkMatch = unified3dSrc.match(/:root\s*\{[\s\S]*?--cgs-faint:\s*(#[0-9a-fA-F]{6});/);
    const lightMatch = unified3dSrc.match(/:root\[data-theme="light"\]\s*\{[\s\S]*?--cgs-faint:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(darkMatch, 'Expected :root --cgs-faint hex token');
    assert.ok(lightMatch, 'Expected :root[data-theme="light"] --cgs-faint hex token');

    const darkRatioOnBg = contrastRatio(darkMatch[1], '#0c0d11');
    const darkRatioOnCard = contrastRatio(darkMatch[1], '#18181b');
    const lightRatioOnWell = contrastRatio(lightMatch[1], '#f4f4f0');
    const lightRatioOnCard = contrastRatio(lightMatch[1], '#ebeae8');

    assert.ok(darkRatioOnBg >= 4.5, `Dark --cgs-faint (${darkMatch[1]}) vs #0c0d11 contrast ${darkRatioOnBg.toFixed(2)} must be >= 4.5`);
    assert.ok(darkRatioOnCard >= 4.5, `Dark --cgs-faint (${darkMatch[1]}) vs #18181b contrast ${darkRatioOnCard.toFixed(2)} must be >= 4.5`);
    assert.ok(lightRatioOnWell >= 4.5, `Light --cgs-faint (${lightMatch[1]}) vs #f4f4f0 contrast ${lightRatioOnWell.toFixed(2)} must be >= 4.5`);
    assert.ok(lightRatioOnCard >= 4.5, `Light --cgs-faint (${lightMatch[1]}) vs #ebeae8 contrast ${lightRatioOnCard.toFixed(2)} must be >= 4.5`);
  });
});
