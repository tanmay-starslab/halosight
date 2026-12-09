import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

import { AgentDashboardModal } from '../components/AgentDashboardModal';
import { SettingsModal } from '../components/SettingsModal';
import {
  OAUTH_STATE_SESSION_KEY,
  PKCE_VERIFIER_SESSION_KEY,
  type DetectedAiProviders,
} from '../lib/aiAuth';
import {
  KNOWN_LOCAL_CLIS,
  buildAiAuthDiscoverySummary,
  renderDetectedAuthSummaryHtml,
  resolveDetectedProviderPatch,
  sanitizeDiscoveryText,
} from '../lib/aiAuthDiscovery';
import {
  AI_PROVIDER_DEFAULTS,
  clearAllAiProviderApiKeys,
  setAiKeyStorageMode,
  setAiProviderApiKey,
  settingsStore,
} from '../state/settingsStore';

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

describe('Wave 89B: Zero-Friction AI Auth Discovery Summary', () => {
  it('summarizes OAuth session, local Ollama models, server env keys, and all 5 local CLIs', () => {
    const detected: DetectedAiProviders = {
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
        { id: 'vllm', available: true },
      ],
      ollama: {
        reachable: true,
        models: ['llama3.1:8b', 'qwen2.5:14b'],
      },
    };

    const summary = buildAiAuthDiscoverySummary(detected, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: true,
      sessionStorageOptIn: true,
      useServerEnv: true,
    });

    assert.equal(summary.hasZeroFrictionOption, true);
    assert.equal(summary.oauthStatus.connected, true);
    assert.equal(summary.oauthStatus.storageMode, 'session');
    assert.deepEqual(summary.envReadyProviders, ['anthropic', 'gemini']);

    // All 5 local CLIs tracked in deterministic order
    assert.deepEqual(
      summary.cliStatuses.map((c) => c.id),
      ['claude', 'codex', 'gemini', 'ollama', 'vllm'],
    );
    assert.equal(summary.cliStatuses.find((c) => c.id === 'vllm')?.available, true);
    assert.equal(summary.cliStatuses.find((c) => c.id === 'codex')?.available, false);

    // OAuth session takes top recommendation priority when connected
    assert.equal(summary.recommendedCandidate?.id, 'oauth-openrouter');

    // Ollama CLI card is deduplicated when loopback Ollama server is already reachable
    assert.ok(summary.candidates.some((c) => c.id === 'local-ollama' && c.ready && c.oneClickSelectable));
    assert.ok(!summary.candidates.some((c) => c.id === 'cli-ollama'));
    // Local CLI entries are informational (not ready/one-click-selectable without a running HTTP endpoint/credential)
    assert.ok(summary.candidates.some((c) => c.id === 'cli-vllm' && !c.ready && !c.oneClickSelectable));
    assert.ok(summary.candidates.some((c) => c.id === 'env-anthropic' && c.isActive && c.ready));
    assert.ok(summary.candidates.some((c) => c.id === 'env-gemini' && !c.isActive && c.ready));
    // readyCount counts only truly ready, one-click-selectable providers (oauth + ollama + 2 env keys = 4)
    assert.equal(summary.readyCount, 4);
  });

  it('does not advertise CLI-only PATH binaries as ready or one-click selectable', () => {
    const detected: DetectedAiProviders = {
      source: 'env',
      server_env_allowed: false,
      env_keys: {
        anthropic: false,
        openai: false,
        gemini: false,
        openrouter: false,
        tng: false,
      },
      local_clis: [
        { id: 'claude', available: true },
        { id: 'codex', available: true },
        { id: 'gemini', available: true },
        { id: 'ollama', available: true },
        { id: 'vllm', available: true },
      ],
      ollama: {
        reachable: false,
        models: [],
      },
    };

    const summary = buildAiAuthDiscoverySummary(detected, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: false,
      sessionStorageOptIn: false,
    });

    assert.equal(summary.readyCount, 0);
    assert.equal(summary.hasZeroFrictionOption, false);
    assert.equal(summary.recommendedCandidate, null);
    assert.ok(summary.candidates.every((c) => !c.ready && !c.oneClickSelectable));

    const html = renderDetectedAuthSummaryHtml(summary);
    assert.ok(!html.includes('data-action="use-detected-provider"'));
    assert.ok(html.includes('CLI Detected'));
    assert.ok(html.includes('Manual Setup'));
  });

  it('locks server env candidates when server_env_allowed is false and suppresses stale results on probeError', () => {
    const detected: DetectedAiProviders = {
      source: 'env',
      server_env_allowed: false,
      env_keys: {
        anthropic: true,
        openai: false,
        gemini: false,
        openrouter: false,
        tng: false,
      },
      local_clis: [],
      ollama: {
        reachable: false,
        models: [],
      },
    };

    const lockedSummary = buildAiAuthDiscoverySummary(detected, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: false,
      sessionStorageOptIn: false,
    });
    assert.equal(lockedSummary.readyCount, 0);
    assert.deepEqual(lockedSummary.envReadyProviders, []);
    const lockedEnv = lockedSummary.candidates.find((c) => c.id === 'env-anthropic');
    assert.ok(lockedEnv);
    assert.equal(lockedEnv.ready, false);
    assert.equal(lockedEnv.oneClickSelectable, false);
    assert.equal(lockedEnv.statusLabel, 'Env Key Locked');

    // Stale detected payload must be suppressed when probeError is set
    const staleFailed = buildAiAuthDiscoverySummary(
      {
        ...detected,
        server_env_allowed: true,
        ollama: { reachable: true, models: ['llama3.1:8b'] },
      },
      {
        activeProvider: 'anthropic',
        hasOpenRouterSessionKey: false,
        sessionStorageOptIn: false,
        probeError: 'Local provider detection unavailable (server offline).',
      },
    );
    assert.equal(staleFailed.readyCount, 0);
    assert.equal(staleFailed.candidates.length, 0);
    assert.match(staleFailed.headline, /offline/i);
  });

  it('prioritizes local Ollama with models over server env keys when OAuth is not signed in', () => {
    const detected: DetectedAiProviders = {
      source: 'env',
      env_keys: {
        anthropic: true,
        openai: true,
        gemini: false,
        openrouter: false,
        tng: false,
      },
      local_clis: [{ id: 'claude', available: true }],
      ollama: {
        reachable: true,
        models: ['deepseek-r1:14b'],
      },
    };

    const summary = buildAiAuthDiscoverySummary(detected, {
      activeProvider: 'openai',
      hasOpenRouterSessionKey: false,
      sessionStorageOptIn: false,
    });

    assert.equal(summary.oauthStatus.connected, false);
    assert.equal(summary.oauthStatus.storageMode, 'none');
    assert.equal(summary.recommendedCandidate?.id, 'local-ollama');
    assert.equal(summary.recommendedCandidate?.recommendedModel, 'deepseek-r1:14b');
  });

  it('degrades gracefully when detection is null, probing, or server offline', () => {
    const initial = buildAiAuthDiscoverySummary(null, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: false,
      sessionStorageOptIn: false,
    });
    assert.equal(initial.hasZeroFrictionOption, false);
    assert.equal(initial.readyCount, 0);
    assert.equal(initial.recommendedCandidate, null);
    assert.equal(initial.cliStatuses.length, KNOWN_LOCAL_CLIS.length);

    const probing = buildAiAuthDiscoverySummary(null, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: false,
      sessionStorageOptIn: false,
      probing: true,
    });
    assert.equal(probing.probing, true);
    assert.match(probing.headline, /Checking local providers/i);

    const offline = buildAiAuthDiscoverySummary(null, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: false,
      sessionStorageOptIn: false,
      probeError: 'Local provider detection unavailable (server offline).',
    });
    assert.equal(offline.probeError, 'Local provider detection unavailable (server offline).');
    assert.match(offline.headline, /offline/i);
  });

  it('resolves exact one-click StudioSettings patches including aiUseServerEnv propagation', () => {
    const detected: DetectedAiProviders = {
      source: 'env',
      server_env_allowed: true,
      env_keys: {
        anthropic: false,
        openai: true,
        gemini: false,
        openrouter: false,
        tng: false,
      },
      local_clis: [{ id: 'vllm', available: true }],
      ollama: {
        reachable: true,
        models: ['qwen2.5:14b'],
      },
    };

    const summary = buildAiAuthDiscoverySummary(detected, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: true,
      sessionStorageOptIn: false,
    });

    const oauthCand = summary.candidates.find((c) => c.id === 'oauth-openrouter');
    assert.ok(oauthCand);
    assert.deepEqual(resolveDetectedProviderPatch(oauthCand), {
      aiProvider: 'openrouter',
      aiBaseUrl: AI_PROVIDER_DEFAULTS.openrouter.baseUrl,
      aiModelId: AI_PROVIDER_DEFAULTS.openrouter.modelId,
      aiUseServerEnv: false,
    });

    const ollamaCand = summary.candidates.find((c) => c.id === 'local-ollama');
    assert.ok(ollamaCand);
    assert.deepEqual(resolveDetectedProviderPatch(ollamaCand), {
      aiProvider: 'ollama',
      aiBaseUrl: AI_PROVIDER_DEFAULTS.ollama.baseUrl,
      aiModelId: 'qwen2.5:14b',
      aiUseServerEnv: false,
    });

    const openaiCand = summary.candidates.find((c) => c.id === 'env-openai');
    assert.ok(openaiCand);
    assert.deepEqual(resolveDetectedProviderPatch(openaiCand), {
      aiProvider: 'openai',
      aiBaseUrl: AI_PROVIDER_DEFAULTS.openai.baseUrl,
      aiModelId: AI_PROVIDER_DEFAULTS.openai.modelId,
      aiUseServerEnv: true,
    });
  });

  it('redacts secret-like tokens and renders safe Calm Graphite HTML without title=, dots, or emojis', () => {
    const rawSecret = 'sk-or-v1-supersecretkey1234567890';
    const sanitized = sanitizeDiscoveryText(
      `Bearer eyJhbGciOiJIUzI1NiJ9 ${rawSecret} \u00b7 AIzaSyD1234567890abcdef123456`,
    );
    assert.ok(!sanitized.includes(rawSecret));
    assert.ok(!sanitized.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.ok(!sanitized.includes('AIzaSyD1234567890abcdef123456'));
    assert.ok(!sanitized.includes('\u00b7'));

    const detected: DetectedAiProviders = {
      source: 'env',
      env_keys: {
        anthropic: true,
        openai: false,
        gemini: false,
        openrouter: false,
        tng: false,
      },
      local_clis: [
        { id: 'claude', available: true },
        { id: 'vllm', available: true },
      ],
      ollama: {
        reachable: true,
        models: ['<script>alert(1)</script>', rawSecret],
      },
    };

    const summary = buildAiAuthDiscoverySummary(detected, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: true,
      sessionStorageOptIn: false,
      useServerEnv: true,
    });
    const html = renderDetectedAuthSummaryHtml(summary);

    assert.ok(html.includes('Detected Local Providers &amp; Sign-In Status'));
    assert.ok(html.includes('data-action="use-detected-provider"'));
    assert.ok(html.includes('Use Detected Provider'));
    assert.ok(html.includes('data-active-detected-provider="env-anthropic"'));
    assert.ok(!html.includes('<script>'), 'Model names must be HTML-escaped');
    assert.ok(!html.includes(rawSecret), 'Secret-like tokens must never render in UI HTML');
    assert.ok(!/\btitle\s*=/.test(html), 'Zero raw title= attributes allowed');
    assert.ok(!html.includes('\u00b7'), 'Zero middle-dot separators allowed');
    assert.ok(!html.includes('\u2022'), 'Zero bullet separators allowed');
    assert.ok(!EMOJI_RE.test(html), 'Zero emojis allowed');
  });

  it('enforces SettingsModal, CSS, and server wiring invariants for Wave 89B', () => {
    const discoverySrc = readFileSync(resolve(process.cwd(), 'src/lib/aiAuthDiscovery.ts'), 'utf8');
    const modalSrc = readFileSync(
      resolve(process.cwd(), 'src/components/SettingsModal.ts'),
      'utf8',
    );
    const cssSrc = readFileSync(
      resolve(process.cwd(), 'src/styles/settings-modal.css'),
      'utf8',
    );
    const serverSrc = readFileSync(
      resolve(process.cwd(), '../crates/cgs-server/src/ai_workspace.rs'),
      'utf8',
    );

    assert.ok(
      modalSrc.includes('data-slot="ai-auth-discovery-summary"'),
      'SettingsModal must mount the Detected Local Providers & Sign-In Status container',
    );
    assert.ok(
      modalSrc.includes('data-detect-badge="vllm"'),
      'SettingsModal must include the vLLM CLI badge',
    );
    assert.ok(
      modalSrc.includes('use-detected-provider'),
      'SettingsModal must wire 1-click Use Detected Provider selection',
    );
    assert.ok(
      modalSrc.includes('resolveDetectedProviderPatch('),
      'SettingsModal must apply patches via resolveDetectedProviderPatch',
    );
    assert.ok(
      modalSrc.includes('use_server_env: true'),
      'SettingsModal must propagate use_server_env when testing server-env providers',
    );
    assert.ok(
      modalSrc.includes('this.lastDetected = null;'),
      'SettingsModal must clear stale lastDetected on failed probe',
    );
    assert.ok(
      serverSrc.includes('["claude", "codex", "gemini", "ollama", "vllm"]'),
      'cgs-server ALLOWED_LOCAL_CLIS must detect claude, codex, gemini, ollama, and vllm',
    );
    assert.ok(
      cssSrc.includes('.settings-auth-discovery'),
      'settings-modal.css must define Calm Graphite discovery summary styles',
    );
    assert.ok(
      !/\btitle\s*=\s*["']/.test(discoverySrc),
      'aiAuthDiscovery.ts must not emit raw title= attributes',
    );
    for (const [name, src] of [
      ['aiAuthDiscovery.ts', discoverySrc],
      ['SettingsModal.ts', modalSrc],
      ['settings-modal.css', cssSrc],
    ] as const) {
      assert.ok(!src.includes('\u00b7'), `${name} must not contain U+00B7 middle dots`);
      assert.ok(!src.includes('\u2022'), `${name} must not contain U+2022 bullets`);
    }
  });

  it('distinguishes device (localStorage), session (sessionStorage), and memory storage modes and omits role="list" on empty state', () => {
    const deviceSummary = buildAiAuthDiscoverySummary(null, {
      activeProvider: 'openrouter',
      hasOpenRouterSessionKey: true,
      openRouterStorageMode: 'device',
      sessionStorageOptIn: false,
    });
    assert.equal(deviceSummary.oauthStatus.storageMode, 'device');
    assert.equal(deviceSummary.oauthStatus.label, 'Saved Key (Device)');
    const deviceCand = deviceSummary.candidates.find((c) => c.id === 'oauth-openrouter');
    assert.equal(deviceCand?.statusLabel, 'Device Ready');
    assert.match(deviceCand?.detail ?? '', /localStorage/);

    const sessionSummary = buildAiAuthDiscoverySummary(null, {
      activeProvider: 'openrouter',
      hasOpenRouterSessionKey: true,
      openRouterStorageMode: 'session',
      sessionStorageOptIn: true,
    });
    assert.equal(sessionSummary.oauthStatus.storageMode, 'session');
    assert.equal(
      sessionSummary.candidates.find((c) => c.id === 'oauth-openrouter')?.statusLabel,
      'Session Ready',
    );

    const memorySummary = buildAiAuthDiscoverySummary(null, {
      activeProvider: 'openrouter',
      hasOpenRouterSessionKey: true,
      openRouterStorageMode: 'memory',
      sessionStorageOptIn: false,
    });
    assert.equal(memorySummary.oauthStatus.storageMode, 'memory');
    assert.equal(
      memorySummary.candidates.find((c) => c.id === 'oauth-openrouter')?.statusLabel,
      'Memory Ready',
    );

    // Empty state must never place .settings-auth-discovery-empty inside role="list"
    const emptySummary = buildAiAuthDiscoverySummary(null, {
      activeProvider: 'anthropic',
      hasOpenRouterSessionKey: false,
      sessionStorageOptIn: false,
    });
    const emptyHtml = renderDetectedAuthSummaryHtml(emptySummary);
    assert.ok(emptyHtml.includes('settings-auth-discovery-empty'));
    assert.ok(!emptyHtml.includes('role="list"'), 'empty discovery summary must omit role="list"');

    const nonEmptyHtml = renderDetectedAuthSummaryHtml(deviceSummary);
    assert.ok(nonEmptyHtml.includes('role="list"'));
    assert.ok(nonEmptyHtml.includes('role="listitem"'));
  });

  it('SettingsModal and AgentDashboardModal DOM integration: detection, abort on close, server_env_allowed, device mode, and Tauri OAuth', async () => {
    async function withDom<T>(url: string, fn: (win: Window) => Promise<T>): Promise<T> {
      const prev = {
        window: (globalThis as Record<string, unknown>).window,
        document: (globalThis as Record<string, unknown>).document,
        HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
        HTMLButtonElement: (globalThis as Record<string, unknown>).HTMLButtonElement,
        HTMLInputElement: (globalThis as Record<string, unknown>).HTMLInputElement,
        HTMLSelectElement: (globalThis as Record<string, unknown>).HTMLSelectElement,
        CustomEvent: (globalThis as Record<string, unknown>).CustomEvent,
        localStorage: (globalThis as Record<string, unknown>).localStorage,
        sessionStorage: (globalThis as Record<string, unknown>).sessionStorage,
        requestAnimationFrame: (globalThis as Record<string, unknown>).requestAnimationFrame,
        fetch: globalThis.fetch,
      };
      const win = new Window({ url });
      Object.assign(globalThis, {
        window: win,
        document: win.document,
        HTMLElement: win.HTMLElement,
        HTMLButtonElement: win.HTMLButtonElement,
        HTMLInputElement: win.HTMLInputElement,
        HTMLSelectElement: win.HTMLSelectElement,
        CustomEvent: win.CustomEvent,
        localStorage: win.localStorage,
        sessionStorage: win.sessionStorage,
        requestAnimationFrame: (cb: FrameRequestCallback) => {
          cb(0);
          return 1;
        },
      });
      try {
        return await fn(win);
      } finally {
        clearAllAiProviderApiKeys();
        settingsStore.reset();
        Object.assign(globalThis, prev);
        win.close();
      }
    }

    // 1. SettingsModal: server_env_allowed: false locks Env pill & cards; allowed server env lights up active provider card;
    //    device-saved OpenRouter key renders Device Ready; close() aborts in-flight probe cleanly.
    await withDom('http://localhost:5173/', async () => {
      clearAllAiProviderApiKeys();
      settingsStore.reset();
      const notices: Array<[string, string | undefined]> = [];

      let resolveDetect!: (res: Response) => void;
      let detectCallCount = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.endsWith('/api/ai/providers/detect')) {
          detectCallCount += 1;
          if (detectCallCount === 1) {
            return new Promise<Response>((resolveFn, rejectFn) => {
              resolveDetect = resolveFn;
              init?.signal?.addEventListener('abort', () => {
                rejectFn(new DOMException('Aborted', 'AbortError'));
              });
            });
          }
          return new Response(
            JSON.stringify({
              source: 'env',
              server_env_allowed: false,
              env_keys: {
                anthropic: true,
                openai: false,
                gemini: false,
                openrouter: false,
                tng: false,
              },
              local_clis: [],
              ollama: { reachable: false, models: [] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      const modal = new SettingsModal({
        onNotify: (t, s) => notices.push([t, s]),
      });
      document.body.appendChild(modal.el);

      // Click detect-local-ai while pending, then close() -> probing state must clear
      modal.open('ai_providers');
      await new Promise((r) => setTimeout(r, 10));
      const probingBox = modal.el.querySelector('[data-auth-discovery-state]');
      assert.equal(probingBox?.getAttribute('data-auth-discovery-state'), 'probing');

      modal.close({ silent: true });
      const afterAbortBox = modal.el.querySelector('[data-auth-discovery-state]');
      assert.notEqual(
        afterAbortBox?.getAttribute('data-auth-discovery-state'),
        'probing',
        'abortDetectProbe on close() must clear probing state',
      );
      void resolveDetect;

      // Second detection returning server_env_allowed: false
      const detectBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="detect-local-ai"]');
      detectBtn?.click();
      await new Promise((r) => setTimeout(r, 20));

      const envPill = modal.el.querySelector<HTMLElement>('[data-detect-badge="env"]');
      assert.ok(envPill);
      assert.equal(envPill.classList.contains('is-on'), false);
      assert.equal(envPill.classList.contains('is-off'), true);
      assert.match(envPill.textContent ?? '', /Env Locked/);

      // When aiUseServerEnv is true and server env is allowed (before locked detect), card shows Server env
      (modal as unknown as { lastDetected: DetectedAiProviders | null }).lastDetected = {
        source: 'env',
        server_env_allowed: true,
        env_keys: { anthropic: true, openai: false, gemini: false, openrouter: false, tng: false },
        local_clis: [],
        ollama: { reachable: false, models: [] },
      };
      (modal as unknown as { renderAuthDiscoverySummary: (p?: boolean) => void }).renderAuthDiscoverySummary(false);
      const useBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="use-detected-provider"]');
      assert.ok(useBtn, 'Allowed server env provider must render Use Detected Provider button');
      useBtn.click();
      assert.equal(settingsStore.get().aiUseServerEnv, true);
      assert.equal(
        modal.el.querySelector('[data-ai-provider-status="anthropic"]')?.textContent,
        'Server env',
      );
      assert.equal(
        modal.el
          .querySelector('[data-ai-provider-dot="anthropic"]')
          ?.classList.contains('is-ready'),
        true,
      );

      // Device-saved OpenRouter key must label as Device Ready, not Memory Ready
      setAiKeyStorageMode('openrouter', 'device');
      setAiProviderApiKey('openrouter', 'sk-or-v1-device-saved-12345', 'device');
      settingsStore.update({ aiProvider: 'openrouter', aiUseServerEnv: false });
      const discoveryText =
        modal.el.querySelector('[data-slot="ai-auth-discovery-summary"]')?.textContent ?? '';
      assert.match(discoveryText, /Device Ready/);
      assert.match(discoveryText, /Saved Key \(Device\)/);
      assert.doesNotMatch(discoveryText, /Memory Ready/);

      modal.destroy();
    });

    // 2. SettingsModal in tauri://localhost without bridge: no orphaned verifier/state, no false Web Crypto toast
    await withDom('tauri://localhost/', async () => {
      clearAllAiProviderApiKeys();
      settingsStore.reset();
      const notices: Array<[string, string | undefined]> = [];
      const modal = new SettingsModal({
        onNotify: (t, s) => notices.push([t, s]),
      });
      document.body.appendChild(modal.el);

      const oauthBtn = modal.el.querySelector<HTMLButtonElement>(
        '[data-action="openrouter-oauth-signin"]',
      );
      assert.ok(oauthBtn);
      oauthBtn.click();
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(sessionStorage.getItem(PKCE_VERIFIER_SESSION_KEY), null);
      assert.equal(sessionStorage.getItem(OAUTH_STATE_SESSION_KEY), null);
      assert.equal(notices.length, 1);
      assert.equal(notices[0][0], 'OpenRouter OAuth unavailable');
      assert.doesNotMatch(notices[0][1] ?? '', /Web Crypto API is required/i);
      assert.match(notices[0][1] ?? '', /desktop loopback callback bridge/i);

      modal.destroy();
    });

    // 3. AgentDashboardModal with server_env_allowed: false must keep useServerEnv=false
    await withDom('http://localhost:5173/', async () => {
      clearAllAiProviderApiKeys();
      settingsStore.reset();
      settingsStore.update({ aiProvider: 'anthropic', aiUseServerEnv: true });

      const modal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: (async (input: RequestInfo | URL) => {
          const u = String(input);
          if (u.endsWith('/api/ai/providers/detect')) {
            return new Response(
              JSON.stringify({
                source: 'env',
                server_env_allowed: false,
                env_keys: {
                  anthropic: true,
                  openai: true,
                  gemini: false,
                  openrouter: false,
                  tng: false,
                },
                local_clis: [],
                ollama: { reachable: false, models: [] },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify({ tasks: [], artifacts: [], skills: [], automations: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }) as typeof fetch,
      });

      await (modal as unknown as { refreshAll: () => Promise<void> }).refreshAll();
      assert.equal(
        (modal as unknown as { useServerEnv: boolean }).useServerEnv,
        false,
        'AgentDashboardModal must keep useServerEnv=false when server_env_allowed is false',
      );

      settingsStore.update({ aiFallbackProvider: 'openai', aiUseServerEnv: true });
      const fallback = (
        modal as unknown as {
          resolveFallbackProviderConfig: (p: string) => { useServerEnv: boolean } | null;
        }
      ).resolveFallbackProviderConfig('anthropic');
      assert.equal(
        fallback,
        null,
        'Fallback env provider must not be selected when server_env_allowed is false and no key exists',
      );
    });
  });
});
