import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CosmicObject, SpectraControls } from '../../types';
import {
  batchFetchTngCutouts,
  castCompoundRay,
  castLocalSimulationSurvey,
  castSightlineRay,
  checkBackendHealth,
  checkForUpdates,
  clearClientDatasetCache,
  configureEmbeddedServer,
  exportSpectrumFile,
  fetchAzimuthalProfile,
  fetchCellAttribution,
  fetchCoalescedStatusJson,
  fetchColumnStats,
  fetchObsSurveys,
  fetchRadialProfiles,
  fetchSubhaloDossier,
  fetchSyntheticIfuInstruments,
  fetchTngCutout,
  fetchTngTree,
  invalidateStatusCaches,
  openNativeSnapshot,
  readApiErrorMessage,
  readJsonPayload,
  readLocalTextFile,
  runObsCrossmatch,
  sanitizeApiErrorText,
  scheduleManagedTimeout,
  searchTngSubhalos,
  setTngSessionApiKey,
  uploadObsSurvey,
  verifyTngApiKey,
} from '../client';
import { LiveRpcClient, LiveRpcError } from '../liveRpc';

const realFetch = globalThis.fetch;
const originalWindow = (globalThis as Record<string, unknown>).window;
const originalWebSocket = (globalThis as Record<string, unknown>).WebSocket;

afterEach(() => {
  globalThis.fetch = realFetch;
  configureEmbeddedServer('', '');
  setTngSessionApiKey('');
  invalidateStatusCaches();
  clearClientDatasetCache();
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
  if (originalWebSocket === undefined) {
    delete (globalThis as Record<string, unknown>).WebSocket;
  } else {
    (globalThis as Record<string, unknown>).WebSocket = originalWebSocket;
  }
});

interface FakeTimerState {
  scheduled: Map<number, { fn: () => void; delay: number; cleared: boolean }>;
  nextId: number;
  clearCalls: number[];
  fireAll: () => void;
  activeCount: () => number;
  installOnWindow: (extra?: Record<string, unknown>) => Record<string, unknown>;
}

function createFakeTimerWindow(): FakeTimerState {
  const scheduled = new Map<number, { fn: () => void; delay: number; cleared: boolean }>();
  const clearCalls: number[] = [];
  let nextId = 1;

  const state: FakeTimerState = {
    scheduled,
    nextId,
    clearCalls,
    fireAll() {
      for (const [, entry] of scheduled) {
        if (!entry.cleared) {
          entry.cleared = true;
          entry.fn();
        }
      }
    },
    activeCount() {
      let count = 0;
      for (const entry of scheduled.values()) {
        if (!entry.cleared) count += 1;
      }
      return count;
    },
    installOnWindow(extra: Record<string, unknown> = {}) {
      const mockWindow: Record<string, unknown> = {
        location: {
          href: 'http://localhost:5173/',
          protocol: 'http:',
          hostname: 'localhost',
          host: 'localhost:5173',
          origin: 'http://localhost:5173',
          pathname: '/',
          search: '',
          hash: '',
        },
        localStorage: {
          getItem: () => null,
          setItem: () => undefined,
          removeItem: () => undefined,
        },
        setTimeout: (fn: () => void, delay = 0) => {
          const id = nextId++;
          scheduled.set(id, { fn, delay, cleared: false });
          return id;
        },
        clearTimeout: (id: number) => {
          clearCalls.push(id);
          const entry = scheduled.get(id);
          if (entry) entry.cleared = true;
        },
        dispatchEvent: () => true,
        ...extra,
      };
      (globalThis as Record<string, unknown>).window = mockWindow;
      return mockWindow;
    },
  };
  return state;
}

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  sent: string[] = [];
  closed = false;
  onSend?: (raw: string) => void;

  constructor(public url: string) {
    MockWebSocket.instances.push(this);
  }

  addEventListener(type: string, cb: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  emit(type: string, ev: unknown = {}) {
    for (const cb of this.listeners.get(type) ?? []) cb(ev);
  }

  send(raw: string) {
    this.sent.push(raw);
    if (this.onSend) this.onSend(raw);
  }

  close() {
    this.closed = true;
    this.readyState = MockWebSocket.CLOSED;
  }
}

