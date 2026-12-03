import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import type { DetectedAiProviders } from '../lib/aiAuth';
import {
  KNOWN_LOCAL_CLIS,
  buildAiAuthDiscoverySummary,
  renderDetectedAuthSummaryHtml,
  resolveDetectedProviderPatch,
  sanitizeDiscoveryText,
} from '../lib/aiAuthDiscovery';
import { AI_PROVIDER_DEFAULTS } from '../state/settingsStore';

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
    assert.ok(summary.candidates.some((c) => c.id === 'local-ollama'));
    assert.ok(!summary.candidates.some((c) => c.id === 'cli-ollama'));
    assert.ok(summary.candidates.some((c) => c.id === 'cli-vllm'));
    assert.ok(summary.candidates.some((c) => c.id === 'env-anthropic' && c.isActive));
    assert.ok(summary.candidates.some((c) => c.id === 'env-gemini' && !c.isActive));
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

  it('resolves exact one-click StudioSettings patches for Ollama, vLLM CLI, and env providers', () => {
    const detected: DetectedAiProviders = {
      source: 'env',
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
      hasOpenRouterSessionKey: false,
      sessionStorageOptIn: false,
    });

    const ollamaCand = summary.candidates.find((c) => c.id === 'local-ollama');
    assert.ok(ollamaCand);
    assert.deepEqual(resolveDetectedProviderPatch(ollamaCand), {
      aiProvider: 'ollama',
      aiBaseUrl: AI_PROVIDER_DEFAULTS.ollama.baseUrl,
      aiModelId: 'qwen2.5:14b',
    });

    const vllmCand = summary.candidates.find((c) => c.id === 'cli-vllm');
    assert.ok(vllmCand);
    assert.deepEqual(resolveDetectedProviderPatch(vllmCand), {
      aiProvider: 'ollama',
      aiBaseUrl: 'http://localhost:8000/v1',
      aiModelId: AI_PROVIDER_DEFAULTS.ollama.modelId,
    });

    const openaiCand = summary.candidates.find((c) => c.id === 'env-openai');
    assert.ok(openaiCand);
    assert.deepEqual(resolveDetectedProviderPatch(openaiCand), {
      aiProvider: 'openai',
      aiBaseUrl: AI_PROVIDER_DEFAULTS.openai.baseUrl,
      aiModelId: AI_PROVIDER_DEFAULTS.openai.modelId,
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
});
