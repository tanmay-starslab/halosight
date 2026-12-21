import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  BINARY_ACCEPT,
  BINARY_MIME,
  decodeBinaryPayload,
  isNumericArray,
  readPayload,
} from '../api/binaryPayload';
import {
  KeyedAbortController,
  coreAbortRegistry,
  createDebouncedAbortableTask,
  createInFlightTracker,
  createLinkedAbort,
  inFlightTracker,
  isAbortError,
} from '../api/requestScheduler';

const MAGIC = 'CGSBIN01';
const encoder = new TextEncoder();

function buildFrame(
  headJson: string,
  dataBytes: Uint8Array = new Uint8Array(0),
  opts?: { magic?: string; headLenOverride?: number },
): ArrayBuffer {
  const magicBytes = encoder.encode(opts?.magic ?? MAGIC);
  const headBytes = encoder.encode(headJson);
  const out = new Uint8Array(magicBytes.length + 4 + headBytes.length + dataBytes.length);
  out.set(magicBytes, 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, opts?.headLenOverride ?? headBytes.length, true);
  out.set(headBytes, 12);
  out.set(dataBytes, 12 + headBytes.length);
  return out.buffer;
}

function encodeF32(values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setFloat32(i * 4, v, true));
  return out;
}

function encodeF64(values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 8);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setFloat64(i * 8, v, true));
  return out;
}

function padToAlign8(headJson: string): string {
  const len = encoder.encode(headJson).length;
  const pad = (8 - ((12 + len) % 8)) % 8;
  return headJson + ' '.repeat(pad);
}

