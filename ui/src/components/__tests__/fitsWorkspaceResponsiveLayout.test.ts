import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';

import {
  FitsWorkspace,
  computeFitsCanvasHudLayout,
  type FitsCanvasRect,
} from '../FitsWorkspace';

const UI_ROOT = process.cwd();

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

type Rule = CSSRule & { selectorText?: string; conditionText?: string; media?: { mediaText: string }; cssRules?: CSSRule[]; style?: CSSStyleDeclaration };
const mediaOf = (r: Rule) => r.conditionText ?? r.media?.mediaText ?? '';

// The component injects its stylesheet once per process; keep the text so every test gets it.
let workspaceCss = '';

/** Mount FitsWorkspace in happy-dom plus the lazily loaded tactile stylesheet. */
async function withFits<T>(fn: (ws: FitsWorkspace, sheet: Rule[]) => T | Promise<T>, width = 1440): Promise<T> {
  return withDom(async () => {
    const ws = new FitsWorkspace();
    document.body.appendChild(ws.el);
    const tactile = document.createElement('style');
    tactile.id = 'fits-tactile-under-test';
    tactile.textContent = readUi('src/styles/fits-workspace-tactile.css');
    document.head.appendChild(tactile);
    let own = document.getElementById('cgs-fits-workspace-styles') as HTMLStyleElement | null;
    if (own) workspaceCss = own.textContent ?? '';
    else {
      own = document.createElement('style');
      own.id = 'cgs-fits-workspace-styles';
      own.textContent = workspaceCss;
      document.head.appendChild(own);
    }
    const sheet = Array.from(own.sheet!.cssRules) as Rule[];
    return fn(ws, sheet);
  }, { width });
}

