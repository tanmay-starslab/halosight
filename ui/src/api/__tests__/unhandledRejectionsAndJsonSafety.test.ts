import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import type { CosmicObject } from '../../types';
import { fetchHostedCatalog } from '../client';
import { liveRpcClient } from '../liveRpc';
import { copyTextToClipboard } from '../../lib/kinematics';

const realFetch = globalThis.fetch;
const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

afterEach(() => {
  globalThis.fetch = realFetch;
  if (originalNavigatorDescriptor) {
    Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
  }
});

function readComponent(name: string): string {
  return readFileSync(resolve(process.cwd(), 'src', 'components', name), 'utf8');
}

describe('Finding 2: LiveRpcClient handleMessage() JSON.parse & state payload safety', () => {
  it('ignores non-object JSON frames (null, primitives, arrays, invalid JSON) without throwing', () => {
    const handler = (liveRpcClient as unknown as { handleMessage: (raw: string) => void }).handleMessage.bind(
      liveRpcClient,
    );
    for (const payload of ['null', '42', '"hello"', 'true', '[]', '[1,2,3]', '{bad json']) {
      handler(payload);
    }
  });

  it('guards missing nested depth_bounds, camera, and scale fields in state_updated frames', () => {
    const handler = (liveRpcClient as unknown as { handleMessage: (raw: string) => void }).handleMessage.bind(
      liveRpcClient,
    );
    const malformedFrames = [
      JSON.stringify({ method: 'state_updated', params: { change: 'resync', state: {} } }),
      JSON.stringify({
        method: 'state_updated',
        params: { change: 'projection_bounds', state: { depth_bounds: null } },
      }),
      JSON.stringify({
        method: 'state_updated',
        params: { change: 'camera', state: { camera: null } },
      }),
      JSON.stringify({
        method: 'state_updated',
        params: { change: 'field', state: { scale: null, field: null } },
      }),
      JSON.stringify({ method: 'connected', params: { state: [] } }),
    ];
    for (const frame of malformedFrames) {
      handler(frame);
    }
  });
});

describe('LiveRpcClient: echo of a change made in the app', () => {
  it('sets the projection but not the FOV, which the server only knows from set_camera', async () => {
    await withDom(({ window }) => {
      const client = liveRpcClient as unknown as { handleMessage: (raw: string) => void };
      const seen: unknown[] = [];
      const on = (ev: Event) => seen.push((ev as CustomEvent).detail);
      window.addEventListener('cgs:set-projection', on as never);
      const send = (change: string) =>
        client.handleMessage(
          JSON.stringify({ method: 'state_updated', params: { change, state: { projection: 'ortho', camera: { projection: 'ortho', fov: 45 } } } }),
        );
      send('field');
      assert.deepEqual(seen, [{ mode: 'ortho' }]);
      send('camera');
      assert.deepEqual(seen[1], { mode: 'ortho', fov: 45 });
    });
  });
});

