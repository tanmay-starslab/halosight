/**
 * Computed-style replacements for source-grep tests that lived in studioCssAudit.test.ts (#2876).
 * The real stylesheets are applied to a happy-dom document and cascade-resolved values are asserted:
 * theme aliases, light/dark token and CVD contrast, monotonic z-index tiers, grid/flex overflow
 * guards, drawer positioning, badge/pill/status contrast, and plotTheme light tokens.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ensureCambClassToolkitStyles } from '../../components/CambClassToolkitModal';
import { ensureEazySextractorStyles } from '../../components/EazySextractorToolkitModal';
import { ensureFitsWorkspaceStyles } from '../../components/FitsWorkspace';
import { ensureZoomStyles } from '../../components/IonZoomModal';
import { ensureObsOverlayStyles } from '../../components/ObsOverlayPicker';
import { ensurePynbodyToolkitStyles } from '../../components/PynbodyToolkitModal';
import { ensureRamsesToolkitStyles } from '../../components/RamsesToolkitModal';
import { injectRockstarToolkitStyles } from '../../components/RockstarToolkitModal';
import { ensureVpfitStyles } from '../../components/VpfitToolkitModal';
import { withDom } from '../../test/domHarness';
import { getPlotTheme } from '../../utils/plotTheme';

type Rgb = [number, number, number];

const STYLES_DIR = resolve(process.cwd(), 'src/styles');

const SHEETS = [
  'studio.css',
  'emcee-dynesty-toolkit-modal.css',
  'athena-toolkit-modal.css',
  'multi-sim-compare-modal.css',
];

function loadSheets(document: Document, files: readonly string[]): void {
  for (const f of files) {
    const style = document.createElement('style');
    style.textContent = readFileSync(resolve(STYLES_DIR, f), 'utf8');
    document.head.appendChild(style);
  }
}

function withSheets(document: Document): void {
  loadSheets(document, SHEETS);
}

/** Parse #rrggbb, transparent, or rgb[a](); alpha is returned so callers can composite. */
function parse(raw: string): [number, number, number, number] {
  const v = raw.trim().toLowerCase();
  if (v === 'transparent' || v === '') return [0, 0, 0, 0];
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

const assertMinWidthZero = (el: HTMLElement, label: string) => {
  const mv = getComputedStyle(el).minWidth;
  assert.ok(mv === '0' || mv === '0px', `${label} min-width must be 0, got "${mv}"`);
};

/** Nest elements: nest(document, '.a', '.b.c') returns the innermost element of <.a><.b class=c/></.a>. */
function nest(document: Document, ...compounds: string[]): HTMLElement {
  let parent: HTMLElement = document.body;
  for (const c of compounds) {
    const tag = c.match(/^[a-z]+/)?.[0] ?? 'div';
    const el = document.createElement(tag);
    el.className = Array.from(c.matchAll(/\.([\w-]+)/g)).map((m) => m[1]).join(' ');
    for (const m of c.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      el.setAttribute(m[1], m[2] ?? '');
    }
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

  it('enforces a monotonic z-index scale across mounted drawers, menus, modals, palette, DnD overlay, toast, and tooltip', async () => {
    await withDom(({ document }) => {
      const allCss = readdirSync(STYLES_DIR)
        .filter((name) => name.endsWith('.css'))
        .sort();
      loadSheets(document, ['studio.css', ...allCss.filter((name) => name !== 'studio.css')]);
      const cs = getComputedStyle(document.documentElement);
      const zDrawer = Number(cs.getPropertyValue('--z-drawer').trim());
      const zMenu = Number(cs.getPropertyValue('--z-menu').trim());
      const zModal = Number(cs.getPropertyValue('--z-modal').trim());
      const zModalTop = Number(cs.getPropertyValue('--z-modal-top').trim());
      const zPalette = Number(cs.getPropertyValue('--z-palette').trim());
      const zDnd = Number(cs.getPropertyValue('--z-dnd').trim());
      const zToast = Number(cs.getPropertyValue('--z-toast').trim());
      const zTooltip = Number(cs.getPropertyValue('--z-tooltip').trim());

      assert.ok(zDrawer < zMenu, 'drawers must stack below menus');
      assert.ok(zMenu < zModal, 'menus must stack below modals');
      assert.ok(zModal < zModalTop, 'standard modals must stack below top/nested modals');
      assert.ok(zModalTop < zPalette, 'modals must stack below Command Palette');
      assert.ok(zPalette < zDnd, 'Command Palette must stack below DnD overlay');
      assert.ok(zDnd < zToast, 'DnD overlay must stack below global toast');
      assert.ok(zToast < zTooltip, 'global toast must stack below unified tooltip');

      const expectZ = (sel: string, expected: number) => {
        const el = nest(document, sel);
        assert.equal(Number(getComputedStyle(el).zIndex), expected, `${sel} computed z-index must equal ${expected}`);
      };

      for (const sel of ['.nb-drawer', '.terminal-drawer', '.wf-stepper']) {
        expectZ(sel, zDrawer);
      }
      expectZ('.local-survey-menu', zMenu);
      for (const sel of [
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
      ]) {
        expectZ(sel, zModal);
      }
      expectZ('.ion-zoom-backdrop', zModalTop);
      expectZ('.palette-backdrop', zPalette);
      expectZ('.cgs-dnd-overlay', zDnd);
      expectZ('.cgs-toast', zToast);
      expectZ('.cgs-tooltip-card', zTooltip);
    });
  });

  it('prevents 1fr grid overflow clipping in .radex-body and .emcee-dynesty-body', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'radex-toolkit-modal.css', 'emcee-dynesty-toolkit-modal.css']);
      const radexMain = nest(document, '.radex-body', '.radex-main');
      const radexBody = radexMain.parentElement!;
      assert.equal(getComputedStyle(radexBody).gridTemplateColumns, '270px minmax(0, 1fr)');
      assertMinWidthZero(radexMain, '.radex-main');

      const emceeMain = nest(document, '.emcee-dynesty-body', '.emcee-dynesty-main');
      const emceeBody = emceeMain.parentElement!;
      assert.equal(getComputedStyle(emceeBody).gridTemplateColumns, '280px minmax(0, 1fr)');
      assertMinWidthZero(emceeMain, '.emcee-dynesty-main');
    });
  });

  it('resolves base theme-aware .modal-card and .modal-card > .modal-header styles in both themes', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'modal-backdrop-shell.css']);
      const root = document.documentElement;
      const header = nest(document, '.modal-card', '.modal-header');
      const card = header.parentElement!;

      for (const theme of ['dark', 'light']) {
        root.setAttribute('data-theme', theme);
        const rs = getComputedStyle(root);
        const csCard = getComputedStyle(card);
        const csHeader = getComputedStyle(header);
        assert.equal(csCard.backgroundColor, rs.getPropertyValue('--bg-surface-solid').trim(), `${theme} .modal-card bg`);
        assert.equal(csCard.color, rs.getPropertyValue('--text-primary').trim(), `${theme} .modal-card color`);
        assert.equal(csCard.borderRadius, '14px');
        assert.equal(csCard.overflow, 'hidden');
        assert.equal(csCard.borderTopWidth, '1px');
        assert.equal(csCard.borderTopStyle, 'solid', `${theme} .modal-card borderTopStyle`);
        assert.equal(csCard.borderTopColor, rs.getPropertyValue('--border-strong').trim(), `${theme} .modal-card borderTopColor`);
        assert.equal(csCard.boxShadow, rs.getPropertyValue('--shadow-modal').trim(), `${theme} .modal-card boxShadow`);
        assert.equal(csHeader.backgroundColor, rs.getPropertyValue('--bg-chrome').trim(), `${theme} .modal-header bg`);
        assert.equal(csHeader.paddingTop, '12px');
        assert.equal(csHeader.paddingRight, '16px');
        assert.equal(csHeader.paddingBottom, '12px');
        assert.equal(csHeader.paddingLeft, '16px');
        assert.equal(csHeader.borderBottomWidth, '1px');
        assert.equal(csHeader.borderBottomStyle, 'solid', `${theme} .modal-header borderBottomStyle`);
        assert.equal(csHeader.borderBottomColor, rs.getPropertyValue('--border-hairline').trim(), `${theme} .modal-header borderBottomColor`);
      }
    });
  });

  it('resolves --accent-primary, --accent-primary-text, --bg-elevated, --bg-input, and CVD tokens with WCAG AA contrast', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'home-calm-graphite.css']);
      const root = document.documentElement;
      const white: Rgb = [255, 255, 255];

      root.setAttribute('data-theme', 'dark');
      const ds = getComputedStyle(root);
      assert.equal(ds.getPropertyValue('--bg-elevated').trim(), ds.getPropertyValue('--bg-surface-2').trim());
      assert.equal(ds.getPropertyValue('--bg-input').trim(), ds.getPropertyValue('--bg-surface-2').trim());
      const darkAccent = over(ds.getPropertyValue('--accent-primary'), [0, 0, 0]);
      assert.ok(ratio(white, darkAccent) >= 4.5, `dark --accent-primary contrast ${ratio(white, darkAccent).toFixed(2)}:1`);
      const darkAccentText = over(ds.getPropertyValue('--accent-primary-text'), [0, 0, 0]);
      for (const bgVar of ['--bg-card', '--bg-surface', '--bg-rail', '--calm-surface']) {
        const bg = over(ds.getPropertyValue(bgVar), [0, 0, 0]);
        const r = ratio(darkAccentText, bg);
        assert.ok(r >= 4.5, `dark --accent-primary-text on ${bgVar} is ${r.toFixed(2)}:1`);
      }

      root.setAttribute('data-theme', 'light');
      const ls = getComputedStyle(root);
      assert.equal(ls.getPropertyValue('--bg-elevated').trim(), ls.getPropertyValue('--bg-surface-2').trim());
      assert.equal(ls.getPropertyValue('--bg-input').trim(), '#ffffff');
      const lightAccent = over(ls.getPropertyValue('--accent-primary'), [255, 255, 255]);
      assert.ok(ratio(white, lightAccent) >= 4.5, `light --accent-primary contrast ${ratio(white, lightAccent).toFixed(2)}:1`);
      const lightAccentText = over(ls.getPropertyValue('--accent-primary-text'), [255, 255, 255]);
      for (const bgVar of ['--bg-card', '--bg-surface', '--bg-rail']) {
        const bg = over(ls.getPropertyValue(bgVar), [255, 255, 255]);
        const r = ratio(lightAccentText, bg);
        assert.ok(r >= 4.5, `light --accent-primary-text on ${bgVar} is ${r.toFixed(2)}:1`);
      }

      const cvdTokens = [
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
      ] as const;
      const nonCvdBaseline: Record<'dark' | 'light', Record<string, string>> = {
        dark: Object.fromEntries(cvdTokens.map((t) => [t, ds.getPropertyValue(t).trim()])),
        light: Object.fromEntries(cvdTokens.map((t) => [t, ls.getPropertyValue(t).trim()])),
      };

      root.setAttribute('data-cvd', 'true');
      for (const theme of ['dark', 'light'] as const) {
        root.setAttribute('data-theme', theme);
        const cs = getComputedStyle(root);
        for (const token of cvdTokens) {
          const cvdVal = cs.getPropertyValue(token).trim();
          assert.ok(cvdVal !== '', `CVD ${theme} ${token} must resolve`);
          assert.notEqual(
            cvdVal,
            nonCvdBaseline[theme][token],
            `CVD ${theme} ${token} must override non-CVD baseline (${nonCvdBaseline[theme][token]})`,
          );
        }
        const cvdBtn = over(cs.getPropertyValue('--accent-primary'), theme === 'dark' ? [0, 0, 0] : [255, 255, 255]);
        assert.ok(ratio(white, cvdBtn) >= 4.5, `${theme} CVD --accent-primary contrast ${ratio(white, cvdBtn).toFixed(2)}:1`);
      }
      root.setAttribute('data-theme', 'dark');
      const darkCvdCs = getComputedStyle(root);
      const darkCvdFg = over(darkCvdCs.getPropertyValue('--accent-primary-text'), [0, 0, 0]);
      const darkCard = over(darkCvdCs.getPropertyValue('--bg-card'), [0, 0, 0]);
      assert.ok(ratio(darkCvdFg, darkCard) >= 4.5, `dark CVD --accent-primary-text on --bg-card is ${ratio(darkCvdFg, darkCard).toFixed(2)}:1`);
    });
  });

  it('prevents horizontal clipping in .labs-hub-controls and .labs-hub-search-wrap', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'labs-hub-modal.css']);
      const searchWrap = nest(document, '.labs-hub-controls', '.labs-hub-search-wrap');
      const controls = searchWrap.parentElement!;
      const csCtrl = getComputedStyle(controls);
      const csWrap = getComputedStyle(searchWrap);
      assert.equal(csCtrl.flexWrap, 'wrap');
      assertMinWidthZero(controls, '.labs-hub-controls');
      assert.equal(csWrap.flexGrow, '1');
      assert.equal(csWrap.flexShrink, '1');
      assert.equal(csWrap.flexBasis, '180px');
      assertMinWidthZero(searchWrap, '.labs-hub-search-wrap');
      assert.equal(csWrap.maxWidth, '340px');
    });
  });

  it('prevents 1fr grid clipping and resolves theme-aware code preview surface in Enzo/Grackle modal', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'enzo-grackle-toolkit-modal.css']);
      const root = document.documentElement;
      assert.equal(getComputedStyle(nest(document, '.enzo-body')).gridTemplateColumns, '290px minmax(0, 1fr)');
      assert.equal(getComputedStyle(nest(document, '.enzo-amr-grid')).gridTemplateColumns, 'minmax(0, 1fr) minmax(0, 1fr)');
      assertMinWidthZero(nest(document, '.enzo-amr-table-wrap'), '.enzo-amr-table-wrap');
      assertMinWidthZero(nest(document, '.enzo-export-wrap'), '.enzo-export-wrap');

      const codePre = nest(document, '.enzo-code-pre');
      for (const theme of ['dark', 'light']) {
        root.setAttribute('data-theme', theme);
        const rs = getComputedStyle(root);
        const cs = getComputedStyle(codePre);
        assert.equal(cs.backgroundColor, rs.getPropertyValue('--bg-canvas').trim(), `${theme} .enzo-code-pre bg`);
        assert.equal(cs.borderTopWidth, '1px');
        assert.equal(cs.borderTopStyle, 'solid', `${theme} .enzo-code-pre borderTopStyle`);
        assert.equal(cs.borderTopColor, rs.getPropertyValue('--border-hairline').trim(), `${theme} .enzo-code-pre borderTopColor`);
      }
    });
  });

  it('positions .terminal-drawer above .status-bar without overlap', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'terminal-drawer.css']);
      const drawer = nest(document, '.terminal-drawer');
      const bottomPx = parseFloat(getComputedStyle(drawer).bottom);
      assert.ok(Number.isFinite(bottomPx) && bottomPx >= 32, `Expected .terminal-drawer bottom >= 32px, got ${bottomPx}`);
    });
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) contrast for Light Mode .arepo-badge-major and .arepo-badge-minor', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'arepo-sublink-toolkit-modal.css']);
      document.documentElement.setAttribute('data-theme', 'light');
      const canvas = over(getComputedStyle(document.documentElement).getPropertyValue('--bg-canvas'), [255, 255, 255]);
      for (const cls of ['.arepo-badge-major', '.arepo-badge-minor']) {
        const el = nest(document, cls);
        const cs = getComputedStyle(el);
        const bg = over(cs.backgroundColor, canvas);
        const fg = over(cs.color, bg);
        const r = ratio(fg, bg);
        assert.ok(r >= 4.5, `light ${cls} contrast is ${r.toFixed(2)}:1`);
      }
    });
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) contrast for all Science Lab pills on standard and active rows in Dark and Light themes', async () => {
    await withDom(({ document }) => {
      loadSheets(document, [
        'studio.css',
        'accent-themes-optional.css',
        'blazar-neutrino-modal.css',
        'neutron-star-modal.css',
        'xray-binary-modal.css',
        'habitability-ebm-modal.css',
        'grb-afterglow-modal.css',
        'pdr-astrochem-modal.css',
        'stellar-wind-modal.css',
      ]);
      const root = document.documentElement;
      const pillSelectors = [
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
      const accents = [null, 'sapphire', 'crimson', 'solar', 'emerald', 'amethyst', 'graphite'] as const;

      for (const theme of ['dark', 'light'] as const) {
        const baseRowBg: Rgb = theme === 'dark' ? [26, 28, 36] : [255, 255, 255];
        const rowSurfaces: Array<[string, Rgb]> = [[`${theme}-standard`, baseRowBg]];
        let defaultAccentSoft = '';
        for (const accent of accents) {
          root.setAttribute('data-theme', theme);
          if (accent) root.setAttribute('data-accent-theme', accent);
          else root.removeAttribute('data-accent-theme');
          const accentSoft = getComputedStyle(root).getPropertyValue('--accent-soft').trim();
          if (accent === null) {
            defaultAccentSoft = accentSoft;
          } else {
            assert.notEqual(accentSoft, defaultAccentSoft, `${theme} accent '${accent}' must override --accent-soft`);
          }
          rowSurfaces.push([`${theme}-${accent ?? 'default'}-active`, over(accentSoft, baseRowBg)]);
        }

        root.setAttribute('data-theme', theme);
        root.removeAttribute('data-accent-theme');
        for (const sel of pillSelectors) {
          const pill = nest(document, sel);
          const cs = getComputedStyle(pill);
          for (const [surfaceName, rowBg] of rowSurfaces) {
            const effBg = over(cs.backgroundColor, rowBg);
            const fg = over(cs.color, effBg);
            const r = ratio(fg, effBg);
            assert.ok(r >= 4.5, `Expected >= 4.5:1 for ${sel} on ${surfaceName}, got ${r.toFixed(2)}:1`);
          }
        }
      }

      // Runtime check on getPlotTheme(true) light tokens (replacing source regex over LIGHT_PLOT_THEME)
      const lightPlot = getPlotTheme(true);
      const lightBase: Rgb = [255, 255, 255];
      root.setAttribute('data-theme', 'light');
      const lightSurfaces: Array<[string, Rgb]> = [['light-standard', lightBase]];
      for (const accent of accents) {
        if (accent) root.setAttribute('data-accent-theme', accent);
        else root.removeAttribute('data-accent-theme');
        lightSurfaces.push([`light-${accent ?? 'default'}-active`, over(getComputedStyle(root).getPropertyValue('--accent-soft'), lightBase)]);
      }
      for (const token of ['emerald', 'amber'] as const) {
        const fg = over(lightPlot[token], lightBase);
        for (const [surfaceName, rowBg] of lightSurfaces) {
          const r = ratio(fg, rowBg);
          assert.ok(r >= 4.5, `Expected >= 4.5:1 for getPlotTheme(true).${token} on ${surfaceName}, got ${r.toFixed(2)}:1`);
        }
      }
    });
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) Light Mode contrast on status/error tokens across modal stylesheets', async () => {
    await withDom(({ document }) => {
      loadSheets(document, [
        'studio.css',
        'bayesian-absorber-modal.css',
        'enzo-grackle-toolkit-modal.css',
        'help-modal.css',
        'radex-toolkit-modal.css',
      ]);
      const root = document.documentElement;
      root.setAttribute('data-theme', 'light');
      const csRoot = getComputedStyle(root);
      const canvas = over(csRoot.getPropertyValue('--bg-canvas'), [255, 255, 255]);
      const lightSolid = over(csRoot.getPropertyValue('--bg-surface-solid'), canvas);
      const surface2 = over('rgba(233, 233, 226, 0.94)', canvas);

      for (const sel of [
        '.ba-status-pill.is-err',
        '.enzo-icon',
        '.help-cache-feedback.is-error',
        '.radex-status-line.is-warning',
      ]) {
        const el = nest(document, sel);
        const cs = getComputedStyle(el);
        const bgSolid = over(cs.backgroundColor, lightSolid);
        const bgSurf2 = over(cs.backgroundColor, surface2);
        const rSolid = ratio(over(cs.color, bgSolid), bgSolid);
        const rSurf2 = ratio(over(cs.color, bgSurf2), bgSurf2);
        assert.ok(
          rSolid >= 4.5 && rSurf2 >= 4.5,
          `Expected >= 4.5:1 Light Mode contrast for ${sel}, got solid=${rSolid.toFixed(2)}:1, surface2=${rSurf2.toFixed(2)}:1`,
        );
      }
    });
  });

  it('gives FitsWorkspace PV panel and canvas wrapper non-zero heights across desktop and compact viewports', async () => {
    for (const [width, height, expectedH, expectedMinH] of [
      [900, 900, '168px', '136px'],
      [900, 720, '136px', '112px'],
      [900, 640, '112px', '96px'],
    ] as const) {
      await withDom(
        ({ document }) => {
          loadSheets(document, ['studio.css', 'observatory-2d-inspector.css']);
          ensureFitsWorkspaceStyles();
          const fitsStyleText = document.getElementById('cgs-fits-workspace-styles')?.textContent ?? '';
          assert.match(fitsStyleText, /\.cgs-fits-body\s*>\s*\.obs2d-pv-panel\s*\{[^}]*height:\s*clamp\(/);
          const pv = nest(document, '.cgs-fits-body', '.obs2d-pv-panel');
          assert.equal(getComputedStyle(pv).minHeight, '140px');
          const pvVisible = nest(document, '.cgs-fits-body', '.obs2d-pv-panel.visible');
          const csVisible = getComputedStyle(pvVisible);
          assert.equal(csVisible.height, expectedH, `${width}x${height} visible PV height`);
          assert.equal(csVisible.minHeight, expectedMinH, `${width}x${height} visible PV minHeight`);
          const canvasWrap = nest(document, '.obs2d-pv-panel.visible', '.obs2d-pv-canvas-wrap');
          const csWrap = getComputedStyle(canvasWrap);
          assert.equal(csWrap.flexGrow, '1');
          assert.equal(csWrap.flexShrink, '1');
          assert.equal(csWrap.minHeight, '96px');
        },
        { width, height },
      );
    }

    await withDom(
      ({ document }) => {
        loadSheets(document, ['studio.css', 'observatory-2d-inspector.css']);
        ensureFitsWorkspaceStyles();
        const pvVisible = nest(document, '.cgs-fits-body', '.obs2d-pv-panel.visible');
        const cs = getComputedStyle(pvVisible);
        assert.equal(cs.minHeight, '136px');
        assert.equal(cs.gridColumn, '3');
        assert.equal(cs.gridRow, '2');
      },
      { width: 1440, height: 900 },
    );
  });

  it('wraps Spectra primary toolbar cleanly and activates compact 1360px rules above 1180px', async () => {
    await withDom(
      ({ document }) => {
        loadSheets(document, ['studio.css', 'spectra-observatory.css']);
        const row = nest(document, '.studio-shell', '.spectra-row-primary');
        const csRow = getComputedStyle(row);
        assert.equal(csRow.overflowX, 'auto');
        assert.equal(csRow.scrollbarWidth, 'none');
        assert.equal(csRow.flexWrap, 'wrap');
        assertMinWidthZero(row, '.spectra-row-primary');
        const scrubber = nest(document, '.spectra-scrubber-group');
        assertMinWidthZero(scrubber, '.spectra-scrubber-group');
        assert.equal(getComputedStyle(scrubber).flexShrink, '1');
        const seg = nest(document, '.studio-shell', '.spectra-view-tabs', 'button.segmented-btn');
        assert.equal(getComputedStyle(seg).height, '30px');
      },
      { width: 1440, height: 900 },
    );

    // Proves compact breakpoint widened from 1180px to 1360px (triggers at 1350px and 1280px)
    for (const width of [1350, 1280]) {
      await withDom(
        ({ document }) => {
          loadSheets(document, ['studio.css', 'spectra-observatory.css']);
          const row = nest(document, '.studio-shell', '.spectra-row-primary');
          assert.equal(getComputedStyle(row).flexWrap, 'wrap', `width=${width} must not revert to nowrap`);
          const seg = nest(document, '.studio-shell', '.spectra-view-tabs', 'button.segmented-btn');
          const csSeg = getComputedStyle(seg);
          assert.equal(csSeg.height, '24px', `width=${width} segmented-btn height`);
          assert.equal(csSeg.paddingLeft, '5px', `width=${width} segmented-btn paddingLeft`);
          assert.equal(csSeg.fontSize, '11px', `width=${width} segmented-btn fontSize`);
          const barToggle = nest(document, '.studio-shell', 'button.spectra-bar-toggle');
          const csToggle = getComputedStyle(barToggle);
          assert.equal(csToggle.paddingLeft, '6px', `width=${width} spectra-bar-toggle paddingLeft`);
          assert.equal(csToggle.gap, '3px', `width=${width} spectra-bar-toggle gap`);
        },
        { width, height: 800 },
      );
    }
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) Dark Mode contrast on EazySextractor .ezs-tab.active', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      ensureEazySextractorStyles();
      document.documentElement.setAttribute('data-theme', 'dark');
      const tab = nest(document, 'button.ezs-tab.active');
      const cs = getComputedStyle(tab);
      assert.ok(parse(cs.backgroundColor)[3] > 0, `Expected non-transparent .ezs-tab.active background, got "${cs.backgroundColor}"`);
      const bg = over(cs.backgroundColor, [0, 0, 0]);
      const fg = over(cs.color, bg);
      const r = ratio(fg, bg);
      assert.ok(r >= 4.5, `Expected Dark Mode .ezs-tab.active contrast >= 4.5:1, got ${r.toFixed(2)}:1`);
    });
  });

  it('applies Light Mode theme overrides with >= 4.5:1 active tab contrast in Rockstar and Pynbody modals', async () => {
    await withDom(({ document }) => {
      withSheets(document);
      injectRockstarToolkitStyles();
      ensurePynbodyToolkitStyles();
      const root = document.documentElement;
      // Clear mounted probes between theme passes: happy-dom caches computed styles across ancestor data-theme changes.
      const sample = (selectors: string[]) => {
        document.body.replaceChildren();
        return selectors.map((sel) => {
          const el = nest(document, sel);
          const cs = getComputedStyle(el);
          return [sel, `${cs.backgroundColor}|${cs.color}|${cs.borderTopColor}`] as const;
        });
      };

      const rockstarSels = [
        '.rockstar-tk-header',
        '.rockstar-tk-sidebar',
        '.rockstar-tk-kpi',
        'button.rockstar-tk-btn',
        '.rockstar-tk-table th',
        '.rockstar-tk-code',
        'button.rockstar-tk-tab[aria-selected="true"]',
      ];
      const pynbodySels = [
        '.pynbody-tk-header',
        'button.pynbody-tk-btn',
        '.pynbody-tk-canvas-box',
        '.pynbody-tk-canvas-title',
        '.pynbody-tk-code',
        'button.pynbody-tk-tab[aria-selected="true"]',
      ];

      root.setAttribute('data-theme', 'dark');
      const darkRockstar = new Map(sample(rockstarSels));
      const darkPynbody = new Map(sample(pynbodySels));

      root.setAttribute('data-theme', 'light');
      for (const [sel, val] of sample(rockstarSels)) {
        assert.notEqual(val, darkRockstar.get(sel), `Expected Light Mode override for ${sel}`);
      }
      for (const [sel, val] of sample(pynbodySels)) {
        assert.notEqual(val, darkPynbody.get(sel), `Expected Light Mode override for ${sel}`);
      }

      const rs = getComputedStyle(root);
      const canvas = over(rs.getPropertyValue('--bg-canvas'), [255, 255, 255]);
      const lightSolid = over(rs.getPropertyValue('--bg-surface-solid'), canvas);
      for (const sel of ['button.rockstar-tk-tab[aria-selected="true"]', 'button.pynbody-tk-tab[aria-selected="true"]']) {
        const cs = getComputedStyle(nest(document, sel));
        const bg = over(cs.backgroundColor, lightSolid);
        const r = ratio(over(cs.color, bg), bg);
        assert.ok(r >= 4.5, `Expected Light Mode ${sel} contrast >= 4.5:1, got ${r.toFixed(2)}:1`);
      }
    });
  });

  it('resolves monotonic z-index tiers and IonZoom backdropFilter on component-injected modal and popover shells', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'modal-backdrop-shell.css']);
      ensureRamsesToolkitStyles();
      ensureObsOverlayStyles();
      ensureZoomStyles();

      const csRoot = getComputedStyle(document.documentElement);
      const zModal = Number(csRoot.getPropertyValue('--z-modal').trim());
      const zModalTop = Number(csRoot.getPropertyValue('--z-modal-top').trim());

      assert.equal(Number(getComputedStyle(nest(document, '.modal-overlay')).zIndex), zModal);
      assert.equal(Number(getComputedStyle(nest(document, '.ramses-backdrop')).zIndex), zModal);
      assert.equal(Number(getComputedStyle(nest(document, '.obs-popover')).zIndex), zModalTop);
      assert.equal(Number(getComputedStyle(nest(document, '.obs-upload-backdrop')).zIndex), zModalTop);
      const ionZoomCs = getComputedStyle(nest(document, '.ion-zoom-backdrop'));
      assert.equal(Number(ionZoomCs.zIndex), zModalTop);
      assert.equal(ionZoomCs.backdropFilter, 'none');
    });
  });

  it('prevents 1024px-1280px split grid clipping and preserves Light Mode contrast in CambClass and Vpfit modals', async () => {
    await withDom(
      ({ document }) => {
        withSheets(document);
        ensureCambClassToolkitStyles();
        ensureVpfitStyles();
        const root = document.documentElement;

        assert.equal(getComputedStyle(nest(document, '.camb-modal-body')).gridTemplateColumns, '310px minmax(0, 1fr)');
        assertMinWidthZero(nest(document, '.camb-main'), '.camb-main');
        assert.equal(getComputedStyle(nest(document, '.camb-tabs')).flexWrap, 'wrap');
        assert.equal(getComputedStyle(nest(document, '.camb-table-wrap')).overflowX, 'auto');

        assert.equal(getComputedStyle(nest(document, '.vpfit-body')).gridTemplateColumns, 'minmax(430px, 46%) minmax(0, 1fr)');
        assertMinWidthZero(nest(document, '.vpfit-left'), '.vpfit-left');
        assertMinWidthZero(nest(document, '.vpfit-right'), '.vpfit-right');

        root.setAttribute('data-theme', 'dark');
        const darkWrapBg = getComputedStyle(nest(document, '.camb-canvas-wrap')).backgroundColor;
        root.setAttribute('data-theme', 'light');
        assert.notEqual(getComputedStyle(nest(document, '.camb-canvas-wrap')).backgroundColor, darkWrapBg);

        const rs = getComputedStyle(root);
        const canvas = over(rs.getPropertyValue('--bg-canvas'), [255, 255, 255]);
        const lightSolid = over(rs.getPropertyValue('--bg-surface-solid'), canvas);
        const errCs = getComputedStyle(nest(document, '.camb-error'));
        const errBg = over(errCs.backgroundColor, lightSolid);
        const errRatio = ratio(over(errCs.color, errBg), errBg);
        assert.ok(errRatio >= 4.5, `Expected Light Mode .camb-error contrast >= 4.5:1, got ${errRatio.toFixed(2)}:1`);
      },
      { width: 1280, height: 800 },
    );
  });

  it('resolves .spectra-caliper-* Wave-86A theme tokens, 24px targets, and reduced-motion parity', async () => {
    await withDom(
      ({ document }) => {
        loadSheets(document, ['studio.css', 'spectra-caliper-overlay.css']);
        const root = document.documentElement;
        for (const theme of ['dark', 'light']) {
          root.setAttribute('data-theme', theme);
          const rs = getComputedStyle(root);
          const wantBg = rs.getPropertyValue('--bg-surface').trim();
          const wantBorder = rs.getPropertyValue('--border-subtle').trim();
          const wantColor = rs.getPropertyValue('--accent-text').trim();
          assert.ok(wantBg !== '', `${theme} --bg-surface must resolve`);
          assert.ok(wantBorder !== '', `${theme} --border-subtle must resolve`);
          assert.ok(wantColor !== '', `${theme} --accent-text must resolve`);
          for (const sel of ['[data-caliper-readout]', '.spectra-caliper-badge']) {
            const cs = getComputedStyle(nest(document, sel));
            assert.equal(cs.backgroundColor, wantBg, `${theme} ${sel} bg`);
            assert.equal(cs.borderTopColor, wantBorder, `${theme} ${sel} border`);
            assert.equal(cs.color, wantColor, `${theme} ${sel} color`);
          }
        }
        for (const sel of ['button.spectra-caliper-clear', 'button[data-caliper-latex]', 'button.spectra-caliper-latex']) {
          const cs = getComputedStyle(nest(document, sel));
          assert.ok(parseFloat(cs.minHeight) >= 24, `${sel} minHeight >= 24`);
          assert.ok(parseFloat(cs.minWidth) >= 24, `${sel} minWidth >= 24`);
          assert.equal(cs.animation, 'none', `${sel} reduced-motion animation`);
          assert.equal(cs.transition, 'none', `${sel} reduced-motion transition`);
        }
      },
      { reducedMotion: true },
    );
  });

  it('enforces WCAG 2.2 SC 2.5.8 >= 24x24px minimum target sizes on compact clear and action buttons (#2941)', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'spectra-observatory.css', 'ion-zoom-modal.css', 'chem-evo-modal.css']);
      ensureObsOverlayStyles();
      ensureZoomStyles();

      const targets: Array<{ path: string[]; minW: number; minH: number; minParentH?: number }> = [
        { path: ['.spectra-subset-badge', 'button.spectra-subset-clear'], minW: 24, minH: 24, minParentH: 26 },
        { path: ['button.ion-zoom-lsf-clear'], minW: 24, minH: 24 },
        { path: ['button.ion-zoom-continuum-deg-btn'], minW: 24, minH: 24 },
        { path: ['.obs-scorecard-pill', 'button.obs-bibtex-btn'], minW: 24, minH: 24, minParentH: 26 },
        { path: ['button.ce-mini-action'], minW: 24, minH: 24 },
      ];
      for (const { path, minW, minH, minParentH } of targets) {
        const el = nest(document, ...path);
        const sel = path.join(' > ');
        const cs = getComputedStyle(el);
        const w = Math.max(parseFloat(cs.minWidth) || 0, parseFloat(cs.width) || 0);
        const h = Math.max(parseFloat(cs.minHeight) || 0, parseFloat(cs.height) || 0);
        assert.ok(w >= minW, `${sel} computed width/minWidth must be >= ${minW}px, got ${w}px`);
        assert.ok(h >= minH, `${sel} computed height/minHeight must be >= ${minH}px, got ${h}px`);
        if (cs.maxWidth && cs.maxWidth !== 'none') {
          assert.ok(parseFloat(cs.maxWidth) >= minW, `${sel} maxWidth (${cs.maxWidth}) must not clamp below ${minW}px`);
        }
        if (cs.maxHeight && cs.maxHeight !== 'none') {
          assert.ok(parseFloat(cs.maxHeight) >= minH, `${sel} maxHeight (${cs.maxHeight}) must not clamp below ${minH}px`);
        }
        if (minParentH !== undefined) {
          const parentCs = getComputedStyle(el.parentElement!);
          const parentH = Math.max(parseFloat(parentCs.minHeight) || 0, parseFloat(parentCs.height) || 0);
          const borderV = (parseFloat(parentCs.borderTopWidth) || 0) + (parseFloat(parentCs.borderBottomWidth) || 0);
          assert.ok(parentH >= minParentH, `${path[0]} parent height/minHeight must be >= ${minParentH}px, got ${parentH}px`);
          assert.ok(
            parentH - borderV >= minH,
            `${path[0]} inner content height (${parentH} - ${borderV}) must fit >= ${minH}px child`,
          );
          if (parentCs.maxHeight && parentCs.maxHeight !== 'none') {
            assert.ok(
              parseFloat(parentCs.maxHeight) >= minParentH,
              `${path[0]} maxHeight (${parentCs.maxHeight}) must not clamp below ${minParentH}px`,
            );
          }
        }
      }
    });
  });
});
