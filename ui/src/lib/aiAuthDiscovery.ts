/**
 * Zero-Friction AI Auth Discovery & Sign-In Status Summary (Wave 89B).
 *
 * Pure, zero-secret-leakage helper that summarizes detected local CLIs
 * (`claude`, `codex`, `gemini`, `ollama`, `vllm`), server environment keys,
 * local Ollama loopback endpoints, and active OAuth/session sign-in status
 * for one-click selection inside the Settings AI tab.
 *
 * Security & UI invariants:
 * - Never reads, logs, or renders raw API keys, OAuth codes, or bearer tokens.
 * - Zero raw `title=` attributes, zero middle-dot / bullet separators, zero emojis.
 * - All dynamic values are HTML-escaped before rendering.
 */

import {
  AI_PROVIDER_DEFAULTS,
  type AiProviderId,
  type EffectiveAiKeyStorageMode,
  type StudioSettings,
} from '../state/settingsStore';
import type { DetectedAiProviders } from './aiAuth';

export type DetectedAuthSourceKind =
  | 'oauth_session'
  | 'env_key'
  | 'local_ollama'
  | 'local_cli';

export interface LocalCliDescriptor {
  id: 'claude' | 'codex' | 'gemini' | 'ollama' | 'vllm';
  label: string;
  providerId: AiProviderId;
  recommendedBaseUrl: string;
  recommendedModel: string;
  detailWhenReady: string;
}

export const KNOWN_LOCAL_CLIS: readonly LocalCliDescriptor[] = [
  {
    id: 'claude',
    label: 'Claude CLI',
    providerId: 'anthropic',
    recommendedBaseUrl: AI_PROVIDER_DEFAULTS.anthropic.baseUrl,
    recommendedModel: AI_PROVIDER_DEFAULTS.anthropic.modelId,
    detailWhenReady: 'Installed on PATH (configure API key, OAuth, or server env for HTTP proxy)',
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    providerId: 'openai',
    recommendedBaseUrl: AI_PROVIDER_DEFAULTS.openai.baseUrl,
    recommendedModel: AI_PROVIDER_DEFAULTS.openai.modelId,
    detailWhenReady: 'Installed on PATH (configure API key, OAuth, or server env for HTTP proxy)',
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    providerId: 'gemini',
    recommendedBaseUrl: AI_PROVIDER_DEFAULTS.gemini.baseUrl,
    recommendedModel: AI_PROVIDER_DEFAULTS.gemini.modelId,
    detailWhenReady: 'Installed on PATH (configure API key, OAuth, or server env for HTTP proxy)',
  },
  {
    id: 'ollama',
    label: 'Ollama CLI',
    providerId: 'ollama',
    recommendedBaseUrl: AI_PROVIDER_DEFAULTS.ollama.baseUrl,
    recommendedModel: AI_PROVIDER_DEFAULTS.ollama.modelId,
    detailWhenReady: 'Installed on PATH (start local Ollama daemon on 127.0.0.1:11434 to connect)',
  },
  {
    id: 'vllm',
    label: 'vLLM CLI',
    providerId: 'ollama',
    recommendedBaseUrl: 'http://localhost:8000/v1',
    recommendedModel: AI_PROVIDER_DEFAULTS.ollama.modelId,
    detailWhenReady: 'Installed on PATH (start local vLLM server and configure endpoint URL to connect)',
  },
];

export interface DetectedProviderCandidate {
  id: string;
  providerId: AiProviderId;
  label: string;
  statusLabel: string;
  sourceKind: DetectedAuthSourceKind;
  ready: boolean;
  oneClickSelectable: boolean;
  recommendedModel: string;
  recommendedBaseUrl: string;
  detail: string;
  isActive: boolean;
}

export interface DetectedCliStatusItem {
  id: LocalCliDescriptor['id'];
  label: string;
  available: boolean;
  providerId: AiProviderId;
}

export interface OAuthSignInStatus {
  connected: boolean;
  storageMode: EffectiveAiKeyStorageMode;
  label: string;
}

