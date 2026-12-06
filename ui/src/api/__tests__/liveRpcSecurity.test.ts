import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { LiveRpcClient, resolveLiveWsUrl } from '../liveRpc';
import { configureEmbeddedServer } from '../client';
import { store } from '../../state/store';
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
  });
});
