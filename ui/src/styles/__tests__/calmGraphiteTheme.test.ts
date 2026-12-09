import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  getDefaultSettings,
  ICON_STYLE_OPTIONS,
  isValidIconStyle,
  sanitizeSettingsPatch,
  type IconStyleId,
} from '../../state/settings';

const studioCss = readFileSync(resolve(process.cwd(), 'src/styles/studio.css'), 'utf8');
const glassIconsCss = readFileSync(resolve(process.cwd(), 'src/styles/glass-icons.css'), 'utf8');
const settingsModalTs = readFileSync(resolve(process.cwd(), 'src/components/SettingsModal.ts'), 'utf8');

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

describe('Wave-83A Calm Graphite Surfaces, Quiet Chrome & Surface-Integrated Default Icons', () => {
  const darkThemeBlock = extractRuleBody(studioCss, ":root,\n[data-theme='dark']");
  const lightThemeBlock = extractRuleBody(studioCss, "[data-theme='light']");

  it('defines neutral calm graphite Dark mode tokens with zero #000000 UI chrome', () => {
    assert.equal(getVarValue(darkThemeBlock, '--bg-rail'), '#171717');
    assert.equal(getVarValue(darkThemeBlock, '--bg-chrome'), '#171717');
    assert.equal(getVarValue(darkThemeBlock, '--bg-canvas'), '#212121');
    assert.equal(getVarValue(darkThemeBlock, '--bg-surface'), '#212121');
    assert.equal(getVarValue(darkThemeBlock, '--bg-surface-solid'), '#212121');
    assert.equal(getVarValue(darkThemeBlock, '--bg-surface-2'), '#2a2a2a');
    assert.equal(getVarValue(darkThemeBlock, '--bg-card'), '#2a2a2a');
    assert.equal(getVarValue(darkThemeBlock, '--bg-hover'), '#323232');
    assert.equal(getVarValue(darkThemeBlock, '--border-hairline'), 'rgba(255, 255, 255, 0.08)');
    assert.equal(getVarValue(darkThemeBlock, '--text-primary'), '#ececec');
    assert.equal(getVarValue(darkThemeBlock, '--text-secondary'), '#b4b4b4');
    assert.equal(getVarValue(darkThemeBlock, '--text-muted'), '#9a9a9a');

    for (const surfaceVar of [
      '--bg-rail',
      '--bg-chrome',
      '--bg-canvas',
      '--bg-surface',
      '--bg-surface-solid',
      '--bg-surface-2',
      '--bg-card',
      '--bg-hover',
      '--canvas-bg',
    ]) {
      const val = getVarValue(darkThemeBlock, surfaceVar).toLowerCase();
      assert.notEqual(val, '#000000', `Dark UI chrome token ${surfaceVar} must never use harsh #000000`);
      assert.notEqual(val, '#000', `Dark UI chrome token ${surfaceVar} must never use harsh #000`);
    }
  });

  it('defines clean warm-neutral Light mode surface tokens', () => {
    assert.equal(getVarValue(lightThemeBlock, '--bg-rail'), '#f9f9f9');
    assert.equal(getVarValue(lightThemeBlock, '--bg-chrome'), '#f9f9f9');
    assert.equal(getVarValue(lightThemeBlock, '--bg-canvas'), '#ffffff');
    assert.equal(getVarValue(lightThemeBlock, '--bg-surface'), '#ffffff');
    assert.equal(getVarValue(lightThemeBlock, '--bg-surface-solid'), '#ffffff');
    assert.equal(getVarValue(lightThemeBlock, '--bg-card'), '#f4f4f4');
    assert.equal(getVarValue(lightThemeBlock, '--bg-hover'), '#ececec');
    assert.equal(getVarValue(lightThemeBlock, '--border-hairline'), 'rgba(0, 0, 0, 0.08)');
  });

  it('maintains WCAG 2.2 AA (>= 4.5:1) contrast across Dark and Light graphite surface/text pairings', () => {
    const darkRail = parseHexRgb(getVarValue(darkThemeBlock, '--bg-rail'));
    const darkCanvas = parseHexRgb(getVarValue(darkThemeBlock, '--bg-canvas'));
    const darkCard = parseHexRgb(getVarValue(darkThemeBlock, '--bg-card'));
    const darkHover = parseHexRgb(getVarValue(darkThemeBlock, '--bg-hover'));
    const darkPrimary = parseHexRgb(getVarValue(darkThemeBlock, '--text-primary'));
    const darkSecondary = parseHexRgb(getVarValue(darkThemeBlock, '--text-secondary'));
    const darkMuted = parseHexRgb(getVarValue(darkThemeBlock, '--text-muted'));

    for (const [bgName, bg] of [
      ['dark-rail', darkRail],
      ['dark-canvas', darkCanvas],
      ['dark-card', darkCard],
      ['dark-hover', darkHover],
    ] as const) {
      const pRatio = contrastRatio(darkPrimary, bg);
      assert.ok(pRatio >= 4.5, `Dark --text-primary on ${bgName} must be >= 4.5:1, got ${pRatio.toFixed(2)}:1`);
      const sRatio = contrastRatio(darkSecondary, bg);
      assert.ok(sRatio >= 4.5, `Dark --text-secondary on ${bgName} must be >= 4.5:1, got ${sRatio.toFixed(2)}:1`);
      const mRatio = contrastRatio(darkMuted, bg);
      assert.ok(mRatio >= 4.5, `Dark --text-muted on ${bgName} must be >= 4.5:1, got ${mRatio.toFixed(2)}:1`);
    }

    const lightRail = parseHexRgb(getVarValue(lightThemeBlock, '--bg-rail'));
    const lightCanvas = parseHexRgb(getVarValue(lightThemeBlock, '--bg-canvas'));
    const lightCard = parseHexRgb(getVarValue(lightThemeBlock, '--bg-card'));
    const lightHover = parseHexRgb(getVarValue(lightThemeBlock, '--bg-hover'));
    const lightPrimary = parseHexRgb(getVarValue(lightThemeBlock, '--text-primary'));
    const lightSecondary = parseHexRgb(getVarValue(lightThemeBlock, '--text-secondary'));
    const lightMuted = parseHexRgb(getVarValue(lightThemeBlock, '--text-muted'));

    for (const [bgName, bg] of [
      ['light-rail', lightRail],
      ['light-canvas', lightCanvas],
      ['light-card', lightCard],
      ['light-hover', lightHover],
    ] as const) {
      for (const [fgName, fg] of [
        ['--text-primary', lightPrimary],
        ['--text-secondary', lightSecondary],
        ['--text-muted', lightMuted],
      ] as const) {
        const ratio = contrastRatio(fg, bg);
        assert.ok(ratio >= 4.5, `Light ${fgName} on ${bgName} must be >= 4.5:1, got ${ratio.toFixed(2)}:1`);
      }
    }
  });

  it('quiets header and rail controls into borderless 6-8px ghost buttons while reserving solid accent fill for primary CTA', () => {
    for (const sel of ['.header-pill-btn', '.icon-btn', '.mini-pill-btn', '.rail-scale-pill', '.rail-shortcut-btn']) {
      const body = extractRuleBody(studioCss, sel);
      assert.match(body, /background:\s*transparent;/, `${sel} must rest with a transparent ghost background`);
      assert.match(body, /border:\s*1px solid transparent;/, `${sel} must rest without a visible border`);
      const radMatch = body.match(/border-radius:\s*(\d+)px;/);
      assert.ok(radMatch, `Expected pixel border-radius on ${sel}`);
      const radius = Number(radMatch[1]);
      assert.ok(radius >= 6 && radius <= 8, `${sel} border-radius must be 6-8px, got ${radius}px`);
    }

    const primaryBtn = extractRuleBody(studioCss, '.primary-btn');
    assert.match(primaryBtn, /background:\s*var\(--accent-primary\);/);
    assert.match(primaryBtn, /color:\s*#ffffff;/);
  });

  it('defaults iconStyle to monochrome-integrated with 1.6px currentColor hairline and keeps all 6 expressive styles selectable', () => {
    assert.equal(getDefaultSettings().iconStyle, 'monochrome-integrated');
    assert.equal(isValidIconStyle('monochrome-integrated'), true);
    assert.equal(
      sanitizeSettingsPatch({ iconStyle: 'monochrome-integrated' }).iconStyle,
      'monochrome-integrated',
    );

    const expressiveStyles: readonly IconStyleId[] = [
      'liquid-crystal',
      'obsidian-titanium',
      'tactile-3d',
      'enamel-jewel',
      'spatial-frosted',
      'satin-vibrant',
    ];
    const optionIds = ICON_STYLE_OPTIONS.map((o) => o.id);
    assert.equal(optionIds[0], 'monochrome-integrated');
    for (const style of expressiveStyles) {
      assert.ok(optionIds.includes(style), `Expressive style "${style}" must remain selectable in ICON_STYLE_OPTIONS`);
      assert.equal(isValidIconStyle(style), true);
    }

    assert.ok(
      glassIconsCss.includes("[data-icon-style='monochrome-integrated']"),
      'glass-icons.css must define [data-icon-style="monochrome-integrated"]',
    );
    assert.ok(
      glassIconsCss.includes(
        "[data-icon-style='monochrome-integrated'] .hs-lab-glass-icon :is(path:not(.hs-glass-sheen), circle, ellipse, line, polyline, polygon, rect:not(.hs-glass-base):not(.hs-glass-rim):not([x='0'][y='0'])):not([fill*='-glow']):not([fill*='-aura']):not([fill*='-halo']):not([fill*='-bounce'])",
      ),
      'glass-icons.css must convert foreground artwork in lab icons to monochrome hairlines without glow/aura/halo bleed',
    );
    assert.ok(
      glassIconsCss.includes(
        "[data-icon-style='monochrome-integrated'] .hs-tk-glass-svg :is(path:not(.hs-glass-sheen), circle, ellipse, line, polyline, polygon, rect:not(.hs-glass-base):not(.hs-glass-rim):not([x='0'][y='0'])):not([fill*='-glow']):not([fill*='-aura']):not([fill*='-halo']):not([fill*='-bounce'])",
      ),
      'glass-icons.css must convert foreground artwork in toolkit icons to monochrome hairlines without glow/aura/halo/bounce bleed',
    );
    assert.ok(
      glassIconsCss.includes("[data-icon-style='monochrome-integrated'] .hs-lab-glass-icon :is([fill*='-glow'], [fill*='-aura'], [fill*='-halo'], [fill*='-bounce'])"),
      'glass-icons.css must hide nested glow/aura/halo/bounce layers in lab icons under monochrome-integrated',
    );
    assert.ok(
      glassIconsCss.includes("[data-icon-style='monochrome-integrated'] .hs-tk-glass-svg :is([fill*='-glow'], [fill*='-aura'], [fill*='-halo'], [fill*='-bounce'])"),
      'glass-icons.css must hide glow/aura/halo/bounce layers in toolkit icons under monochrome-integrated',
    );
    assert.match(glassIconsCss, /stroke:\s*currentColor;/);
    assert.match(glassIconsCss, /stroke-width:\s*1\.6px;/);
    assert.ok(
      settingsModalTs.includes("opt.id === 'monochrome-integrated' ? ' active' : ''"),
      'SettingsModal must mark monochrome-integrated as the default active icon style',
    );
  });
});