function makeStreamingResponse(
  chunks: string[],
  status: number,
  headers: Record<string, string> = {},
): { response: Response; cancelled: () => boolean } {
  const enc = new TextEncoder();
  let idx = 0;
  let wasCancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (idx < chunks.length) {
        controller.enqueue(enc.encode(chunks[idx++]));
      } else {
        controller.close();
      }
    },
    cancel() {
      wasCancelled = true;
    },
  });
  return {
    response: new Response(stream, { status, headers }),
    cancelled: () => wasCancelled,
  };
}

function makeSampleObject(id = 'native-resilience-test'): CosmicObject {
  return {
    id,
    name: 'Resilience Test',
    scale: 'CGM',
    suite: 'Local HDF5',
    redshift: 0,
    massLabel: '1e12 Msun',
    boxSize: 320,
    unit: 'kpc',
    cells: 1000,
  };
}

function makeSpectraControls(): SpectraControls {
  return {
    rUV: 20000,
    rEUV: 10000,
    rXray: 4000,
    snr: 20,
    velWindow: 400,
    showIntrinsic: true,
    showNoise: true,
    showVoigtFit: true,
    bandFilter: 'ALL',
  };
}

describe('Timeout & AbortController cleanup (zero leaked timers)', () => {
  it('scheduleManagedTimeout clears on the original host and is idempotent', () => {
    const timersA = createFakeTimerWindow();
    timersA.installOnWindow();
    const cancel = scheduleManagedTimeout(() => {}, -123);
    assert.equal(timersA.scheduled.size, 1);
    assert.equal(timersA.scheduled.get(1)?.delay, 0);

    // Swap window before cancelling; cleanup must still clear timer 1 on timersA
    const timersB = createFakeTimerWindow();
    timersB.installOnWindow();
    cancel();
    cancel();
    assert.deepEqual(timersA.clearCalls, [1]);
    assert.equal(timersA.activeCount(), 0);
    assert.equal(timersB.clearCalls.length, 0);

    const timersC = createFakeTimerWindow();
    timersC.installOnWindow();
    const cancelNaN = scheduleManagedTimeout(() => {}, Number.NaN);
    const cancelInf = scheduleManagedTimeout(() => {}, Number.POSITIVE_INFINITY);
    assert.equal(timersC.scheduled.get(1)?.delay, 0);
    assert.equal(timersC.scheduled.get(2)?.delay, 0);
    cancelNaN();
    cancelInf();
    assert.equal(timersC.activeCount(), 0);
  });

  it('checkForUpdates clears timeout on OK, 500, malformed 200, and timeout abort', async () => {
    const timers = createFakeTimerWindow();
    timers.installOnWindow();

    // 1. 200 OK
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ latest_version: '1.2.3', update_available: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const okRes = await checkForUpdates();
    assert.equal(okRes.latest_version, '1.2.3');
    assert.equal(timers.activeCount(), 0);

    // 2. 500 non-JSON
    globalThis.fetch = (async () =>
      new Response('boom', { status: 500, headers: { 'Content-Type': 'text/plain' } })) as typeof fetch;
    const errRes = await checkForUpdates();
    assert.equal(errRes.status, 'offline');
    assert.equal(timers.activeCount(), 0);

    // 3. 200 malformed JSON
    globalThis.fetch = (async () =>
      new Response('{"latest_version":', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const badJsonRes = await checkForUpdates();
    assert.equal(badJsonRes.status, 'offline');
    assert.equal(timers.activeCount(), 0);

    // 4. Timeout aborts fetch signal and clears timer
    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          reject(capturedSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
        });
      });
    }) as typeof fetch;
    const pending = checkForUpdates();
    assert.equal(timers.activeCount(), 1);
    timers.fireAll();
    const timedOut = await pending;
    assert.equal(timedOut.status, 'offline');
    assert.equal(capturedSignal?.aborted, true);
    assert.equal(timers.activeCount(), 0);
  });

  it('checkBackendHealth clears timeout on OK, null JSON, malformed JSON, 503, and timeout', async () => {
    const timers = createFakeTimerWindow();
    timers.installOnWindow();

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ cpu_cores: 8, ram_used_mb: 512, version: '0.9.4' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const ok = await checkBackendHealth();
    assert.deepEqual(ok, { status: 'ok', cores: 8, memory_mb: 512, version: '0.9.4' });
    assert.equal(timers.activeCount(), 0);

    for (const resp of [
      new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      new Response('{bad', { status: 200, headers: { 'Content-Type': 'application/json' } }),
      new Response('unavailable', { status: 503, headers: { 'Content-Type': 'text/plain' } }),
    ]) {
      globalThis.fetch = (async () => resp) as typeof fetch;
      assert.equal(await checkBackendHealth(), null);
      assert.equal(timers.activeCount(), 0);
    }

    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          reject(capturedSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
        });
      });
    }) as typeof fetch;
    const pending = checkBackendHealth();
    assert.equal(timers.activeCount(), 1);
    timers.fireAll();
    assert.equal(await pending, null);
    assert.equal(capturedSignal?.aborted, true);
    assert.equal(timers.activeCount(), 0);
  });

  it('LiveRpcClient clears call timers on reply, RPC error, send throw, disconnect, and timeout', async () => {
    MockWebSocket.instances = [];
    const timers = createFakeTimerWindow();
    timers.installOnWindow();
    (globalThis as Record<string, unknown>).WebSocket = MockWebSocket;
    configureEmbeddedServer('http://127.0.0.1:51900', 'desktop-tok-abcdef12');

    const client = new LiveRpcClient();
    client.connect('desktop-tok-abcdef12');
    const sock = MockWebSocket.instances[0];
    sock.readyState = MockWebSocket.OPEN;
    sock.emit('open');

    // 1. Reply clears timer
    const p1 = client.call<{ ok: boolean }>('get_state', {}, 2500);
    const id1 = (JSON.parse(sock.sent[sock.sent.length - 1]) as { id: number }).id;
    assert.equal(timers.activeCount(), 1);
    sock.emit('message', { data: JSON.stringify({ jsonrpc: '2.0', id: id1, result: { ok: true } }) });
    assert.deepEqual(await p1, { ok: true });
    assert.equal(timers.activeCount(), 0);

    // 2. JSON-RPC error clears timer, redacts secrets (including nested data), and normalizes missing code
    const p2 = client.call('bad_method', {}, 2500);
    const id2 = (JSON.parse(sock.sent[sock.sent.length - 1]) as { id: number }).id;
    sock.emit('message', {
      data: JSON.stringify({
        jsonrpc: '2.0',
        id: id2,
        error: {
          message: 'auth failed desktop-tok-abcdef12 Bearer sk-secretkey99999999',
          data: {
            detail: 'token=live-leak-value',
            nested: ['desktop-tok-abcdef12', 'Bearer sk-secretkey99999999'],
            api_key: 'internal-key-echo',
          },
        },
      }),
    });
    await assert.rejects(p2, (err: unknown) => {
      assert.ok(err instanceof LiveRpcError);
      assert.equal(err.code, -32603);
      assert.equal(err.message.includes('desktop-tok-abcdef12'), false);
      assert.equal(err.message.includes('sk-secretkey99999999'), false);
      const serializedData = JSON.stringify(err.data);
      assert.equal(serializedData.includes('live-leak-value'), false);
      assert.equal(serializedData.includes('desktop-tok-abcdef12'), false);
      assert.equal(serializedData.includes('sk-secretkey99999999'), false);
      assert.equal(serializedData.includes('internal-key-echo'), false);
      return true;
    });
    assert.equal(timers.activeCount(), 0);

    // 2b. Malformed truthy msg.error frames (array / string) must reject instead of resolving
    for (const malformedError of [['bad'], 'boom']) {
      const pMalformed = client.call('malformed_err', {}, 2500);
      const idMalformed = (JSON.parse(sock.sent[sock.sent.length - 1]) as { id: number }).id;
      sock.emit('message', {
        data: JSON.stringify({
          jsonrpc: '2.0',
          id: idMalformed,
          error: malformedError,
        }),
      });
      await assert.rejects(pMalformed, (err: unknown) => {
        assert.ok(err instanceof LiveRpcError);
        assert.equal(err.code, -32603);
        assert.equal(err.message, 'JSON-RPC error');
        return true;
      });
      assert.equal(timers.activeCount(), 0);
    }

    // 3. Synchronous send() failure clears timer
    sock.onSend = () => {
      throw new Error('socket buffer full');
    };
    await assert.rejects(client.call('boom', {}, 2500), /socket buffer full/);
    assert.equal(timers.activeCount(), 0);
    sock.onSend = undefined;

    // 4. Timeout rejects, normalizes NaN timeout to 10000ms, and ignores late reply
    const pTimeout = client.call('slow_method', {}, Number.NaN);
    const idTimeout = (JSON.parse(sock.sent[sock.sent.length - 1]) as { id: number }).id;
    const latestTimer = Array.from(timers.scheduled.values()).pop()!;
    assert.equal(latestTimer.delay, 10000);
    timers.fireAll();
    await assert.rejects(pTimeout, /JSON-RPC timeout after 10000ms \(slow_method\)/);
    assert.equal(timers.activeCount(), 0);
    // Late response must be ignored cleanly
    sock.emit('message', {
      data: JSON.stringify({ jsonrpc: '2.0', id: idTimeout, result: { late: true } }),
    });

    // 5. disconnect() clears all pending call timers and rejects callers
    const pDisc = client.call('pending_disconnect', {}, 5000);
    assert.equal(timers.activeCount(), 1);
    client.disconnect();
    await assert.rejects(pDisc, /LiveRpcClient disconnected/);
    assert.equal(timers.activeCount(), 0);
  });

  it('LiveRpcClient ignores stale socket close after reconnect and clears pending reconnect timer', async () => {
    MockWebSocket.instances = [];
    const timers = createFakeTimerWindow();
    timers.installOnWindow();
    (globalThis as Record<string, unknown>).WebSocket = MockWebSocket;
    configureEmbeddedServer('http://127.0.0.1:51901', 'tok-stale-check');

    const client = new LiveRpcClient();
    client.connect('tok-stale-check');
    const sock1 = MockWebSocket.instances[0];
    // Close sock1 before open -> schedules reconnect timer
    sock1.emit('close');
    assert.equal(timers.activeCount(), 1);

    // Manual reconnect cancels the pending reconnect timer immediately
    client.connect('tok-stale-check');
    assert.equal(timers.activeCount(), 0);
    const sock2 = MockWebSocket.instances[1];
    sock2.readyState = MockWebSocket.OPEN;
    sock2.emit('open');

    const activeCall = client.call<{ alive: boolean }>('get_state', {}, 5000);
    const activeId = (JSON.parse(sock2.sent[sock2.sent.length - 1]) as { id: number }).id;

    // Late close/message events on sock1 must NOT disrupt sock2
    sock1.emit('close');
    assert.equal(client.isConnected(), true);
    assert.equal(timers.activeCount(), 1);
    sock2.emit('message', {
      data: JSON.stringify({ jsonrpc: '2.0', id: activeId, result: { alive: true } }),
    });
    assert.deepEqual(await activeCall, { alive: true });
    assert.equal(timers.activeCount(), 0);
    client.disconnect();
  });
});

