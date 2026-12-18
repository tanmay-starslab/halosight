/**
 * Computed-style replacements for source-grep tests that lived in studioCssAudit.test.ts (#2876).
 * The real stylesheets are applied to a happy-dom document and cascade-resolved values are asserted:
 * theme aliases, light-theme token contrast and the light-theme contrast overrides of three modals.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';

type Rgb = [number, number, number];

const SHEETS = ['studio.css', 'emcee-dynesty-toolkit-modal.css', 'athena-toolkit-modal.css', 'multi-sim-compare-modal.css'];

function withSheets(document: Document): void {
  for (const f of SHEETS) {
    const style = document.createElement('style');
    style.textContent = readFileSync(resolve(process.cwd(), 'src/styles', f), 'utf8');
    document.head.appendChild(style);
  }
}

/** Parse #rrggbb or rgb[a](); alpha is returned so callers can composite. */
function parse(raw: string): [number, number, number, number] {
  const v = raw.trim();
  const hex = v.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as [number, number, number, number];
  const m = v.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  assert.ok(m, `unparseable colour "${raw}"`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

const over = (raw: string, bg: Rgb): Rgb => {
  const [r, g, b, a] = parse(raw);
  return [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
};

const lum = ([r, g, b]: Rgb): number => {
  const l = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : Math.pow((c / 255 + 0.055) / 1.055, 2.4));
  return 0.2126 * l(r) + 0.7152 * l(g) + 0.0722 * l(b);
};
const ratio = (a: Rgb, b: Rgb): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

/** Nest elements: build('.a', '.b.c') returns the innermost element of <.a><.b class=c/></.a>. */
function nest(document: Document, ...compounds: string[]): HTMLElement {
  let parent: HTMLElement = document.body;
  for (const c of compounds) {
    const tag = c.match(/^[a-z]+/)?.[0] ?? 'div';
    const el = document.createElement(tag);
    el.className = Array.from(c.matchAll(/\.([\w-]+)/g)).map((m) => m[1]).join(' ');
    const role = c.match(/\[role="(\w+)"\]/)?.[1];
    if (role) el.setAttribute('role', role);
    parent.appendChild(el);
    parent = el;
  }
  return parent;
}

describe('studio.css theme tokens and modal overrides (computed style)', () => {
  it('resolves the theme variable aliases in both themes', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      const root = document.documentElement;
      const aliases: Array<[string, string]> = [
        ['--bg-panel', '--bg-surface-solid'],
        ['--bg-surface-1', '--bg-surface'],
        ['--surface-2', '--bg-surface-2'],
        ['--border-subtle', '--border-hairline'],
        ['--shadow-lg', '--shadow-modal'],
        ['--ease-out', '--ease-flow'],
      ];
      for (const theme of ['dark', 'light']) {
        root.setAttribute('data-theme', theme);
        const cs = getComputedStyle(root);
        for (const [alias, target] of aliases) {
          const want = cs.getPropertyValue(target).trim();
          assert.ok(want !== '', `${target} must resolve (${theme})`);
          assert.equal(cs.getPropertyValue(alias).trim(), want, `${alias} must equal ${target} (${theme})`);
        }
      }
    });
  });

  it('keeps light-theme --gold and --emerald at 4.5:1 on canvas, surface-2 and solid surface', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      document.documentElement.setAttribute('data-theme', 'light');
      const cs = getComputedStyle(document.documentElement);
      const canvas = over(cs.getPropertyValue('--bg-canvas'), [255, 255, 255]);
      const bgs: Array<[string, Rgb]> = [
        ['--bg-canvas', canvas],
        ['--bg-surface-2', over(cs.getPropertyValue('--bg-surface-2'), canvas)],
        ['--bg-surface-solid', over(cs.getPropertyValue('--bg-surface-solid'), canvas)],
      ];
      for (const fg of ['--gold', '--emerald']) {
        for (const [name, bg] of bgs) {
          const r = ratio(over(cs.getPropertyValue(fg), bg), bg);
          assert.ok(r >= 4.5, `light ${fg} on ${name} is ${r.toFixed(2)}:1`);
        }
      }
    });
  });

  it('gives the emcee/dynesty modal theme surfaces and a 4.5:1 light active tab', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      const root = document.documentElement;
      root.setAttribute('data-theme', 'dark');
      const rs = getComputedStyle(root);
      const same = (el: HTMLElement, token: string, prop: 'backgroundColor') =>
        assert.equal(getComputedStyle(el)[prop], rs.getPropertyValue(token).trim(), `${el.className} ${prop} must be ${token}`);
      same(nest(document, '.emcee-dynesty-overlay'), '--modal-scrim', 'backgroundColor');
      same(nest(document, '.emcee-dynesty-dialog'), '--bg-surface-solid', 'backgroundColor');
      same(nest(document, '.emcee-dynesty-main', '.kpi-card'), '--bg-surface-2', 'backgroundColor');
      same(nest(document, '.emcee-dynesty-panels', '.code-preview'), '--bg-canvas', 'backgroundColor');

      root.setAttribute('data-theme', 'light');
      const ls = getComputedStyle(root);
      const solid = over(ls.getPropertyValue('--bg-surface-solid'), over(ls.getPropertyValue('--bg-canvas'), [255, 255, 255]));
      const tab = nest(document, '.emcee-dynesty-main', '.tablist-bar', 'button[role="tab"].active');
      const r = ratio(over(getComputedStyle(tab).color, solid), solid);
      assert.ok(r >= 4.5, `light active tab is ${r.toFixed(2)}:1`);
    });
  });

  it('keeps light-theme .athena-status-bar.is-error and .ms-header-icon at 4.5:1', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      const root = document.documentElement;
      root.setAttribute('data-theme', 'light');
      const cs = getComputedStyle(root);
      const canvas = over(cs.getPropertyValue('--bg-canvas'), [255, 255, 255]);
      const surface2: Rgb = over('rgba(233, 233, 226, 0.94)', canvas);
      for (const compound of ['.athena-status-bar.is-error', '.ms-header-icon']) {
        const el = nest(document, compound);
        const r = ratio(over(getComputedStyle(el).color, surface2), surface2);
        assert.ok(r >= 4.5, `light ${compound} is ${r.toFixed(2)}:1`);
      }
    });
  });
});
