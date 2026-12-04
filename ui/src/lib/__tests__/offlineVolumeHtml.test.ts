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
    const rm = read('../portals/cgm/js/raymarch.js');
    assert.ok(rm.includes('(r.x + (q - 1.0) * (r.y - r.x) / 254.0)'), 'raymarch.js byte decoding changed: update the offline shader');
    assert.ok(rm.includes('exp(-kappa * x * x * hw)') && rm.includes('kappa = uVolK * uOpacity * uOpacity'), 'raymarch.js ramp changed');
    const cube = parseExportCube(rawCube());
    assert.ok(typeof cube !== 'string');
    const html = buildOfflineVolumeHtml(cube);
    assert.ok(html.includes('(uR.x+(float(q)-1.0)*(uR.y-uR.x)/254.0)'));
    assert.ok(html.includes('exp(-uK*x*x*dt)') && html.includes('M.volK * M.opacity * M.opacity'));
    assert.ok(html.includes('min(c*uG,vec3(1.0))'));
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
    assert.ok(!/\btitle=/.test(panel.slice(panel.indexOf('private buildExportSection'), panel.indexOf('private renderStarredList'))));
    const main = read('src/main.ts');
    assert.ok(/addEventListener\('cgs:open-export-studio', \(\) => \{\s*openExportStudio\('figure'\);/.test(main));
  });
});
