import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { StudioWorkspace } from '../components/StudioWorkspace';
import { withDom } from '../test/domHarness';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '').trim();
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got "${hex}"`);
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function extractThemeBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'm'));
  assert.ok(match, `Expected CSS theme block for "${selector}"`);
  return match[1];
}

function getCssVar(block: string, varName: string): string {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = block.match(new RegExp(`${escaped}\\s*:\\s*([^;]+);`));
  assert.ok(match, `Expected CSS variable "${varName}"`);
  return match[1].trim();
}

const EMOJI_RE = /\p{Extended_Pictographic}/u;

describe('Wave 85C: Calm Graphite Home / Overview & Left-Rail Declutter', () => {
  const calmCss = readSrc('styles/home-calm-graphite.css');
  const studioWorkspaceCss = readSrc('styles/studio-workspace.css');
  const labsHubTactileCalmCss = readSrc('styles/labs-hub-tactile-calm.css');
  const combinedCalmCss = `${calmCss}\n${studioWorkspaceCss}\n${labsHubTactileCalmCss}`;
  const studioSrc = readSrc('components/StudioWorkspace.ts');
  const scaleRailSrc = readSrc('components/ScaleRail.ts');
  const labsHubSrc = readSrc('components/LabsHubModal.ts');
  const stepperSrc = readSrc('components/WorkflowStepper.ts');

  it('wires home-calm-graphite.css into StudioWorkspace and ScaleRail with 1px hairline tokens', () => {
    assert.match(studioSrc, /import '\.\.\/styles\/home-calm-graphite\.css';/);
    assert.match(studioSrc, /import '\.\.\/styles\/studio-workspace\.css';/);
    assert.match(scaleRailSrc, /import '\.\.\/styles\/home-calm-graphite\.css';/);

    const darkBlock = extractThemeBlock(calmCss, ":root,\n[data-theme='dark']");
    const lightBlock = extractThemeBlock(calmCss, "[data-theme='light']");

    assert.equal(getCssVar(darkBlock, '--calm-hairline'), 'rgba(255, 255, 255, 0.08)');
    assert.equal(getCssVar(lightBlock, '--calm-hairline'), 'rgba(0, 0, 0, 0.08)');
  });

  it('maintains clear scannable hierarchy with 1 primary action and zero removed actions in StudioWorkspace', async () => {
    await withDom(async ({ document }) => {
      const clicked: string[] = [];
      const keys = [
        'onOpenAgentDashboard',
        'onOpenWorkflowWorkbench',
        'onToggleNotebookConsole',
        'onOpenRemoteCompute',
        'onOpenUniversalImporter',
      ];
      const actions = Object.fromEntries(keys.map((k) => [k, () => clicked.push(k)]));
      const ws = new StudioWorkspace({ actions: actions as never });
      document.body.appendChild(ws.el);
      try {
        assert.ok(ws.el.querySelector('.cgs-studio-heading'));
        assert.equal(ws.el.querySelector('h1.cgs-studio-title')?.textContent, 'Studio Workspace');
        assert.ok(ws.el.querySelector('.cgs-studio-subtitle'));
        assert.equal(
          ws.el.querySelectorAll('.cgs-studio-quick-btn.is-primary').length,
          1,
          'StudioWorkspace must have exactly 1 primary quick action',
        );
        for (const key of keys) {
          const btn = ws.el.querySelector<HTMLButtonElement>(`[data-studio-action="${key}"]`);
          assert.ok(btn, `StudioWorkspace must preserve quick action "${key}"`);
          btn.click();
        }
        assert.deepEqual(clicked, keys, 'every quick action still fires its handler');
        // single tooltip system, no dot separators, no emoji in the rendered workspace
        assert.equal(ws.el.querySelectorAll('[title]').length, 0, 'no native title= in the rendered workspace');
        assert.ok(ws.el.querySelectorAll('[data-tooltip]').length > 0);
        const text = ws.el.textContent ?? '';
        assert.equal(/[\u00b7\u2022]/.test(text), false, 'no dot separators in rendered text');
        assert.equal(EMOJI_RE.test(text), false, 'no emoji in rendered text');
      } finally {
        ws.destroy?.();
      }
    });
  });

  it('replaces heavy bordered pill chrome with quiet borderless ghost actions and flat hairline cards', () => {
    for (const selector of [
      '.cgs-studio-workspace .cgs-studio-quick-btn',
      '.cgs-studio-workspace .cgs-starred-filter-pill',
      '.scale-rail .rail-scale-pill',
      '.scale-rail .rail-saved-btn',
      '.scale-rail .rail-shortcut-btn',
      '.labs-hub-window .labs-hub-close-btn',
    ]) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const matches = [...combinedCalmCss.matchAll(new RegExp(`(?:^|\\n)${escaped}(?:\\s*,[^{]*)?\\s*\\{([^}]*)\\}`, 'gm'))];
      assert.ok(matches.length > 0, `Expected Calm Graphite rule for ${selector}`);
      const body = matches[matches.length - 1][1];
      assert.match(body, /border:\s*1px solid transparent;/, `${selector} should be borderless at rest`);
      assert.match(body, /background:\s*transparent;/, `${selector} should use ghost transparent background`);
      assert.match(body, /box-shadow:\s*none;/, `${selector} should have no drop shadow`);
    }

    assert.match(
      combinedCalmCss,
      /\.cgs-studio-workspace \.cgs-studio-card-shell\s*\{[^}]*border:\s*1px solid var\(--calm-hairline\);[^}]*box-shadow:\s*none;/s,
      'Studio cards must use flat 1px hairline border without heavy shadows',
    );
    assert.match(
      calmCss,
      /\.scale-rail \.rail-active-card\s*\{[^}]*border:\s*1px solid var\(--calm-hairline\);[^}]*box-shadow:\s*none;/s,
      'Left-rail active card must use flat 1px hairline border without heavy shadows',
    );
    assert.match(
      combinedCalmCss,
      /\.labs-hub-window \.labs-hub-mission-card[\s\S]*?\{[^}]*border-radius:\s*10px\s*!important;[^}]*border:\s*1px solid var\(--calm-hairline\)\s*!important;[^}]*background:\s*var\(--calm-surface\)\s*!important;[^}]*box-shadow:\s*none\s*!important;[^}]*transition:[^;]*!important;/s,
      'Labs Hub mission and toolkit cards must override tactile-workspaces !important chrome declarations',
    );
    assert.match(
      combinedCalmCss,
      /\.labs-hub-window \.labs-hub-mission-card:hover[\s\S]*?\{[^}]*transform:\s*none\s*!important;[^}]*border-color:\s*var\(--calm-hairline-hover\)\s*!important;[^}]*box-shadow:\s*none\s*!important;/s,
      'Labs Hub mission and toolkit card hover rules must override tactile-workspaces !important hover chrome',
    );
    assert.match(calmCss, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(studioWorkspaceCss, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(labsHubTactileCalmCss, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('enforces single tooltip (zero raw title=), zero dot separators, and zero emojis', () => {
    for (const [name, content] of [
      ['StudioWorkspace.ts', studioSrc],
      ['ScaleRail.ts', scaleRailSrc],
      ['LabsHubModal.ts', labsHubSrc],
      ['WorkflowStepper.ts', stepperSrc],
      ['home-calm-graphite.css', calmCss],
      ['studio-workspace.css', studioWorkspaceCss],
      ['labs-hub-tactile-calm.css', labsHubTactileCalmCss],
    ] as const) {
      assert.equal(
        /(?<![A-Za-z0-9_-])title\s*=\s*"/.test(content),
        false,
        `${name} must not contain raw native title= attributes`,
      );
      assert.equal(
        /[\u00b7\u2022]/.test(content),
        false,
        `${name} must not contain forbidden dot separators`,
      );
      assert.equal(
        EMOJI_RE.test(content),
        false,
        `${name} must not contain emoji characters`,
      );
    }

    assert.match(stepperSrc, /data-tooltip=/, 'WorkflowStepper must use data-tooltip for tooltips');
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) contrast in both Dark and Light themes', () => {
    const darkBlock = extractThemeBlock(calmCss, ":root,\n[data-theme='dark']");
    const lightBlock = extractThemeBlock(calmCss, "[data-theme='light']");

    const checks: Array<[string, string, string]> = [
      ['dark primary text on surface', getCssVar(darkBlock, '--calm-text-primary'), getCssVar(darkBlock, '--calm-surface')],
      ['dark secondary text on surface', getCssVar(darkBlock, '--calm-text-secondary'), getCssVar(darkBlock, '--calm-surface')],
      ['dark primary button text', getCssVar(darkBlock, '--calm-primary-fg'), getCssVar(darkBlock, '--calm-primary-bg')],
      ['light primary text on surface', getCssVar(lightBlock, '--calm-text-primary'), getCssVar(lightBlock, '--calm-surface')],
      ['light secondary text on surface', getCssVar(lightBlock, '--calm-text-secondary'), getCssVar(lightBlock, '--calm-surface')],
      ['light primary button text', getCssVar(lightBlock, '--calm-primary-fg'), getCssVar(lightBlock, '--calm-primary-bg')],
    ];

    for (const [label, fg, bg] of checks) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `WCAG 2.2 AA contrast failed for ${label} (${fg} on ${bg}): ${ratio.toFixed(2)} < 4.5`,
      );
    }
  });
});
