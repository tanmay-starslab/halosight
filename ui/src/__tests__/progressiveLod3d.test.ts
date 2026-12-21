import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LOD_STAGE_INSTANT_PRIOR,
  LOD_STAGE_PREVIEW_64,
  LOD_STAGE_FULL_256,
  LOD_STAGE_PARTIAL,
  generateInstantHaloPrior,
  formatLodStatusDescriptor,
  lodProgressState,
  createLodQueue,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/progressive_lod.js';

const REPO_ROOT = resolve(process.cwd(), '..');
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

type Deferred = { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void };
function deferred(): Deferred {
  let res!: () => void;
  let rej!: (e: unknown) => void;
  const promise = new Promise<void>((a, b) => {
    res = a;
    rej = b;
  });
  return { promise, resolve: res, reject: rej };
}

/* A stand-in for viewer3d's getTex/PEND/TEX: each fetch stays in flight until the test settles it; the pending entry
   is removed before the queue's own handlers run, exactly like getTex's .finally(PEND.delete). */
function fakeTextures() {
  const inflight = new Map<string, Deferred>();
  const ready = new Set<string>();
  const calls: string[] = [];
  const fetch = (key: string, prio: number) => {
    calls.push(`${key}@${prio}`);
    const d = deferred();
    inflight.set(key, d);
    return d.promise
      .then(() => {
        ready.add(key);
      })
      .finally(() => {
        if (inflight.get(key) === d) inflight.delete(key);
      });
  };
  return {
    calls,
    fetch,
    isReady: (k: string) => ready.has(k),
    isPending: (k: string) => inflight.has(k),
    finish: (k: string) => inflight.get(k)!.resolve(),
    fail: (k: string, err: unknown) => inflight.get(k)!.reject(err),
  };
}

function makeQueue(par = 1) {
  const tx = fakeTextures();
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const failures: string[] = [];
  const q = createLodQueue({
    par,
    isReady: tx.isReady,
    isPending: tx.isPending,
    fetch: tx.fetch,
    onFailed: (key: string) => failures.push(key),
    setTimer: (fn: () => void, ms: number) => timers.push({ fn, ms }),
  });
  return { q, tx, timers, failures };
}

const isCancelled = (e: unknown) => (e as { cancelled?: boolean }).cancelled === true;
const cancelled = () => Object.assign(new Error('fetch cancelled'), { cancelled: true });

describe('progressive LOD: placeholder generator', () => {
  test('is field and scale aware and returns the requested grid', () => {
    const gas = generateInstantHaloPrior({ n: 32, field: 'nH', scale: 'CGM', datasetId: 'a' });
    const temp = generateInstantHaloPrior({ n: 32, field: 'T', scale: 'CGM', datasetId: 'a' });
    const igm = generateInstantHaloPrior({ n: 32, field: 'nH', scale: 'IGM', datasetId: 'b' });
    assert.equal(gas.gas.length, 32 ** 3);
    assert.equal(gas.stars.length, 32 ** 3 * 4);
    let dT = 0;
    let dI = 0;
    for (let i = 0; i < gas.gas.length; i += 17) {
      if (gas.gas[i] !== temp.gas[i]) dT++;
      if (gas.gas[i] !== igm.gas[i]) dI++;
    }
    assert.ok(dT > 20 && dI > 20);
  });

  test('the sources state the measured cost, not "<1 ms"', () => {
    for (const f of ['portals/shared/js/progressive_lod.js', 'portals/cgm/js/viewer3d.js']) {
      assert.ok(!readFileSync(resolve(REPO_ROOT, f), 'utf8').includes('<1 ms'), f);
    }
  });

  test('clamps positive n to [16, 64] and falls back to 32 for invalid inputs', () => {
    assert.equal(generateInstantHaloPrior({ n: 8, includeStars: false }).n, 16);
    assert.equal(generateInstantHaloPrior({ n: 128, includeStars: false }).n, 64);
    assert.equal(generateInstantHaloPrior({ n: 24.6, includeStars: false }).n, 25);
    for (const bad of [undefined, null, '', '   ', 0, -16, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, true, false]) {
      const prior = generateInstantHaloPrior({ n: bad as number, field: '  ', scale: '  ', includeStars: false });
      assert.equal(prior.n, 32, `expected default 32 for n=${String(bad)}`);
      assert.equal(prior.field, 'nH');
      assert.equal(prior.scale, 'CGM');
      assert.ok(Number.isFinite(prior.generatedMs) && prior.generatedMs >= 0);
    }
    const nullOpts = generateInstantHaloPrior(null as unknown as object);
    assert.equal(nullOpts.n, 32);
    assert.equal(nullOpts.gas.length, 32 ** 3);
  });
});

