import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  OAUTH_STATE_SESSION_KEY,
  PKCE_VERIFIER_SESSION_KEY,
  completePendingOpenRouterOAuth,
  computePkceChallenge,
  consumePkceVerifier,
  detectLocalAiProviders,
  exchangeOpenRouterPkceCode,
  generateOAuthState,
  generatePkceVerifier,
  runDesktopOpenRouterOAuth,
  storeOAuthState,
  storePkceVerifier,
  type DetectedAiProviders,
} from '../aiAuth';
import {
  buildAiAuthDiscoverySummary,
  renderDetectedAuthSummaryHtml,
  resolveDetectedProviderPatch,
  sanitizeDiscoveryText,
  type AiAuthDiscoverySummary,
  type DetectedProviderCandidate,
} from '../aiAuthDiscovery';
import {
  clearAllAiProviderApiKeys,
  clearAiSessionApiKey,
  getAiProviderApiKey,
  settingsStore,
} from '../../state/settingsStore';

function withMemorySessionStorage<T>(fn: (map: Map<string, string>) => Promise<T> | T): Promise<T> {
  const map = new Map<string, string>();
  const prev = (globalThis as Record<string, unknown>).sessionStorage;
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, String(v));
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    },
  });
  return Promise.resolve()
    .then(() => fn(map))
    .finally(() => {
      clearAllAiProviderApiKeys();
      clearAiSessionApiKey();
      settingsStore.reset();
      if (prev === undefined) {
        delete (globalThis as Record<string, unknown>).sessionStorage;
      } else {
        Object.defineProperty(globalThis, 'sessionStorage', {
          configurable: true,
          value: prev,
        });
      }
    });
}

