import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  ALIASES as TS_ALIASES,
  NAMES as TS_NAMES,
  STOPS as TS_STOPS,
  VEL_NAMES as TS_VEL_NAMES,
  VEL_STOPS as TS_VEL_STOPS,
  cssGradient as tsCssGradient,
  lut as tsLut,
} from '../engine/colormaps';
import { STUDIO_COLORMAPS } from '../components/RenderStudioPanel';
import { buildLayerLegendReadout } from '../components/explorerHudModel';
import * as jsColormaps from '../../../portals/shared/js/colormaps.js';
// @ts-expect-error -- plain JS portal parity module
import { attachRenderStudioParity } from '../../../portals/cgm/js/renderStudioCompat.js';

const REPO_ROOT = resolve(process.cwd(), '..');

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

describe('R14 #1799: Cross-runtime colormap parity, luts.json, and Render Studio applyTf guard', () => {
  it('shares canonical STOPS, VEL_STOPS, ALIASES, NAMES, VEL_NAMES, and LUT outputs across TS and JS', () => {
    assert.deepEqual(TS_STOPS, jsColormaps.STOPS);
    assert.deepEqual(TS_VEL_STOPS, jsColormaps.VEL_STOPS);
    assert.deepEqual(TS_ALIASES, jsColormaps.ALIASES);
    assert.deepEqual(TS_NAMES, jsColormaps.NAMES);
    assert.deepEqual(TS_VEL_NAMES, jsColormaps.VEL_NAMES);

    const duskFallback = tsLut('tng_dusk', 256);
    const infernoTable = tsLut('inferno', 256);

    const allNames = new Set<string>([
      ...STUDIO_COLORMAPS.map((c) => c.id),
      ...jsColormaps.NAMES,
      ...jsColormaps.VEL_NAMES.signed,
      ...jsColormaps.VEL_NAMES.unsigned,
      ...Object.keys(jsColormaps.ALIASES),
    ]);

    for (const name of allNames) {
      const a = tsLut(name, 256);
      const b = jsColormaps.lut(name, 256);
      assert.equal(a.length, 256 * 4);
      assert.deepEqual(a, b, `TS/JS byte mismatch for colormap '${name}'`);
      assert.equal(tsCssGradient(name), jsColormaps.cssGradient(name), `cssGradient mismatch for '${name}'`);

      const canonical = jsColormaps.ALIASES[name] ?? name;
      if (canonical !== 'tng_dusk') {
        assert.notDeepEqual(a, duskFallback, `Colormap '${name}' must not silently fall back to tng_dusk`);
      }
      if (canonical !== 'inferno') {
        assert.notDeepEqual(a, infernoTable, `Colormap '${name}' must not silently fall back to inferno`);
      }
    }

    // Explorer HUD readout uses shared colormaps.js for Studio-only maps
    for (const studioCmap of ['plasma', 'turbo', 'ice-fire']) {
      const hud = buildLayerLegendReadout('density', {
        mode: 'integral',
        legend: { species: 'nH', mode: 'integral', cmap: studioCmap, lo: 18, hi: 21, isLog: true, units: 'cm^-2' },
      });
      assert.equal(hud.hasData, true);
      assert.equal(hud.gradient, tsCssGradient(studioCmap));
      assert.notEqual(hud.gradient, tsCssGradient('tng_dusk'));
    }
  });

  it('matches portals/cgm/data/luts/luts.json within +-1 RGB unit across all 256 entries', () => {
    const lutsJson = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'portals/cgm/data/luts/luts.json'), 'utf8'),
    ) as { luts: Record<string, { hex: string }> };

    for (const [name, entry] of Object.entries(lutsJson.luts)) {
      const expectedRgb = hexToBytes(entry.hex);
      assert.equal(expectedRgb.length, 256 * 3);
      const got = tsLut(name, 256);
      let maxDiff = 0;
      for (let i = 0; i < 256; i++) {
        for (let c = 0; c < 3; c++) {
          const diff = Math.abs(got[i * 4 + c] - expectedRgb[i * 3 + c]);
          if (diff > maxDiff) maxDiff = diff;
        }
        assert.equal(got[i * 4 + 3], 255);
      }
      assert.ok(maxDiff <= 1, `LUT '${name}' drifted from luts.json by ${maxDiff} > 1`);
    }
  });

  it('guards lut(name, n <= 1), cssGradient(name, 1), and prototype-pollution keys without NaN', () => {
    const one = tsLut('turbo', 1);
    assert.equal(one.length, 4);
    assert.deepEqual(Array.from(one), [48, 18, 59, 255]);

    const jsOne = jsColormaps.lut('ice-fire', 1);
    assert.deepEqual(Array.from(jsOne), [6, 24, 56, 255]);

    assert.equal(tsLut('inferno', 0).length, 0);
    assert.equal(jsColormaps.lut('inferno', 0).length, 0);

    const grad1 = tsCssGradient('plasma', 1);
    assert.equal(grad1.includes('NaN'), false);
    assert.match(grad1, /^linear-gradient\(90deg,/);

    const fallback = tsLut('tng_dusk', 256);
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      assert.deepEqual(tsLut(protoKey, 256), fallback);
      assert.deepEqual(jsColormaps.lut(protoKey, 256), fallback);
    }
  });

  it('renderStudioCompat buildStudioLutBytes matches canonical lut() for plasma/turbo/ice-fire and portals preserve __studio_custom__ in applyTf()', () => {
    const lutTexData = new Uint8Array(256 * 4);
    const RM = {
      material: { fragmentShader: '' },
      lutTex: { image: { data: lutTexData }, needsUpdate: false },
    };
    const transfer = { cmap: 'tng_dusk', lo: -4, hi: 0, opacity: 0.5 };
    let lastCmap: string | null = 'tng_dusk';
    const parity = attachRenderStudioParity({
      T: {
        Vector3: class {
          constructor(public x = 0, public y = 0, public z = 0) {}
          set() {}
          crossVectors() {}
          lengthSq() { return 0; }
          normalize() {}
        },
        Vector2: class {
          constructor(public x = 0, public y = 0) {}
          set() {}
        },
      },
      RM,
      U: null,
      accRT: null,
      accType: 0,
      blitScene: null,
      blitCam: null,
      blitMat: null,
      renderer: null,
      canvas: null,
      el: null,
      layer: {},
      STAR_DEFAULT: { mu0: 21.5 },
      CMAPS: jsColormaps.NAMES,
      lut: jsColormaps.lut,
      getLastCmap: () => lastCmap,
      setLastCmap: (v: string | null) => { lastCmap = v; },
      setTransfer: (patch: Record<string, unknown>) => {
        Object.assign(transfer, patch);
        // Simulate viewer3d applyTf() guard
        if (transfer.cmap !== lastCmap && lastCmap !== '__studio_custom__') {
          lutTexData.set(jsColormaps.lut(transfer.cmap));
          lastCmap = transfer.cmap;
        }
      },
      baseSetStars: () => {},
      setGuides: () => {},
      setLines: () => {},
      setProjectionMode: () => {},
      setFov: () => {},
      setOrbit: () => {},
      getFullOrbit: () => false,
      getOrbitDeg: () => 0,
      setOrbitDeg: () => {},
      getMode: () => 'volume',
      render: () => {},
    });

    // Standard Studio-only colormap at default gamma/log/no-iso matches canonical lut() byte-for-byte
    for (const cmap of ['plasma', 'turbo', 'ice-fire'] as const) {
      parity.applyRenderStudio({
        volume: { colormap: cmap, gamma: 1.0, scaleMode: 'log', isoEnabled: false },
      });
      assert.equal(transfer.cmap, cmap, `CMAPS must accept '${cmap}'`);
      assert.deepEqual(lutTexData, jsColormaps.lut(cmap, 256), `Studio LUT must match canonical lut('${cmap}')`);
    }

    // Custom gamma/scaleMode/iso sets __studio_custom__ and subsequent setTransfer({ opacity }) does NOT overwrite it
    parity.applyRenderStudio({
      volume: { colormap: 'turbo', gamma: 1.6, scaleMode: 'linear', isoEnabled: true, isoThreshold: 0.5 },
    });
    assert.equal(lastCmap, '__studio_custom__');
    const customSnapshot = new Uint8Array(lutTexData);
    assert.notDeepEqual(customSnapshot, jsColormaps.lut('turbo', 256));

    // Simulate subsequent applyTf() triggered by opacity/window change
    if (transfer.cmap !== lastCmap && lastCmap !== '__studio_custom__') {
      lutTexData.set(jsColormaps.lut(transfer.cmap));
      lastCmap = transfer.cmap;
    }
    assert.equal(lastCmap, '__studio_custom__');
    assert.deepEqual(lutTexData, customSnapshot, 'applyTf() must not overwrite custom Studio LUT');

    // Verify all 4 portal viewer3d.js files guard lastCmap !== "__studio_custom__" in applyTf()
    for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
      const src = readFileSync(resolve(REPO_ROOT, `portals/${portal}/js/viewer3d.js`), 'utf8');
      assert.match(
        src,
        /if\s*\(s\.cmap\s*!==\s*lastCmap\s*&&\s*\(lastCmap\s*!==\s*"__studio_custom__"\s*\|\|\s*!!v\)\)/,
        `portals/${portal}/js/viewer3d.js applyTf() must preserve __studio_custom__ for scalar fields`,
      );
    }
  });
});
