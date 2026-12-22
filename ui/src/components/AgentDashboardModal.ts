import '../styles/agent-dashboard.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { escapeHtml } from '../utils/mathFormat';
import { copyTextToClipboard } from '../lib/kinematics';
import { detectLocalAiProviders, type DetectedAiProviders } from '../lib/aiAuth';
import {
  AI_PROVIDER_DEFAULTS,
  AI_PROVIDER_ORDER,
  filterAllowedAiTools,
  findBlockedAiTools,
  getAiModelCapabilities,
  getAiProviderApiKey,
  getAiSessionApiKey,
  isAiToolAllowed,
  settingsStore,
  type AiProviderId,
  type AiProviderRuntimeConfig,
  type AiReasoningEffort,
  type AiToolId,
  type StudioSettings,
} from '../state/settingsStore';
import { resolveFocusTrapTarget } from '../data/labsHubCatalog';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { isPtyShellTarget } from '../lib/shortcutKeys';
import { bindBackdropClickGuard, consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { createSkeletonCardStackElement } from '../lib/skeletonMarkup';
import { AstroOrcaPanel } from './AstroOrcaPanel';
import { isSlurmTargetedNode, type DagNodeHandoffTarget } from './AstroOrcaPanel';
import type { FloatingWindowManager } from './FloatingWindowManager';
import { ClusterWorkbenchPanel } from './ClusterWorkbenchPanel';
import { WorkerSupervisorPanel } from './WorkerSupervisorPanel';
import type { WorkerRecord } from './WorkerSupervisorPanel';
import {
  TerminalWorkbenchDrawer,
  TerminalWorkbenchPanel,
  type TerminalSessionSummary,
} from './TerminalWorkbenchPanel';

import { bindRovingTablist } from '../lib/rovingTablist';
export type AgentDashboardTab =
  | 'tasks'
  | 'orchestrator'
  | 'workers'
  | 'artifacts'
  | 'skills'
  | 'automations'
  | 'tools'
  | 'cluster'
  | 'terminal';

export const AGENT_DASHBOARD_TABPANEL_ID = 'agent-ws-tabpanel';

export function agentDashboardTabId(tab: AgentDashboardTab): string {
  return `agent-ws-tab-${tab}`;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export interface AiToolSpec {
  name: string;
  title: string;
  category: string;
  method: string;
  endpoint: string;
  description: string;
  read_only: boolean;
  requires_confirmation: boolean;
  input_schema: Record<string, unknown>;
}

export interface AiToolsManifest {
  schema_version: string;
  server: string;
  mcp_compatible: boolean;
  tools: AiToolSpec[];
}

export interface ToolCallTrace {
  tool: string;
  status: string;
  summary: string;
  timestamp_ms: number;
}

export interface AiTask {
  id: string;
  title: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  skill_id?: string | null;
  automation_id?: string | null;
  summary: string;
  tool_trace: ToolCallTrace[];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface AiArtifact {
  id: string;
  name: string;
  version: number;
  format: string;
  mime_type: string;
  task_id?: string | null;
  summary: string;
  content: string;
  size_bytes: number;
  created_at_ms: number;
}

export interface AiSkill {
  id: string;
  title: string;
  description: string;
  source: string;
  tools: string[];
  body: string;
}

export interface AutomationStep {
  kind: 'skill' | 'tool';
  target: string;
  args?: Record<string, unknown>;
}

export interface AutomationRunRecord {
  run_id: string;
  task_id: string;
  status: 'completed' | 'failed' | 'cancelled';
  policy: 'ask' | 'auto_readonly' | 'full_auto';
  summary: string;
  artifact_id?: string | null;
  artifact_name?: string | null;
  latency_ms: number;
  steps_executed: number;
  ran_at_ms: number;
}

export interface AiAutomation {
  id: string;
  name: string;
  trigger: 'on_snapshot_load' | 'on_cutout_fetch' | 'manual_pipeline';
  enabled: boolean;
  require_confirmation: boolean;
  description: string;
  steps: AutomationStep[];
  updated_at_ms: number;
  last_run_at?: number | null;
  last_run_status?: 'completed' | 'failed' | 'cancelled' | null;
  last_run_summary?: string | null;
  last_artifact_id?: string | null;
  run_history?: AutomationRunRecord[];
}

export interface AgentPlannedStep {
  tool: string;
  arguments?: Record<string, unknown>;
  rationale?: string;
}

export interface AgentStepOutcome {
  step: number;
  tool: string;
  status: string;
  rationale: string;
  summary: string;
  latency_ms: number;
  artifact_id?: string | null;
  artifact_name?: string | null;
  output?: unknown;
}

export interface AgentPlanAndRunResult {
  ok: boolean;
  mode: 'llm' | 'offline_planner';
  status: 'completed' | 'awaiting_confirmation' | 'blocked' | 'cancelled' | 'failed';
  goal: string;
  policy: 'ask' | 'auto_readonly' | 'full_auto';
  max_steps: number;
  steps_executed: number;
  latency_ms: number;
  synthesis: string;
  task?: AiTask;
  steps: AgentStepOutcome[];
  artifacts: AiArtifact[];
  artifact?: AiArtifact | null;
  requires_confirmation?: boolean;
  pending_step?: AgentPlannedStep;
  blocked_tool?: string;
  cancelled?: boolean;
  error?: string;
}

export interface AgentPlanAndRunInput {
  goal: string;
  policy?: 'ask' | 'auto_readonly' | 'full_auto';
  confirmed?: boolean;
  taskId?: string;
  taskTitle?: string;
  skillId?: string;
  confirmedTool?: string;
  maxSteps?: number;
  allowlist?: Record<AiToolId, boolean>;
  provider?: string;
  model?: string;
  baseUrl?: string;
  formApiKey?: string;
  sessionApiKey?: string;
  settingsProvider?: string;
  useServerEnv?: boolean;
  reasoningEffort?: AiReasoningEffort;
  temperature?: number;
  maxOutputTokens?: number;
  tokenBudget?: number;
}

export interface AgentPlanAndRunPayload {
  goal: string;
  tool_policy: 'ask' | 'auto_readonly' | 'full_auto';
  confirmed: boolean;
  task_id?: string;
  task_title?: string;
  skill_id?: string;
  confirmed_tool?: string;
  max_steps: number;
  tool_allowlist?: Record<AiToolId, boolean>;
  provider?: string;
  model?: string;
  base_url?: string;
  api_key?: string;
  use_server_env?: boolean;
  reasoning_effort?: AiReasoningEffort;
  temperature?: number;
  max_tokens?: number;
  token_budget?: number;
}

/**
 * Build the JSON payload for `POST /api/ai/agent/plan-and-run`, attaching
 * BYO-LLM configuration only when active credentials or local endpoints are selected.
 */
export function buildAgentPlanAndRunPayload(
  input: AgentPlanAndRunInput,
): AgentPlanAndRunPayload {
  const rawMaxSteps =
    typeof input.maxSteps === 'number' && Number.isFinite(input.maxSteps) ? input.maxSteps : 5;
  const maxSteps = Math.max(1, Math.min(5, Math.round(rawMaxSteps)));
  const payload: AgentPlanAndRunPayload = {
    goal: input.goal.trim(),
    tool_policy: input.policy ?? 'auto_readonly',
    confirmed: Boolean(input.confirmed),
    max_steps: maxSteps,
  };
  if (input.taskId?.trim()) {
    payload.task_id = input.taskId.trim();
  }
  if (input.taskTitle?.trim()) {
    payload.task_title = input.taskTitle.trim();
  }
  if (input.skillId?.trim()) {
    payload.skill_id = input.skillId.trim();
  }
  if (input.confirmed && input.confirmedTool?.trim()) {
    payload.confirmed_tool = input.confirmedTool.trim();
  }
  if (input.allowlist) {
    payload.tool_allowlist = { ...input.allowlist };
  }
  const provider = input.provider?.trim();
  if (provider) {
    const trimmedFormKey = input.formApiKey?.trim() ?? '';
    const matchingSessionKey =
      !input.settingsProvider || input.settingsProvider === provider
        ? input.sessionApiKey?.trim() ?? ''
        : '';
    const supportsEnv = ENV_KEY_PROVIDERS.has(provider);
    const resolvedKey = trimmedFormKey || matchingSessionKey || undefined;
    const useEnv = !resolvedKey && Boolean(input.useServerEnv) && supportsEnv;
    const isLocal = provider === 'ollama' || provider === 'openai_compatible';
    if (resolvedKey || useEnv || isLocal) {
      payload.provider = provider;
      if (input.model?.trim()) {
        payload.model = input.model.trim();
      }
      if (input.baseUrl?.trim()) {
        payload.base_url = input.baseUrl.trim();
      }
      if (resolvedKey) {
        payload.api_key = resolvedKey;
      } else if (useEnv) {
        payload.use_server_env = true;
      }
      const caps = getAiModelCapabilities(provider, payload.model ?? '');
      if (caps.supportsEffort && input.reasoningEffort) {
        payload.reasoning_effort = input.reasoningEffort;
      }
      if (
        caps.fixedTemperature === null &&
        typeof input.temperature === 'number' &&
        Number.isFinite(input.temperature)
      ) {
        payload.temperature = Math.max(0, Math.min(2, input.temperature));
      }
      if (
        typeof input.maxOutputTokens === 'number' &&
        Number.isFinite(input.maxOutputTokens) &&
        input.maxOutputTokens > 0
      ) {
        payload.max_tokens = Math.max(1, Math.round(input.maxOutputTokens));
      }
      if (typeof input.tokenBudget === 'number' && Number.isFinite(input.tokenBudget)) {
        payload.token_budget = Math.max(2048, Math.min(200000, Math.round(input.tokenBudget)));
      }
    }
  }
  return payload;
}

const AGENT_RUN_TIMEOUT_MS = 120_000;
const PROXY_TIMEOUT_MS = 60_000;
const TOOL_EXEC_TIMEOUT_MS = 60_000;
const AUTOMATION_RUN_TIMEOUT_MS = 90_000;
const TASK_EXEC_TIMEOUT_MS = 90_000;
const MUTATION_TIMEOUT_MS = 60_000;
const MAX_TASKS = 200;

function safeClassToken(value: unknown, fallback = 'unknown'): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const cleaned = raw.replace(/[^a-z0-9_-]/g, '');
  return cleaned || fallback;
}

function normalizePolicy(
  value: unknown,
  fallback: 'ask' | 'auto_readonly' | 'full_auto',
): 'ask' | 'auto_readonly' | 'full_auto' {
  return value === 'ask' || value === 'auto_readonly' || value === 'full_auto' ? value : fallback;
}

function normalizeTrigger(
  value: unknown,
  fallback: AiAutomation['trigger'] = 'manual_pipeline',
): AiAutomation['trigger'] {
  return value === 'on_snapshot_load' || value === 'on_cutout_fetch' || value === 'manual_pipeline'
    ? value
    : fallback;
}

function setSafeTimeout(cb: () => void, ms: number): ReturnType<typeof setTimeout> | number {
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
    return window.setTimeout(cb, ms);
  }
  return setTimeout(cb, ms);
}

function clearSafeTimeout(timer: ReturnType<typeof setTimeout> | number): void {
  if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
    window.clearTimeout(timer as number);
    return;
  }
  clearTimeout(timer);
}
const MAX_TASK_TRACE_ENTRIES = 50;
const MAX_ARTIFACTS = 200;
const MAX_SKILLS = 200;
const MAX_AUTOMATIONS = 200;
const MAX_MANIFEST_TOOLS = 200;
const MAX_AGENT_STEPS = 20;
const MAX_CONTENT_PREVIEW_CHARS = 16_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function escapeText(value: unknown): string {
  return escapeHtml(typeof value === 'string' ? value : value == null ? '' : String(value));
}

