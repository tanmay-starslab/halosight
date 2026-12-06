import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { buildOfflineVolumeHtml, offlineVolumeFilename, parseExportCube } from '../offlineVolumeHtml';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

function rawCube(n = 8): Record<string, unknown> {
  const data = new Uint8Array(n * n * n);
  for (let i = 0; i < data.length; i++) data[i] = i % 256;
  const lut = new Uint8Array(1024);
  for (let i = 0; i < lut.length; i++) lut[i] = (i * 7) % 256;
  return {
    n,
    half: 400,
    level: 'L0',
    data,
    stride: 2,
    mask: 400,
    field: 'nH',
    label: 'n<H>',
    units: 'cm^-3',
    vmin: -7,
    vmax: 1,
    lo: -5,
    hi: -1,
    opacity: 0.6,
    volK: 1.6,
    volGain: 1.8,
    cmap: 'tng_dusk',
    lut,
    camera: { pos: [0, 0, 900], target: [0, 0, 0], up: [0, 1, 0], fov: 40 },
    galaxy: { sim: 'TNG50-1', id: 12, z: 0.5 },
  };
}

const unb64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));

describe('88B offline HTML export of the 3D view', () => {
  it('rejects payloads that would write an empty or wrong file', () => {
    assert.equal(parseExportCube(null), 'The 3D view did not answer');
    assert.equal(parseExportCube({ error: 'The cube is still loading' }), 'The cube is still loading');
    assert.equal(parseExportCube({ ...rawCube(), data: new Uint8Array(10) }), 'Cube data does not match its size');
    assert.equal(parseExportCube({ ...rawCube(), lut: new Uint8Array(3) }), 'Colour map is missing');
    assert.equal(parseExportCube({ ...rawCube(), vmax: -9 }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...rawCube(), stride: 1.5 }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...rawCube(), mask: undefined }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...rawCube(), camera: { pos: [0, 0], target: [0, 0, 0], up: [0, 1, 0], fov: 40 } }), 'Camera is missing');
    assert.equal(typeof parseExportCube(rawCube()), 'object');
  });

  it('embeds the cube and LUT byte-exact, escapes labels, and needs no network', () => {
    const cube = parseExportCube(rawCube());
    assert.ok(typeof cube !== 'string');
    const html = buildOfflineVolumeHtml(cube);
    assert.ok(!/https?:\/\//.test(html), 'no remote URLs');
    assert.ok(!/@import|@font-face|<link\b|\bsrc=/.test(html), 'no external fonts, stylesheets or scripts');
    const blob = (id: string) => html.match(new RegExp(`<script id="${id}" type="application/octet-stream">([^<]*)</script>`))?.[1] ?? '';
    assert.deepEqual(unb64(blob('cube')), cube.data);
    assert.deepEqual(unb64(blob('lut')), cube.lut);
    const meta = JSON.parse(html.match(/<script id="meta" type="application\/json">([^<]*)<\/script>/)?.[1] ?? '{}');
    assert.equal(meta.n, 8);
    assert.deepEqual([meta.vmin, meta.vmax, meta.lo, meta.hi], [-7, 1, -5, -1]);
    assert.ok(html.includes('n&lt;H&gt;') && !html.includes('n<H>'), 'label is escaped');
    assert.ok(html.includes('cm<sup>-3</sup>'), 'units exponent as superscript');
    assert.ok(html.includes('Gas only, 8<sup>3</sup> voxels'), 'provenance states what the file holds');
    assert.ok(html.includes('Volume render of log<sub>10</sub>'), 'caption says it is a volume render, not the integral view');
    assert.ok(html.includes('#version 300 es\\n'), 'GLSL version line ends with a newline escape');
    assert.equal(offlineVolumeFilename(cube), 'halosight-3d-tng50-1-12-nh.html');
  });

  it('decodes codes and composites exactly like the live raymarcher', () => {
    const rm = read('../portals/shared/js/raymarch.js');
    assert.ok(rm.includes('(r.x + (q - 1.0) * (r.y - r.x) / 254.0)'), 'raymarch.js byte decoding changed: update the offline shader');
    assert.ok(rm.includes('exp(-kappa * x * x * hw)') && rm.includes('kappa = uVolK * uOpacity * uOpacity'), 'raymarch.js ramp changed');
    const cube = parseExportCube(rawCube());
    assert.ok(typeof cube !== 'string');
    const html = buildOfflineVolumeHtml(cube);
    assert.ok(html.includes('(uR.x+(float(q)-1.0)*(uR.y-uR.x)/254.0)'));
    assert.ok(html.includes('exp(-uK*x*x*dt)') && html.includes('M.volK * M.opacity * M.opacity'));
    assert.ok(html.includes('min(c*uG,vec3(1.0))'));
  });

  it('centres each exported voxel where half2 sampled it and keeps the L0 mask sphere', () => {
    const viewer = read('../portals/cgm/js/viewer3d.js');
    const src = viewer.match(/function half2\(a, n\) \{[\s\S]*?return o; \}/)?.[0];
    assert.ok(src, 'half2 found in viewer3d.js');
    const half2 = new Function(`${src}; return half2;`)() as (a: Uint8Array, n: number) => Uint8Array;
    // full-level cube whose code is the x index: after k halvings exported voxel j holds full voxel x = 2^k j
    const n0 = 32, H = 400, full: Uint8Array = new Uint8Array(n0 ** 3);
    for (let i = 0; i < full.length; i++) full[i] = i % n0;
    for (const stride of [2, 4]) {
      let data = full, n = n0;
      while (n > n0 / stride) { data = half2(data, n); n >>= 1; }
      for (let j = 0; j < n; j++) {
        const x0 = data[j];
        assert.equal(x0, stride * j);
        const p = -H + ((x0 + 0.5) * 2 * H) / n0;   // centre of the full-level voxel that was kept
        const g = (p / (2 * H) + 0.5) * n - 0.5 / stride;   // the offline shader's texel coordinate (uO = 0.5 / stride)
        assert.ok(Math.abs(g - j) < 1e-9, `stride ${stride}: voxel ${j} lands at ${g}`);
      }
    }
    const cube = parseExportCube(rawCube());
    assert.ok(typeof cube !== 'string');
    const html = buildOfflineVolumeHtml(cube);
    assert.ok(html.includes('*uN-uO;') && html.includes('gl.uniform1f(U("uO"), 0.5 / M.stride)'));
    assert.ok(html.includes('if(uM>0.0&&length(p)>uM)return 0.0;'), 'gas beyond the L0 mask sphere is zero, as gasVal');
    const rm = read('../portals/shared/js/raymarch.js');
    assert.ok(rm.includes('if (l == 0 && length(p) > uMask0) return 0.0;'), 'raymarch.js mask changed');
    assert.ok(rm.includes('smoothstep(0.75 * uMask0, uMask0, bimp)') && html.includes('smoothstep(0.75*uM,uM,length(cross(uEye,rd)))'));
    assert.ok(rm.includes('(clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0') && html.includes('(x*255.0+0.5)/256.0'), 'LUT texel centres as lutc');
    assert.ok(viewer.includes('mask: L === "L0" ? (manifest?.levels?.L0?.r_mask_kpc ?? 400) : 0'));
  });

  it('wires the viewer, the iframe bridge, the Render Studio card and Export Studio', () => {
    const viewer = read('../portals/cgm/js/viewer3d.js');
    assert.ok(/captureCompareFrames, getExportCube,/.test(viewer), 'viewer exposes getExportCube');
    assert.ok(viewer.includes('if (data === src) data = src.slice();'), 'export posts a copy, never the histogram buffer');
    assert.ok(viewer.includes('while (n > maxN) { data = half2(data, n); n >>= 1; }'), 'reduction is stride sampling, never averaging');
    const bridge = read('../portals/unified3d/index.html');
    assert.ok(bridge.includes('msg.type === "cgs:export-cube"') && bridge.includes('type: "cgs:export-cube-result"'));
    const vp = read('src/components/Viewport3D.ts');
    assert.ok(vp.includes('requestExportCube(') && vp.includes("ev.source !== win || d?.type !== 'cgs:export-cube-result'"));
    const panel = read('src/components/RenderStudioPanel.ts');
    assert.ok(panel.includes('pane.append(proSec, starSec, this.buildExportSection());'), 'card lives in the Presets tab, no new modal');
    assert.ok(panel.includes('data-rs-export-png') && panel.includes('data-rs-export-html'));
    assert.ok(panel.includes("renderControlGlassIcon('export-html', 20)"), 'own icon, not the IFU cube of 2D Maps');
    assert.ok(!/\btitle=/.test(panel.slice(panel.indexOf('private buildExportSection'), panel.indexOf('private renderStarredList'))));
    const main = read('src/main.ts');
    assert.ok(/addEventListener\('cgs:open-export-studio', \(\) => \{\s*openExportStudio\('figure'\);/.test(main));
  });
});
