import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const CANDIDATE_PATHS = [
  resolve(process.cwd(), '../portals/shared/js/cgs-hf-cache.js'),
  resolve(process.cwd(), 'portals/shared/js/cgs-hf-cache.js'),
  resolve(__dirname, '../../../../portals/shared/js/cgs-hf-cache.js'),
];
const SCRIPT_PATH = CANDIDATE_PATHS.find((p) => existsSync(p)) ?? CANDIDATE_PATHS[0];
const SCRIPT_SOURCE = readFileSync(SCRIPT_PATH, 'utf8');

interface FetchCall {
  input: unknown;
  init: RequestInit | undefined;
}

interface XhrCall {
  method: string;
  url: string;
  headers: Record<string, string>;
}

function loadHookInSandbox(opts: {
  href?: string;
  origin?: string;
  search?: string;
  preferLocal?: string | null;
  presetToken?: string;
}) {
  const href = opts.href ?? 'http://127.0.0.1:8765/portals/cgm/index.html';
  const parsed = new URL(href);
  const origin = opts.origin ?? parsed.origin;
  const search = opts.search ?? parsed.search;

  const fetchCalls: FetchCall[] = [];
  const xhrCalls: XhrCall[] = [];
  let replacedUrl: string | null = null;

  const storage = new Map<string, string>();
  if (opts.preferLocal !== undefined && opts.preferLocal !== null) {
    storage.set('cgs.offline.preferLocalPacks', opts.preferLocal);
  }

  class MockXHR {
    private _method = '';
    private _url = '';
    private _headers: Record<string, string> = {};

    open(method: string, url: string) {
      this._method = method;
      this._url = url;
    }

    setRequestHeader(name: string, value: string) {
      this._headers[name] = value;
    }

    send() {
      xhrCalls.push({
        method: this._method,
        url: this._url,
        headers: { ...this._headers },
      });
    }
  }

  const sandboxWindow: Record<string, unknown> = {
    location: {
      href,
      origin,
      search,
    },
    history: {
      state: { idx: 0 },
      replaceState(_state: unknown, _title: string, url: string) {
        replacedUrl = url;
      },
    },
    fetch(input: unknown, init?: RequestInit) {
      fetchCalls.push({ input, init });
      return Promise.resolve({ ok: true });
    },
    XMLHttpRequest: MockXHR,
  };
  if (opts.presetToken) {
    sandboxWindow.__CGS_PORTAL_TOKEN__ = opts.presetToken;
  }

  const context = vm.createContext({
    window: sandboxWindow,
    self: sandboxWindow,
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
    },
    URL,
    URLSearchParams,
    Headers,
    Request,
    XMLHttpRequest: MockXHR,
  });

  vm.runInContext(SCRIPT_SOURCE, context);

  return {
    window: sandboxWindow,
    fetchCalls,
    xhrCalls,
    getReplacedUrl: () => replacedUrl,
    MockXHR,
  };
}

describe('portals/shared/js/cgs-hf-cache.js', () => {
  it('rewrites Hugging Face dataset URLs to /api/hf-cache with prefer_local=1 by default', async () => {
    const env = loadHookInSandbox({});
    const hfUrl =
      'https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main/catalog.json';

    await (env.window.fetch as typeof fetch)(hfUrl);

    assert.equal(env.fetchCalls.length, 1);
    assert.equal(
      env.fetchCalls[0].input,
      `http://127.0.0.1:8765/api/hf-cache?url=${encodeURIComponent(hfUrl)}&prefer_local=1`,
    );
  });

  it('honors localStorage cgs.offline.preferLocalPacks=false as prefer_local=0', async () => {
    const env = loadHookInSandbox({ preferLocal: 'false' });
    const hfUrl =
      'https://huggingface.co/datasets/tanmay-starslab/ism-atlas-3d/resolve/main/cube.bin';

    await (env.window.fetch as typeof fetch)(new URL(hfUrl));

    assert.equal(env.fetchCalls.length, 1);
    assert.equal(
      env.fetchCalls[0].input,
      `http://127.0.0.1:8765/api/hf-cache?url=${encodeURIComponent(hfUrl)}&prefer_local=0`,
    );
  });

  it('leaves non-HF third-party URLs untouched and does not leak Bearer tokens cross-origin', async () => {
    const env = loadHookInSandbox({
      href: 'http://127.0.0.1:8765/portals/cgm/index.html?token=secret-tok-123&view=3d#cam',
    });

    // Token must be extracted and stripped from browser history URL
    assert.equal(env.window.__CGS_PORTAL_TOKEN__, 'secret-tok-123');
    assert.equal(env.getReplacedUrl(), '/portals/cgm/index.html?view=3d#cam');

    await (env.window.fetch as typeof fetch)('https://example.org/data.json');
    assert.equal(env.fetchCalls.length, 1);
    assert.equal(env.fetchCalls[0].input, 'https://example.org/data.json');
    assert.equal(env.fetchCalls[0].init, undefined);
  });

  it('injects Authorization Bearer header on same-origin /api/* and mediapipe requests', async () => {
    const env = loadHookInSandbox({
      presetToken: 'portal-tok-999',
    });
    const hfUrl =
      'https://huggingface.co/datasets/tanmay-starslab/cgm/resolve/main/a.bin';

    await (env.window.fetch as typeof fetch)(hfUrl);
    await (env.window.fetch as typeof fetch)('/api/health');
    await (env.window.fetch as typeof fetch)('/portals/cgm/vendor/mediapipe/hands.wasm');

    assert.equal(env.fetchCalls.length, 3);
    for (const call of env.fetchCalls) {
      const headers = new Headers(call.init?.headers);
      assert.equal(headers.get('Authorization'), 'Bearer portal-tok-999');
    }
  });

  it('rewrites XHR HF URLs and preserves caller-provided Authorization headers', () => {
    const env = loadHookInSandbox({ presetToken: 'xhr-tok-1' });
    const hfUrl =
      'https://huggingface.co/datasets/tanmay-starslab/igm/resolve/main/box.bin';

    const xhr1 = new env.MockXHR();
    xhr1.open('GET', hfUrl);
    xhr1.send();

    const xhr2 = new env.MockXHR();
    xhr2.open('GET', '/api/stats');
    xhr2.setRequestHeader('Authorization', 'Bearer custom-caller');
    xhr2.send();

    assert.equal(env.xhrCalls.length, 2);
    assert.equal(
      env.xhrCalls[0].url,
      `http://127.0.0.1:8765/api/hf-cache?url=${encodeURIComponent(hfUrl)}&prefer_local=1`,
    );
    assert.equal(env.xhrCalls[0].headers['Authorization'], 'Bearer xhr-tok-1');
    assert.equal(env.xhrCalls[1].url, '/api/stats');
    assert.equal(env.xhrCalls[1].headers['Authorization'], 'Bearer custom-caller');
  });
});
