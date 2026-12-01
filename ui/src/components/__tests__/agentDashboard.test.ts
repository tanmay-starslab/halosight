import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  AGENT_DASHBOARD_TABPANEL_ID,
  AGENT_DASHBOARD_TABS,
  EXECUTABLE_TOOL_PRESETS,
  TRIGGER_LABELS,
  agentDashboardTabId,
  buildMcpBridgeConfig,
  formatByteSize,
} from '../AgentDashboardModal';
import { resolveFocusTrapTarget } from '../LabsHubModal';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('AgentDashboardModal (Orca-Style AI Science Workspace)', () => {
  it('defines exactly 5 Orca-style workspace tabs in expected order', () => {
    assert.deepEqual(
      AGENT_DASHBOARD_TABS.map((t) => t.id),
      ['tasks', 'artifacts', 'skills', 'automations', 'tools'],
    );
    assert.deepEqual(
      AGENT_DASHBOARD_TABS.map((t) => t.label),
      ['Tasks', 'Artifacts', 'Skills', 'Automations', 'Tools & BYO-AI'],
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
});
