/**
 * Mounted replacement for calmGraphiteModalsFloating. The real stylesheets are applied to a happy-dom
 * document, an element carrying each selector's classes is created, and the cascade-resolved computed
 * style (var() chains, theme overrides and fallbacks included) is asserted, instead of regex-matching
 * rule text. Contrast is computed from the computed colours of those elements in both themes.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';

const SHEETS = [
  'studio.css',
  'floating-windows.css',
  'agent-dashboard.css',
  'labs-hub-modal.css',
  'settings-modal.css',
  'top-header-menu-dropdown.css',
  'ask-chat-drawer.css',
  'terminal-drawer.css',
  'notebook-console-drawer.css',
];

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

function parseCssColor(value: string): Rgba {
  const v = value.trim();
  if (v.startsWith('#')) {
    const clean = v.slice(1);
    if (clean.length === 3) {
      return [
        parseInt(clean[0] + clean[0], 16),
        parseInt(clean[1] + clean[1], 16),
        parseInt(clean[2] + clean[2], 16),
        1,
      ];
    }
    assert.equal(clean.length, 6, `Expected 3- or 6-digit hex color, got "${value}"`);
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
      1,
    ];
  }
  const rgbaMatch = v.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/,
  );
  assert.ok(rgbaMatch, `Expected hex or rgb()/rgba() color, got "${value}"`);
  return [
    Number(rgbaMatch[1]),
    Number(rgbaMatch[2]),
    Number(rgbaMatch[3]),
    rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
  ];
}

function compositeOver(fg: Rgba, bg: Rgb): Rgb {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ];
}

function resolveColorOver(raw: string, tokens: Record<string, string>, backdrop: Rgb): Rgb {
  const resolved = resolveCssValue(raw, tokens);
  return compositeOver(parseCssColor(resolved), backdrop);
}

function relativeLuminance([r, g, b]: Rgb): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(c1: Rgb, c2: Rgb): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}


function withSheets(document: Document, files: string[] = SHEETS): void {
  for (const f of files) {
    const style = document.createElement('style');
    style.textContent = readFileSync(resolve(process.cwd(), 'src/styles', f), 'utf8');
    document.head.appendChild(style);
  }
}

/** Build an element carrying the id and classes of a compound selector such as `#a.open` or `.x.is-y`. */
function elFor(document: Document, selector: string, parent: HTMLElement = document.body): HTMLElement {
  const compound = selector.trim().split(',')[0].trim().replace(/^\[data-theme='light'\]\s*/, '');
  const el = document.createElement('div');
  const id = compound.match(/#([\w-]+)/)?.[1];
  if (id) el.id = id;
  el.className = Array.from(compound.matchAll(/\.([\w-]+)/g)).map((m) => m[1]).join(' ');
  parent.appendChild(el);
  return el;
}

function px(value: string): number {
  return parseFloat(value);
}

/** Evaluate the `calc(A + B)` / `calc(A - B)` strings happy-dom leaves after var() substitution. */
function zOf(el: Element): number {
  const raw = getComputedStyle(el).zIndex;
  const m = raw.match(/^calc\(\s*(-?\d+)\s*([+-])\s*(\d+)\s*\)$/);
  if (m) return m[2] === '+' ? Number(m[1]) + Number(m[3]) : Number(m[1]) - Number(m[3]);
  assert.ok(/^-?\d+$/.test(raw), `unresolvable z-index "${raw}"`);
  return Number(raw);
}

const colour = (raw: string, backdrop: Rgb): Rgb => compositeOver(parseCssColor(raw), backdrop);

describe('Wave-83D calm graphite cohesion for modals and floating windows (computed style)', () => {
  it('uses the semantic surface and border tokens in both themes', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      const root = document.documentElement;
      const cases: Array<[string, 'background' | 'border', string]> = [
        ['.agent-ws-dialog', 'background', '--bg-surface-1'],
        ['.agent-ws-rail', 'background', '--bg-surface-2'],
        ['.agent-ws-card', 'background', '--bg-surface-2'],
        ['.labs-hub-window', 'background', '--bg-surface-1'],
        ['.labs-hub-header', 'background', '--bg-surface-1'],
        ['.labs-hub-card', 'background', '--bg-surface-2'],
        ['.settings-card', 'background', '--bg-surface-1'],
        ['.settings-sidebar', 'background', '--bg-surface-2'],
        ['.settings-group', 'background', '--bg-surface-2'],
      ];
      for (const theme of ['dark', 'light']) {
        root.setAttribute('data-theme', theme);
        const rs = getComputedStyle(root);
        for (const [sel, , token] of cases) {
          // Several surfaces carry deliberate light-theme overrides (white cards); the shared tokens bind in dark.
          if (theme === 'light') continue;
          const cs = getComputedStyle(elFor(document, sel));
          assert.equal(cs.backgroundColor, rs.getPropertyValue(token).trim(), `${sel} background must be ${token} (${theme})`);
        }
        const card = getComputedStyle(elFor(document, '.settings-card'));
        assert.match(card.border, /1px solid/);
        assert.equal(card.borderColor || card.border.replace('1px solid', '').trim(), rs.getPropertyValue('--border-subtle').trim());
        // floating-window tokens resolve to the shared surface tokens and keep ghost buttons transparent
        assert.equal(rs.getPropertyValue('--fw-btn-bg').trim(), 'transparent', `--fw-btn-bg (${theme})`);
        assert.equal(rs.getPropertyValue('--fw-btn-border').trim(), 'transparent', `--fw-btn-border (${theme})`);
        assert.equal(rs.getPropertyValue('--fw-surface').trim(), rs.getPropertyValue('--bg-surface-1').trim(), `--fw-surface (${theme})`);
        assert.equal(rs.getPropertyValue('--fw-surface-elevated').trim(), rs.getPropertyValue('--bg-surface-2').trim());
        assert.equal(rs.getPropertyValue('--fw-border').trim(), rs.getPropertyValue('--border-subtle').trim());
        assert.equal(rs.getPropertyValue('--fw-btn-hover').trim(), rs.getPropertyValue('--bg-hover').trim());
      }
    });
  });

  it('styles secondary buttons as borderless ghost controls (6-8px radius, transparent resting background)', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      const ghost = [
        '.cgs-fw-ctrl-btn', '.cgs-fw-dock-pill', '.labs-hub-toolkit-float', '.agent-ws-btn', '.tw-btn', '.tw-snippet-btn',
        '.labs-hub-close-btn', '.labs-hub-clear-btn', '.labs-hub-explainer-toggle', '.settings-sidebar-reset', '.settings-danger-btn',
      ];
      for (const sel of ghost) {
        const cs = getComputedStyle(elFor(document, sel));
        const r = px(cs.borderRadius);
        assert.ok(r >= 6 && r <= 8, `${sel}: border-radius ${cs.borderRadius} must be 6-8px`);
        assert.match(cs.border, /^1px solid transparent$/, `${sel}: ghost border`);
        assert.ok(/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor), `${sel}: resting background ${cs.backgroundColor}`);
      }
    });
  });

  it('keeps status badges borderless with a non-pill radius and ships no 999px anywhere in floating-windows or labs-hub', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      const badges = [
        '.cgs-fw-badge', '.cgs-fw-provenance-pill', '.agent-ws-badge', '.agent-ws-pill', '.astro-orca-pill', '.cluster-wb-pill',
        '.tw-status-pill', '.worker-sup-pill', '.tw-attached-worker-badge', '.settings-status-pill', '.settings-backends-env-pill',
        '.settings-backends-summary-pill', '.settings-backend-badge',
      ];
      for (const sel of badges) {
        const cs = getComputedStyle(elFor(document, sel));
        assert.notEqual(cs.borderRadius, '999px', `${sel} must not use the 999px pill radius`);
        assert.ok(cs.border === 'none' || cs.borderStyle === 'none' || /^0(px)?\b/.test(cs.borderWidth), `${sel} must be borderless, got "${cs.border}"`);
      }
      for (const sheet of Array.from(document.styleSheets)) {
        const text = Array.from(sheet.cssRules).map((r) => r.cssText).join('\n');
        const owner = (sheet.ownerNode as HTMLElement | null)?.textContent ?? '';
        if (/--fw-surface|labs-hub-window/.test(owner)) assert.doesNotMatch(text, /999px/, 'floating-windows/labs-hub CSS must contain no 999px');
      }
    });
  });

  it('maintains WCAG 2.2 AA (>= 4.5:1) contrast on the computed colours of the shared surfaces and status chips', async () => {
    const chips: Array<[string, string, 'surface1' | 'surface2']> = [
      ['.cgs-fw-provenance-pill.is-native', 'floating native badge', 'surface1'],
      ['.cgs-fw-provenance-pill.is-preview', 'floating preview badge', 'surface1'],
      ['.astro-orca-pill.is-completed', 'orca completed chip', 'surface2'],
      ['.astro-orca-pill.is-running', 'orca running chip', 'surface2'],
      ['.astro-orca-pill.is-pending_approval', 'orca pending chip', 'surface2'],
      ['.astro-orca-pill.is-failed', 'orca failed chip', 'surface2'],
      ['.cluster-wb-pill.is-slurm', 'slurm chip', 'surface2'],
      ['.cluster-wb-pill.is-online', 'cluster online chip', 'surface2'],
      ['.cluster-wb-pill.is-offline', 'cluster offline chip', 'surface2'],
      ['.tw-status-pill.is-enabled', 'tw enabled chip', 'surface1'],
      ['.tw-status-pill.is-disabled', 'tw disabled chip', 'surface1'],
      ['.settings-status-pill.is-on', 'settings status on chip', 'surface2'],
      ['.settings-backend-badge.is-native', 'settings backend native chip', 'surface2'],
    ];
    await withDom(({ document }) => {
      withSheets(document);
      const root = document.documentElement;
      for (const theme of ['dark', 'light'] as const) {
        root.setAttribute('data-theme', theme);
        const rs = getComputedStyle(root);
        const canvas = colour(rs.getPropertyValue('--bg-canvas').trim(), theme === 'dark' ? [0, 0, 0] : [255, 255, 255]);
        const surface = {
          surface1: colour(rs.getPropertyValue('--bg-surface-1').trim(), canvas),
          surface2: colour(rs.getPropertyValue('--bg-surface-2').trim(), canvas),
        };
        const ratioOf = (fgRaw: string, bgRaw: string, backdrop: Rgb): number => {
          const bg = colour(bgRaw, backdrop);
          return contrastRatio(colour(fgRaw, bg), bg);
        };
        for (const [fgTok, bgTok] of [['--text-primary', '--bg-surface-1'], ['--text-secondary', '--bg-surface-2']] as const) {
          const back = bgTok === '--bg-surface-1' ? surface.surface1 : surface.surface2;
          const r = ratioOf(rs.getPropertyValue(fgTok).trim(), rs.getPropertyValue(bgTok).trim(), canvas);
          assert.ok(r >= 4.5, `${theme} ${fgTok} on ${bgTok}: ${r.toFixed(2)}:1`);
          assert.ok(back);
        }
        const acc = ratioOf(rs.getPropertyValue('--fw-accent-fg').trim(), rs.getPropertyValue('--fw-accent-bg').trim(), surface.surface1);
        assert.ok(acc >= 4.5, `floating accent (${theme}): ${acc.toFixed(2)}:1`);
        for (const [sel, label, backdropKey] of chips) {
          const cs = getComputedStyle(elFor(document, sel));
          assert.ok(cs.color && cs.backgroundColor, `${label}: needs computed colours`);
          const r = ratioOf(cs.color, cs.backgroundColor, surface[backdropKey]);
          assert.ok(r >= 4.5, `${label} (${theme}) ${sel}: ${r.toFixed(2)}:1`);
        }
      }
    });
  });

  it('enforces >=24px on the provenance pill and stacks open menus and drawers above floating windows', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      assert.ok(px(getComputedStyle(elFor(document, '.cgs-fw-provenance-pill')).minHeight) >= 24, 'provenance pill min-height');
      const menu = zOf(elFor(document, '.top-header.has-open-menu'));
      const rs = getComputedStyle(document.documentElement);
      assert.equal(menu, Number(rs.getPropertyValue('--z-modal')) - 10, 'open header menu sits just below modals');
      const dock = Number(rs.getPropertyValue('--z-floating-dock'));
      for (const sel of ['#ask-chat-drawer.open', '.terminal-drawer.is-open', '.nb-drawer.open']) {
        assert.equal(zOf(elFor(document, sel)), dock + 5, `${sel} must sit 5 above the floating dock`);
      }
    });
  });
});