describe('progressive LOD: HUD text comes from the bound level', () => {
  test('a real 256^3 L0 with L1 loading is never called a 64^3 preview', () => {
    const d = formatLodStatusDescriptor(LOD_STAGE_PREVIEW_64, { level: 'L0', resolution: 256, progress: 0.4, pending: ['L1', 'S1'] });
    assert.ok(!/64³/.test(d.tooltip + d.detail + d.label));
    assert.equal(d.tooltip, 'Showing L0 256³, loading L1, S1');
    assert.equal(d.label, 'Refining 40%');
    assert.equal(d.settled, false);
  });

  test('full and partial states name the finest bound level and the failed levels', () => {
    const full = formatLodStatusDescriptor(LOD_STAGE_FULL_256, { level: 'L2', resolution: 256 });
    assert.equal(full.label, 'L2 256³');
    assert.ok(!/Streaming complete/.test(full.tooltip));
    const part = formatLodStatusDescriptor(LOD_STAGE_PARTIAL, { level: 'L0', resolution: 256, failed: ['L1'] });
    assert.equal(part.label, 'Partial');
    assert.equal(part.tooltip, 'L1 failed to load; showing L0 256³');
    assert.equal(part.settled, true);
  });

  test('the placeholder stage says it is not simulation data and claims no grid size', () => {
    const d = formatLodStatusDescriptor(LOD_STAGE_INSTANT_PRIOR, { progress: 0.3 });
    assert.match(d.tooltip, /not simulation data/);
    assert.equal(d.resolution, 0);
    assert.equal(d.label, 'Loading 30%');
  });

  test('no middle dots or bullets in any stage', () => {
    for (const st of [LOD_STAGE_INSTANT_PRIOR, LOD_STAGE_PREVIEW_64, LOD_STAGE_FULL_256, LOD_STAGE_PARTIAL]) {
      const d = formatLodStatusDescriptor(st, { level: 'L1', resolution: 256, progress: 0.6, pending: ['L2'], failed: ['L2'] });
      for (const s of [d.label, d.detail, d.tooltip]) assert.ok(![0xb7, 0x2022].some((c) => s.includes(String.fromCharCode(c))), `${st}: ${s}`);
    }
  });

  test('clamps invalid resolution/progress and deduplicates trimmed pending/failed lists', () => {
    const full = formatLodStatusDescriptor(LOD_STAGE_FULL_256, { level: '   ', resolution: -64, fieldLabel: '  ' });
    assert.equal(full.label, 'Loaded');
    assert.equal(full.detail, 'Loaded');
    assert.equal(full.tooltip, 'All levels for this view loaded');
    assert.equal(full.resolution, 0);

    const preview = formatLodStatusDescriptor(LOD_STAGE_PREVIEW_64, {
      level: '',
      resolution: Number.NaN,
      progress: Number.POSITIVE_INFINITY,
      pending: [' L1 ', '', null, 'L1', 'S0'],
    });
    assert.equal(preview.label, 'Refining');
    assert.equal(preview.detail, 'loading L1, S0');
    assert.equal(preview.tooltip, 'Loading L1, S0');
    assert.equal(preview.progress, 0.25);

    const partial = formatLodStatusDescriptor(LOD_STAGE_PARTIAL, {
      level: '',
      resolution: Number.POSITIVE_INFINITY,
      failed: ['', '  ', 'L2', 'L2'],
    });
    assert.equal(partial.detail, 'L2 failed to load, showing loaded levels');
    assert.equal(partial.tooltip, 'L2 failed to load; showing the levels already loaded');

    const prior = formatLodStatusDescriptor(LOD_STAGE_INSTANT_PRIOR, null as unknown as object);
    assert.equal(prior.label, 'Loading');
    assert.equal(prior.progress, 0.08);
    assert.equal(prior.resolution, 0);
  });

  test('rejects boolean resolution and progress instead of coercing to 1', () => {
    const fullBool = formatLodStatusDescriptor(LOD_STAGE_FULL_256, { resolution: true as unknown as number });
    assert.equal(fullBool.resolution, 0);
    assert.equal(fullBool.label, 'Loaded');
    assert.equal(fullBool.detail, 'Loaded');

    const previewBool = formatLodStatusDescriptor(LOD_STAGE_PREVIEW_64, {
      resolution: false as unknown as number,
      progress: true as unknown as number,
    });
    assert.equal(previewBool.resolution, 0);
    assert.equal(previewBool.progress, 0.25);
    assert.equal(previewBool.label, 'Refining');

    const priorBool = formatLodStatusDescriptor(LOD_STAGE_INSTANT_PRIOR, {
      progress: true as unknown as number,
    });
    assert.equal(priorBool.progress, 0.08);
    assert.equal(priorBool.label, 'Loading');
  });
});

