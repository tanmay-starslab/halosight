import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { computeVolumeProjection2D } from '../../lib/volume2dProjection';
import { disposeVolume2DProjection, projectVolume2DOffThread } from '../volume2dProjectionClient';
import type { Projection2DArgs, Projection2DRequest } from '../volume2dProjectionProtocol';

const n = 8;
const cube = new Float32Array(n * n * n).map((_, i) => ((i * 37) % 101) / 100);
const args = (): Projection2DArgs => [cube, n, n, n, 'xy', 'column', 3.125, [-12, -6], null, {}];

/** Stand-in for a module Worker: records posts, lets the test answer or fail them. */
class FakeWorker {
  static all: FakeWorker[] = [];
  posted: Projection2DRequest[] = [];
  transfers: Transferable[][] = [];
  held = new Map<number, Projection2DArgs[0]>();
  terminated = false;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { preventDefault?: () => void }) => void) | null = null;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(msg: Projection2DRequest, transfer: Transferable[] = []) {
    this.posted.push(msg);
    this.transfers.push(transfer);
  }
  terminate() {
    this.terminated = true;
  }
  /** Answer the last job like the real worker: resolve cube refs against what this worker holds. */
  answer() {
    const { id, cube: c, weight, args: a } = this.posted[this.posted.length - 1];
    const get = (r: { key: number; data?: Projection2DArgs[0] }) => {
      if (r.data) this.held.set(r.key, r.data);
      const d = this.held.get(r.key);
      assert.ok(d, `cube ${r.key} sent by key but never sent to this worker`);
      return d;
    };
    const full = [...a] as Projection2DArgs;
    full[0] = get(c);
    full[8] = weight ? get(weight) : null;
    this.onmessage?.({ data: { id, ok: true, result: computeVolumeProjection2D(...full) } });
  }
}

const g = globalThis as { Worker?: unknown };

afterEach(() => {
  disposeVolume2DProjection();
  delete g.Worker;
  FakeWorker.all = [];
});

describe('2D Maps projection off the main thread', () => {
  it('without Worker (tests, blocked workers) computes the same map inline', async () => {
    const res = await projectVolume2DOffThread(args());
    assert.deepEqual(Array.from(res.values), Array.from(computeVolumeProjection2D(...args()).values));
  });

  it('sends the cube once as a transferred copy, then by key only', async () => {
    g.Worker = FakeWorker;
    const first = projectVolume2DOffThread(args());
    const w = FakeWorker.all[0];
    const sent = w.posted[0].cube.data as Float32Array;
    assert.notEqual(sent, cube); // a copy: the caller's cached cube is not neutered by the transfer
    assert.deepEqual(Array.from(sent), Array.from(cube));
    assert.deepEqual(w.transfers[0], [sent.buffer]);
    w.answer();
    const res = await first;
    assert.deepEqual(Array.from(res.values), Array.from(computeVolumeProjection2D(...args()).values));
    assert.equal(cube.length, n ** 3);

    // Axis change on the same cube, then density-weighted with the cube as its own weight: keys only.
    const xz = args();
    xz[4] = 'xz';
    const second = projectVolume2DOffThread(xz);
    assert.equal(w.posted[1].cube.data, undefined);
    w.answer();
    assert.deepEqual(Array.from((await second).values), Array.from(computeVolumeProjection2D(...xz).values));
    const dw = args();
    dw[5] = 'density_weighted';
    dw[8] = cube;
    const third = projectVolume2DOffThread(dw);
    assert.equal(w.posted[2].cube.data, undefined);
    assert.equal(w.posted[2].weight?.data, undefined);
    w.answer();
    assert.deepEqual(Array.from((await third).values), Array.from(computeVolumeProjection2D(...dw).values));
  });

  it('a fresh worker after a cancel gets the cube again', async () => {
    g.Worker = FakeWorker;
    const first = projectVolume2DOffThread(args());
    FakeWorker.all[0].answer();
    await first;
    const second = projectVolume2DOffThread(args());
    FakeWorker.all[0].answer();
    await second;
    const third = projectVolume2DOffThread(args());
    const fourth = projectVolume2DOffThread(args()); // supersedes: worker 0 terminated
    await assert.rejects(third, (e: unknown) => (e as Error).name === 'AbortError');
    const w1 = FakeWorker.all[1];
    assert.ok(w1.posted[0].cube.data, 'new worker must receive the cube data');
    w1.answer();
    await fourth;
  });

  it('a newer job terminates the running one instead of queueing behind it', async () => {
    g.Worker = FakeWorker;
    const first = projectVolume2DOffThread(args());
    const second = projectVolume2DOffThread(args());
    await assert.rejects(first, (e: unknown) => (e as Error).name === 'AbortError');
    assert.equal(FakeWorker.all.length, 2);
    assert.ok(FakeWorker.all[1].posted[0].cube.data);
    assert.equal(FakeWorker.all[0].terminated, true);
    FakeWorker.all[1].answer();
    assert.equal((await second).height, n);
  });

  it('an abort terminates the worker and rejects', async () => {
    g.Worker = FakeWorker;
    const ctrl = new AbortController();
    const job = projectVolume2DOffThread(args(), ctrl.signal);
    ctrl.abort();
    await assert.rejects(job, (e: unknown) => (e as Error).name === 'AbortError');
    assert.equal(FakeWorker.all[0].terminated, true);
  });

  it('a worker that fails to load finishes the job inline', async () => {
    g.Worker = FakeWorker;
    const job = projectVolume2DOffThread(args());
    FakeWorker.all[0].onerror?.({});
    const res = await job;
    assert.deepEqual(Array.from(res.values), Array.from(computeVolumeProjection2D(...args()).values));
  });
});

describe('FitsWorkspace uses the worker for projections only', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/components/FitsWorkspace.ts'), 'utf8');
  const apply = src.match(/\n  private async applyVolumeCubeMap\([\s\S]*?\n  \}\n/)?.[0] ?? '';

  it('projections go through projectVolume2DOffThread, slices stay inline', () => {
    assert.match(apply, /projectVolume2DOffThread\(/);
    assert.match(apply, /computeVolumeSlice2D\(/);
    assert.doesNotMatch(src, /computeVolumeProjection2D\(/);
  });

  it('drops a stale result (newer request, other field/axis/mode/object, FITS loaded)', () => {
    for (const guard of [/gen !== this\.projGen/, /this\.loadedFits/, /snapNow\.field !== field/, /snapNow\.axis !== axis/, /this\.ytMode !== mode/, /activeObject\.id !== obj\.id/]) {
      assert.match(apply, guard);
    }
  });

  it('loading counts projections in flight, so a cancelled or superseded one cannot leave it stuck or clear it early', () => {
    assert.match(apply, /this\.projInFlight\+\+;/);
    assert.match(apply, /\} finally \{\s*this\.projInFlight--;\s*this\.syncLoading\(\);\s*\}/);
    assert.match(src, /this\.setLoading\(this\.fetching \|\| this\.projInFlight > 0\)/);
    assert.doesNotMatch(src, /this\.setLoading\(true\)/);
  });

  it('hosted cube maps never send the PV slit to the server demo snapshot', () => {
    assert.match(apply, /pvSource: 'none'/);
    assert.match(apply, /pvNoneReason: PV_NONE_HOSTED/);
    assert.doesNotMatch(apply, /demoScale/);
  });
});