describe('R6 Track 8 PR B: aiAuth & aiAuthDiscovery hardening', () => {
  it('handles malformed, empty, non-JSON, primitive, array, and oversize /api/ai/providers/detect payloads safely without leaking body text', async () => {
    const secretInBody = ['sk', 'or', 'v1', 'leakedbodysecret999999999'].join('-');
    const cases: Array<{ label: string; makeRes: () => Response; pattern: RegExp }> = [
      {
        label: 'empty body',
        makeRes: () => new Response('', { status: 200 }),
        pattern: /empty response/i,
      },
      {
        label: 'whitespace body',
        makeRes: () => new Response('   \n\t  ', { status: 200 }),
        pattern: /empty response/i,
      },
      {
        label: '204 null body',
        makeRes: () => new Response(null, { status: 204 }),
        pattern: /empty response/i,
      },
      {
        label: 'HTML fallback containing secret',
        makeRes: () =>
          new Response(`<html>${secretInBody}</html>`, {
            status: 200,
            headers: { 'content-type': 'text/html' },
          }),
        pattern: /invalid JSON response/i,
      },
      {
        label: 'truncated JSON containing secret',
        makeRes: () => new Response(`{"env_keys":{"anthropic":true,"key":"${secretInBody}`, { status: 200 }),
        pattern: /invalid JSON response/i,
      },
      {
        label: 'JSON null',
        makeRes: () => new Response('null', { status: 200 }),
        pattern: /invalid payload/i,
      },
      {
        label: 'JSON array',
        makeRes: () => new Response('["claude"]', { status: 200 }),
        pattern: /invalid payload/i,
      },
      {
        label: 'JSON primitive string',
        makeRes: () => new Response(`"${secretInBody}"`, { status: 200 }),
        pattern: /invalid payload/i,
      },
      {
        label: 'oversize body (>256 KiB)',
        makeRes: () =>
          new Response(JSON.stringify({ ollama: { reachable: true, models: ['a'.repeat(300_000)] } }), {
            status: 200,
          }),
        pattern: /response too large/i,
      },
    ];

    for (const tc of cases) {
      let caught: Error | null = null;
      try {
        await detectLocalAiProviders(
          'http://127.0.0.1:8790',
          (async () => tc.makeRes()) as typeof fetch,
        );
      } catch (err) {
        caught = err instanceof Error ? err : new Error(String(err));
      }
      assert.ok(caught, `${tc.label} must reject with controlled error`);
      assert.match(caught.message, tc.pattern, `${tc.label} error mismatch: ${caught.message}`);
      assert.ok(!caught.message.includes(secretInBody), `${tc.label} leaked response body secret`);
    }

    // Minimal mock Response with only .json() throwing SyntaxError must not leak raw message
    await assert.rejects(
      () =>
        detectLocalAiProviders(
          'http://127.0.0.1:8790',
          (async () => ({
            ok: true,
            status: 200,
            json: async () => {
              throw new SyntaxError(`Unexpected token '${secretInBody}'`);
            },
          })) as unknown as typeof fetch,
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /invalid JSON response/i);
        assert.ok(!err.message.includes(secretInBody));
        return true;
      },
    );
  });

  it('normalizes partially malformed detect payloads strictly and redacts secret-like model entries', async () => {
    const rawSecret = ['sk', 'ant', 'api03', 'supersecretvalue987654321'].join('-');
    const detected = await detectLocalAiProviders(
      'http://127.0.0.1:8790',
      (async () =>
        new Response(
          JSON.stringify({
            server_env_allowed: 'true',
            env_keys: {
              anthropic: 'false',
              openai: 1,
              gemini: true,
              openrouter: null,
              tng: {},
            },
            local_clis: [
              null,
              42,
              { id: '   ', available: true },
              { id: 123, available: true },
              { id: 'claude', available: 'yes' },
              { id: 'codex', available: true },
            ],
            ollama: {
              reachable: true,
              models: [null, 99, {}, '   ', 'llama3.1:8b', `bad-${rawSecret}`],
            },
          }),
          { status: 200 },
        )) as typeof fetch,
    );

    assert.equal('server_env_allowed' in detected, false);
    assert.deepEqual(detected.env_keys, {
      anthropic: false,
      openai: false,
      gemini: true,
      openrouter: false,
      tng: false,
    });
    assert.deepEqual(detected.local_clis, [
      { id: 'claude', available: false },
      { id: 'codex', available: true },
    ]);
    assert.equal(detected.ollama.reachable, true);
    assert.equal(detected.ollama.models.length, 2);
    assert.equal(detected.ollama.models[0], 'llama3.1:8b');
    assert.ok(!detected.ollama.models[1].includes(rawSecret));
  });

  it('enforces timeout, pre-aborted signals, non-cooperative abort, hanging body cancel, and timer cleanup', async () => {
    const activeTimers = new Set<unknown>();
    const clearedTimers = new Set<unknown>();
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const id = origSetTimeout(fn, ms, ...args);
      activeTimers.add(id);
      return id;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
      if (id !== undefined) clearedTimers.add(id);
      return origClearTimeout(id);
    }) as typeof clearTimeout;

    try {
      // 1. Pre-aborted signal never invokes fetchImpl and starts zero timers
      let called = false;
      const preAborted = new AbortController();
      preAborted.abort(new DOMException('Pre-aborted', 'AbortError'));
      const timersBeforePre = activeTimers.size;
      await assert.rejects(
        () =>
          detectLocalAiProviders(
            'http://127.0.0.1:8790',
            (async () => {
              called = true;
              return new Response('{}', { status: 200 });
            }) as typeof fetch,
            preAborted.signal,
            5_000,
          ),
        /Pre-aborted/,
      );
      assert.equal(called, false);
      assert.equal(activeTimers.size, timersBeforePre);

      // 2. Normal completion clears its timeout timer synchronously
      const timersBeforeOk = activeTimers.size;
      const okData = await detectLocalAiProviders(
        'http://127.0.0.1:8790',
        (async () =>
          new Response(
            JSON.stringify({ env_keys: {}, local_clis: [], ollama: { reachable: false, models: [] } }),
            { status: 200 },
          )) as typeof fetch,
        undefined,
        30_000,
      );
      assert.equal(okData.ollama.reachable, false);
      assert.equal(activeTimers.size, timersBeforeOk + 1);
      const lastTimer = Array.from(activeTimers).at(-1);
      assert.ok(clearedTimers.has(lastTimer), 'timeout timer must be cleared after completion');

      // 3. Stalled fetchImpl ignoring AbortSignal rejects on timeout
      await assert.rejects(
        () =>
          detectLocalAiProviders(
            'http://127.0.0.1:8790',
            (() => new Promise<Response>(() => {})) as typeof fetch,
            undefined,
            25,
          ),
        /timed out/i,
      );

      // 4. Stalled response body stream after HTTP 200 cancels reader on timeout
      let streamCancelled = false;
      const hangingStream = new ReadableStream<Uint8Array>({
        pull() {
          return new Promise(() => {});
        },
        cancel() {
          streamCancelled = true;
        },
      });
      await assert.rejects(
        () =>
          detectLocalAiProviders(
            'http://127.0.0.1:8790',
            (async () => new Response(hangingStream, { status: 200 })) as typeof fetch,
            undefined,
            25,
          ),
        /timed out/i,
      );
      assert.equal(streamCancelled, true, 'hanging response body stream must be cancelled on timeout');

      // 5. External abort still cancels even when fetchImpl ignores signal, and clears timer
      const extAc = new AbortController();
      const timersBeforeExt = activeTimers.size;
      const extPromise = detectLocalAiProviders(
        'http://127.0.0.1:8790',
        (() => new Promise<Response>(() => {})) as typeof fetch,
        extAc.signal,
        30_000,
      );
      extAc.abort();
      await assert.rejects(() => extPromise, (err: unknown) => err instanceof Error && err.name === 'AbortError');
      assert.equal(activeTimers.size, timersBeforeExt + 1);
      assert.ok(clearedTimers.has(Array.from(activeTimers).at(-1)));

      // 6. exchangeOpenRouterPkceCode rejects on timeout and clears timer
      await assert.rejects(
        () =>
          exchangeOpenRouterPkceCode(
            'oauth-code-1234567890',
            'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
            'http://127.0.0.1:8790',
            (() => new Promise<Response>(() => {})) as typeof fetch,
            undefined,
            25,
          ),
        /timed out/i,
      );
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });

  it('prevents secret/token/code/verifier leakage in exchange, callback, and desktop OAuth errors', async () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const state = generateOAuthState(32);
    const longCode = 'oauth-secret-code-1234567890abcdef';
    const apiKey = ['sk', 'or', 'v1', 'neverleakthissecretkey98765'].join('-');
    const jwt = [
      'eyJhbGciOiJIUzI1NiJ9',
      'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
      'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    ].join('.');

    // exchangeOpenRouterPkceCode: rejects empty code/verifier, malformed JSON null, non-string key, and redacts secrets in body.error
    await assert.rejects(
      () => exchangeOpenRouterPkceCode('   ', verifier, 'http://127.0.0.1:8790'),
      /missing required code or verifier/i,
    );
    await assert.rejects(
      () =>
        exchangeOpenRouterPkceCode(
          longCode,
          verifier,
          'http://127.0.0.1:8790',
          (async () => new Response('null', { status: 200 })) as typeof fetch,
        ),
      /OpenRouter OAuth exchange failed \(HTTP 200\)/,
    );
    await assert.rejects(
      () =>
        exchangeOpenRouterPkceCode(
          longCode,
          verifier,
          'http://127.0.0.1:8790',
          (async () => new Response(JSON.stringify({ key: true }), { status: 200 })) as typeof fetch,
        ),
      /OpenRouter OAuth exchange failed \(HTTP 200\)/,
    );
    await assert.rejects(
      () =>
        exchangeOpenRouterPkceCode(
          longCode,
          verifier,
          'http://127.0.0.1:8790',
          (async () =>
            new Response(
              JSON.stringify({
                key: apiKey,
                error: `Rejected key=${apiKey} code=${longCode} verifier=${verifier} Bearer ${jwt} https://cb.example/?code=shortcb&state=${state}`,
              }),
              { status: 401 },
            )) as typeof fetch,
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        for (const leaked of [apiKey, longCode, verifier, jwt, 'shortcb']) {
          assert.ok(!err.message.includes(leaked), `error leaked ${leaked}: ${err.message}`);
        }
        assert.ok(err.message.includes('[redacted]'));
        return true;
      },
    );

    // completePendingOpenRouterOAuth: redacts secrets in ?error_description=... and thrown fetch errors
    await withMemorySessionStorage(async (map) => {
      storePkceVerifier(verifier);
      storeOAuthState(state);
      const errNotices: Array<[string, string | undefined]> = [];
      const res = await completePendingOpenRouterOAuth({
        locationSearch: `?error=invalid_request&error_description=${encodeURIComponent(
          `Bad ${apiKey} ${verifier} ${jwt} code=${longCode}\r\nInjected`,
        )}&state=${encodeURIComponent(state)}`,
        locationHref: 'http://127.0.0.1:8790/?error=invalid_request',
        replaceUrl: () => {},
        onNotify: (t, s) => errNotices.push([t, s]),
      });
      assert.equal(res.status, 'failed');
      if (res.status === 'failed') {
        for (const leaked of [apiKey, verifier, jwt, longCode, '\r', '\n']) {
          assert.ok(!res.error.includes(leaked), `callback error leaked secret/control char: ${res.error}`);
        }
      }
      assert.equal(map.has(PKCE_VERIFIER_SESSION_KEY), false);
      assert.equal(map.has(OAUTH_STATE_SESSION_KEY), false);
      assert.equal(errNotices.length, 1);

      storePkceVerifier(verifier);
      storeOAuthState(state);
      const netRes = await completePendingOpenRouterOAuth({
        locationSearch: `?code=${encodeURIComponent(longCode)}&state=${encodeURIComponent(state)}`,
        locationHref: `http://127.0.0.1:8790/?code=${encodeURIComponent(longCode)}`,
        replaceUrl: () => {},
        fetchImpl: (async () => {
          throw new Error(`POST failed with Authorization: Bearer ${jwt} and ${verifier}`);
        }) as typeof fetch,
      });
      assert.equal(netRes.status, 'failed');
      if (netRes.status === 'failed') {
        assert.ok(!netRes.error.includes(jwt));
        assert.ok(!netRes.error.includes(verifier));
      }
    });
  });

  it('hardens runDesktopOpenRouterOAuth against malformed bridge payloads, timeout, cancel failure, and secret leakage', async () => {
    // 1. Malformed startListener response
    await assert.rejects(
      () =>
        runDesktopOpenRouterOAuth({
          bridge: {
            hasBridge: () => true,
            startListener: async () => null as unknown as { listener_id: string; callback_url: string },
          },
        }),
      /invalid metadata/i,
    );

    // 2. Invalid callback_url cancels started listener even if cancelListener rejects
    let cancelCalledFor = '';
    await assert.rejects(
      () =>
        runDesktopOpenRouterOAuth({
          bridge: {
            hasBridge: () => true,
            startListener: async () => ({ listener_id: 'l-bad-url', callback_url: 'ftp://bad' }),
            cancelListener: async (id) => {
              cancelCalledFor = id ?? '';
              throw new Error('cancel boom');
            },
          },
        }),
      /http or https/i,
    );
    assert.equal(cancelCalledFor, 'l-bad-url');

    // 3. Timeout waiting for awaitCallback cancels started listener cleanly
    let cancelOnTimeout = '';
    await assert.rejects(
      () =>
        runDesktopOpenRouterOAuth({
          timeoutMs: 25,
          bridge: {
            hasBridge: () => true,
            startListener: async () => ({
              listener_id: 'l-timeout',
              callback_url: 'http://127.0.0.1:50005/cb',
            }),
            openExternalUrl: async () => {},
            awaitCallback: () => new Promise(() => {}),
            cancelListener: async (id) => {
              cancelOnTimeout = id ?? '';
            },
          },
        }),
      /timed out/i,
    );
    assert.equal(cancelOnTimeout, 'l-timeout');

    // 4. Malformed callback payload returns failed result instead of throwing
    const badCb = await runDesktopOpenRouterOAuth({
      bridge: {
        hasBridge: () => true,
        startListener: async () => ({
          listener_id: 'l-bad-cb',
          callback_url: 'http://127.0.0.1:50006/cb',
        }),
        openExternalUrl: async () => {},
        awaitCallback: async () => null as unknown as { code: string },
      },
    });
    assert.equal(badCb.status, 'failed');
    if (badCb.status === 'failed') {
      assert.match(badCb.error, /invalid/i);
    }

    // 5. Desktop callback error redacts secrets and auth code
    const leakedKey = ['sk', 'proj', 'desktopsecret1234567890'].join('-');
    const leakedCode = 'desktop-secret-code-1234567890';
    const errCb = await runDesktopOpenRouterOAuth({
      bridge: {
        hasBridge: () => true,
        startListener: async () => ({
          listener_id: 'l-err-cb',
          callback_url: 'http://127.0.0.1:50007/cb',
        }),
        openExternalUrl: async () => {},
        awaitCallback: async () => ({
          error: 'access_denied',
          error_description: `Token ${leakedKey} with code ${leakedCode}`,
          code: leakedCode,
        }),
      },
    });
    assert.equal(errCb.status, 'failed');
    if (errCb.status === 'failed') {
      assert.ok(!errCb.error.includes(leakedKey));
      assert.ok(!errCb.error.includes(leakedCode));
    }

    // 6. Non-finite length inputs to PKCE/state helpers fall back safely; overlong verifier rejected
    assert.equal(generatePkceVerifier(Number.NaN).length, 64);
    assert.equal(generateOAuthState(Number.POSITIVE_INFINITY).length, 32);
    await assert.rejects(() => computePkceChallenge(null as unknown as string), /43 and 128/);
    await withMemorySessionStorage(() => {
      storePkceVerifier('a'.repeat(129));
      assert.equal(consumePkceVerifier(), null);
    });
  });

  it('hardens aiAuthDiscovery against malformed inputs, fail-closed server_env_allowed, and expanded secret redaction', () => {
    const samples = [
      ['ghp', '1234567890abcdef'].join('_'),
      ['github', 'pat', '1234567890abcdef12345'].join('_'),
      ['glpat', 'abcdefghijklmnop1234'].join('-'),
      ['xoxb', '1234567890', 'abcdef'].join('-'),
      ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
      ['Basic', 'dXNlcjpwYXNzd29yZDEyMw=='].join(' '),
      ['basic', 'dXNlcjpwYXNzd29yZDEyMw=='].join(' '),
      ['bearer', 'lowercase_secret_token_123'].join(' '),
      [
        'eyJhbGciOiJIUzI1NiJ9',
        'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
        'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      ].join('.'),
      ['key', 'sk', 'or', 'v1', 'secretkey1234567890'].join('_').replace('key_sk_', 'key_sk-').replace('_or_v1_', '-or-v1-'),
    ];
    for (const secret of samples) {
      const cleaned = sanitizeDiscoveryText(`Failure: ${secret}\r\n`);
      assert.ok(!cleaned.includes(secret), `failed to redact secret: ${secret} -> ${cleaned}`);
      assert.ok(!cleaned.includes('\r') && !cleaned.includes('\n'));
    }
    assert.equal(sanitizeDiscoveryText(null as unknown as string), '');

    // Non-object detected payload is treated as null ("not run yet")
    const badSummary = buildAiAuthDiscoverySummary(
      ['bad'] as unknown as DetectedAiProviders,
      null as unknown as Parameters<typeof buildAiAuthDiscoverySummary>[1],
    );
    assert.equal(badSummary.readyCount, 0);
    assert.match(badSummary.headline, /not run yet/i);

    // Non-boolean server_env_allowed fails closed; non-boolean env_keys/available ignored; Symbol/null models dropped
    const syntheticOllamaSecret = ['sk', 'testsecret123456'].join('-');
    const malformed = {
      source: 'env',
      server_env_allowed: 'true',
      env_keys: { anthropic: true, openai: 'yes', gemini: false, openrouter: false, tng: false },
      local_clis: [null, { id: 'claude', available: 'true' }, { id: 'codex', available: true }],
      ollama: { reachable: true, models: [null, Symbol('bad'), {}, 'qwen2.5:14b', syntheticOllamaSecret] },
    } as unknown as DetectedAiProviders;

    const summary = buildAiAuthDiscoverySummary(malformed, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: false,
      sessionStorageOptIn: false,
      probeError: '   ',
    });
    assert.equal(summary.probeError, null);
    assert.deepEqual(summary.envReadyProviders, []);
    const anthropicEnv = summary.candidates.find((c) => c.id === 'env-anthropic');
    assert.equal(anthropicEnv?.ready, false);
    assert.equal(anthropicEnv?.statusLabel, 'Env Key Locked');
    assert.equal(summary.cliStatuses.find((c) => c.id === 'claude')?.available, false);
    assert.equal(summary.cliStatuses.find((c) => c.id === 'codex')?.available, true);
    const ollamaCand = summary.candidates.find((c) => c.id === 'local-ollama');
    assert.ok(ollamaCand);
    assert.ok(!ollamaCand.detail.includes(syntheticOllamaSecret));
    assert.match(ollamaCand.detail, /qwen2\.5:14b/);

    // resolveDetectedProviderPatch handles unknown providerId gracefully
    const patch = resolveDetectedProviderPatch({
      id: 'x',
      providerId: 'unknown-provider',
      label: 'X',
      statusLabel: 'Ready',
      sourceKind: 'local_ollama',
      ready: true,
      oneClickSelectable: true,
      recommendedModel: '  ',
      recommendedBaseUrl: '',
      detail: '',
      isActive: false,
    } as unknown as DetectedProviderCandidate);
    assert.equal(patch.aiProvider, 'ollama');
    assert.ok(patch.aiBaseUrl);
    assert.ok(patch.aiModelId);

    const htmlLeakSecret = ['sk', 'or', 'v1', 'directhtmlleak12345'].join('-');
    // renderDetectedAuthSummaryHtml handles malformed summary and redacts secrets even if injected directly
    const html = renderDetectedAuthSummaryHtml({
      probing: false,
      probeError: null,
      readyCount: Number.NaN,
      totalChecked: 0,
      hasZeroFrictionOption: true,
      headline: `Check ${htmlLeakSecret}`,
      subline: 'Fallback',
      recommendedCandidate: null,
      candidates: 'not-an-array' as unknown as DetectedProviderCandidate[],
      cliStatuses: [],
      oauthStatus: null as unknown as AiAuthDiscoverySummary['oauthStatus'],
      envReadyProviders: [],
    });
    assert.ok(!html.includes(htmlLeakSecret));
    assert.ok(html.includes('Not Signed In'));
    assert.ok(!html.includes('role="list"'));
    assert.ok(!/\btitle\s*=/.test(html));
  });

  it('keeps desktop abort scope alive through exchange, rejects external ReadableStream abort cleanly, and redacts JSON/auth/URL-encoded secrets', async () => {
    // 1. runDesktopOpenRouterOAuth: external abort after callback arrives cancels the in-flight exchange and never persists a key
    await withMemorySessionStorage(async () => {
      const extAc = new AbortController();
      let exchangeSawAbort = false;
      let capturedState = '';
      let resolveExchangeStarted!: () => void;
      const exchangeStarted = new Promise<void>((r) => {
        resolveExchangeStarted = r;
      });
      const persistedKey = ['sk', 'or', 'v1', 'shouldnotpersist12345'].join('-');

      const desktopPromise = runDesktopOpenRouterOAuth({
        signal: extAc.signal,
        timeoutMs: 30_000,
        bridge: {
          hasBridge: () => true,
          startListener: async () => ({
            listener_id: 'l-post-cb-abort',
            callback_url: 'http://127.0.0.1:50008/cb',
          }),
          openExternalUrl: async (url) => {
            capturedState = new URL(url).searchParams.get('state') ?? '';
          },
          awaitCallback: async () => ({
            code: 'cb-code-1234567890',
            state: capturedState,
          }),
        },
        fetchImpl: ((_url, init) => {
          resolveExchangeStarted();
          return new Promise<Response>((resolve) => {
            init?.signal?.addEventListener('abort', () => {
              exchangeSawAbort = true;
            });
            setTimeout(() => {
              resolve(new Response(JSON.stringify({ key: persistedKey }), { status: 200 }));
            }, 15);
          });
        }) as typeof fetch,
      });

      await exchangeStarted;
      extAc.abort(new DOMException('User cancelled post-callback', 'AbortError'));
      await assert.rejects(
        () => desktopPromise,
        (err: unknown) => err instanceof Error && err.name === 'AbortError',
      );
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(exchangeSawAbort, true, 'exchange request must observe external abort after callback');
      assert.equal(getAiProviderApiKey('openrouter'), undefined);
    });

    // 1b. runDesktopOpenRouterOAuth caps nested exchange timeout at DEFAULT_EXCHANGE_TIMEOUT_MS (15s) instead of 300s desktop default
    await withMemorySessionStorage(async () => {
      const scheduledDelays: number[] = [];
      const origSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        if (typeof ms === 'number') scheduledDelays.push(ms);
        return origSetTimeout(fn, ms, ...args);
      }) as typeof setTimeout;
      try {
        let capturedState = '';
        const okKey = ['sk', 'or', 'v1', 'validcappedkey123456'].join('-');
        const res = await runDesktopOpenRouterOAuth({
          bridge: {
            hasBridge: () => true,
            startListener: async () => ({
              listener_id: 'l-cap-check',
              callback_url: 'http://127.0.0.1:50010/cb',
            }),
            openExternalUrl: async (url) => {
              capturedState = new URL(url).searchParams.get('state') ?? '';
            },
            awaitCallback: async () => ({
              code: 'cb-code-cap-1234567890',
              state: capturedState,
            }),
          },
          fetchImpl: (async () =>
            new Response(JSON.stringify({ key: okKey }), { status: 200 })) as typeof fetch,
        });
        assert.equal(res.status, 'completed');
        assert.ok(scheduledDelays.includes(300_000), 'outer desktop flow uses 300s default');
        assert.ok(scheduledDelays.includes(15_000), 'nested exchange must be capped at 15s');
      } finally {
        globalThis.setTimeout = origSetTimeout;
      }
    });

    // 2. runDesktopOpenRouterOAuth: overall deadline applies during exchange even if exchange timeout cap is larger
    await withMemorySessionStorage(async () => {
      let capturedState = '';
      await assert.rejects(
        () =>
          runDesktopOpenRouterOAuth({
            timeoutMs: 30,
            bridge: {
              hasBridge: () => true,
              startListener: async () => ({
                listener_id: 'l-exchange-deadline',
                callback_url: 'http://127.0.0.1:50009/cb',
              }),
              openExternalUrl: async (url) => {
                capturedState = new URL(url).searchParams.get('state') ?? '';
              },
              awaitCallback: async () => ({
                code: 'cb-code-deadline-123456',
                state: capturedState,
              }),
            },
            fetchImpl: (() => new Promise<Response>(() => {})) as typeof fetch,
          }),
        (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
      );
    });

    // 3. External abort on a real ReadableStream (with and without partial chunk) rejects with AbortError instead of empty/invalid JSON
    for (const emitPartialChunk of [false, true]) {
      const extAc = new AbortController();
      let streamCanceled = false;
      let pullCount = 0;
      let resolveStreamReading!: () => void;
      const streamReading = new Promise<void>((r) => {
        resolveStreamReading = r;
      });

      const realStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pullCount += 1;
            if (emitPartialChunk && pullCount === 1) {
              controller.enqueue(new TextEncoder().encode('{"env_keys":'));
              return;
            }
            resolveStreamReading();
            return new Promise(() => {});
          },
          cancel() {
            streamCanceled = true;
          },
        },
        { highWaterMark: 0 },
      );

      const detectPromise = detectLocalAiProviders(
        'http://127.0.0.1:8790',
        (async () => new Response(realStream, { status: 200 })) as typeof fetch,
        extAc.signal,
        30_000,
      );

      await streamReading;
      extAc.abort(new DOMException('Stream aborted externally', 'AbortError'));
      await assert.rejects(
        () => detectPromise,
        (err: unknown) => err instanceof Error && err.name === 'AbortError',
      );
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(streamCanceled, true);
    }

    // 4. res.text() fallback checks UTF-8 byte length (>256 KiB even when UTF-16 length <= 256K)
    const multibyteText = JSON.stringify({ data: 'é'.repeat(200_000) }); // 200k code units, >400k UTF-8 bytes
    assert.ok(multibyteText.length < 256 * 1024);
    await assert.rejects(
      () =>
        detectLocalAiProviders(
          'http://127.0.0.1:8790',
          (async () => ({
            ok: true,
            status: 200,
            text: async () => multibyteText,
          })) as unknown as typeof fetch,
        ),
      /response too large/i,
    );

    // 5. exchangeOpenRouterPkceCode surfaces descriptive reason on HTTP 200 invalid JSON
    await assert.rejects(
      () =>
        exchangeOpenRouterPkceCode(
          'oauth-code-1234567890',
          'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
          'http://127.0.0.1:8790',
          (async () => new Response('<html>bad</html>', { status: 200 })) as typeof fetch,
        ),
      /invalid JSON response/i,
    );

    // 6. sanitizeDiscoveryText closes JSON-quoted, Authorization scheme, lowercase bearer/basic, and URL-encoded query gaps
    const jsonSecrets = JSON.stringify({
      access_token: 'tok_json_secret_1',
      api_key: 'ak_json_secret_2',
      code_verifier: 'cv_json_secret_3',
      ok: true,
    });
    const cleanedJson = sanitizeDiscoveryText(jsonSecrets);
    for (const leaked of ['tok_json_secret_1', 'ak_json_secret_2', 'cv_json_secret_3']) {
      assert.ok(!cleanedJson.includes(leaked), `JSON secret leaked: ${cleanedJson}`);
    }
    assert.ok(cleanedJson.includes('"ok":true'), `Non-secret field corrupted: ${cleanedJson}`);

    const escapedJson = JSON.stringify(jsonSecrets);
    const cleanedEscapedJson = sanitizeDiscoveryText(escapedJson);
    for (const leaked of ['tok_json_secret_1', 'ak_json_secret_2', 'cv_json_secret_3']) {
      assert.ok(!cleanedEscapedJson.includes(leaked), `Escaped JSON secret leaked: ${cleanedEscapedJson}`);
    }

    const authHeader = sanitizeDiscoveryText('Header Authorization: token my_real_token_123, status=401');
    assert.ok(!authHeader.includes('my_real_token_123'), `Auth header leaked: ${authHeader}`);
    assert.ok(authHeader.includes('status=401'), `Trailing non-secret clobbered: ${authHeader}`);

    const lowercaseBearer = sanitizeDiscoveryText('failed with bearer my_lowercase_token_abc and basic configuration');
    assert.ok(!lowercaseBearer.includes('my_lowercase_token_abc'), `Lowercase bearer leaked: ${lowercaseBearer}`);
    assert.ok(lowercaseBearer.includes('basic configuration'), `Normal prose clobbered: ${lowercaseBearer}`);

    const encodedQuery = sanitizeDiscoveryText(
      'redirect=https%3A%2F%2Fcb.example%2F%3Fcode%3Dshort9%26state%3Dst12',
    );
    assert.ok(!encodedQuery.includes('short9'), `URL-encoded short code leaked: ${encodedQuery}`);
    assert.ok(!encodedQuery.includes('st12'), `URL-encoded short state leaked: ${encodedQuery}`);
  });
});
