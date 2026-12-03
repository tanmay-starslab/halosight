import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LOD_STAGE_INSTANT_PRIOR,
  LOD_STAGE_PREVIEW_64,
  LOD_STAGE_FULL_256,
  LOD_STAGE_OFFLINE_FALLBACK,
  generateInstantHaloPrior,
  formatLodStatusDescriptor,
  createProgressiveLodController,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/progressive_lod.js';

const REPO_ROOT = resolve(process.cwd(), '..');

function deferred<T>() {
  let resolveFn!: (v: T | PromiseLike<T>) => void;
  let rejectFn!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

describe('Wave 85A Progressive Multi-Resolution 3D LOD Streaming', () => {
  test('instant prior renders synchronously before async preview/full-res promises resolve', async () => {
    const applied: Array<{ stage: string; n: number; hasGas: boolean; hasStars: boolean }> = [];
    const statuses: Array<{ stage: string; label: string; settled: boolean }> = [];
    const previewGate = deferred<{ n: number; gas: Uint8Array }>();
    const fullGate = deferred<{ n: number; gas: Uint8Array }>();

    const ctrl = createProgressiveLodController({
      priorN: 32,
      onApplyVolume: (vol: { n: number; gas?: Uint8Array; stars?: Uint8Array }, meta: { stage: string }) => {
        applied.push({
          stage: meta.stage,
          n: vol.n,
          hasGas: Boolean(vol.gas && vol.gas.some((v) => v > 0)),
          hasStars: Boolean(vol.stars && vol.stars.some((v) => v > 0)),
        });
      },
      onStatus: (st: { stage: string; label: string; settled: boolean }) => {
        statuses.push({ stage: st.stage, label: st.label, settled: st.settled });
      },
      fetchPreview64: () => previewGate.promise,
      fetchFull256: () => fullGate.promise,
    });

    const loadPromise = ctrl.load({
      datasetId: 'tng50-488530',
      snapshotId: 'snap-99',
      field: 'nH',
      fieldLabel: 'nH',
      scale: 'CGM',
    });

    // Synchronously on Frame 0, BEFORE any network promise resolves:
    assert.equal(applied.length, 1, 'instant prior must be applied synchronously on Frame 0');
    assert.equal(applied[0].stage, LOD_STAGE_INSTANT_PRIOR);
    assert.equal(applied[0].n, 32);
    assert.equal(applied[0].hasGas, true, 'prior gas cube must contain non-zero halo structure');
    assert.equal(applied[0].hasStars, true, 'prior star cube must contain non-zero bulge/disk structure');
    assert.equal(statuses[0].stage, LOD_STAGE_INSTANT_PRIOR);
    assert.equal(statuses[0].settled, false);

    // Finish promises cleanly
    previewGate.resolve({ n: 64, gas: new Uint8Array(64 * 64 * 64).fill(42) });
    fullGate.resolve({ n: 256, gas: new Uint8Array(256 * 256 * 256).fill(88) });
    const result = await loadPromise;
    assert.equal(result.stage, LOD_STAGE_FULL_256);
    ctrl.dispose();
  });

  test('seamless upgrade prior -> 64^3 preview -> 256^3 full preserves camera, orbit, TF, and overlays', async () => {
    const viewState = {
      cameraPos: [125.4, -42.8, 210.0],
      controlsTarget: [3.5, -1.2, 0.8],
      zoom: 1.45,
      autoOrbit: true,
      transferFunction: { lo: -5.2, hi: -1.1, opacity: 0.78, cmap: 'magma' },
      overlays: { stars: true, dust: true, guides: true, sightlines: 'selected' },
    };
    const snapshotBefore = structuredClone(viewState);

    const previewGate = deferred<{ n: number; gas: Uint8Array }>();
    const fullGate = deferred<{ n: number; gas: Uint8Array }>();
    const stageHistory: string[] = [];
    const preserveFlags: boolean[] = [];
    const activeTexture = { resolution: 0, voxels: null as Uint8Array | null };

    const ctrl = createProgressiveLodController({
      priorN: 32,
      onApplyVolume: (
        vol: { n: number; gas: Uint8Array },
        meta: { stage: string; preserveViewState: boolean },
      ) => {
        stageHistory.push(meta.stage);
        preserveFlags.push(meta.preserveViewState);
        // Simulate in-place WebGL2 3D texture hot-swap without touching viewState
        activeTexture.resolution = vol.n;
        activeTexture.voxels = vol.gas;
      },
      fetchPreview64: () => previewGate.promise,
      fetchFull256: () => fullGate.promise,
    });

    const done = ctrl.load({ datasetId: 'tng50-488530', snapshotId: 'snap-99', field: 'T', scale: 'CGM' });
    assert.equal(activeTexture.resolution, 32);

    previewGate.resolve({ n: 64, gas: new Uint8Array(64 * 64 * 64).fill(99) });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(activeTexture.resolution, 64);
    assert.equal(ctrl.getState().stage, LOD_STAGE_PREVIEW_64);

    fullGate.resolve({ n: 256, gas: new Uint8Array(256 * 256 * 256).fill(180) });
    const res = await done;

    assert.equal(res.stage, LOD_STAGE_FULL_256);
    assert.equal(activeTexture.resolution, 256);
    assert.deepEqual(stageHistory, [
      LOD_STAGE_INSTANT_PRIOR,
      LOD_STAGE_PREVIEW_64,
      LOD_STAGE_FULL_256,
    ]);
    assert.deepEqual(preserveFlags, [true, true, true]);
    assert.deepEqual(viewState, snapshotBefore, 'progressive upgrades must never mutate camera, orbit, TF, or overlays');
    assert.equal(ctrl.getState().settled, true);
    ctrl.dispose();
  });

  test('stale fetch cancellation on snapshot switch prevents out-of-order clobbering', async () => {
    const signals = new Map<string, AbortSignal>();
    const fullGates = new Map<string, ReturnType<typeof deferred<{ n: number; gas: Uint8Array; tag: string }>>>();
    let activeTag = '';
    const appliedLog: Array<{ snapshotId: string; stage: string; tag?: string }> = [];

    const ctrl = createProgressiveLodController({
      priorN: 32,
      onApplyVolume: (
        vol: { tag?: string },
        meta: { stage: string; request: { snapshotId: string } },
      ) => {
        activeTag = vol.tag ?? `${meta.request.snapshotId}:prior`;
        appliedLog.push({ snapshotId: meta.request.snapshotId, stage: meta.stage, tag: vol.tag });
      },
      fetchFull256: (req: { snapshotId: string }, { signal }: { signal: AbortSignal }) => {
        signals.set(req.snapshotId, signal);
        const d = deferred<{ n: number; gas: Uint8Array; tag: string }>();
        fullGates.set(req.snapshotId, d);
        return d.promise;
      },
    });

    // Start snapshot A
    const loadA = ctrl.load({ datasetId: 'tng50', snapshotId: 'snap-A', field: 'nH' });
    assert.equal(signals.get('snap-A')?.aborted, false);

    // Switch mid-download to snapshot B
    const loadB = ctrl.load({ datasetId: 'tng50', snapshotId: 'snap-B', field: 'OVI' });
    assert.equal(signals.get('snap-A')?.aborted, true, 'switching snapshots must abort previous AbortController');
    assert.equal(signals.get('snap-B')?.aborted, false);

    // Snapshot B resolves first
    fullGates.get('snap-B')!.resolve({ n: 256, gas: new Uint8Array(16).fill(200), tag: 'snap-B:full256' });
    const resB = await loadB;
    assert.equal(resB.cancelled, false);
    assert.equal(resB.stage, LOD_STAGE_FULL_256);
    assert.equal(activeTag, 'snap-B:full256');

    // Now stale snapshot A resolves LATE (out-of-order) — must be completely ignored!
    fullGates.get('snap-A')!.resolve({ n: 256, gas: new Uint8Array(16).fill(11), tag: 'snap-A:full256' });
    const resA = await loadA;
    assert.equal(resA.cancelled, true, 'stale snapshot A promise must settle as cancelled');
    assert.equal(activeTag, 'snap-B:full256', 'stale snapshot A response must NEVER overwrite snapshot B');
    assert.equal(
      appliedLog.some((e) => e.tag === 'snap-A:full256'),
      false,
      'stale snapshot A full-res payload must never reach onApplyVolume',
    );
    ctrl.dispose();
  });

  test('graceful offline fallback keeps coarse preview active when remote archive is unreachable', async () => {
    const appliedStages: string[] = [];
    const statusLog: Array<{ stage: string; label: string; offline: boolean; settled: boolean; tooltip: string }> = [];

    const ctrl = createProgressiveLodController({
      priorN: 32,
      onApplyVolume: (_vol: unknown, meta: { stage: string }) => {
        appliedStages.push(meta.stage);
      },
      onStatus: (st: { stage: string; label: string; offline: boolean; settled: boolean; tooltip: string }) => {
        statusLog.push({
          stage: st.stage,
          label: st.label,
          offline: st.offline,
          settled: st.settled,
          tooltip: st.tooltip,
        });
      },
      fetchPreview64: async () => {
        throw new TypeError('Failed to fetch preview');
      },
      fetchFull256: async () => {
        throw new TypeError('Failed to fetch Hugging Face archive');
      },
    });

    const result = await ctrl.load({ datasetId: 'tng50-488530', snapshotId: 'snap-99', field: 'nH' });
    assert.equal(result.cancelled, false);
    assert.equal(result.offline, true);
    assert.equal(result.stage, LOD_STAGE_OFFLINE_FALLBACK);
    assert.deepEqual(appliedStages, [LOD_STAGE_INSTANT_PRIOR], 'coarse prior stays rendered on screen');

    const finalStatus = statusLog[statusLog.length - 1];
    assert.equal(finalStatus.stage, LOD_STAGE_OFFLINE_FALLBACK);
    assert.equal(finalStatus.label, 'Offline Preview');
    assert.equal(finalStatus.offline, true);
    assert.equal(finalStatus.settled, true);
    assert.ok(finalStatus.tooltip.toLowerCase().includes('unreachable'));
    ctrl.dispose();
  });

  test('instant halo prior generator is fast and field-aware across CGM, ICM, and IGM', () => {
    const priorGas = generateInstantHaloPrior({ n: 32, field: 'nH', scale: 'CGM', datasetId: '488530' });
    const priorTemp = generateInstantHaloPrior({ n: 32, field: 'T', scale: 'CGM', datasetId: '488530' });
    const priorIgm = generateInstantHaloPrior({ n: 32, field: 'nH', scale: 'IGM', datasetId: 'cosmo-1' });

    assert.equal(priorGas.gas.length, 32 * 32 * 32);
    assert.equal(priorGas.stars.length, 32 * 32 * 32 * 4);
    assert.ok(priorGas.generatedMs < 250, `expected fast prior generation, got ${priorGas.generatedMs} ms`);

    // Ensure field/scale specialization produces distinct spatial distributions
    let diffTemp = 0;
    let diffIgm = 0;
    for (let i = 0; i < priorGas.gas.length; i += 17) {
      if (priorGas.gas[i] !== priorTemp.gas[i]) diffTemp++;
      if (priorGas.gas[i] !== priorIgm.gas[i]) diffIgm++;
    }
    assert.ok(diffTemp > 20, 'temperature prior should differ spatially from nH prior');
    assert.ok(diffIgm > 20, 'IGM filament prior should differ spatially from CGM halo prior');
  });

  test('LOD status descriptors and 3D HUD markup obey Calm Graphite UI invariants', () => {
    for (const stage of [
      LOD_STAGE_INSTANT_PRIOR,
      LOD_STAGE_PREVIEW_64,
      LOD_STAGE_FULL_256,
      LOD_STAGE_OFFLINE_FALLBACK,
    ]) {
      const desc = formatLodStatusDescriptor(stage, { resolution: 256, progress: 0.6 });
      assert.equal(desc.label.includes('\u00b7'), false, 'no middle dot in LOD label');
      assert.equal(desc.label.includes('\u2022'), false, 'no bullet in LOD label');
      assert.equal(desc.tooltip.includes('\u00b7'), false, 'no middle dot in LOD tooltip');
      assert.equal(desc.tooltip.includes('\u2022'), false, 'no bullet in LOD tooltip');
    }

    const viewer3dSrc = readFileSync(resolve(REPO_ROOT, 'portals/cgm/js/viewer3d.js'), 'utf8');
    const viewportSrc = readFileSync(resolve(REPO_ROOT, 'ui/src/components/Viewport3D.ts'), 'utf8');
    const vizloadSrc = readFileSync(resolve(REPO_ROOT, 'portals/cgm/js/vizload.js'), 'utf8');

    assert.ok(viewer3dSrc.includes('id="v3-lod-hud"'), 'viewer3d.js must include #v3-lod-hud indicator');
    assert.ok(viewer3dSrc.includes('data-tooltip="Progressive 3D volume resolution status"'));
    assert.ok(!viewer3dSrc.includes('id="v3-lod-hud" title='), 'must not use raw title= on LOD HUD');
    assert.ok(viewer3dSrc.includes('activeFieldAbort'), 'viewer3d.js must track AbortController for stale fetches');
    assert.ok(viewer3dSrc.includes('hasPriorBound()'), 'viewer3d.js must disable exact texelFetch while 32^3 prior is bound');
    assert.ok(viewer3dSrc.includes('!isSoftGL && !priorBound'), 'uExact must be 0 when priorBound is true');
    assert.ok(viewer3dSrc.includes('proj: {kind: "column"'), 'offline fallback manifest must supply proj metadata for nH');
    assert.ok(viewer3dSrc.includes('vol_window: [-5.5, -1.5]'), 'offline fallback manifest must supply vol_window metadata');
    assert.ok(viewer3dSrc.includes('if (U[sl]?.value === prev.tex) U[sl].value = it.tex'), 'setTexReplacePrior must rebind slots before disposing prior texture');
    assert.ok(vizloadSrc.includes('opts.signal'), 'vizload.js must forward AbortSignal');
    assert.ok(viewportSrc.includes("msg.type === 'cgs:lod-stage'"), 'Viewport3D.ts must handle cgs:lod-stage');
    assert.ok(viewportSrc.includes('cgs-lod-hud'), 'Viewport3D.ts must render Calm Graphite LOD HUD');
  });

  test('per-stage timeout AbortError falls through to Stage 2 and offline fallback without freezing LOD', async () => {
    const stages: string[] = [];
    const applied: string[] = [];
    let fullCalls = 0;

    const controller = createProgressiveLodController({
      fetchPreview64: async () => {
        const err = new Error('Stage 1 timeout');
        err.name = 'AbortError';
        throw err;
      },
      fetchFull256: async () => {
        fullCalls += 1;
        const err = new Error('Stage 2 timeout');
        err.name = 'AbortError';
        throw err;
      },
      onApplyVolume: (_vol: unknown, meta: { stage: string }) => {
        applied.push(meta.stage);
      },
      onStatus: (ev: { stage: string }) => {
        stages.push(ev.stage);
      },
    });

    const res = await controller.load({ datasetId: '488530', field: 'nH', fieldLabel: 'nH', scale: 'CGM' });
    assert.equal(fullCalls, 1, 'Stage 1 timeout AbortError must still attempt fetchFull256');
    assert.equal(res.cancelled, false, 'Internal stage timeout must not be treated as controller cancellation');
    assert.equal(res.offline, true, 'Stage 2 timeout AbortError must settle into offline fallback');
    assert.equal(res.stage, LOD_STAGE_OFFLINE_FALLBACK);
    assert.ok(applied.includes(LOD_STAGE_INSTANT_PRIOR));
    assert.equal(stages[stages.length - 1], LOD_STAGE_OFFLINE_FALLBACK);
  });
});
