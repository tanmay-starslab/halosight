import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  FitsWorkspace,
  computeFitsCanvasHudLayout,
  computeNicePhysicalScalebar,
  paintStretchColorbarRamp,
  sampleColorbarStretchFraction,
  type FitsCanvasRect,
} from '../components/FitsWorkspace';
import {
  Observatory2DInspector,
  evalStretchValue,
  prepareStretchContext,
} from '../components/Observatory2DInspector';
import { lut } from '../engine/colormaps';

const UI_ROOT = process.cwd();

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

function rectsOverlap(a: FitsCanvasRect, b: FitsCanvasRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('Wave 97D: 2D Maps Calm Graphite Polish & Colorbar/Scalebar Contrast', () => {
  const fitsSrc = readUi('src/components/FitsWorkspace.ts');
  const obsSrc = readUi('src/components/Observatory2DInspector.ts');
  const obsCss = readUi('src/styles/observatory-2d-inspector.css');
  const fitsTactileCss = readUi('src/styles/fits-workspace-tactile.css');

  it('aligns 2D Maps toolbar & inspector surfaces to Calm Graphite tokens without pill-button or heavy-shadow clutter', () => {
    // observatory-2d-inspector.css: quiet ghost chip buttons, Calm Graphite #171717/#212121/#2a2a2a, no heavy 50px dialog shadow
    assert.ok(
      obsCss.includes('var(--bg-surface, #212121)') &&
        obsCss.includes('var(--bg-rail, #171717)') &&
        obsCss.includes('var(--bg-surface-2, #2a2a2a)'),
      'observatory-2d-inspector.css must align dark surfaces to Calm Graphite (#171717/#212121/#2a2a2a)',
    );
    assert.ok(
      obsCss.includes('var(--bg-surface, #ffffff)') && obsCss.includes('var(--bg-card, #f4f4f4)'),
      'observatory-2d-inspector.css must align light surfaces to warm-neutral tokens',
    );
    assert.equal(
      obsCss.includes('0 20px 50px rgba(0, 0, 0, 0.55)'),
      false,
      'observatory-2d-inspector.css must not use heavy 50px drop shadows on DS9 dialog',
    );
    assert.match(
      obsCss,
      /\.obs2d-chip-btn\s*\{[^}]*border:\s*1px solid transparent;[^}]*background:\s*transparent;/,
      '.obs2d-chip-btn must default to a quiet borderless ghost control',
    );
    assert.ok(
      obsCss.includes('.obs2d-chip-btn:focus-visible') && obsCss.includes('@media (max-width: 960px)'),
      'observatory-2d-inspector.css must define focus-visible outlines and 960px compact toolbar rules',
    );

    // FitsWorkspace.ts: quiet ghost action buttons, no sync-dot glow shadow, no dark navy canvas in light theme
    assert.match(
      fitsSrc,
      /\.cgs-fits-btn\s*\{[^}]*border:\s*1px solid transparent;[^}]*background:\s*transparent;/,
      '.cgs-fits-btn must default to a quiet borderless ghost button',
    );
    assert.equal(
      fitsSrc.includes('background: #0d1522;'),
      false,
      'FitsWorkspace light theme CSS must not hardcode dark navy #0d1522 on .cgs-fits-canvas',
    );
    assert.equal(
      fitsSrc.includes('box-shadow: 0 0 0 2px rgba(34, 197, 94'),
      false,
      'FitsWorkspace must not attach glow box-shadow rings to .cgs-fits-sync-dot',
    );

    // fits-workspace-tactile.css: Calm Graphite overrides for FitsWorkspace (no heavy glass blur or card shadow on canvas)
    assert.ok(
      fitsTactileCss.includes('.cgs-fits-workspace .cgs-fits-canvas'),
      'fits-workspace-tactile.css must define .cgs-fits-workspace .cgs-fits-canvas rule',
    );
    assert.equal(
      fitsTactileCss.includes('var(--tactile-card-shadow)'),
      false,
      'fits-workspace-tactile.css must not apply heavy card drop-shadow to .cgs-fits-canvas',
    );
    assert.equal(
      fitsTactileCss.includes('inset 0 1px 0 rgba(255, 255, 255, 0.08)'),
      false,
      'fits-workspace-tactile.css must not apply specular pill-button inset shadows to FitsWorkspace controls',
    );

    // Observatory2DInspector.ts: no legacy dark-navy #0b0e15 / #0a0d14 / rgba(7, 10, 17, ...) fills
    assert.equal(
      /#0b0e15|#0a0d14|rgba\(7,\s*10,\s*17/.test(obsSrc),
      false,
      'Observatory2DInspector canvas overlays and sparklines must use Calm Graphite #171717 instead of dark navy',
    );
  });

  it('computes non-overlapping colorbar, physical kpc scalebar, provenance badge, and WCS scalebar at 1280x720 and 900x600', () => {
    const viewports: Array<[string, number, number]> = [
      ['Desktop 1280x720 full', 1280, 720],
      ['Desktop 1280x720 stage', 980, 480],
      ['Compact 900x600 full', 900, 600],
      ['Compact 900x600 stage', 620, 340],
      ['Narrow 420x260 stage', 420, 260],
    ];
    const aspects = [1, 1.5, 0.75];

    for (const [label, vw, vh] of viewports) {
      for (const aspect of aspects) {
        const layout = computeFitsCanvasHudLayout(vw, vh, aspect);
        const { mapRect, provenanceRect, colorbarBarRect, colorbarGroupRect, scalebarRect } = layout;

        // Provenance badge sits cleanly above mapRect and inside canvas bounds
        assert.ok(provenanceRect.y >= 4, `[${label} a=${aspect}] provenanceRect.y must stay inside top margin`);
        assert.ok(
          provenanceRect.y + provenanceRect.h <= mapRect.y - 4,
          `[${label} a=${aspect}] provenanceRect must not overlap mapRect`,
        );

        // Colorbar sits cleanly in right gutter outside mapRect and within canvas width
        assert.ok(
          colorbarBarRect.x >= mapRect.x + mapRect.w + 8,
          `[${label} a=${aspect}] colorbar must leave >= 8px gutter from mapRect`,
        );
        assert.ok(
          colorbarGroupRect.x + colorbarGroupRect.w <= vw,
          `[${label} a=${aspect}] colorbarGroupRect must stay inside canvas width`,
        );

        // Scalebar sits cleanly inside bottom-left of mapRect
        assert.ok(
          scalebarRect.x >= mapRect.x &&
            scalebarRect.y >= mapRect.y &&
            scalebarRect.x + scalebarRect.w <= mapRect.x + mapRect.w &&
            scalebarRect.y + scalebarRect.h <= mapRect.y + mapRect.h,
          `[${label} a=${aspect}] scalebarRect must stay inside mapRect`,
        );

        // Simulated bottom-right WCS dual scalebar (<= 42% of mapRect.w)
        const wcsW = Math.min(Math.max(64, Math.floor(mapRect.w * 0.42)), mapRect.w - scalebarRect.w - 14);
        const wcsScalebarRect: FitsCanvasRect = {
          x: mapRect.x + mapRect.w - wcsW - 6,
          y: mapRect.y + mapRect.h - 26 - 6,
          w: wcsW,
          h: 26,
        };

        // Pairwise zero-overlap check across all HUD elements
        const hudRects: Array<[string, FitsCanvasRect]> = [
          ['provenance', provenanceRect],
          ['colorbarGroup', colorbarGroupRect],
          ['scalebar', scalebarRect],
          ['wcsScalebar', wcsScalebarRect],
        ];
        for (let i = 0; i < hudRects.length; i++) {
          for (let j = i + 1; j < hudRects.length; j++) {
            const [nameA, rectA] = hudRects[i];
            const [nameB, rectB] = hudRects[j];
            assert.equal(
              rectsOverlap(rectA, rectB),
              false,
              `[${label} a=${aspect}] ${nameA} (${JSON.stringify(rectA)}) must not overlap ${nameB} (${JSON.stringify(rectB)})`,
            );
          }
        }
      }
    }
  });

  it('formats crisp 1-2-5 physical scalebar metrics in pc, kpc, and Mpc', () => {
    const cgm = computeNicePhysicalScalebar(150, 420, 120);
    assert.ok(cgm !== null && cgm.label.endsWith(' kpc') && cgm.barPx <= 120 && cgm.barPx >= 18);

    const icm = computeNicePhysicalScalebar(3000, 420, 120);
    assert.ok(icm !== null && icm.label.endsWith(' Mpc') && icm.barPx <= 120);

    const ism = computeNicePhysicalScalebar(0.8, 420, 120);
    assert.ok(ism !== null && ism.label.endsWith(' pc') && ism.barPx <= 120);

    assert.equal(computeNicePhysicalScalebar(0, 420, 120), null);

    // Exact pixel-to-kpc consistency on narrow maps (never independently clamp barPx)
    const narrow = computeNicePhysicalScalebar(150, 55, 40);
    assert.ok(narrow !== null, '55px map with 40px budget should pick 100 kpc (~18.3px)');
    assert.ok(
      Math.abs(narrow.barPx - (narrow.valueKpc / 300) * 55) < 1e-9,
      `narrow scalebar barPx (${narrow.barPx}) must match exact physical span`,
    );
    assert.ok(narrow.barPx >= 18 && narrow.barPx <= 40);

    // Omit scalebar instead of drawing an inaccurate bar when no 1-2-5 step fits
    assert.equal(computeNicePhysicalScalebar(150, 40, 17), null);
  });

  it('preserves full source aspect ratio for extreme FITS maps and samples active stretch on colorbar', () => {
    const wide = computeFitsCanvasHudLayout(1280, 720, 8);
    assert.ok(
      Math.abs(wide.mapRect.w / wide.mapRect.h - 8) < 0.1,
      `8:1 map aspect ratio must be preserved, got ${wide.mapRect.w}/${wide.mapRect.h}`,
    );
    assert.equal(rectsOverlap(wide.provenanceRect, wide.mapRect), false);
    assert.equal(rectsOverlap(wide.colorbarGroupRect, wide.mapRect), false);

    const tall = computeFitsCanvasHudLayout(1280, 720, 0.125);
    assert.ok(
      Math.abs(tall.mapRect.w / tall.mapRect.h - 0.125) < 0.01,
      `1:8 map aspect ratio must be preserved, got ${tall.mapRect.w}/${tall.mapRect.h}`,
    );
    assert.equal(rectsOverlap(tall.provenanceRect, tall.mapRect), false);
    assert.equal(rectsOverlap(tall.colorbarGroupRect, tall.mapRect), false);

    // Colorbar stretch sampling must match evalStretchValue for log/sqrt/contrast+bias
    const values = [0, 10, 25, 50, 100];
    const logCtx = prepareStretchContext(values, 0, 100, 'log', false, false, 1.0, 0.5);
    const logMid = sampleColorbarStretchFraction(logCtx, 0, 100, 0.5);
    assert.ok(
      Math.abs(logMid - evalStretchValue(logCtx, 50)) < 1e-12,
      'log colorbar midpoint must match evalStretchValue at (vLo + vHi) / 2',
    );
    assert.ok(logMid > 0.8, `log stretch midpoint should be > 0.8, got ${logMid}`);

    const biasedCtx = prepareStretchContext(values, 0, 100, 'linear', false, false, 1.8, 0.35);
    const biasedMid = sampleColorbarStretchFraction(biasedCtx, 0, 100, 0.5);
    assert.ok(
      Math.abs(biasedMid - evalStretchValue(biasedCtx, 50)) < 1e-12,
      'contrast/bias colorbar midpoint must match evalStretchValue',
    );
  });

  it('aligns FitsWorkspace.exportCanvasPng colorbar pixel ramp with drawCanvasColorbar across stretches and contrast/bias', () => {
    const values = new Float32Array([0, 2, 5, 10, 25, 50, 80, 100]);
    const desc = {
      label: 'Test Map',
      width: 4,
      height: 2,
      values,
      unit: 'Jy/beam',
      yUp: false,
      diverging: false,
    };

    for (const mode of ['asinh', 'log', 'hist_eq'] as const) {
      const sctx = prepareStretchContext(values, 0, 100, mode, false, false, 1.6, 0.38);

      // Capture drawCanvasColorbar fills
      const liveRects: Array<{ y: number; fill: string }> = [];
      const liveCtx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'top',
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        fillRect(this: { fillStyle: string }, _x: number, y: number, _w: number, _h: number) {
          liveRects.push({ y, fill: String(this.fillStyle) });
        },
        strokeRect() {},
        fillText() {},
      };
      const layout = computeFitsCanvasHudLayout(960, 760, 2);
      const ws = Object.create(FitsWorkspace.prototype) as any;
      ws.drawCanvasColorbar(
        liveCtx as unknown as CanvasRenderingContext2D,
        layout,
        'viridis',
        0,
        100,
        'Jy/beam',
        false,
        sctx,
      );

      // Capture exportCanvasPng colorbar fills with a mocked document.createElement('canvas')
      const exportCbRects: Array<{ y: number; fill: string }> = [];
      const origDoc = (globalThis as any).document;
      const exportCtx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'top',
        imageSmoothingEnabled: true,
        setTransform() {},
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        drawImage() {},
        fillRect(x: number, y: number, w: number, h: number) {
          // Colorbar bars in exportCanvasPng have width 14 and height 1
          if (w === 14 && h === 1 && x > 100) {
            exportCbRects.push({ y, fill: String(this.fillStyle) });
          }
        },
        strokeRect() {},
        fillText() {},
      };
      const fakeOffCanvas = {
        width: 0,
        height: 0,
        getContext: () => exportCtx,
        toBlob: (cb: (b: Blob) => void) => cb(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })),
      };
      (globalThis as any).document = {
        createElement: (tag: string) => (tag === 'canvas' ? fakeOffCanvas : { click() {}, remove() {} }),
        body: { appendChild() {} },
      };
      (globalThis as any).URL = { createObjectURL: () => 'blob:mock', revokeObjectURL() {} };

      try {
        ws.currentMap = desc;
        ws.mapRules = () => ({ export: false });
        ws.redrawCanvas = () => {};
        ws.drawSightlineOverlay = () => {};
        ws.drawMapExtras = () => {};
        ws.inspector = {
          drawMapOverlays() {},
          getStretch: () => mode,
          getContrast: () => 1.6,
          getBias: () => 0.38,
        };
        ws.opts = { onNotify() {} };
        ws.rasterCache = {
          map: desc,
          key: 'cached',
          canvas: fakeOffCanvas,
          stretchLo: sctx.lo,
          stretchHi: sctx.hi,
          stretchCtx: sctx,
        };
        ws.exportCanvasPng();
      } finally {
        (globalThis as any).document = origDoc;
      }

      assert.ok(exportCbRects.length > 20, `expected colorbar pixels in exportCanvasPng for ${mode}`);
      assert.ok(liveRects.length > 20, `expected colorbar pixels in drawCanvasColorbar for ${mode}`);

      // Verify exact midpoint pixel matches paintStretchColorbarRamp (not linear ramp)
      const midIdx = Math.floor(exportCbRects.length / 2);
      const midFrac = 1 - midIdx / Math.max(1, exportCbRects.length - 1);
      const expectedU = sampleColorbarStretchFraction(sctx, sctx.lo, sctx.hi, midFrac);
      const table = lut('inferno');
      const lutIdx = Math.max(0, Math.min(255, Math.round(expectedU * 255))) * 4;
      const expectedRgb = `rgb(${table[lutIdx]},${table[lutIdx + 1]},${table[lutIdx + 2]})`;
      assert.equal(exportCbRects[midIdx].fill, expectedRgb, `${mode} export colorbar midpoint must use stretched sampling`);

      // Direct parity check against paintStretchColorbarRamp at identical dimensions
      const refRects: string[] = [];
      const refCtx = {
        fillStyle: '',
        fillRect(this: { fillStyle: string }, _x: number, _y: number, _w: number, _h: number) {
          refRects.push(String(this.fillStyle));
        },
      };
      paintStretchColorbarRamp(
        refCtx as unknown as CanvasRenderingContext2D,
        0,
        0,
        14,
        exportCbRects.length,
        'inferno',
        sctx.lo,
        sctx.hi,
        sctx,
      );
      assert.deepEqual(
        exportCbRects.map((r) => r.fill),
        refRects,
        `${mode} exportCanvasPng colorbar must match paintStretchColorbarRamp pixel-for-pixel`,
      );
    }
  });

  it('handles negative, mixed-sign, and sub-1e-6 PV slice bounds in Observatory2DInspector.drawPvDiagram', () => {
    const pvCases = [
      { label: 'negative absorption PV', vmin: -8.0, vmax: -1.5, vals: new Float32Array([-8, -5, -3, -1.5]) },
      { label: 'mixed-sign PV', vmin: -4.0, vmax: 6.0, vals: new Float32Array([-4, -1, 2, 6]) },
      { label: 'sub-1e-6 emissivity PV', vmin: 1e-24, vmax: 1e-18, vals: new Float32Array([1e-24, 5e-20, 5e-19, 1e-18]) },
    ];

    for (const tc of pvCases) {
      let capturedImageData: Uint8ClampedArray | null = null;
      const pvImg = { data: new Uint8ClampedArray(2 * 2 * 4) };
      const pvCtx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'top',
        imageSmoothingEnabled: true,
        setTransform() {},
        setLineDash() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        drawImage() {},
      };
      const insp = Object.create(Observatory2DInspector.prototype) as any;
      insp.stretch = 'linear';
      insp.contrast = 1.0;
      insp.bias = 0.5;
      insp.pvRasterBuf = {
        width: 2,
        height: 2,
        cacheKey: '',
        canvas: {},
        ctx: {
          putImageData(img: { data: Uint8ClampedArray }) {
            capturedImageData = new Uint8ClampedArray(img.data);
          },
        },
        imageData: pvImg,
      };
      insp.pvCmapKeyMap = new Map();
      insp.pvCmapLutCache = new Map();
      insp.pvCanvas = {
        width: 0,
        height: 0,
        getBoundingClientRect: () => ({ width: 320, height: 220 }),
        getContext: () => pvCtx,
      };
      insp.lastPv = {
        n_pos: 2,
        n_vel: 2,
        vmin: tc.vmin,
        vmax: tc.vmax,
        values: tc.vals,
        offset_kpc: [-10, 10],
        velocity_kms: [-100, 100],
        v_centroid_kms: [0, 0],
      };

      const origWin = (globalThis as any).window;
      (globalThis as any).window = { devicePixelRatio: 1 };
      try {
        insp.drawPvDiagram();
      } finally {
        (globalThis as any).window = origWin;
      }
      assert.ok(capturedImageData !== null, `${tc.label}: drawPvDiagram must rasterize PV pixels`);
      const bytes = capturedImageData as Uint8ClampedArray;
      const firstPixel = `${bytes[0]},${bytes[1]},${bytes[2]}`;
      const lastPixel = `${bytes[12]},${bytes[13]},${bytes[14]}`;
      assert.notEqual(firstPixel, lastPixel, `${tc.label}: dynamic range must not collapse or clip to constant`);
    }
  });

  it('enforces zero raw title=, zero dot separators, zero emojis, and WCAG 2.2 AA (>= 4.5:1) contrast', () => {
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    const files: Array<[string, string]> = [
      ['FitsWorkspace.ts', fitsSrc],
      ['Observatory2DInspector.ts', obsSrc],
      ['observatory-2d-inspector.css', obsCss],
    ];

    for (const [name, content] of files) {
      assert.equal(
        /\stitle\s*=/.test(content),
        false,
        `${name} must not contain raw HTML title= attributes (use data-tooltip)`,
      );
      assert.equal(
        content.includes('\u00b7') || content.includes('\u2022'),
        false,
        `${name} must not contain middle-dot or bullet separators`,
      );
      assert.equal(emojiRe.test(content), false, `${name} must not contain emojis`);
    }

    assert.ok(
      fitsSrc.includes('drawCanvasColorbar(') &&
        fitsSrc.includes('drawCanvasScalebar(') &&
        fitsSrc.includes('drawCanvasProvenanceBadge('),
      'FitsWorkspace.redrawCanvas must render live 2D colorbar, physical kpc scalebar, and provenance badge',
    );

    const wcagPairs: Array<[string, string, string]> = [
      ['Dark colorbar ticks on canvas', '#e2e8f0', '#060911'],
      ['Dark provenance badge text on #212121', '#ececec', '#212121'],
      ['Dark scalebar label on #171717', '#ececec', '#171717'],
      ['Dark scalebar bar accent on #171717', '#f2cf80', '#171717'],
      ['Dark sparkline/histogram secondary text on #171717', '#b4b4b4', '#171717'],
      ['Light colorbar ticks on #f4f5f7', '#171717', '#f4f5f7'],
      ['Light provenance badge text on #ffffff', '#171717', '#ffffff'],
      ['Light scalebar label on #ffffff', '#171717', '#ffffff'],
      ['Light sparkline/histogram secondary text on #f9f9f9', '#4b4b4b', '#f9f9f9'],
      ['Light frozen chip text', '#92400e', '#fef3c7'],
      ['Light blinking chip text', '#0c4a6e', '#e0f2fe'],
    ];

    for (const [desc, fg, bg] of wcagPairs) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `WCAG 2.2 AA contrast failed for ${desc} (${fg} on ${bg}): ${ratio.toFixed(2)}:1 < 4.5:1`,
      );
    }
  });
});
