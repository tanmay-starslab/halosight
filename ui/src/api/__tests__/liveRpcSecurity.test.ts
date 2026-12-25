import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { initLiveRpcSync, LiveRpcClient, liveRpcClient, resolveLiveWsUrl } from '../liveRpc';
import { configureEmbeddedServer, getDesktopBackendError, initDesktopBackend } from '../client';
import { takeRetiredPresetNote } from '../../data/catalog';
import { store } from '../../state/store';
import { workspaceRouter } from '../../state/workspaceRouter';
import { buildWorkflowShareUrl } from '../../state/workflowEngine';

const originalWindow = (globalThis as Record<string, unknown>).window;
const originalDocument = (globalThis as Record<string, unknown>).document;
const originalWebSocket = (globalThis as Record<string, unknown>).WebSocket;

afterEach(() => {
  configureEmbeddedServer('', '');
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
  if (originalDocument === undefined) {
    delete (globalThis as Record<string, unknown>).document;
  } else {
    (globalThis as Record<string, unknown>).document = originalDocument;
  }
  if (originalWebSocket === undefined) {
    delete (globalThis as Record<string, unknown>).WebSocket;
  } else {
    (globalThis as Record<string, unknown>).WebSocket = originalWebSocket;
  }
});

function installMockWindow(href: string): { replacedUrls: string[] } {
  const parsed = new URL(href);
  const replacedUrls: string[] = [];
  const mockWindow = {
    location: {
      href: parsed.toString(),
      protocol: parsed.protocol,
      host: parsed.host,
      origin: parsed.origin,
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
    },
    history: {
      replaceState(_state: unknown, _title: string, url?: string | URL | null) {
        if (typeof url === 'string') {
          replacedUrls.push(url);
          const next = new URL(url);
          mockWindow.location.href = next.toString();
          mockWindow.location.search = next.search;
          mockWindow.location.hash = next.hash;
        }
      },
    },
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    },
  };
  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).document = { title: 'HaloSight' };
  return { replacedUrls };
}