describe('binaryPayload hardening', () => {
  it('preserves exported MIME/Accept constants and isNumericArray contract', () => {
    assert.equal(BINARY_MIME, 'application/x-cgs-bin');
    assert.equal(BINARY_ACCEPT, 'application/x-cgs-bin, application/json;q=0.9');

    assert.equal(isNumericArray([1, 2, 3]), true);
    assert.equal(isNumericArray(new Float32Array(2)), true);
    assert.equal(isNumericArray(new Float64Array(2)), true);
    assert.equal(isNumericArray(new Uint8Array(2)), true);
    assert.equal(isNumericArray(new DataView(new ArrayBuffer(8))), false);
    if (typeof BigInt64Array === 'function') {
      assert.equal(isNumericArray(new BigInt64Array(2)), false);
    }
    if (typeof BigUint64Array === 'function') {
      assert.equal(isNumericArray(new BigUint64Array(2)), false);
    }
    assert.equal(isNumericArray(null), false);
    assert.equal(isNumericArray('123'), false);
    assert.equal(isNumericArray({ length: 2 }), false);
  });

  it('rejects non-ArrayBuffer, detached, short, wrong-magic, empty-header, and invalid UTF-8 inputs', () => {
    assert.throws(() => decodeBinaryPayload(null as unknown as ArrayBuffer), /Not a CGSBIN01 payload/);
    assert.throws(
      () => decodeBinaryPayload(new Uint8Array(16) as unknown as ArrayBuffer),
      /Not a CGSBIN01 payload/,
    );
    assert.throws(() => decodeBinaryPayload(new ArrayBuffer(0)), /Not a CGSBIN01 payload/);
    assert.throws(() => decodeBinaryPayload(new ArrayBuffer(11)), /Not a CGSBIN01 payload/);
    assert.throws(() => decodeBinaryPayload(buildFrame('{}', new Uint8Array(0), { magic: 'CGSBIN02' })), /Not a CGSBIN01 payload/);
    assert.throws(() => decodeBinaryPayload(buildFrame('')), /header is empty/);
    assert.throws(
      () => decodeBinaryPayload(buildFrame('{}', new Uint8Array(0), { headLenOverride: 0xffffffff })),
      /overruns/,
    );
    assert.throws(
      () => decodeBinaryPayload(buildFrame('{"a":1}', new Uint8Array(0), { headLenOverride: 8 })),
      /overruns/,
    );

    const badUtf8 = new Uint8Array(12 + 4);
    badUtf8.set(encoder.encode(MAGIC), 0);
    new DataView(badUtf8.buffer).setUint32(8, 4, true);
    badUtf8.set([0xff, 0xfe, 0x80, 0x81], 12);
    assert.throws(() => decodeBinaryPayload(badUtf8.buffer), TypeError);

    const badJson = buildFrame('{not-json');
    assert.throws(() => decodeBinaryPayload(badJson), SyntaxError);

    const proto = ArrayBuffer.prototype as { transfer?: () => ArrayBuffer };
    if (typeof proto.transfer === 'function') {
      const original = buildFrame('{"ok":true}');
      (original as unknown as { transfer: () => ArrayBuffer }).transfer();
      assert.throws(() => decodeBinaryPayload(original), /detached/);
    }
  });

  it('decodes valid aligned zero-copy and unaligned copy-fallback blocks including empty and -0 entries', () => {
    const f32Data = encodeF32([1.5, -0, Number.NaN, 3.25]);
    const alignedHead = padToAlign8('{"a":{"$cgsbin":["f32",0,4]},"empty":{"$cgsbin":["f64",16,0]}}');
    const alignedBuf = buildFrame(alignedHead, f32Data);
    const aligned = decodeBinaryPayload(alignedBuf) as { a: Float32Array; empty: Float64Array };
    assert.ok(aligned.a instanceof Float32Array);
    assert.equal(aligned.a.buffer, alignedBuf);
    assert.equal(aligned.a[0], 1.5);
    assert.ok(Object.is(aligned.a[1], -0));
    assert.ok(Number.isNaN(aligned.a[2]));
    assert.equal(aligned.a[3], 3.25);
    assert.ok(aligned.empty instanceof Float64Array);
    assert.equal(aligned.empty.length, 0);

    // Unaligned offset (1-byte padding prefix before f64 values) exercises copy fallback.
    const f64Raw = encodeF64([Math.PI, -Math.E]);
    const paddedData = new Uint8Array(1 + f64Raw.length);
    paddedData.set(f64Raw, 1);
    const unalignedBuf = buildFrame('{"b":{"$cgsbin":["f64",1,2]}}', paddedData);
    const unaligned = decodeBinaryPayload(unalignedBuf) as { b: Float64Array };
    assert.ok(unaligned.b instanceof Float64Array);
    assert.notEqual(unaligned.b.buffer, unalignedBuf);
    assert.equal(unaligned.b[0], Math.PI);
    assert.equal(unaligned.b[1], -Math.E);

    // Primitive root JSON header still decodes verbatim.
    assert.equal(decodeBinaryPayload(buildFrame('42')), 42);
    assert.equal(decodeBinaryPayload(buildFrame('null')), null);
  });

  it('rejects negative, unsafe, overflowing, and out-of-bounds block descriptors while leaving non-block stubs intact', () => {
    const data = encodeF32([1, 2, 3, 4]);
    const badRefs = [
      '{"x":{"$cgsbin":["f32",-4,2]}}',
      '{"x":{"$cgsbin":["f32",0,-1]}}',
      '{"x":{"$cgsbin":["f32",20,1]}}',
      '{"x":{"$cgsbin":["f32",8,3]}}',
      '{"x":{"$cgsbin":["f64",0,3]}}',
      '{"x":{"$cgsbin":["f64",0,9007199254740991]}}',
      '{"x":{"$cgsbin":["f32",9007199254740992,1]}}',
      '{"x":{"$cgsbin":["f64",0,1e20]}}',
      '{"x":{"$cgsbin":["f64",1e20,1]}}',
    ];
    for (const head of badRefs) {
      assert.throws(() => decodeBinaryPayload(buildFrame(head, data)), /overruns/, head);
    }

    // Non-matching dtype, tuple length, or non-integer values remain plain objects.
    const passthrough = decodeBinaryPayload(
      buildFrame(
        '{"u":{"$cgsbin":["u8",0,4]},"short":{"$cgsbin":["f32",0]},"frac":{"$cgsbin":["f32",0.5,2]}}',
        data,
      ),
    ) as Record<string, unknown>;
    assert.deepEqual(passthrough.u, { $cgsbin: ['u8', 0, 4] });
    assert.deepEqual(passthrough.short, { $cgsbin: ['f32', 0] });
    assert.deepEqual(passthrough.frac, { $cgsbin: ['f32', 0.5, 2] });
  });

  it('blocks unaligned copy-amplification DoS and deep JSON nesting DoS', () => {
    // 1024-byte unaligned f64 block referenced 80 times => 81,920 bytes > 64 KiB floor.
    const payload = new Uint8Array(1 + 1024);
    const refs = Array.from({ length: 80 }, () => '{"$cgsbin":["f64",1,128]}').join(',');
    const ampBuf = buildFrame(`[${refs}]`, payload);
    assert.throws(() => decodeBinaryPayload(ampBuf), /copy limit/);

    const deepJson = `${'['.repeat(135)}0${']'.repeat(135)}`;
    assert.throws(() => decodeBinaryPayload(buildFrame(deepJson)), /maximum depth/);

    const okDepthJson = `${'['.repeat(100)}1${']'.repeat(100)}`;
    const parsed = decodeBinaryPayload(buildFrame(okDepthJson));
    assert.ok(Array.isArray(parsed));
  });

  it('does not pollute prototypes when header contains an own __proto__ key', () => {
    const f32Data = encodeF32([7, 8]);
    const head = padToAlign8('{"__proto__":{"polluted":true},"arr":{"$cgsbin":["f32",0,2]}}');
    const decoded = decodeBinaryPayload(buildFrame(head, f32Data)) as Record<string, unknown>;
    assert.equal(Object.getPrototypeOf(decoded), Object.prototype);
    assert.equal(({} as { polluted?: unknown }).polluted, undefined);
    const desc = Object.getOwnPropertyDescriptor(decoded, '__proto__');
    assert.deepEqual(desc?.value, { polluted: true });
    assert.equal((decoded.arr as Float32Array)[0], 7);
    assert.equal((decoded.arr as Float32Array)[1], 8);
  });

  it('readPayload handles case/params Content-Type, JSON fallback, and missing/non-string headers', async () => {
    const f32Data = encodeF32([2.5, 4.5]);
    const binBuf = buildFrame(padToAlign8('{"v":{"$cgsbin":["f32",0,2]}}'), f32Data);
    const fromBin = (await readPayload(
      new Response(binBuf, { headers: { 'Content-Type': 'Application/X-CGS-BIN; charset=binary' } }),
    )) as { v: Float32Array };
    assert.ok(fromBin.v instanceof Float32Array);
    assert.equal(fromBin.v[0], 2.5);

    const fromJson = (await readPayload(
      new Response('{"v":[2.5,4.5]}', { headers: { 'content-type': 'application/json' } }),
    )) as { v: number[] };
    assert.deepEqual(fromJson.v, [2.5, 4.5]);

    const fakeRes = {
      headers: { get: () => 123 as unknown as string },
      json: async () => ({ fallback: true }),
    } as unknown as Response;
    assert.deepEqual(await readPayload(fakeRes), { fallback: true });
  });
});

