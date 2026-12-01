import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const studioCss = readFileSync(resolve(process.cwd(), 'src/styles/studio.css'), 'utf8');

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
    const overlay = extractRuleBody(studioCss, '.emcee-dynesty-overlay');
    const dialog = extractRuleBody(studioCss, '.emcee-dynesty-dialog');
    const kpiCard = extractRuleBody(studioCss, '.emcee-dynesty-main .kpi-card');
    const codePreview = extractRuleBody(studioCss, '.emcee-dynesty-panels .code-preview');
    const lightActiveTab = extractRuleBody(
      studioCss,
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

    assert.ok(zDrawer < zMenu, 'drawers must stack below menus');
    assert.ok(zMenu < zModal, 'menus must stack below modals');
    assert.ok(zModal < zModalTop, 'standard modals must stack below top/nested modals');
    assert.ok(zModalTop < zPalette, 'modals must stack below Command Palette');
    assert.ok(zPalette < zDnd, 'Command Palette must stack below DnD overlay');
    assert.ok(zDnd < zToast, 'DnD overlay must stack below global toast');

    for (const sel of ['.nb-drawer', '.terminal-drawer', '.wf-stepper']) {
      assert.match(extractRuleBody(studioCss, sel), /z-index:\s*var\(--z-drawer\);/);
    }
    assert.match(extractRuleBody(studioCss, '.local-survey-menu'), /z-index:\s*var\(--z-menu\);/);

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
    ];
    for (const sel of modalSelectors) {
      assert.match(extractRuleBody(studioCss, sel), /z-index:\s*var\(--z-modal\);/);
    }

    assert.match(extractRuleBody(studioCss, '.ion-zoom-backdrop'), /z-index:\s*var\(--z-modal-top\);/);
    assert.match(extractRuleBody(studioCss, '.palette-backdrop'), /z-index:\s*var\(--z-palette\);/);
    const commandPaletteTs = readFileSync(
      resolve(process.cwd(), 'src/components/CommandPalette.ts'),
      'utf8',
    );
    assert.match(
      commandPaletteTs,
      /this\.el\.className\s*=\s*['"][^'"]*\bpalette-backdrop\b[^'"]*['"]/,
      'CommandPalette root backdrop must include the palette-backdrop class so --z-palette applies',
    );
    assert.match(extractRuleBody(studioCss, '.cgs-dnd-overlay'), /z-index:\s*var\(--z-dnd\);/);
    assert.match(extractRuleBody(studioCss, '.cgs-toast'), /z-index:\s*var\(--z-toast\);/);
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
      extractRuleBody(studioCss, '.radex-body'),
      /grid-template-columns:\s*270px\s+minmax\(0,\s*1fr\);/,
    );
    assert.match(extractRuleBody(studioCss, '.radex-main'), /min-width:\s*0;/);

    assert.match(
      extractRuleBody(studioCss, '.emcee-dynesty-body'),
      /grid-template-columns:\s*280px\s+minmax\(0,\s*1fr\);/,
    );
    assert.match(extractRuleBody(studioCss, '.emcee-dynesty-main'), /min-width:\s*0;/);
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

    const filterFocus = extractRuleBody(studioCss, '.tng-salsa-files-filter:focus-visible');
    assert.doesNotMatch(filterFocus, /outline:\s*none;/);
    assert.match(filterFocus, /outline:\s*2px solid var\(--focus-ring\);/);

    const itemHoverFocus = extractRuleBody(
      studioCss,
      '.tng-salsa-file-item:hover,\n.tng-salsa-file-item:focus-visible',
    );
    assert.doesNotMatch(itemHoverFocus, /outline:\s*none;/);

    const itemFocusMatches = [
      ...studioCss.matchAll(/(?:^|\n)\.tng-salsa-file-item:focus-visible\s*\{([^}]*)\}/g),
    ].map((m) => m[1]);
    assert.ok(itemFocusMatches.length >= 1, 'Expected standalone .tng-salsa-file-item:focus-visible rule');
    const itemFocusCombined = itemFocusMatches.join('\n');
    assert.doesNotMatch(itemFocusCombined, /outline:\s*none;/);
    assert.match(itemFocusCombined, /outline:\s*2px solid var\(--focus-ring\);/);
  });

  it('meets WCAG 2.2 AA contrast for Light Mode .athena-status-bar.is-error and .ms-header-icon', () => {
    const canvas = parseHexRgb(getVarValue(lightThemeBlock, '--bg-canvas'));
    const surface2 = blendRgbaOver([233, 233, 226, 0.94], canvas);

    const athenaErr = extractRuleBody(studioCss, "[data-theme='light'] .athena-status-bar.is-error");
    const athenaColor = athenaErr.match(/color:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(athenaColor, 'Expected Light Mode color override on .athena-status-bar.is-error');
    const athenaRatio = contrastRatio(parseHexRgb(athenaColor[1]), surface2);
    assert.ok(athenaRatio >= 4.5, `Expected >= 4.5:1 for Light Mode .athena-status-bar.is-error, got ${athenaRatio.toFixed(2)}:1`);

    const msIcon = extractRuleBody(studioCss, "[data-theme='light'] .ms-header-icon");
    const msColor = msIcon.match(/color:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(msColor, 'Expected Light Mode color override on .ms-header-icon');
    const msRatio = contrastRatio(parseHexRgb(msColor[1]), surface2);
    assert.ok(msRatio >= 4.5, `Expected >= 4.5:1 for Light Mode .ms-header-icon, got ${msRatio.toFixed(2)}:1`);
  });

  it('defines base theme-aware .modal-card and .modal-card > .modal-header rules in studio.css', () => {
    const modalCard = extractRuleBody(studioCss, '.modal-card');
    assert.match(modalCard, /background:\s*var\(--bg-surface-solid\);/);
    assert.match(modalCard, /color:\s*var\(--text-primary\);/);
    assert.match(modalCard, /border:\s*1px solid var\(--border-strong\);/);
    assert.match(modalCard, /border-radius:\s*14px;/);
    assert.match(modalCard, /box-shadow:\s*var\(--shadow-modal\);/);
    assert.match(modalCard, /overflow:\s*hidden;/);

    const modalHeader = extractRuleBody(studioCss, '.modal-card > .modal-header');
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

    const obs2dSrc = readFileSync(
      resolve(process.cwd(), 'src/components/Observatory2DInspector.ts'),
      'utf8',
    );
    const pvCanvasWrap = extractRuleBody(obs2dSrc, '.obs2d-pv-panel.visible .obs2d-pv-canvas-wrap');
    assert.match(pvCanvasWrap, /flex:\s*1 1 auto;/);
    assert.match(pvCanvasWrap, /min-height:\s*96px;/);
  });

  it('prevents .spectra-row-primary clipping at 1280px with overflow-x and widened 1360px compact breakpoint', () => {
    const spectraSrc = readFileSync(resolve(process.cwd(), 'src/components/SpectraPane.ts'), 'utf8');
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
});
