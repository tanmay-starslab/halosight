import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildLive2DMapRequest,
  formatIon2DProvenanceTag,
  isIon2DField,
} from '../lib/fitsWorkspaceSync';
import { pathToFileURL } from 'node:url';
import {
  clearClientDatasetCache,
  fetchLocalPackfileVolumeCube,
  fetchVolumeCube,
} from '../api/coreClient';
import { computeVolumeSlice2D } from '../lib/volume2dProjection';
import { CATALOG_OBJECTS, EMISSION_LINE_MAP, FIELD_MAP } from '../data/catalog';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');
const repoFile = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

describe('CLOUDY ionization grid parity across 2D Maps, 3D View, and coreClient (#1516, #1503)', () => {
  it('buildLive2DMapRequest forwards the selected CLOUDY model when provided', () => {
    const req23 = buildLive2DMapRequest('OVI', 'xy', 'CGM', 256, 2.0, true, 'column', 'c23-fg20');
    assert.equal(req23.field, 'OVI');
    assert.equal(req23.model, 'c23-fg20');

    const req17 = buildLive2DMapRequest('HI', 'xz', 'CGM', 256, 2.0, true, 'column', 'c17-fg11');
    assert.equal(req17.model, 'c17-fg11');

    const reqDefault = buildLive2DMapRequest('nH', 'xy', 'CGM', 256, 2.0, true, 'column');
    assert.equal('model' in reqDefault, false);
  });

  it('formatIon2DProvenanceTag labels snapshot H I, CLOUDY grids, and hosted HF cubes honestly', () => {
    assert.equal(isIon2DField('HI'), true);
    assert.equal(isIon2DField('OVI'), true);
    assert.equal(isIon2DField('NeVIII'), true);
    assert.equal(isIon2DField('nH'), false);
    assert.equal(isIon2DField('T'), false);

    assert.equal(formatIon2DProvenanceTag('HI', 'c23-fg20', 'snapshot_x_HI', false), 'snapshot x(H I)');
    assert.equal(formatIon2DProvenanceTag('HI', 'c23-fg20', 'cloudy_table', false), 'CLOUDY c23.01 FG20');
    assert.equal(formatIon2DProvenanceTag('OVI', 'c23-fg20', 'snapshot_x_HI', false), 'CLOUDY c23.01 FG20');
    assert.equal(formatIon2DProvenanceTag('OVI', 'c17-fg11', 'cloudy_table', false), 'CLOUDY c17.03 FG11');
    assert.equal(formatIon2DProvenanceTag('OVI', 'trident-hm2012', undefined, true), 'Hosted Trident HM2012');
    assert.equal(formatIon2DProvenanceTag('OVI', 'c23-fg20', undefined, true), 'Hosted c23.01 FG20');
    assert.equal(
      formatIon2DProvenanceTag('HI', 'snapshot_x_HI, no star-forming rule', undefined, true),
      'Hosted snapshot x(H I), no star-forming rule',
    );
    assert.equal(formatIon2DProvenanceTag('HI', undefined, undefined, true), 'Hosted, ion model not recorded');
    assert.equal(formatIon2DProvenanceTag('nH', 'c23-fg20', 'cloudy_table', false), '');
  });

  it('fetchVolumeCube sends model to /api/volume/voxelize, never hits dead /api/hf/volume/, and wires /api/packfile/entry', async () => {
    const origFetch = globalThis.fetch;
    const captured: Array<{ url: string; method?: string; body?: string }> = [];
    const dim = 16;
    const rawBuf = new Float32Array(dim * dim * dim).buffer;
    const obj = CATALOG_OBJECTS[0];

    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        captured.push({
          url,
          method: init?.method,
          body: typeof init?.body === 'string' ? init.body : undefined,
        });
        if (url.includes('/api/volume/voxelize')) {
          return new Response(rawBuf, {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'x-cgs-ionization-model': 'c23-fg20',
              'x-cgs-hi-source': 'cloudy_table',
            },
          });
        }
        if (url.includes('/api/packfile/status')) {
          return new Response(
            JSON.stringify({
              offline_ready: true,
              files: [
                {
                  filename: 'local_256.cgs-pack',
                  valid: true,
                  entry_count: 1,
                  entries: [{ object_id: obj.id, level: 2, field: 'SB_OVI', dims: [dim, dim, dim], dtype: 'f32' }],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/api/packfile/entry')) {
          return new Response(rawBuf, {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'x-cgs-pack-dims': `${dim}x${dim}x${dim}`,
              'x-cgs-pack-dtype': 'f32',
              'x-cgs-pack-lookup-us': '420',
            },
          });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      const localCube = await fetchVolumeCube({
        engineMode: 'rust-local',
        object: obj,
        field: 'OVI',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 2,
        model: 'c23-fg20',
      });
      assert.equal(captured.length, 1);
      assert.ok(captured[0].url.endsWith('/api/volume/voxelize'));
      const sentBody = JSON.parse(captured[0].body ?? '{}') as { model?: string; field?: string };
      assert.equal(sentBody.model, 'c23-fg20');
      assert.equal(sentBody.field, 'OVI', 'non-emission ion density request must send OVI, not SB_OVI');
      assert.equal(localCube.ionizationModel, 'c23-fg20');
      assert.equal(localCube.hiSource, 'cloudy_table');

      // NeVIII non-emission request must send field: 'NeVIII' (never 'SB_NeVIII' which 400s)
      const ne8Cube = await fetchVolumeCube({
        engineMode: 'rust-local',
        object: obj,
        field: 'NeVIII',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 2,
        model: 'c23-fg20',
      });
      const ne8Body = JSON.parse(captured[captured.length - 1].body ?? '{}') as { field?: string };
      assert.equal(ne8Body.field, 'NeVIII');
      assert.equal(ne8Cube.source, 'rust-local');

      // Emission mode must send field: 'SB_Ha_6563'
      const emCube = await fetchVolumeCube({
        engineMode: 'rust-local',
        object: obj,
        field: 'OVI',
        renderMode: 'emission',
        emissionLine: 'Ha_6563',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 2,
        model: 'c17-fg11',
      });
      const emBody = JSON.parse(captured[captured.length - 1].body ?? '{}') as { field?: string };
      assert.equal(emBody.field, 'SB_Ha_6563');
      assert.equal(emCube.isPhysicalEmission, true);

      const hostedCube = await fetchVolumeCube({
        engineMode: 'hf-cloud',
        object: obj,
        field: 'OVI',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 2,
        model: 'c23-fg20',
      });
      assert.equal(
        captured.some((c) => c.url.includes('/api/hf/volume/')),
        false,
        'fetchVolumeCube must never hit dead /api/hf/volume/ endpoint',
      );
      assert.ok(
        captured.some((c) => c.url.includes('/api/packfile/entry')),
        'fetchVolumeCube must wire /api/packfile/entry when local pack has matching entry',
      );
      assert.equal(hostedCube.ionizationModel, 'c17-fg11');
      assert.equal(hostedCube.dim, dim);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('SpectraPane, FitsWorkspace, Viewport3D, hostedVizCube, and unified3d wire cloudyModel end to end', () => {
    const spectra = uiSrc('components/SpectraPane.ts');
    assert.match(spectra, /store\.patch\(\{\s*cloudyModel:\s*model\s*\}\)/);

    const fits = uiSrc('components/FitsWorkspace.ts');
    assert.match(fits, /changed\.has\('cloudyModel'\)/);
    assert.match(fits, /buildLive2DMapRequest\([\s\S]*?st\.cloudyModel/);
    assert.match(fits, /fetchVolumeCube\(\{[\s\S]*?model,/);
    assert.match(fits, /formatIon2DProvenanceTag\(/);

    const hosted = uiSrc('lib/hostedVizCube.ts');
    assert.match(hosted, /ionizationModel:\s*ionCubeModel\(m, fieldKey\)/);

    const vp = uiSrc('components/Viewport3D.ts');
    assert.match(vp, /changed\.has\('cloudyModel'\)/);
    assert.match(vp, /model:\s*state\.cloudyModel/);
    assert.match(vp, /\['Hosted cube', ionModelLabel\(gridId\)\]/);

    const u3d = repoFile('portals/unified3d/index.html');
    assert.match(u3d, /for \(const k of \["n", "object_id", "scale", "suite", "box_size", "model"\]\)/);
  });

  it('decodes non-zero f32, f64, u8, u16, bytes RGBA, non-cubic, dim=2, sim/snap aliases, closest LOD, and >128-entry packs cleanly', async () => {
    const origFetch = globalThis.fetch;
    const tngObj = {
      ...CATALOG_OBJECTS[2],
      id: 'cgm-488530',
      rawId: '488530',
      suite: 'TNG50-1',
    };

    try {
      // 1. Non-zero f32 non-cubic [3, 2, 2] via sim/snap alias + closest LOD selection + no double-scaling
      clearClientDatasetCache();
      const f32Vals = Array.from({ length: 12 }, (_, i) => -4.5 + i * 0.35);
      const f32Buf = new Float32Array(f32Vals).buffer;
      let requestedPackUrl = '';
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/packfile/status')) {
          return new Response(
            JSON.stringify({
              offline_ready: true,
              files: [
                {
                  filename: 'tng_alias.cgs-pack',
                  valid: true,
                  entry_count: 2,
                  entries: [
                    { object_id: 'TNG50-1/488530', level: 0, field: 'T', dims: [2, 2, 2], dtype: 'f32' },
                    { object_id: 'TNG50-1/488530', level: 3, field: 'T', dims: [3, 2, 2], dtype: 'f32' },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('/api/packfile/entry')) {
          requestedPackUrl = url;
          return new Response(f32Buf, {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'x-cgs-pack-dims': '3x2x2',
              'x-cgs-pack-dtype': 'f32',
            },
          });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      const f32Cube = await fetchVolumeCube({
        engineMode: 'hf-cloud',
        object: tngObj,
        field: 'T',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 4, // absent: closest to 4 is level=3 (over level=0)
      });
      assert.match(requestedPackUrl, /object_id=TNG50-1%2F488530/);
      assert.match(requestedPackUrl, /lod=3/);
      assert.deepEqual(f32Cube.dims, [3, 2, 2]);
      assert.equal(f32Cube.lodLevel, 3);
      const f32Slice = computeVolumeSlice2D(f32Cube.data, 3, 2, 2, 'xy', 1, [f32Cube.minVal, f32Cube.maxVal]);
      for (let i = 0; i < 6; i++) {
        assert.ok(
          Math.abs(f32Slice.values[i] - f32Vals[6 + i]) < 1e-4,
          `f32 slice mismatch at ${i}: got ${f32Slice.values[i]}, expected ${f32Vals[6 + i]}`,
        );
      }

      // 2. Non-zero f64 dim=2 [2, 2, 2]
      clearClientDatasetCache();
      const f64Vals = [-5.0, -4.0, -3.0, -2.0, -1.0, 0.0, 1.0, 2.0];
      const f64Buf = new Float64Array(f64Vals).buffer;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/packfile/status')) {
          return new Response(
            JSON.stringify({
              offline_ready: true,
              files: [
                {
                  filename: 'f64.cgs-pack',
                  valid: true,
                  entry_count: 1,
                  entries: [{ object_id: tngObj.id, level: 2, field: 'nH', dims: [2, 2, 2], dtype: 'f64' }],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(f64Buf, {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'x-cgs-pack-dims': '2x2x2',
            'x-cgs-pack-dtype': 'f64',
          },
        });
      }) as typeof fetch;

      const f64Cube = await fetchVolumeCube({
        engineMode: 'hf-cloud',
        object: tngObj,
        field: 'nH',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 2,
      });
      assert.equal(f64Cube.dim, 2);
      const f64Slice = computeVolumeSlice2D(f64Cube.data, 2, 2, 2, 'xy', 1, [f64Cube.minVal, f64Cube.maxVal]);
      for (let i = 0; i < 4; i++) {
        assert.ok(Math.abs(f64Slice.values[i] - f64Vals[4 + i]) < 1e-5);
      }

      // 3. u8, u16, and bytes RGBA packs + >128-entry truncated manifest probing
      for (const mode of ['u8', 'u16', 'bytes'] as const) {
        clearClientDatasetCache();
        let payloadBuf: ArrayBuffer;
        if (mode === 'u8') {
          payloadBuf = new Uint8Array([0, 255, 128, 64, 255, 0, 128, 192]).buffer;
        } else if (mode === 'u16') {
          payloadBuf = new Uint16Array([0, 65535, 32768, 16384, 65535, 0, 32768, 49152]).buffer;
        } else {
          // 4-channel RGBA (2x2x2x4 = 32 bytes)
          const rgba = new Uint8Array(8 * 4);
          for (let i = 0; i < 8; i++) {
            const v = i === 4 ? 255 : 100;
            rgba[i * 4 + 0] = v;
            rgba[i * 4 + 1] = v;
            rgba[i * 4 + 2] = v;
            rgba[i * 4 + 3] = 255;
          }
          payloadBuf = rgba.buffer;
        }
        let probedEntry = false;
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('/api/packfile/status')) {
            return new Response(
              JSON.stringify({
                offline_ready: true,
                files: [
                  {
                    filename: 'big_150.cgs-pack',
                    valid: true,
                    entry_count: 150,
                    entries_truncated: true,
                    // First 128 entries do NOT include tngObj
                    entries: [{ object_id: 'other-halo', level: 0, field: 'nH', dims: [2, 2, 2], dtype: mode }],
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (url.includes('/api/packfile/entry') && url.includes(`object_id=${encodeURIComponent(tngObj.id)}`)) {
            probedEntry = true;
            return new Response(payloadBuf, {
              status: 200,
              headers: {
                'content-type': 'application/octet-stream',
                'x-cgs-pack-dims': '2x2x2',
                'x-cgs-pack-dtype': mode,
              },
            });
          }
          return new Response('not found', { status: 404 });
        }) as typeof fetch;

        const cube = await fetchVolumeCube({
          engineMode: 'hf-cloud',
          object: tngObj,
          field: 'nH',
          center: [0, 0, 0],
          halfExtent: 100,
          lodLevel: 2,
        });
        assert.equal(probedEntry, true, `must probe truncated >128-entry packfile for ${mode}`);
        assert.equal(cube.source, 'hf-cloud');
        const nhMeta = FIELD_MAP.nH;
        const sl = computeVolumeSlice2D(cube.data, 2, 2, 2, 'xy', 1, [cube.minVal, cube.maxVal]);
        if (mode === 'u8' || mode === 'u16') {
          assert.ok(Math.abs(sl.values[0] - nhMeta.logMax) < 1e-4);
          assert.ok(Math.abs(sl.values[1] - nhMeta.logMin) < 1e-4);
        } else {
          assert.ok(Math.abs(sl.values[0] - nhMeta.logMax) < 1e-4);
        }
      }
    } finally {
      clearClientDatasetCache();
      globalThis.fetch = origFetch;
    }
  });

  it('scales u8 SB_OVI with surface-brightness bounds, discovers intermediate LODs past index 128 via ?object_id=, and wires 3D vizload CGSPACK1', async () => {
    const origFetch = globalThis.fetch;
    const tngObj = {
      ...CATALOG_OBJECTS[2],
      id: 'cgm-488530',
      rawId: '488530',
      suite: 'TNG50-1',
    };

    try {
      // 1. u8 SB_OVI packfile entry must use surface-brightness bounds (erg s^-1 cm^-2 arcsec^-2),
      // never FIELD_MAP['OVI'] cm^-3 number density bounds.
      clearClientDatasetCache();
      const sbU8 = new Uint8Array([0, 64, 128, 192, 255, 10, 20, 30]);
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('/api/packfile/status')) {
          return new Response(
            JSON.stringify({
              offline_ready: true,
              files: [
                {
                  filename: 'sb_only.cgs-pack',
                  valid: true,
                  entry_count: 1,
                  entries: [{ object_id: tngObj.id, level: 2, field: 'SB_OVI', dims: [2, 2, 2], dtype: 'u8' }],
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/api/packfile/entry')) {
          return new Response(sbU8.buffer, {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'x-cgs-pack-dims': '2x2x2',
              'x-cgs-pack-dtype': 'u8',
            },
          });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      const sbCube = await fetchVolumeCube({
        engineMode: 'hf-cloud',
        object: tngObj,
        field: 'OVI',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 2,
      });
      assert.equal(sbCube.isPhysicalEmission, true);
      assert.equal(sbCube.field, 'SB_OVI');
      assert.equal(sbCube.minVal, EMISSION_LINE_MAP.OVI_1032.sb_min);
      assert.equal(sbCube.maxVal, EMISSION_LINE_MAP.OVI_1032.sb_max);
      assert.notEqual(sbCube.minVal, FIELD_MAP.OVI.logMin);

      // 2. Truncated >128-entry packfile discovery must query ?object_id= and discover intermediate level=2
      // past index 128 when lodLevel=4 is requested, without firing blind 404 /api/packfile/entry probes.
      clearClientDatasetCache();
      const requestedUrls: string[] = [];
      const f32Vals = Array.from({ length: 8 }, (_, i) => -5.5 + i * 0.5);
      const f32Buf = new Float32Array(f32Vals).buffer;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        requestedUrls.push(u);
        if (u.includes('/api/packfile/status')) {
          const parsed = new URL(u, 'http://127.0.0.1');
          const objFilter = parsed.searchParams.get('object_id');
          if (objFilter === 'TNG50-1/488530') {
            return new Response(
              JSON.stringify({
                offline_ready: true,
                files: [
                  {
                    filename: 'big_200.cgs-pack',
                    valid: true,
                    entry_count: 200,
                    entries_truncated: false,
                    entries: [
                      { object_id: 'TNG50-1/488530', level: 0, field: 'nH', dims: [2, 2, 2], dtype: 'f32' },
                      { object_id: 'TNG50-1/488530', level: 2, field: 'nH', dims: [2, 2, 2], dtype: 'f32' },
                    ],
                  },
                ],
              }),
              { status: 200 },
            );
          }
          if (objFilter) {
            return new Response(
              JSON.stringify({
                offline_ready: true,
                files: [{ filename: 'big_200.cgs-pack', valid: true, entry_count: 200, entries_truncated: false, entries: [] }],
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              offline_ready: true,
              files: [
                {
                  filename: 'big_200.cgs-pack',
                  valid: true,
                  entry_count: 200,
                  entries_truncated: true,
                  entries: [{ object_id: 'other-halo', level: 0, field: 'nH', dims: [2, 2, 2], dtype: 'f32' }],
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/api/packfile/entry')) {
          return new Response(f32Buf, {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'x-cgs-pack-dims': '2x2x2',
              'x-cgs-pack-dtype': 'f32',
            },
          });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      const lod2Cube = await fetchLocalPackfileVolumeCube({
        engineMode: 'hf-cloud',
        object: tngObj,
        field: 'nH',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 4,
      });
      assert.ok(lod2Cube, 'must resolve intermediate level=2 from truncated >128-entry pack via ?object_id=');
      assert.equal(lod2Cube.lodLevel, 2, 'must pick level=2 (closest to lodLevel=4), not level=0');
      const entryCalls = requestedUrls.filter((u) => u.includes('/api/packfile/entry'));
      assert.equal(entryCalls.length, 1, 'must fetch /api/packfile/entry exactly once without blind 404 probes');
      assert.match(entryCalls[0], /lod=2/);

      // 3. portals/shared/js/vizload.js makeLoader must resolve local CGSPACK1 entries before contacting viz.base
      const vizdataUrl = pathToFileURL(resolve(process.cwd(), '..', 'portals/cgm/js/vizdata.js')).href;
      const vizloadSrc = repoFile('portals/shared/js/vizload.js').replace(
        './vizdata.js?v=20261124c',
        vizdataUrl,
      );
      const vizloadMod = (await import(
        `data:text/javascript;base64,${Buffer.from(vizloadSrc, 'utf8').toString('base64')}`
      )) as {
        makeLoader: (opts: {
          manifest: unknown;
          base: string;
          packfile?: unknown;
        }) => { load: (kind: string, key: string | null, level: string) => Promise<{ data: Uint8Array; n: number; format: string }> };
      };

      const vizUrls: string[] = [];
      const u8Payload = new Uint8Array(8).fill(77);
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        vizUrls.push(u);
        if (u.includes('/api/packfile/entry')) {
          return new Response(u8Payload.buffer, {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'x-cgs-pack-dims': '2x2x2',
              'x-cgs-pack-dtype': 'u8',
            },
          });
        }
        throw new Error(`Unexpected remote fetch: ${u}`);
      }) as typeof fetch;

      const loader = vizloadMod.makeLoader({
        manifest: {
          levels: { L0: { half_kpc: 200, n: 2, voxel_kpc: 200 } },
          gas: {
            levels: ['L0'],
            fields: {
              nH: { vmin: -6, vmax: 0.5, cubes: { L0: { vmin: -6, vmax: 0.5, raw_bytes: 8, gz: { path: 'gas/L0/nH.u8.gz' } } } },
            },
          },
          stars: { levels: [], cubes: {} },
        },
        base: tngObj.vizBaseUrl!,
        packfile: {
          entries: [{ pack: 'local.cgs-pack', object_id: tngObj.id, level: 0, field: 'nH', dims: [2, 2, 2], dtype: 'u8' }],
        },
      });
      const loaded3d = await loader.load('gas', 'nH', 'L0');
      assert.equal(loaded3d.format, 'cgspack');
      assert.equal(loaded3d.n, 2);
      assert.equal(loaded3d.data[0], 77);
      assert.equal(vizUrls.some((u) => u.includes('huggingface.co') || u.includes('gas/L0/nH.u8.gz')), false);
    } finally {
      clearClientDatasetCache();
      globalThis.fetch = origFetch;
    }
  });
});
