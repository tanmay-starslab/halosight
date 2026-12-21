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
  /(?:[Bb][Ee][Aa][Rr][Ee][Rr]\s+[A-Za-z0-9._~+/=-]{8,}|Basic\s+[A-Za-z0-9._~+/=-]{8,}|basic\s+(?=[A-Za-z0-9+/=]*[A-Z0-9+/=])[A-Za-z0-9+/=]{8,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}|(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b)/g;

const SECRET_ASSIGNMENT_RE =
  /(?:(?<![A-Za-z0-9_-])|(?<=%(?:3[Ff]|26|3[Bb]|20|22|27)))(code|code_verifier|state|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client_secret|auth[_-]?token|bearer[_-]?token|token|key)(=|%3[Dd])(?:(?!%(?:26|23|3[Bb]|20|22|27))[^\s&;#"',])+/gi;

const SECRET_KV_RE =
  /(\\"|["']?)\b(api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|code_verifier|client_secret|auth[_-]?token|bearer[_-]?token|authorization)\1\s*([:=])\s*(?:\\"(?:[^"\\]|\\.)*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:(?:bearer|basic|token|api[_-]?key|key|oauth)\s+)?[^\s&,;}\]]+)/gi;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stripControlChars(text: string): string {
  let out = '';
  let last = 0;
  let inRun = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isControl = code < 0x20 || code === 0x7f;
    if (isControl) {
      if (!inRun) {
        if (i > last) out += text.slice(last, i);
        out += ' ';
        inRun = true;
      }
      last = i + 1;
    } else {
      inRun = false;
    }
  }
  if (last === 0) return text;
  if (last < text.length) out += text.slice(last);
  return out;
}

/** Defensively redact any token-like substring so secrets can never surface in UI text. */
export function sanitizeDiscoveryText(raw: string): string {
  if (typeof raw !== 'string') return '';
  return stripControlChars(raw)
    .replace(SECRET_LIKE_RE, '[redacted]')
    .replace(SECRET_ASSIGNMENT_RE, '$1$2[redacted]')
    .replace(SECRET_KV_RE, '$1$2$1$3[redacted]')
    .replace(/[\u00b7\u2022]/g, '|')
    .trim();
}

function escapeHtml(text: string): string {
  const safe = typeof text === 'string' ? text : '';
  return safe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isCliAvailable(detected: Record<string, unknown> | null, id: string): boolean {
  if (!detected || !Array.isArray(detected.local_clis)) return false;
  return detected.local_clis.some(
    (entry) =>
      isPlainRecord(entry) &&
      typeof entry.id === 'string' &&
      entry.id.trim().toLowerCase() === id.toLowerCase() &&
      entry.available === true,
  );
}

function resolveStorageMode(
  hasKey: boolean,
  explicit: unknown,
  sessionStorageOptIn: boolean,
): OAuthSignInStatus['storageMode'] {
  if (!hasKey) return 'none';
  if (explicit === 'device' || explicit === 'session' || explicit === 'memory') {
    return explicit;
  }
  return sessionStorageOptIn ? 'session' : 'memory';
}

/**
 * Build a deterministic, Calm Graphite summary of all detected zero-friction
 * AI auth options (OAuth/PKCE session, local Ollama, server env keys, local CLIs).
 */
export function buildAiAuthDiscoverySummary(
  detected: DetectedAiProviders | null,
  ctx: AiAuthDiscoveryContext,
): AiAuthDiscoverySummary {
  const safeCtx = isPlainRecord(ctx) ? (ctx as Partial<AiAuthDiscoveryContext>) : {};
  const probing = Boolean(safeCtx.probing);
  const probeError =
    typeof safeCtx.probeError === 'string' && safeCtx.probeError.trim().length > 0
      ? sanitizeDiscoveryText(safeCtx.probeError) || null
      : null;
  // Never surface stale server-side detection results or non-object payloads.
  const normalizedDetected = isPlainRecord(detected) ? detected : null;
  const effectiveDetected = probeError ? null : normalizedDetected;

  const hasOpenRouterSessionKey = Boolean(safeCtx.hasOpenRouterSessionKey);
  const oauthStorageMode = resolveStorageMode(
    hasOpenRouterSessionKey,
    safeCtx.openRouterStorageMode,
    Boolean(safeCtx.sessionStorageOptIn),
  );

  const oauthLabel =
    oauthStorageMode === 'none'
      ? 'Not Signed In'
      : oauthStorageMode === 'device'
        ? 'Saved Key (Device)'
        : oauthStorageMode === 'session'
          ? 'OAuth / Session Key (Tab)'
          : 'OAuth / Session Key (Memory)';

  const oauthStatus: OAuthSignInStatus = {
    connected: hasOpenRouterSessionKey,
    storageMode: oauthStorageMode,
    label: oauthLabel,
  };

  const candidates: DetectedProviderCandidate[] = [];

  // 1. OpenRouter OAuth / Session / Device Sign-In
  if (hasOpenRouterSessionKey) {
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
      isActive: safeCtx.activeProvider === 'openrouter' && !safeCtx.useServerEnv,
    });
  }

  // 2. Local Ollama endpoint
  const ollamaObj = isPlainRecord(effectiveDetected?.ollama) ? effectiveDetected.ollama : null;
  const ollamaReachable = ollamaObj?.reachable === true;
  const ollamaModels = Array.isArray(ollamaObj?.models)
    ? ollamaObj.models
        .filter((m): m is string => typeof m === 'string')
        .map((m) => sanitizeDiscoveryText(m))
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
      detail: sanitizeDiscoveryText(modelPreview),
      isActive: safeCtx.activeProvider === 'ollama',
    });
  }

  // 3. Server Environment Keys (booleans only, never raw secrets)
  const rawServerEnvAllowed = effectiveDetected?.server_env_allowed;
  const serverEnvAllowed =
    rawServerEnvAllowed === undefined
      ? true
      : typeof rawServerEnvAllowed === 'boolean'
        ? rawServerEnvAllowed
        : false;
  const envKeysObj = isPlainRecord(effectiveDetected?.env_keys) ? effectiveDetected.env_keys : null;
  const envProviders: Array<{ id: AiProviderId; present: boolean }> = [
    { id: 'anthropic', present: envKeysObj?.anthropic === true },
    { id: 'openai', present: envKeysObj?.openai === true },
    { id: 'gemini', present: envKeysObj?.gemini === true },
    { id: 'openrouter', present: envKeysObj?.openrouter === true },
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
        safeCtx.activeProvider === envEntry.id &&
        Boolean(safeCtx.useServerEnv) &&
        !safeCtx.hasActiveProviderKey,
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
        ? '1 AI provider ready'
        : `${readyCount} AI providers ready`;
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
    subline = parts.join('; ');
  } else if (effectiveDetected === null) {
    headline = 'Provider discovery not run yet';
    subline = 'Click Detect Local Providers or sign in with OpenRouter OAuth PKCE to connect without raw API keys.';
  } else {
    headline = 'No ready AI credentials detected';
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
  const providerId: AiProviderId =
    candidate &&
    typeof candidate.providerId === 'string' &&
    Object.prototype.hasOwnProperty.call(AI_PROVIDER_DEFAULTS, candidate.providerId)
      ? candidate.providerId
      : 'ollama';
  const def = AI_PROVIDER_DEFAULTS[providerId];
  return {
    aiProvider: providerId,
    aiBaseUrl:
      typeof candidate?.recommendedBaseUrl === 'string' && candidate.recommendedBaseUrl.trim()
        ? candidate.recommendedBaseUrl.trim()
        : def.baseUrl,
    aiModelId:
      typeof candidate?.recommendedModel === 'string' && candidate.recommendedModel.trim()
        ? candidate.recommendedModel.trim()
        : def.modelId,
    aiUseServerEnv: candidate?.sourceKind === 'env_key',
  };
}

