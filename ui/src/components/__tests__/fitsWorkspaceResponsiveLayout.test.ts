import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  FitsWorkspace,
  computeFitsCanvasHudLayout,
  type FitsCanvasRect,
} from '../FitsWorkspace';

const UI_ROOT = process.cwd();

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

function rectsOverlap(a: FitsCanvasRect, b: FitsCanvasRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe('Wave 161: 2D Maps Full-Width Responsive Layout & Adaptive Canvas Fill', () => {
  const fitsSrc = readUi('src/components/FitsWorkspace.ts');
  const fitsTactileCss = readUi('src/styles/fits-workspace-tactile.css');

  it('removes horizontal max-width caps and defines full-width desktop docked rail in cascade order', () => {
    assert.match(
      fitsSrc,
      /\.cgs-fits-workspace\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*none;/,
      '.cgs-fits-workspace must expand across 100% width with max-width: none',
    );
    assert.match(
      fitsSrc,
      /\.cgs-fits-body\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*none;/,
      '.cgs-fits-body must expand across 100% width with max-width: none',
    );
    assert.match(
      fitsSrc,
      /\.cgs-fits-canvas-stage\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*none;/,
      '.cgs-fits-canvas-stage must expand across 100% width with max-width: none',
    );
    assert.match(
      fitsTactileCss,
      /\.cgs-fits-workspace\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*none;/,
      'fits-workspace-tactile.css must enforce width: 100% and max-width: none on .cgs-fits-workspace',
    );

    const max1320Idx = fitsSrc.indexOf('@media (max-width: 1320px)');
    const max960Idx = fitsSrc.indexOf('@media (max-width: 960px)');
    const min1024Idx = fitsSrc.indexOf('@media (min-width: 1024px)');
    assert.ok(max1320Idx > 0 && max960Idx > max1320Idx, 'Expected 1320px and 960px breakpoints');
    assert.ok(
      min1024Idx > max960Idx,
      '@media (min-width: 1024px) desktop docked rail rules must appear after max-width: 1320px/960px rules in cascade',
    );

    assert.match(
      fitsSrc,
      /@media\s*\(min-width:\s*1024px\)\s*\{[\s\S]*?\.cgs-fits-body\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+clamp\(280px,\s*24vw,\s*380px\);/,
      'Desktop >= 1024px must dock inspector in a compact right rail beside the 1fr canvas stage',
    );
    assert.match(
      fitsSrc,
      /\.cgs-fits-body\.is-rail-collapsed[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);/,
      'Collapsed inspector rail must expand canvas stage to full 1fr width',
    );
    assert.match(
      fitsSrc,
      /\.cgs-fits-body\s*>\s*\.obs2d-drawer\s*>\s*\.obs2d-card\s*\{[^}]*min-height:\s*176px;/,
      'Docked inspector cards must reserve >= 176px min-height so stacked KPI + 76px histogram never clips',
    );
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

  it('syncs .is-rail-collapsed state dynamically and observes both canvas stage and canvas in ResizeObserver', () => {
    assert.match(
      fitsSrc,
      /this\.ro\.observe\(this\.canvasStageEl\);\s*this\.ro\.observe\(this\.canvasEl\);/,
      'FitsWorkspace must observe both canvasStageEl and canvasEl via ResizeObserver for responsive HiDPI redraws',
    );

    const makeClassList = (initial: string[] = []) => {
      const set = new Set(initial);
      return {
        contains: (cls: string) => set.has(cls),
        toggle: (cls: string, force?: boolean) => {
          const next = force === undefined ? !set.has(cls) : force;
          if (next) set.add(cls);
          else set.delete(cls);
          return next;
        },
      };
    };

    const bodyClassList = makeClassList();
    const drawerClassList = makeClassList();
    const pvClassList = makeClassList();

    const ws = Object.create(FitsWorkspace.prototype) as {
      bodyEl: { classList: ReturnType<typeof makeClassList> };
      inspector: {
        drawerEl: { classList: ReturnType<typeof makeClassList> };
        pvPanelEl: { classList: ReturnType<typeof makeClassList> };
      };
      syncBodyRailState: () => void;
    };
    ws.bodyEl = { classList: bodyClassList };
    ws.inspector = {
      drawerEl: { classList: drawerClassList },
      pvPanelEl: { classList: pvClassList },
    };

    // Drawer open, PV hidden -> rail active
    ws.syncBodyRailState();
    assert.equal(bodyClassList.contains('is-rail-collapsed'), false);

    // Drawer collapsed, PV hidden -> rail collapses so canvas fills 100% width
    drawerClassList.toggle('collapsed', true);
    ws.syncBodyRailState();
    assert.equal(bodyClassList.contains('is-rail-collapsed'), true);

    // Drawer collapsed, PV visible -> rail re-opens for PV diagram
    pvClassList.toggle('visible', true);
    ws.syncBodyRailState();
    assert.equal(bodyClassList.contains('is-rail-collapsed'), false);

    // PV hidden again -> rail collapses cleanly
    pvClassList.toggle('visible', false);
    ws.syncBodyRailState();
    assert.equal(bodyClassList.contains('is-rail-collapsed'), true);
  });

  it('maintains WCAG/tooltip invariants with zero raw title= attributes in FitsWorkspace', () => {
    assert.equal(/\stitle\s*=/.test(fitsSrc), false, 'FitsWorkspace must not use raw title= attributes');
    const opens = (fitsTactileCss.match(/\{/g) ?? []).length;
    const closes = (fitsTactileCss.match(/\}/g) ?? []).length;
    assert.equal(opens, closes, 'fits-workspace-tactile.css must have balanced braces');
  });
});