describe('progressive LOD: lodProgressState', () => {
  const it = (level: string, real: boolean, extra: Partial<{ failed: boolean; own: boolean; n: number }> = {}) => ({
    level,
    n: 256,
    real,
    failed: false,
    own: true,
    ...extra,
  });

  test('nothing real yet: placeholder stage; stars alone do not count as the field', () => {
    assert.equal(lodProgressState([it('L0', false)], 0.2).stage, LOD_STAGE_INSTANT_PRIOR);
    assert.equal(lodProgressState([it('L0', false), it('S0', true, { own: false })], 0.2).stage, LOD_STAGE_INSTANT_PRIOR);
  });

  test('L0 bound, L1 loading: refining at the real size of L0', () => {
    const s = lodProgressState([it('L0', true), it('L1', false)], 0.5);
    assert.equal(s.stage, LOD_STAGE_PREVIEW_64);
    assert.deepEqual([s.opts.level, s.opts.resolution, s.opts.pending], ['L0', 256, ['L1']]);
  });

  test('a failed level gives a partial state, never the complete state', () => {
    const s = lodProgressState([it('L0', true), it('L1', false, { failed: true }), it('S0', true, { own: false })]);
    assert.equal(s.stage, LOD_STAGE_PARTIAL);
    assert.deepEqual(s.opts.failed, ['L1']);
  });

  test('all levels bound: complete, reporting the finest level whatever the plan order', () => {
    const s = lodProgressState([it('L2', true, { n: 128 }), it('L0', true), it('L1', true)]);
    assert.equal(s.stage, LOD_STAGE_FULL_256);
    assert.deepEqual([s.opts.level, s.opts.resolution], ['L2', 128]);
  });

  test('nothing bound and nothing loading: null, so the caller reports the error', () => {
    assert.equal(lodProgressState([it('L0', false, { failed: true })]), null);
  });

  test('handles empty/malformed arrays, invalid LOD indices, numeric sorting, and clamped progress/resolution', () => {
    assert.equal(lodProgressState(null as unknown as []), null);
    assert.equal(lodProgressState([]), null);
    assert.equal(lodProgressState([null, undefined] as unknown as []), null);

    const sorted = lodProgressState(
      [it('bad', true, { n: 32 }), it('L-1', true, { n: 16 }), it('L0', true, { n: 64 }), it('L2', true, { n: 128 }), it('L10', true, { n: 256 }), it('L' + '9'.repeat(400), true, { n: 8 })],
      Number.NaN,
    );
    assert.equal(sorted.stage, LOD_STAGE_FULL_256);
    assert.deepEqual([sorted.opts.level, sorted.opts.resolution], ['L10', 256]);

    const badOnly = lodProgressState([it('bad', true, { n: -12 }), it('L1', false)], 5);
    assert.equal(badOnly.stage, LOD_STAGE_PREVIEW_64);
    assert.equal(badOnly.opts.resolution, 0);
    assert.equal(badOnly.opts.progress, 1);

    const negProg = lodProgressState([it('L0', false)], -2);
    assert.equal(negProg.stage, LOD_STAGE_INSTANT_PRIOR);
    assert.equal(negProg.opts.progress, 0);

    const boolN = lodProgressState([{ level: 'L0', n: true as unknown as number, real: true, own: true }], true as unknown as number);
    assert.equal(boolN.stage, LOD_STAGE_FULL_256);
    assert.equal(boolN.opts.resolution, 0);

    const boolProg = lodProgressState([{ level: 'L0', n: 64, real: false, own: true }], true as unknown as number);
    assert.equal(boolProg.stage, LOD_STAGE_INSTANT_PRIOR);
    assert.equal(boolProg.opts.progress, 0);
  });
});