describe('live_token and OAuth code URL scrubbing', () => {
  it('resolveLiveWsUrl reads live_token and immediately scrubs it via history.replaceState', () => {
    const { replacedUrls } = installMockWindow(
      'https://halosight.local/app?mode=research&live_token=secret-token-123&foo=bar#scale=CGM',
    );

    const wsUrl = resolveLiveWsUrl();
    assert.equal(wsUrl, 'wss://halosight.local/ws/live?token=secret-token-123');
    assert.equal(replacedUrls.length, 1);
    const cleaned = new URL(replacedUrls[0]);
    assert.equal(cleaned.searchParams.has('live_token'), false);
    assert.equal(cleaned.searchParams.get('mode'), 'research');
    assert.equal(cleaned.searchParams.get('foo'), 'bar');
    assert.equal(cleaned.hash, '#scale=CGM');

    // Subsequent reconnect calls in the same window retain the scrubbed token in memory
    const reconnectWsUrl = resolveLiveWsUrl();
    assert.equal(reconnectWsUrl, 'wss://halosight.local/ws/live?token=secret-token-123');
    assert.equal(replacedUrls.length, 1);
  });

  it('store.getShareableUrl strips live_token and code query parameters', () => {
    installMockWindow(
      'https://halosight.local/app?live_token=tok-xyz&code=oauth-999&keep=yes',
    );

    const shareUrl = store.getShareableUrl();
    const parsed = new URL(shareUrl);
    assert.equal(parsed.searchParams.has('live_token'), false);
    assert.equal(parsed.searchParams.has('code'), false);
    assert.equal(parsed.searchParams.get('keep'), 'yes');
    assert.ok(parsed.searchParams.has('mode'));
  });

  it('buildWorkflowShareUrl strips live_token and code query parameters', () => {
    installMockWindow(
      'https://halosight.local/app?live_token=tok-xyz&code=oauth-999&mode=research',
    );

    const shareUrl = buildWorkflowShareUrl('precision-cosmology-triad', 2);
    const parsed = new URL(shareUrl);
    assert.equal(parsed.searchParams.has('live_token'), false);
    assert.equal(parsed.searchParams.has('code'), false);
    assert.equal(parsed.searchParams.get('workflow'), 'precision-cosmology-triad');
    assert.equal(parsed.searchParams.get('step'), '3');
    assert.equal(parsed.searchParams.get('mode'), 'research');
  });

  it('LiveRpcClient picks up rotated desktop token on reconnect instead of pinning stale token', () => {
    const scheduled: Array<() => void> = [];
    const openedUrls: string[] = [];
    const removedKeys: string[] = [];
    const dispatchedEvents: string[] = [];
    let currentTimerId = 1;

    const mockWindow = {
      location: {
        href: 'tauri://localhost/',
        protocol: 'tauri:',
        host: 'localhost',
        origin: 'tauri://localhost',
        pathname: '/',
        search: '',
        hash: '',
      },
      localStorage: {
        getItem: (k: string) => (k === 'cgs_live_token' ? 'stale-storage-tok' : null),
        setItem: () => undefined,
        removeItem: (k: string) => {
          removedKeys.push(k);
        },
      },
      setTimeout: (fn: () => void) => {
        scheduled.push(fn);
        return currentTimerId++;
      },
      clearTimeout: () => undefined,
      dispatchEvent: (ev: Event) => {
        dispatchedEvents.push(ev.type);
        return true;
      },
    };
    (globalThis as Record<string, unknown>).window = mockWindow;

    class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = MockWebSocket.CONNECTING;
      listeners = new Map<string, Array<(ev: unknown) => void>>();
      constructor(public url: string) {
        openedUrls.push(url);
      }
      addEventListener(type: string, cb: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(cb);
        this.listeners.set(type, list);
      }
      emit(type: string, ev: unknown = {}) {
        for (const cb of this.listeners.get(type) ?? []) cb(ev);
      }
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
      send() {}
    }

    const instances: MockWebSocket[] = [];
    class TrackedMockWebSocket extends MockWebSocket {
      constructor(url: string) {
        super(url);
        instances.push(this);
      }
    }
    (globalThis as Record<string, unknown>).WebSocket = TrackedMockWebSocket;

    configureEmbeddedServer('http://127.0.0.1:51877', 'tok-v1');
    const client = new LiveRpcClient();
    client.connect('tok-v1');
    assert.equal(openedUrls[0], 'ws://127.0.0.1:51877/ws/live?token=tok-v1');

    // Simulate desktop token rotation + 401 close before open
    configureEmbeddedServer('http://127.0.0.1:51877', 'tok-v2');
    instances[0].emit('close');
    assert.ok(removedKeys.includes('cgs_live_token'));
    assert.equal(scheduled.length, 1);

    // Reconnect attempt must use rotated tok-v2, not pinned tok-v1
    scheduled.shift()!();
    assert.equal(openedUrls[1], 'ws://127.0.0.1:51877/ws/live?token=tok-v2');

    // Repeated handshake failures must cap out and stop scheduling infinite retries
    for (let i = 1; i < 6; i++) {
      instances[instances.length - 1].emit('close');
      if (scheduled.length > 0) {
        scheduled.shift()!();
      }
    }
    assert.equal(scheduled.length, 0, 'reconnect loop must stop after consecutive handshake failures');
    assert.ok(dispatchedEvents.includes('cgs:live-auth-failed'));
    client.disconnect();

    // One that has worked keeps trying: the server may be restarting for longer than five attempts take.
    const lived = new LiveRpcClient();
    lived.connect('tok-v2');
    instances[instances.length - 1].emit('open');
    for (let i = 0; i < 12; i++) {
      instances[instances.length - 1].emit('close');
      assert.equal(scheduled.length, 1, `attempt ${i + 1}`);
      scheduled.shift()!();
    }
    lived.disconnect();
  });

  it('skips WebSocket connection and ws://localhost fallback when desktop backend startup fails', async () => {
    let wsOpened = 0;
    let reconnectsScheduled = 0;

    (globalThis as Record<string, unknown>).window = {
      location: {
        href: 'tauri://localhost/',
        protocol: 'tauri:',
        hostname: 'localhost',
        host: 'localhost',
        origin: 'tauri://localhost',
        pathname: '/',
        search: '',
        hash: '',
      },
      localStorage: { getItem: () => null },
      setTimeout: () => {
        reconnectsScheduled += 1;
        return 1;
      },
      clearTimeout: () => undefined,
      __TAURI__: {
        core: {
          invoke: async () => {
            throw new Error('failed to bind embedded server on 127.0.0.1:0');
          },
        },
      },
    };
    (globalThis as Record<string, unknown>).WebSocket = class {
      constructor() {
        wsOpened += 1;
      }
    };

    const cfg = await initDesktopBackend();
    assert.equal(cfg, null);
    assert.ok(getDesktopBackendError());
    assert.equal(resolveLiveWsUrl(), '');

    const client = new LiveRpcClient();
    client.connect();
    const stopSync = initLiveRpcSync();
    stopSync();
    assert.equal(wsOpened, 0, 'failed desktop backend must not open ws://localhost/ws/live');
    assert.equal(reconnectsScheduled, 0, 'failed desktop backend must not schedule WS reconnects');
  });

  it('suppresses sync_ui_state echo while applying server-pushed field updates', async () => {
    const sentPayloads: Array<Record<string, unknown>> = [];
    const windowEvents: string[] = [];
    let frameLoaded: (ev: unknown) => void = () => undefined;
    const prevState = store.get();
    const prevScale = prevState.activeScale;
    const prevObject = prevState.activeObject;
    const prevField = prevState.activeField;

    const mockWindow = {
      location: {
        href: 'tauri://localhost/',
        protocol: 'tauri:',
        host: 'localhost',
        origin: 'tauri://localhost',
        pathname: '/',
        search: '',
        hash: '',
      },
      localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
      setTimeout: () => 1,
      clearTimeout: () => undefined,
      dispatchEvent: (ev: Event) => {
        windowEvents.push(ev.type);
        return true;
      },
    };
    (globalThis as Record<string, unknown>).window = mockWindow;
    (globalThis as Record<string, unknown>).document = {
      querySelector: () => null,
      addEventListener: (type: string, cb: (ev: unknown) => void) => {
        if (type === 'load') frameLoaded = cb;
      },
      removeEventListener: () => undefined,
      documentElement: {
        classList: { add: () => undefined, remove: () => undefined },
        setAttribute: () => undefined,
        dataset: {},
      },
    };

    const sockets: Array<{
      readyState: number;
      emit: (type: string, ev?: unknown) => void;
    }> = [];
    class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = MockWebSocket.CONNECTING;
      listeners = new Map<string, Array<(ev: unknown) => void>>();
      constructor() {
        sockets.push(this);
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
        sentPayloads.push(JSON.parse(raw) as Record<string, unknown>);
      }
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
    }
    (globalThis as Record<string, unknown>).WebSocket = MockWebSocket;

    configureEmbeddedServer('http://127.0.0.1:51888', 'tok-echo');
    const stop = initLiveRpcSync('tok-echo');
    try {
      const sock = sockets[0];
      sock.readyState = MockWebSocket.OPEN;
      sock.emit('open');
      const origin = (sentPayloads[0].params as Record<string, unknown>).origin;
      const server = {
        halo: prevObject.id,
        projection: 'perspective',
        depth_bounds: { start_dist: 0, dist_max: 1 },
      };
      const push = (params: Record<string, unknown>) =>
        sock.emit('message', { data: JSON.stringify({ jsonrpc: '2.0', method: 'state_updated', params }) });
      const own = { ...server, sequence: 1, scale: prevScale, object_id: prevObject.id, field: prevField };
      push({ change: 'field', origin, state: own });
      // Clear initial handshake sync_ui_state push
      sentPayloads.length = 0;

      const remoteScale = prevScale === 'CGM' ? 'ICM' : 'CGM';
      const remoteField = prevField === 'T' ? 'Z' : 'T';
      sock.emit('message', {
        data: JSON.stringify({
          jsonrpc: '2.0',
          method: 'state_updated',
          params: {
            change: 'field',
            state: {
              sequence: 2,
              scale: remoteScale,
              halo: prevObject.id,
              object_id: prevObject.id,
              field: remoteField,
              projection: 'perspective',
              camera: {
                projection: 'perspective',
                fov: 45,
                azimuth: 0,
                elevation: 0,
                distance: 1,
                start_dist: 0,
                dist_max: 1,
              },
              depth_bounds: { start_dist: 0, dist_max: 1 },
              capabilities: {
                projection_bounds_supported: true,
                roi_bundle_supported: true,
                ions_supported: 0,
                auth_enabled: true,
                protocol: '2.0',
                engine: 'rust',
                version: '0.8.2',
              },
              connected_clients: 1,
            },
          },
        }),
      });

      assert.equal(store.get().activeScale, remoteScale);
      assert.equal(store.get().activeField, remoteField);
      assert.equal(sentPayloads.length, 0, 'server-pushed field update must not echo sync_ui_state');

      // Local user change still pushes sync_ui_state
      const localField = remoteField === 'T' ? 'nH' : 'T';
      store.patch({ activeField: localField });
      assert.equal(sentPayloads.length, 1);
      assert.equal(sentPayloads[0].method, 'sync_ui_state');
      assert.equal((sentPayloads[0].params as Record<string, unknown>).field, localField);

      // Someone else's change that the server took before ours must not undo ours, nor may our own older echo.
      push({ change: 'field', origin: 'other', state: { ...own, sequence: 3, field: remoteField } });
      assert.equal(store.get().activeField, localField);
      store.patch({ activeField: 'OVI' });
      push({ change: 'field', origin, state: { ...own, sequence: 4, field: localField } });
      assert.equal(store.get().activeField, 'OVI', 'an older echo of our own change is not applied');
      push({ change: 'field', origin, state: { ...own, sequence: 5, field: 'OVI' } });

      // A change from outside goes out on neither channel, and leaves the camera alone unless the projection changed.
      sentPayloads.length = 0;
      windowEvents.length = 0;
      let applyingBoth = false;
      const unsub = store.subscribe(() => {
        applyingBoth = workspaceRouter.isApplyingRemoteSync() && liveRpcClient.isApplyingRemoteState();
      });
      push({ change: 'field', origin: 'other', state: { ...own, sequence: 6, field: 'T' } });
      unsub();
      assert.equal(store.get().activeField, 'T');
      assert.equal(applyingBoth, true, 'the tab channel must know this change came from outside');
      assert.equal(sentPayloads.length, 0);
      assert.deepEqual(windowEvents, [], 'setting the same projection again would cancel a camera move');
      push({ change: 'field', origin: 'other', state: { ...own, sequence: 7, field: 'T', projection: 'ortho' } });
      assert.deepEqual(windowEvents, ['cgs:set-projection']);

      // And what the tab channel delivered is not sent to the server again.
      workspaceRouter.runWithRemoteSyncSuppression(() => store.patch({ activeField: 'nH' }));
      assert.equal(sentPayloads.length, 0);

      // Another tab shows its own galaxy. Notebooks drive the page used last, whichever that is.
      const mine = store.get().activeObject.id;
      const other = 'cgs-tab-2/cgs-tab-2a';
      const theirs = { ...own, sequence: 8, scale: remoteScale, object_id: 'cgm-elsewhere', field: 'OVI', projection: 'perspective' };
      windowEvents.length = 0;
      push({ change: 'field', origin: other, state: theirs });
      push({ change: 'field', state: { ...theirs, sequence: 9, field: 'Z' } });
      push({ change: 'camera', state: { ...theirs, sequence: 10, camera: { projection: 'ortho', fov: 20 } } });
      assert.equal(store.get().activeObject.id, mine);
      assert.equal(store.get().activeField, 'nH');
      assert.deepEqual(windowEvents, []);

      // A slab or projection change here never mixes with the other tab's galaxy.
      liveRpcClient.pushUiState({ start_dist: 0, dist_max: 1 });
      assert.equal((sentPayloads.pop()!.params as Record<string, unknown>).object_id, mine);

      // The user comes back to this window: it says so, with its own projection, and is driven again.
      liveRpcClient.windowFocused();
      assert.equal(sentPayloads.length, 1);
      const back = sentPayloads.pop()!.params as Record<string, unknown>;
      assert.equal(back.origin, origin);
      assert.equal(back.projection, 'ortho');
      assert.equal(back.object_id, mine);
      for (const sequence of [11, 12]) push({ change: 'field', origin, state: { ...own, sequence, field: 'nH', projection: 'ortho' } });
      liveRpcClient.windowFocused();
      assert.equal(sentPayloads.length, 0, 'once is enough');

      // Working in the 3D view, which is a frame, counts too.
      push({ change: 'field', origin: other, state: theirs });
      const frame = new EventTarget();
      frameLoaded({ target: { contentWindow: frame } });
      frame.dispatchEvent(new Event('focus'));
      assert.equal((sentPayloads.pop()?.params as Record<string, unknown> | undefined)?.origin, origin);
      push({ change: 'field', origin, state: { ...own, sequence: 12, field: 'nH', projection: 'ortho' } });
      takeRetiredPresetNote();
      const realNow = Date.now;
      Date.now = () => realNow() + 60_000;
      try {
        push({ change: 'field', state: { ...own, sequence: 12, field: 'Z', projection: 'ortho' } });
        assert.equal(store.get().activeField, 'Z');
        assert.equal(takeRetiredPresetNote(), 'A notebook or script is controlling this page');
        push({ change: 'field', state: { ...own, sequence: 13, field: 'nH', projection: 'ortho' } });
        assert.equal(takeRetiredPresetNote(), null, 'said once for a run of changes');
      } finally {
        Date.now = realNow;
      }

      // The page used last was closed: another one takes its place, unless a third has done so already.
      const left = (who: string) => liveRpcClient.pageLeft(who);
      const timers: Array<() => void> = [];
      mockWindow.setTimeout = ((fn: () => void) => timers.push(fn)) as never;
      push({ change: 'field', origin: other, state: theirs });
      left('cgs-tab-9/cgs-tab-9a');
      assert.equal(timers.length, 0, 'someone else leaving does not matter');
      left(other);
      push({ change: 'field', origin: 'cgs-tab-3/cgs-tab-3a', state: theirs });
      timers.shift()!();
      assert.equal(sentPayloads.length, 0);
      left('cgs-tab-3/cgs-tab-3a');
      timers.shift()!();
      assert.equal(sentPayloads.length, 1);
      push({ change: 'field', origin, state: { ...own, sequence: 14, field: 'nH' } });
      sentPayloads.length = 0;
      mockWindow.setTimeout = () => 1;

      // Opening a link whose galaxy is still being looked up: the stand-in on screen is nobody else's business.
      const standIn = store.isStandInShown;
      store.isStandInShown = () => true;
      try {
        sock.emit('open');
        store.patch({ activeField: 'OVI' });
        assert.equal(sentPayloads.length, 0, 'a stand-in must not move the other windows');
      } finally {
        store.isStandInShown = standIn;
      }

      // The server holds one local file: another client's file, or a restart, takes ours away.
      const lost: unknown[] = [];
      const { localFileLost } = store;
      const realFetch = globalThis.fetch;
      store.localFileLost = (by) => void lost.push(by ?? 'restart');
      store.patch({ nativeSnapshots: [{ ...prevObject, id: 'native-ours', name: 'fire', cells: 500 }] });
      try {
        push({ change: 'field', origin: 'other', state: { ...own, sequence: 8, object_id: 'native-theirs' } });
        push({ change: 'field', origin: other, state: { ...own, sequence: 8, object_id: 'native-theirs' } });
        assert.deepEqual(lost, ['native-theirs', 'native-theirs']);
        lost.pop();
        for (const active_snapshot of [
          { name: 'fire', num_cells: 500 },
          null,
          { name: 'demo-cgm (halo)' },
          { name: 'fire', num_cells: 9 },
          { name: 'other', num_cells: 500 },
        ]) {
          globalThis.fetch = (async () => Response.json({ active_snapshot })) as typeof fetch;
          push({ change: 'field', origin, state: own });
          sentPayloads.length = 0;
          sock.emit('open');
          assert.equal(sentPayloads.length, 0, 'nothing is announced before the file is checked');
          await new Promise((r) => setTimeout(r, 5));
        }
        assert.deepEqual(
          lost,
          ['native-theirs', 'restart', 'restart', 'native-other', 'native-other'],
          'a short break alone changes nothing, another file does',
        );
      } finally {
        store.localFileLost = localFileLost;
        globalThis.fetch = realFetch;
        store.patch({ nativeSnapshots: [] });
      }
    } finally {
      stop();
      liveRpcClient.disconnect();
      store.patch({ activeScale: prevScale, activeField: prevField });
      store.selectObject(prevObject);
    }
  });
});