export interface AiAuthDiscoveryContext {
  activeProvider: AiProviderId;
  hasOpenRouterSessionKey: boolean;
  openRouterStorageMode?: EffectiveAiKeyStorageMode;
  sessionStorageOptIn: boolean;
  hasActiveProviderKey?: boolean;
  useServerEnv?: boolean;
  probing?: boolean;
  probeError?: string | null;
}

export interface AiAuthDiscoverySummary {
  probing: boolean;
  probeError: string | null;
  readyCount: number;
  totalChecked: number;
  hasZeroFrictionOption: boolean;
  headline: string;
  subline: string;
  recommendedCandidate: DetectedProviderCandidate | null;
  candidates: DetectedProviderCandidate[];
  cliStatuses: DetectedCliStatusItem[];
  oauthStatus: OAuthSignInStatus;
  envReadyProviders: AiProviderId[];
}

const SECRET_LIKE_RE =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/g;

/** Defensively redact any token-like substring so secrets can never surface in UI text. */
export function sanitizeDiscoveryText(raw: string): string {
  return raw
    .replace(SECRET_LIKE_RE, '[redacted]')
    .replace(/[\u00b7\u2022]/g, '|')
    .trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isCliAvailable(detected: DetectedAiProviders | null, id: string): boolean {
  if (!detected || !Array.isArray(detected.local_clis)) return false;
  return detected.local_clis.some(
    (entry) => String(entry?.id ?? '').toLowerCase() === id.toLowerCase() && Boolean(entry?.available),
  );
}

/**
 * Build a deterministic, Calm Graphite summary of all detected zero-friction
 * AI auth options (OAuth/PKCE session, local Ollama, server env keys, local CLIs).
 */
export function buildAiAuthDiscoverySummary(
  detected: DetectedAiProviders | null,
  ctx: AiAuthDiscoveryContext,
): AiAuthDiscoverySummary {
  const probing = Boolean(ctx.probing);
  const probeError = ctx.probeError ? sanitizeDiscoveryText(ctx.probeError) : null;
  // Never surface stale server-side detection results after a failed probe.
  const effectiveDetected = probeError ? null : detected;

  const oauthStorageMode: OAuthSignInStatus['storageMode'] = !ctx.hasOpenRouterSessionKey
    ? 'none'
    : ctx.openRouterStorageMode && ctx.openRouterStorageMode !== 'none'
      ? ctx.openRouterStorageMode
      : ctx.sessionStorageOptIn
        ? 'session'
        : 'memory';

  const oauthLabel =
    oauthStorageMode === 'none'
      ? 'Not Signed In'
      : oauthStorageMode === 'device'
        ? 'Saved Key (Device)'
        : oauthStorageMode === 'session'
          ? 'OAuth / Session Key (Tab)'
          : 'OAuth / Session Key (Memory)';

  const oauthStatus: OAuthSignInStatus = {
    connected: ctx.hasOpenRouterSessionKey,
    storageMode: oauthStorageMode,
    label: oauthLabel,
  };

  const candidates: DetectedProviderCandidate[] = [];

  // 1. OpenRouter OAuth / Session / Device Sign-In
  if (ctx.hasOpenRouterSessionKey) {
    const statusLabel =
      oauthStorageMode === 'device'
        ? 'Device Ready'
        : oauthStorageMode === 'session'
          ? 'Session Ready'
          : 'Memory Ready';
    const detail =
      oauthStorageMode === 'device'
        ? 'Active OpenRouter credential remembered on this device (localStorage)'
        : oauthStorageMode === 'session'
          ? 'Active OpenRouter OAuth/session credential stored in tab sessionStorage'
          : 'Active OpenRouter OAuth/session credential held in memory only';
    candidates.push({
      id: 'oauth-openrouter',
      providerId: 'openrouter',
      label: 'OpenRouter Sign-In',
      statusLabel,
      sourceKind: 'oauth_session',
      ready: true,
      oneClickSelectable: true,
      recommendedModel: AI_PROVIDER_DEFAULTS.openrouter.modelId,
      recommendedBaseUrl: AI_PROVIDER_DEFAULTS.openrouter.baseUrl,
      detail,
      isActive: ctx.activeProvider === 'openrouter' && !ctx.useServerEnv,
    });
  }

  // 2. Local Ollama endpoint
  const ollamaReachable = Boolean(effectiveDetected?.ollama?.reachable);
  const ollamaModels = Array.isArray(effectiveDetected?.ollama?.models)
    ? effectiveDetected.ollama.models
        .map((m) => sanitizeDiscoveryText(String(m)))
        .filter((m) => m.length > 0)
    : [];
  if (ollamaReachable) {
    const firstModel = ollamaModels[0] || AI_PROVIDER_DEFAULTS.ollama.modelId;
    const modelPreview =
      ollamaModels.length > 0
        ? `Models: ${ollamaModels.slice(0, 3).join(', ')}`
        : 'Server reachable on 127.0.0.1:11434 (pull a model to chat)';
    candidates.push({
      id: 'local-ollama',
      providerId: 'ollama',
      label: 'Local Ollama',
      statusLabel:
        ollamaModels.length > 0
          ? `${ollamaModels.length} ${ollamaModels.length === 1 ? 'Model' : 'Models'}`
          : 'Reachable',
      sourceKind: 'local_ollama',
      ready: true,
      oneClickSelectable: true,
      recommendedModel: firstModel,
      recommendedBaseUrl: AI_PROVIDER_DEFAULTS.ollama.baseUrl,
      detail: modelPreview,
      isActive: ctx.activeProvider === 'ollama',
    });
  }

  // 3. Server Environment Keys (booleans only, never raw secrets)
  const serverEnvAllowed = effectiveDetected?.server_env_allowed !== false;
  const envProviders: Array<{ id: AiProviderId; present: boolean }> = [
    { id: 'anthropic', present: Boolean(effectiveDetected?.env_keys?.anthropic) },
    { id: 'openai', present: Boolean(effectiveDetected?.env_keys?.openai) },
    { id: 'gemini', present: Boolean(effectiveDetected?.env_keys?.gemini) },
    { id: 'openrouter', present: Boolean(effectiveDetected?.env_keys?.openrouter) },
  ];
  const envReadyProviders: AiProviderId[] = [];
  for (const envEntry of envProviders) {
    if (!envEntry.present) continue;
    if (serverEnvAllowed) {
      envReadyProviders.push(envEntry.id);
    }
    const def = AI_PROVIDER_DEFAULTS[envEntry.id];
    candidates.push({
      id: `env-${envEntry.id}`,
      providerId: envEntry.id,
      label: `${def.shortLabel} (Server Env)`,
      statusLabel: serverEnvAllowed ? 'Env Key Ready' : 'Env Key Locked',
      sourceKind: 'env_key',
      ready: serverEnvAllowed,
      oneClickSelectable: serverEnvAllowed,
      recommendedModel: def.modelId,
      recommendedBaseUrl: def.baseUrl,
      detail: serverEnvAllowed
        ? 'Server environment credential detected (never sent to browser)'
        : 'Server env key detected; enable CGS_AI_ALLOW_SERVER_ENV=1 or CGS_AUTH_TOKEN to use',
      isActive:
        serverEnvAllowed &&
        ctx.activeProvider === envEntry.id &&
        Boolean(ctx.useServerEnv) &&
        !ctx.hasActiveProviderKey,
    });
  }

  // 4. Local CLI agents (claude, codex, gemini, ollama, vllm) — informational only;
  // binary presence on PATH does not mean an HTTP proxy credential or running daemon exists.
  const cliStatuses: DetectedCliStatusItem[] = KNOWN_LOCAL_CLIS.map((desc) => ({
    id: desc.id,
    label: desc.label,
    available: isCliAvailable(effectiveDetected, desc.id),
    providerId: desc.providerId,
  }));

  for (const desc of KNOWN_LOCAL_CLIS) {
    if (!isCliAvailable(effectiveDetected, desc.id)) continue;
    // Skip duplicate Ollama CLI row when loopback Ollama server is already listed
    if (desc.id === 'ollama' && ollamaReachable) continue;
    candidates.push({
      id: `cli-${desc.id}`,
      providerId: desc.providerId,
      label: desc.label,
      statusLabel: 'CLI Detected',
      sourceKind: 'local_cli',
      ready: false,
      oneClickSelectable: false,
      recommendedModel: desc.recommendedModel,
      recommendedBaseUrl: desc.recommendedBaseUrl,
      detail: desc.detailWhenReady,
      isActive: false,
    });
  }

  // Pick highest-priority recommended candidate (strictly among ready, one-click-selectable providers)
  const readyCandidates = candidates.filter((c) => c.ready && c.oneClickSelectable);
  const recommendedCandidate = pickRecommendedCandidate(readyCandidates, ollamaModels.length > 0);
  const readyCount = readyCandidates.length;
  const totalChecked = KNOWN_LOCAL_CLIS.length + envProviders.length + 2; // CLIs + env keys + Ollama + OAuth

  let headline: string;
  let subline: string;

  if (probing) {
    headline = 'Checking local providers and sign-in status';
    subline = 'Probing server env flags, local CLIs (claude, codex, gemini, ollama, vllm), and loopback Ollama.';
  } else if (probeError && readyCount === 0) {
    headline = 'Local provider probe offline';
    subline = probeError;
  } else if (readyCount > 0) {
    headline =
      readyCount === 1
        ? '1 zero-friction AI provider ready'
        : `${readyCount} zero-friction AI providers ready`;
    const parts: string[] = [];
    if (oauthStatus.connected) parts.push(`OpenRouter: ${oauthStatus.label}`);
    if (envReadyProviders.length > 0) {
      parts.push(
        `Server Env: ${envReadyProviders.map((p) => AI_PROVIDER_DEFAULTS[p].shortLabel).join(', ')}`,
      );
    }
    if (ollamaReachable) {
      parts.push(
        ollamaModels.length > 0
          ? `Ollama: ${ollamaModels.slice(0, 2).join(', ')}`
          : 'Ollama: Reachable',
      );
    }
    const detectedClis = cliStatuses.filter((c) => c.available).map((c) => c.label);
    if (detectedClis.length > 0) {
      parts.push(`Detected CLIs: ${detectedClis.join(', ')}`);
    }
    if (probeError) {
      parts.push(probeError);
    }
    subline = parts.join(' | ');
  } else if (effectiveDetected === null) {
    headline = 'Provider discovery not run yet';
    subline = 'Click Detect Local Providers or sign in with OpenRouter OAuth PKCE to connect without raw API keys.';
  } else {
    headline = 'No ready zero-friction credentials detected';
    subline =
      'Sign in with OpenRouter OAuth PKCE, start local Ollama or vLLM, or configure a server env key.';
  }

  return {
    probing,
    probeError,
    readyCount,
    totalChecked,
    hasZeroFrictionOption: readyCount > 0,
    headline: sanitizeDiscoveryText(headline),
    subline: sanitizeDiscoveryText(subline),
    recommendedCandidate,
    candidates,
    cliStatuses,
    oauthStatus,
    envReadyProviders,
  };
}

function pickRecommendedCandidate(
  candidates: DetectedProviderCandidate[],
  ollamaHasModels: boolean,
): DetectedProviderCandidate | null {
  const selectable = candidates.filter((c) => c.ready && c.oneClickSelectable);
  if (selectable.length === 0) return null;
  const oauth = selectable.find((c) => c.sourceKind === 'oauth_session');
  if (oauth) return oauth;
  if (ollamaHasModels) {
    const ollama = selectable.find((c) => c.sourceKind === 'local_ollama');
    if (ollama) return ollama;
  }
  const env = selectable.find((c) => c.sourceKind === 'env_key');
  if (env) return env;
  const ollamaAny = selectable.find((c) => c.sourceKind === 'local_ollama');
  if (ollamaAny) return ollamaAny;
  return selectable[0] ?? null;
}

/**
 * Resolve the exact non-secret `StudioSettings` patch for 1-click
 * "Use Detected Provider" selection.
 */
export function resolveDetectedProviderPatch(
  candidate: DetectedProviderCandidate,
): Partial<StudioSettings> {
  const def = AI_PROVIDER_DEFAULTS[candidate.providerId];
  return {
    aiProvider: candidate.providerId,
    aiBaseUrl: candidate.recommendedBaseUrl || def.baseUrl,
    aiModelId: candidate.recommendedModel || def.modelId,
    aiUseServerEnv: candidate.sourceKind === 'env_key',
  };
}

/**
 * Render the Calm Graphite "Detected Local Providers & Sign-In Status" panel.
 * Strictly zero raw `title=` attributes, zero middle-dot / bullet separators,
 * zero emojis, and fully escaped dynamic text.
 */
export function renderDetectedAuthSummaryHtml(summary: AiAuthDiscoverySummary): string {
  const pillClass = summary.probing
    ? 'is-warn'
    : summary.hasZeroFrictionOption
      ? 'is-on'
      : 'is-off';
  const pillText = summary.probing
    ? 'Checking'
    : summary.hasZeroFrictionOption
      ? `${summary.readyCount} Ready`
      : 'Manual Setup';

  const listSectionHtml =
    summary.candidates.length > 0
      ? `<div class="settings-auth-discovery-list" role="list" aria-label="Ready zero-friction AI providers">
        ${summary.candidates
          .map((cand) => {
            const statusPillClass = cand.ready ? 'is-on' : 'is-off';
            const actionHtml =
              cand.isActive && cand.ready
                ? `<span class="settings-status-pill is-on" data-active-detected-provider="${escapeHtml(cand.id)}">Active</span>`
                : cand.oneClickSelectable && cand.ready
                  ? `<button type="button" class="mini-pill-btn settings-auth-use-btn" data-action="use-detected-provider" data-candidate-id="${escapeHtml(cand.id)}" data-provider-id="${escapeHtml(cand.providerId)}" aria-label="Use detected provider ${escapeHtml(cand.label)}">Use Detected Provider</button>`
                  : `<span class="settings-status-pill is-off" data-nonselectable-detected-provider="${escapeHtml(cand.id)}">Manual Setup</span>`;

            return `
              <div class="settings-auth-discovery-item" role="listitem" data-detected-candidate="${escapeHtml(cand.id)}">
                <div class="settings-auth-discovery-meta">
                  <div class="settings-auth-discovery-name-row">
                    <span class="settings-auth-discovery-name">${escapeHtml(cand.label)}</span>
                    <span class="settings-status-pill ${statusPillClass}">${escapeHtml(cand.statusLabel)}</span>
                  </div>
                  <div class="settings-auth-discovery-detail">${escapeHtml(cand.detail)}</div>
                </div>
                <div class="settings-auth-discovery-actions">
                  ${actionHtml}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>`
      : `<div class="settings-auth-discovery-empty">${escapeHtml(summary.subline)}</div>`;

  return `
    <div class="settings-auth-discovery" data-auth-discovery-state="${summary.probing ? 'probing' : summary.hasZeroFrictionOption ? 'ready' : 'empty'}">
      <div class="settings-auth-discovery-head">
        <div class="settings-auth-discovery-title-wrap">
          <span class="settings-auth-discovery-title">Detected Local Providers &amp; Sign-In Status</span>
          <span class="settings-status-pill ${pillClass}" data-slot="ai-discovery-ready-pill">${escapeHtml(pillText)}</span>
        </div>
        <span class="settings-auth-discovery-oauth" data-slot="ai-oauth-status-label">OAuth: ${escapeHtml(summary.oauthStatus.label)}</span>
      </div>
      <div class="settings-auth-discovery-headline">${escapeHtml(summary.headline)}</div>
      ${listSectionHtml}
    </div>
  `;
}