function rectsOverlap(a: FitsCanvasRect, b: FitsCanvasRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe('Wave 161: 2D Maps Full-Width Responsive Layout & Adaptive Canvas Fill', () => {
  it('mounted workspace: no horizontal max-width caps, desktop docked rail, rail collapse, 176px cards', async () => {
    await withFits((ws, sheet) => {
      for (const sel of ['.cgs-fits-workspace', '.cgs-fits-body', '.cgs-fits-canvas-stage']) {
        const el = sel === '.cgs-fits-workspace' ? ws.el : ws.el.querySelector<HTMLElement>(sel)!;
        const cs = getComputedStyle(el);
        assert.equal(cs.width, '100%', `${sel} expands across 100% width`);
        assert.equal(cs.maxWidth, 'none', `${sel} has no max-width cap`);
      }
      const body = ws.el.querySelector<HTMLElement>('.cgs-fits-body')!;
      assert.equal(getComputedStyle(body).display, 'grid', 'desktop body is a grid (docked rail)');

      const idx = (q: string) => sheet.findIndex((r) => mediaOf(r) === q);
      const max1320 = idx('(max-width: 1320px)');
      const max960 = idx('(max-width: 960px)');
      const min1024 = idx('(min-width: 1024px)');
      assert.ok(max1320 >= 0 && max960 > max1320, 'Expected 1320px and 960px breakpoints in cascade order');
      assert.ok(min1024 > max960, 'min-width 1024px docked-rail rules come after the max-width rules');

      const desktop = sheet[min1024].cssRules as unknown as Rule[];
      const bodyRule = Array.from(desktop).find((r) => r.selectorText === '.cgs-fits-body')!;
      assert.equal(bodyRule.style!.display, 'grid');
      assert.equal(bodyRule.style!.gridTemplateColumns, 'clamp(200px, 16vw, 260px) minmax(0, 1fr) clamp(280px, 24vw, 380px)', 'settings column, canvas 1fr, compact right rail');
      const collapsed = Array.from(desktop).find((r) => /\.cgs-fits-body\.is-rail-collapsed/.test(r.selectorText ?? ''))!;
      assert.equal(collapsed.style!.gridTemplateColumns, 'clamp(200px, 16vw, 260px) minmax(0, 1fr)', 'collapsed rail gives the canvas the rest of the width');

      const card = ws.el.querySelector<HTMLElement>('.cgs-fits-body > .obs2d-drawer > .obs2d-card')!;
      assert.equal(getComputedStyle(card).minHeight, '176px', 'docked cards reserve 176px so KPI + histogram never clip');

      // The tactile sheet also keeps the workspace uncapped.
      const tactileRule = Array.from((document.getElementById('fits-tactile-under-test') as HTMLStyleElement).sheet!.cssRules as unknown as Rule[]).find((r) => r.selectorText === '.cgs-fits-workspace' && r.style?.maxWidth === 'none' && r.style?.width === '100%');
      assert.ok(tactileRule, 'the tactile sheet itself keeps .cgs-fits-workspace at width 100% and max-width none');
    });
  });

  it('preserves exact 1:1 physical aspect ratio, symmetric composite centering, and zero HUD overlap across all 4 viewports + FHD/ultrawide', () => {
    // Stage dimensions after top header (40), fits header (38), obs2d toolbar (34), status bar (28),
    // left rail (48 on desktop, 0 on mobile), and docked right rail on >= 1024px.
    const stages: Array<[string, number, number, number]> = [
      ['Desktop 1440x900 (docked rail)', 1047, 760, 1],
      ['Desktop 1440x900 (rail collapsed)', 1392, 760, 1],
      ['Laptop 1366x768 (docked rail)', 990, 628, 1],
      ['Tablet/Small Desktop 1024x768 (docked rail)', 696, 628, 1],
      ['Mobile 390x844 (stacked)', 382, 420, 1],
      ['FHD 1920x1080 (docked rail)', 1492, 940, 1],
      ['Ultrawide 2560x1080 (docked rail)', 2132, 940, 1],
      ['Wide FITS 3:2 on 1440x900', 1047, 760, 1.5],
      ['Tall FITS 3:4 on 1440x900', 1047, 760, 0.75],
    ];

    for (const [label, stageW, stageH, aspect] of stages) {
      const layout = computeFitsCanvasHudLayout(stageW, stageH, aspect);
      const { mapRect, provenanceRect, colorbarBarRect, colorbarGroupRect, scalebarRect } = layout;

      // Exact physical aspect ratio preserved within 1px rounding tolerance
      const actualAspect = mapRect.w / mapRect.h;
      assert.ok(
        Math.abs(actualAspect - aspect) <= Math.max(0.02, aspect / Math.min(mapRect.w, mapRect.h)),
        `[${label}] expected aspect ${aspect}, got ${actualAspect.toFixed(4)} (${mapRect.w}x${mapRect.h})`,
      );

      // Zero horizontal or vertical overflow
      assert.ok(mapRect.x >= 0 && mapRect.y >= 0, `[${label}] mapRect origin must be non-negative`);
      assert.ok(
        colorbarGroupRect.x + colorbarGroupRect.w <= stageW,
        `[${label}] colorbarGroupRect right edge (${colorbarGroupRect.x + colorbarGroupRect.w}) must stay within ${stageW}`,
      );
      assert.ok(
        mapRect.y + mapRect.h <= stageH,
        `[${label}] mapRect bottom (${mapRect.y + mapRect.h}) must stay within ${stageH}`,
      );

      // Zero overlap between provenance, map, and colorbar
      assert.ok(
        colorbarBarRect.x >= mapRect.x + mapRect.w + 8 && colorbarBarRect.h === mapRect.h,
        `[${label}] colorbar bar must sit cleanly right of mapRect with matching height`,
      );
      assert.equal(rectsOverlap(provenanceRect, mapRect), false, `[${label}] provenance must not overlap map`);
      assert.equal(rectsOverlap(colorbarGroupRect, mapRect), false, `[${label}] colorbar must not overlap map`);
      assert.equal(
        rectsOverlap(provenanceRect, colorbarGroupRect),
        false,
        `[${label}] provenance must not overlap colorbar`,
      );
      assert.ok(
        scalebarRect.x >= mapRect.x &&
          scalebarRect.y >= mapRect.y &&
          scalebarRect.x + scalebarRect.w <= mapRect.x + mapRect.w &&
          scalebarRect.y + scalebarRect.h <= mapRect.y + mapRect.h,
        `[${label}] scalebar must remain strictly inside mapRect`,
      );

      // When height-limited on wide viewports, the (map + colorbar) composite is symmetrically centered
      const padR = layout.compact ? 78 : 96;
      const availW = stageW - (layout.compact ? 8 : 12) - padR;
      if (mapRect.w < availW - 4) {
        const leftGap = mapRect.x;
        const rightGap = stageW - (mapRect.x + mapRect.w + padR);
        assert.ok(
          Math.abs(leftGap - rightGap) <= 2,
          `[${label}] expected symmetric composite centering (leftGap=${leftGap}, rightGap=${rightGap})`,
        );
      }
    }

    // Verify desktop docked side-rail materially grows 1:1 map area vs legacy bottom-stacked layout
    const legacy1440 = computeFitsCanvasHudLayout(1372, 616, 1);
    const docked1440 = computeFitsCanvasHudLayout(1047, 760, 1);
    const areaGain = (docked1440.mapRect.w * docked1440.mapRect.h) / (legacy1440.mapRect.w * legacy1440.mapRect.h);
    assert.ok(
      areaGain >= 1.4,
      `Expected docked side-rail at 1440x900 to increase 1:1 map area by >= 40%, got ${((areaGain - 1) * 100).toFixed(1)}%`,
    );
  });

  it('syncs .is-rail-collapsed state dynamically and observes both canvas stage and canvas in ResizeObserver', async () => {
    await withDom(() => {
      const observed: Element[] = [];
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        observe(el: Element) { observed.push(el); }
        unobserve() {}
        disconnect() {}
      };
      const ws = new FitsWorkspace();
      document.body.appendChild(ws.el);
      assert.ok(observed.includes(ws.el.querySelector('.cgs-fits-canvas-stage')!), 'canvas stage observed');
      assert.ok(observed.includes((ws as unknown as { canvasEl: Element }).canvasEl), 'canvas observed for HiDPI redraws');

      const body = ws.el.querySelector<HTMLElement>('.cgs-fits-body')!;
      const insp = (ws as unknown as { inspector: { drawerEl: HTMLElement; pvPanelEl: HTMLElement } }).inspector;
      const sync = () => (ws as unknown as { syncBodyRailState(): void }).syncBodyRailState();
      insp.drawerEl.classList.remove('collapsed');
      sync();
      assert.equal(body.classList.contains('is-rail-collapsed'), false, 'drawer open, PV hidden: rail active');
      insp.drawerEl.classList.add('collapsed');
      sync();
      assert.equal(body.classList.contains('is-rail-collapsed'), true, 'drawer collapsed: canvas fills width');
      insp.pvPanelEl.classList.add('visible');
      sync();
      assert.equal(body.classList.contains('is-rail-collapsed'), false, 'PV visible re-opens the rail');
      insp.pvPanelEl.classList.remove('visible');
      sync();
      assert.equal(body.classList.contains('is-rail-collapsed'), true, 'PV hidden again: rail collapses');
    });
  });

  it('maintains tooltip invariants: no native title= in the mounted workspace, controls use data-tip, stylesheets parse', async () => {
    await withFits((ws, sheet) => {
      assert.equal(ws.el.querySelectorAll('[title]').length, 0, 'FitsWorkspace must not render title= attributes');
      assert.ok(ws.el.querySelectorAll('[data-tip]').length >= 10, 'controls carry data-tip hints');
      assert.ok(sheet.length > 20, 'workspace stylesheet parsed into rules');
    });
    const css = readUi('src/styles/fits-workspace-tactile.css');
    assert.equal((css.match(/\{/g) ?? []).length, (css.match(/\}/g) ?? []).length, 'fits-workspace-tactile.css has balanced braces');
  });
});
