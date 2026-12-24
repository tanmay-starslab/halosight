/**
 * Computed-style replacements for source-grep tests that lived in studioCssAudit.test.ts (#2876).
 * The real stylesheets are applied to a happy-dom document and cascade-resolved values are asserted:
 * theme aliases, light/dark token and CVD contrast, monotonic z-index tiers, grid/flex overflow
 * guards, drawer positioning, badge/pill/status contrast, plotTheme light tokens, lazy-split
 * sentinel activation & studio.css non-duplication, TNG SALSA banner/popover, LocalDataBrowser
 * inline styles, and science-modal responsive breakpoints.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ensureBlindFinderStyles } from '../../components/BlindFinderModal';
import { ensureCambClassToolkitStyles } from '../../components/CambClassToolkitModal';
import { CommandPalette } from '../../components/CommandPalette';
import { ensureEazySextractorStyles } from '../../components/EazySextractorToolkitModal';
import { ensureFitsWorkspaceStyles } from '../../components/FitsWorkspace';
import { ensureGalapyToolkitStyles } from '../../components/GalapyToolkitModal';
import { ensureBrowserStyles as ensureHdf5BrowserStyles } from '../../components/Hdf5Modal';
import { ensureZoomStyles } from '../../components/IonZoomModal';
import { ensureLocalDataBrowserStyles } from '../../components/LocalDataBrowserModal';
import { ensureMorphEnvStyles } from '../../components/MorphEnvModal';
import { ensureObsOverlayStyles } from '../../components/ObsOverlayPicker';
import { ensurePynbodyToolkitStyles } from '../../components/PynbodyToolkitModal';
import { ensureRamsesToolkitStyles } from '../../components/RamsesToolkitModal';
import { injectRockstarToolkitStyles } from '../../components/RockstarToolkitModal';
import { ensureShocksCavitiesStyles } from '../../components/ShocksCavitiesModal';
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

const assertMinTargetSize = (el: HTMLElement, label: string, minW = 24, minH = 24): void => {
  const cs = getComputedStyle(el);
  const w = Math.max(parseFloat(cs.minWidth) || 0, parseFloat(cs.width) || 0);
  const h = Math.max(parseFloat(cs.minHeight) || 0, parseFloat(cs.height) || 0);
  assert.ok(w >= minW, `${label} computed width/minWidth must be >= ${minW}px, got ${w}px`);
  assert.ok(h >= minH, `${label} computed height/minHeight must be >= ${minH}px, got ${h}px`);
  if (cs.maxWidth && cs.maxWidth !== 'none') {
    assert.ok(parseFloat(cs.maxWidth) >= minW, `${label} maxWidth (${cs.maxWidth}) must not clamp below ${minW}px`);
  }
  if (cs.maxHeight && cs.maxHeight !== 'none') {
    assert.ok(parseFloat(cs.maxHeight) >= minH, `${label} maxHeight (${cs.maxHeight}) must not clamp below ${minH}px`);
  }
};

/** Nest elements: nest(document, '.a', '#id.b.c') returns the innermost element of <.a><.b id=id class=c/></.a>. */
function nest(document: Document, ...compounds: string[]): HTMLElement {
  let parent: HTMLElement = document.body;
  for (const c of compounds) {
    const tag = c.match(/^[a-z]+/)?.[0] ?? 'div';
    const el = document.createElement(tag);
    const idMatch = c.match(/#([\w-]+)/);
    if (idMatch) el.id = idMatch[1];
    el.className = Array.from(c.matchAll(/\.([\w-]+)/g)).map((m) => m[1]).join(' ');
    for (const m of c.matchAll(/\[([\w-]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g)) {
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
      [700, 900, '168px', '136px'],
      [700, 720, '136px', '112px'],
      [700, 640, '112px', '96px'],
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

    // Under 1280px opening the inspector must not take width from the map: it shares the settings column.
    for (const [width, column] of [[819, '1'], [1024, '1'], [1279, '1'], [1280, '3'], [1440, '3']] as const) {
      await withDom(
        ({ document }) => {
          loadSheets(document, ['studio.css', 'observatory-2d-inspector.css']);
          ensureFitsWorkspaceStyles();
          assert.equal(getComputedStyle(nest(document, '.cgs-fits-body', '.obs2d-drawer')).gridColumn, column, `drawer at ${width}`);
          assert.equal(getComputedStyle(nest(document, '.cgs-fits-body', '.cgs-fits-canvas-stage')).gridColumn, '2', `map at ${width}`);
        },
        { width, height: 768 },
      );
    }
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

  it('resolves .spectra-caliper-* Wave-86A theme tokens, 24px targets, reduced-motion parity, and non-duplication in studio/observatory sheets', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'spectra-observatory.css']);
      const badgeBefore = getComputedStyle(nest(document, '.spectra-caliper-badge'));
      assert.notEqual(badgeBefore.zIndex, '8', 'studio.css + spectra-observatory.css must not duplicate .spectra-caliper-badge');
      assert.notEqual(badgeBefore.height, '24px', 'studio.css + spectra-observatory.css must not duplicate .spectra-caliper-badge height');
      const offsetBefore = getComputedStyle(nest(document, '.spectra-hover-readout.caliper-offset'));
      assert.notEqual(offsetBefore.top, '36px', 'studio.css + spectra-observatory.css must not duplicate .spectra-hover-readout.caliper-offset');

      loadSheets(document, ['spectra-caliper-overlay.css']);
      assert.equal(badgeBefore.zIndex, '8');
      assert.equal(badgeBefore.height, '24px');
      assert.equal(offsetBefore.top, '36px');
    });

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
      loadSheets(document, [
        'studio.css',
        'spectra-observatory.css',
        'ion-zoom-modal.css',
        'chem-evo-modal.css',
        'starforge-gmc-modal.css',
        'explorer-hud.css',
        'camels-suite-modal.css',
        'radio-observatory-modal.css',
        'multi-messenger-modal.css',
        'multi-sim-compare-modal.css',
        'cigale-toolkit-modal.css',
      ]);
      ensureObsOverlayStyles();
      ensureZoomStyles();
      ensureHdf5BrowserStyles();
      ensureLocalDataBrowserStyles();
      ensureGalapyToolkitStyles();
      ensureBlindFinderStyles();
      ensureMorphEnvStyles();
      ensureShocksCavitiesStyles();

      const targets: Array<{ path: string[]; minW: number; minH: number; minParentH?: number }> = [
        { path: ['.spectra-subset-badge', 'button.spectra-subset-clear'], minW: 24, minH: 24, minParentH: 26 },
        { path: ['button.ion-zoom-lsf-clear'], minW: 24, minH: 24 },
        { path: ['button.ion-zoom-continuum-deg-btn'], minW: 24, minH: 24 },
        { path: ['.obs-scorecard-pill', 'button.obs-bibtex-btn'], minW: 24, minH: 24, minParentH: 26 },
        { path: ['button.ce-mini-action'], minW: 24, minH: 24 },
        { path: ['button.sfg-copy-chip'], minW: 24, minH: 24 },
        { path: ['button.exp-tour-skip'], minW: 24, minH: 24 },
        { path: ['button.camels-ion-btn'], minW: 24, minH: 24 },
        { path: ['button.ro-seg-btn'], minW: 24, minH: 24 },
        { path: ['button.mm-seg-btn'], minW: 24, minH: 24 },
        { path: ['button.ms-seg-btn'], minW: 24, minH: 24 },
        { path: ['button.cigale-btn.cigale-btn-sm'], minW: 24, minH: 24 },
        { path: ['button.status-link-btn'], minW: 24, minH: 24 },
        { path: ['button.rail-text-btn.rail-customize-btn'], minW: 24, minH: 24 },
        { path: ['button.hdf5-fs-inline-btn'], minW: 24, minH: 24 },
        { path: ['button.ldb-crumb-btn'], minW: 24, minH: 24 },
        { path: ['button.gp-tk-hint-btn'], minW: 24, minH: 24 },
        { path: ['button.gp-tk-error-dismiss'], minW: 24, minH: 24 },
        { path: ['button.bf-chip'], minW: 24, minH: 24 },
        { path: ['button.bf-row-select-btn'], minW: 24, minH: 24 },
        { path: ['button.me-seg-btn'], minW: 24, minH: 24 },
        { path: ['button.sc-seg-btn'], minW: 24, minH: 24 },
      ];
      for (const { path, minW, minH, minParentH } of targets) {
        const el = nest(document, ...path);
        const sel = path.join(' > ');
        assertMinTargetSize(el, sel, minW, minH);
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

    for (const width of [900, 720]) {
      await withDom(
        ({ document }) => {
          loadSheets(document, ['studio.css', 'radio-observatory-modal.css']);
          for (const sel of ['button.ro-seg-btn', 'button.status-link-btn']) {
            assertMinTargetSize(nest(document, sel), `width=${width} ${sel}`);
          }
        },
        { width, height: 800 },
      );
    }
  });

  it('mounts CommandPalette with .palette-backdrop so computed --z-palette (1600) applies', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'palette-card-shell.css', 'command-palette.css']);
      const palette = new CommandPalette(() => {});
      try {
        document.body.appendChild(palette.el);
        palette.el.classList.add('open');
        assert.ok(palette.el.classList.contains('palette-backdrop'), 'CommandPalette root must include .palette-backdrop');
        assert.ok(palette.el.classList.contains('modal-backdrop'), 'CommandPalette root must include .modal-backdrop');
        const expectedZ = getComputedStyle(document.documentElement).getPropertyValue('--z-palette').trim();
        assert.equal(expectedZ, '1600', '--z-palette must resolve to 1600');
        const cs = getComputedStyle(palette.el);
        assert.equal(cs.zIndex, expectedZ, 'Mounted CommandPalette must compute z-index === --z-palette');
        assert.equal(cs.display, 'flex');
      } finally {
        palette.dispose();
      }
    });
  });

  it('applies visible 2px --focus-ring outlines on :focus-visible controls and TNG SALSA filter/items in both themes', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'hdf5-modal.css']);
      const root = document.documentElement;
      const focusRingByTheme: Record<'dark' | 'light', string> = { dark: '', light: '' };

      for (const theme of ['dark', 'light'] as const) {
        root.setAttribute('data-theme', theme);
        const wantColor = getComputedStyle(root).getPropertyValue('--focus-ring').trim();
        assert.ok(wantColor !== '', `${theme} --focus-ring must resolve`);
        focusRingByTheme[theme] = wantColor;

        document.body.replaceChildren();
        for (const sel of ['button', 'input', 'textarea', 'summary', 'input.tng-salsa-files-filter', 'button.tng-salsa-file-item']) {
          const el = nest(document, sel);
          el.focus();
          assert.equal(el.matches(':focus-visible'), true, `${theme} ${sel} must match :focus-visible when focused`);
          const cs = getComputedStyle(el);
          assert.equal(cs.outlineWidth, '2px', `${theme} ${sel} outlineWidth`);
          assert.equal(cs.outlineStyle, 'solid', `${theme} ${sel} outlineStyle`);
          assert.equal(cs.outlineColor, wantColor, `${theme} ${sel} outlineColor`);
          assert.equal(cs.outlineOffset, sel.includes('tng-salsa') ? '-2px' : '2px', `${theme} ${sel} outlineOffset`);
        }

        const divItem = document.createElement('div');
        divItem.className = 'tng-salsa-file-item';
        divItem.tabIndex = 0;
        document.body.appendChild(divItem);
        divItem.focus();
        assert.equal(divItem.matches(':focus-visible'), true, `${theme} div.tng-salsa-file-item must match :focus-visible when focused`);
        const csDiv = getComputedStyle(divItem);
        assert.equal(csDiv.outlineWidth, '2px', `${theme} div.tng-salsa-file-item outlineWidth`);
        assert.equal(csDiv.outlineStyle, 'solid', `${theme} div.tng-salsa-file-item outlineStyle`);
        assert.equal(csDiv.outlineColor, wantColor, `${theme} div.tng-salsa-file-item outlineColor`);
        assert.equal(csDiv.outlineOffset, '-2px', `${theme} div.tng-salsa-file-item outlineOffset`);
      }

      assert.notEqual(focusRingByTheme.light, focusRingByTheme.dark, 'Light theme must override --focus-ring');
    });
  });

  it('preserves CommandPalette z-index and top alignment across stylesheet load orders and keeps eager modal backdrops functional before modal-backdrop-shell.css loads', async () => {
    // 1. Eager fallback when modal-backdrop-shell.css has not resolved yet, plus non-duplication & activation
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css']);
      const closedBackdrop = nest(document, '.modal-backdrop');
      const modalCard = nest(document, '.modal-backdrop.open', '.modal-card');
      const openBackdrop = modalCard.parentElement!;
      const closedOverlay = nest(document, '.modal-overlay');
      const openOverlay = nest(document, '.modal-overlay.open');
      const hiddenOverlay = nest(document, '.modal-overlay.open[hidden]');

      assert.equal(getComputedStyle(closedBackdrop).display, 'none');
      assert.equal(getComputedStyle(openBackdrop).display, 'flex');
      assert.equal(getComputedStyle(openBackdrop).position, 'fixed');
      assert.equal(getComputedStyle(closedOverlay).display, 'none');
      assert.equal(getComputedStyle(openOverlay).display, 'flex');
      assert.equal(getComputedStyle(hiddenOverlay).display, 'none');

      // studio.css alone must not duplicate modal-backdrop-shell.css-only properties
      assert.notEqual(getComputedStyle(openBackdrop).backdropFilter, 'blur(10px) saturate(140%)');
      assert.ok(!getComputedStyle(openBackdrop).animation.includes('modal-scrim-in'));
      assert.notEqual(getComputedStyle(modalCard).borderRadius, '14px');

      loadSheets(document, ['modal-backdrop-shell.css']);
      assert.equal(getComputedStyle(openBackdrop).backdropFilter, 'blur(10px) saturate(140%)');
      assert.ok(getComputedStyle(openBackdrop).animation.includes('modal-scrim-in'));
      assert.equal(getComputedStyle(modalCard).borderRadius, '14px');
    });

    // 2. CommandPalette loaded BEFORE vs AFTER modal-backdrop-shell.css + lab-modal-scrollability.css
    for (const order of [
      ['studio.css', 'command-palette.css', 'modal-backdrop-shell.css', 'lab-modal-scrollability.css'],
      ['studio.css', 'modal-backdrop-shell.css', 'lab-modal-scrollability.css', 'command-palette.css'],
    ]) {
      await withDom(({ document }) => {
        loadSheets(document, order);
        const paletteEl = nest(document, '.modal-backdrop.palette-backdrop.open');
        const cs = getComputedStyle(paletteEl);
        assert.equal(cs.display, 'flex');
        assert.equal(cs.zIndex, '1600', 'CommandPalette must retain --z-palette (1600) in any CSS chunk order');
        assert.equal(cs.alignItems, 'flex-start', 'CommandPalette must retain align-items: flex-start');
        assert.ok(parseFloat(cs.paddingTop) > 20, `Expected 9vh padding-top (>20px), got ${cs.paddingTop}`);
      });
    }

    // 3. LabsHub custom scrim preserved regardless of load order vs modal-backdrop-shell.css
    for (const order of [
      ['studio.css', 'labs-hub-modal.css', 'modal-backdrop-shell.css'],
      ['studio.css', 'modal-backdrop-shell.css', 'labs-hub-modal.css'],
    ]) {
      await withDom(({ document }) => {
        loadSheets(document, order);
        const hubEl = nest(document, '.modal-backdrop.labs-hub-backdrop.open');
        assert.equal(getComputedStyle(hubEl).backdropFilter, 'blur(6px)');
      });
    }
  });

  it('enforces lab modal scrollability (:not(.palette-backdrop)) and shared .palette-card shell without duplication in command-palette.css', async () => {
    // 1a. Lab modal scrollability applies to standard modals
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'modal-backdrop-shell.css', 'lab-modal-scrollability.css', 'command-palette.css']);
      const modalBody = nest(document, '.modal-backdrop.open', '.lab-card', '.lab-body');
      const modalCard = modalBody.parentElement!;
      const modalBackdrop = modalCard.parentElement!;
      const simCard = nest(document, '.modal-backdrop.open', '.sim-modal-card');
      const paletteBackdrop = nest(document, '.modal-backdrop.palette-backdrop.open');

      assert.equal(getComputedStyle(modalBackdrop).alignItems, 'center');
      assert.equal(getComputedStyle(modalBackdrop).overflowY, 'auto');
      assert.equal(getComputedStyle(modalBackdrop).paddingTop, '16px');
      assert.equal(getComputedStyle(modalCard).display, 'flex');
      assert.equal(getComputedStyle(modalCard).flexDirection, 'column');
      assert.equal(getComputedStyle(modalCard).overflow, 'hidden');
      assert.equal(getComputedStyle(simCard).overflowX, 'hidden');
      assert.equal(getComputedStyle(simCard).overflowY, 'auto');
      assert.equal(getComputedStyle(modalBody).flexGrow, '1');
      const bodyMinH = getComputedStyle(modalBody).minHeight;
      assert.ok(bodyMinH === '0' || bodyMinH === '0px', `.lab-body min-height must be 0, got "${bodyMinH}"`);
      assert.equal(getComputedStyle(modalBody).overflowY, 'auto');

      assert.equal(getComputedStyle(paletteBackdrop).alignItems, 'flex-start');
      assert.ok(parseFloat(getComputedStyle(paletteBackdrop).paddingTop) > 20);
    });

    // 1b. Non-vacuous :not(.palette-backdrop) check: load lab-modal-scrollability.css alone
    await withDom(({ document }) => {
      loadSheets(document, ['lab-modal-scrollability.css']);
      const modalBackdrop = nest(document, '.modal-backdrop');
      const paletteBackdrop = nest(document, '.modal-backdrop.palette-backdrop');
      assert.equal(getComputedStyle(modalBackdrop).alignItems, 'center');
      assert.equal(getComputedStyle(modalBackdrop).paddingTop, '16px');
      assert.notEqual(getComputedStyle(paletteBackdrop).alignItems, 'center');
      assert.notEqual(getComputedStyle(paletteBackdrop).paddingTop, '16px');
    });

    // 2. command-palette.css alone does NOT style .palette-card (no duplicate rule)
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'command-palette.css']);
      const rs = getComputedStyle(document.documentElement);
      const card = nest(document, '.modal-backdrop.open', '.palette-card');
      const cs = getComputedStyle(card);
      assert.notEqual(cs.display, 'flex', 'Expected no .palette-card display:flex without palette-card-shell.css');
      assert.notEqual(cs.backgroundColor, rs.getPropertyValue('--bg-glass-strong').trim(), 'Expected no .palette-card background without palette-card-shell.css');
      assert.ok(cs.backgroundColor === '' || cs.backgroundColor === 'transparent' || cs.backgroundColor === 'rgba(0, 0, 0, 0)', `Expected unstyled .palette-card backgroundColor without palette-card-shell.css, got "${cs.backgroundColor}"`);
      assert.notEqual(cs.borderTopColor, rs.getPropertyValue('--border-strong').trim(), 'Expected no .palette-card borderTopColor without palette-card-shell.css');
      assert.ok(cs.borderTopWidth === '' || cs.borderTopWidth === '0px', `Expected no .palette-card borderTopWidth without palette-card-shell.css, got "${cs.borderTopWidth}"`);
      assert.ok(cs.borderRadius === '' || cs.borderRadius === '0px', `Expected no .palette-card borderRadius without palette-card-shell.css, got "${cs.borderRadius}"`);
      assert.ok(cs.boxShadow === '' || cs.boxShadow === 'none', `Expected no .palette-card boxShadow without palette-card-shell.css, got "${cs.boxShadow}"`);
      assert.ok(cs.animation === '' || cs.animation.startsWith('none'), `Expected no .palette-card animation without palette-card-shell.css, got "${cs.animation}"`);
    });

    // 3. palette-card-shell.css styles .palette-card and .modal-backdrop.open .palette-card animation
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'palette-card-shell.css']);
      const rs = getComputedStyle(document.documentElement);
      const card = nest(document, '.modal-backdrop.open', '.palette-card');
      const cs = getComputedStyle(card);
      assert.equal(cs.borderRadius, '14px');
      assert.equal(cs.backgroundColor, rs.getPropertyValue('--bg-glass-strong').trim());
      assert.equal(cs.borderTopColor, rs.getPropertyValue('--border-strong').trim());
      assert.equal(cs.boxShadow, rs.getPropertyValue('--shadow-modal').trim());
      assert.ok(cs.animation.includes('modal-glass-in'), `Expected modal-glass-in animation on open .palette-card, got "${cs.animation}"`);
    });
  });

  it('keeps eager closed/hidden FOUC guards active before lazy overlay stylesheets load and shows controls once opened', async () => {
    const guards: Array<{ closed: string; open: string; lazySheet: string }> = [
      { closed: '.sightline-finder-popover', open: '.sightline-finder-popover.open', lazySheet: 'sightline-finder-popover.css' },
      { closed: '.menu-dropdown', open: '.menu-dropdown.open', lazySheet: 'top-header-menu-dropdown.css' },
      { closed: '.spectra-inspector-bar[hidden]', open: '.spectra-inspector-bar', lazySheet: 'spectra-inspector-bar.css' },
      { closed: '.spectra-controls-popover', open: '.spectra-controls-popover.open', lazySheet: 'spectra-controls-popover.css' },
      { closed: '.rail-shortcuts-customizer[hidden]', open: '.rail-shortcuts-customizer', lazySheet: 'rail-shortcuts-customizer.css' },
    ];

    for (const { closed, open, lazySheet } of guards) {
      await withDom(({ document }) => {
        loadSheets(document, ['studio.css']);
        const hiddenEl = nest(document, closed);
        assert.equal(getComputedStyle(hiddenEl).display, 'none', `${closed} must be display:none with only studio.css loaded`);

        loadSheets(document, [lazySheet]);
        assert.equal(getComputedStyle(hiddenEl).display, 'none', `${closed} must stay display:none after ${lazySheet} loads`);
        const shownEl = nest(document, open);
        assert.notEqual(getComputedStyle(shownEl).display, 'none', `${open} must become visible once ${lazySheet} loads`);
      });
    }
  });

  it('ensures camels-suite-modal.css overrides lss-bao-modal.css when loaded in component import order', async () => {
    await withDom(
      ({ document }) => {
        loadSheets(document, ['studio.css', 'lss-bao-modal.css', 'camels-suite-modal.css']);
        const card = nest(document, '.lss-card.camels-card');
        const cs = getComputedStyle(card);
        assert.equal(cs.maxHeight, '810px', 'camels-suite-modal.css maxHeight (90vh = 810px) must override .lss-card');
      },
      { width: 1440, height: 900 },
    );
    await withDom(
      ({ document }) => {
        loadSheets(document, ['studio.css', 'camels-suite-modal.css', 'lss-bao-modal.css']);
        const card = nest(document, '.lss-card.camels-card');
        assert.notEqual(getComputedStyle(card).maxHeight, '810px', 'Reversed import order would let .lss-card clobber .camels-card');
      },
      { width: 1440, height: 900 },
    );
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) contrast on Galapy hints and CommandPalette muted labels in Dark and Light themes (#2941)', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'palette-card-shell.css', 'command-palette.css']);
      ensureGalapyToolkitStyles();
      const root = document.documentElement;

      for (const theme of ['dark', 'light'] as const) {
        root.setAttribute('data-theme', theme);
        const rs = getComputedStyle(root);
        const canvas = over(rs.getPropertyValue('--bg-canvas'), theme === 'dark' ? [0, 0, 0] : [255, 255, 255]);
        const hoverBg = over(rs.getPropertyValue('--bg-hover'), canvas);
        const cardBg = over(rs.getPropertyValue('--bg-glass-strong'), canvas);

        document.body.replaceChildren();
        const footer = nest(document, '.palette-card', '.palette-footer');
        const groupTitle = nest(document, '.palette-card', '.palette-group-title');
        const gpSidebar = nest(document, '.gp-tk-dialog', 'aside.gp-tk-sidebar');
        const gpSection = document.createElement('div');
        gpSection.className = 'gp-tk-section';
        gpSidebar.appendChild(gpSection);
        const gpHint = document.createElement('div');
        gpHint.className = 'gp-tk-hint';
        gpSection.appendChild(gpHint);
        const gpWarn = document.createElement('div');
        gpWarn.className = 'gp-tk-hint gp-tk-hint-warn';
        gpSection.appendChild(gpWarn);

        const gpDialogBg = over(getComputedStyle(gpSidebar.parentElement!).backgroundColor, canvas);
        const gpSidebarBg = over(getComputedStyle(gpSidebar).backgroundColor, gpDialogBg);
        const gpSectionBg = over(getComputedStyle(gpSection).backgroundColor, gpSidebarBg);

        const rFooter = ratio(over(getComputedStyle(footer).color, hoverBg), hoverBg);
        const rGroup = ratio(over(getComputedStyle(groupTitle).color, cardBg), cardBg);
        const gpHintColor = getComputedStyle(gpHint).color;
        const gpWarnColor = getComputedStyle(gpWarn).color;
        const rGpHintSidebar = ratio(over(gpHintColor, gpSidebarBg), gpSidebarBg);
        const rGpWarnSidebar = ratio(over(gpWarnColor, gpSidebarBg), gpSidebarBg);
        const rGpHintSection = ratio(over(gpHintColor, gpSectionBg), gpSectionBg);
        const rGpWarnSection = ratio(over(gpWarnColor, gpSectionBg), gpSectionBg);

        assert.ok(rFooter >= 4.5, `${theme} .palette-footer contrast is ${rFooter.toFixed(2)}:1`);
        assert.ok(rGroup >= 4.5, `${theme} .palette-group-title contrast is ${rGroup.toFixed(2)}:1`);
        assert.ok(rGpHintSidebar >= 4.5, `${theme} .gp-tk-hint on .gp-tk-sidebar contrast is ${rGpHintSidebar.toFixed(2)}:1`);
        assert.ok(rGpWarnSidebar >= 4.5, `${theme} .gp-tk-hint-warn on .gp-tk-sidebar contrast is ${rGpWarnSidebar.toFixed(2)}:1`);
        assert.ok(rGpHintSection >= 4.5, `${theme} .gp-tk-hint on .gp-tk-section contrast is ${rGpHintSection.toFixed(2)}:1`);
        assert.ok(rGpWarnSection >= 4.5, `${theme} .gp-tk-hint-warn on .gp-tk-section contrast is ${rGpWarnSection.toFixed(2)}:1`);
      }
    });
  });

  it('keeps TNG SALSA banner/popover rules out of studio.css and verifies layout, 24px target, and badge contrast in tng-salsa-banner.css', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css']);
      const banner = nest(document, '.spectra-salsa-banner');
      const infoWrap = nest(document, '.tng-info-wrap');
      assert.notEqual(getComputedStyle(banner).display, 'flex', 'studio.css must not duplicate .spectra-salsa-banner');
      assert.notEqual(getComputedStyle(infoWrap).display, 'inline-flex', 'studio.css must not duplicate .tng-info-wrap');
      assert.notEqual(getComputedStyle(infoWrap).position, 'relative', 'studio.css must not duplicate .tng-info-wrap position');

      loadSheets(document, ['tng-salsa-banner.css']);
      assert.equal(getComputedStyle(banner).display, 'flex');
      assert.equal(getComputedStyle(infoWrap).display, 'inline-flex');
      assert.equal(getComputedStyle(infoWrap).position, 'relative');

      const hiddenBanner = nest(document, '.spectra-salsa-banner[hidden]');
      assert.equal(getComputedStyle(hiddenBanner).display, 'none');
      const popover = nest(document, '.tng-info-popover');
      assert.equal(getComputedStyle(popover).position, 'absolute');

      const infoBtn = nest(document, '.tng-info-wrap', 'button.tng-info-btn');
      assertMinTargetSize(infoBtn, '.tng-info-btn');

      const root = document.documentElement;
      for (const theme of ['dark', 'light'] as const) {
        root.setAttribute('data-theme', theme);
        const rs = getComputedStyle(root);
        const baseBg = theme === 'dark'
          ? over(rs.getPropertyValue('--bg-surface'), [0, 0, 0])
          : over(rs.getPropertyValue('--bg-surface-solid'), over(rs.getPropertyValue('--bg-canvas'), [255, 255, 255]));
        document.body.replaceChildren();
        const tag = nest(document, '.spectra-salsa-banner', '.spectra-salsa-tag');
        const bannerBg = over(getComputedStyle(tag.parentElement!).backgroundColor, baseBg);
        const tagBg = over(getComputedStyle(tag).backgroundColor, bannerBg);
        const tagFg = over(getComputedStyle(tag).color, tagBg);
        const r = ratio(tagFg, tagBg);
        assert.ok(r >= 4.5, `${theme} .spectra-salsa-tag contrast is ${r.toFixed(2)}:1`);
      }
    });

    // Non-vacuous .tng-info-popover[hidden] !important override check without studio.css global [hidden]
    await withDom(({ document }) => {
      loadSheets(document, ['tng-salsa-banner.css']);
      const hiddenPopover = nest(document, '.tng-info-popover[hidden]');
      hiddenPopover.style.display = 'block';
      const plainHidden = nest(document, 'div[hidden]');
      plainHidden.style.display = 'block';
      assert.equal(getComputedStyle(plainHidden).display, 'block', 'plain [hidden] is overridden by inline display:block without studio.css');
      assert.equal(getComputedStyle(hiddenPopover).display, 'none', '.tng-info-popover[hidden] !important must override inline display:block');
    });
  });

  it('verifies lazy-split sentinel activation and studio.css non-duplication across all extracted stylesheets via computed styles', async () => {
    type SentinelSpec = {
      sheet: string;
      chain: string[];
      prop: 'display' | 'position' | 'zIndex' | 'borderRadius' | 'borderTopStyle' | 'backgroundColor' | 'backdropFilter' | 'fontWeight' | 'gridTemplateColumns' | 'whiteSpace' | 'scrollPaddingTop' | 'flexDirection';
      want: string;
      rootAttrs?: Record<string, string>;
      checkCssVar?: [string, string];
    };

    const specs: SentinelSpec[] = [
      { sheet: 'hdf5-modal.css', chain: ['.hdf5-dropzone'], prop: 'borderRadius', want: '10px' },
      { sheet: 'ion-zoom-modal.css', chain: ['.ion-zoom-lsf-picker'], prop: 'display', want: 'inline-flex' },
      { sheet: 'export-modal.css', chain: ['.export-card', '[data-export-catalog-csv]'], prop: 'whiteSpace', want: 'nowrap' },
      { sheet: 'ask-chat-drawer.css', chain: ['#ask-chat-drawer'], prop: 'backdropFilter', want: 'blur(18px) saturate(135%)' },
      { sheet: 'labs-hub-modal.css', chain: ['.labs-hub-window'], prop: 'borderRadius', want: '14px' },
      { sheet: 'project-bundle-modal.css', chain: ['.pb-card'], prop: 'borderRadius', want: '16px' },
      { sheet: 'command-palette.css', chain: ['.palette-input-wrap'], prop: 'display', want: 'flex' },
      { sheet: 'perf-profiler-modal.css', chain: ['.pp-card'], prop: 'borderRadius', want: '14px' },
      { sheet: 'help-modal.css', chain: ['.help-card'], prop: 'borderRadius', want: '14px' },
      { sheet: 'settings-modal.css', chain: ['.settings-modal-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'remote-compute-modal.css', chain: ['.rcm-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'notebook-console-drawer.css', chain: ['.nb-drawer'], prop: 'position', want: 'fixed' },
      { sheet: 'universal-importer-modal.css', chain: ['.uimp-card'], prop: 'borderRadius', want: '14px' },
      { sheet: 'agent-dashboard.css', chain: ['.agent-ws-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'terminal-drawer.css', chain: ['.terminal-drawer'], prop: 'position', want: 'fixed' },
      { sheet: 'observatory-2d-inspector.css', chain: ['.obs2d-drawer'], prop: 'display', want: 'grid' },
      { sheet: 'archive-collector-modal.css', chain: ['.arch-backdrop'], prop: 'position', want: 'fixed' },
      { sheet: 'voigt-lab-modal.css', chain: ['.vl-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'bayesian-absorber-modal.css', chain: ['.ba-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'scaling-explorer-modal.css', chain: ['.scaling-explorer-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'dm-halo-lab-modal.css', chain: ['.dmh-card'], prop: 'borderRadius', want: '14px' },
      { sheet: 'starforge-gmc-modal.css', chain: ['.sfg-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'ml-phase-space-modal.css', chain: ['.mlps-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'exoplanet-spec-modal.css', chain: ['.exospec-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'cosmo-evolution-modal.css', chain: ['.cosmo-evo-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'xray-binary-modal.css', chain: ['.xrb-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'grb-afterglow-modal.css', chain: ['.grb-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'blazar-neutrino-modal.css', chain: ['.blz-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'pdr-astrochem-modal.css', chain: ['.pdr-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'habitability-ebm-modal.css', chain: ['.hab-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'dust-polarization-modal.css', chain: ['.dustpol-card'], prop: 'borderRadius', want: '14px' },
      { sheet: 'proto-disk-modal.css', chain: ['.pdisk-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'transients-modal.css', chain: ['.trn-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'reionization-modal.css', chain: ['.reion-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'stellar-evo-modal.css', chain: ['.stevo-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'chem-evo-modal.css', chain: ['.ce-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'gw-smbh-modal.css', chain: ['.gw-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'cmb-spectra-modal.css', chain: ['.cmb-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'galactic-dynamics-modal.css', chain: ['.gal-dyn-card'], prop: 'borderRadius', want: '14px' },
      { sheet: 'stellar-wind-modal.css', chain: ['.swind-card'], prop: 'borderRadius', want: '14px' },
      { sheet: 'athena-toolkit-modal.css', chain: ['.athena-modal-card'], prop: 'flexDirection', want: 'column' },
      { sheet: 'cigale-toolkit-modal.css', chain: ['.cigale-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'arepo-sublink-toolkit-modal.css', chain: ['.arepo-modal-backdrop'], prop: 'position', want: 'fixed' },
      { sheet: 'radex-toolkit-modal.css', chain: ['.radex-modal-card'], prop: 'flexDirection', want: 'column' },
      { sheet: 'enzo-grackle-toolkit-modal.css', chain: ['.enzo-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'radio-observatory-modal.css', chain: ['.ro-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'jwst-alma-modal.css', chain: ['.ja-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'xrism-sz-modal.css', chain: ['.xrism-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'agn-smbh-modal.css', chain: ['.agn-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'neutron-star-modal.css', chain: ['.ns-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'mock-sps-modal.css', chain: ['.sps-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'camels-suite-modal.css', chain: ['.camels-card'], prop: 'flexDirection', want: 'column' },
      { sheet: 'prospector-toolkit-modal.css', chain: ['.prospector-modal-card'], prop: 'borderRadius', want: '14px' },
      { sheet: 'lenstronomy-toolkit-modal.css', chain: ['.lenstronomy-modal'], prop: 'borderRadius', want: '14px' },
      { sheet: 'emcee-dynesty-toolkit-modal.css', chain: ['.emcee-dynesty-overlay'], prop: 'position', want: 'fixed' },
      { sheet: 'multi-messenger-modal.css', chain: ['.mm-studio-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'multi-sim-compare-modal.css', chain: ['.ms-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'outflows-lab-modal.css', chain: ['.of-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'mhd-topology-modal.css', chain: ['.mhd-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'substructure-lab-modal.css', chain: ['.sub-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'analysis-view.css', chain: ['.analysis-toolbar'], prop: 'display', want: 'flex' },
      { sheet: 'perf-hud.css', chain: ['.perf-hud-fps'], prop: 'fontWeight', want: '600' },
      { sheet: 'shortcuts-modal.css', chain: ['#shortcuts-modal', '.shortcuts-card'], prop: 'borderRadius', want: '14px' },
      { sheet: 'roi-bundle-panel.css', chain: ['#roi-bundle-panel'], prop: 'borderTopStyle', want: 'solid' },
      { sheet: 'spectrum-explainer-modal.css', chain: ['#spectrum-explainer-modal', '.explainer-card'], prop: 'backdropFilter', want: 'blur(18px) saturate(135%)' },
      { sheet: 'explorer-hud.css', chain: ['.explorer-hud'], prop: 'zIndex', want: '24' },
      { sheet: 'workflow-workbench-modal.css', chain: ['.wf-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'workflow-stepper.css', chain: ['.wf-stepper'], prop: 'position', want: 'fixed' },
      { sheet: 'lss-bao-modal.css', chain: ['.lss-backdrop'], prop: 'zIndex', want: '200' },
      { sheet: 'hands-free-card.css', chain: ['.cgs-hf-card'], prop: 'position', want: 'absolute' },
      { sheet: 'dnd-overlay.css', chain: ['.cgs-dnd-overlay'], prop: 'zIndex', want: '2000' },
      { sheet: 'local-survey-control.css', chain: ['.local-survey-menu'], prop: 'position', want: 'fixed' },
      { sheet: 'settings-accent-theme.css', chain: ['.settings-accent-grid'], prop: 'display', want: 'grid' },
      { sheet: 'physical-intuition-strip.css', chain: ['.physical-intuition-strip'], prop: 'borderRadius', want: '9px' },
      { sheet: 'sightline-finder-popover.css', chain: ['.sf-header'], prop: 'display', want: 'flex' },
      { sheet: 'detectability-strip.css', chain: ['.studio-shell', '.spectra-root', '[data-emission-sb-strip]'], prop: 'display', want: 'flex' },
      { sheet: 'velocity-stack-xcorr.css', chain: ['.spectra-xcorr-strip'], prop: 'zIndex', want: '8' },
      { sheet: 'obs-detectability-controls.css', chain: ['.spectra-root', '.obs-controls-strip'], prop: 'display', want: 'flex' },
      { sheet: 'unified-tooltip.css', chain: ['.cgs-tooltip-card'], prop: 'zIndex', want: '9500' },
      { sheet: 'rail-shortcuts-customizer.css', chain: ['.rail-shortcuts-customizer'], prop: 'borderRadius', want: '8px' },
      { sheet: 'spectra-controls-popover.css', chain: ['.spectra-controls-popover'], prop: 'zIndex', want: '65' },
      { sheet: 'cgs-toast.css', chain: ['.cgs-toast'], prop: 'zIndex', want: '2100' },
      { sheet: 'explorer-mode-shell.css', chain: ['.top-header'], prop: 'gridTemplateColumns', want: 'auto 1fr auto', rootAttrs: { 'data-ui-mode': 'explorer' } },
      { sheet: 'lab-modal-scrollability.css', chain: ['.modal-backdrop', '.sim-modal-card'], prop: 'flexDirection', want: 'column' },
      { sheet: 'top-header-menu-dropdown.css', chain: ['.menu-dropdown'], prop: 'zIndex', want: '60' },
      { sheet: 'spectra-inspector-bar.css', chain: ['.spectra-inspector-bar'], prop: 'display', want: 'flex' },
      { sheet: 'accent-themes-optional.css', chain: [], prop: 'display', want: '', rootAttrs: { 'data-theme': 'dark', 'data-accent-theme': 'solar' }, checkCssVar: ['--accent', '#dca843'] },
      { sheet: 'modal-table-scroll-margins.css', chain: ['.tng-table-wrap'], prop: 'scrollPaddingTop', want: '36px' },
      { sheet: 'ion-zoom-export-glass.css', chain: ['[data-zoom-copy-latex]'], prop: 'whiteSpace', want: 'nowrap' },
      { sheet: 'spectra-dock-popover-controls.css', chain: ['.field-chip'], prop: 'display', want: 'inline-flex' },
      { sheet: 'modal-backdrop-shell.css', chain: ['.modal-backdrop'], prop: 'backdropFilter', want: 'blur(10px) saturate(140%)' },
    ];

    for (const spec of specs) {
      await withDom(({ document }) => {
        loadSheets(document, ['studio.css']);
        if (spec.rootAttrs) {
          for (const [k, v] of Object.entries(spec.rootAttrs)) {
            document.documentElement.setAttribute(k, v);
          }
        }
        const target = spec.chain.length > 0 ? nest(document, ...spec.chain) : document.documentElement;
        if (spec.checkCssVar) {
          const [varName, wantVar] = spec.checkCssVar;
          assert.notEqual(
            getComputedStyle(target).getPropertyValue(varName).trim(),
            wantVar,
            `studio.css alone must not resolve ${spec.sheet} ${varName}`,
          );
          loadSheets(document, [spec.sheet]);
          assert.equal(
            getComputedStyle(target).getPropertyValue(varName).trim(),
            wantVar,
            `${spec.sheet} must resolve ${varName}`,
          );
        } else {
          assert.notEqual(
            getComputedStyle(target)[spec.prop],
            spec.want,
            `studio.css alone must not duplicate ${spec.sheet} ${spec.chain.join(' ')}`,
          );
          loadSheets(document, [spec.sheet]);
          assert.equal(
            getComputedStyle(target)[spec.prop],
            spec.want,
            `${spec.sheet} must style ${spec.chain.join(' ')} ${spec.prop}`,
          );
        }
      });
    }
  });

  it('verifies rest-state Light & Dark Mode contrast and 24px target sizes on modal/drawer delete and danger controls', async () => {
    await withDom(({ document }) => {
      loadSheets(document, [
        'studio.css',
        'notebook-console-drawer.css',
        'bayesian-absorber-modal.css',
        'voigt-lab-modal.css',
      ]);
      for (const sel of ['button.ba-del-btn', 'button.vl-del-btn']) {
        assertMinTargetSize(nest(document, sel), sel);
      }

      const root = document.documentElement;
      for (const theme of ['dark', 'light'] as const) {
        root.setAttribute('data-theme', theme);
        const rs = getComputedStyle(root);
        const canvas = over(rs.getPropertyValue('--bg-canvas'), theme === 'dark' ? [0, 0, 0] : [255, 255, 255]);
        const surface = over(rs.getPropertyValue('--bg-surface'), canvas);
        document.body.replaceChildren();
        const btn = nest(document, '.nb-drawer', '.nb-editor-section', '.nb-editor-bar', '.nb-editor-right', 'button.nb-btn.nb-btn-danger');
        const drawer = btn.closest('.nb-drawer') as HTMLElement;
        const drawerRaw = getComputedStyle(drawer).backgroundColor;
        if (theme === 'light') {
          assert.notEqual(drawerRaw, '', 'light .nb-drawer backgroundColor must resolve');
        }
        // happy-dom leaves dark color-mix(in srgb, var(--bg-surface) 96%, transparent) empty; fall back to --bg-surface over canvas
        const drawerBg = drawerRaw ? over(drawerRaw, canvas) : surface;
        const cs = getComputedStyle(btn);
        const bg = over(cs.backgroundColor, drawerBg);
        const fg = over(cs.color, bg);
        const r = ratio(fg, bg);
        assert.ok(r >= 4.5, `${theme} .nb-btn-danger rest-state contrast is ${r.toFixed(2)}:1`);
      }
    });
  });

  it('verifies LocalDataBrowserModal 24px targets, :focus-visible --accent-primary-text rings, and selected icon contrast', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css']);
      ensureLocalDataBrowserStyles();
      const root = document.documentElement;

      for (const sel of ['button.ldb-root-pill', 'button.ldb-filter-pill', 'button.ldb-btn', 'button.ldb-crumb-btn', 'button.ldb-close']) {
        assertMinTargetSize(nest(document, sel), sel);
      }

      for (const theme of ['dark', 'light'] as const) {
        root.setAttribute('data-theme', theme);
        const rs = getComputedStyle(root);
        const wantAccentText = rs.getPropertyValue('--accent-primary-text').trim();
        const wantFocusRing = rs.getPropertyValue('--focus-ring').trim();
        assert.notEqual(wantAccentText, wantFocusRing, `${theme} --accent-primary-text and --focus-ring must differ`);
        document.body.replaceChildren();

        const btn = nest(document, 'button.ldb-btn');
        btn.focus();
        assert.equal(btn.matches(':focus-visible'), true, `${theme} .ldb-btn must match :focus-visible`);
        const btnCs = getComputedStyle(btn);
        assert.equal(btnCs.outlineWidth, '2px');
        assert.equal(btnCs.outlineStyle, 'solid');
        // Dark mode uses LocalDataBrowserModal's --accent-primary-text; Light mode [data-theme='light'] button:focus-visible (0,2,1) resolves --focus-ring
        assert.equal(btnCs.outlineColor, theme === 'dark' ? wantAccentText : wantFocusRing);

        const icon = nest(document, '.ldb-dialog', '.ldb-body', '.ldb-list', 'button.ldb-entry-row.selected', '.ldb-entry-icon');
        const row = icon.parentElement!;
        const list = row.parentElement!;
        const body = list.parentElement!;
        const dialog = body.parentElement!;
        assert.equal(getComputedStyle(icon).color, wantAccentText);
        const baseBg = theme === 'dark' ? [0, 0, 0] as Rgb : [255, 255, 255] as Rgb;
        const dialogBg = over(getComputedStyle(dialog).backgroundColor, baseBg);
        const bodyBg = over(getComputedStyle(body).backgroundColor, dialogBg);
        const listBg = over(getComputedStyle(list).backgroundColor, bodyBg);
        const rowBg = over(getComputedStyle(row).backgroundColor, listBg);
        const iconFg = over(getComputedStyle(icon).color, rowBg);
        const r = ratio(iconFg, rowBg);
        assert.ok(r >= 4.5, `${theme} .ldb-entry-row.selected .ldb-entry-icon contrast is ${r.toFixed(2)}:1`);
      }
    });
  });

  it('keeps lab controls beside the plots at 1024 px and stacks them only below 900 px', async () => {
    const modals: Array<[sheet: string, body: string, buttons?: string[]]> = [
      ['blazar-neutrino', '.blz-body'],
      ['cmb-spectra', '.cmb-body'],
      ['cosmo-evolution', '.cosmo-evo-body', ['button.cosmo-evo-close-btn', 'button.cosmo-evo-play-btn', 'button.cosmo-evo-step-btn']],
      ['exoplanet-spec', '.exospec-body'],
      ['galactic-dynamics', '.gal-dyn-body'],
      ['grb-afterglow', '.grb-body'],
      ['habitability-ebm', '.hab-body'],
      ['lss-bao', '.lss-body'],
      ['mock-sps', '.sps-body'],
      ['neutron-star', '.ns-body'],
      ['pdr-astrochem', '.pdr-body'],
      ['proto-disk', '.pdisk-body'],
      ['reionization', '.reion-body', ['button.reion-close-btn']],
      ['stellar-evo', '.stevo-body', ['button.stevo-close-btn']],
      ['stellar-wind', '.swind-body'],
      ['transients', '.trn-body'],
      ['xray-binary', '.xrb-body'],
    ];
    for (const width of [1440, 1024, 819]) {
      await withDom(
        ({ document }) => {
          for (const [name, body, buttons = []] of modals) {
            document.head.replaceChildren();
            document.body.replaceChildren();
            const sheet = `${name}-modal.css`;
            loadSheets(document, ['studio.css', sheet]);
            const cs = getComputedStyle(nest(document, body));
            if (width > 900) assert.match(cs.gridTemplateColumns, /^2\d\dpx minmax\(0, 1fr\)$/, `${sheet} at ${width}`);
            else {
              assert.equal(cs.gridTemplateColumns, '1fr', `${sheet} at ${width}`);
              assert.equal(cs.overflowY, 'auto', `${sheet} at ${width}`);
            }
            for (const btn of buttons) assertMinTargetSize(nest(document, btn), btn);
            // One header row does not fit these at 1024 px; the preset label used to print over the title.
            const header = { 'exoplanet-spec': '.exospec-header', 'mock-sps': '.sps-header', 'neutron-star': '.ns-header', reionization: '.reion-header' }[name];
            if (header) assert.equal(getComputedStyle(nest(document, header)).flexWrap === 'wrap', width < 1120, `${header} at ${width}`);
          }
        },
        { width, height: 768 },
      );
    }
  });

  it('never lets a full lens lab column squeeze the picture away', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css', 'lenstronomy-toolkit-modal.css']);
      assert.equal(getComputedStyle(nest(document, '.lenstronomy-stage', '.lenstronomy-canvas-wrap')).flexShrink, '0');
    });
  });

  it('draws native controls in the theme of the app, not of the computer', async () => {
    await withDom(({ document }) => {
      loadSheets(document, ['studio.css']);
      const root = document.documentElement;
      for (const theme of ['dark', 'light']) {
        root.setAttribute('data-theme', theme);
        assert.equal(getComputedStyle(root).getPropertyValue('color-scheme'), theme);
      }
    });
  });

  it('drops the search shortcut chip at the widths where the header would overlap', async () => {
    for (const [width, chip, name] of [[931, false, false], [1024, true, true], [1190, false, true], [1280, true, true]] as const) {
      await withDom(
        ({ document }) => {
          loadSheets(document, ['studio.css']);
          const kbd = nest(document, '.top-header', '.header-breadcrumb', '.crumb-kbd');
          assert.equal(getComputedStyle(kbd).display !== 'none', chip, `shortcut chip at ${width}`);
          document.body.replaceChildren();
          assert.equal(getComputedStyle(nest(document, '.brand-title')).display !== 'none', name, `name at ${width}`);
        },
        { width, height: 698 },
      );
    }
  });

  it('verifies StudioWorkspace Browse all labs and LabsHubModal window-mode menu targets and contrast in Dark and Light themes', async () => {
    await withDom(({ document }) => {
      loadSheets(document, [
        'studio.css',
        'home-calm-graphite.css',
        'workspace-card-pills-stars.css',
        'studio-workspace.css',
        'labs-hub-tactile-calm.css',
        'labs-hub-modal.css',
        'labs-hub-list.css',
      ]);
      const root = document.documentElement;

      for (const theme of ['dark', 'light'] as const) {
        root.setAttribute('data-theme', theme);
        document.body.replaceChildren();
        const rs = getComputedStyle(root);
        const baseBg: Rgb = theme === 'dark' ? [0, 0, 0] : [255, 255, 255];
        const canvas = over(rs.getPropertyValue('--bg-canvas'), baseBg);

        // StudioWorkspace Browse all labs button: >= 24px target & >= 4.5:1 contrast
        const browseBtn = nest(document, '.cgs-studio-workspace', '.cgs-studio-controls', '.cgs-studio-controls-right', 'button.cgs-studio-browse-btn');
        const ws = browseBtn.closest('.cgs-studio-workspace') as HTMLElement;
        ws.classList.add('active');
        assertMinTargetSize(browseBtn, `${theme} .cgs-studio-browse-btn`);
        const wsBg = over(getComputedStyle(ws).backgroundColor, canvas);
        const browseFg = over(getComputedStyle(browseBtn).color, wsBg);
        const browseRatio = ratio(browseFg, wsBg);
        assert.ok(browseRatio >= 4.5, `${theme} .cgs-studio-browse-btn contrast is ${browseRatio.toFixed(2)}:1`);

        // LabsHubModal window-mode menu trigger & menu items: >= 24px targets & >= 4.5:1 contrast
        const trigger = nest(document, '.labs-hub-window', '.labs-hub-toolkit-card', '.labs-hub-toolkit-actions', 'button.labs-hub-window-menu-trigger');
        assertMinTargetSize(trigger, `${theme} .labs-hub-window-menu-trigger`, 24, 24);
        const win = trigger.closest('.labs-hub-window') as HTMLElement;
        const winBg = over(getComputedStyle(win).backgroundColor, canvas);
        const triggerFg = over(getComputedStyle(trigger).color, winBg);
        const triggerRatio = ratio(triggerFg, winBg);
        assert.ok(triggerRatio >= 4.5, `${theme} .labs-hub-window-menu-trigger contrast is ${triggerRatio.toFixed(2)}:1`);

        const menu = nest(document, '.labs-hub-window', '.labs-hub-window-menu');
        menu.setAttribute('hidden', '');
        assert.equal(getComputedStyle(menu).display, 'none', `${theme} hidden window menu must not display`);
        menu.removeAttribute('hidden');
        assert.equal(getComputedStyle(menu).display, 'flex', `${theme} open window menu displays as flex`);
        assert.equal(getComputedStyle(menu).position, 'fixed', `${theme} open window menu is fixed`);

        const item = document.createElement('button');
        item.className = 'labs-hub-window-menu-item';
        menu.appendChild(item);
        assertMinTargetSize(item, `${theme} .labs-hub-window-menu-item`);
        const menuBg = over(getComputedStyle(menu).backgroundColor, winBg);
        const itemFg = over(getComputedStyle(item).color, menuBg);
        const itemRatio = ratio(itemFg, menuBg);
        assert.ok(itemRatio >= 4.5, `${theme} .labs-hub-window-menu-item contrast is ${itemRatio.toFixed(2)}:1`);
      }
    });
  });

  it('verifies LabsHub compact grouped list >=10-row density at 1280x720, >=24px targets, and Dark/Light >=4.5:1 contrast', async () => {
    await withDom(
      ({ document }) => {
        loadSheets(document, [
          'studio.css',
          'home-calm-graphite.css',
          'workspace-card-pills-stars.css',
          'labs-hub-tactile-calm.css',
          'labs-hub-modal.css',
          'labs-hub-list.css',
        ]);
        const root = document.documentElement;

        for (const theme of ['dark', 'light'] as const) {
          root.setAttribute('data-theme', theme);
          document.body.replaceChildren();
          const rs = getComputedStyle(root);
          const baseBg: Rgb = theme === 'dark' ? [0, 0, 0] : [255, 255, 255];
          const canvas = over(rs.getPropertyValue('--bg-canvas'), baseBg);

          const win = nest(document, '.labs-hub-window');
          const winBg = over(getComputedStyle(win).backgroundColor, canvas);

          // Compact row height + chrome budget at 1280x720 fits >= 10 rows without scrolling
          const mission = nest(document, '.labs-hub-window', '.labs-hub-missions', '.labs-hub-missions-grid', 'button.labs-hub-mission-card');
          assertMinTargetSize(mission, `${theme} .labs-hub-mission-card`, 24, 24);
          assert.equal(getComputedStyle(mission).height, '30px', `${theme} mission button stays compact 30px`);

          const tkCard = nest(document, '.labs-hub-window', '.labs-hub-toolkits', '.labs-hub-toolkits-grid', '.labs-hub-toolkit-card');
          const tkRowH = parseFloat(getComputedStyle(tkCard).height);
          assert.ok(tkRowH > 0 && tkRowH <= 38, `${theme} toolkit row height (${tkRowH}px) must stay compact <= 38px`);
          const tkOpen = nest(document, '.labs-hub-window', '.labs-hub-toolkit-card', 'button.labs-hub-toolkit-open');
          assertMinTargetSize(tkOpen, `${theme} .labs-hub-toolkit-open`, 24, 24);

          const labCard = nest(document, '.labs-hub-window', '.labs-hub-grid', '.labs-hub-group', '.labs-hub-card-shell');
          const labRowH = parseFloat(getComputedStyle(labCard).height);
          assert.ok(labRowH > 0 && labRowH <= 38, `${theme} lab row height (${labRowH}px) must stay compact <= 38px`);
          // At 1280x720: 96vh (~691px) minus header (~65px), tabs (~51px), body padding (38px), missions (36px), toolkits head (28px) => ~473px
          assert.ok(Math.floor(473 / tkRowH) >= 10, `${theme} 1280x720 viewport must fit >= 10 compact rows (got ${Math.floor(473 / tkRowH)})`);

          const labBtn = nest(document, '.labs-hub-window', '.labs-hub-card-shell', 'button.labs-hub-card');
          assertMinTargetSize(labBtn, `${theme} .labs-hub-card`, 24, 24);

          const starBtn = nest(document, '.labs-hub-window', '.labs-hub-card-shell', 'button.cgs-star-btn');
          assertMinTargetSize(starBtn, `${theme} .cgs-star-btn`, 24, 24);

          const backendsBtn = nest(document, '.labs-hub-window', '.labs-hub-toolkits-head', 'button.labs-hub-backends-shortcut');
          assertMinTargetSize(backendsBtn, `${theme} .labs-hub-backends-shortcut`, 24, 24);
          assert.notEqual(getComputedStyle(backendsBtn).borderRadius, '999px', `${theme} backends shortcut must not be a decorative 999px pill`);
          const backendsBg = over(getComputedStyle(backendsBtn).backgroundColor, winBg);
          const backendsFg = over(getComputedStyle(backendsBtn).color, backendsBg);
          assert.ok(ratio(backendsFg, backendsBg) >= 4.5, `${theme} .labs-hub-backends-shortcut contrast >= 4.5:1`);

          const groupTitle = nest(document, '.labs-hub-window', '.labs-hub-grid', '.labs-hub-group', 'h3.labs-hub-group-title');
          const groupFg = over(getComputedStyle(groupTitle).color, winBg);
          assert.ok(ratio(groupFg, winBg) >= 4.5, `${theme} .labs-hub-group-title contrast >= 4.5:1`);

          for (const statusVal of ['real', 'installed', 'setup', 'checking', 'preview'] as const) {
            const statusBtn = nest(
              document,
              '.labs-hub-window',
              '.labs-hub-toolkit-card',
              `button.labs-hub-status[data-status="${statusVal}"]`,
            );
            assertMinTargetSize(statusBtn, `${theme} .labs-hub-status[data-status="${statusVal}"]`, 24, 24);
            const statusFg = over(getComputedStyle(statusBtn).color, winBg);
            const r = ratio(statusFg, winBg);
            assert.ok(r >= 4.5, `${theme} .labs-hub-status[data-status="${statusVal}"] contrast is ${r.toFixed(2)}:1 < 4.5:1`);
          }
        }
      },
      { width: 1280, height: 720 },
    );
  });
});
