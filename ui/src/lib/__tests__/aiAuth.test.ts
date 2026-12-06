import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  OAUTH_STATE_SESSION_KEY,
  OPENROUTER_AUTH_BASE_URL,
  PKCE_VERIFIER_SESSION_KEY,
  base64UrlEncode,
  buildOpenRouterAuthUrl,
  completePendingOpenRouterOAuth,
  computePkceChallenge,
  consumeOAuthState,
  consumePkceVerifier,
  createPkcePair,
  detectLocalAiProviders,
  exchangeOpenRouterPkceCode,
  extractOpenRouterCallbackCode,
  extractOpenRouterCallbackError,
  extractOpenRouterCallbackState,
  generateOAuthState,
  generatePkceVerifier,
  runDesktopOpenRouterOAuth,
  storeOAuthState,
  storePkceVerifier,
} from '../aiAuth';
import {
  AI_PROVIDER_DEFAULTS,
  clearAllAiProviderApiKeys,
  clearAiSessionApiKey,
  getAiKeyStorageMode,
  getAiProviderApiKey,
  getAiSessionApiKey,
  getEffectiveAiKeyStorageMode,
  setAiKeyStorageMode,
  setAiProviderApiKey,
  settingsStore,
} from '../../state/settingsStore';

describe('Zero-Friction AI Auth (RFC 7636 PKCE + Local Provider Detection)', () => {
  it('generates RFC 7636 compliant PKCE verifiers within 43..128 unreserved chars', () => {
    const vDefault = generatePkceVerifier();
    assert.equal(vDefault.length, 64);
    assert.match(vDefault, /^[A-Za-z0-9\-._~]{64}$/);

    const vMin = generatePkceVerifier(10);
    assert.equal(vMin.length, 43);

    const vMax = generatePkceVerifier(999);
    assert.equal(vMax.length, 128);

    const vAnother = generatePkceVerifier(64);
    assert.notEqual(vDefault, vAnother);
  });

  it('computes exact RFC 7636 Appendix B S256 challenge vector', async () => {
    // Official RFC 7636 Appendix B test vector
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const expectedChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    const challenge = await computePkceChallenge(verifier);
    assert.equal(challenge, expectedChallenge);
    assert.ok(!challenge.includes('='), 'base64url challenge must omit padding');
    assert.ok(!challenge.includes('+'), 'base64url challenge must not contain +');
    assert.ok(!challenge.includes('/'), 'base64url challenge must not contain /');
  });

  it('creates complete PKCE S256 pair and builds OpenRouter OAuth URL', async () => {
    const pair = await createPkcePair(64);
    assert.equal(pair.method, 'S256');
    assert.equal(pair.verifier.length, 64);
    assert.match(pair.challenge, /^[A-Za-z0-9_-]{43}$/);

    const callback = 'http://127.0.0.1:8790/';
    const state = generateOAuthState();
    const authUrl = buildOpenRouterAuthUrl(callback, pair.challenge, state);
    const parsed = new URL(authUrl);
    assert.equal(`${parsed.origin}${parsed.pathname}`, OPENROUTER_AUTH_BASE_URL);
    assert.equal(parsed.searchParams.get('callback_url'), callback);
    assert.equal(parsed.searchParams.get('code_challenge'), pair.challenge);
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(parsed.searchParams.get('state'), state);

    const autoStateUrl = new URL(buildOpenRouterAuthUrl(callback, pair.challenge));
    assert.match(autoStateUrl.searchParams.get('state') ?? '', /^[A-Za-z0-9._~-]{16,128}$/);
  });

  it('rejects invalid callback URLs (including tauri://), invalid PKCE challenges, and invalid state', () => {
    const validChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    assert.throws(() => buildOpenRouterAuthUrl('tauri://localhost/', validChallenge));
    assert.throws(() => buildOpenRouterAuthUrl('javascript:alert(1)', validChallenge));
    assert.throws(() => buildOpenRouterAuthUrl('not-a-url', validChallenge));
    assert.throws(() => buildOpenRouterAuthUrl('http://127.0.0.1:8790/', 'short'));
    assert.throws(() => buildOpenRouterAuthUrl('http://127.0.0.1:8790/', validChallenge, 'bad'));
    assert.throws(() => buildOpenRouterAuthUrl('http://127.0.0.1:8790/', validChallenge, 'bad state!'));
  });

  it('encodes base64url without padding and extracts OAuth callback codes, states, and errors', () => {
    assert.equal(base64UrlEncode(new Uint8Array([251, 255, 254])), '-__-');
    assert.equal(extractOpenRouterCallbackCode('?code=abc123&state=ok'), 'abc123');
    assert.equal(extractOpenRouterCallbackCode('?foo=bar'), null);
    assert.equal(extractOpenRouterCallbackState('?code=abc123&state=nonce-123'), 'nonce-123');
    assert.equal(extractOpenRouterCallbackState('?code=abc123'), null);
    assert.deepEqual(
      extractOpenRouterCallbackError('?error=access_denied&error_description=User+cancelled'),
      { error: 'access_denied', errorDescription: 'User cancelled' },
    );
    assert.equal(extractOpenRouterCallbackError('?code=abc123'), null);
  });

  it('consumes and validates PKCE verifier (>=43 chars) and OAuth state from sessionStorage', () => {
    const storeMap = new Map<string, string>();
    const prevSessionStorage = (globalThis as Record<string, unknown>).sessionStorage;
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, String(v));
        },
        removeItem: (k: string) => {
          storeMap.delete(k);
        },
      },
    });
    try {
      storePkceVerifier('too-short-verifier');
      assert.equal(consumePkceVerifier(), null);
      assert.equal(storeMap.has(PKCE_VERIFIER_SESSION_KEY), false);

      const validVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
      storePkceVerifier(validVerifier);
      assert.equal(consumePkceVerifier(), validVerifier);
      assert.equal(consumePkceVerifier(), null);

      storeOAuthState('short');
      assert.equal(consumeOAuthState(), null);
      assert.equal(storeMap.has(OAUTH_STATE_SESSION_KEY), false);

      const state = generateOAuthState(32);
      storeOAuthState(state);
      assert.equal(consumeOAuthState(), state);
      assert.equal(consumeOAuthState(), null);
    } finally {
      if (prevSessionStorage === undefined) {
        delete (globalThis as Record<string, unknown>).sessionStorage;
      } else {
        Object.defineProperty(globalThis, 'sessionStorage', {
          configurable: true,
          value: prevSessionStorage,
        });
      }
    }
  });

  it('calls GET /api/ai/providers/detect and normalizes detected providers', async () => {
    let seenUrl = '';
    const mockFetch = (async (input: RequestInfo | URL) => {
      seenUrl = String(input);
      return new Response(
        JSON.stringify({
          source: 'env',
          env_keys: {
            anthropic: true,
            openai: false,
            gemini: true,
            openrouter: false,
            tng: true,
          },
          local_clis: [
            { id: 'claude', available: true },
            { id: 'codex', available: false },
            { id: 'gemini', available: true },
            { id: 'ollama', available: true },
          ],
          ollama: {
            reachable: true,
            models: ['llama3.1:8b', 'qwen2.5:14b'],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const detected = await detectLocalAiProviders('http://127.0.0.1:8790', mockFetch);
    assert.equal(seenUrl, 'http://127.0.0.1:8790/api/ai/providers/detect');
    assert.equal(detected.source, 'env');
    assert.equal(detected.env_keys.anthropic, true);
    assert.equal(detected.env_keys.openai, false);
    assert.equal(detected.env_keys.gemini, true);
    assert.equal(detected.ollama.reachable, true);
    assert.deepEqual(detected.ollama.models, ['llama3.1:8b', 'qwen2.5:14b']);
    assert.equal(detected.local_clis.find((c) => c.id === 'claude')?.available, true);
  });

  it('exchanges PKCE code via POST /api/ai/oauth/openrouter/exchange', async () => {
    let seenMethod = '';
    let seenBody = '';
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenMethod = init?.method ?? '';
      seenBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          key: 'sk-or-v1-test-key',
          provider: 'openrouter',
          source: 'oauth_pkce',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const result = await exchangeOpenRouterPkceCode(
      'oauth-code-xyz',
      verifier,
      'http://127.0.0.1:8790',
      mockFetch,
    );
    assert.equal(seenMethod, 'POST');
    const parsed = JSON.parse(seenBody) as Record<string, string>;
    assert.equal(parsed.code, 'oauth-code-xyz');
    assert.equal(parsed.code_verifier, verifier);
    assert.equal(parsed.code_challenge_method, 'S256');
    assert.equal(result.key, 'sk-or-v1-test-key');
    assert.equal(result.provider, 'openrouter');
  });

  it('detectLocalAiProviders surfaces HTTP errors and honors AbortSignal; exchangeOpenRouterPkceCode rejects missing key and non-JSON errors', async () => {
    await assert.rejects(
      () =>
        detectLocalAiProviders(
          'http://127.0.0.1:8790',
          (async () => new Response('boom', { status: 503 })) as typeof fetch,
        ),
      /Provider detection failed \(HTTP 503\)/,
    );

    const ac = new AbortController();
    const abortingFetch = ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      })) as typeof fetch;
    const pending = detectLocalAiProviders('http://127.0.0.1:8790', abortingFetch, ac.signal);
    ac.abort();
    await assert.rejects(() => pending, /Aborted/);

    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    await assert.rejects(
      () =>
        exchangeOpenRouterPkceCode(
          'code-1',
          verifier,
          'http://127.0.0.1:8790',
          (async () =>
            new Response(JSON.stringify({ provider: 'openrouter' }), { status: 200 })) as typeof fetch,
        ),
      /OpenRouter OAuth exchange failed \(HTTP 200\)/,
    );
    await assert.rejects(
      () =>
        exchangeOpenRouterPkceCode(
          'code-1',
          verifier,
          'http://127.0.0.1:8790',
          (async () => new Response('<html>bad gateway</html>', { status: 502 })) as typeof fetch,
        ),
      /OpenRouter OAuth exchange failed \(HTTP 502\)/,
    );
  });

  it('completes pending OpenRouter OAuth PKCE callback at startup before lazy modal creation', async () => {
    const storeMap = new Map<string, string>();
    const prevSessionStorage = (globalThis as Record<string, unknown>).sessionStorage;
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, String(v));
        },
        removeItem: (k: string) => {
          storeMap.delete(k);
        },
      },
    });

    try {
      clearAiSessionApiKey();
      settingsStore.update({
        aiProvider: 'anthropic',
        aiBaseUrl: AI_PROVIDER_DEFAULTS.anthropic.baseUrl,
        aiModelId: AI_PROVIDER_DEFAULTS.anthropic.modelId,
      });

      const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
      storePkceVerifier(verifier);

      let replacedUrl = '';
      const notices: Array<[string, string | undefined]> = [];
      const mockFetch = (async () =>
        new Response(
          JSON.stringify({
            key: 'sk-or-v1-startup-oauth-key',
            provider: 'openrouter',
            source: 'oauth_pkce',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch;

      const result = await completePendingOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: mockFetch,
        locationSearch: '?code=oauth-startup-123&view=cgm',
        locationHref: 'http://127.0.0.1:8790/?code=oauth-startup-123&view=cgm',
        replaceUrl: (url) => {
          replacedUrl = url;
        },
        onNotify: (title, sub) => {
          notices.push([title, sub]);
        },
      });

      assert.equal(result.status, 'completed');
      assert.equal(replacedUrl, 'http://127.0.0.1:8790/?view=cgm');
      assert.equal(getAiProviderApiKey('openrouter'), 'sk-or-v1-startup-oauth-key');
      assert.equal(getAiSessionApiKey(), 'sk-or-v1-startup-oauth-key');
      assert.equal(settingsStore.get().aiProvider, 'openrouter');
      assert.equal(settingsStore.get().aiBaseUrl, AI_PROVIDER_DEFAULTS.openrouter.baseUrl);
      assert.equal(settingsStore.get().aiModelId, AI_PROVIDER_DEFAULTS.openrouter.modelId);
      assert.equal(notices.length, 1);
      assert.equal(notices[0][0], 'Signed in with OpenRouter');

      // Idle when no code is present
      const idle = await completePendingOpenRouterOAuth({
        locationSearch: '',
        locationHref: 'http://127.0.0.1:8790/',
      });
      assert.equal(idle.status, 'idle');

      // Matching state + code strips both params and reflects accurate sessionOptIn
      const state = generateOAuthState();
      storePkceVerifier(verifier);
      storeOAuthState(state);
      let stateCleanedUrl = '';
      const matched = await completePendingOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: mockFetch,
        locationSearch: `?code=oauth-startup-456&state=${encodeURIComponent(state)}&view=cgm`,
        locationHref: `http://127.0.0.1:8790/?code=oauth-startup-456&state=${encodeURIComponent(state)}&view=cgm`,
        replaceUrl: (u) => {
          stateCleanedUrl = u;
        },
      });
      assert.equal(matched.status, 'completed');
      if (matched.status === 'completed') {
        assert.equal(matched.sessionOptIn, true);
        assert.equal(matched.storageMode, 'session');
      }
      assert.equal(stateCleanedUrl, 'http://127.0.0.1:8790/?view=cgm');

      // State mismatch rejects without calling fetch and cleans URL + sessionStorage
      let mismatchFetched = false;
      const mismatchNotices: Array<[string, string | undefined]> = [];
      storePkceVerifier(verifier);
      storeOAuthState(state);
      let mismatchUrl = '';
      const mismatch = await completePendingOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: (async () => {
          mismatchFetched = true;
          throw new Error('should not fetch on state mismatch');
        }) as typeof fetch,
        locationSearch: '?code=evil-code&state=wrong-state-value-1234',
        locationHref: 'http://127.0.0.1:8790/?code=evil-code&state=wrong-state-value-1234',
        replaceUrl: (u) => {
          mismatchUrl = u;
        },
        onNotify: (t, s) => mismatchNotices.push([t, s]),
      });
      assert.equal(mismatch.status, 'failed');
      assert.equal(mismatchFetched, false);
      assert.equal(mismatchUrl, 'http://127.0.0.1:8790/');
      assert.equal(storeMap.has(PKCE_VERIFIER_SESSION_KEY), false);
      assert.equal(storeMap.has(OAUTH_STATE_SESSION_KEY), false);
      assert.equal(mismatchNotices.length, 1);

      // Missing state when expected state was stored rejects too
      storePkceVerifier(verifier);
      storeOAuthState(state);
      const missingState = await completePendingOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: (async () => {
          throw new Error('should not fetch on missing state');
        }) as typeof fetch,
        locationSearch: '?code=evil-code',
        locationHref: 'http://127.0.0.1:8790/?code=evil-code',
        replaceUrl: () => {},
      });
      assert.equal(missingState.status, 'failed');

      // ?error=access_denied redirect strips error params, clears stored verifier/state, notifies, and returns failed
      storePkceVerifier(verifier);
      storeOAuthState(state);
      let errCleanedUrl = '';
      const errNotices: Array<[string, string | undefined]> = [];
      const denied = await completePendingOpenRouterOAuth({
        locationSearch: '?error=access_denied&error_description=User+denied&state=s1&view=cgm',
        locationHref: 'http://127.0.0.1:8790/?error=access_denied&error_description=User+denied&state=s1&view=cgm',
        replaceUrl: (u) => {
          errCleanedUrl = u;
        },
        onNotify: (t, s) => errNotices.push([t, s]),
      });
      assert.equal(denied.status, 'failed');
      if (denied.status === 'failed') {
        assert.match(denied.error, /access_denied: User denied/);
      }
      assert.equal(errCleanedUrl, 'http://127.0.0.1:8790/?view=cgm');
      assert.equal(storeMap.has(PKCE_VERIFIER_SESSION_KEY), false);
      assert.equal(storeMap.has(OAUTH_STATE_SESSION_KEY), false);
      assert.equal(errNotices.length, 1);

      // Exchange HTTP failure & network rejection return failed + notify
      storePkceVerifier(verifier);
      storeOAuthState(state);
      const httpFail = await completePendingOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: 'Code expired' }), { status: 400 })) as typeof fetch,
        locationSearch: `?code=expired&state=${encodeURIComponent(state)}`,
        locationHref: `http://127.0.0.1:8790/?code=expired&state=${encodeURIComponent(state)}`,
        replaceUrl: () => {},
      });
      assert.equal(httpFail.status, 'failed');
      if (httpFail.status === 'failed') {
        assert.match(httpFail.error, /Code expired/);
      }

      storePkceVerifier(verifier);
      storeOAuthState(state);
      const netFail = await completePendingOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: (async () => {
          throw new Error('Network offline');
        }) as typeof fetch,
        locationSearch: `?code=neterr&state=${encodeURIComponent(state)}`,
        locationHref: `http://127.0.0.1:8790/?code=neterr&state=${encodeURIComponent(state)}`,
        replaceUrl: () => {},
      });
      assert.equal(netFail.status, 'failed');
      if (netFail.status === 'failed') {
        assert.match(netFail.error, /Network offline/);
      }
    } finally {
      clearAllAiProviderApiKeys();
      clearAiSessionApiKey();
      if (prevSessionStorage === undefined) {
        delete (globalThis as Record<string, unknown>).sessionStorage;
      } else {
        Object.defineProperty(globalThis, 'sessionStorage', {
          configurable: true,
          value: prevSessionStorage,
        });
      }
    }
  });

  it('main.ts handles OpenRouter OAuth callback at startup and SettingsModal wires detection & OAuth with zero dot separators', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const modalSrc = readFileSync(
      resolve(process.cwd(), 'src/components/SettingsModal.ts'),
      'utf8',
    );
    assert.ok(
      mainSrc.includes('completePendingOpenRouterOAuth('),
      'main.ts must invoke completePendingOpenRouterOAuth at startup before lazy modal creation',
    );
    assert.ok(
      !modalSrc.includes('this.completePendingOpenRouterOAuth()'),
      'SettingsModal constructor must not defer OAuth callback completion until lazy modal open',
    );
    assert.ok(modalSrc.includes('data-action="detect-local-ai"'), 'Missing Detect Local Providers button');
    assert.ok(modalSrc.includes('data-action="openrouter-oauth-signin"'), 'Missing OpenRouter OAuth button');
    assert.ok(modalSrc.includes('data-slot="ai-detected-badges"'), 'Missing detected provider badges container');
    assert.ok(
      modalSrc.includes('data-setting-seg="aiProvider" data-value="openrouter"') ||
        (modalSrc.includes('data-ai-provider-card=') && modalSrc.includes('AI_PROVIDER_ORDER')),
      'Missing OpenRouter provider selector',
    );
    assert.ok(!modalSrc.includes('\u00b7'), 'SettingsModal must not contain middle-dot separators');
    assert.ok(!modalSrc.includes('\u2022'), 'SettingsModal must not contain bullet dot separators');
  });

  it('completePendingOpenRouterOAuth respects existing device mode in localStorage without contradicting sessionOptIn', async () => {
    const localMap = new Map<string, string>();
    const sessionMap = new Map<string, string>();
    const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
    const prevSessionStorage = (globalThis as Record<string, unknown>).sessionStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => localMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          localMap.set(k, String(v));
        },
        removeItem: (k: string) => {
          localMap.delete(k);
        },
      },
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => sessionMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          sessionMap.set(k, String(v));
        },
        removeItem: (k: string) => {
          sessionMap.delete(k);
        },
      },
    });

    try {
      clearAllAiProviderApiKeys();
      setAiKeyStorageMode('openrouter', 'device');
      setAiProviderApiKey('openrouter', 'sk-or-v1-existing-device-key', 'device');
      assert.equal(getAiKeyStorageMode('openrouter'), 'device');
      assert.equal(getEffectiveAiKeyStorageMode('openrouter'), 'device');

      const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
      const state = generateOAuthState();
      storePkceVerifier(verifier);
      storeOAuthState(state);

      const res = await completePendingOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              key: 'sk-or-v1-refreshed-oauth-key',
              provider: 'openrouter',
              source: 'oauth_pkce',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )) as typeof fetch,
        locationSearch: `?code=device-code-1&state=${encodeURIComponent(state)}`,
        locationHref: `http://127.0.0.1:8790/?code=device-code-1&state=${encodeURIComponent(state)}`,
        replaceUrl: () => {},
      });

      assert.equal(res.status, 'completed');
      if (res.status === 'completed') {
        assert.equal(res.storageMode, 'device');
        assert.equal(res.sessionOptIn, false);
      }
      assert.equal(getAiKeyStorageMode('openrouter'), 'device');
      assert.equal(getEffectiveAiKeyStorageMode('openrouter'), 'device');
      assert.equal(getAiProviderApiKey('openrouter'), 'sk-or-v1-refreshed-oauth-key');
    } finally {
      clearAllAiProviderApiKeys();
      if (prevLocalStorage === undefined) {
        delete (globalThis as Record<string, unknown>).localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          value: prevLocalStorage,
        });
      }
      if (prevSessionStorage === undefined) {
        delete (globalThis as Record<string, unknown>).sessionStorage;
      } else {
        Object.defineProperty(globalThis, 'sessionStorage', {
          configurable: true,
          value: prevSessionStorage,
        });
      }
    }
  });

  it('runDesktopOpenRouterOAuth completes loopback OAuth via system browser and rejects missing bridge or state mismatch', async () => {
    const sessionMap = new Map<string, string>();
    const prevSessionStorage = (globalThis as Record<string, unknown>).sessionStorage;
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => sessionMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          sessionMap.set(k, String(v));
        },
        removeItem: (k: string) => {
          sessionMap.delete(k);
        },
      },
    });
    try {
      clearAllAiProviderApiKeys();
      await assert.rejects(
        () =>
          runDesktopOpenRouterOAuth({
            bridge: { hasBridge: () => false },
          }),
        /desktop loopback callback bridge/i,
      );
      assert.equal(sessionMap.size, 0);

      let openedUrl = '';
      let cancelledId: string | undefined;
      const desktopRes = await runDesktopOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:41234',
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              key: 'sk-or-v1-desktop-loopback-key',
              provider: 'openrouter',
              source: 'oauth_pkce',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )) as typeof fetch,
        bridge: {
          hasBridge: () => true,
          startListener: async () => ({
            listener_id: 'listener-1',
            callback_url: 'http://127.0.0.1:49999/oauth/openrouter/callback',
          }),
          openExternalUrl: async (url) => {
            openedUrl = url;
          },
          awaitCallback: async () => {
            const parsed = new URL(openedUrl);
            return {
              code: 'desktop-code-77',
              state: parsed.searchParams.get('state'),
            };
          },
          cancelListener: async (id) => {
            cancelledId = id;
          },
        },
      });
      assert.equal(desktopRes.status, 'completed');
      assert.ok(openedUrl.startsWith(OPENROUTER_AUTH_BASE_URL));
      assert.equal(cancelledId, undefined);
      assert.equal(getAiProviderApiKey('openrouter'), 'sk-or-v1-desktop-loopback-key');

      // State mismatch in desktop callback must fail and not exchange
      let exchangedOnMismatch = false;
      const mismatchRes = await runDesktopOpenRouterOAuth({
        apiBase: 'http://127.0.0.1:41234',
        fetchImpl: (async () => {
          exchangedOnMismatch = true;
          throw new Error('must not exchange');
        }) as typeof fetch,
        bridge: {
          hasBridge: () => true,
          startListener: async () => ({
            listener_id: 'listener-2',
            callback_url: 'http://127.0.0.1:50000/oauth/openrouter/callback',
          }),
          openExternalUrl: async () => {},
          awaitCallback: async () => ({
            code: 'code-bad',
            state: 'tampered-state-value-0000',
          }),
        },
      });
      assert.equal(mismatchRes.status, 'failed');
      assert.equal(exchangedOnMismatch, false);

      // Opening browser failure must cancel the started listener
      let cancelledOnOpenErr: string | undefined;
      await assert.rejects(() =>
        runDesktopOpenRouterOAuth({
          bridge: {
            hasBridge: () => true,
            startListener: async () => ({
              listener_id: 'listener-3',
              callback_url: 'http://127.0.0.1:50001/oauth/openrouter/callback',
            }),
            openExternalUrl: async () => {
              throw new Error('opener failed');
            },
            cancelListener: async (id) => {
              cancelledOnOpenErr = id;
            },
          },
        }),
      );
      assert.equal(cancelledOnOpenErr, 'listener-3');
    } finally {
      clearAllAiProviderApiKeys();
      if (prevSessionStorage === undefined) {
        delete (globalThis as Record<string, unknown>).sessionStorage;
      } else {
        Object.defineProperty(globalThis, 'sessionStorage', {
          configurable: true,
          value: prevSessionStorage,
        });
      }
    }
  });
});