describe('Caller AbortSignal propagation and isolation', () => {
  it('propagates caller aborts across API helpers without falling back', async () => {
    globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(init.signal.reason ?? new DOMException('Aborted', 'AbortError'));
          return;
        }
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        });
      })) as typeof fetch;

    const assertAbort = async (run: (signal: AbortSignal) => Promise<unknown>) => {
      const ac = new AbortController();
      const promise = run(ac.signal);
      ac.abort(new DOMException('Caller cancelled', 'AbortError'));
      await assert.rejects(
        promise,
        (err: unknown) => err instanceof Error && err.name === 'AbortError',
      );
    };

    await assertAbort((signal) => fetchSubhaloDossier(42, signal));
    await assertAbort((signal) => fetchSyntheticIfuInstruments(signal));
    await assertAbort((signal) =>
      fetchAzimuthalProfile({ az_deg: [0, 45], log_n: [13, 14], threshold: 13, signal }),
    );
    await assertAbort((signal) => fetchRadialProfiles({ n_bins: 12 }, signal));
    await assertAbort((signal) =>
      fetchCoalescedStatusJson('/api/test-abort', { signal }),
    );
  });

  it('isolates per-caller AbortSignal on shared hosted sightline binary and components fetches', async () => {
    const uniqueId = `cgm-bin-iso-${Date.now()}`;
    const obj: CosmicObject = {
      ...makeSampleObject(uniqueId),
      baseUrl: 'https://huggingface.co/datasets/tanmay-starslab/test-iso/',
    };

    let resolveBin!: (res: Response) => void;
    let resolveComps!: (res: Response) => void;
    let binFetches = 0;
    let compFetches = 0;

    globalThis.fetch = ((input: unknown) => {
      const url = decodeURIComponent(String(input));
      if (url.includes('/catalog.json')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ions: ['HI'],
              entries: [{ id: 's0', b_kpc: 20, azimuth_deg: 10, inclination_deg: 45, v_sys: 0 }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/s/s0.bin')) {
        binFetches += 1;
        return new Promise<Response>((resolve) => {
          resolveBin = resolve;
        });
      }
      if (url.includes('/components.json')) {
        compFetches += 1;
        return new Promise<Response>((resolve) => {
          resolveComps = resolve;
        });
      }
      return Promise.resolve(new Response('', { status: 404 }));
    }) as typeof fetch;

    const acA = new AbortController();
    const castA = castSightlineRay({
      engineMode: 'hf-cloud',
      object: obj,
      ray: { impactB: 0.2, azimuthDeg: 10, inclinationDeg: 45 },
      controls: makeSpectraControls(),
      signal: acA.signal,
    });
    const castB = castSightlineRay({
      engineMode: 'hf-cloud',
      object: obj,
      ray: { impactB: 0.2, azimuthDeg: 10, inclinationDeg: 45 },
      controls: makeSpectraControls(),
    });

    // Wait until catalog.json resolves and both shared bin + components requests start
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(binFetches, 1);
    assert.equal(compFetches, 1);

    // Aborting Caller A must NOT reject Caller B
    acA.abort(new DOMException('Caller A cancelled', 'AbortError'));
    await assert.rejects(
      castA,
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );

    // Build a valid minimal TNGS v2 binary with 1 line ("HI", 2 samples)
    const buf = new ArrayBuffer(16 + 40 + 4);
    const dv = new DataView(buf);
    'TNGS'.split('').forEach((ch, i) => dv.setUint8(i, ch.charCodeAt(0)));
    dv.setUint8(4, 2);
    dv.setUint8(5, 1);
    dv.setFloat64(8, 0, true);
    dv.setUint8(16, 'H'.charCodeAt(0));
    dv.setUint8(17, 'I'.charCodeAt(0));
    dv.setUint32(24, 2, true);
    dv.setFloat64(32, -100, true);
    dv.setFloat64(40, 200, true);
    dv.setFloat64(48, 1215.67, true);
    dv.setUint16(56, 32768, true);
    dv.setUint16(58, 65535, true);

    resolveBin(new Response(buf, { status: 200 }));
    resolveComps(
      new Response(JSON.stringify({ entries: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const resultB = await castB;
    assert.equal(resultB.source, 'hf-cloud');
    assert.equal(resultB.spectra.length, 1);
  });
});

describe('Non-JSON / empty / truncated error body parsing & zero secret leakage', () => {
  it('handles empty, plain-text, HTML, XML, binary, malformed JSON, nested JSON, and >16 KiB truncated bodies', async () => {
    assert.equal(await readApiErrorMessage(new Response('', { status: 404 })), 'HTTP 404');
    assert.equal(
      await readApiErrorMessage(new Response('', { status: 500, statusText: 'Internal Server Error' })),
      'HTTP 500 Internal Server Error',
    );
    assert.equal(
      await readApiErrorMessage(
        new Response('database unavailable', {
          status: 500,
          headers: { 'Content-Type': 'text/plain' },
        }),
      ),
      'HTTP 500: database unavailable',
    );
    assert.equal(
      await readApiErrorMessage(
        new Response('<html><body><h1>502 Bad Gateway</h1>secret-stuff</body></html>', {
          status: 502,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
      ),
      'HTTP 502',
    );
    assert.equal(
      await readApiErrorMessage(
        new Response('<?xml version="1.0"?><error>secret</error>', {
          status: 502,
          headers: { 'Content-Type': 'application/xml' },
        }),
      ),
      'HTTP 502',
    );
    assert.equal(
      await readApiErrorMessage(
        new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 500,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      ),
      'HTTP 500',
    );
    assert.equal(
      await readApiErrorMessage(
        new Response('{"error":"truncated', {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
      'HTTP 500 (invalid JSON error response)',
    );
    assert.equal(
      await readApiErrorMessage(
        new Response('null', { status: 404, headers: { 'Content-Type': 'application/json' } }),
      ),
      'HTTP 404',
    );
    assert.equal(
      await readApiErrorMessage(
        new Response(JSON.stringify({ error: { message: 'nested failure' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
        { includeStatusPrefix: true },
      ),
      'HTTP 500: nested failure',
    );

    const { response: hugeJsonRes, cancelled } = makeStreamingResponse(
      ['{"error":"', 'a'.repeat(10_000), 'b'.repeat(10_000), '"}'],
      500,
      { 'Content-Type': 'application/json' },
    );
    assert.equal(await readApiErrorMessage(hugeJsonRes), 'HTTP 500 (truncated error response)');
    assert.equal(cancelled(), true, 'oversized error stream must be cancelled cleanly');

    const failingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('stream reset'));
      },
    });
    assert.equal(
      await readApiErrorMessage(
        new Response(failingStream, { status: 500, headers: { 'Content-Type': 'text/plain' } }),
      ),
      'HTTP 500',
    );

    assert.equal(
      await readApiErrorMessage(
        new Response('plain text fallback', {
          status: 404,
          headers: { 'Content-Type': 'text/plain' },
        }),
        { fallback: '', jsonOnly: true },
      ),
      '',
    );
  });

  it('redacts tokens, API keys, JWTs, headers, control chars, and bounds length', async () => {
    configureEmbeddedServer('http://127.0.0.1:51999', 'desktop-launch-secret-777');
    const syntheticJwtHeader = ['eyJ', 'hbGciOiJIUzI1NiJ9'].join('');
    const syntheticJwtPayload = ['eyJ', 'zdWIiOiIxMjM0NTY3ODkwIn0'].join('');
    const syntheticJwt = [syntheticJwtHeader, syntheticJwtPayload, 'sig123'].join('.');
    const raw =
      'Auth\r\n\tfailed for Bearer sk-proj1234567890, ' +
      'Authorization: "Basic dXNlcjpwYXNz", ' +
      `jwt=${syntheticJwt}, ` +
      'url=http://127.0.0.1:51999/api/x?live_token=livetok999&api_key=apikey888&token%3Durltok777, ' +
      'X-TNG-API-Key: tnghex1234567890abcdef, ' +
      'raw=desktop-launch-secret-777 ' +
      `enc=${encodeURIComponent('desktop-launch-secret-777')}`;
    const cleaned = sanitizeApiErrorText(raw, ['tnghex1234567890abcdef']);
    for (const leaked of [
      'sk-proj1234567890',
      'dXNlcjpwYXNz',
      syntheticJwtHeader,
      syntheticJwt,
      'livetok999',
      'apikey888',
      'urltok777',
      'tnghex1234567890abcdef',
      'desktop-launch-secret-777',
      '\r',
      '\n',
      '\t',
    ]) {
      assert.equal(cleaned.includes(leaked), false, `expected secret ${leaked} to be redacted in: ${cleaned}`);
    }

    const overlong = sanitizeApiErrorText('x'.repeat(500));
    assert.equal(overlong.length, 280);
    assert.ok(overlong.endsWith('...'));

    // TNG helpers must scrub explicit and session API keys if echoed by upstream errors
    const explicitKey = 'abcdef0123'.repeat(4);
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: `Rejected key ${explicitKey}` }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    for (const call of [
      () => verifyTngApiKey(explicitKey),
      () => searchTngSubhalos({ sim: 'TNG50-1', snap: 99 }, explicitKey),
      () => fetchTngCutout({ sim: 'TNG50-1', snap: 99, subhalo_id: 1 }, explicitKey),
      () => fetchTngTree({ sim: 'TNG50-1', snap: 99, subhalo_id: 1 }, explicitKey),
      () => batchFetchTngCutouts({ sim: 'TNG50-1', snap: 99, subhalo_ids: [1] }, explicitKey),
    ]) {
      await assert.rejects(call, (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.equal(msg.includes(explicitKey), false);
        assert.match(msg, /\[redacted\]/);
        return true;
      });
    }
  });

  it('surfaces honest errors across public client.ts and coreClient.ts methods on non-JSON and malformed JSON bodies', async () => {
    // exportSpectrumFile: HTML 502 and plain-text secret 500
    globalThis.fetch = (async () =>
      new Response('<html><body>502</body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;
    await assert.rejects(
      exportSpectrumFile({
        format: 'ascii',
        object: 'obj',
        ion: 'HI',
        lambda_rest_a: 1215.67,
        redshift: 0,
        resolving_power: 20000,
        snr: 20,
        vel_kms: [0],
        flux: [1],
      }),
      /Spectrum export failed: HTTP 502/,
    );

    // fetchColumnStats: empty 404 keeps column-stats HTTP 404
    globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch;
    await assert.rejects(
      fetchColumnStats({ ion: 'OVI', thresholds: [13] }),
      /column-stats HTTP 404/,
    );

    // fetchObsSurveys: non-JSON 500
    globalThis.fetch = (async () =>
      new Response('service down', { status: 500, headers: { 'Content-Type': 'text/plain' } })) as typeof fetch;
    await assert.rejects(fetchObsSurveys(true), /HTTP 500: service down/);

    // uploadObsSurvey: malformed JSON error & missing survey payload on 200
    globalThis.fetch = (async () =>
      new Response('{bad json', { status: 400, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    await assert.rejects(
      uploadObsSurvey({ name: 'test', csv_text: 'x,y\n1,2' }),
      /HTTP 400 \(invalid JSON error response\)/,
    );
    globalThis.fetch = (async () =>
      new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    await assert.rejects(
      uploadObsSurvey({ name: 'test', csv_text: 'x,y\n1,2' }),
      /Malformed survey upload response/,
    );

    // runObsCrossmatch: HTML 500
    globalThis.fetch = (async () =>
      new Response('<html>500</html>', { status: 500, headers: { 'Content-Type': 'text/html' } })) as typeof fetch;
    await assert.rejects(
      runObsCrossmatch({ survey_id: 's1', sim_x: [1], sim_y: [1] }),
      /^Error: HTTP 500$|^HTTP 500$/,
    );

    // fetchSyntheticIfuInstruments: malformed JSON 200 & missing array
    globalThis.fetch = (async () =>
      new Response('{"instruments":[', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    await assert.rejects(fetchSyntheticIfuInstruments(), /Malformed JSON response \(HTTP 200\)/);
    globalThis.fetch = (async () =>
      new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    await assert.rejects(fetchSyntheticIfuInstruments(), /Malformed synthetic IFU instruments response/);

    // readLocalTextFile: empty 404
    globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch;
    await assert.rejects(readLocalTextFile('/tmp/missing.csv'), /^Error: HTTP 404$|^HTTP 404$/);

    // openNativeSnapshot: malformed JSON 500, malformed JSON 200, network error with token
    globalThis.fetch = (async () =>
      new Response('{"error":"oops', {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    await assert.rejects(openNativeSnapshot('/tmp/a.hdf5'), /HTTP 500 \(invalid JSON error response\)/);
    globalThis.fetch = (async () =>
      new Response('<html>login</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })) as typeof fetch;
    await assert.rejects(openNativeSnapshot('/tmp/a.hdf5'), /Expected JSON but received HTML \(HTTP 200\)/);
    globalThis.fetch = (async () => {
      throw new TypeError('failed http://127.0.0.1:8790/api?token=secret-net-123');
    }) as typeof fetch;
    await assert.rejects(openNativeSnapshot('/tmp/a.hdf5'), (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.equal(msg.includes('secret-net-123'), false);
      assert.match(msg, /cgs-server not reachable/);
      return true;
    });

    // castLocalSimulationSurvey: plain-text 500
    globalThis.fetch = (async () =>
      new Response('worker crashed', { status: 500, headers: { 'Content-Type': 'text/plain' } })) as typeof fetch;
    await assert.rejects(castLocalSimulationSurvey({}), /HTTP 500: worker crashed/);

    // castCompoundRay: empty 500 preserves custom fallback; malformed JSON 500 annotates honestly
    globalThis.fetch = (async () => new Response('', { status: 500 })) as typeof fetch;
    await assert.rejects(castCompoundRay({ z_start: 0.5 }), /Compound raycast failed \(500\)/);
    globalThis.fetch = (async () =>
      new Response('{"error":"', { status: 500, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    await assert.rejects(
      castCompoundRay({ z_start: 0.5 }),
      /Compound raycast failed \(500\) \(invalid JSON error response\)/,
    );

    // fetchCellAttribution: HTML 500 and malformed JSON 200
    const attrParams = {
      engineMode: 'rust-local' as const,
      object: makeSampleObject(),
      ray: { impactB: 0.2, azimuthDeg: 0, inclinationDeg: 45 },
      controls: makeSpectraControls(),
      ion: 'OVI',
      vLoKms: -30,
      vHiKms: 30,
    };
    globalThis.fetch = (async () =>
      new Response('<html>500</html>', { status: 500, headers: { 'Content-Type': 'text/html' } })) as typeof fetch;
    await assert.rejects(fetchCellAttribution(attrParams), /^Error: HTTP 500$|^HTTP 500$/);
    globalThis.fetch = (async () =>
      new Response('secret-snippet', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    await assert.rejects(fetchCellAttribution(attrParams), (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.equal(msg.includes('secret-snippet'), false);
      assert.equal(msg, 'Malformed JSON response (HTTP 200)');
      return true;
    });

    // fetchCoalescedStatusJson: malformed JSON 200 and non-JSON 500
    globalThis.fetch = (async () =>
      new Response('bad gateway', { status: 502, headers: { 'Content-Type': 'text/plain' } })) as typeof fetch;
    await assert.rejects(
      fetchCoalescedStatusJson('/api/resilience-502', { refresh: true }),
      /HTTP 502: bad gateway/,
    );

    // readJsonPayload: empty 200, HTML 200, null 200
    await assert.rejects(
      readJsonPayload(new Response('', { status: 200 })),
      /Empty JSON response body \(HTTP 200\)/,
    );
    await assert.rejects(
      readJsonPayload(new Response('<html>ok</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })),
      /Expected JSON but received HTML \(HTTP 200\)/,
    );
    await assert.rejects(
      readJsonPayload(new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } })),
      /Unexpected empty JSON payload \(HTTP 200\)/,
    );

    // Offline fallback helpers handle malformed/null JSON 200 gracefully
    globalThis.fetch = (async () =>
      new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    const az = await fetchAzimuthalProfile({
      az_deg: [0, 30, 80],
      log_n: [14, 13.5, 12.5],
      threshold: 13,
    });
    assert.equal(az.total_rays, 3);
    // Radial profiles have no local version: a bad reply is an error.
    await assert.rejects(fetchRadialProfiles({ n_bins: 10 }), /Malformed radial profile/);
  });
});