describe('progressive LOD: viewer3d download queue (createLodQueue)', () => {
  test('first-frame keys start at once with priority 0 even past par; background keys wait for a free slot', async () => {
    const { q, tx } = makeQueue(1);
    q.setPlan(['gas|T|L0', 'gas|nH|L0', 'gas|T|L1'], ['gas|T|L0', 'gas|nH|L0']);
    assert.deepEqual(tx.calls, ['gas|T|L0@0', 'gas|nH|L0@0']);
    tx.finish('gas|T|L0');
    await tick();
    assert.deepEqual(tx.calls, ['gas|T|L0@0', 'gas|nH|L0@0']);
    tx.finish('gas|nH|L0');
    await tick();
    assert.deepEqual(tx.calls, ['gas|T|L0@0', 'gas|nH|L0@0', 'gas|T|L1@1']);
  });

  test('a field swap during an in-flight fetch cancels the old waiter and never restarts the old key', async () => {
    const { q, tx } = makeQueue(3);
    q.setPlan(['gas|nH|L0'], ['gas|nH|L0']);
    const waitA = q.wait('gas|nH|L0');
    q.setPlan(['gas|T|L0'], ['gas|T|L0']);
    await assert.rejects(waitA, isCancelled);
    tx.finish('gas|nH|L0'); // the old fetch lands late
    await tick();
    assert.deepEqual(tx.calls, ['gas|nH|L0@0', 'gas|T|L0@0']);
    const waitB = q.wait('gas|T|L0');
    tx.finish('gas|T|L0');
    await waitB;
  });

  test('rapid re-plans start only the final plan and never fetch a pending key twice', async () => {
    const { q, tx } = makeQueue(1);
    for (const L of ['L0', 'L1', 'L2', 'L1', 'L0']) q.setPlan([`gas|nH|${L}`], [`gas|nH|${L}`]);
    q.setPlan(['gas|nH|L0', 'gas|nH|L1'], ['gas|nH|L0']);
    const started = tx.calls.map((c) => c.split('@')[0]);
    assert.equal(new Set(started).size, started.length, `duplicate fetch: ${tx.calls}`);
    assert.deepEqual(started, ['gas|nH|L0', 'gas|nH|L1', 'gas|nH|L2']);
    tx.finish('gas|nH|L2');
    await tick();
    assert.equal(tx.calls.length, 3, 'a key the newer plan dropped is not refetched');
  });

  test('an aborted fetch is not a failure and is not retried', async () => {
    const { q, tx, timers, failures } = makeQueue(3);
    q.setPlan(['gas|nH|L0', 'gas|nH|L1'], ['gas|nH|L0']);
    tx.fail('gas|nH|L1', cancelled());
    await tick();
    assert.equal(q.failed.size, 0);
    assert.deepEqual(failures, []);
    assert.equal(timers.length, 0);
  });

  test('A -> B -> A while the aborted A fetch is still in flight: no duplicate, then A is fetched again and resolves', async () => {
    const { q, tx } = makeQueue(3);
    const A = 'gas|nH|L0';
    const B = 'gas|T|L0';
    q.setPlan([A], [A]);
    q.setPlan([B], [B]);
    q.setPlan([A], [A]); // back to A before its aborted fetch has rejected
    assert.deepEqual(tx.calls, [`${A}@0`, `${B}@0`], 'the still-pending A fetch is not started twice');
    const firstWait = q.wait(A);
    tx.fail(A, cancelled()); // the old signal was aborted by the B switch
    await assert.rejects(firstWait, isCancelled);
    await tick();
    assert.deepEqual(tx.calls, [`${A}@0`, `${B}@0`, `${A}@0`], 'A is fetched again with the current signal');
    const secondWait = q.wait(A); // viewer3d's ensure() loop waits again after a cancelled wait
    tx.finish(A);
    await secondWait;
  });

  test('a failed background level is retried twice with growing delay; a first-frame level is not', async () => {
    const { q, tx, timers, failures } = makeQueue(3);
    q.setPlan(['gas|nH|L0', 'gas|nH|L1'], ['gas|nH|L0']);
    const w0 = q.wait('gas|nH|L0');
    tx.fail('gas|nH|L0', new Error('HTTP 404'));
    tx.fail('gas|nH|L1', new Error('HTTP 503'));
    await assert.rejects(w0, /404/);
    await tick();
    assert.deepEqual(failures.sort(), ['gas|nH|L0', 'gas|nH|L1']);
    assert.deepEqual(timers.map((t) => t.ms), [3000]);
    timers.shift()!.fn();
    assert.equal(tx.calls.filter((c) => c.startsWith('gas|nH|L1')).length, 2);
    tx.fail('gas|nH|L1', new Error('HTTP 503'));
    await tick();
    assert.deepEqual(timers.map((t) => t.ms), [6000]);
    timers.shift()!.fn();
    tx.fail('gas|nH|L1', new Error('HTTP 503'));
    await tick();
    assert.equal(timers.length, 0, 'no third retry');
    assert.equal(tx.calls.filter((c) => c.startsWith('gas|nH|L0')).length, 1);
  });

  test('clamps par and delays, sanitizes empty/duplicate plans, and handles timer cancellation on setPlan', async () => {
    const tx = fakeTextures();
    const scheduled: Array<{ id: number; fn: () => void; ms: number }> = [];
    const cleared: number[] = [];
    let nextId = 0;
    const q = createLodQueue({
      par: 0,
      retryDelayMs: -100,
      cooldownMs: '   ',
      isReady: tx.isReady,
      isPending: tx.isPending,
      fetch: tx.fetch,
      setTimer: (fn: () => void, ms: number) => {
        const id = nextId++; // includes id 0 to confirm falsy timer ids are still tracked and cleared
        scheduled.push({ id, fn, ms });
        return id;
      },
      clearTimer: (id: number) => cleared.push(id),
    });

    q.setPlan(['', '   ', null, 'gas|nH|L1', 'gas|nH|L1', 'gas|nH|L2'], ['missing']);
    assert.deepEqual(q.plan, ['gas|nH|L1', 'gas|nH|L2']);
    assert.deepEqual(tx.calls, ['gas|nH|L1@1'], 'invalid par=0 clamps to 1');

    tx.fail('gas|nH|L1', new Error('HTTP 503'));
    await tick();
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].id, 0);
    assert.equal(scheduled[0].ms, 3000, 'negative retryDelayMs falls back to 3000ms');

    // Switching plan clears pending retry timer and prevents stale timer callback from retrying.
    q.setPlan(['gas|T|L0'], ['gas|T|L0']);
    assert.deepEqual(cleared, [0]);
    scheduled[0].fn();
    assert.equal(tx.calls.filter((c) => c.startsWith('gas|nH|L1')).length, 1);

    // Non-array plan clears everything safely.
    q.setPlan(null as unknown as string[]);
    assert.deepEqual(q.plan, []);
  });

  test('ignores stale late settlements, catches synchronous fetch throws, and clears timers when stopped', async () => {
    let stopped = false;
    const loaded: string[] = [];
    const failed: string[] = [];
    const cleared: number[] = [];
    const scheduled: Array<{ id: number; fn: () => void }> = [];
    let nextId = 1;
    const inflight = new Map<string, Deferred>();
    const q = createLodQueue({
      par: Number.NaN,
      retryDelayMs: 0,
      isReady: () => false,
      isPending: (k: string) => inflight.has(k),
      isStopped: () => stopped,
      fetch: (k: string) => {
        if (k === 'boom') throw new Error('sync boom');
        const d = deferred();
        inflight.set(k, d);
        return d.promise.finally(() => {
          if (inflight.get(k) === d) inflight.delete(k);
        });
      },
      onLoaded: (k: string) => loaded.push(k),
      onFailed: (k: string) => failed.push(k),
      setTimer: (fn: () => void) => {
        const id = nextId++;
        scheduled.push({ id, fn });
        return id;
      },
      clearTimer: (id: number) => cleared.push(id),
    });

    q.setPlan(['boom'], []);
    await tick();
    assert.deepEqual(failed, ['boom']);
    assert.equal(q.active, 0, 'synchronous throw must not leak active count');
    assert.equal(scheduled.length, 1);

    q.setPlan(['old'], ['old']);
    const waitOld = q.wait('old');
    q.setPlan(['new'], ['new']);
    await assert.rejects(waitOld, isCancelled);
    inflight.get('old')!.resolve();
    await tick();
    assert.deepEqual(loaded, [], 'removed key must not trigger onLoaded');

    // Stopping cancels pending waiters and clears scheduled timers.
    const waitNew = q.wait('new');
    stopped = true;
    await assert.rejects(q.wait('after-stop'), isCancelled);
    inflight.get('new')!.resolve();
    await assert.rejects(waitNew, isCancelled);
    assert.deepEqual(loaded, []);
    assert.ok(cleared.length >= 1);
  });

  test('ignores boolean par and guards stale retry timers via planEpoch even when clearTimer is omitted', async () => {
    const tx = fakeTextures();
    const timers: Array<() => void> = [];
    const q = createLodQueue({
      par: true as unknown as number,
      isReady: tx.isReady,
      isPending: tx.isPending,
      fetch: tx.fetch,
      setTimer: (fn: () => void) => timers.push(fn),
    });

    q.setPlan(['gas|nH|L1', 'gas|nH|L2'], []);
    assert.deepEqual(tx.calls, ['gas|nH|L1@1'], 'boolean par must fall back to 1 instead of coercing to 1 without validation');

    tx.fail('gas|nH|L1', new Error('HTTP 503'));
    await tick();
    assert.equal(timers.length, 1);

    // Re-plan to advance planEpoch; since clearTimer was omitted, firing the stale timer must be a no-op.
    q.setPlan(['gas|T|L1'], []);
    timers[0]();
    assert.equal(tx.calls.filter((c) => c === 'gas|nH|L1@1').length, 1);
  });
});