/**
 * Render the Calm Graphite "Detected Local Providers & Sign-In Status" panel.
 * Strictly zero raw `title=` attributes, zero middle-dot / bullet separators,
 * zero emojis, and fully escaped dynamic text.
 */
export function renderDetectedAuthSummaryHtml(summary: AiAuthDiscoverySummary): string {
  const safeSummary = isPlainRecord(summary) ? (summary as Partial<AiAuthDiscoverySummary>) : {};
  const probing = Boolean(safeSummary.probing);
  const readyCount =
    typeof safeSummary.readyCount === 'number' &&
    Number.isFinite(safeSummary.readyCount) &&
    safeSummary.readyCount > 0
      ? Math.floor(safeSummary.readyCount)
      : 0;
  const hasZeroFrictionOption = Boolean(safeSummary.hasZeroFrictionOption) && readyCount > 0;
  const pillClass = probing
    ? 'is-warn'
    : hasZeroFrictionOption
      ? 'is-on'
      : 'is-off';
  const pillText = probing
    ? 'Checking'
    : hasZeroFrictionOption
      ? `${readyCount} Ready`
      : 'Manual Setup';

  const candidates = Array.isArray(safeSummary.candidates)
    ? safeSummary.candidates.filter((c): c is DetectedProviderCandidate => isPlainRecord(c))
    : [];
  const oauthLabel =
    isPlainRecord(safeSummary.oauthStatus) && typeof safeSummary.oauthStatus.label === 'string'
      ? sanitizeDiscoveryText(safeSummary.oauthStatus.label) || 'Not Signed In'
      : 'Not Signed In';
  const headline = escapeHtml(
    sanitizeDiscoveryText(typeof safeSummary.headline === 'string' ? safeSummary.headline : ''),
  );
  const subline = escapeHtml(
    sanitizeDiscoveryText(typeof safeSummary.subline === 'string' ? safeSummary.subline : ''),
  );

  const listSectionHtml =
    candidates.length > 0
      ? `<div class="settings-auth-discovery-list" role="list" aria-label="Ready AI providers">
        ${candidates
          .map((cand) => {
            const safeId = escapeHtml(sanitizeDiscoveryText(cand.id));
            const safeProviderId = escapeHtml(sanitizeDiscoveryText(cand.providerId));
            const safeLabel = escapeHtml(sanitizeDiscoveryText(cand.label));
            const safeStatusLabel = escapeHtml(sanitizeDiscoveryText(cand.statusLabel));
            const safeDetail = escapeHtml(sanitizeDiscoveryText(cand.detail));
            const statusPillClass = cand.ready ? 'is-on' : 'is-off';
            const actionHtml =
              cand.isActive && cand.ready
                ? `<span class="settings-status-pill is-on" data-active-detected-provider="${safeId}">Active</span>`
                : cand.oneClickSelectable && cand.ready
                  ? `<button type="button" class="mini-pill-btn settings-auth-use-btn" data-action="use-detected-provider" data-candidate-id="${safeId}" data-provider-id="${safeProviderId}" aria-label="Use detected provider ${safeLabel}">Use Detected Provider</button>`
                  : `<span class="settings-status-pill is-off" data-nonselectable-detected-provider="${safeId}">Manual Setup</span>`;

            return `
              <div class="settings-auth-discovery-item" role="listitem" data-detected-candidate="${safeId}">
                <div class="settings-auth-discovery-meta">
                  <div class="settings-auth-discovery-name-row">
                    <span class="settings-auth-discovery-name">${safeLabel}</span>
                    <span class="settings-status-pill ${statusPillClass}">${safeStatusLabel}</span>
                  </div>
                  <div class="settings-auth-discovery-detail">${safeDetail}</div>
                </div>
                <div class="settings-auth-discovery-actions">
                  ${actionHtml}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>`
      : `<div class="settings-auth-discovery-empty">${subline}</div>`;

  return `
    <div class="settings-auth-discovery" data-auth-discovery-state="${probing ? 'probing' : hasZeroFrictionOption ? 'ready' : 'empty'}">
      <div class="settings-auth-discovery-head">
        <div class="settings-auth-discovery-title-wrap">
          <span class="settings-auth-discovery-title">Detected Local Providers &amp; Sign-In Status</span>
          <span class="settings-status-pill ${pillClass}" data-slot="ai-discovery-ready-pill">${escapeHtml(pillText)}</span>
        </div>
        <span class="settings-auth-discovery-oauth" data-slot="ai-oauth-status-label">OAuth: ${escapeHtml(oauthLabel)}</span>
      </div>
      <div class="settings-auth-discovery-headline">${headline}</div>
      ${listSectionHtml}
    </div>
  `;
}
