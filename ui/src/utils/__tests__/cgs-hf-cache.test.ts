import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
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

  it('handles corrupt/missing metadata, throwing replaceState, and non-http origins safely', async () => {
    // 1. Corrupt localStorage value (non-boolean garbage) and throwing getItem fall back to prefer_local=1
    for (const badVal of ['{corrupt-json', 'maybe', '2', 'null']) {
      const env = loadHookInSandbox({ preferLocal: badVal });
      const hfUrl = 'https://huggingface.co/datasets/tanmay-starslab/cgm/resolve/main/c.bin';
      await (env.window.fetch as typeof fetch)(hfUrl);
      assert.match(String(env.fetchCalls[0].input), /prefer_local=1$/);
    }
    const throwingStoreCalls: string[] = [];
    const throwingStoreWin: Record<string, unknown> = {
      location: {
        href: 'http://127.0.0.1:8765/portals/cgm/index.html',
        origin: 'http://127.0.0.1:8765',
        search: '',
      },
      fetch(input: unknown) {
        throwingStoreCalls.push(String(input));
        return Promise.resolve({ ok: true });
      },
    };
    vm.runInContext(
      SCRIPT_SOURCE,
      vm.createContext({
        window: throwingStoreWin,
        self: throwingStoreWin,
        localStorage: {
          getItem() {
            throw new Error('SecurityError: storage disabled');
          },
        },
        URL,
        URLSearchParams,
        Headers,
        Request,
      }),
    );
    await (throwingStoreWin.fetch as typeof fetch)(
      'https://huggingface.co/datasets/tanmay-starslab/cgm/resolve/main/throw.bin',
    );
    assert.match(throwingStoreCalls[0], /prefer_local=1$/);

    // 2. Fallback to window.localStorage when global localStorage is absent
    const winCalls: string[] = [];
    const winWithStore: Record<string, unknown> = {
      location: {
        href: 'http://127.0.0.1:8765/portals/cgm/index.html',
        origin: 'http://127.0.0.1:8765',
        search: '',
      },
      localStorage: {
        getItem: (k: string) => (k === 'cgs.offline.preferLocalPacks' ? '0' : null),
      },
      fetch(input: unknown) {
        winCalls.push(String(input));
        return Promise.resolve({ ok: true });
      },
    };
    vm.runInContext(
      SCRIPT_SOURCE,
      vm.createContext({ window: winWithStore, self: winWithStore, URL, URLSearchParams, Headers, Request }),
    );
    await (winWithStore.fetch as typeof fetch)(
      'https://huggingface.co/datasets/tanmay-starslab/cgm/resolve/main/d.bin',
    );
    assert.match(winCalls[0], /prefer_local=0$/);

    // 3. QuotaExceededError / SecurityError on history.replaceState must NOT wipe extracted authToken
    const quotaCalls: FetchCall[] = [];
    const quotaWin: Record<string, unknown> = {
      location: {
        href: 'http://127.0.0.1:8765/portals/cgm/index.html?token=keep-me-tok',
        origin: 'http://127.0.0.1:8765',
        search: '?token=keep-me-tok',
      },
      history: {
        state: null,
        replaceState() {
          const err = new Error('Storage quota exceeded');
          err.name = 'QuotaExceededError';
          throw err;
        },
      },
      fetch(input: unknown, init?: RequestInit) {
        quotaCalls.push({ input, init });
        return Promise.resolve({ ok: true });
      },
    };
    vm.runInContext(
      SCRIPT_SOURCE,
      vm.createContext({ window: quotaWin, self: quotaWin, URL, URLSearchParams, Headers, Request }),
    );
    assert.equal(quotaWin.__CGS_PORTAL_TOKEN__, 'keep-me-tok');
    await (quotaWin.fetch as typeof fetch)('/api/health');
    assert.equal(new Headers(quotaCalls[0].init?.headers).get('Authorization'), 'Bearer keep-me-tok');

    // 4. Non-string, control-only, trailing-control, and CR/LF control-char preset tokens are rejected & cleared
    for (const corruptPreset of ['evil\r\nX-Injected: 1', 'tok\r\n', '   \r\n  ', 123, { bad: true }]) {
      const badTokCalls: FetchCall[] = [];
      const badTokWin: Record<string, unknown> = {
        __CGS_PORTAL_TOKEN__: corruptPreset,
        location: {
          href: 'http://127.0.0.1:8765/portals/cgm/index.html',
          origin: 'http://127.0.0.1:8765',
          search: '',
        },
        fetch(input: unknown, init?: RequestInit) {
          badTokCalls.push({ input, init });
          return Promise.resolve({ ok: true });
        },
      };
      vm.runInContext(
        SCRIPT_SOURCE,
        vm.createContext({ window: badTokWin, self: badTokWin, URL, URLSearchParams, Headers, Request }),
      );
      assert.equal(badTokWin.__CGS_PORTAL_TOKEN__, '');
      await (badTokWin.fetch as typeof fetch)('/api/health');
      assert.equal(badTokCalls[0].init, undefined);
    }

    // 5. Look-alike non-http origin (http-evil://) must NOT rewrite HF URLs
    const evilOriginEnv = loadHookInSandbox({
      href: 'http://127.0.0.1:8765/portals/cgm/index.html',
      origin: 'http-evil://127.0.0.1:8765',
    });
    const validHf = 'https://huggingface.co/datasets/tanmay-starslab/cgm/resolve/main/e.bin';
    await (evilOriginEnv.window.fetch as typeof fetch)(validHf);
    assert.equal(evilOriginEnv.fetchCalls[0].input, validHf);
  });

  it('rejects invalid HF URLs and reserved cache metadata keys on both fetch and XHR', async () => {
    const env = loadHookInSandbox({ presetToken: 'sec-tok' });
    const tooLong = `https://huggingface.co/datasets/tanmay-starslab/repo/${'a'.repeat(2048)}.bin`;
    const badUrls = [
      'https://huggingface.co/datasets/tanmay-starslab/',
      'https://huggingface.co/datasets/tanmay-starslab/repo/resolve/main/',
      'https://huggingface.co/datasets/tanmay-starslab/repo/../other/cube.bin',
      'https://huggingface.co/datasets/tanmay-starslab/repo/./cube.bin',
      'https://huggingface.co/datasets/tanmay-starslab/repo//cube.bin',
      'https://huggingface.co/datasets/tanmay-starslab/repo/a%2e%2e/cube.bin',
      'https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin%00',
      'https://huggingface.co/datasets/tanmay-starslab/repo\\cube.bin',
      'https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin?rev=main',
      'https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin#frag',
      'https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin\r\n',
      'https://huggingface.co/datasets/tanmay-starslab/repo/.cube.bin.part',
      'https://huggingface.co/datasets/tanmay-starslab/repo/.cube.bin.part.meta',
      'https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin.tmp',
      'https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin.cgs-tmp',
      'https://huggingface.co/datasets/tanmay-starslab/repo/.cube.bin.cgs-meta.json',
      tooLong,
    ];

    const isInvalidHfTypeError = (err: unknown) => {
      const e = err as { name?: string; message?: string } | null;
      return (
        Boolean(e) &&
        e?.name === 'TypeError' &&
        /Invalid Hugging Face cache URL:/.test(String(e?.message ?? ''))
      );
    };
    for (const bad of badUrls) {
      await assert.rejects(
        () => (env.window.fetch as typeof fetch)(bad),
        isInvalidHfTypeError,
        `fetch should reject ${bad}`,
      );
      const xhr = new env.MockXHR();
      assert.throws(() => xhr.open('GET', bad), isInvalidHfTypeError, `XHR.open should reject ${bad}`);
    }
    assert.equal(env.fetchCalls.length, 0, 'invalid HF URLs must never reach native fetch');
    assert.equal(env.xhrCalls.length, 0, 'invalid HF URLs must never reach XHR.send');
  });

  it('handles optional timeout, AbortSignal cleanup, and XHR auth-state cleanup on abort/error/reuse', async () => {
    const hfUrl = 'https://huggingface.co/datasets/tanmay-starslab/cgm/resolve/main/slow.bin';
    let clearedTimers = 0;
    let activeTimers = 0;
    let removedListeners = 0;

    const timerMap = new Map<number, ReturnType<typeof setTimeout>>();
    let nextId = 1;
    const trackedSetTimeout = (fn: () => void, ms: number) => {
      activeTimers++;
      const id = nextId++;
      const handle = setTimeout(() => {
        timerMap.delete(id);
        activeTimers--;
        fn();
      }, ms);
      timerMap.set(id, handle);
      return id;
    };
    const trackedClearTimeout = (id: number) => {
      const handle = timerMap.get(id);
      if (handle !== undefined) {
        clearTimeout(handle);
        timerMap.delete(id);
        activeTimers--;
        clearedTimers++;
      }
    };

    let mode: 'hang' | 'ok' | 'syncThrow' = 'hang';
    let lastSignal: AbortSignal | null = null;
    const sandboxWin: Record<string, unknown> = {
      __CGS_PORTAL_TOKEN__: 'tok-timeout',
      __CGS_HF_CACHE_TIMEOUT_MS__: 25,
      location: {
        href: 'http://127.0.0.1:8765/portals/cgm/index.html',
        origin: 'http://127.0.0.1:8765',
        search: '',
      },
      fetch(_input: unknown, init?: RequestInit) {
        lastSignal = init?.signal ?? null;
        if (mode === 'syncThrow') throw new Error('sync boom');
        if (mode === 'ok') return Promise.resolve({ ok: true });
        return new Promise((_res, rej) => {
          const rejectAbort = () => {
            const e = new Error('Aborted');
            e.name = 'AbortError';
            rej(e);
          };
          if (init?.signal?.aborted) {
            rejectAbort();
            return;
          }
          init?.signal?.addEventListener('abort', rejectAbort, { once: true });
        });
      },
    };
    vm.runInContext(
      SCRIPT_SOURCE,
      vm.createContext({
        window: sandboxWin,
        self: sandboxWin,
        URL,
        URLSearchParams,
        Headers,
        Request,
        AbortController,
        setTimeout: trackedSetTimeout,
        clearTimeout: trackedClearTimeout,
      }),
    );

    // 1. Timeout aborts hanging request and normalizes to TimeoutError
    mode = 'hang';
    await assert.rejects(
      () => (sandboxWin.fetch as typeof fetch)(hfUrl),
      (err: Error) => err.name === 'TimeoutError',
    );
    assert.equal((lastSignal as AbortSignal | null)?.aborted, true);
    assert.equal(activeTimers, 0);

    // 2. Caller abort mid-flight clears timer and removes listener
    const ac = new AbortController();
    const origRemove = ac.signal.removeEventListener.bind(ac.signal);
    ac.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
      removedListeners++;
      return origRemove(...args);
    }) as AbortSignal['removeEventListener'];
    const pAbort = (sandboxWin.fetch as typeof fetch)(hfUrl, { signal: ac.signal });
    ac.abort(new Error('caller cancelled'));
    await assert.rejects(() => pAbort, /Aborted/i);
    assert.equal(activeTimers, 0);
    assert.ok(clearedTimers >= 1);
    assert.ok(removedListeners >= 1);

    // 3. Normal resolve and sync throw both clean up timer
    mode = 'ok';
    await (sandboxWin.fetch as typeof fetch)(hfUrl);
    assert.equal(activeTimers, 0);

    mode = 'syncThrow';
    assert.throws(() => (sandboxWin.fetch as typeof fetch)(hfUrl), /sync boom/);
    assert.equal(activeTimers, 0);

    // 4. Pre-aborted caller signal never arms a timer
    mode = 'hang';
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(() => (sandboxWin.fetch as typeof fetch)(hfUrl, { signal: preAborted.signal }), /Aborted/i);
    assert.equal(activeTimers, 0);

    // 5. XHR clears auth flags on abort(), error, timeout, loadend, and send(), preventing cross-origin token leaks on reuse
    const sentXhr: Array<{ url: string; headers: Record<string, string> }> = [];
    class ReusableXHR {
      _url = '';
      _headers: Record<string, string> = {};
      _listeners = new Map<string, Array<() => void>>();
      open(_method: string, url: string) {
        this._url = url;
        this._headers = {};
      }
      setRequestHeader(name: string, value: string) {
        this._headers[name] = value;
      }
      addEventListener(type: string, fn: () => void) {
        const list = this._listeners.get(type) ?? [];
        list.push(fn);
        this._listeners.set(type, list);
      }
      emit(type: string) {
        for (const fn of this._listeners.get(type) ?? []) fn();
      }
      abort() {
        this.emit('abort');
      }
      send() {
        sentXhr.push({ url: this._url, headers: { ...this._headers } });
      }
    }
    const xhrWin: Record<string, unknown> = {
      __CGS_PORTAL_TOKEN__: 'xhr-cleanup-tok',
      location: {
        href: 'http://127.0.0.1:8765/portals/cgm/index.html',
        origin: 'http://127.0.0.1:8765',
        search: '',
      },
      XMLHttpRequest: ReusableXHR,
    };
    vm.runInContext(
      SCRIPT_SOURCE,
      vm.createContext({ window: xhrWin, self: xhrWin, URL, URLSearchParams, Headers, Request, XMLHttpRequest: ReusableXHR }),
    );
    for (const evt of ['abort', 'error', 'timeout', 'loadend'] as const) {
      const x = new ReusableXHR();
      x.open('GET', '/api/first');
      x.setRequestHeader('Authorization', 'Bearer custom');
      assert.equal((x as unknown as Record<string, unknown>).__cgsHfAuthApiUrl, true);
      assert.equal((x as unknown as Record<string, unknown>).__cgsHfHasAuthHeader, true);
      if (evt === 'abort') x.abort();
      else x.emit(evt);
      assert.equal((x as unknown as Record<string, unknown>).__cgsHfAuthApiUrl, false);
      assert.equal((x as unknown as Record<string, unknown>).__cgsHfHasAuthHeader, false);
      x.open('GET', 'https://example.org/second');
      x.send();
      assert.equal(sentXhr[sentXhr.length - 1].headers['Authorization'], undefined);
    }

    // Reloading hook on already-hooked window is idempotent
    const prevFetch = sandboxWin.fetch;
    vm.runInContext(
      SCRIPT_SOURCE,
      vm.createContext({ window: sandboxWin, self: sandboxWin, URL, URLSearchParams, Headers, Request }),
    );
    assert.equal(sandboxWin.fetch, prevFetch);
  });

  it('preserves caller cancellation while streaming response body when timeout is enabled', async () => {
    const hfUrl = 'https://huggingface.co/datasets/tanmay-starslab/cgm/resolve/main/stream.bin';
    const releasePendingChunks = new Set<() => void>();
    const server = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('chunk1-');
      if (req.url?.includes('auto_finish=1')) {
        setTimeout(() => {
          if (!res.destroyed) res.end('chunk2');
        }, 60);
        return;
      }
      const finish = () => {
        releasePendingChunks.delete(finish);
        if (!res.destroyed) res.end('chunk2');
      };
      releasePendingChunks.add(finish);
      req.on('close', () => {
        releasePendingChunks.delete(finish);
      });
    });

    await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const origin = `http://127.0.0.1:${addr.port}`;

    try {
      for (const includeAbortSignal of [true, false]) {
        let forwardedSignal: AbortSignal | null = null;
        let activeTimers = 0;
        const timerMap = new Map<number, ReturnType<typeof setTimeout>>();
        let nextTimerId = 1;
        const trackedSetTimeout = (fn: () => void, ms: number) => {
          activeTimers++;
          const id = nextTimerId++;
          const handle = setTimeout(() => {
            timerMap.delete(id);
            activeTimers--;
            fn();
          }, ms);
          timerMap.set(id, handle);
          return id;
        };
        const trackedClearTimeout = (id: number) => {
          const handle = timerMap.get(id);
          if (handle !== undefined) {
            clearTimeout(handle);
            timerMap.delete(id);
            activeTimers--;
          }
        };

        const streamWin: Record<string, unknown> = {
          __CGS_PORTAL_TOKEN__: 'stream-tok',
          __CGS_HF_CACHE_TIMEOUT_MS__: 5000,
          location: {
            href: `${origin}/portals/cgm/index.html`,
            origin,
            search: '',
          },
          fetch(input: RequestInfo | URL, init?: RequestInit) {
            forwardedSignal = init?.signal ?? null;
            return globalThis.fetch(input, init);
          },
        };
        const globals: Record<string, unknown> = {
          window: streamWin,
          self: streamWin,
          URL,
          URLSearchParams,
          Headers,
          Request,
          AbortController,
          setTimeout: trackedSetTimeout,
          clearTimeout: trackedClearTimeout,
        };
        if (includeAbortSignal) {
          globals.AbortSignal = AbortSignal;
          globals.FinalizationRegistry = FinalizationRegistry;
        }
        vm.runInContext(SCRIPT_SOURCE, vm.createContext(globals));

        // 1. Aborting callerSignal AFTER response headers arrive must still abort forwarded signal & body read
        const callerAc = new AbortController();
        const res = await (streamWin.fetch as typeof fetch)(hfUrl, { signal: callerAc.signal });
        assert.equal(activeTimers, 0, 'header timeout timer must clear once headers resolve');
        assert.equal((forwardedSignal as AbortSignal | null)?.aborted, false);

        const bodyPromise = res.text();
        callerAc.abort(new Error('caller cancelled during body stream'));
        assert.equal((forwardedSignal as AbortSignal | null)?.aborted, true);
        await assert.rejects(() => bodyPromise);
        for (const finish of [...releasePendingChunks]) finish();
      }

      // 2. Headers-only timeout does NOT abort a slow healthy body stream once headers arrive
      const slowWin: Record<string, unknown> = {
        __CGS_HF_CACHE_TIMEOUT_MS__: 25,
        location: {
          href: `${origin}/portals/cgm/index.html`,
          origin,
          search: '',
        },
        fetch(input: RequestInfo | URL, init?: RequestInit) {
          const urlWithFlag = `${String(input)}&auto_finish=1`;
          return globalThis.fetch(urlWithFlag, init);
        },
      };
      vm.runInContext(
        SCRIPT_SOURCE,
        vm.createContext({
          window: slowWin,
          self: slowWin,
          URL,
          URLSearchParams,
          Headers,
          Request,
          AbortController,
          AbortSignal,
          setTimeout,
          clearTimeout,
        }),
      );
      const slowRes = await (slowWin.fetch as typeof fetch)(hfUrl);
      assert.equal(await slowRes.text(), 'chunk1-chunk2');
    } finally {
      for (const finish of [...releasePendingChunks]) finish();
      await new Promise<void>((res) => server.close(() => res()));
    }
  });
});