function truncatePreview(text: string, maxChars = MAX_CONTENT_PREVIEW_CHARS): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... (truncated)`;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return '[Unserializable output]';
  }
}

async function safeParseJsonObject(res: Response): Promise<Record<string, unknown>> {
  const raw = await res.json().catch(() => null);
  return isRecord(raw) ? raw : {};
}

export interface GoalRunnerReadiness {
  mode: 'live_llm' | 'offline_planner' | 'missing_server_key';
  label: string;
}

export function computeGoalRunnerReadiness(opts: {
  provider: string;
  formApiKey: string;
  sessionApiKey: string;
  settingsProvider: string;
  useServerEnv: boolean;
  detectedProviders: DetectedAiProviders | null;
}): GoalRunnerReadiness {
  const provider = opts.provider.trim();
  const isLocal = provider === 'ollama' || provider === 'openai_compatible';
  if (isLocal) {
    return { mode: 'live_llm', label: `Mode: Live LLM (${provider})` };
  }
  const trimmedFormKey = opts.formApiKey.trim();
  const matchingSessionKey =
    !opts.settingsProvider || opts.settingsProvider === provider
      ? opts.sessionApiKey.trim()
      : '';
  if (trimmedFormKey || matchingSessionKey) {
    return { mode: 'live_llm', label: `Mode: Live LLM (${provider}, session key)` };
  }
  const supportsEnv = ENV_KEY_PROVIDERS.has(provider);
  if (opts.useServerEnv && supportsEnv) {
    if (hasDetectedEnvKeyForProvider(opts.detectedProviders, provider)) {
      return { mode: 'live_llm', label: `Mode: Live LLM (${provider}, server env key)` };
    }
    if (opts.detectedProviders) {
      return {
        mode: 'missing_server_key',
        label:
          opts.detectedProviders.server_env_allowed === false
            ? `Mode: ${provider} server env locked (enable CGS_AI_ALLOW_SERVER_ENV=1 or CGS_AUTH_TOKEN, or set API key)`
            : `Mode: ${provider} server key missing (configure key or disable server env)`,
      };
    }
    return { mode: 'live_llm', label: `Mode: Live LLM (${provider}, server env)` };
  }
  return { mode: 'offline_planner', label: 'Mode: Offline Planner (no cloud key configured)' };
}

/**
 * Format a compact step-by-step trace chain such as:
 * `Step 1: raycast -> Step 2: voigt_fit -> Step 3: obs_crossmatch -> Synthesis`
 */
export function formatAgentStepChain(
  steps: ReadonlyArray<Pick<AgentStepOutcome, 'step' | 'tool'>>,
  includeSynthesis: boolean,
): string {
  const safeSteps = Array.isArray(steps) ? steps.filter(isRecord) : [];
  const parts = safeSteps.map((s) => `Step ${s.step}: ${s.tool}`);
  if (includeSynthesis) {
    parts.push('Synthesis');
  }
  return parts.join(' -> ');
}

export interface AgentDashboardModalOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  onNotify?: (title: string, subtitle?: string) => void;
  onClose?: () => void;
  onToggleFloatingTerminal?: () => void;
  getToolAllowlist?: () => Record<AiToolId, boolean>;
  floatingWindowManager?: FloatingWindowManager;
}

export type ToolAllowlistCheckResult =
  | { allowed: true }
  | { allowed: false; blockedTools: string[]; reason: string };

/**
 * Enforce the user's AI tool allowlist before executing an agent task or skill.
 * Checks both the explicit `tool` parameter and all tools declared by `skill_id`.
 */
export function validateAgentTaskExecution(
  payload: { tool?: string; skill_id?: string },
  skills: readonly AiSkill[],
  allowlist: Record<AiToolId, boolean>,
): ToolAllowlistCheckResult {
  const requiredTools: string[] = [];
  if (payload.tool && payload.tool.trim()) {
    requiredTools.push(normalizeToolForAllowlist(payload.tool));
  }
  if (payload.skill_id && payload.skill_id.trim()) {
    const skill = skills.find((s) => s.id === payload.skill_id?.trim());
    if (skill && Array.isArray(skill.tools)) {
      requiredTools.push(
        ...skill.tools
          .filter((t): t is string => typeof t === 'string')
          .map(normalizeToolForAllowlist),
      );
    }
  }
  const blockedTools = findBlockedAiTools(requiredTools, allowlist);
  if (blockedTools.length > 0) {
    return {
      allowed: false,
      blockedTools,
      reason: `Blocked by AI tool allowlist: ${blockedTools.join(', ')} disabled in Settings (AI & Agent Providers).`,
    };
  }
  return { allowed: true };
}

const EXECUTABLE_TOOL_ALLOWLIST_MAP: Record<string, AiToolId> = {
  tng_spectra_catalog: 'tng_spectra',
  survey_catalog: 'survey',
  obs_crossmatch: 'survey',
  export_citations: 'export',
  save_artifact: 'export',
  spectrum_export: 'export',
  export_fits_2d: 'export',
  export_fits_cube: 'export',
  maps_render: 'field_map',
  maps_fits: 'field_map',
  list_artifacts: 'raycast',
};

const ALL_EXECUTE_TOOL_NAMES: ReadonlyArray<string> = [
  'raycast',
  'voigt_fit',
  'tng_spectra',
  'field_map',
  'survey',
  'export',
  'tng_spectra_catalog',
  'obs_crossmatch',
  'survey_catalog',
  'export_citations',
  'list_artifacts',
  'save_artifact',
  'maps_render',
  'maps_fits',
  'export_fits_2d',
  'export_fits_cube',
  'spectrum_export',
];

export function normalizeToolForAllowlist(toolName: string): string {
  if (typeof toolName !== 'string') return '';
  const trimmed = toolName.trim().toLowerCase();
  return EXECUTABLE_TOOL_ALLOWLIST_MAP[trimmed] ?? trimmed;
}

/**
 * Expand the Settings `aiToolAllowlist` map into the canonical executable tool names
 * accepted by `POST /api/ai/execute`'s `allowed_tools` filter.
 */
export function buildAllowedExecuteToolsList(allowlist: Record<AiToolId, boolean>): string[] {
  return ALL_EXECUTE_TOOL_NAMES.filter((name) =>
    isAiToolAllowed(normalizeToolForAllowlist(name), allowlist),
  );
}

/**
 * Resolve a Tasks-tab or allowlist tool identifier into a canonical executable
 * `POST /api/ai/execute` tool name and sensible default arguments.
 */
export function resolveExecutableToolForTask(
  toolName: string,
): { tool: string; defaultArgs: Record<string, unknown> } | null {
  const normalized = toolName.trim().toLowerCase();
  if (!normalized || normalized === 'slurm') {
    return null;
  }
  const canonical =
    normalized === 'tng_spectra'
      ? 'tng_spectra_catalog'
      : normalized === 'survey'
        ? 'survey_catalog'
        : normalized === 'export'
          ? 'export_citations'
          : normalized;

  const preset = EXECUTABLE_TOOL_PRESETS.find((p) => p.name === canonical);
  if (preset) {
    return { tool: preset.name, defaultArgs: { ...preset.defaultArgs } };
  }
  if (canonical === 'field_map' || canonical === 'maps_render') {
    return {
      tool: canonical,
      defaultArgs: { view: 'face', n_pix: 64, half_extent_kpc: 120 },
    };
  }
  if (ALL_EXECUTE_TOOL_NAMES.includes(canonical)) {
    return { tool: canonical, defaultArgs: {} };
  }
  return null;
}

/**
 * Enforce the user's AI tool allowlist before enabling, creating, or running an automation.
 * Disabling an automation (`enabled === false`) is always permitted.
 */
export function validateAgentAutomationExecution(
  payload: { enabled?: boolean; steps: readonly AutomationStep[] },
  skills: readonly AiSkill[],
  allowlist: Record<AiToolId, boolean>,
): ToolAllowlistCheckResult {
  if (payload.enabled === false) {
    return { allowed: true };
  }
  const requiredTools: string[] = [];
  for (const step of Array.isArray(payload.steps) ? payload.steps : []) {
    if (!isRecord(step) || typeof step.target !== 'string') continue;
    const target = step.target.trim();
    if (!target) continue;
    if (step.kind === 'tool') {
      requiredTools.push(normalizeToolForAllowlist(target));
    } else if (step.kind === 'skill') {
      const skill = skills.find((s) => s.id === target);
      if (skill && Array.isArray(skill.tools)) {
        requiredTools.push(
          ...skill.tools
            .filter((t): t is string => typeof t === 'string')
            .map(normalizeToolForAllowlist),
        );
      }
    }
  }
  const blockedTools = findBlockedAiTools(requiredTools, allowlist);
  if (blockedTools.length > 0) {
    return {
      allowed: false,
      blockedTools,
      reason: `Blocked by AI tool allowlist: automation requires disabled tool(s): ${blockedTools.join(', ')}.`,
    };
  }
  return { allowed: true };
}

export function buildAutomationRunRequestPayload(input: {
  policy?: 'ask' | 'auto_readonly' | 'full_auto';
  confirmed?: boolean;
  allowlist?: Record<AiToolId, boolean>;
  taskId?: string;
}): {
  tool_policy: 'ask' | 'auto_readonly' | 'full_auto';
  confirmed: boolean;
  aiToolAllowlist?: Record<AiToolId, boolean>;
  task_id?: string;
} {
  return {
    tool_policy: input.policy ?? 'auto_readonly',
    confirmed: Boolean(input.confirmed),
    ...(input.allowlist ? { aiToolAllowlist: { ...input.allowlist } } : {}),
    ...(input.taskId?.trim() ? { task_id: input.taskId.trim() } : {}),
  };
}

export function formatAutomationLastRun(
  auto: Pick<AiAutomation, 'last_run_at' | 'last_run_status' | 'last_run_summary' | 'run_history'>,
): string {
  if (!auto.last_run_status && !auto.last_run_at) {
    return 'Never run';
  }
  const statusLabel =
    auto.last_run_status === 'failed'
      ? 'Failed'
      : auto.last_run_status === 'cancelled'
        ? 'Cancelled'
        : 'Completed';
  const count = Array.isArray(auto.run_history) ? auto.run_history.length : 0;
  const parts: string[] = [statusLabel];
  if (auto.last_run_summary) {
    parts.push(auto.last_run_summary);
  }
  if (count > 0) {
    parts.push(`${count} ${count === 1 ? 'run' : 'runs'}`);
  }
  return parts.join(' — ');
}

/** Return a copy of the MCP tool manifest restricted to tools enabled in the allowlist. */
export function filterAgentManifest(
  manifest: AiToolsManifest,
  allowlist: Record<AiToolId, boolean>,
): AiToolsManifest {
  const safeTools = Array.isArray(manifest.tools) ? manifest.tools : [];
  return {
    ...manifest,
    tools: filterAllowedAiTools(safeTools, allowlist),
  };
}

export const AGENT_DASHBOARD_TABS: ReadonlyArray<{ id: AgentDashboardTab; label: string }> = [
  { id: 'tasks', label: 'Tasks' },
  { id: 'orchestrator', label: 'Orchestrator DAG' },
  { id: 'workers', label: 'Workers' },
  { id: 'artifacts', label: 'Artifacts' },
  { id: 'skills', label: 'Skills' },
  { id: 'automations', label: 'Automations' },
  { id: 'tools', label: 'Tools & BYO-AI' },
  { id: 'cluster', label: 'Cluster / Slurm' },
  { id: 'terminal', label: 'Terminal' },
];

export const TRIGGER_LABELS: Record<AiAutomation['trigger'], string> = {
  on_snapshot_load: 'On Snapshot Load',
  on_cutout_fetch: 'On Cutout Fetch',
  manual_pipeline: 'Manual Pipeline',
};

const PROVIDER_DEFAULTS: Record<string, { model: string; endpoint: string }> = {
  anthropic: {
    model: 'claude-sonnet-4-5',
    endpoint: 'https://api.anthropic.com/v1/messages',
  },
  openai: {
    model: 'gpt-4.1',
    endpoint: 'https://api.openai.com/v1/chat/completions',
  },
  gemini: {
    model: 'gemini-2.5-pro',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
  },
  openrouter: {
    model: 'anthropic/claude-sonnet-4',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
  },
  ollama: {
    model: 'qwen2.5:14b',
    endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
  },
  openai_compatible: {
    model: 'local-model',
    endpoint: 'http://127.0.0.1:8000/v1/chat/completions',
  },
};

export const ENV_KEY_PROVIDERS: ReadonlySet<string> = new Set([
  'anthropic',
  'openai',
  'gemini',
  'openrouter',
]);

function hasRawEnvKeyForProvider(
  detected: DetectedAiProviders | null,
  provider: string,
): boolean {
  if (!detected) return false;
  switch (provider) {
    case 'anthropic':
      return Boolean(detected.env_keys.anthropic);
    case 'openai':
      return Boolean(detected.env_keys.openai);
    case 'gemini':
      return Boolean(detected.env_keys.gemini);
    case 'openrouter':
      return Boolean(detected.env_keys.openrouter);
    default:
      return false;
  }
}

export function hasDetectedEnvKeyForProvider(
  detected: DetectedAiProviders | null,
  provider: string,
): boolean {
  if (!detected || detected.server_env_allowed === false) return false;
  return hasRawEnvKeyForProvider(detected, provider);
}

/**
 * Convert a Settings base URL to a `/api/ai/proxy` `endpoint_url` override.
 * Default provider base URLs return empty string so the server uses its canonical
 * full endpoint path (e.g. `/v1/chat/completions`, `/v1/messages`, `:generateContent`).
 */
export function normalizeSettingsBaseUrlForProxy(provider: string, baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) return '';
  const defaultBase =
    AI_PROVIDER_DEFAULTS[provider as AiProviderId]?.baseUrl?.replace(/\/+$/, '') ?? '';
  const normalized = trimmed.replace(/\/+$/, '');
  if (defaultBase && normalized === defaultBase) {
    return '';
  }
  if (
    (provider === 'ollama' || provider === 'openai_compatible') &&
    normalized.endsWith('/v1')
  ) {
    return `${normalized}/chat/completions`;
  }
  return trimmed;
}

export interface AiProxyRequestInput {
  provider: string;
  model: string;
  endpointUrl?: string;
  formApiKey?: string;
  sessionApiKey?: string;
  settingsProvider?: string;
  useServerEnv?: boolean;
  prompt: string;
  reasoningEffort?: AiReasoningEffort;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface AiProxyRequestPayload {
  provider: string;
  model: string;
  endpoint_url?: string;
  api_key?: string;
  use_server_env?: boolean;
  messages: Array<{ role: 'user'; content: string }>;
  reasoning_effort?: AiReasoningEffort;
  temperature?: number;
  max_tokens?: number;
}

/**
 * Build the JSON payload for `POST /api/ai/proxy`, connecting Settings/OAuth session keys
 * and user-selectable server environment authentication (`use_server_env`).
 */
export function buildAiProxyRequestPayload(input: AiProxyRequestInput): AiProxyRequestPayload {
  const trimmedFormKey = input.formApiKey?.trim() ?? '';
  const matchingSessionKey =
    !input.settingsProvider || input.settingsProvider === input.provider
      ? input.sessionApiKey?.trim() ?? ''
      : '';
  const supportsEnv = ENV_KEY_PROVIDERS.has(input.provider);

  let resolvedApiKey: string | undefined;
  let useServerEnv = false;
  if (trimmedFormKey) {
    resolvedApiKey = trimmedFormKey;
  } else if (Boolean(input.useServerEnv) && supportsEnv) {
    useServerEnv = true;
  } else if (matchingSessionKey) {
    resolvedApiKey = matchingSessionKey;
  }

  const trimmedEndpoint = input.endpointUrl?.trim() ?? '';
  const trimmedModel = input.model.trim();
  const caps = getAiModelCapabilities(input.provider, trimmedModel);
  const payload: AiProxyRequestPayload = {
    provider: input.provider,
    model: trimmedModel,
    ...(trimmedEndpoint ? { endpoint_url: trimmedEndpoint } : {}),
    ...(resolvedApiKey ? { api_key: resolvedApiKey } : {}),
    ...(useServerEnv ? { use_server_env: true } : {}),
    messages: [{ role: 'user', content: input.prompt }],
  };
  if (caps.supportsEffort && input.reasoningEffort) {
    payload.reasoning_effort = input.reasoningEffort;
  }
  if (
    caps.fixedTemperature === null &&
    typeof input.temperature === 'number' &&
    Number.isFinite(input.temperature)
  ) {
    payload.temperature = Math.max(0, Math.min(2, input.temperature));
  }
  if (
    typeof input.maxOutputTokens === 'number' &&
    Number.isFinite(input.maxOutputTokens) &&
    input.maxOutputTokens > 0
  ) {
    payload.max_tokens = Math.max(1, Math.round(input.maxOutputTokens));
  }
  return payload;
}

export interface AiExecutionLogEntry {
  id: string;
  tool: string;
  policy: 'ask' | 'auto_readonly' | 'full_auto';
  status: 'completed' | 'confirm_required' | 'error';
  latencyMs: number | null;
  summary: string;
  artifactName?: string;
  outputPreview: string;
  timestampMs: number;
}

export interface ExecutableToolPreset {
  name: string;
  label: string;
  defaultArgs: Record<string, unknown>;
}

export const EXECUTABLE_TOOL_PRESETS: ReadonlyArray<ExecutableToolPreset> = [
  {
    name: 'tng_spectra_catalog',
    label: 'TNG SALSA Spectra Catalog',
    defaultArgs: {},
  },
  {
    name: 'export_citations',
    label: 'Export Reproducibility Citations',
    defaultArgs: { format: 'bibtex' },
  },
  {
    name: 'raycast',
    label: 'Cast Sightline Ray',
    defaultArgs: { impact_kpc: 50, ions: ['H I', 'O VI'] },
  },
  {
    name: 'voigt_fit',
    label: 'Voigt Profile Fit (Demo COS O VI)',
    defaultArgs: { preset: 'cos_ovi', max_iterations: 25 },
  },
  {
    name: 'obs_crossmatch',
    label: 'COS-Halos O VI Cross-Match',
    defaultArgs: {
      survey_id: 'cos_halos',
      ion: 'OVI',
      sub_sample: 'SF',
      sim_x: [0.1, 0.25, 0.4, 0.6],
      sim_y: [14.8, 14.55, 14.32, 13.95],
    },
  },
  {
    name: 'survey_catalog',
    label: 'Absorber Catalog Survey',
    defaultArgs: { num_rays: 8, b_min_kpc: 15, b_max_kpc: 150, seed: 42 },
  },
  {
    name: 'list_artifacts',
    label: 'List Workspace Artifacts',
    defaultArgs: {},
  },
  {
    name: 'save_artifact',
    label: 'Save Workspace Artifact',
    defaultArgs: {
      name: 'agent_note.md',
      format: 'markdown',
      summary: 'Quick note from Agent Dashboard',
      content: '# Science Note\nGenerated from Agent Dashboard.',
    },
  },
];

export function buildMcpBridgeConfig(cgsUrl = 'http://127.0.0.1:8790'): string {
  const cleanUrl = cgsUrl.trim().replace(/\/+$/, '') || 'http://127.0.0.1:8790';
  return JSON.stringify(
    {
      mcpServers: {
        'cosmic-gas-studio': {
          command: 'python3',
          args: ['scripts/cgs_mcp_server.py'],
          env: {
            CGS_URL: cleanUrl,
          },
        },
      },
    },
    null,
    2,
  );
}

export function formatByteSize(bytes: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export class AgentDashboardModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  readonly el: HTMLDivElement;

  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onNotify?: (title: string, subtitle?: string) => void;
  private readonly onClose?: () => void;
  private readonly onToggleFloatingTerminal?: () => void;
  private readonly getToolAllowlist: () => Record<AiToolId, boolean>;
  private readonly windowManager?: FloatingWindowManager;
  private terminalPanel: TerminalWorkbenchPanel | null = null;
  private floatingTerminalDrawer: TerminalWorkbenchDrawer | null = null;
  private floatingTerminalTransition = false;

  private toolAllowlist: Record<AiToolId, boolean>;
  private openState = false;
  private activeTab: AgentDashboardTab = 'tasks';
  private openerEl: HTMLElement | null = null;
  private loading = false;
  private hasLoadedOnce = false;
  private errorBanner = '';
  private expandedArtifactId: string | null = null;
  private expandedSkillId: string | null = null;

  private tasks: AiTask[] = [];
  private artifacts: AiArtifact[] = [];
  private skills: AiSkill[] = [];
  private skillsDir = '~/.config/cosmic-gas-studio/skills';
  private automations: AiAutomation[] = [];
  private manifest: AiToolsManifest | null = null;

  // Session-only BYO-AI state (API key is never persisted to browser storage or logged)
  private provider = 'ollama';
  private model = PROVIDER_DEFAULTS.ollama.model;
  private endpointUrl = '';
  private sessionApiKey = '';
  private useServerEnv = false;
  private useServerEnvTouched = false;
  private detectedProviders: DetectedAiProviders | null = null;
  private proxyPrompt = '';
  private proxyReply = '';
  private proxyLatencyMs: number | null = null;
  private proxyBusy = false;

  // Live tool quick-runner state
  private execTool = EXECUTABLE_TOOL_PRESETS[0].name;
  private execPolicy: 'ask' | 'auto_readonly' | 'full_auto' = 'auto_readonly';
  private execConfirmed = false;
  private execArgsText = JSON.stringify(EXECUTABLE_TOOL_PRESETS[0].defaultArgs, null, 2);
  private execBusy = false;
  private execLog: AiExecutionLogEntry[] = [];
  private runningAutomationId: string | null = null;
  private pendingConfirmAutomationId: string | null = null;
  private taskBusy = false;
  private pendingConfirmTask: {
    title: string;
    skill_id?: string;
    tool?: string;
    taskId?: string;
    confirmedTool?: string;
  } | null = null;

  // Multi-step Autonomous Goal Runner state
  private agentGoal =
    'Cast a sightline at 75 kpc, fit Voigt profile, and crossmatch against COS-Halos';
  private agentPolicy: 'ask' | 'auto_readonly' | 'full_auto' = 'auto_readonly';
  private agentMaxSteps = 5;
  private agentBusy = false;
  private agentResult: AgentPlanAndRunResult | null = null;
  private agentError = '';

  private dialogEl!: HTMLDivElement;
  private navListEl!: HTMLDivElement;
  private headerTitleEl!: HTMLHeadingElement;
  private statusEl!: HTMLDivElement;
  private bodyEl!: HTMLDivElement;
  private unsubSettings: (() => void) | null = null;
  private refreshAbortCtrl: AbortController | null = null;
  private agentAbortCtrl: AbortController | null = null;
  private activeAgentTaskId: string | null = null;
  private automationAbortCtrl: AbortController | null = null;
  private activeAutomationTaskId: string | null = null;
  private proxyAbortCtrl: AbortController | null = null;
  private execAbortCtrl: AbortController | null = null;
  private activeExecTaskId: string | null = null;
  private taskAbortCtrl: AbortController | null = null;
  private mutationAborts = new Set<AbortController>();
  private refreshSeq = 0;
  private destroyed = false;
  private unbindBackdrop: (() => void) | null = null;
  private clusterPanel: ClusterWorkbenchPanel;
  private clusterJobCount = 0;
  private readonly orcaPanel: AstroOrcaPanel;
  private orcaDagCount = 0;
  private readonly workerPanel: WorkerSupervisorPanel;
  private activeWorkerCount = 0;
  private suppressNextTerminalAutoRefresh = false;

  constructor(options: AgentDashboardModalOptions = {}) {
    this.apiBase = (options.apiBase ?? '').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.onNotify = options.onNotify;
    this.onClose = options.onClose;
    this.onToggleFloatingTerminal = options.onToggleFloatingTerminal;
    this.windowManager = options.floatingWindowManager;
    this.orcaPanel = new AstroOrcaPanel({
      apiBase: this.apiBase,
      fetchImpl: this.fetchImpl,
      onNotify: this.onNotify,
      floatingWindowManager: this.windowManager,
      onBeforeFloat: () => {
        if (this.openState) {
          this.close({ silent: true, restoreFocus: false });
        }
      },
      onDagCountChange: (count) => {
        this.orcaDagCount = count;
        if (this.openState && !this.destroyed) this.renderNav();
      },
      onViewInWorkers: (target) => {
        this.openWorkersForDagNode(target);
      },
      onOpenSlurmTab: (target) => {
        this.openClusterForDagNode(target);
      },
    });
    this.workerPanel = new WorkerSupervisorPanel({
      apiBase: this.apiBase,
      fetchFn: this.fetchImpl,
      onStatusToast: this.onNotify,
      onWorkerCountChange: (count) => {
        this.activeWorkerCount = count;
        if (this.openState && !this.destroyed) {
          this.renderNav();
        }
      },
      onAttachTerminal: (worker) => {
        void this.attachWorkerTerminal(worker);
      },
    });
    this.getToolAllowlist =
      options.getToolAllowlist ?? (() => settingsStore.get().aiToolAllowlist);
    this.toolAllowlist = { ...this.getToolAllowlist() };
    this.clusterPanel = new ClusterWorkbenchPanel({
      apiBase: this.apiBase,
      fetchImpl: this.fetchImpl,
      onNotify: this.onNotify,
      onJobCountChange: (count) => {
        this.clusterJobCount = count;
        if (this.openState && !this.destroyed) {
          this.renderNav();
        }
      },
    });

    const aiCfg = settingsStore.getAiProviderConfig();
    this.execPolicy = aiCfg.toolPolicy;
    this.agentPolicy = aiCfg.toolPolicy;
    this.agentMaxSteps = Math.max(1, Math.min(5, aiCfg.maxToolSteps));

    this.syncProxyConfigFromSettings(settingsStore.get());
    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (this.destroyed) return;
      if (changed.has('aiToolPolicy')) {
        this.execPolicy = settings.aiToolPolicy;
        this.agentPolicy = settings.aiToolPolicy;
      }
      if (changed.has('aiMaxToolSteps')) {
        this.agentMaxSteps = Math.max(1, Math.min(5, settings.aiMaxToolSteps));
      }
      if (changed.has('aiToolAllowlist')) {
        this.toolAllowlist = { ...this.getToolAllowlist() };
      }
      if (
        changed.has('aiProvider') ||
        changed.has('aiModelId') ||
        changed.has('aiBaseUrl') ||
        changed.has('aiUseServerEnv')
      ) {
        this.syncProxyConfigFromSettings(settings);
      }
      if (
        this.openState &&
        (changed.has('aiProvider') ||
          changed.has('aiModelId') ||
          changed.has('aiBaseUrl') ||
          changed.has('aiUseServerEnv') ||
          changed.has('aiToolPolicy') ||
          changed.has('aiMaxToolSteps') ||
          changed.has('aiToolAllowlist'))
      ) {
        this.renderBody();
      }
    });

    this.el = document.createElement('div');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.id = 'agent-dashboard-modal';
    this.el.className = 'modal-backdrop agent-ws-backdrop';
    this.el.setAttribute('data-agent-dashboard', '');
    this.el.hidden = true;

    this.buildShell();
    this.bindGlobalEvents();
  }

  private apiUrl(path: string): string {
    return `${this.apiBase}${path}`;
  }

  private syncProxyConfigFromSettings(settings: StudioSettings): void {
    const provider = settings.aiProvider;
    const defaults = PROVIDER_DEFAULTS[provider] ?? PROVIDER_DEFAULTS.ollama;
    this.provider = provider;
    this.model = settings.aiModelId.trim() || defaults.model;
    this.endpointUrl = normalizeSettingsBaseUrlForProxy(provider, settings.aiBaseUrl);
    this.useServerEnvTouched = false;
    this.syncDefaultUseServerEnv();
  }

  private resolveStoredSessionKey(provider: string = this.provider): {
    key: string;
    settingsProvider: string;
  } {
    const settings = settingsStore.get();
    if ((AI_PROVIDER_ORDER as readonly string[]).includes(provider)) {
      const providerKey = getAiProviderApiKey(provider as AiProviderId);
      if (providerKey) {
        return { key: providerKey, settingsProvider: provider };
      }
    }
    return {
      key: settings.aiProvider === provider ? (getAiSessionApiKey() ?? '') : '',
      settingsProvider: settings.aiProvider,
    };
  }

  private resolveFallbackProviderConfig(primaryProvider: string): {
    provider: AiProviderId;
    model: string;
    baseUrl: string;
    sessionApiKey: string;
    useServerEnv: boolean;
    reasoningEffort?: AiReasoningEffort;
    temperature?: number;
    maxOutputTokens?: number;
  } | null {
    const settings = settingsStore.get();
    const fallback = settings.aiFallbackProvider;
    if (fallback === 'none' || fallback === primaryProvider) return null;
    const profile = settings.aiProfiles[fallback];
    const defaults = PROVIDER_DEFAULTS[fallback] ?? PROVIDER_DEFAULTS.ollama;
    const storedKey = getAiProviderApiKey(fallback) ?? '';
    const serverEnvAllowed = this.detectedProviders?.server_env_allowed !== false;
    const canUseEnv =
      serverEnvAllowed &&
      ENV_KEY_PROVIDERS.has(fallback) &&
      (hasDetectedEnvKeyForProvider(this.detectedProviders, fallback) ||
        Boolean(settings.aiUseServerEnv));
    const isLocal = fallback === 'ollama';
    if (!storedKey && !canUseEnv && !isLocal) return null;
    return {
      provider: fallback,
      model: profile?.modelId?.trim() || defaults.model,
      baseUrl: normalizeSettingsBaseUrlForProxy(fallback, profile?.baseUrl ?? ''),
      sessionApiKey: storedKey,
      useServerEnv: !storedKey && canUseEnv,
      reasoningEffort: profile?.reasoningEffort,
      temperature: profile?.temperature,
      maxOutputTokens: profile?.maxOutputTokens,
    };
  }

  private syncDefaultUseServerEnv(): void {
    const serverEnvAllowed = this.detectedProviders?.server_env_allowed !== false;
    if (!serverEnvAllowed) {
      this.useServerEnv = false;
      return;
    }
    if (this.useServerEnvTouched) return;
    const settings = settingsStore.get();
    const resolvedKey = this.resolveStoredSessionKey(this.provider);
    const hasSessionKey =
      this.sessionApiKey.trim().length > 0 || resolvedKey.key.length > 0;
    this.useServerEnv =
      !hasSessionKey &&
      (Boolean(settings.aiUseServerEnv && settings.aiProvider === this.provider) ||
        hasDetectedEnvKeyForProvider(this.detectedProviders, this.provider));
  }

  private buildShell(): void {
    const dialog = document.createElement('div');
    dialog.className = 'agent-ws-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'agent-ws-title');
    dialog.tabIndex = -1;
    this.dialogEl = dialog;

    // Left navigation rail
    const rail = document.createElement('aside');
    rail.className = 'agent-ws-rail';

    const railHead = document.createElement('div');
    railHead.className = 'agent-ws-rail-head';
    railHead.innerHTML = `
      <span class="agent-ws-eyebrow">AI Science Workspace</span>
      <h2 id="agent-ws-title" class="agent-ws-title">Agent Dashboard</h2>
    `;

    this.navListEl = document.createElement('div');
    this.navListEl.className = 'agent-ws-nav';
    this.navListEl.setAttribute('role', 'tablist');
    this.navListEl.setAttribute('aria-orientation', 'vertical');
    this.navListEl.setAttribute('aria-label', 'Agent Dashboard sections');

    rail.append(railHead, this.navListEl);

    // Main content pane
    const main = document.createElement('section');
    main.className = 'agent-ws-main';

    const head = document.createElement('header');
    head.className = 'agent-ws-header';

    this.headerTitleEl = document.createElement('h3');
    this.headerTitleEl.className = 'agent-ws-pane-title';
    this.headerTitleEl.textContent = 'Tasks';

    const headActions = document.createElement('div');
    headActions.className = 'agent-ws-header-actions';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'agent-ws-btn';
    refreshBtn.setAttribute('data-agent-refresh', '');
    refreshBtn.textContent = 'Refresh';
    refreshBtn.addEventListener('click', () => {
      void this.refreshAll();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'agent-ws-btn agent-ws-btn-close';
    closeBtn.setAttribute('data-agent-close', '');
    closeBtn.setAttribute('aria-label', 'Close Agent Dashboard');
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => this.close());

    headActions.append(refreshBtn, closeBtn);
    head.append(this.headerTitleEl, headActions);

    this.statusEl = document.createElement('div');
    this.statusEl.className = 'agent-ws-status';
    this.statusEl.setAttribute('role', 'status');
    this.statusEl.setAttribute('aria-live', 'polite');
    this.statusEl.hidden = true;

    this.bodyEl = document.createElement('div');
    this.bodyEl.id = AGENT_DASHBOARD_TABPANEL_ID;
    this.bodyEl.className = 'agent-ws-body';
    this.bodyEl.setAttribute('role', 'tabpanel');
    this.bodyEl.setAttribute('aria-labelledby', agentDashboardTabId(this.activeTab));

    main.append(head, this.statusEl, this.bodyEl);
    dialog.append(rail, main);
    this.el.append(dialog);

    this.unbindBackdrop?.();
    this.unbindBackdrop = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) this.close();
    });

    this.renderNav();
    this.renderBody();
  }

  private getFocusableElements(): HTMLElement[] {
    const canGetStyle =
      typeof window !== 'undefined' && typeof window.getComputedStyle === 'function';
    return Array.from(this.dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => {
        if (!el.isConnected || el.hidden || el.closest('[hidden]')) return false;
        if (el.tabIndex < 0) return false;
        if (!canGetStyle) return true;
        try {
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden';
        } catch {
          return true;
        }
      },
    );
  }

  private readonly onAiConfigChanged = (ev: Event): void => {
    if (this.destroyed) return;
    const detail = (ev as CustomEvent<AiProviderRuntimeConfig | undefined>).detail;
    const nextAllowlist = detail?.toolAllowlist ?? this.getToolAllowlist();
    this.toolAllowlist = { ...nextAllowlist };
    if (this.openState) {
      this.renderNav();
      this.renderBody();
    }
  };

  private bindGlobalEvents(): void {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('cgs:ai-config-changed', this.onAiConfigChanged);
    }

    this.el.addEventListener('keydown', (ev) => {
      if (!this.openState || this.destroyed) return;
      if (ev.key === 'Escape') {
        if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || isPtyShellTarget(ev.target)) {
          return;
        }
        consumeEscapeEvent(ev);
        this.close();
        return;
      }

      if (ev.key === 'Tab') {
        const focusables = this.getFocusableElements();
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const target = resolveFocusTrapTarget(
          focusables,
          active,
          active !== null && this.dialogEl.contains(active),
          ev.shiftKey,
        );
        if (target === 'container') {
          ev.preventDefault();
          this.dialogEl.focus({ preventScroll: true });
        } else if (target !== null) {
          ev.preventDefault();
          target.focus();
        }
      }
    });
  }

  private focusTrap: ModalFocusTrap | null = null;

  isOpen(): boolean {
    return this.openState;
  }

  open(tab?: AgentDashboardTab): void {
    if (this.destroyed) return;
    this.el.setAttribute('aria-hidden', 'false');
    if (tab && AGENT_DASHBOARD_TABS.some((t) => t.id === tab)) {
      this.activeTab = tab;
    }
    this.toolAllowlist = { ...this.getToolAllowlist() };
    this.openerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.openState = true;
    this.el.hidden = false;
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.dialogEl)).activate({ focusFirst: false });
    if (!this.hasLoadedOnce) {
      this.loading = true;
    }
    this.renderNav();
    this.renderBody();
    void this.refreshAll();

    const activeBtn = this.navListEl.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    activeBtn?.focus();
    this._bindRovingTablists();
  }

  private cancelServerTask(taskId: string | null): void {
    if (!taskId) return;
    void this.fetchImpl(this.apiUrl(`/api/ai/tasks/${encodeURIComponent(taskId)}/cancel`), {
      method: 'POST',
    }).catch(() => {
      // Best-effort server-side cancellation.
    });
  }

  private cancelActiveAgentTask(): void {
    const taskId = this.activeAgentTaskId;
    this.activeAgentTaskId = null;
    this.cancelServerTask(taskId);
  }

  private cancelActiveAutomationTask(): void {
    const taskId = this.activeAutomationTaskId;
    this.activeAutomationTaskId = null;
    this.cancelServerTask(taskId);
  }

  private cancelActiveExecTask(): void {
    const taskId = this.activeExecTaskId;
    this.activeExecTaskId = null;
    this.cancelServerTask(taskId);
  }

  private async preRegisterServerTask(
    payload: { title: string; summary: string; skill_id?: string; automation_id?: string },
    signal: AbortSignal,
  ): Promise<string | null> {
    try {
      const taskRes = await this.fetchImpl(this.apiUrl('/api/ai/tasks'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: payload.title,
          status: 'running',
          summary: payload.summary,
          ...(payload.skill_id ? { skill_id: payload.skill_id } : {}),
          ...(payload.automation_id ? { automation_id: payload.automation_id } : {}),
        }),
        signal,
      });
      if (taskRes.ok) {
        const taskData = await safeParseJsonObject(taskRes);
        const taskObj = isRecord(taskData.task) ? taskData.task : null;
        if (taskObj && typeof taskObj.id === 'string' && taskObj.id.trim()) {
          return taskObj.id.trim();
        }
      }
    } catch {
      if (signal.aborted) {
        throw new Error('Aborted');
      }
      // Fall back to server-allocated task_id if pre-registration is unavailable.
    }
    return null;
  }

  private abortActiveRequests(): void {
    this.cancelActiveAgentTask();
    this.cancelActiveAutomationTask();
    this.cancelActiveExecTask();
    this.refreshAbortCtrl?.abort();
    this.refreshAbortCtrl = null;
    this.agentAbortCtrl?.abort();
    this.agentAbortCtrl = null;
    this.automationAbortCtrl?.abort();
    this.automationAbortCtrl = null;
    this.proxyAbortCtrl?.abort();
    this.proxyAbortCtrl = null;
    this.execAbortCtrl?.abort();
    this.execAbortCtrl = null;
    this.taskAbortCtrl?.abort();
    this.taskAbortCtrl = null;
    if (this.mutationAborts) {
      for (const ctrl of this.mutationAborts) {
        ctrl.abort();
      }
      this.mutationAborts.clear();
    }
    this.loading = false;
    this.taskBusy = false;
    this.agentBusy = false;
    this.runningAutomationId = null;
    this.proxyBusy = false;
    this.execBusy = false;
  }

  close(opts?: { silent?: boolean; restoreFocus?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.el.setAttribute('aria-hidden', 'true');
    if (!this.openState) return;
    this.openState = false;
    if (!this.orcaPanel?.isFloated()) {
      this.orcaPanel?.unmount();
    } else {
      this.orcaPanel.detachContainer();
    }
    this.clusterPanel?.unmount();
    this.workerPanel?.unmount();
    if (!this.floatingTerminalTransition && !this.terminalPanel?.isFloated()) {
      this.terminalPanel?.pausePolling();
      this.terminalPanel?.closeShell();
    }
    this.abortActiveRequests();
    this.refreshSeq += 1;
    this.el.hidden = true;
    this.el.classList.remove('open');
    if (!opts?.silent) {
      this.onClose?.();
    }
    if (
      opts?.restoreFocus !== false &&
      this.openerEl &&
      typeof document !== 'undefined' &&
      typeof document.contains === 'function' &&
      this.openerEl.isConnected !== false &&
      document.contains(this.openerEl)
    ) {
      this.openerEl.focus();
    }
    this.openerEl = null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._unbindRovingTablists();
    this.unbindBackdrop?.();
    this.unbindBackdrop = null;
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.openState = false;
    this.orcaPanel?.destroy();
    this.workerPanel?.destroy();
    this.abortActiveRequests();
    this.clusterPanel?.destroy();
    this.refreshSeq += 1;
    this.unsubSettings?.();
    this.unsubSettings = null;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('cgs:ai-config-changed', this.onAiConfigChanged);
    }
    this.terminalPanel?.destroy();
    this.terminalPanel = null;
    this.floatingTerminalDrawer?.destroy();
    this.floatingTerminalDrawer = null;
    this.el.remove();
  }

  setTab(tab: AgentDashboardTab): void {
    if (this.destroyed || this.activeTab === tab) return;
    if (!AGENT_DASHBOARD_TABS.some((t) => t.id === tab)) return;
    this.activeTab = tab;
    this.errorBanner = '';
    this.renderNav();
    this.renderBody();
  }

  getActiveTab(): AgentDashboardTab {
    return this.activeTab;
  }

  getOrcaPanel(): AstroOrcaPanel {
    return this.orcaPanel;
  }

  getWorkerPanel(): WorkerSupervisorPanel {
    return this.workerPanel;
  }

  getClusterPanel(): ClusterWorkbenchPanel {
    return this.clusterPanel;
  }

  getTerminalPanel(): TerminalWorkbenchPanel | null {
    return this.terminalPanel;
  }

  private ensureTerminalPanel(): TerminalWorkbenchPanel {
    if (!this.terminalPanel) {
      this.terminalPanel = new TerminalWorkbenchPanel({
        apiBase: this.apiBase,
        fetchImpl: this.fetchImpl,
        mode: 'embedded',
        floatingWindowManager: this.windowManager,
        onNotify: this.onNotify,
        onBeforeFloat: () => {
          this.floatingTerminalTransition = true;
          try {
            if (this.openState) {
              this.close({ silent: true, restoreFocus: false });
            }
          } finally {
            this.floatingTerminalTransition = false;
          }
        },
        onFloatChange: (floated) => {
          if (!floated && !this.destroyed) {
            if (this.openState && this.activeTab === 'terminal') {
              this.renderBody();
            } else if (!this.openState) {
              this.terminalPanel?.pausePolling();
              this.terminalPanel?.closeShell();
            }
          }
        },
        onToggleFloatingDrawer: () => this.toggleFloatingTerminal(),
      });
    }
    return this.terminalPanel;
  }

  /**
   * Cross-tab Command Center handoff: switch to the Terminal tab and open or
   * focus a terminal session rooted in the worker's confined `workdir` with
   * worker quick-inspection commands.
   */
  async attachWorkerTerminal(worker: WorkerRecord): Promise<TerminalSessionSummary | null> {
    if (this.destroyed) return null;
    const panel = this.ensureTerminalPanel();
    this.suppressNextTerminalAutoRefresh = true;
    if (this.activeTab !== 'terminal') {
      this.setTab('terminal');
    } else {
      this.renderBody();
    }
    this.suppressNextTerminalAutoRefresh = false;

    const session = await panel.attachToWorkdir({
      cwd: worker.workdir,
      label: `worker: ${worker.name}`,
      workerId: worker.id,
      workerName: worker.name,
      workerKind: worker.kind,
      pid: worker.pid ?? null,
    });
    if (!this.destroyed && this.openState) {
      this.renderNav();
    }
    return session;
  }

  /**
   * Cross-tab Command Center handoff: jump from an Astro-Orca DAG node to the
   * Workers tab with matching worker selection or pre-filled spawn context.
   */
  openWorkersForDagNode(target: DagNodeHandoffTarget): void {
    if (this.destroyed) return;
    this.workerPanel.focusForDagNode({
      dagId: target.dagId,
      dagName: target.dagName,
      nodeId: target.node.id,
      nodeLabel: target.node.label,
      tool: target.node.tool,
      slurmJobId: target.node.slurm_job_id ?? null,
      kind: isSlurmTargetedNode(target.node) ? 'slurm_job' : 'python_science',
    });
    this.setTab('workers');
    this.onNotify?.('Switched to Workers', `${target.node.label} (${target.dagName})`);
  }

  /**
   * Cross-tab Command Center handoff: jump from a Slurm-targeted Astro-Orca
   * DAG node directly to the Cluster / Slurm tab and highlight the node/job.
   */
  openClusterForDagNode(target: DagNodeHandoffTarget): void {
    if (this.destroyed) return;
    this.clusterPanel.focusDagNode({
      dagId: target.dagId,
      dagName: target.dagName,
      nodeId: target.node.id,
      nodeLabel: target.node.label,
      slurmJobId: target.node.slurm_job_id ?? null,
      slurmSpec: target.node.slurm_spec ?? null,
    });
    this.setTab('cluster');
    this.onNotify?.('Switched to Cluster / Slurm', `${target.node.label} (${target.dagName})`);
  }

  async refreshAll(): Promise<void> {
    if (this.destroyed) return;
    this.refreshAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.refreshAbortCtrl = ctrl;
    const seq = ++this.refreshSeq;
    const isCurrent = (): boolean =>
      !this.destroyed && !ctrl.signal.aborted && seq === this.refreshSeq;
    const abortableFetch: typeof fetch = (input, init) =>
      this.fetchImpl(input, { ...init, signal: ctrl.signal });

    this.loading = true;
    this.errorBanner = '';
    this.updateStatusBanner();

    try {
      const [tasksRes, artRes, skillsRes, autoRes, toolsRes, detected] = await Promise.all([
        abortableFetch(this.apiUrl('/api/ai/tasks')),
        abortableFetch(this.apiUrl('/api/ai/artifacts')),
        abortableFetch(this.apiUrl('/api/ai/skills')),
        abortableFetch(this.apiUrl('/api/ai/automations')),
        abortableFetch(this.apiUrl('/api/ai/tools')),
        detectLocalAiProviders(this.apiBase, abortableFetch).catch(() => null),
      ]);
      if (!isCurrent()) return;

      const failedEndpoints: string[] = [];
      const parseEndpointJson = async <T>(
        label: string,
        res: Response,
        arrayKey: string,
      ): Promise<T | null> => {
        if (!res.ok) {
          failedEndpoints.push(`${label} (HTTP ${res.status})`);
          return null;
        }
        try {
          const parsed = (await res.json()) as unknown;
          if (!isRecord(parsed)) {
            failedEndpoints.push(`${label} (invalid JSON)`);
            return null;
          }
          if (!Array.isArray(parsed[arrayKey])) {
            failedEndpoints.push(`${label} (unexpected payload)`);
            return null;
          }
          return parsed as T;
        } catch {
          failedEndpoints.push(`${label} (invalid JSON)`);
          return null;
        }
      };

      const [tasksData, artData, skillsData, autoData, manifestData] = await Promise.all([
        parseEndpointJson<{ tasks?: AiTask[] }>('tasks', tasksRes, 'tasks'),
        parseEndpointJson<{ artifacts?: AiArtifact[] }>('artifacts', artRes, 'artifacts'),
        parseEndpointJson<{ skills?: AiSkill[]; skills_dir?: string }>('skills', skillsRes, 'skills'),
        parseEndpointJson<{ automations?: AiAutomation[] }>('automations', autoRes, 'automations'),
        parseEndpointJson<AiToolsManifest>('tools', toolsRes, 'tools'),
      ]);
      if (!isCurrent()) return;

      if (failedEndpoints.length === 5) {
        this.errorBanner = `Workspace API request failed (${failedEndpoints.join(', ')}). Showing cached state.`;
      } else if (failedEndpoints.length > 0) {
        this.errorBanner = `Some workspace endpoints failed (${failedEndpoints.join(', ')}). Showing partial/cached state.`;
      }

      if (detected) {
        this.detectedProviders = detected;
        this.syncDefaultUseServerEnv();
      }
      if (tasksData && Array.isArray(tasksData.tasks)) {
        this.tasks = tasksData.tasks.filter(isRecord).slice(-MAX_TASKS) as unknown as AiTask[];
      }
      if (artData && Array.isArray(artData.artifacts)) {
        this.artifacts = artData.artifacts.filter(isRecord).slice(-MAX_ARTIFACTS) as unknown as AiArtifact[];
      }
      if (skillsData && Array.isArray(skillsData.skills)) {
        const validSkills = skillsData.skills.filter(isRecord);
        if (validSkills.length <= MAX_SKILLS) {
          this.skills = validSkills as unknown as AiSkill[];
        } else {
          const userSkills = validSkills.filter((s) => s.source === 'user').slice(-MAX_SKILLS);
          const builtinBudget = Math.max(0, MAX_SKILLS - userSkills.length);
          const builtinSkills = validSkills
            .filter((s) => s.source !== 'user')
            .slice(0, builtinBudget);
          this.skills = [...builtinSkills, ...userSkills] as unknown as AiSkill[];
        }
        if (typeof skillsData.skills_dir === 'string' && skillsData.skills_dir) {
          this.skillsDir = skillsData.skills_dir;
        }
      }
      if (autoData && Array.isArray(autoData.automations)) {
        this.automations = autoData.automations
          .filter(isRecord)
          .slice(-MAX_AUTOMATIONS) as unknown as AiAutomation[];
      }
      if (manifestData && Array.isArray(manifestData.tools)) {
        const safeTools = manifestData.tools
          .filter(isRecord)
          .slice(0, MAX_MANIFEST_TOOLS) as unknown as AiToolSpec[];
        this.manifest = {
          ...manifestData,
          tools: safeTools,
        };
      }

      // Synchronize embedded Orchestrator & Cluster panels or refresh their lightweight badge counts.
      const panelSyncPromises: Array<Promise<void>> = [];
      if (this.activeTab === 'orchestrator') {
        panelSyncPromises.push(this.orcaPanel.refresh().catch(() => undefined));
      } else {
        panelSyncPromises.push(
          abortableFetch(this.apiUrl('/api/orchestrator/dags'))
            .then(async (res) => {
              if (!res.ok || !isCurrent()) return;
              const data = await safeParseJsonObject(res);
              if (isCurrent() && Array.isArray(data.dags)) {
                this.orcaDagCount = data.dags.length;
              }
            })
            .catch(() => undefined),
        );
      }

      if (this.activeTab === 'cluster') {
        panelSyncPromises.push(this.clusterPanel.refreshStatus().catch(() => undefined));
      } else {
        panelSyncPromises.push(
          abortableFetch(this.apiUrl('/api/cluster/status'))
            .then(async (res) => {
              if (!res.ok || !isCurrent()) return;
              const data = await safeParseJsonObject(res);
              if (isCurrent() && Array.isArray(data.active_jobs)) {
                this.clusterJobCount = data.active_jobs.length;
              }
            })
            .catch(() => undefined),
        );
      }

      if (this.activeTab !== 'workers') {
        panelSyncPromises.push(
          abortableFetch(this.apiUrl('/api/workers'))
            .then(async (res) => {
              if (!res.ok || !isCurrent()) return;
              const data = await safeParseJsonObject(res);
              if (isCurrent() && Array.isArray(data.workers)) {
                this.activeWorkerCount = data.workers.filter(
                  (w) => isRecord(w) && (w.status === 'running' || w.status === 'stalled'),
                ).length;
              }
            })
            .catch(() => undefined),
        );
      }

      await Promise.all(panelSyncPromises);
      if (!isCurrent()) return;
    } catch {
      if (!isCurrent()) return;
      this.errorBanner = 'Unable to reach workspace API. Showing cached state.';
    } finally {
      if (this.refreshAbortCtrl === ctrl) {
        this.refreshAbortCtrl = null;
      }
      if (isCurrent()) {
        this.loading = false;
        this.hasLoadedOnce = true;
        if (this.openState) {
          this.updateStatusBanner();
          this.renderNav();
          this.renderBody();
        }
      }
    }
  }

  private isColdLoading(): boolean {
    return this.loading && !this.hasLoadedOnce;
  }

  private countForTab(tab: AgentDashboardTab): number {
    switch (tab) {
      case 'tasks':
        return this.tasks.length;
      case 'orchestrator':
        return this.orcaDagCount || this.orcaPanel.getDagCount();
      case 'workers':
        return this.activeWorkerCount;
      case 'artifacts':
        return this.artifacts.length;
      case 'skills':
        return this.skills.length;
      case 'automations':
        return this.automations.length;
      case 'tools':
        return this.manifest && Array.isArray(this.manifest.tools)
          ? filterAllowedAiTools(this.manifest.tools, this.toolAllowlist).length
          : 0;
      case 'cluster':
        return this.clusterJobCount;
      case 'terminal':
        return this.terminalPanel ? this.terminalPanel.getActiveSessionCount() : 0;
    }
  }

  private updateStatusBanner(): void {
    if (this.errorBanner) {
      this.statusEl.hidden = false;
      this.statusEl.className = 'agent-ws-status is-error';
      this.statusEl.textContent = this.errorBanner;
    } else if (this.loading) {
      this.statusEl.hidden = false;
      this.statusEl.className = 'agent-ws-status';
      this.statusEl.textContent = 'Syncing workspace state...';
    } else {
      this.statusEl.hidden = true;
      this.statusEl.textContent = '';
    }
  }

  private renderNav(): void {
    if (this.destroyed || !this.navListEl) return;
    const prevActive =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusedTabId =
      prevActive && this.navListEl.contains(prevActive)
        ? prevActive.getAttribute('data-agent-tab')
        : null;

    this.navListEl.innerHTML = '';
    AGENT_DASHBOARD_TABS.forEach((tab, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = agentDashboardTabId(tab.id);
      btn.className = 'agent-ws-nav-item';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', AGENT_DASHBOARD_TABPANEL_ID);
      btn.setAttribute('data-agent-tab', tab.id);
      const selected = this.activeTab === tab.id;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.tabIndex = selected ? 0 : -1;
      if (selected) btn.classList.add('is-active');

      const label = document.createElement('span');
      label.className = 'agent-ws-nav-label';
      label.textContent = tab.label;

      const count = document.createElement('span');
      count.className = 'agent-ws-nav-count';
      count.textContent = String(this.countForTab(tab.id));

      btn.append(label, count);
      btn.addEventListener('click', () => this.setTab(tab.id));
      btn.addEventListener('keydown', (ev) => {
        let nextIdx = idx;
        if (ev.key === 'ArrowDown') nextIdx = (idx + 1) % AGENT_DASHBOARD_TABS.length;
        else if (ev.key === 'ArrowUp')
          nextIdx = (idx - 1 + AGENT_DASHBOARD_TABS.length) % AGENT_DASHBOARD_TABS.length;
        else if (ev.key === 'Home') nextIdx = 0;
        else if (ev.key === 'End') nextIdx = AGENT_DASHBOARD_TABS.length - 1;
        else return;

        ev.preventDefault();
        const nextTab = AGENT_DASHBOARD_TABS[nextIdx];
        this.setTab(nextTab.id);
        this.navListEl
          .querySelector<HTMLButtonElement>(`[data-agent-tab="${nextTab.id}"]`)
          ?.focus();
      });

      this.navListEl.append(btn);
    });

    if (focusedTabId) {
      this.navListEl
        .querySelector<HTMLButtonElement>(`[data-agent-tab="${focusedTabId}"]`)
        ?.focus();
    }

    const activeSpec = AGENT_DASHBOARD_TABS.find((t) => t.id === this.activeTab);
    if (this.headerTitleEl) {
      this.headerTitleEl.textContent = activeSpec ? activeSpec.label : 'Tasks';
    }
  }

  private renderBody(): void {
    if (this.destroyed || !this.bodyEl) return;
    if (this.activeTab !== 'cluster') {
      this.clusterPanel?.unmount();
    }
    if (this.activeTab !== 'orchestrator') {
      if (!this.orcaPanel?.isFloated()) {
        this.orcaPanel?.unmount();
      } else {
        this.orcaPanel.detachContainer();
      }
    }
    if (this.activeTab !== 'workers') {
      this.workerPanel?.unmount();
    }
    if (this.activeTab !== 'terminal' && !this.terminalPanel?.isFloated()) {
      this.terminalPanel?.pausePolling();
    }

    // Preserve mounted embedded panels across background refreshes so form focus and scroll state are not wiped.
    if (this.activeTab === 'cluster' && this.clusterPanel?.isMountedIn(this.bodyEl)) {
      this.bodyEl.setAttribute('data-active-tab', this.activeTab);
      this.bodyEl.setAttribute('aria-labelledby', agentDashboardTabId(this.activeTab));
      return;
    }
    if (this.activeTab === 'orchestrator' && this.orcaPanel.isMountedIn(this.bodyEl)) {
      this.bodyEl.setAttribute('data-active-tab', this.activeTab);
      this.bodyEl.setAttribute('aria-labelledby', agentDashboardTabId(this.activeTab));
      return;
    }
    if (this.activeTab === 'workers' && this.workerPanel.isMountedIn(this.bodyEl)) {
      this.bodyEl.setAttribute('data-active-tab', this.activeTab);
      this.bodyEl.setAttribute('aria-labelledby', agentDashboardTabId(this.activeTab));
      return;
    }
    if (
      this.activeTab === 'terminal' &&
      this.terminalPanel &&
      !this.terminalPanel.isFloated() &&
      this.terminalPanel.el.parentNode === this.bodyEl
    ) {
      this.bodyEl.setAttribute('data-active-tab', this.activeTab);
      this.bodyEl.setAttribute('aria-labelledby', agentDashboardTabId(this.activeTab));
      return;
    }

    this.bodyEl.innerHTML = '';
    this.bodyEl.setAttribute('data-active-tab', this.activeTab);
    this.bodyEl.setAttribute('aria-labelledby', agentDashboardTabId(this.activeTab));

    switch (this.activeTab) {
      case 'tasks':
        this.renderTasksPane();
        break;
      case 'orchestrator':
        this.orcaPanel.mount(this.bodyEl);
        break;
      case 'workers':
        this.workerPanel.mount(this.bodyEl);
        break;
      case 'artifacts':
        this.renderArtifactsPane();
        break;
      case 'skills':
        this.renderSkillsPane();
        break;
      case 'automations':
        this.renderAutomationsPane();
        break;
      case 'tools':
        this.renderToolsPane();
        break;
      case 'cluster':
        this.clusterPanel?.mount(this.bodyEl);
        break;
      case 'terminal':
        this.renderTerminalPane();
        break;
    }
  }

  toggleFloatingTerminal(): void {
    if (this.destroyed) return;
    if (this.onToggleFloatingTerminal) {
      this.onToggleFloatingTerminal();
      return;
    }
    if (!this.floatingTerminalDrawer) {
      this.floatingTerminalDrawer = new TerminalWorkbenchDrawer({
        apiBase: this.apiBase,
        fetchImpl: this.fetchImpl,
        onNotify: this.onNotify,
      });
      if (typeof document !== 'undefined' && document.body) {
        document.body.append(this.floatingTerminalDrawer.el);
      }
    }
    this.floatingTerminalDrawer.toggle();
  }

  private renderTerminalPane(): void {
    const panel = this.ensureTerminalPanel();
    if (panel.isFloated()) {
      const card = document.createElement('section');
      card.className = 'agent-ws-card tw-floated-placeholder';
      card.setAttribute('data-terminal-floated-placeholder', '');
      card.setAttribute('aria-label', 'Floating Science Terminal Status');

      const title = document.createElement('h4');
      title.textContent = 'Science Terminal Workbench is Floating';

      const desc = document.createElement('p');
      desc.className = 'agent-ws-muted';
      desc.textContent =
        'The live terminal workbench is active in a floating window alongside the 3D Render Studio.';

      const actions = document.createElement('div');
      actions.className = 'agent-ws-card-actions';

      const focusBtn = document.createElement('button');
      focusBtn.type = 'button';
      focusBtn.className = 'agent-ws-btn is-primary';
      focusBtn.textContent = 'Focus Floating Window';
      focusBtn.setAttribute('data-terminal-focus-float', '');
      focusBtn.addEventListener('click', () => {
        panel.focusFloatingWindow();
      });

      const dockBtn = document.createElement('button');
      dockBtn.type = 'button';
      dockBtn.className = 'agent-ws-btn';
      dockBtn.textContent = 'Dock Back Here';
      dockBtn.setAttribute('data-terminal-dock-here', '');
      dockBtn.addEventListener('click', () => {
        panel.toggleFloatWindow();
      });

      actions.append(focusBtn, dockBtn);
      card.append(title, desc, actions);
      this.bodyEl.append(card);
      return;
    }
    this.bodyEl.append(panel.el);
    if (!this.suppressNextTerminalAutoRefresh) {
      void panel.refresh().then(() => {
        if (!this.destroyed && this.openState) {
          this.renderNav();
        }
      });
    }
  }

  private renderGoalRunnerCard(): void {
    const card = document.createElement('section');
    card.className = 'agent-ws-form-card agent-ws-goal-runner';
    card.setAttribute('data-agent-goal-runner', '');
    card.setAttribute('aria-label', 'Autonomous Goal Runner');

    const res = this.agentResult;
    const modeLabel =
      res?.mode === 'llm' ? 'Live LLM' : res ? 'Offline Planner' : '';
    const resolvedKey = this.resolveStoredSessionKey(this.provider);
    const readiness = computeGoalRunnerReadiness({
      provider: this.provider,
      formApiKey: this.sessionApiKey,
      sessionApiKey: resolvedKey.key,
      settingsProvider: resolvedKey.settingsProvider,
      useServerEnv: this.useServerEnv,
      detectedProviders: this.detectedProviders,
    });
    const chainText = res
      ? formatAgentStepChain(res.steps, res.status === 'completed' && Boolean(res.synthesis))
      : '';
    const resLatencyMs =
      res && typeof res.latency_ms === 'number' && Number.isFinite(res.latency_ms) && res.latency_ms >= 0
        ? res.latency_ms
        : 0;

    const stepsHtml = res
      ? (Array.isArray(res.steps) ? res.steps : [])
          .filter(isRecord)
          .slice(0, MAX_AGENT_STEPS)
          .map(
            (st) => `
              <div class="agent-ws-trace-row" data-agent-step="${escapeText(st.step)}">
                <span class="agent-ws-badge">Step ${escapeText(st.step)}</span>
                <code class="agent-ws-code">${escapeText(st.tool)}</code>
                <span class="agent-ws-pill is-${safeClassToken(st.status)}">${escapeText(st.status)}</span>
                <span class="agent-ws-muted">${escapeText(st.summary)} (${typeof st.latency_ms === 'number' && Number.isFinite(st.latency_ms) && st.latency_ms >= 0 ? st.latency_ms : 0} ms)</span>
                ${
                  typeof st.artifact_id === 'string' && st.artifact_id
                    ? `<button type="button" class="agent-ws-btn agent-ws-link-btn" data-open-artifact="${escapeText(st.artifact_id)}">${escapeText(st.artifact_name ?? st.artifact_id)}</button>`
                    : ''
                }
              </div>
            `,
          )
          .join('')
      : '';

    const artifactLinksHtml =
      res && Array.isArray(res.artifacts) && res.artifacts.length > 0
        ? `
          <div class="agent-ws-goal-artifacts" data-agent-artifact-links>
            <span class="agent-ws-muted">Artifacts</span>
            ${res.artifacts
              .filter(isRecord)
              .slice(0, MAX_ARTIFACTS)
              .map(
                (art) =>
                  `<button type="button" class="agent-ws-btn agent-ws-link-btn" data-open-artifact="${escapeText(art.id)}">${escapeText(art.name)} v${escapeText(art.version)}</button>`,
              )
              .join('')}
          </div>
        `
        : '';

    const confirmBannerHtml =
      res?.requires_confirmation && res.pending_step
        ? `
          <div class="agent-ws-goal-confirm" role="alert">
            <span>Confirmation required before running <code class="agent-ws-code">${escapeHtml(res.pending_step.tool)}</code> under policy <code class="agent-ws-code">${escapeHtml(res.policy)}</code>.</span>
            <button type="button" class="agent-ws-btn agent-ws-btn-primary" data-agent-confirm-run ${this.agentBusy ? 'disabled' : ''}>Confirm and Run</button>
          </div>
        `
        : '';

    card.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Autonomous Goal Runner</h4>
        <div class="agent-ws-card-title-row">
          <span class="agent-ws-badge" data-agent-mode-readiness="${escapeHtml(readiness.mode)}">${escapeHtml(readiness.label)}</span>
          ${
            res
              ? `<span class="agent-ws-badge">${escapeHtml(modeLabel)}</span>
                 <span class="agent-ws-pill is-${safeClassToken(res.status === 'completed' ? 'completed' : res.status === 'awaiting_confirmation' ? 'queued' : 'failed')}">${escapeHtml(res.status)}</span>
                 <span class="agent-ws-muted">${resLatencyMs} ms</span>`
              : ''
          }
        </div>
      </div>
      <form class="agent-ws-goal-form" data-agent-goal-form>
        <div class="agent-ws-form-row">
          <label class="agent-ws-field agent-ws-grow">
            <span>Goal</span>
            <input
              type="text"
              name="goal"
              required
              maxlength="2000"
              value="${escapeHtml(this.agentGoal)}"
              placeholder="Cast a sightline at 75 kpc, fit Voigt profile, crossmatch COS-Halos"
            />
          </label>
          <label class="agent-ws-field">
            <span>Policy</span>
            <select name="tool_policy">
              <option value="auto_readonly"${this.agentPolicy === 'auto_readonly' ? ' selected' : ''}>Auto Read-Only</option>
              <option value="ask"${this.agentPolicy === 'ask' ? ' selected' : ''}>Ask Always</option>
              <option value="full_auto"${this.agentPolicy === 'full_auto' ? ' selected' : ''}>Full Auto</option>
            </select>
          </label>
          <label class="agent-ws-field">
            <span>Max Steps</span>
            <select name="max_steps">
              ${[1, 2, 3, 4, 5]
                .map(
                  (n) =>
                    `<option value="${n}"${this.agentMaxSteps === n ? ' selected' : ''}>${n}</option>`,
                )
                .join('')}
            </select>
          </label>
          <div class="agent-ws-form-actions">
            <button type="submit" class="agent-ws-btn agent-ws-btn-primary" data-agent-run-btn ${this.agentBusy ? 'disabled' : ''}>${this.agentBusy ? 'Running...' : 'Run Goal'}</button>
            ${this.agentBusy ? '<button type="button" class="agent-ws-btn" data-agent-cancel-btn>Cancel</button>' : ''}
          </div>
        </div>
      </form>
      ${this.agentError ? `<div class="agent-ws-goal-error" role="alert">${escapeText(this.agentError)}</div>` : ''}
      ${chainText ? `<div class="agent-ws-goal-chain" data-agent-step-chain>${escapeText(chainText)}</div>` : ''}
      ${confirmBannerHtml}
      ${stepsHtml ? `<div class="agent-ws-trace">${stepsHtml}</div>` : ''}
      ${res?.synthesis ? `<pre class="agent-ws-pre" data-agent-synthesis>${escapeText(truncatePreview(res.synthesis))}</pre>` : ''}
      ${artifactLinksHtml}
    `;

    const goalForm = card.querySelector<HTMLFormElement>('[data-agent-goal-form]');
    goalForm?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(goalForm);
      this.agentGoal = String(fd.get('goal') ?? '').trim();
      const policyVal = String(fd.get('tool_policy') ?? 'auto_readonly');
      if (policyVal === 'ask' || policyVal === 'auto_readonly' || policyVal === 'full_auto') {
        this.agentPolicy = policyVal;
      }
      const rawMaxSteps = String(fd.get('max_steps') ?? '').trim();
      const maxStepsVal = rawMaxSteps ? Number(rawMaxSteps) : 5;
      if (Number.isFinite(maxStepsVal)) {
        this.agentMaxSteps = Math.max(1, Math.min(5, Math.round(maxStepsVal)));
      }
      if (!this.agentGoal) return;
      await this.runAutonomousGoal(false);
    });

    card.querySelector<HTMLButtonElement>('[data-agent-cancel-btn]')?.addEventListener('click', () => {
      this.cancelActiveAgentTask();
      this.agentAbortCtrl?.abort();
    });

    card.querySelector<HTMLButtonElement>('[data-agent-confirm-run]')?.addEventListener('click', () => {
      void this.runAutonomousGoal(true, {
        taskId: this.agentResult?.task?.id,
        confirmedTool: this.agentResult?.pending_step?.tool,
      });
    });

    card.querySelectorAll<HTMLButtonElement>('[data-open-artifact]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const artId = btn.getAttribute('data-open-artifact');
        if (artId) {
          this.openArtifactById(artId);
        }
      });
    });

    this.bodyEl.append(card);
  }

  private openArtifactById(artifactId: string): void {
    this.expandedArtifactId = artifactId;
    this.activeTab = 'artifacts';
    this.renderNav();
    this.renderBody();
  }

  private async runAutonomousGoal(
    confirmed: boolean,
    resume?: { taskId?: string; confirmedTool?: string },
  ): Promise<void> {
    if (this.destroyed || this.agentBusy || !this.agentGoal.trim()) return;
    this.cancelActiveAgentTask();
    this.agentAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.agentAbortCtrl = ctrl;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      this.cancelActiveAgentTask();
      ctrl.abort();
    }, AGENT_RUN_TIMEOUT_MS);

    this.agentBusy = true;
    this.agentError = '';
    this.renderBody();

    try {
      let resolvedTaskId = resume?.taskId;
      if (!resolvedTaskId) {
        try {
          const taskRes = await this.fetchImpl(this.apiUrl('/api/ai/tasks'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title: `Agent: ${this.agentGoal.trim().slice(0, 72)}`,
              status: 'running',
              summary: `Planning autonomous science workflow (${this.agentMaxSteps} max steps)`,
            }),
            signal: ctrl.signal,
          });
          if (taskRes.ok) {
            const taskData = await safeParseJsonObject(taskRes);
            const taskObj = isRecord(taskData.task) ? taskData.task : null;
            if (taskObj && typeof taskObj.id === 'string' && taskObj.id.trim()) {
              resolvedTaskId = taskObj.id.trim();
            }
          }
        } catch {
          if (ctrl.signal.aborted) {
            throw new Error('Aborted');
          }
          // Fall back to server-allocated task_id if pre-registration is unavailable.
        }
      }
      if (this.destroyed || ctrl.signal.aborted) {
        if (resolvedTaskId && !resume?.taskId) {
          this.activeAgentTaskId = resolvedTaskId;
          this.cancelActiveAgentTask();
        }
        return;
      }
      this.activeAgentTaskId = resolvedTaskId ?? null;

      const settings = settingsStore.get();
      const profile = settings.aiProfiles[this.provider as AiProviderId];
      const resolvedKey = this.resolveStoredSessionKey(this.provider);
      const buildGoalPayload = (opts: {
        provider: string;
        model: string;
        baseUrl: string;
        formApiKey: string;
        sessionApiKey: string;
        settingsProvider: string;
        useServerEnv: boolean;
        reasoningEffort?: AiReasoningEffort;
        temperature?: number;
        maxOutputTokens?: number;
      }) =>
        buildAgentPlanAndRunPayload({
          goal: this.agentGoal,
          policy: this.agentPolicy,
          confirmed,
          taskId: resolvedTaskId,
          confirmedTool: resume?.confirmedTool,
          maxSteps: this.agentMaxSteps,
          allowlist: this.toolAllowlist,
          provider: opts.provider,
          model: opts.model,
          baseUrl: opts.baseUrl,
          formApiKey: opts.formApiKey,
          sessionApiKey: opts.sessionApiKey,
          settingsProvider: opts.settingsProvider,
          useServerEnv: opts.useServerEnv,
          reasoningEffort: opts.reasoningEffort,
          temperature: opts.temperature,
          maxOutputTokens: opts.maxOutputTokens,
          tokenBudget: settings.aiTokenBudget,
        });

      const payload = buildGoalPayload({
        provider: this.provider,
        model: this.model,
        baseUrl: this.endpointUrl,
        formApiKey: this.sessionApiKey,
        sessionApiKey: resolvedKey.key,
        settingsProvider: resolvedKey.settingsProvider,
        useServerEnv: this.useServerEnv,
        reasoningEffort: profile?.reasoningEffort,
        temperature: profile?.temperature,
        maxOutputTokens: profile?.maxOutputTokens,
      });

      let res: Response | null = null;
      let data: Partial<AgentPlanAndRunResult> = {};
      try {
        res = await this.fetchImpl(this.apiUrl('/api/ai/agent/plan-and-run'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: ctrl.signal,
        });
        if (this.destroyed || ctrl.signal.aborted) return;
        data = (await safeParseJsonObject(res)) as Partial<AgentPlanAndRunResult>;
      } catch (err) {
        if (this.destroyed || ctrl.signal.aborted || timedOut) throw err;
        res = null;
      }
      if (this.destroyed || ctrl.signal.aborted) return;

      const shouldFallback =
        (!res || !res.ok) &&
        data?.status !== 'awaiting_confirmation' &&
        data?.status !== 'blocked';
      if (shouldFallback) {
        const fb = this.resolveFallbackProviderConfig(this.provider);
        if (fb) {
          const fbPayload = buildGoalPayload({
            provider: fb.provider,
            model: fb.model,
            baseUrl: fb.baseUrl,
            formApiKey: '',
            sessionApiKey: fb.sessionApiKey,
            settingsProvider: fb.provider,
            useServerEnv: fb.useServerEnv,
            reasoningEffort: fb.reasoningEffort,
            temperature: fb.temperature,
            maxOutputTokens: fb.maxOutputTokens,
          });
          res = await this.fetchImpl(this.apiUrl('/api/ai/agent/plan-and-run'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fbPayload),
            signal: ctrl.signal,
          });
          if (this.destroyed || ctrl.signal.aborted) return;
          data = (await safeParseJsonObject(res)) as Partial<AgentPlanAndRunResult>;
          if (this.destroyed || ctrl.signal.aborted) return;
        } else if (!res) {
          throw new Error('Failed to reach /api/ai/agent/plan-and-run');
        }
      }

      if (data && typeof data.status === 'string') {
        const safeSteps = Array.isArray(data.steps)
          ? (data.steps.filter(isRecord).slice(0, MAX_AGENT_STEPS) as unknown as AgentStepOutcome[])
          : [];
        const safeArtifacts = Array.isArray(data.artifacts)
          ? (data.artifacts.filter(isRecord).slice(0, MAX_ARTIFACTS) as unknown as AiArtifact[])
          : [];
        const safeError = typeof data.error === 'string' ? data.error : undefined;
        this.agentResult = {
          ok: Boolean(data.ok),
          mode: data.mode === 'llm' ? 'llm' : 'offline_planner',
          status: data.status,
          goal: typeof data.goal === 'string' ? data.goal : this.agentGoal,
          policy: normalizePolicy(data.policy, this.agentPolicy),
          max_steps:
            typeof data.max_steps === 'number' && Number.isFinite(data.max_steps)
              ? data.max_steps
              : this.agentMaxSteps,
          steps_executed:
            typeof data.steps_executed === 'number' && Number.isFinite(data.steps_executed)
              ? data.steps_executed
              : 0,
          latency_ms:
            typeof data.latency_ms === 'number' && Number.isFinite(data.latency_ms)
              ? data.latency_ms
              : 0,
          synthesis:
            typeof data.synthesis === 'string' ? truncatePreview(data.synthesis) : '',
          task: isRecord(data.task) ? data.task : undefined,
          steps: safeSteps,
          artifacts: safeArtifacts,
          artifact: isRecord(data.artifact) ? data.artifact : null,
          requires_confirmation: Boolean(data.requires_confirmation),
          pending_step: isRecord(data.pending_step) ? data.pending_step : undefined,
          blocked_tool: typeof data.blocked_tool === 'string' ? data.blocked_tool : undefined,
          cancelled: Boolean(data.cancelled),
          error: safeError,
        };
        if (!data.ok && !data.requires_confirmation && safeError) {
          this.agentError = safeError;
        }
        if (data.ok) {
          this.onNotify?.(
            'Autonomous Goal Completed',
            `${this.agentResult.steps_executed} step(s) executed`,
          );
        }
      } else {
        this.agentError =
          typeof data.error === 'string'
            ? data.error
            : `Goal runner failed (HTTP ${res?.status ?? 0})`;
      }

      if (!this.destroyed && this.openState && this.agentAbortCtrl === ctrl) {
        await this.refreshAll();
      }
    } catch {
      if (!this.destroyed && this.agentAbortCtrl === ctrl) {
        if (timedOut) {
          this.agentError = 'Goal runner request timed out';
        } else if (ctrl.signal.aborted) {
          this.agentError = 'Goal runner request cancelled';
        } else {
          this.agentError = 'Failed to reach /api/ai/agent/plan-and-run';
        }
      }
    } finally {
      window.clearTimeout(timer);
      if (this.agentAbortCtrl === ctrl) {
        this.agentAbortCtrl = null;
        this.activeAgentTaskId = null;
        this.agentBusy = false;
        if (!this.destroyed && this.openState) {
          this.renderBody();
        }
      }
    }
  }

  private renderTasksPane(): void {
    this.renderGoalRunnerCard();

    const taskToolCandidates = [
      ...EXECUTABLE_TOOL_PRESETS.map((p) => ({ name: p.name, label: `${p.label} (${p.name})` })),
      { name: 'field_map', label: 'Field Map Projection (field_map)' },
    ];
    const allowedTools = taskToolCandidates.filter((t) =>
      isAiToolAllowed(normalizeToolForAllowlist(t.name), this.toolAllowlist),
    );
    const hasAllowedTools = allowedTools.length > 0;
    const toolOptionsHtml = taskToolCandidates
      .map((entry) => {
        const allowed = isAiToolAllowed(normalizeToolForAllowlist(entry.name), this.toolAllowlist);
        const selected = allowed && entry.name === allowedTools[0]?.name ? ' selected' : '';
        const disabled = allowed ? '' : ' disabled';
        const label = allowed ? entry.label : `${entry.label} (disabled in Settings)`;
        return `<option value="${escapeText(entry.name)}"${selected}${disabled}>${escapeText(label)}</option>`;
      })
      .join('');

    const form = document.createElement('form');
    form.className = 'agent-ws-form-card';
    form.setAttribute('data-task-create-form', '');
    form.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Start Background Task</h4>
      </div>
      <div class="agent-ws-form-row">
        <label class="agent-ws-field agent-ws-grow">
          <span>Title</span>
          <input type="text" name="title" required maxlength="200" placeholder="Run O VI absorber census on active halo" />
        </label>
        <label class="agent-ws-field">
          <span>Skill</span>
          <select name="skill_id">
            <option value="">None</option>
            ${this.skills
              .map(
                (s) =>
                  `<option value="${escapeText(s.id)}">${escapeText(s.title)}</option>`,
              )
              .join('')}
          </select>
        </label>
        <label class="agent-ws-field">
          <span>Tool</span>
          <select name="tool" ${hasAllowedTools ? '' : 'disabled'}>
            ${toolOptionsHtml}
          </select>
        </label>
        <div class="agent-ws-form-actions">
          <button type="submit" class="agent-ws-btn agent-ws-btn-primary" ${hasAllowedTools && !this.taskBusy ? '' : 'disabled'}>${this.taskBusy ? 'Running...' : 'Create Task'}</button>
        </div>
      </div>
      ${
        this.pendingConfirmTask
          ? `<div class="agent-ws-goal-confirm" role="alert" data-task-confirm-banner>
               <span>Confirmation required to run <strong>${escapeText(this.pendingConfirmTask.title)}</strong> under policy <code class="agent-ws-code">${escapeText(this.execPolicy)}</code>.</span>
               <div class="agent-ws-card-actions">
                 <button type="button" class="agent-ws-btn agent-ws-btn-primary" data-task-confirm-run ${this.taskBusy ? 'disabled' : ''}>Confirm and Run</button>
                 <button type="button" class="agent-ws-btn" data-task-confirm-dismiss>Dismiss</button>
               </div>
             </div>`
          : ''
      }
    `;
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const title = String(fd.get('title') ?? '').trim();
      if (!title) return;
      const skill_id = String(fd.get('skill_id') ?? '').trim() || undefined;
      const tool = String(fd.get('tool') ?? '').trim() || undefined;
      await this.createTask({ title, skill_id, tool });
    });
    form.querySelector<HTMLButtonElement>('[data-task-confirm-run]')?.addEventListener('click', () => {
      const pending = this.pendingConfirmTask;
      if (!pending) return;
      void this.createTask({ ...pending, confirmed: true });
    });
    form.querySelector<HTMLButtonElement>('[data-task-confirm-dismiss]')?.addEventListener('click', () => {
      this.pendingConfirmTask = null;
      this.errorBanner = '';
      this.updateStatusBanner();
      this.renderBody();
    });
    this.bodyEl.append(form);

    const list = document.createElement('div');
    list.className = 'agent-ws-list';

    if (this.tasks.length === 0) {
      if (this.isColdLoading()) {
        list.append(
          createSkeletonCardStackElement({
            label: 'Loading agent tasks',
            cards: [
              { titleWidth: 46, lineWidths: [82, 54] },
              { titleWidth: 38, lineWidths: [74, 48] },
            ],
          }),
        );
      } else {
        const empty = document.createElement('div');
        empty.className = 'agent-ws-empty';
        empty.textContent = 'No tracked tasks yet. Start a task above or launch a skill.';
        list.append(empty);
      }
    } else {
      for (const task of [...this.tasks].reverse()) {
        const card = document.createElement('article');
        card.className = 'agent-ws-card';
        const canCancel = task.status === 'queued' || task.status === 'running';
        const safeProgress =
          typeof task.progress === 'number' && Number.isFinite(task.progress)
            ? Math.min(100, Math.max(0, task.progress))
            : 0;
        const traceEntries = Array.isArray(task.tool_trace)
          ? task.tool_trace.filter(isRecord).slice(-MAX_TASK_TRACE_ENTRIES)
          : [];
        const traceHtml = traceEntries
          .map(
            (t) => `
              <div class="agent-ws-trace-row">
                <code class="agent-ws-code">${escapeText(t.tool)}</code>
                <span class="agent-ws-badge">${escapeText(t.status)}</span>
                <span class="agent-ws-muted">${escapeText(t.summary)}</span>
              </div>
            `,
          )
          .join('');

        card.innerHTML = `
          <div class="agent-ws-card-top">
            <div class="agent-ws-card-title-row">
              <strong class="agent-ws-card-title">${escapeText(task.title)}</strong>
              <span class="agent-ws-pill is-${safeClassToken(task.status)}">${escapeText(task.status)}</span>
              <code class="agent-ws-code">${escapeText(task.id)}</code>
            </div>
            <div class="agent-ws-card-actions">
              ${
                canCancel
                  ? `<button type="button" class="agent-ws-btn agent-ws-btn-danger" data-cancel-task="${escapeText(task.id)}">Cancel</button>`
                  : ''
              }
            </div>
          </div>
          <div class="agent-ws-progress-track" aria-label="Task progress ${safeProgress}%">
            <div class="agent-ws-progress-fill" style="width:${safeProgress}%"></div>
          </div>
          <div class="agent-ws-meta-row">
            <span>Progress ${safeProgress}%</span>
            ${task.skill_id ? `<span>Skill ${escapeText(task.skill_id)}</span>` : ''}
            ${task.automation_id ? `<span>Automation ${escapeText(task.automation_id)}</span>` : ''}
          </div>
          ${traceHtml ? `<div class="agent-ws-trace">${traceHtml}</div>` : ''}
        `;

        card.querySelector<HTMLButtonElement>('[data-cancel-task]')?.addEventListener('click', () => {
          void this.cancelTask(task.id);
        });
        list.append(card);
      }
    }

    this.bodyEl.append(list);
  }

  private renderArtifactsPane(): void {
    const form = document.createElement('form');
    form.className = 'agent-ws-form-card';
    form.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Store Versioned Artifact</h4>
      </div>
      <div class="agent-ws-form-row">
        <label class="agent-ws-field agent-ws-grow">
          <span>Name</span>
          <input type="text" name="name" required maxlength="160" placeholder="voigt_fit_table.csv" />
        </label>
        <label class="agent-ws-field">
          <span>Format</span>
          <select name="format">
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
            <option value="markdown">Markdown</option>
            <option value="bibtex">BibTeX</option>
          </select>
        </label>
        <label class="agent-ws-field">
          <span>Task Link</span>
          <select name="task_id">
            <option value="">Unlinked</option>
            ${this.tasks
              .map(
                (t) =>
                  `<option value="${escapeText(t.id)}">${escapeText(t.id)} (${escapeText(t.title)})</option>`,
              )
              .join('')}
          </select>
        </label>
      </div>
      <label class="agent-ws-field">
        <span>Content</span>
        <textarea name="content" rows="3" required placeholder="ion,logN,b_kms,v_kms"></textarea>
      </label>
      <div class="agent-ws-form-actions">
        <button type="submit" class="agent-ws-btn agent-ws-btn-primary">Save Artifact</button>
      </div>
    `;
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const name = String(fd.get('name') ?? '').trim();
      const format = String(fd.get('format') ?? 'csv');
      const task_id = String(fd.get('task_id') ?? '').trim() || undefined;
      const content = String(fd.get('content') ?? '');
      if (!name || !content) return;
      await this.createArtifact({ name, format, task_id, content });
    });
    this.bodyEl.append(form);

    const list = document.createElement('div');
    list.className = 'agent-ws-list';

    if (this.artifacts.length === 0) {
      if (this.isColdLoading()) {
        list.append(
          createSkeletonCardStackElement({
            label: 'Loading versioned artifacts',
            cards: [
              { titleWidth: 44, lineWidths: [72] },
              { titleWidth: 36, lineWidths: [64] },
            ],
          }),
        );
      } else {
        const empty = document.createElement('div');
        empty.className = 'agent-ws-empty';
        empty.textContent = 'No versioned artifacts stored yet.';
        list.append(empty);
      }
    } else {
      for (const art of [...this.artifacts].reverse()) {
        const expanded = this.expandedArtifactId === art.id;
        const formatLabel = typeof art.format === 'string' ? art.format.toUpperCase() : 'TEXT';
        const contentPreview =
          typeof art.content === 'string' ? truncatePreview(art.content) : '';
        const card = document.createElement('article');
        card.className = 'agent-ws-card';
        card.innerHTML = `
          <div class="agent-ws-card-top">
            <div class="agent-ws-card-title-row">
              <strong class="agent-ws-card-title">${escapeText(art.name)}</strong>
              <span class="agent-ws-badge">v${escapeText(art.version ?? 1)}</span>
              <span class="agent-ws-badge">${escapeText(formatLabel)}</span>
              <span class="agent-ws-muted">${escapeText(formatByteSize(art.size_bytes))}</span>
              ${art.task_id ? `<code class="agent-ws-code">${escapeText(art.task_id)}</code>` : ''}
            </div>
            <div class="agent-ws-card-actions">
              <button type="button" class="agent-ws-btn" data-preview-art="${escapeText(art.id)}">${expanded ? 'Hide' : 'Preview'}</button>
              <button type="button" class="agent-ws-btn" data-download-art="${escapeText(art.id)}">Download</button>
            </div>
          </div>
          ${expanded ? `<pre class="agent-ws-pre">${escapeText(contentPreview)}</pre>` : ''}
        `;
        card.querySelector<HTMLButtonElement>('[data-preview-art]')?.addEventListener('click', () => {
          this.expandedArtifactId = expanded ? null : art.id;
          this.renderBody();
        });
        card.querySelector<HTMLButtonElement>('[data-download-art]')?.addEventListener('click', () => {
          this.downloadArtifact(art);
        });
        list.append(card);
      }
    }

    this.bodyEl.append(list);
  }

  private renderSkillsPane(): void {
    const dirNote = document.createElement('div');
    dirNote.className = 'agent-ws-info-strip';
    dirNote.innerHTML = `
      <span class="agent-ws-muted">User skills directory</span>
      <code class="agent-ws-code">${escapeHtml(this.skillsDir)}</code>
    `;
    this.bodyEl.append(dirNote);

    const list = document.createElement('div');
    list.className = 'agent-ws-list';

    if (this.skills.length === 0 && this.isColdLoading()) {
      list.append(
        createSkeletonCardStackElement({
          label: 'Loading agent skills',
          cards: [
            { titleWidth: 42, lineWidths: [78, 52] },
            { titleWidth: 34, lineWidths: [70, 46] },
            { titleWidth: 48, lineWidths: [66] },
          ],
        }),
      );
    }

    for (const skill of this.skills) {
      const expanded = this.expandedSkillId === skill.id;
      const skillTools = Array.isArray(skill.tools)
        ? skill.tools.filter((t): t is string => typeof t === 'string')
        : [];
      const blockedTools = findBlockedAiTools(
        skillTools.map(normalizeToolForAllowlist),
        this.toolAllowlist,
      );
      const isBlocked = blockedTools.length > 0;
      const card = document.createElement('article');
      card.className = 'agent-ws-card';
      const toolsHtml = skillTools
        .map((t) => {
          const allowed = isAiToolAllowed(normalizeToolForAllowlist(t), this.toolAllowlist);
          return `<code class="agent-ws-code${allowed ? '' : ' is-blocked'}">${escapeText(allowed ? t : `${t} (blocked)`)}</code>`;
        })
        .join('');
      const skillBodyPreview =
        typeof skill.body === 'string' ? truncatePreview(skill.body) : '';
      card.innerHTML = `
        <div class="agent-ws-card-top">
          <div class="agent-ws-card-title-row">
            <strong class="agent-ws-card-title">${escapeText(skill.title)}</strong>
            <span class="agent-ws-badge">${escapeText(skill.source)}</span>
            <code class="agent-ws-code">${escapeText(skill.id)}</code>
          </div>
          <div class="agent-ws-card-actions">
            <button type="button" class="agent-ws-btn" data-view-skill="${escapeText(skill.id)}">${expanded ? 'Hide' : 'Inspect'}</button>
            <button type="button" class="agent-ws-btn agent-ws-btn-primary" data-run-skill="${escapeText(skill.id)}" ${isBlocked ? `disabled data-tooltip="${escapeText(`Blocked by AI tool allowlist: ${blockedTools.join(', ')}`)}"` : ''}>${isBlocked ? 'Blocked' : 'Run'}</button>
          </div>
        </div>
        <p class="agent-ws-desc">${escapeText(skill.description)}</p>
        ${toolsHtml ? `<div class="agent-ws-chip-row">${toolsHtml}</div>` : ''}
        ${expanded ? `<pre class="agent-ws-pre">${escapeText(skillBodyPreview)}</pre>` : ''}
      `;
      card.querySelector<HTMLButtonElement>('[data-view-skill]')?.addEventListener('click', () => {
        this.expandedSkillId = expanded ? null : skill.id;
        this.renderBody();
      });
      card.querySelector<HTMLButtonElement>('[data-run-skill]')?.addEventListener('click', () => {
        void this.createTask({
          title: `Skill: ${skill.title}`,
          skill_id: skill.id,
          tool: skillTools[0] ?? 'raycast',
        }).then((ran) => {
          if (ran || this.pendingConfirmTask) this.setTab('tasks');
        });
      });
      list.append(card);
    }
    this.bodyEl.append(list);

    const form = document.createElement('form');
    form.className = 'agent-ws-form-card';
    form.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Create User Markdown Skill</h4>
      </div>
      <div class="agent-ws-form-row">
        <label class="agent-ws-field">
          <span>Slug ID</span>
          <input type="text" name="id" required pattern="[a-z0-9][a-z0-9_-]{0,63}" placeholder="mgii-covering-fraction" />
        </label>
        <label class="agent-ws-field agent-ws-grow">
          <span>Title</span>
          <input type="text" name="title" required placeholder="Mg II Covering Fraction" />
        </label>
      </div>
      <label class="agent-ws-field">
        <span>Markdown Instructions</span>
        <textarea name="body" rows="4" required placeholder="# Mg II Covering Fraction&#10;1. Cast 32 radial rays with survey."></textarea>
      </label>
      <div class="agent-ws-form-actions">
        <button type="submit" class="agent-ws-btn agent-ws-btn-primary">Save Skill</button>
      </div>
    `;
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const id = String(fd.get('id') ?? '').trim();
      const title = String(fd.get('title') ?? '').trim();
      const body = String(fd.get('body') ?? '');
      if (!id || !body) return;
      await this.saveSkill({ id, title, body });
    });
    this.bodyEl.append(form);
  }

  private renderAutomationsPane(): void {
    const list = document.createElement('div');
    list.className = 'agent-ws-list';

    if (this.automations.length === 0 && this.isColdLoading()) {
      list.append(
        createSkeletonCardStackElement({
          label: 'Loading automations',
          cards: [
            { titleWidth: 46, lineWidths: [76] },
            { titleWidth: 38, lineWidths: [68] },
          ],
        }),
      );
    }

    for (const auto of this.automations) {
      const card = document.createElement('article');
      card.className = 'agent-ws-card';
      const allowCheck = validateAgentAutomationExecution(
        { enabled: true, steps: auto.steps },
        this.skills,
        this.toolAllowlist,
      );
      const isRunning = this.runningAutomationId === auto.id;
      const needsConfirm = this.pendingConfirmAutomationId === auto.id;
      const runDisabled = !auto.enabled || isRunning || !allowCheck.allowed;
      const runLabel = isRunning
        ? 'Running...'
        : !allowCheck.allowed
          ? 'Blocked'
          : needsConfirm
            ? 'Confirm Run'
            : 'Run Now';
      const runTitle = !allowCheck.allowed
        ? allowCheck.reason
        : !auto.enabled
          ? 'Enable this automation before running'
          : needsConfirm
            ? 'Click to confirm and execute this automation'
            : `Run ${auto.name} now`;
      const safeSteps = Array.isArray(auto.steps) ? auto.steps.filter(isRecord).slice(0, 50) : [];
      const stepsHtml = safeSteps
        .map(
          (st) =>
            `<span class="agent-ws-badge">${escapeText(st.kind)} ${escapeText(st.target)}</span>`,
        )
        .join('');
      const historyCount = Array.isArray(auto.run_history) ? auto.run_history.length : 0;
      const lastRunStatus = auto.last_run_status ?? null;
      const lastRunSummary = auto.last_run_summary ?? '';
      const lastArtifactId = auto.last_artifact_id ?? '';
      const lastRunHtml =
        lastRunStatus || auto.last_run_at
          ? `
            <div class="agent-ws-meta-row" data-auto-last-run="${escapeText(auto.id)}">
              ${
                lastRunStatus
                  ? `<span class="agent-ws-pill is-${safeClassToken(lastRunStatus)}">${escapeText(lastRunStatus)}</span>`
                  : ''
              }
              ${
                lastRunSummary
                  ? `<span class="agent-ws-muted">${escapeText(lastRunSummary)}</span>`
                  : ''
              }
              ${
                historyCount > 0
                  ? `<span class="agent-ws-muted">${historyCount} ${historyCount === 1 ? 'run' : 'runs'}</span>`
                  : ''
              }
              ${
                lastArtifactId
                  ? `<button type="button" class="agent-ws-btn" data-jump-auto-artifact="${escapeText(lastArtifactId)}" aria-label="View Artifact for ${escapeText(auto.name)}">View Artifact</button>`
                  : ''
              }
            </div>
          `
          : '';
      card.innerHTML = `
        <div class="agent-ws-card-top">
          <div class="agent-ws-card-title-row">
            <strong class="agent-ws-card-title">${escapeText(auto.name)}</strong>
            <span class="agent-ws-badge">${escapeText(TRIGGER_LABELS[auto.trigger] ?? auto.trigger)}</span>
            <span class="agent-ws-badge">${auto.require_confirmation ? 'Confirm first' : 'Auto run'}</span>
          </div>
          <div class="agent-ws-card-actions">
            <button type="button" class="agent-ws-btn ${!runDisabled ? 'agent-ws-btn-primary' : ''}" data-run-auto="${escapeText(auto.id)}" aria-label="${escapeText(runLabel)} ${escapeText(auto.name)}" data-tooltip="${escapeText(runTitle)}" ${runDisabled ? 'disabled' : ''}>
              ${escapeText(runLabel)}
            </button>
            ${
              this.runningAutomationId === auto.id
                ? `<button type="button" class="agent-ws-btn" data-cancel-auto="${escapeText(auto.id)}">Cancel</button>`
                : ''
            }
            <button type="button" class="agent-ws-btn ${auto.enabled ? 'agent-ws-btn-primary' : ''}" data-toggle-auto="${escapeText(auto.id)}">
              ${auto.enabled ? 'Enabled' : 'Disabled'}
            </button>
          </div>
        </div>
        ${auto.description ? `<p class="agent-ws-desc">${escapeText(auto.description)}</p>` : ''}
        <div class="agent-ws-chip-row">${stepsHtml}</div>
        ${lastRunHtml}
      `;
      card.querySelector<HTMLButtonElement>('[data-run-auto]')?.addEventListener('click', () => {
        void this.runAutomation(auto, needsConfirm);
      });
      card.querySelector<HTMLButtonElement>('[data-cancel-auto]')?.addEventListener('click', () => {
        this.cancelActiveAutomationTask();
        this.automationAbortCtrl?.abort();
      });
      card
        .querySelector<HTMLButtonElement>('[data-jump-auto-artifact]')
        ?.addEventListener('click', () => {
          if (!lastArtifactId) return;
          this.expandedArtifactId = lastArtifactId;
          this.setTab('artifacts');
        });
      card.querySelector<HTMLButtonElement>('[data-toggle-auto]')?.addEventListener('click', () => {
        if (this.pendingConfirmAutomationId === auto.id) {
          this.pendingConfirmAutomationId = null;
        }
        void this.saveAutomation({ ...auto, enabled: !auto.enabled });
      });
      list.append(card);
    }
    this.bodyEl.append(list);

    const form = document.createElement('form');
    form.className = 'agent-ws-form-card';
    form.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>New Declarative Automation</h4>
      </div>
      <div class="agent-ws-form-row">
        <label class="agent-ws-field agent-ws-grow">
          <span>Rule Name</span>
          <input type="text" name="name" required placeholder="Auto Deblend C IV" />
        </label>
        <label class="agent-ws-field">
          <span>Trigger</span>
          <select name="trigger">
            <option value="on_snapshot_load">On Snapshot Load</option>
            <option value="on_cutout_fetch">On Cutout Fetch</option>
            <option value="manual_pipeline">Manual Pipeline</option>
          </select>
        </label>
        <label class="agent-ws-field">
          <span>Target Skill</span>
          <select name="target">
            ${(this.skills.length > 0
              ? this.skills
              : [
                  { id: 'cgm-absorber-census', title: 'CGM Absorber Census' },
                  { id: 'tng-salsa-compare', title: 'TNG SALSA Compare' },
                  { id: 'voigt-doublet-deblend', title: 'Voigt Doublet Deblend' },
                ]
            )
              .map(
                (s) =>
                  `<option value="${escapeHtml(s.id)}">${escapeHtml(s.title)}</option>`,
              )
              .join('')}
          </select>
        </label>
      </div>
      <div class="agent-ws-form-row agent-ws-align-center">
        <label class="agent-ws-check">
          <input type="checkbox" name="require_confirmation" checked />
          <span>Require confirmation before compute</span>
        </label>
        <div class="agent-ws-form-actions">
          <button type="submit" class="agent-ws-btn agent-ws-btn-primary">Add Rule</button>
        </div>
      </div>
    `;
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const name = String(fd.get('name') ?? '').trim();
      const trigger = normalizeTrigger(fd.get('trigger'), 'manual_pipeline');
      const target = String(fd.get('target') ?? 'cgm-absorber-census');
      const require_confirmation = fd.get('require_confirmation') === 'on';
      if (!name) return;
      await this.saveAutomation({
        name,
        trigger,
        enabled: true,
        require_confirmation,
        description: `Chains skill ${target} on ${TRIGGER_LABELS[trigger]}`,
        steps: [{ kind: 'skill', target }],
      });
    });
    this.bodyEl.append(form);
  }

  private renderToolsPane(): void {
    const defaults = PROVIDER_DEFAULTS[this.provider] ?? PROVIDER_DEFAULTS.ollama;
    const resolvedKey = this.resolveStoredSessionKey(this.provider);
    const hasMatchingSessionKey =
      resolvedKey.settingsProvider === this.provider && Boolean(resolvedKey.key);
    const supportsEnvKey = ENV_KEY_PROVIDERS.has(this.provider);
    const serverEnvAllowed = this.detectedProviders?.server_env_allowed !== false;
    const envKeyDetected = hasDetectedEnvKeyForProvider(this.detectedProviders, this.provider);
    const envKeyLocked =
      this.detectedProviders?.server_env_allowed === false &&
      hasRawEnvKeyForProvider(this.detectedProviders, this.provider);
    const apiKeyPlaceholder =
      this.useServerEnv && supportsEnvKey && serverEnvAllowed
        ? 'Using server environment key (optional override)'
        : hasMatchingSessionKey
          ? 'Using active session key from Settings / OAuth'
          : supportsEnvKey
            ? serverEnvAllowed
              ? 'Enter API key or enable server env key below'
              : 'Enter API key (server env keys disabled)'
            : 'Optional for local loopback';

    const proxyCard = document.createElement('form');
    proxyCard.className = 'agent-ws-form-card';
    proxyCard.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>BYO-AI Provider Relay</h4>
        <span class="agent-ws-muted">Keys stay in session memory and are never logged or saved.</span>
      </div>
      <div class="agent-ws-form-row">
        <label class="agent-ws-field">
          <span>Provider</span>
          <select name="provider">
            <option value="ollama" ${this.provider === 'ollama' ? 'selected' : ''}>Local Ollama</option>
            <option value="openai_compatible" ${this.provider === 'openai_compatible' ? 'selected' : ''}>Local OpenAI-Compatible</option>
            <option value="anthropic" ${this.provider === 'anthropic' ? 'selected' : ''}>Anthropic</option>
            <option value="openai" ${this.provider === 'openai' ? 'selected' : ''}>OpenAI</option>
            <option value="gemini" ${this.provider === 'gemini' ? 'selected' : ''}>Google Gemini</option>
            <option value="openrouter" ${this.provider === 'openrouter' ? 'selected' : ''}>OpenRouter</option>
          </select>
        </label>
        <label class="agent-ws-field agent-ws-grow">
          <span>Model ID</span>
          <input type="text" name="model" required value="${escapeHtml(this.model)}" />
        </label>
      </div>
      <div class="agent-ws-form-row">
        <label class="agent-ws-field agent-ws-grow">
          <span>Endpoint Override (optional)</span>
          <input type="url" name="endpoint_url" value="${escapeHtml(this.endpointUrl)}" placeholder="${escapeHtml(defaults.endpoint)}" />
        </label>
        <label class="agent-ws-field agent-ws-grow">
          <span>API Key (session only)</span>
          <input type="password" name="api_key" autocomplete="off" placeholder="${escapeHtml(apiKeyPlaceholder)}" />
        </label>
      </div>
      ${
        supportsEnvKey
          ? `<div class="agent-ws-form-row agent-ws-align-center">
               <label class="agent-ws-check">
                 <input type="checkbox" name="use_server_env" ${this.useServerEnv && serverEnvAllowed ? 'checked' : ''} ${serverEnvAllowed ? '' : 'disabled'} />
                 <span>Use server environment API key${
                   envKeyDetected
                     ? ' (detected)'
                     : envKeyLocked
                       ? ' (locked: enable CGS_AI_ALLOW_SERVER_ENV=1 or CGS_AUTH_TOKEN)'
                       : !serverEnvAllowed
                         ? ' (disabled on server without CGS_AUTH_TOKEN or CGS_AI_ALLOW_SERVER_ENV)'
                         : this.detectedProviders
                           ? ' (not detected on server)'
                           : ''
                 }</span>
               </label>
               ${
                 hasMatchingSessionKey && !this.useServerEnv
                   ? '<span class="agent-ws-badge">Session key active</span>'
                   : ''
               }
             </div>`
          : ''
      }
      <label class="agent-ws-field">
        <span>Science Prompt</span>
        <textarea name="prompt" rows="2" placeholder="Summarize expected O VI and C IV phase diagnostics at b = 75 kpc.">${escapeHtml(this.proxyPrompt)}</textarea>
      </label>
      <div class="agent-ws-form-actions">
        <button type="submit" class="agent-ws-btn agent-ws-btn-primary" ${this.proxyBusy ? 'disabled' : ''}>
          ${this.proxyBusy ? 'Running...' : 'Test BYO-AI Relay'}
        </button>
        ${this.proxyBusy ? '<button type="button" class="agent-ws-btn" data-proxy-cancel-btn>Cancel</button>' : ''}
      </div>
      ${
        this.proxyReply
          ? `<div class="agent-ws-reply">
               <div class="agent-ws-meta-row">
                 <span class="agent-ws-badge">AI-generated draft</span>
                 ${this.proxyLatencyMs !== null ? `<span class="agent-ws-muted">${this.proxyLatencyMs} ms</span>` : ''}
               </div>
               <pre class="agent-ws-pre">${escapeHtml(this.proxyReply)}</pre>
             </div>`
          : ''
      }
    `;

    const apiKeyInput = proxyCard.querySelector<HTMLInputElement>('input[name="api_key"]');
    if (apiKeyInput) {
      apiKeyInput.value = this.sessionApiKey;
    }

    proxyCard.querySelector<HTMLButtonElement>('[data-proxy-cancel-btn]')?.addEventListener('click', () => {
      this.proxyAbortCtrl?.abort();
    });

    const captureFormDraft = () => {
      const fd = new FormData(proxyCard);
      this.model = String(fd.get('model') ?? this.model).trim();
      this.endpointUrl = String(fd.get('endpoint_url') ?? '').trim();
      this.sessionApiKey = String(fd.get('api_key') ?? '');
      this.proxyPrompt = String(fd.get('prompt') ?? '');
    };

    proxyCard.querySelector<HTMLSelectElement>('select[name="provider"]')?.addEventListener('change', (ev) => {
      captureFormDraft();
      const next = (ev.target as HTMLSelectElement).value;
      this.provider = next;
      const d = PROVIDER_DEFAULTS[next] ?? PROVIDER_DEFAULTS.ollama;
      this.model = d.model;
      this.endpointUrl = '';
      this.useServerEnvTouched = false;
      this.syncDefaultUseServerEnv();
      this.renderBody();
    });

    proxyCard.querySelector<HTMLInputElement>('input[name="use_server_env"]')?.addEventListener('change', (ev) => {
      captureFormDraft();
      this.useServerEnv = (ev.target as HTMLInputElement).checked;
      this.useServerEnvTouched = true;
      this.renderBody();
    });

    proxyCard.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(proxyCard);
      this.provider = String(fd.get('provider') ?? 'ollama');
      this.model = String(fd.get('model') ?? '').trim();
      this.endpointUrl = String(fd.get('endpoint_url') ?? '').trim();
      this.sessionApiKey = String(fd.get('api_key') ?? '');
      this.useServerEnv =
        this.detectedProviders?.server_env_allowed !== false &&
        fd.get('use_server_env') === 'on';
      this.proxyPrompt = String(fd.get('prompt') ?? '').trim();
      if (!this.model || !this.proxyPrompt) return;
      await this.sendProxyPrompt();
    });

    this.bodyEl.append(proxyCard);

    // Live Tool / Skill Quick-Runner (POST /api/ai/execute)
    const runnerCard = document.createElement('form');
    runnerCard.className = 'agent-ws-form-card';
    runnerCard.setAttribute('data-tool-runner', '');
    const toolOptionsHtml = EXECUTABLE_TOOL_PRESETS.map((preset) => {
      const allowed = isAiToolAllowed(normalizeToolForAllowlist(preset.name), this.toolAllowlist);
      const label = allowed
        ? `${preset.label} (${preset.name})`
        : `${preset.label} (${preset.name} - blocked in Settings)`;
      return `<option value="${escapeHtml(preset.name)}" ${this.execTool === preset.name ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
    const logHtml =
      this.execLog.length > 0
        ? `<div class="agent-ws-list" data-exec-log>
            ${this.execLog
              .map(
                (entry) => `
                  <article class="agent-ws-card">
                    <div class="agent-ws-card-top">
                      <div class="agent-ws-card-title-row">
                        <code class="agent-ws-code">${escapeHtml(entry.tool)}</code>
                        <span class="agent-ws-badge">${escapeHtml(entry.status)}</span>
                        <span class="agent-ws-badge">${escapeHtml(entry.policy)}</span>
                        ${typeof entry.latencyMs === 'number' && Number.isFinite(entry.latencyMs) && entry.latencyMs >= 0 ? `<span class="agent-ws-muted">${entry.latencyMs} ms</span>` : ''}
                        ${entry.artifactName ? `<span class="agent-ws-badge">${escapeHtml(entry.artifactName)}</span>` : ''}
                      </div>
                    </div>
                    <p class="agent-ws-desc">${escapeHtml(entry.summary)}</p>
                    ${entry.outputPreview ? `<pre class="agent-ws-pre">${escapeHtml(entry.outputPreview)}</pre>` : ''}
                  </article>
                `,
              )
              .join('')}
          </div>`
        : '<p class="agent-ws-muted" data-exec-log>No live tool executions yet. Pick a tool above and click Run Tool.</p>';

    runnerCard.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Run Tool / Skill</h4>
        <span class="agent-ws-muted">Dispatches live allowlisted CGS endpoints via POST /api/ai/execute</span>
      </div>
      <div class="agent-ws-form-row">
        <label class="agent-ws-field agent-ws-grow">
          <span>Tool</span>
          <select name="tool">${toolOptionsHtml}</select>
        </label>
        <label class="agent-ws-field">
          <span>Policy</span>
          <select name="policy">
            <option value="auto_readonly" ${this.execPolicy === 'auto_readonly' ? 'selected' : ''}>Auto read-only</option>
            <option value="ask" ${this.execPolicy === 'ask' ? 'selected' : ''}>Ask before compute</option>
            <option value="full_auto" ${this.execPolicy === 'full_auto' ? 'selected' : ''}>Full auto</option>
          </select>
        </label>
      </div>
      <label class="agent-ws-field">
        <span>Arguments JSON</span>
        <textarea name="arguments" rows="3" spellcheck="false">${escapeHtml(this.execArgsText)}</textarea>
      </label>
      <div class="agent-ws-form-row agent-ws-align-center">
        <label class="agent-ws-check">
          <input type="checkbox" name="confirmed" ${this.execConfirmed ? 'checked' : ''} />
          <span>Confirm compute or write action</span>
        </label>
        <div class="agent-ws-form-actions">
          <button type="submit" class="agent-ws-btn agent-ws-btn-primary" data-run-tool ${this.execBusy ? 'disabled' : ''}>
            ${this.execBusy ? 'Executing...' : 'Run Tool'}
          </button>
          ${this.execBusy ? '<button type="button" class="agent-ws-btn" data-exec-cancel-btn>Cancel</button>' : ''}
        </div>
      </div>
      ${logHtml}
    `;

    runnerCard.querySelector<HTMLButtonElement>('[data-exec-cancel-btn]')?.addEventListener('click', () => {
      this.cancelActiveExecTask();
      this.execAbortCtrl?.abort();
    });

    runnerCard.querySelector<HTMLSelectElement>('select[name="tool"]')?.addEventListener('change', (ev) => {
      const nextName = (ev.target as HTMLSelectElement).value;
      this.execTool = nextName;
      const preset = EXECUTABLE_TOOL_PRESETS.find((p) => p.name === nextName);
      if (preset) {
        this.execArgsText = JSON.stringify(preset.defaultArgs, null, 2);
      }
      this.renderBody();
    });

    runnerCard.querySelector<HTMLSelectElement>('select[name="policy"]')?.addEventListener('change', (ev) => {
      this.execPolicy = normalizePolicy((ev.target as HTMLSelectElement).value, this.execPolicy);
    });

    runnerCard.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(runnerCard);
      this.execTool = String(fd.get('tool') ?? this.execTool).trim();
      this.execPolicy = normalizePolicy(fd.get('policy'), this.execPolicy);
      this.execConfirmed = fd.get('confirmed') === 'on';
      this.execArgsText = String(fd.get('arguments') ?? '{}');
      await this.runQuickTool();
    });

    this.bodyEl.append(runnerCard);

    // Tool / MCP manifest section
    const toolsHeader = document.createElement('div');
    toolsHeader.className = 'agent-ws-section-head';
    toolsHeader.innerHTML = `
      <h4>CGS Tool and MCP Schema</h4>
      <div class="agent-ws-card-actions">
        <button type="button" class="agent-ws-btn" data-copy-mcp-config>Copy MCP Config</button>
        <button type="button" class="agent-ws-btn" data-copy-manifest>Copy Manifest JSON</button>
      </div>
    `;
    toolsHeader.querySelector<HTMLButtonElement>('[data-copy-mcp-config]')?.addEventListener('click', () => {
      const base = this.apiBase || (typeof window !== 'undefined' && window.location?.origin?.startsWith('http')
        ? window.location.origin
        : 'http://127.0.0.1:8790');
      void copyTextToClipboard(buildMcpBridgeConfig(base));
      this.onNotify?.('Copied MCP bridge config', 'python3 scripts/cgs_mcp_server.py');
    });
    toolsHeader.querySelector<HTMLButtonElement>('[data-copy-manifest]')?.addEventListener('click', () => {
      if (!this.manifest) return;
      const filtered = filterAgentManifest(this.manifest, this.toolAllowlist);
      void copyTextToClipboard(JSON.stringify(filtered, null, 2));
      this.onNotify?.('Copied MCP tool manifest', `${filtered.tools.length} allowed tools`);
    });
    this.bodyEl.append(toolsHeader);

    const list = document.createElement('div');
    list.className = 'agent-ws-list';
    if (!this.manifest && this.isColdLoading()) {
      list.append(
        createSkeletonCardStackElement({
          label: 'Loading CGS tool manifest',
          cards: [
            { titleWidth: 44, lineWidths: [80] },
            { titleWidth: 36, lineWidths: [72] },
            { titleWidth: 50, lineWidths: [64] },
          ],
        }),
      );
    }
    for (const tool of Array.isArray(this.manifest?.tools) ? this.manifest.tools : []) {
      const allowed = isAiToolAllowed(tool.name, this.toolAllowlist);
      const card = document.createElement('article');
      card.className = 'agent-ws-card';
      card.innerHTML = `
        <div class="agent-ws-card-top">
          <div class="agent-ws-card-title-row">
            <strong class="agent-ws-card-title">${escapeText(tool.title)}</strong>
            <code class="agent-ws-code">${escapeText(tool.name)}</code>
            <span class="agent-ws-badge">${escapeText(tool.method)} ${escapeText(tool.endpoint)}</span>
            <span class="agent-ws-badge">${tool.requires_confirmation ? 'Confirm first' : 'Read-safe'}</span>
            <span class="agent-ws-badge">${allowed ? 'Allowed' : 'Blocked in Settings'}</span>
          </div>
        </div>
        <p class="agent-ws-desc">${escapeText(tool.description)}</p>
      `;
      list.append(card);
    }
    this.bodyEl.append(list);
  }

  private async createTask(payload: {
    title: string;
    skill_id?: string;
    tool?: string;
    confirmed?: boolean;
    taskId?: string;
    confirmedTool?: string;
  }): Promise<boolean> {
    this.toolAllowlist = { ...this.getToolAllowlist() };
    const check = validateAgentTaskExecution(payload, this.skills, this.toolAllowlist);
    if (!check.allowed) {
      this.errorBanner = check.reason;
      this.updateStatusBanner();
      this.onNotify?.('Blocked by AI tool allowlist', check.blockedTools.join(', '));
      return false;
    }
    if (this.destroyed || this.taskBusy) return false;

    const skill = payload.skill_id
      ? this.skills.find((s) => s.id === payload.skill_id?.trim())
      : undefined;
    const skillTools =
      skill && Array.isArray(skill.tools)
        ? skill.tools.filter((t): t is string => typeof t === 'string')
        : [];
    const isMultiToolSkill = Boolean(skill && skillTools.length > 1);
    const confirmed = Boolean(payload.confirmed ?? this.execConfirmed);

    this.taskAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.taskAbortCtrl = ctrl;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, TASK_EXEC_TIMEOUT_MS);

    this.taskBusy = true;
    this.errorBanner = '';
    this.pendingConfirmTask = null;
    this.updateStatusBanner();
    if (this.openState && this.activeTab === 'tasks') {
      this.renderBody();
    }

    try {
      if (isMultiToolSkill && skill) {
        const goal = `Execute skill "${skill.title}" (${skill.id}): ${skill.description}. Tools: ${skillTools.join(', ')}. Task: ${payload.title}`;
        const settings = settingsStore.get();
        const profile = settings.aiProfiles[this.provider as AiProviderId];
        const resolvedKey = this.resolveStoredSessionKey(this.provider);
        const planPayload = buildAgentPlanAndRunPayload({
          goal,
          policy: this.execPolicy,
          confirmed,
          taskId: payload.taskId,
          confirmedTool: payload.confirmedTool,
          maxSteps: Math.max(1, Math.min(5, skillTools.length)),
          allowlist: this.toolAllowlist,
          taskTitle: payload.title,
          skillId: skill.id,
          provider: this.provider,
          model: this.model,
          baseUrl: this.endpointUrl,
          formApiKey: this.sessionApiKey,
          sessionApiKey: resolvedKey.key,
          settingsProvider: resolvedKey.settingsProvider,
          useServerEnv:
            this.detectedProviders?.server_env_allowed !== false && this.useServerEnv,
          reasoningEffort: profile?.reasoningEffort,
          temperature: profile?.temperature,
          maxOutputTokens: profile?.maxOutputTokens,
          tokenBudget: settings.aiTokenBudget,
        });

        const res = await this.fetchImpl(this.apiUrl('/api/ai/agent/plan-and-run'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(planPayload),
          signal: ctrl.signal,
        });
        if (this.destroyed || ctrl.signal.aborted) return false;
        const data = (await safeParseJsonObject(res)) as Partial<AgentPlanAndRunResult>;
        if (this.destroyed || ctrl.signal.aborted) return false;
        if (res.status === 409 && data.requires_confirmation) {
          this.pendingConfirmTask = {
            title: payload.title,
            skill_id: payload.skill_id,
            tool: payload.tool,
            taskId: isRecord(data.task) && typeof data.task.id === 'string' ? data.task.id : undefined,
            confirmedTool:
              isRecord(data.pending_step) && typeof data.pending_step.tool === 'string'
                ? data.pending_step.tool
                : undefined,
          };
          this.agentResult = {
            ok: false,
            mode: data.mode === 'llm' ? 'llm' : 'offline_planner',
            status: 'awaiting_confirmation',
            goal: typeof data.goal === 'string' ? data.goal : goal,
            policy: normalizePolicy(data.policy, this.execPolicy),
            max_steps:
              typeof data.max_steps === 'number' && Number.isFinite(data.max_steps)
                ? data.max_steps
                : skillTools.length,
            steps_executed:
              typeof data.steps_executed === 'number' && Number.isFinite(data.steps_executed)
                ? data.steps_executed
                : 0,
            latency_ms:
              typeof data.latency_ms === 'number' && Number.isFinite(data.latency_ms)
                ? data.latency_ms
                : 0,
            synthesis: typeof data.synthesis === 'string' ? truncatePreview(data.synthesis) : '',
            task: isRecord(data.task) ? data.task : undefined,
            steps: Array.isArray(data.steps)
              ? (data.steps.filter(isRecord).slice(0, MAX_AGENT_STEPS) as unknown as AgentStepOutcome[])
              : [],
            artifacts: Array.isArray(data.artifacts)
              ? (data.artifacts.filter(isRecord).slice(0, MAX_ARTIFACTS) as unknown as AiArtifact[])
              : [],
            artifact: isRecord(data.artifact) ? data.artifact : null,
            requires_confirmation: true,
            pending_step: isRecord(data.pending_step) ? data.pending_step : undefined,
            error: typeof data.error === 'string' ? data.error : undefined,
          };
          this.errorBanner =
            typeof data.error === 'string'
              ? data.error
              : `Confirmation required to run ${payload.title}`;
          this.updateStatusBanner();
          if (this.openState && !this.destroyed) {
            this.renderBody();
          }
          return false;
        }
        if (!res.ok || data.ok === false) {
          this.errorBanner =
            typeof data.error === 'string'
              ? data.error
              : `Failed to execute skill task (HTTP ${res.status})`;
          this.updateStatusBanner();
          if (this.openState && !this.destroyed) {
            await this.refreshAll();
          }
          return false;
        }
        const artObj = isRecord(data.artifact) ? data.artifact : null;
        this.onNotify?.(
          `Completed ${payload.title}`,
          artObj && typeof artObj.name === 'string'
            ? `Artifact ${artObj.name} v${artObj.version ?? 1}`
            : `${typeof data.steps_executed === 'number' ? data.steps_executed : skillTools.length} step(s) executed`,
        );
        await this.refreshAll();
        return true;
      }

      const rawTool = payload.tool?.trim() || skillTools[0]?.trim() || 'raycast';
      const resolved = resolveExecutableToolForTask(rawTool);
      if (!resolved) {
        this.errorBanner = `Tool '${rawTool}' is not directly executable in Tasks; use Orchestrator DAG or Cluster / Slurm for HPC jobs.`;
        this.updateStatusBanner();
        return false;
      }

      const res = await this.fetchImpl(this.apiUrl('/api/ai/execute'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: resolved.tool,
          arguments: resolved.defaultArgs,
          policy: this.execPolicy,
          confirmed,
          allowed_tools: buildAllowedExecuteToolsList(this.toolAllowlist),
          task_title: payload.title,
          ...(payload.skill_id ? { skill_id: payload.skill_id } : {}),
        }),
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted) return false;
      const data = await safeParseJsonObject(res);
      if (this.destroyed || ctrl.signal.aborted) return false;
      if (res.status === 409 && data.requires_confirmation) {
        this.pendingConfirmTask = {
          title: payload.title,
          skill_id: payload.skill_id,
          tool: resolved.tool,
        };
        this.errorBanner =
          typeof data.error === 'string'
            ? data.error
            : `Confirmation required to run ${resolved.tool}`;
        this.updateStatusBanner();
        if (this.openState && !this.destroyed) {
          this.renderBody();
        }
        return false;
      }
      if (!res.ok || data.ok === false) {
        this.errorBanner = typeof data.error === 'string' ? data.error : 'Failed to execute task';
        this.updateStatusBanner();
        if (this.openState && !this.destroyed) {
          await this.refreshAll();
        }
        return false;
      }
      const artObj = isRecord(data.artifact) ? data.artifact : null;
      this.onNotify?.(
        `Completed ${payload.title}`,
        artObj && typeof artObj.name === 'string'
          ? `Artifact ${artObj.name} v${artObj.version ?? 1}`
          : `Executed ${resolved.tool}`,
      );
      await this.refreshAll();
      return true;
    } catch {
      if (!this.destroyed && this.taskAbortCtrl === ctrl) {
        this.errorBanner = timedOut
          ? 'Task execution timed out'
          : ctrl.signal.aborted
            ? 'Task execution cancelled'
            : 'Failed to execute task';
        this.updateStatusBanner();
      }
      return false;
    } finally {
      window.clearTimeout(timer);
      if (this.taskAbortCtrl === ctrl) {
        this.taskAbortCtrl = null;
        this.taskBusy = false;
        if (this.openState && !this.destroyed && this.activeTab === 'tasks') {
          this.renderBody();
        }
      }
    }
  }

  private async cancelTask(id: string): Promise<void> {
    if (this.destroyed) return;
    const ctrl = new AbortController();
    this.mutationAborts?.add(ctrl);
    let timedOut = false;
    const timer = setSafeTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, MUTATION_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.apiUrl(`/api/ai/tasks/${encodeURIComponent(id)}/cancel`), {
        method: 'POST',
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted) return;
      if (!res.ok) {
        this.errorBanner = 'Failed to cancel task';
        this.updateStatusBanner();
        return;
      }
      await this.refreshAll();
    } catch {
      if (this.destroyed || (ctrl.signal.aborted && !timedOut)) return;
      this.errorBanner = timedOut ? 'Cancel task request timed out' : 'Failed to cancel task';
      this.updateStatusBanner();
    } finally {
      clearSafeTimeout(timer);
      this.mutationAborts?.delete(ctrl);
    }
  }

  private async createArtifact(payload: {
    name: string;
    format: string;
    task_id?: string;
    content: string;
  }): Promise<void> {
    if (this.destroyed) return;
    const ctrl = new AbortController();
    this.mutationAborts?.add(ctrl);
    let timedOut = false;
    const timer = setSafeTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, MUTATION_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.apiUrl('/api/ai/artifacts'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted) return;
      if (!res.ok) {
        const err = await safeParseJsonObject(res);
        if (this.destroyed || ctrl.signal.aborted) return;
        this.errorBanner = typeof err.error === 'string' ? err.error : 'Failed to save artifact';
        this.updateStatusBanner();
        return;
      }
      await this.refreshAll();
    } catch {
      if (this.destroyed || (ctrl.signal.aborted && !timedOut)) return;
      this.errorBanner = timedOut ? 'Save artifact request timed out' : 'Failed to save artifact';
      this.updateStatusBanner();
    } finally {
      clearSafeTimeout(timer);
      this.mutationAborts?.delete(ctrl);
    }
  }

  private downloadArtifact(art: AiArtifact): void {
    const safeMime =
      typeof art.mime_type === 'string' && art.mime_type.trim()
        ? art.mime_type.trim()
        : 'text/plain';
    const safeName =
      typeof art.name === 'string' && art.name.trim()
        ? art.name.replace(/[\u0000-\u001f\u007f/\\]+/g, '_').trim() || 'artifact.txt'
        : 'artifact.txt';
    const blob = new Blob([typeof art.content === 'string' ? art.content : ''], {
      type: safeMime,
    });
    triggerBlobDownload(blob, safeName);
  }

  private async saveSkill(payload: { id: string; title: string; body: string }): Promise<void> {
    if (this.destroyed) return;
    const ctrl = new AbortController();
    this.mutationAborts?.add(ctrl);
    let timedOut = false;
    const timer = setSafeTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, MUTATION_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.apiUrl('/api/ai/skills'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted) return;
      if (!res.ok) {
        const err = await safeParseJsonObject(res);
        if (this.destroyed || ctrl.signal.aborted) return;
        this.errorBanner = typeof err.error === 'string' ? err.error : 'Failed to save skill';
        this.updateStatusBanner();
        return;
      }
      await this.refreshAll();
    } catch {
      if (this.destroyed || (ctrl.signal.aborted && !timedOut)) return;
      this.errorBanner = timedOut ? 'Save skill request timed out' : 'Failed to save skill';
      this.updateStatusBanner();
    } finally {
      clearSafeTimeout(timer);
      this.mutationAborts?.delete(ctrl);
    }
  }

  private async saveAutomation(payload: Partial<AiAutomation> & {
    name: string;
    trigger: AiAutomation['trigger'];
    steps: AutomationStep[];
  }): Promise<boolean> {
    this.toolAllowlist = { ...this.getToolAllowlist() };
    const check = validateAgentAutomationExecution(payload, this.skills, this.toolAllowlist);
    if (!check.allowed) {
      this.errorBanner = check.reason;
      this.updateStatusBanner();
      this.onNotify?.('Blocked by AI tool allowlist', check.blockedTools.join(', '));
      return false;
    }
    if (this.destroyed) return false;
    const ctrl = new AbortController();
    this.mutationAborts?.add(ctrl);
    let timedOut = false;
    const timer = setSafeTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, MUTATION_TIMEOUT_MS);

    try {
      const res = await this.fetchImpl(this.apiUrl('/api/ai/automations'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted) return false;
      if (!res.ok) {
        const err = await safeParseJsonObject(res);
        if (this.destroyed || ctrl.signal.aborted) return false;
        this.errorBanner = typeof err.error === 'string' ? err.error : 'Failed to save automation';
        this.updateStatusBanner();
        return false;
      }
      await this.refreshAll();
      return true;
    } catch {
      if (this.destroyed || (ctrl.signal.aborted && !timedOut)) return false;
      this.errorBanner = timedOut
        ? 'Save automation request timed out'
        : 'Failed to save automation';
      this.updateStatusBanner();
      return false;
    } finally {
      clearSafeTimeout(timer);
      this.mutationAborts?.delete(ctrl);
    }
  }

  private async runAutomation(auto: AiAutomation, confirmed = false): Promise<boolean> {
    this.toolAllowlist = { ...this.getToolAllowlist() };
    const check = validateAgentAutomationExecution(
      { enabled: true, steps: auto.steps },
      this.skills,
      this.toolAllowlist,
    );
    if (!check.allowed) {
      this.errorBanner = check.reason;
      this.updateStatusBanner();
      this.onNotify?.('Blocked by AI tool allowlist', check.blockedTools.join(', '));
      return false;
    }

    if (this.destroyed) return false;
    this.cancelActiveAutomationTask();
    this.automationAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.automationAbortCtrl = ctrl;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      this.cancelActiveAutomationTask();
      ctrl.abort();
    }, AUTOMATION_RUN_TIMEOUT_MS);

    this.runningAutomationId = auto.id;
    this.errorBanner = '';
    this.updateStatusBanner();
    this.renderBody();

    let restoreFocusToAutoId: string | null = null;
    try {
      const resolvedTaskId = await this.preRegisterServerTask(
        {
          title: `Automation: ${auto.name}`,
          summary: `Running automation '${auto.name}'`,
          automation_id: auto.id,
        },
        ctrl.signal,
      );
      if (this.destroyed || ctrl.signal.aborted) {
        if (resolvedTaskId) {
          this.activeAutomationTaskId = resolvedTaskId;
          this.cancelActiveAutomationTask();
        }
        return false;
      }
      this.activeAutomationTaskId = resolvedTaskId;

      const payload = buildAutomationRunRequestPayload({
        policy: this.execPolicy,
        confirmed,
        allowlist: this.toolAllowlist,
        taskId: resolvedTaskId ?? undefined,
      });
      const res = await this.fetchImpl(
        this.apiUrl(`/api/ai/automations/${encodeURIComponent(auto.id)}/run`),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: ctrl.signal,
        },
      );
      if (this.destroyed || ctrl.signal.aborted) return false;
      const data = (await safeParseJsonObject(res)) as {
        ok?: boolean;
        requires_confirmation?: boolean;
        error?: string;
        run?: AutomationRunRecord;
        artifact?: AiArtifact;
      };
      if (this.destroyed || ctrl.signal.aborted) return false;

      if (res.status === 409 && data.requires_confirmation) {
        this.cancelActiveAutomationTask();
        this.pendingConfirmAutomationId = auto.id;
        restoreFocusToAutoId = auto.id;
        this.errorBanner =
          typeof data.error === 'string'
            ? data.error
            : `Confirmation required to run ${auto.name}. Click Confirm Run to proceed.`;
        this.onNotify?.('Confirmation required', auto.name);
        return false;
      }

      this.pendingConfirmAutomationId = null;

      if (!res.ok || data.ok === false) {
        const capturedError =
          typeof data.error === 'string'
            ? data.error
            : `Failed to run automation (HTTP ${res.status})`;
        if (!this.destroyed && this.openState) {
          await this.refreshAll();
        }
        this.errorBanner = capturedError;
        return false;
      }

      const artObj = isRecord(data.artifact) ? data.artifact : null;
      const runObj = isRecord(data.run) ? data.run : null;
      const artVer =
        artObj && typeof artObj.version === 'number' && Number.isFinite(artObj.version)
          ? artObj.version
          : 1;
      this.onNotify?.(
        `Ran ${auto.name}`,
        artObj && typeof artObj.name === 'string'
          ? `Artifact ${artObj.name} v${artVer}`
          : typeof runObj?.summary === 'string'
            ? runObj.summary
            : undefined,
      );
      if (!this.destroyed && this.openState) {
        await this.refreshAll();
      }
      return true;
    } catch {
      if (!this.destroyed && this.automationAbortCtrl === ctrl) {
        if (timedOut) {
          this.errorBanner = 'Automation run timed out';
        } else if (ctrl.signal.aborted) {
          this.errorBanner = 'Automation run cancelled';
        } else {
          this.errorBanner = 'Failed to run automation';
        }
      }
      return false;
    } finally {
      window.clearTimeout(timer);
      if (this.automationAbortCtrl === ctrl) {
        this.automationAbortCtrl = null;
        this.activeAutomationTaskId = null;
        this.runningAutomationId = null;
        if (!this.destroyed && this.openState) {
          this.updateStatusBanner();
          this.renderBody();
          if (restoreFocusToAutoId) {
            const buttons = this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-run-auto]');
            for (const btn of buttons) {
              if (btn.dataset.runAuto === restoreFocusToAutoId && !btn.disabled) {
                btn.focus();
                break;
              }
            }
          }
        }
      }
    }
  }

  private async sendProxyPrompt(): Promise<void> {
    if (this.destroyed) return;
    this.proxyAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.proxyAbortCtrl = ctrl;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, PROXY_TIMEOUT_MS);

    this.proxyBusy = true;
    this.errorBanner = '';
    this.updateStatusBanner();
    this.renderBody();

    try {
      const settings = settingsStore.get();
      const profile = settings.aiProfiles[this.provider as AiProviderId];
      const resolvedKey = this.resolveStoredSessionKey(this.provider);
      const payload = buildAiProxyRequestPayload({
        provider: this.provider,
        model: this.model,
        endpointUrl: this.endpointUrl,
        formApiKey: this.sessionApiKey,
        sessionApiKey: resolvedKey.key,
        settingsProvider: resolvedKey.settingsProvider,
        useServerEnv: this.useServerEnv,
        prompt: this.proxyPrompt,
        reasoningEffort: profile?.reasoningEffort,
        temperature: profile?.temperature,
        maxOutputTokens: profile?.maxOutputTokens,
      });
      let res: Response | null = null;
      let data: {
        content?: string;
        latency_ms?: number;
        error?: string;
      } = {};
      try {
        res = await this.fetchImpl(this.apiUrl('/api/ai/proxy'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: ctrl.signal,
        });
        if (this.destroyed || ctrl.signal.aborted) return;
        data = (await safeParseJsonObject(res)) as typeof data;
      } catch (err) {
        if (this.destroyed || ctrl.signal.aborted || timedOut) throw err;
        res = null;
      }
      if (this.destroyed || ctrl.signal.aborted) return;

      if (!res || !res.ok) {
        const fb = this.resolveFallbackProviderConfig(this.provider);
        if (fb) {
          const fbPayload = buildAiProxyRequestPayload({
            provider: fb.provider,
            model: fb.model,
            endpointUrl: fb.baseUrl,
            formApiKey: '',
            sessionApiKey: fb.sessionApiKey,
            settingsProvider: fb.provider,
            useServerEnv: fb.useServerEnv,
            prompt: this.proxyPrompt,
            reasoningEffort: fb.reasoningEffort,
            temperature: fb.temperature,
            maxOutputTokens: fb.maxOutputTokens,
          });
          res = await this.fetchImpl(this.apiUrl('/api/ai/proxy'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fbPayload),
            signal: ctrl.signal,
          });
          if (this.destroyed || ctrl.signal.aborted) return;
          data = (await safeParseJsonObject(res)) as typeof data;
          if (this.destroyed || ctrl.signal.aborted) return;
        } else if (!res) {
          throw new Error('BYO-AI proxy request failed');
        }
      }
      if (!res.ok) {
        this.errorBanner =
          typeof data.error === 'string' ? data.error : 'BYO-AI proxy request failed';
        this.proxyReply = '';
        this.proxyLatencyMs = null;
      } else {
        this.proxyReply =
          typeof data.content === 'string' ? truncatePreview(data.content) : '';
        this.proxyLatencyMs =
          typeof data.latency_ms === 'number' && Number.isFinite(data.latency_ms)
            ? data.latency_ms
            : null;
      }
    } catch {
      if (!this.destroyed && this.proxyAbortCtrl === ctrl) {
        if (timedOut) {
          this.errorBanner = 'BYO-AI proxy request timed out';
        } else if (ctrl.signal.aborted) {
          this.errorBanner = 'BYO-AI proxy request cancelled';
        } else {
          this.errorBanner = 'BYO-AI proxy request failed';
        }
      }
    } finally {
      window.clearTimeout(timer);
      if (this.proxyAbortCtrl === ctrl) {
        this.proxyAbortCtrl = null;
        this.proxyBusy = false;
        if (!this.destroyed && this.openState) {
          this.updateStatusBanner();
          this.renderBody();
        }
      }
    }
  }

  private async runQuickTool(): Promise<void> {
    if (this.destroyed) return;
    this.toolAllowlist = { ...this.getToolAllowlist() };
    const normalizedTool = normalizeToolForAllowlist(this.execTool);
    if (!isAiToolAllowed(normalizedTool, this.toolAllowlist)) {
      this.errorBanner = `Blocked by AI tool allowlist: ${normalizedTool} disabled in Settings (AI & Agent Providers).`;
      this.updateStatusBanner();
      this.onNotify?.('Blocked by AI tool allowlist', normalizedTool);
      return;
    }

    let parsedArgs: Record<string, unknown> = {};
    const trimmed = this.execArgsText.trim();
    if (trimmed) {
      try {
        const raw = JSON.parse(trimmed) as unknown;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          this.errorBanner = 'Tool arguments must be a JSON object';
          this.updateStatusBanner();
          return;
        }
        parsedArgs = raw as Record<string, unknown>;
      } catch {
        this.errorBanner = 'Tool arguments must be valid JSON';
        this.updateStatusBanner();
        return;
      }
    }

    this.cancelActiveExecTask();
    this.execAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.execAbortCtrl = ctrl;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      this.cancelActiveExecTask();
      ctrl.abort();
    }, TOOL_EXEC_TIMEOUT_MS);

    this.execBusy = true;
    this.errorBanner = '';
    this.updateStatusBanner();
    this.renderBody();

    try {
      const resolvedTaskId = await this.preRegisterServerTask(
        {
          title: `Execute ${this.execTool}`,
          summary: `Running tool ${this.execTool}`,
        },
        ctrl.signal,
      );
      if (this.destroyed || ctrl.signal.aborted) {
        if (resolvedTaskId) {
          this.activeExecTaskId = resolvedTaskId;
          this.cancelActiveExecTask();
        }
        return;
      }
      this.activeExecTaskId = resolvedTaskId;

      const res = await this.fetchImpl(this.apiUrl('/api/ai/execute'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: this.execTool,
          arguments: parsedArgs,
          policy: this.execPolicy,
          confirmed: this.execConfirmed,
          allowed_tools: buildAllowedExecuteToolsList(this.toolAllowlist),
          ...(resolvedTaskId ? { task_id: resolvedTaskId } : {}),
        }),
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted) return;
      const data = (await safeParseJsonObject(res)) as {
        ok?: boolean;
        latency_ms?: number;
        error?: string;
        requires_confirmation?: boolean;
        artifact?: AiArtifact;
        result?: unknown;
      };
      if (this.destroyed || ctrl.signal.aborted) return;
      const entryId = `exec-${Date.now()}-${this.execLog.length + 1}`;
      if (res.status === 409 && data.requires_confirmation) {
        this.cancelActiveExecTask();
        this.execLog.unshift({
          id: entryId,
          tool: this.execTool,
          policy: this.execPolicy,
          status: 'confirm_required',
          latencyMs: null,
          summary:
            typeof data.error === 'string'
              ? data.error
              : 'Explicit confirmation required under active policy',
          outputPreview: '',
          timestampMs: Date.now(),
        });
      } else if (!res.ok || data.ok === false) {
        this.execLog.unshift({
          id: entryId,
          tool: this.execTool,
          policy: this.execPolicy,
          status: 'error',
          latencyMs:
            typeof data.latency_ms === 'number' && Number.isFinite(data.latency_ms)
              ? data.latency_ms
              : null,
          summary:
            typeof data.error === 'string'
              ? data.error
              : `Tool execution failed (HTTP ${res.status})`,
          outputPreview: '',
          timestampMs: Date.now(),
        });
      } else {
        const pretty = safeStringify(data.result ?? {});
        const preview = pretty.length > 900 ? `${pretty.slice(0, 900)}\n... (truncated)` : pretty;
        const artObj = isRecord(data.artifact) ? data.artifact : null;
        this.execLog.unshift({
          id: entryId,
          tool: this.execTool,
          policy: this.execPolicy,
          status: 'completed',
          latencyMs:
            typeof data.latency_ms === 'number' && Number.isFinite(data.latency_ms)
              ? data.latency_ms
              : null,
          summary:
            artObj && typeof artObj.name === 'string'
              ? `Completed and saved artifact ${artObj.name} v${artObj.version ?? 1}`
              : `Completed ${this.execTool}`,
          artifactName:
            artObj && typeof artObj.name === 'string'
              ? `${artObj.name} v${artObj.version ?? 1}`
              : undefined,
          outputPreview: preview,
          timestampMs: Date.now(),
        });
        this.onNotify?.(
          `Executed ${this.execTool}`,
          artObj && typeof artObj.name === 'string' ? `Artifact ${artObj.name}` : undefined,
        );
        if (!this.destroyed && this.openState) {
          await this.refreshAll();
        }
      }
      if (this.execLog.length > 10) {
        this.execLog = this.execLog.slice(0, 10);
      }
    } catch {
      if (!this.destroyed && this.execAbortCtrl === ctrl) {
        if (timedOut) {
          this.errorBanner = 'Live tool execution timed out';
        } else if (ctrl.signal.aborted) {
          this.errorBanner = 'Live tool execution cancelled';
        } else {
          this.errorBanner = 'Live tool execution request failed';
        }
      }
    } finally {
      window.clearTimeout(timer);
      if (this.execAbortCtrl === ctrl) {
        this.execAbortCtrl = null;
        this.activeExecTaskId = null;
        this.execBusy = false;
        if (!this.destroyed && this.openState) {
          this.updateStatusBanner();
          this.renderBody();
        }
      }
    }
  }
}