describe('requestScheduler hardening', () => {
  it('exports singleton instances and classifies AbortError accurately', () => {
    assert.ok(coreAbortRegistry instanceof KeyedAbortController);
    assert.equal(typeof inFlightTracker.begin, 'function');
    assert.equal(isAbortError(new DOMException('stop', 'AbortError')), true);
    assert.equal(isAbortError({ name: 'AbortError' }), true);
    assert.equal(isAbortError(new DOMException('timeout', 'TimeoutError')), false);
    assert.equal(isAbortError(null), false);
    assert.equal(isAbortError('AbortError'), false);
  });

  it('KeyedAbortController prevents reentrant next() orphan leaks and clears before abortAll()', () => {
    const registry = new KeyedAbortController();
    const first = registry.next('slot');
    const captured: { inner: AbortController | null; reentered: AbortController | null } = {
      inner: null,
      reentered: null,
    };
    first.signal.addEventListener(
      'abort',
      () => {
        captured.inner = registry.next('slot');
      },
      { once: true },
    );

    const outer = registry.next('slot');
    assert.ok(captured.inner);
    const inner = captured.inner;
    assert.equal(first.signal.aborted, true);
    assert.equal(outer.signal.aborted, true, 'outer superseded by inner reentrant next()');
    assert.equal(inner.signal.aborted, false);
    assert.equal(registry.isCurrent('slot', inner), true);
    assert.equal(registry.isCurrent('slot', outer), false);
    assert.equal(registry.activeSize, 1);

    // Calling release with a stale controller does not remove the active controller.
    registry.release('slot', outer);
    assert.equal(registry.activeSize, 1);

    // Reentrant registration during abortAll() must survive the clear.
    inner.signal.addEventListener(
      'abort',
      () => {
        captured.reentered = registry.next('fresh-after-clear');
      },
      { once: true },
    );
    registry.abortAll();
    assert.ok(captured.reentered);
    const reentered = captured.reentered;
    assert.equal(inner.signal.aborted, true);
    assert.equal(reentered.signal.aborted, false);
    assert.equal(registry.activeSize, 1);
    assert.equal(registry.isCurrent('fresh-after-clear', reentered), true);

    registry.abortAll();
    assert.equal(registry.activeSize, 0);

    // Throwing abort() implementations still let abortAll() finish all slots and next() clean up.
    const throwReg = new KeyedAbortController();
    const a = throwReg.next('a');
    const b = throwReg.next('b');
    const boom = new Error('abort failed');
    let bAborted = false;
    a.abort = () => {
      throw boom;
    };
    const origAbortB = b.abort.bind(b);
    b.abort = () => {
      bAborted = true;
      origAbortB();
    };
    assert.throws(() => throwReg.abortAll(), (err) => err === boom);
    assert.equal(bAborted, true);
    assert.equal(throwReg.activeSize, 0);

    const c = throwReg.next('c');
    c.abort = () => {
      throw boom;
    };
    assert.throws(() => throwReg.next('c'), (err) => err === boom);
    assert.equal(throwReg.activeSize, 0);
  });

  it('createLinkedAbort handles unkeyed, already-aborted, superseding, and listener cleanup paths', () => {
    const registry = new KeyedAbortController();
    const ext = new AbortController();

    // Unkeyed returns external signal directly with no-op cleanup.
    const unkeyed = createLinkedAbort(registry, undefined, ext.signal);
    assert.equal(unkeyed.signal, ext.signal);
    unkeyed.cleanup();
    assert.equal(registry.activeSize, 0);

    // Already-aborted external signal propagates reason and leaves no leaked registry slot.
    const abortedExt = new AbortController();
    const reason = new Error('pre-aborted');
    abortedExt.abort(reason);
    const preAborted = createLinkedAbort(registry, 'k-pre', abortedExt.signal);
    assert.equal(preAborted.signal?.aborted, true);
    assert.equal(preAborted.signal?.reason, reason);
    assert.equal(registry.activeSize, 0);
    preAborted.cleanup();

    // Track addEventListener / removeEventListener counts to verify zero listener leaks on supersede.
    let activeListeners = 0;
    const fakeExternal = {
      aborted: false,
      reason: undefined as unknown,
      addEventListener(_type: string, _fn: EventListenerOrEventListenerObject) {
        activeListeners++;
      },
      removeEventListener(_type: string, _fn: EventListenerOrEventListenerObject) {
        activeListeners = Math.max(0, activeListeners - 1);
      },
    } as unknown as AbortSignal;

    const linked1 = createLinkedAbort(registry, 'k-sup', fakeExternal);
    assert.equal(activeListeners, 1);
    const linked2 = createLinkedAbort(registry, 'k-sup', fakeExternal);
    assert.equal(linked1.signal?.aborted, true);
    assert.equal(activeListeners, 1, 'superseded linked1 listener must detach immediately');
    assert.equal(registry.abort('k-sup'), true);
    assert.equal(linked2.signal?.aborted, true);
    assert.equal(activeListeners, 0, 'aborted linked2 listener must detach immediately');
    assert.equal(registry.activeSize, 0);
    linked1.cleanup();
    linked2.cleanup();

    // External abort releases registry slot immediately and preserves reason.
    const liveExt = new AbortController();
    const linked3 = createLinkedAbort(registry, 'k-ext', liveExt.signal);
    assert.equal(registry.activeSize, 1);
    const extReason = new Error('unmounted');
    liveExt.abort(extReason);
    assert.equal(linked3.signal?.aborted, true);
    assert.equal(linked3.signal?.reason, extReason);
    assert.equal(registry.activeSize, 0);
    linked3.cleanup();

    // Reentrant abort inside next() does not attach dangling external listeners.
    const reReg = new KeyedAbortController();
    const first = reReg.next('k-re');
    first.signal.addEventListener(
      'abort',
      () => {
        reReg.next('k-re');
      },
      { once: true },
    );
    const reLinked = createLinkedAbort(reReg, 'k-re', fakeExternal);
    assert.equal(reLinked.signal?.aborted, true);
    assert.equal(activeListeners, 0);
    reReg.abortAll();
  });

  it('createDebouncedAbortableTask handles NaN/negative/huge delays, rejections, and reentrant cancel()', async () => {
    // NaN and negative delays normalize to 0 (synchronous dispatch).
    const syncCalls: number[] = [];
    const immediateTask = createDebouncedAbortableTask(
      (_signal, v: number) => {
        syncCalls.push(v);
      },
      { delayMs: Number.NaN },
    );
    immediateTask.trigger(1);
    assert.deepEqual(syncCalls, [1]);
    assert.equal(immediateTask.isPending(), false);

    // Huge/Infinite delays do not fire immediately or overflow timer bounds.
    let hugeFired = false;
    const hugeTask = createDebouncedAbortableTask(
      () => {
        hugeFired = true;
      },
      { delayMs: Number.POSITIVE_INFINITY },
    );
    hugeTask.trigger();
    assert.equal(hugeTask.isPending(), true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(hugeFired, false);
    hugeTask.cancel();
    assert.equal(hugeTask.isPending(), false);

    // Async rejection and synchronous throw are isolated and clear pending state.
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      const failAsync = createDebouncedAbortableTask(
        async () => {
          throw new Error('async boom');
        },
        { delayMs: 0 },
      );
      failAsync.trigger();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(failAsync.isPending(), false);
      assert.equal(unhandled.length, 0);

      const failSync = createDebouncedAbortableTask(
        () => {
          throw new Error('sync boom');
        },
        { delayMs: 0 },
      );
      failSync.trigger();
      assert.equal(failSync.isPending(), false);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    // Reentrant cancel() from abort handler must prevent scheduling a zombie timer.
    const firedValues: number[] = [];
    let taskRef!: ReturnType<typeof createDebouncedAbortableTask<[number]>>;
    taskRef = createDebouncedAbortableTask(
      (signal, v: number) => {
        firedValues.push(v);
        if (v === 1) {
          return new Promise<void>((resolve) => {
            signal.addEventListener(
              'abort',
              () => {
                taskRef.cancel();
                resolve();
              },
              { once: true },
            );
          });
        }
        return undefined;
      },
      { delayMs: 15, abortOnTrigger: true },
    );
    taskRef.flush(1);
    assert.deepEqual(firedValues, [1]);
    assert.equal(taskRef.isPending(), true);
    // Trigger 2 aborts 1 -> abort listener calls cancel() -> must NOT schedule timer for 2.
    taskRef.trigger(2);
    assert.equal(taskRef.isPending(), false);
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.deepEqual(firedValues, [1]);

    // Flush 3 aborts 1 -> abort listener calls cancel() -> must NOT launch stale flush 3.
    taskRef.flush(1);
    assert.equal(taskRef.isPending(), true);
    taskRef.flush(3);
    assert.equal(taskRef.isPending(), false);
    assert.deepEqual(firedValues, [1, 1]);

    // abortOnTrigger: false keeps prior request alive until debounce timer fires.
    const seenSignals: AbortSignal[] = [];
    const keepTask = createDebouncedAbortableTask(
      (signal) => {
        seenSignals.push(signal);
        return new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 200);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
      },
      { delayMs: 25, abortOnTrigger: false },
    );
    keepTask.flush();
    assert.equal(seenSignals.length, 1);
    keepTask.trigger();
    assert.equal(seenSignals[0].aborted, false, 'prior request stays alive while debouncing');
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(seenSignals[0].aborted, true, 'prior request aborted once new request dispatches');
    assert.equal(seenSignals.length, 2);
    keepTask.cancel();
  });

  it('createInFlightTracker isolates throwing listeners, preserves latest key ordering, and supports clear()', () => {
    let clock = 100;
    const tracker = createInFlightTracker(() => clock++);
    const snapshots: number[] = [];

    const unsubBad = tracker.subscribe(() => {
      throw new Error('listener exploded');
    });
    const unsubGood = tracker.subscribe((snap) => snapshots.push(snap.activeCount));

    const doneA1 = tracker.begin({ key: 'a', label: 'A1', workspace: 'cgm' });
    const doneB = tracker.begin({ key: 'b', label: 'B', workspace: 'fits' });
    const doneA2 = tracker.begin({ key: 'a', label: 'A2', workspace: 'cgm' });

    assert.equal(tracker.getSnapshot().activeCount, 2);
    assert.equal(tracker.getSnapshot().primaryLabel, 'A2');
    assert.equal(tracker.getSnapshot().jobs[1].startedAtMs, 102);

    // Stale completion callback for replaced key 'a' must not clear A2.
    doneA1();
    assert.equal(tracker.getSnapshot().activeCount, 2);

    // Mutating returned snapshot array does not affect internal state.
    (tracker.getSnapshot().jobs as unknown[]).pop();
    assert.equal(tracker.getSnapshot().activeCount, 2);

    tracker.clear();
    assert.equal(tracker.getSnapshot().activeCount, 0);
    assert.equal(tracker.getSnapshot().primaryLabel, null);
    // Repeated clear() is a no-op with no extra notification.
    const countAfterClear = snapshots.length;
    tracker.clear();
    assert.equal(snapshots.length, countAfterClear);

    // Old callbacks safely no-op after clear().
    doneB();
    doneA2();
    assert.equal(snapshots.length, countAfterClear);
    assert.deepEqual(snapshots, [1, 2, 2, 0]);

    unsubBad();
    unsubGood();
  });
});
