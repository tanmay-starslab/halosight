import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  API_BASE,
  configureEmbeddedServer,
  getApiBase,
  getDesktopAuthToken,
  initDesktopBackend,
  toServerAssetUrl,
} from '../client';
import { resolveLiveWsUrl } from '../liveRpc';

const originalWindow = (globalThis as Record<string, unknown>).window;

afterEach(() => {
  configureEmbeddedServer('', '');
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
});

describe('Tauri desktop dynamic port & token discovery', () => {
  it('initDesktopBackend discovers ephemeral port/token via get_embedded_server_config and updates live API_BASE + WS URL', async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get('Authorization') });
      return new Response('{}', { status: 200 });
    };

    (globalThis as Record<string, unknown>).window = {
      location: {
        href: 'tauri://localhost/',
        protocol: 'tauri:',
        hostname: 'localhost',
        host: 'localhost',
        origin: 'tauri://localhost',
        search: '',
      },
      localStorage: { getItem: () => null },
      fetch: mockFetch,
      __TAURI__: {
        core: {
          invoke: async (cmd: string) => {
            assert.equal(cmd, 'get_embedded_server_config');
            return {
              port: 49152,
              base_url: 'http://127.0.0.1:49152',
              token: 'deadbeefcafebabe',
            };
          },
        },
      },
    };

    const cfg = await initDesktopBackend();
    assert.ok(cfg);
    assert.equal(cfg.port, 49152);
    assert.equal(API_BASE, 'http://127.0.0.1:49152');
    assert.equal(getApiBase(), 'http://127.0.0.1:49152');
    assert.equal(getDesktopAuthToken(), 'deadbeefcafebabe');

    // WebSocket URL uses discovered port and per-launch token
    assert.equal(resolveLiveWsUrl(), 'ws://127.0.0.1:49152/ws/live?token=deadbeefcafebabe');

    // Portal/asset URLs include token for embedded server auth, preserve hash fragments, and stay idempotent
    assert.equal(
      toServerAssetUrl('/portals/unified3d/index.html'),
      'http://127.0.0.1:49152/portals/unified3d/index.html?token=deadbeefcafebabe',
    );
    assert.equal(
      toServerAssetUrl('/portals/unified3d/index.html#scene=2'),
      'http://127.0.0.1:49152/portals/unified3d/index.html?token=deadbeefcafebabe#scene=2',
    );
    assert.equal(
      toServerAssetUrl(toServerAssetUrl('/portals/unified3d/index.html?mode=demo#scene=2')),
      'http://127.0.0.1:49152/portals/unified3d/index.html?mode=demo&token=deadbeefcafebabe#scene=2',
    );

    // Fetch interceptor attaches Bearer token ONLY to embedded server requests, never third-party hosts
    const winFetch = (globalThis as unknown as { window: { fetch: typeof fetch } }).window.fetch;
    await winFetch(`${API_BASE}/api/health`);
    await winFetch('https://huggingface.co/datasets/example');

    assert.equal(calls.length, 2);
    assert.equal(calls[0].auth, 'Bearer deadbeefcafebabe');
    assert.equal(calls[1].auth, null);
  });
});