describe('Finding 4: fetchHostedCatalog() isolates per-caller AbortSignal on shared in-flight requests', () => {
  it('aborting Caller A does not reject Caller B sharing the same catalog URL', async () => {
    let resolveFetch!: (res: Response) => void;
    let fetchCount = 0;
    globalThis.fetch = (() => {
      fetchCount += 1;
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
    }) as typeof fetch;

    const uniqueId = `cgm-test-abort-iso-${Date.now()}`;
    const obj: CosmicObject = {
      id: uniqueId,
      name: 'Hosted Abort Isolation Test',
      scale: 'CGM',
      suite: 'TNG50-1',
      redshift: 0,
      massLabel: '1e12 Msun',
      boxSize: 300,
      unit: 'kpc',
      cells: 1000,
    };

    const acA = new AbortController();
    const callerA = fetchHostedCatalog(obj, acA.signal);
    const callerB = fetchHostedCatalog(obj);

    assert.equal(fetchCount, 1, 'concurrent callers should share one underlying network fetch');

    // Caller A aborts while fetch is still pending
    acA.abort(new DOMException('Caller A aborted', 'AbortError'));
    await assert.rejects(callerA, (err: unknown) => err instanceof DOMException && err.name === 'AbortError');

    // Now the underlying network fetch completes; Caller B must still resolve cleanly
    resolveFetch(
      new Response(
        JSON.stringify({
          entries: [{ ray_id: 'r0', impact_b_kpc: 25, azimuth_deg: 0, inclination_deg: 45 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const catB = await callerB;
    assert.ok(catB, 'Caller B must receive the resolved catalog despite Caller A aborting');
    assert.equal(catB.entries.length, 1);
  });

  it('rejects immediately if caller signal is already aborted', async () => {
    const uniqueId = `cgm-test-preaborted-${Date.now()}`;
    const obj: CosmicObject = {
      id: uniqueId,
      name: 'Pre-aborted Test',
      scale: 'CGM',
      suite: 'TNG50-1',
      redshift: 0,
      massLabel: '1e12 Msun',
      boxSize: 300,
      unit: 'kpc',
      cells: 1000,
    };
    const ac = new AbortController();
    ac.abort(new DOMException('Already aborted', 'AbortError'));
    await assert.rejects(
      fetchHostedCatalog(obj, ac.signal),
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
    );
  });
});

describe('Findings 1 & 5: copyTextToClipboard() safety and modal adoption', () => {
  it('returns false without throwing when navigator.clipboard is undefined or writeText rejects', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {},
    });
    assert.equal(await copyTextToClipboard('hello'), false);

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')),
        },
      },
    });
    assert.equal(await copyTextToClipboard('hello'), false);
  });

  it('all 20 audited modals route clipboard writes through copyTextToClipboard instead of unguarded navigator.clipboard', () => {
    const modals = [
      'ProspectorToolkitModal.ts',
      'Observatory2DInspector.ts',
      'AthenaToolkitModal.ts',
      'CigaleToolkitModal.ts',
      'CloudyToolkitModal.ts',
      'ColossusToolkitModal.ts',
      'EazySextractorToolkitModal.ts',
      'GalfitToolkitModal.ts',
      'HalotoolsToolkitModal.ts',
      'LensingPhaseSpaceModal.ts',
      'MesaToolkitModal.ts',
      'PpxfToolkitModal.ts',
      'PynbodyToolkitModal.ts',
      'PynebToolkitModal.ts',
      'RadexToolkitModal.ts',
      'ReboundToolkitModal.ts',
      'SkirtToolkitModal.ts',
      'SwiftToolkitModal.ts',
      'TridentYtToolkitModal.ts',
      'XspecToolkitModal.ts',
    ];
    for (const file of modals) {
      const src = readComponent(file);
      assert.equal(
        /navigator\.clipboard/.test(src),
        false,
        `${file} must not call navigator.clipboard directly`,
      );
      assert.equal(
        src.includes('copyTextToClipboard'),
        true,
        `${file} must use copyTextToClipboard helper`,
      );
    }
  });
});

describe('Findings 3, 4, 6, 7, 8: Promise rejection guards in UI components', () => {
  it('SpectraPane.ts catches lazy IonZoomModal load failures and wraps fetchHostedCatalog in try/catch', () => {
    const src = readComponent('SpectraPane.ts');
    assert.match(
      src,
      /ensureZoomModal\(\)\s*\.then\([\s\S]*?\)\s*\.catch\(/,
      'openIonZoom must attach .catch() to ensureZoomModal()',
    );
    const finderIdx = src.indexOf('private async ensureFinderCatalogLoaded()');
    assert.ok(finderIdx > 0, 'ensureFinderCatalogLoaded must exist');
    const finderBody = src.slice(finderIdx, finderIdx + 600);
    assert.match(
      finderBody,
      /try\s*\{[\s\S]*?fetchHostedCatalog\([\s\S]*?\}\s*catch/,
      'ensureFinderCatalogLoaded must guard fetchHostedCatalog in try/catch',
    );
  });

  it('MacroRecorderModal.ts handles errors in replayPipeline() and file.text()', () => {
    const src = readComponent('MacroRecorderModal.ts');
    const replayIdx = src.indexOf('private async replayPipeline()');
    assert.ok(replayIdx > 0, 'replayPipeline must exist');
    const replayBody = src.slice(replayIdx, replayIdx + 1500);
    assert.match(
      replayBody,
      /\}\s*catch\s*\(err\)\s*\{[\s\S]*?Pipeline replay failed[\s\S]*?\}\s*finally\s*\{/,
      'replayPipeline must have a catch block before finally',
    );
    assert.match(
      src,
      /file\s*\.text\(\)\s*\.then\([\s\S]*?\)\s*\.catch\(/,
      'MacroRecorderModal file.text() must attach .catch()',
    );
  });

  it('ObsOverlayPicker.ts attaches .catch() to file.text()', () => {
    const src = readComponent('ObsOverlayPicker.ts');
    assert.match(
      src,
      /f\s*\.text\(\)\s*\.then\([\s\S]*?\)\s*\.catch\(/,
      'ObsOverlayPicker f.text() must attach .catch()',
    );
  });

  it('FigureComposerModal.ts wraps export300DpiPng() in try/catch', () => {
    const src = readComponent('FigureComposerModal.ts');
    const exportIdx = src.indexOf('private async export300DpiPng()');
    assert.ok(exportIdx > 0, 'export300DpiPng must exist');
    const exportBody = src.slice(exportIdx, exportIdx + 1400);
    assert.match(
      exportBody,
      /try\s*\{[\s\S]*?off\.toBlob[\s\S]*?blob\.arrayBuffer\(\)[\s\S]*?\}\s*catch\s*\(err\)/,
      'export300DpiPng must wrap canvas toBlob and blob.arrayBuffer in try/catch',
    );
  });
});