describe('progressive LOD: viewer3d wiring', () => {
  const src = readFileSync(resolve(REPO_ROOT, 'portals/cgm/js/viewer3d.js'), 'utf8');

  test('no synthetic manifest: a missing manifest is reported as missing 3D data', () => {
    assert.ok(!src.includes('offline_prior'));
    assert.ok(!src.includes('offlinePriorOnly'));
    assert.ok(!src.includes('HaloSight Offline Preview'));
    assert.ok(src.includes('3D data not available'));
  });

  test('the placeholder is dropped on success and unbound on failure, never shown as the field', () => {
    assert.ok((src.match(/dropPriors\(\)/g) || []).length >= 2);
    assert.ok(!src.includes('Showing coarse preview'));
    // on failure the field shown before comes back with its own range, colour map, legend and level plan
    assert.ok(src.includes('bindAll(); syncTfInputs(); applyTf();'));
    // only a placeholder-backed field is reverted; a failure while a real field is shown leaves it alone
    assert.ok(src.includes('if (fakeShown) {'));
    assert.ok(src.includes('} else bindAll();'));
    // whatever field survives a failure is re-planned, so the queue stops fetching the failed field's levels
    assert.ok(src.includes('if (species) ensure().catch(() => {});'));
    // without a placeholder (velocity, emission) the HUD never shows the placeholder text over the real field still shown
    assert.ok(src.includes('if (seededPrior) updateLodHud(LOD_STAGE_INSTANT_PRIOR'));
    assert.ok(src.includes('function hideLodHud()'));
  });

  test('the queue and HUD state come from the tested helpers', () => {
    assert.ok(src.includes('createLodQueue({'));
    assert.ok(src.includes('lodProgressState('));
    assert.ok(!/nCube < 128 \? nCube : 64/.test(src));
  });

  test('the HUD is not a live region and keeps the single data-tooltip system', () => {
    const hud = src.match(/<div class="v3d-lod-hud"[^>]*>/)![0];
    assert.ok(!hud.includes('aria-live') && !hud.includes('role="status"'));
    assert.ok(hud.includes('data-tooltip=') && !hud.includes(' title='));
  });
});
