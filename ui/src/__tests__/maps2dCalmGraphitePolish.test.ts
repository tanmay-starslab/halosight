import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  computeFitsCanvasHudLayout,
  computeNicePhysicalScalebar,
  sampleColorbarStretchFraction,
  type FitsCanvasRect,
} from '../components/FitsWorkspace';
import {
  evalStretchValue,
  prepareStretchContext,
} from '../components/Observatory2DInspector';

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
