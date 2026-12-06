import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildLive2DMapRequest,
  formatIon2DProvenanceTag,
  isIon2DField,
} from '../lib/fitsWorkspaceSync';
import { fetchVolumeCube } from '../api/coreClient';
import { CATALOG_OBJECTS } from '../data/catalog';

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
    assert.equal(formatIon2DProvenanceTag('OVI', 'c17-fg11', undefined, true), 'Hosted c17.03 FG11');
    assert.equal(formatIon2DProvenanceTag('HI', undefined, undefined, true), 'Hosted c17.03 FG11');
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
      assert.equal(localCube.ionizationModel, 'c23-fg20');
      assert.equal(localCube.hiSource, 'cloudy_table');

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
    assert.match(hosted, /ionizationModel:\s*'c17-fg11'/);

    const vp = uiSrc('components/Viewport3D.ts');
    assert.match(vp, /changed\.has\('cloudyModel'\)/);
    assert.match(vp, /model:\s*state\.cloudyModel/);
    assert.match(vp, /Hosted cube \| c17\.03 FG11/);

    const u3d = repoFile('portals/unified3d/index.html');
    assert.match(u3d, /for \(const k of \["n", "object_id", "scale", "suite", "box_size", "model"\]\)/);
  });
});
