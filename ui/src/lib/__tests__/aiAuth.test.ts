import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  OPENROUTER_AUTH_BASE_URL,
  base64UrlEncode,
  buildOpenRouterAuthUrl,
  completePendingOpenRouterOAuth,
  computePkceChallenge,
  createPkcePair,
  detectLocalAiProviders,
  exchangeOpenRouterPkceCode,
  extractOpenRouterCallbackCode,
  generatePkceVerifier,
  storePkceVerifier,
} from '../aiAuth';
import {
  AI_PROVIDER_DEFAULTS,
  clearAllAiProviderApiKeys,
  clearAiSessionApiKey,
  getAiProviderApiKey,
  getAiSessionApiKey,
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
    const authUrl = buildOpenRouterAuthUrl(callback, pair.challenge);
    const parsed = new URL(authUrl);
    assert.equal(`${parsed.origin}${parsed.pathname}`, OPENROUTER_AUTH_BASE_URL);
    assert.equal(parsed.searchParams.get('callback_url'), callback);
    assert.equal(parsed.searchParams.get('code_challenge'), pair.challenge);
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
  });

  it('rejects invalid callback URLs and invalid PKCE challenges', () => {
    const validChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    assert.throws(() => buildOpenRouterAuthUrl('javascript:alert(1)', validChallenge));
    assert.throws(() => buildOpenRouterAuthUrl('not-a-url', validChallenge));
    assert.throws(() => buildOpenRouterAuthUrl('http://127.0.0.1:8790/', 'short'));
  });

  it('encodes base64url without padding and extracts OAuth callback codes', () => {
    assert.equal(base64UrlEncode(new Uint8Array([251, 255, 254])), '-__-');
    assert.equal(extractOpenRouterCallbackCode('?code=abc123&state=ok'), 'abc123');
    assert.equal(extractOpenRouterCallbackCode('?foo=bar'), null);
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
});
