import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  AGENT_DASHBOARD_TABPANEL_ID,
  AGENT_DASHBOARD_TABS,
  AgentDashboardModal,
  EXECUTABLE_TOOL_PRESETS,
  TRIGGER_LABELS,
  agentDashboardTabId,
  buildAgentPlanAndRunPayload,
  buildAiProxyRequestPayload,
  buildAllowedExecuteToolsList,
  buildAutomationRunRequestPayload,
  buildMcpBridgeConfig,
  computeGoalRunnerReadiness,
  filterAgentManifest,
  formatAgentStepChain,
  formatAutomationLastRun,
  formatByteSize,
  hasDetectedEnvKeyForProvider,
  normalizeSettingsBaseUrlForProxy,
  resolveExecutableToolForTask,
  validateAgentAutomationExecution,
  validateAgentTaskExecution,
  type AiSkill,
  type AiToolsManifest,
} from '../AgentDashboardModal';
import { resolveFocusTrapTarget } from '../LabsHubModal';
import { getDefaultAiToolAllowlist, settingsStore } from '../../state/settingsStore';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('AgentDashboardModal (Orca-Style AI Science Workspace)', () => {
  it('defines all 9 Orca-style workspace tabs in expected order (including Orchestrator DAG, Workers, Cluster / Slurm, and Terminal)', () => {
    assert.deepEqual(
      AGENT_DASHBOARD_TABS.map((t) => t.id),
      ['tasks', 'orchestrator', 'workers', 'artifacts', 'skills', 'automations', 'tools', 'cluster', 'terminal'],
    );
    assert.deepEqual(
      AGENT_DASHBOARD_TABS.map((t) => t.label),
      [
        'Tasks',
        'Orchestrator DAG',
        'Workers',
        'Artifacts',
        'Skills',
        'Automations',
        'Tools & BYO-AI',
        'Cluster / Slurm',
        'Terminal',
      ],
    );
  });

  it('declares human-readable labels for all automation triggers', () => {
    assert.equal(TRIGGER_LABELS.on_snapshot_load, 'On Snapshot Load');
    assert.equal(TRIGGER_LABELS.on_cutout_fetch, 'On Cutout Fetch');
    assert.equal(TRIGGER_LABELS.manual_pipeline, 'Manual Pipeline');
  });

  it('formats artifact byte sizes cleanly', () => {
    assert.equal(formatByteSize(512), '512 B');
    assert.equal(formatByteSize(2048), '2.0 KiB');
    assert.equal(formatByteSize(2 * 1024 * 1024), '2.00 MiB');
  });

  it('obeys owner UI rules: zero dot separators, zero emoji, WCAG ARIA roles, and no API key persistence', () => {
    const code = readSrc('components/AgentDashboardModal.ts');
    const codeNoComments = code.replace(/\/\/.*$/gm, '');
    assert.ok(!code.includes('\u00b7'), 'must not contain middot separators');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet separators');
    assert.ok(!codeNoComments.includes('localStorage'), 'must never persist BYO-AI API keys to localStorage');
    assert.ok(code.includes('role\', \'dialog\'') || code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('role', 'tablist')"));
    assert.ok(code.includes("setAttribute('role', 'tab')"));
    assert.ok(code.includes('ArrowDown') && code.includes('ArrowUp'));
    assert.ok(code.includes('Escape'));
  });

  it('is reachable from AskChatDrawer header and CommandPalette without adding top-header buttons', () => {
    const ask = readSrc('components/AskChatDrawer.ts');
    const palette = readSrc('components/CommandPalette.ts');
    const main = readSrc('main.ts');
    assert.ok(ask.includes('data-ask-workspace'), 'Ask drawer header should expose Workspace button');
    assert.ok(ask.includes("workspaceBtn.textContent = 'Workspace'"));
    assert.ok(palette.includes("'Agent Dashboard'"), 'CommandPalette should expose Agent Dashboard');
    assert.ok(main.includes('onOpenWorkspace'), 'main.ts should wire Ask drawer Workspace button');
    assert.ok(main.includes('onOpenAgentDashboard'), 'main.ts should wire CommandPalette Agent Dashboard');
  });

  it('wires complete WCAG 2.2 AA tablist/tabpanel ARIA linkage', () => {
    assert.equal(AGENT_DASHBOARD_TABPANEL_ID, 'agent-ws-tabpanel');
    for (const tab of AGENT_DASHBOARD_TABS) {
      assert.equal(agentDashboardTabId(tab.id), `agent-ws-tab-${tab.id}`);
    }

    const code = readSrc('components/AgentDashboardModal.ts');
    assert.ok(
      code.includes("this.navListEl.setAttribute('aria-label', 'Agent Dashboard sections')"),
      'tablist must declare aria-label="Agent Dashboard sections"',
    );
    assert.ok(
      code.includes('btn.id = agentDashboardTabId(tab.id)'),
      'each role="tab" button must set id="agent-ws-tab-<id>"',
    );
    assert.ok(
      code.includes("btn.setAttribute('aria-controls', AGENT_DASHBOARD_TABPANEL_ID)"),
      'each role="tab" button must set aria-controls="agent-ws-tabpanel"',
    );
    assert.ok(
      code.includes('this.bodyEl.id = AGENT_DASHBOARD_TABPANEL_ID'),
      'tabpanel body must set id="agent-ws-tabpanel"',
    );
    assert.ok(
      code.includes("this.bodyEl.setAttribute('role', 'tabpanel')"),
      'body must have role="tabpanel"',
    );
    assert.ok(
      code.includes("this.bodyEl.setAttribute('aria-labelledby', agentDashboardTabId(this.activeTab))"),
      'tabpanel must dynamically update aria-labelledby to the active tab id',
    );
  });

  it('traps Tab and Shift+Tab keyboard focus inside .agent-ws-dialog', () => {
    const items = ['tab-tasks', 'refresh-btn', 'close-btn', 'run-btn'];
    assert.equal(resolveFocusTrapTarget(items, 'run-btn', true, false), 'tab-tasks');
    assert.equal(resolveFocusTrapTarget(items, 'tab-tasks', true, true), 'run-btn');
    assert.equal(resolveFocusTrapTarget(items, 'refresh-btn', true, false), null);
    assert.equal(resolveFocusTrapTarget(items, 'outside', false, false), 'tab-tasks');
    assert.equal(resolveFocusTrapTarget(items, 'outside', false, true), 'run-btn');
    assert.equal(resolveFocusTrapTarget([], null, false, false), 'container');

    const code = readSrc('components/AgentDashboardModal.ts');
    assert.ok(code.includes("if (ev.key === 'Tab')"), 'bindGlobalEvents must trap Tab key');
    assert.ok(code.includes('resolveFocusTrapTarget('), 'must delegate wrap-around to resolveFocusTrapTarget');
    assert.ok(code.includes('this.dialogEl.contains(active)'), 'focus trap must check containment in .agent-ws-dialog');
    assert.ok(code.includes('dialog.tabIndex = -1'), '.agent-ws-dialog must be programmatically focusable as fallback');
  });

  it('enforces aiToolAllowlist across tasks, skills, automations, and MCP manifest and listens for cgs:ai-config-changed', () => {
    const skills: AiSkill[] = [
      {
        id: 'cgm-absorber-census',
        title: 'CGM Absorber Census',
        description: 'Census skill',
        source: 'builtin',
        tools: ['survey', 'raycast', 'export'],
        body: '# Census',
      },
      {
        id: 'read-only-ray',
        title: 'Read-Only Ray',
        description: 'Raycast only',
        source: 'user',
        tools: ['raycast'],
        body: '# Ray',
      },
    ];

    const allowlist = { ...getDefaultAiToolAllowlist(), export: false };

    // Direct task execution with disabled write-capable tool (`export`) is blocked
    const exportTask = validateAgentTaskExecution({ tool: 'export' }, skills, allowlist);
    assert.equal(exportTask.allowed, false);
    if (!exportTask.allowed) {
      assert.deepEqual(exportTask.blockedTools, ['export']);
    }

    // Direct task execution with default-disabled HPC tool (`slurm`) is blocked
    const slurmTask = validateAgentTaskExecution({ tool: 'slurm' }, skills, allowlist);
    assert.equal(slurmTask.allowed, false);
    if (!slurmTask.allowed) {
      assert.deepEqual(slurmTask.blockedTools, ['slurm']);
    }

    // Running a skill that depends on disabled `export` is blocked even if primary tool is `survey`
    const blockedSkillTask = validateAgentTaskExecution(
      { skill_id: 'cgm-absorber-census', tool: 'survey' },
      skills,
      allowlist,
    );
    assert.equal(blockedSkillTask.allowed, false);
    if (!blockedSkillTask.allowed) {
      assert.deepEqual(blockedSkillTask.blockedTools, ['export']);
    }

    // Running an allowed read-only skill is permitted
    const okSkillTask = validateAgentTaskExecution(
      { skill_id: 'read-only-ray', tool: 'raycast' },
      skills,
      allowlist,
    );
    assert.equal(okSkillTask.allowed, true);

    // Enabling an automation referencing disabled `export` (directly or via skill) is blocked
    const blockedAuto = validateAgentAutomationExecution(
      {
        enabled: true,
        steps: [
          { kind: 'skill', target: 'cgm-absorber-census' },
          { kind: 'tool', target: 'export' },
        ],
      },
      skills,
      allowlist,
    );
    assert.equal(blockedAuto.allowed, false);
    if (!blockedAuto.allowed) {
      assert.deepEqual(blockedAuto.blockedTools, ['export']);
    }

    // Disabling an automation is always permitted even when its tools are blocked
    const disableAuto = validateAgentAutomationExecution(
      {
        enabled: false,
        steps: [{ kind: 'tool', target: 'export' }],
      },
      skills,
      allowlist,
    );
    assert.equal(disableAuto.allowed, true);

    // Copied MCP manifest excludes disabled tools
    const manifest: AiToolsManifest = {
      schema_version: '2025-03-26',
      server: 'cosmic-gas-studio/test',
      mcp_compatible: true,
      tools: [
        {
          name: 'raycast',
          title: 'Cast Ray',
          category: 'spectroscopy',
          method: 'POST',
          endpoint: '/api/raycast',
          description: 'Raycast',
          read_only: true,
          requires_confirmation: false,
          input_schema: {},
        },
        {
          name: 'export',
          title: 'Export',
          category: 'export',
          method: 'POST',
          endpoint: '/api/spectrum/export',
          description: 'Export',
          read_only: false,
          requires_confirmation: false,
          input_schema: {},
        },
      ],
    };
    const filtered = filterAgentManifest(manifest, allowlist);
    assert.deepEqual(
      filtered.tools.map((t) => t.name),
      ['raycast'],
    );

    // Structural wiring checks on AgentDashboardModal.ts
    const code = readSrc('components/AgentDashboardModal.ts');
    assert.ok(
      code.includes("window.addEventListener('cgs:ai-config-changed', this.onAiConfigChanged)"),
      'AgentDashboardModal must listen for cgs:ai-config-changed events',
    );
    assert.ok(
      code.includes('validateAgentTaskExecution(payload, this.skills, this.toolAllowlist)'),
      'createTask must enforce aiToolAllowlist before calling /api/ai/tasks',
    );
    assert.ok(
      code.includes('validateAgentAutomationExecution(payload, this.skills, this.toolAllowlist)'),
      'saveAutomation must enforce aiToolAllowlist before calling /api/ai/automations',
    );
    assert.ok(
      code.includes('filterAgentManifest(this.manifest, this.toolAllowlist)'),
      'Copy Manifest must filter out disabled tools',
    );
  });

  it('wires Settings/OAuth session API keys and server environment auth into /api/ai/proxy payloads', () => {
    // 1. OpenRouter OAuth session key flows into proxy payload when provider matches settingsStore
    const oauthPayload = buildAiProxyRequestPayload({
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4',
      endpointUrl: '',
      formApiKey: '',
      sessionApiKey: 'sk-or-v1-oauth-session-key',
      settingsProvider: 'openrouter',
      useServerEnv: false,
      prompt: 'Summarize O VI column density',
    });
    assert.equal(oauthPayload.api_key, 'sk-or-v1-oauth-session-key');
    assert.equal(oauthPayload.use_server_env, undefined);

    // 2. Does not leak OpenRouter session key to a different provider; uses server env when enabled
    const envPayload = buildAiProxyRequestPayload({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      endpointUrl: '',
      formApiKey: '',
      sessionApiKey: 'sk-or-v1-oauth-session-key',
      settingsProvider: 'openrouter',
      useServerEnv: true,
      prompt: 'Analyze C IV kinematics',
    });
    assert.equal(envPayload.api_key, undefined);
    assert.equal(envPayload.use_server_env, true);

    // 3. Explicit form API key overrides server env and stored session key
    const explicitPayload = buildAiProxyRequestPayload({
      provider: 'openai',
      model: 'gpt-4.1',
      formApiKey: 'sk-explicit-override',
      sessionApiKey: 'sk-stored',
      settingsProvider: 'openai',
      useServerEnv: true,
      prompt: 'Check metallicity gradient',
    });
    assert.equal(explicitPayload.api_key, 'sk-explicit-override');
    assert.equal(explicitPayload.use_server_env, undefined);

    // 4. Local loopback providers never send use_server_env
    const ollamaPayload = buildAiProxyRequestPayload({
      provider: 'ollama',
      model: 'llama3.1:8b',
      useServerEnv: true,
      prompt: 'Local test',
    });
    assert.equal(ollamaPayload.use_server_env, undefined);
    assert.equal(ollamaPayload.api_key, undefined);

    // 5. Normalizes Settings base URLs and detects provider env flags
    assert.equal(
      normalizeSettingsBaseUrlForProxy('openrouter', 'https://openrouter.ai/api/v1'),
      '',
    );
    assert.equal(
      normalizeSettingsBaseUrlForProxy('ollama', 'http://127.0.0.1:11435/v1'),
      'http://127.0.0.1:11435/v1/chat/completions',
    );
    const detected = {
      source: 'env' as const,
      env_keys: {
        anthropic: true,
        openai: false,
        gemini: true,
        openrouter: false,
        tng: true,
      },
      local_clis: [],
      ollama: { reachable: false, models: [] },
    };
    assert.equal(hasDetectedEnvKeyForProvider(detected, 'anthropic'), true);
    assert.equal(hasDetectedEnvKeyForProvider(detected, 'openai'), false);
    assert.equal(hasDetectedEnvKeyForProvider(detected, 'gemini'), true);
    assert.equal(hasDetectedEnvKeyForProvider(detected, 'ollama'), false);
    assert.equal(
      hasDetectedEnvKeyForProvider({ ...detected, server_env_allowed: false }, 'anthropic'),
      false,
      'must return false when server_env_allowed is false',
    );

    // When server_env_allowed is false, env keys must not be treated as usable
    const lockedDetected = { ...detected, server_env_allowed: false };
    assert.equal(hasDetectedEnvKeyForProvider(lockedDetected, 'anthropic'), false);
    assert.equal(hasDetectedEnvKeyForProvider(lockedDetected, 'gemini'), false);

    const lockedReadiness = computeGoalRunnerReadiness({
      provider: 'anthropic',
      formApiKey: '',
      sessionApiKey: '',
      settingsProvider: 'anthropic',
      useServerEnv: true,
      detectedProviders: lockedDetected,
    });
    assert.equal(lockedReadiness.mode, 'missing_server_key');
    assert.match(lockedReadiness.label, /locked/i);

    // 6. Verify AgentDashboardModal wires getAiSessionApiKey, settingsStore, detectLocalAiProviders, and use_server_env
    const code = readSrc('components/AgentDashboardModal.ts');
    assert.ok(code.includes('getAiSessionApiKey()'), 'must read session key from settingsStore');
    assert.ok(code.includes('detectLocalAiProviders('), 'must query /api/ai/providers/detect');
    assert.ok(code.includes('name="use_server_env"'), 'must expose user-selectable use_server_env checkbox');
    assert.ok(code.includes('buildAiProxyRequestPayload('), 'sendProxyPrompt must build payload via buildAiProxyRequestPayload');
  });

  it('exposes live tool quick-runner presets, execution log, and 1-click MCP bridge config', () => {
    assert.equal(EXECUTABLE_TOOL_PRESETS.length, 8);
    assert.deepEqual(
      EXECUTABLE_TOOL_PRESETS.map((p) => p.name),
      [
        'tng_spectra_catalog',
        'export_citations',
        'raycast',
        'voigt_fit',
        'obs_crossmatch',
        'survey_catalog',
        'list_artifacts',
        'save_artifact',
      ],
    );

    const cfg = JSON.parse(buildMcpBridgeConfig('http://127.0.0.1:8790/')) as {
      mcpServers: {
        'cosmic-gas-studio': {
          command: string;
          args: string[];
          env: { CGS_URL: string };
        };
      };
    };
    assert.equal(cfg.mcpServers['cosmic-gas-studio'].command, 'python3');
    assert.deepEqual(cfg.mcpServers['cosmic-gas-studio'].args, ['scripts/cgs_mcp_server.py']);
    assert.equal(cfg.mcpServers['cosmic-gas-studio'].env.CGS_URL, 'http://127.0.0.1:8790');

    const code = readSrc('components/AgentDashboardModal.ts');
    assert.ok(code.includes("'/api/ai/execute'"), 'must dispatch quick-runner to POST /api/ai/execute');
    assert.ok(code.includes('data-tool-runner'), 'must render Run Tool / Skill quick-runner card');
    assert.ok(code.includes('data-exec-log'), 'must render live execution log');
    assert.ok(code.includes('data-copy-mcp-config'), 'must expose 1-click Copy MCP Config button');
  });

  it('wires Run Now automation execution, concise last-run status, artifact jump, and allowlist enforcement', () => {
    const allowlist = { ...getDefaultAiToolAllowlist(), export: false };

    // Executable write/export tools map cleanly to allowlist keys
    const blockedWrite = validateAgentAutomationExecution(
      { enabled: true, steps: [{ kind: 'tool', target: 'save_artifact' }] },
      [],
      allowlist,
    );
    assert.equal(blockedWrite.allowed, false);
    if (!blockedWrite.allowed) {
      assert.deepEqual(blockedWrite.blockedTools, ['export']);
    }

    const allowedReadOnly = validateAgentAutomationExecution(
      { enabled: true, steps: [{ kind: 'tool', target: 'tng_spectra_catalog' }] },
      [],
      allowlist,
    );
    assert.equal(allowedReadOnly.allowed, true);

    const payload = buildAutomationRunRequestPayload({
      policy: 'auto_readonly',
      confirmed: false,
      allowlist,
    });
    assert.equal(payload.tool_policy, 'auto_readonly');
    assert.equal(payload.confirmed, false);
    assert.equal(payload.aiToolAllowlist?.export, false);

    assert.equal(formatAutomationLastRun({}), 'Never run');
    assert.equal(
      formatAutomationLastRun({
        last_run_at: 1700000000000,
        last_run_status: 'completed',
        last_run_summary: 'Completed 1 step(s) in 12 ms',
        run_history: [
          {
            run_id: 'run-1',
            task_id: 'task-1',
            status: 'completed',
            policy: 'auto_readonly',
            summary: 'Completed 1 step(s) in 12 ms',
            latency_ms: 12,
            steps_executed: 1,
            ran_at_ms: 1700000000000,
          },
        ],
      }),
      'Completed — Completed 1 step(s) in 12 ms — 1 run',
    );

    const code = readSrc('components/AgentDashboardModal.ts');
    assert.ok(code.includes('data-run-auto='), 'must render Run Now button per automation');
    assert.ok(code.includes("'Run Now'"), 'must label the automation trigger button Run Now');
    assert.ok(code.includes('data-auto-last-run='), 'must render concise last-run status row');
    assert.ok(code.includes('data-jump-auto-artifact='), 'must expose View Artifact jump button');
    assert.ok(
      code.includes('aria-label="View Artifact for '),
      'View Artifact button aria-label must satisfy WCAG 2.5.3 Label in Name',
    );
    assert.ok(
      code.includes('restoreFocusToAutoId'),
      'must preserve keyboard focus on Confirm Run after 409 requires_confirmation',
    );
    assert.ok(
      code.includes('const capturedError ='),
      'must preserve automation execution error banner across refreshAll()',
    );
    assert.ok(code.includes('/api/ai/automations/'), 'must call POST /api/ai/automations/{id}/run');
  });

  it('wires Autonomous Goal Runner payload builder, step chain formatter, and Artifact jump links', () => {
    const allowlist = { ...getDefaultAiToolAllowlist(), export: false };

    // Cloud provider without API key or server env omits provider so backend uses offline planner
    const offlinePayload = buildAgentPlanAndRunPayload({
      goal: '  Cast a sightline at 75 kpc and fit Voigt profile  ',
      policy: 'auto_readonly',
      confirmed: false,
      maxSteps: 9,
      allowlist,
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      useServerEnv: false,
    });
    assert.equal(offlinePayload.goal, 'Cast a sightline at 75 kpc and fit Voigt profile');
    assert.equal(offlinePayload.max_steps, 5);
    assert.equal(offlinePayload.tool_policy, 'auto_readonly');
    assert.equal(offlinePayload.confirmed, false);
    assert.equal(offlinePayload.provider, undefined);
    assert.equal(offlinePayload.tool_allowlist?.export, false);

    // Local provider or explicit API key attaches BYO-LLM config
    const livePayload = buildAgentPlanAndRunPayload({
      goal: 'Crossmatch O VI against COS-Halos',
      policy: 'full_auto',
      confirmed: true,
      maxSteps: 3,
      provider: 'openai',
      model: 'gpt-4.1',
      formApiKey: 'sk-test-1234',
    });
    assert.equal(livePayload.provider, 'openai');
    assert.equal(livePayload.model, 'gpt-4.1');
    assert.equal(livePayload.api_key, 'sk-test-1234');
    assert.equal(livePayload.max_steps, 3);

    // Confirming a paused step forwards task_id and confirmed_tool to resume without re-running prior steps
    const resumePayload = buildAgentPlanAndRunPayload({
      goal: 'Cast a sightline at 60 kpc and save report',
      policy: 'auto_readonly',
      confirmed: true,
      taskId: 'task-42',
      confirmedTool: 'save_artifact',
      maxSteps: 5,
    });
    assert.equal(resumePayload.confirmed, true);
    assert.equal(resumePayload.task_id, 'task-42');
    assert.equal(resumePayload.confirmed_tool, 'save_artifact');

    // Step chain formatting uses ASCII arrows (zero middle dots)
    assert.equal(
      formatAgentStepChain(
        [
          { step: 1, tool: 'raycast' },
          { step: 2, tool: 'voigt_fit' },
          { step: 3, tool: 'obs_crossmatch' },
        ],
        true,
      ),
      'Step 1: raycast -> Step 2: voigt_fit -> Step 3: obs_crossmatch -> Synthesis',
    );

    const code = readSrc('components/AgentDashboardModal.ts');
    assert.ok(code.includes('data-agent-goal-runner'), 'must render Autonomous Goal Runner section');
    assert.ok(code.includes('/api/ai/agent/plan-and-run'), 'must call POST /api/ai/agent/plan-and-run');
    assert.ok(code.includes('data-agent-step-chain'), 'must render step-by-step chain trace');
    assert.ok(code.includes('data-agent-confirm-run'), 'must render confirmation button when paused');
    assert.ok(code.includes('confirmedTool: this.agentResult?.pending_step?.tool'), 'confirm button must scope confirmation to pending_step.tool');
    assert.ok(code.includes('taskId: this.agentResult?.task?.id'), 'confirm button must resume paused task_id');
    assert.ok(code.includes('data-open-artifact='), 'must expose 1-click Artifact links');
  });

  it('Wave-74E: enforces AgentDashboardModal lifecycle for clusterPanel and orcaPanel', () => {
    const code = readSrc('components/AgentDashboardModal.ts');
    assert.ok(
      code.includes('this.clusterPanel?.unmount()'),
      'close() must unmount clusterPanel to avoid post-close DOM mutations',
    );
    assert.ok(
      code.includes('this.orcaPanel?.destroy()'),
      'destroy() must call orcaPanel.destroy() to abort in-flight requests',
    );
    assert.ok(
      code.includes('this.clusterPanel?.isMountedIn(this.bodyEl)'),
      'renderBody() must preserve mounted clusterPanel across background refreshAll()',
    );
    assert.ok(
      code.includes('this.orcaPanel.isMountedIn(this.bodyEl)'),
      'renderBody() must preserve mounted orcaPanel across background refreshAll()',
    );
  });

  it('forwards reasoning_effort, temperature, and max_tokens per model capability on proxy and agent payloads', () => {
    const o3Proxy = buildAiProxyRequestPayload({
      provider: 'openai',
      model: 'o3',
      formApiKey: 'sk-test',
      prompt: 'Compute Jeans mass',
      reasoningEffort: 'high',
      temperature: 0.2,
      maxOutputTokens: 4096,
    });
    assert.equal(o3Proxy.reasoning_effort, 'high');
    assert.equal(o3Proxy.temperature, undefined);
    assert.equal(o3Proxy.max_tokens, 4096);

    const gptProxy = buildAiProxyRequestPayload({
      provider: 'openai',
      model: 'gpt-4.1',
      formApiKey: 'sk-test',
      prompt: 'Compute Jeans mass',
      reasoningEffort: 'high',
      temperature: 0.3,
      maxOutputTokens: 2048,
    });
    assert.equal(gptProxy.reasoning_effort, undefined);
    assert.equal(gptProxy.temperature, 0.3);
    assert.equal(gptProxy.max_tokens, 2048);

    const claudeAgent = buildAgentPlanAndRunPayload({
      goal: 'Inspect O VI sightline',
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      formApiKey: 'sk-ant',
      reasoningEffort: 'medium',
      temperature: 0.2,
      maxOutputTokens: 4096,
    });
    assert.equal(claudeAgent.reasoning_effort, 'medium');
    assert.equal(claudeAgent.temperature, undefined);
    assert.equal(claudeAgent.max_tokens, 4096);

    const haikuAgent = buildAgentPlanAndRunPayload({
      goal: 'Inspect O VI sightline',
      provider: 'anthropic',
      model: 'claude-3-5-haiku-20241022',
      formApiKey: 'sk-ant',
      reasoningEffort: 'high',
      temperature: 0.4,
      maxOutputTokens: 1024,
    });
    assert.equal(haikuAgent.reasoning_effort, undefined);
    assert.equal(haikuAgent.temperature, 0.4);
    assert.equal(haikuAgent.max_tokens, 1024);
  });

  it('DOM/fetch: Tasks form and Skills Run execute real backend runs (not 15% stubs) and handle 409 confirmation', async () => {
    await withDom(async ({ window, document }) => {
      const prevFormData = (globalThis as Record<string, unknown>).FormData;
      (globalThis as Record<string, unknown>).FormData = (window as unknown as { FormData: unknown }).FormData;
      const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
      const tasks: Array<Record<string, unknown>> = [];
      const skills: AiSkill[] = [
        {
          id: 'cgm-absorber-census',
          title: 'CGM Absorber Census',
          description: 'Multi-tool census',
          source: 'builtin',
          tools: ['survey_catalog', 'raycast', 'export_citations'],
          body: '# Census',
        },
      ];

      const fetchImpl: typeof fetch = async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined;
        calls.push({ url, method, body });

        if (url.endsWith('/api/ai/tasks') && method === 'GET') {
          return new Response(JSON.stringify({ tasks }), { status: 200 });
        }
        if (url.endsWith('/api/ai/artifacts')) {
          return new Response(JSON.stringify({ artifacts: [] }), { status: 200 });
        }
        if (url.endsWith('/api/ai/skills')) {
          return new Response(JSON.stringify({ skills }), { status: 200 });
        }
        if (url.endsWith('/api/ai/automations')) {
          return new Response(JSON.stringify({ automations: [] }), { status: 200 });
        }
        if (url.endsWith('/api/ai/tools')) {
          return new Response(JSON.stringify({ schema_version: '1', server: 'test', mcp_compatible: true, tools: [] }), { status: 200 });
        }
        if (url.endsWith('/api/ai/providers/detect')) {
          return new Response(
            JSON.stringify({
              source: 'env',
              server_env_allowed: false,
              env_keys: { anthropic: true, openai: false, gemini: false, openrouter: false, tng: false },
              local_clis: [],
              ollama: { reachable: false, models: [] },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/api/workers')) {
          return new Response(
            JSON.stringify({
              workers: [
                { id: 'w-1', name: 'ray-worker', role: 'ray', kind: 'python_science', workdir: '/tmp/w1', status: 'running', heartbeat_ms: 1, heartbeat_age_ms: 100, created_at_ms: 1, command_preview: 'py', stdout_tail: [], artifacts: [], messages: [] },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/api/orchestrator/dags') || url.endsWith('/api/cluster/status')) {
          return new Response(JSON.stringify({ dags: [], active_jobs: [] }), { status: 200 });
        }
        if (url.endsWith('/api/ai/execute') && method === 'POST') {
          if (body?.tool === 'survey_catalog' && !body?.confirmed) {
            return new Response(
              JSON.stringify({ ok: false, requires_confirmation: true, error: 'Confirm survey_catalog' }),
              { status: 409 },
            );
          }
          const created = {
            id: `task-${tasks.length + 1}`,
            title: String(body?.task_title ?? 'Executed'),
            status: 'completed',
            progress: 100,
            skill_id: body?.skill_id ?? null,
            summary: 'Completed 100%',
            tool_trace: [{ tool: String(body?.tool), status: 'completed', summary: 'ok', timestamp_ms: 1 }],
            created_at_ms: 1,
            updated_at_ms: 2,
          };
          tasks.push(created);
          return new Response(JSON.stringify({ ok: true, task: created, result: { ok: true } }), { status: 200 });
        }
        if (url.endsWith('/api/ai/agent/plan-and-run') && method === 'POST') {
          const created = {
            id: `task-${tasks.length + 1}`,
            title: String(body?.task_title ?? 'Skill Run'),
            status: 'completed',
            progress: 100,
            skill_id: body?.skill_id ?? null,
            summary: 'Completed multi-tool skill',
            tool_trace: [{ tool: 'survey_catalog', status: 'completed', summary: 'ok', timestamp_ms: 1 }],
            created_at_ms: 1,
            updated_at_ms: 2,
          };
          tasks.push(created);
          return new Response(
            JSON.stringify({
              ok: true,
              mode: 'offline_planner',
              status: 'completed',
              goal: body?.goal,
              policy: 'auto_readonly',
              max_steps: 3,
              steps_executed: 3,
              latency_ms: 10,
              synthesis: 'Done',
              task: created,
              steps: [],
              artifacts: [],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      };

      const modal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl,
        getToolAllowlist: () => getDefaultAiToolAllowlist(),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open('tasks');
        await new Promise((r) => setTimeout(r, 20));

        // Workers count badge must sync in background even before visiting Workers tab (Finding 4)
        const workersTabCount = modal.el.querySelector('[data-agent-tab="workers"] .agent-ws-nav-count');
        assert.equal(workersTabCount?.textContent, '1');

        // 1. Submit Tasks form -> dispatches POST /api/ai/execute (never POST /api/ai/tasks stub)
        const form = modal.el.querySelector<HTMLFormElement>('[data-task-create-form]')!;
        const titleInput = form.querySelector<HTMLInputElement>('input[name="title"]')!;
        const toolSelect = form.querySelector<HTMLSelectElement>('select[name="tool"]')!;
        titleInput.value = 'Cast sightline at 50 kpc';
        toolSelect.value = 'raycast';
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(
          calls.some((c) => c.url.endsWith('/api/ai/tasks') && c.method === 'POST'),
          false,
          'Tasks form must not create passive 15% /api/ai/tasks stub',
        );
        const execCall = calls.find((c) => c.url.endsWith('/api/ai/execute') && c.method === 'POST');
        assert.ok(execCall, 'Tasks form must dispatch POST /api/ai/execute');
        assert.equal(execCall.body?.tool, 'raycast');
        assert.equal(execCall.body?.task_title, 'Cast sightline at 50 kpc');
        assert.ok(modal.el.textContent?.includes('Progress 100%'));

        // 2. Confirmation-gated tool returns 409 -> renders [data-task-confirm-run] and completes on confirm
        const form2 = modal.el.querySelector<HTMLFormElement>('[data-task-create-form]')!;
        form2.querySelector<HTMLInputElement>('input[name="title"]')!.value = 'Survey census';
        form2.querySelector<HTMLSelectElement>('select[name="tool"]')!.value = 'survey_catalog';
        form2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 20));

        const confirmBtn = modal.el.querySelector<HTMLButtonElement>('[data-task-confirm-run]');
        assert.ok(confirmBtn, '409 requires_confirmation must show Confirm and Run button');
        confirmBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(
          calls.some(
            (c) =>
              c.url.endsWith('/api/ai/execute') &&
              c.body?.tool === 'survey_catalog' &&
              c.body?.confirmed === true,
          ),
        );

        // 3. Skills tab: builtin multi-tool skill is enabled and Run calls plan-and-run
        modal.setTab('skills');
        const runSkillBtn = modal.el.querySelector<HTMLButtonElement>('[data-run-skill="cgm-absorber-census"]')!;
        assert.equal(runSkillBtn.disabled, false, 'builtin skill tools must normalize through allowlist');
        runSkillBtn.click();
        await new Promise((r) => setTimeout(r, 20));

        const skillPlanCall = calls.find((c) => c.url.endsWith('/api/ai/agent/plan-and-run'));
        assert.ok(skillPlanCall, 'multi-tool skill Run must dispatch plan-and-run');
        assert.equal(skillPlanCall.body?.skill_id, 'cgm-absorber-census');
        assert.equal(skillPlanCall.body?.task_title, 'Skill: CGM Absorber Census');
      } finally {
        modal.destroy();
        (globalThis as Record<string, unknown>).FormData = prevFormData;
      }
    });
  });

  it('DOM/fetch: enforces Quick Tool allowlist, sends allowed_tools, cancels Automation & Quick Tool server-side, and blocks locked server env', async () => {
    await withDom(async ({ window, document }) => {
      const prevFormData = (globalThis as Record<string, unknown>).FormData;
      (globalThis as Record<string, unknown>).FormData = (window as unknown as { FormData: unknown }).FormData;
      const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
      let allowExport = false;
      let resolveAutoRun!: (res: Response) => void;
      let resolveExecRun!: (res: Response) => void;
      let taskSeq = 0;

      const fetchImpl: typeof fetch = (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const body =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined;
        calls.push({ url, method, body });

        if (url.endsWith('/api/ai/tasks') && method === 'POST') {
          taskSeq += 1;
          return Promise.resolve(
            new Response(JSON.stringify({ task: { id: `task-reg-${taskSeq}`, status: 'running' } }), { status: 201 }),
          );
        }
        if (url.endsWith('/api/ai/tasks') && method === 'GET') {
          return Promise.resolve(new Response(JSON.stringify({ tasks: [] }), { status: 200 }));
        }
        if (url.endsWith('/api/ai/artifacts') || url.endsWith('/api/ai/skills')) {
          return Promise.resolve(new Response(JSON.stringify({ artifacts: [], skills: [] }), { status: 200 }));
        }
        if (url.endsWith('/api/ai/tools')) {
          return Promise.resolve(
            new Response(JSON.stringify({ schema_version: '1', server: 'test', mcp_compatible: true, tools: [] }), { status: 200 }),
          );
        }
        if (url.endsWith('/api/ai/automations') && method === 'GET') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                automations: [
                  {
                    id: 'auto-1',
                    name: 'Snapshot Census',
                    trigger: 'manual_pipeline',
                    enabled: true,
                    require_confirmation: false,
                    description: 'Test auto',
                    steps: [{ kind: 'tool', target: 'tng_spectra_catalog' }],
                    updated_at_ms: 1,
                  },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        if (url.endsWith('/api/ai/providers/detect')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                source: 'env',
                server_env_allowed: false,
                env_keys: { anthropic: true, openai: true, gemini: true, openrouter: true, tng: true },
                local_clis: [],
                ollama: { reachable: false, models: [] },
              }),
              { status: 200 },
            ),
          );
        }
        if (url.endsWith('/api/orchestrator/dags') || url.endsWith('/api/cluster/status') || url.endsWith('/api/workers')) {
          return Promise.resolve(new Response(JSON.stringify({ dags: [], active_jobs: [], workers: [] }), { status: 200 }));
        }
        if (url.endsWith('/api/ai/automations/auto-1/run')) {
          return new Promise<Response>((resolve) => {
            resolveAutoRun = resolve;
          });
        }
        if (url.endsWith('/api/ai/execute')) {
          return new Promise<Response>((resolve) => {
            resolveExecRun = resolve;
          });
        }
        if (url.includes('/cancel') && method === 'POST') {
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }
        if (url.endsWith('/api/ai/proxy')) {
          return Promise.resolve(new Response(JSON.stringify({ content: 'ok', latency_ms: 5 }), { status: 200 }));
        }
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      };

      const prevProvider = settingsStore.get().aiProvider;
      const prevUseEnv = settingsStore.get().aiUseServerEnv;
      settingsStore.update({ aiProvider: 'anthropic', aiUseServerEnv: true });

      const modal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl,
        getToolAllowlist: () => ({ ...getDefaultAiToolAllowlist(), export: allowExport }),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open('tools');
        await new Promise((r) => setTimeout(r, 20));

        // 1. Locked server_env_allowed: false disables use_server_env and never sends use_server_env: true
        const envCheckbox = modal.el.querySelector<HTMLInputElement>('input[name="use_server_env"]')!;
        assert.equal(envCheckbox.checked, false);
        assert.equal(envCheckbox.disabled, true);
        const proxyForm = modal.el.querySelectorAll<HTMLFormElement>('form')[0];
        proxyForm.querySelector<HTMLInputElement>('input[name="api_key"]')!.value = 'sk-user';
        proxyForm.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!.value = 'Check O VI';
        proxyForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 15));
        const proxyCall = calls.find((c) => c.url.endsWith('/api/ai/proxy'));
        assert.ok(proxyCall);
        assert.equal(proxyCall.body?.use_server_env, undefined);

        // 2. Quick Tool runner blocks disallowed tool ('save_artifact' when export: false)
        const runner = modal.el.querySelector<HTMLFormElement>('[data-tool-runner]')!;
        const toolSel = runner.querySelector<HTMLSelectElement>('select[name="tool"]')!;
        toolSel.value = 'save_artifact';
        runner.querySelector<HTMLTextAreaElement>('textarea[name="arguments"]')!.value = '{"name":"x.md","content":"hi"}';
        runner.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(
          calls.some((c) => c.url.endsWith('/api/ai/execute')),
          false,
          'disallowed tool must be blocked before calling /api/ai/execute',
        );

        // 3. Allowed Quick Tool sends allowed_tools + task_id and Cancel sends /api/ai/tasks/{id}/cancel
        allowExport = true;
        toolSel.value = 'raycast';
        runner.querySelector<HTMLTextAreaElement>('textarea[name="arguments"]')!.value = '{"impact_kpc":50}';
        runner.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 15));

        const execReq = calls.find((c) => c.url.endsWith('/api/ai/execute'));
        assert.ok(execReq);
        assert.ok(Array.isArray(execReq.body?.allowed_tools));
        assert.ok((execReq.body?.allowed_tools as string[]).includes('raycast'));
        const execTaskId = String(execReq.body?.task_id);
        assert.ok(execTaskId.startsWith('task-reg-'));

        const execCancelBtn = modal.el.querySelector<HTMLButtonElement>('[data-exec-cancel-btn]')!;
        execCancelBtn.click();
        await new Promise((r) => setTimeout(r, 15));
        assert.ok(
          calls.some((c) => c.url.endsWith(`/api/ai/tasks/${execTaskId}/cancel`) && c.method === 'POST'),
          'Quick Tool Cancel must call POST /api/ai/tasks/{id}/cancel',
        );
        resolveExecRun(new Response(JSON.stringify({ ok: false }), { status: 499 }));

        // 4. Automation Run passes task_id and Cancel calls /api/ai/tasks/{id}/cancel
        modal.setTab('automations');
        modal.el.querySelector<HTMLButtonElement>('[data-run-auto="auto-1"]')!.click();
        await new Promise((r) => setTimeout(r, 15));

        const autoReq = calls.find((c) => c.url.endsWith('/api/ai/automations/auto-1/run'));
        assert.ok(autoReq);
        const autoTaskId = String(autoReq.body?.task_id);
        assert.ok(autoTaskId.startsWith('task-reg-'));

        modal.el.querySelector<HTMLButtonElement>('[data-cancel-auto="auto-1"]')!.click();
        await new Promise((r) => setTimeout(r, 15));
        assert.ok(
          calls.some((c) => c.url.endsWith(`/api/ai/tasks/${autoTaskId}/cancel`) && c.method === 'POST'),
          'Automation Cancel must call POST /api/ai/tasks/{id}/cancel',
        );
        resolveAutoRun(new Response(JSON.stringify({ ok: false }), { status: 499 }));

        // Pure helper sanity assertions
        assert.equal(resolveExecutableToolForTask('tng_spectra')?.tool, 'tng_spectra_catalog');
        assert.equal(resolveExecutableToolForTask('slurm'), null);
        assert.ok(buildAllowedExecuteToolsList({ ...getDefaultAiToolAllowlist(), export: false }).includes('raycast'));
        assert.equal(buildAllowedExecuteToolsList({ ...getDefaultAiToolAllowlist(), export: false }).includes('save_artifact'), false);
      } finally {
        modal.destroy();
        settingsStore.update({ aiProvider: prevProvider, aiUseServerEnv: prevUseEnv });
        (globalThis as Record<string, unknown>).FormData = prevFormData;
      }
    });
  });
});
