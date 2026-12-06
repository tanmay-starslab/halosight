import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AskChatDrawer,
  appendMarkdownParagraph,
  safeSerializeToolResult,
  splitMarkdownBlocks,
} from '../AskChatDrawer';
import { withDom } from '../../test/domHarness';
import {
  AgentDashboardModal,
  computeGoalRunnerReadiness,
} from '../AgentDashboardModal';

const UI_SRC = resolve(process.cwd(), 'src');
function readSrc(rel: string): string {
  return readFileSync(resolve(UI_SRC, rel), 'utf8');
}

describe('w65 AI Chat, Agentic Loop & Streaming Safety/UX fixes', () => {
  it('safeSerializeToolResult handles circular references and BigInt without throwing', () => {
    const obj: Record<string, unknown> = { ok: true, count: BigInt(42) };
    obj.self = obj;
    const json = safeSerializeToolResult(obj);
    const parsed = JSON.parse(json) as { ok: boolean; count: string; self: string };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.count, '42');
    assert.equal(parsed.self, '[Circular]');
  });

  it('splitMarkdownBlocks preserves fenced code blocks containing blank lines', () => {
    const md = [
      'Intro paragraph.',
      '',
      '```python',
      'def fit():',
      '    x = 1',
      '',
      '    return x',
      '```',
      '',
      'Outro paragraph.',
    ].join('\n');
    const blocks = splitMarkdownBlocks(md);
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0], 'Intro paragraph.');
    assert.ok(blocks[1].startsWith('```python\n') && blocks[1].endsWith('\n```'));
    assert.ok(blocks[1].includes('x = 1\n\n    return x'));
    assert.equal(blocks[2], 'Outro paragraph.');
  });

  it('AskChatDrawer renders fenced code blocks into escaped <pre><code> elements in real DOM without HTML injection', async () => {
    await withDom(({ document }) => {
      const container = document.createElement('div');
      appendMarkdownParagraph(
        container,
        '```python\nconst x = "<img src=x onerror=alert(1)>";\n```',
      );
      const pre = container.querySelector('pre');
      const code = container.querySelector('code.ask-msg-code-block');
      assert.ok(pre && code, 'Must create <pre><code class="ask-msg-code-block">');
      assert.equal(container.querySelectorAll('img').length, 0, 'Must escape raw HTML inside fenced code');
      assert.equal(code.textContent, 'const x = "<img src=x onerror=alert(1)>";');
    });
  });

  it('AskChatDrawer aborts active turn controller and clears busy state on close() in real DOM', async () => {
    await withDom(async ({ document }) => {
      let aborted = false;
      const drawer = new AskChatDrawer({
        getContext: () => ({
          scale: 'CGM',
          galaxyName: 'Subhalo 488530',
          suite: 'TNG50-1',
          redshift: 0,
          bKpc: 69,
          activeTab: 'spectra',
          topIons: [{ name: 'OVI', logN: 14.3 }],
        }),
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: ((url: string, init?: RequestInit) => {
          if (String(url).includes('/api/chat/status')) {
            return Promise.resolve(
              new Response(JSON.stringify({ enabled: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new DOMException('Aborted', 'AbortError'));
            });
          });
        }) as typeof fetch,
      });
      document.body.appendChild(drawer.el);
      try {
        drawer.open();
        await new Promise((r) => setTimeout(r, 20));
        const input = drawer.el.querySelector<HTMLTextAreaElement>('[data-ask-input]');
        const form = drawer.el.querySelector<HTMLFormElement>('form');
        assert.ok(input && form);
        input.value = 'Check O VI';
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 20));
        drawer.close();
        assert.equal(drawer.isOpen(), false);
        assert.equal(aborted, true);
      } finally {
        drawer.destroy();
      }
    });
  });

  it('AskChatDrawer surfaces explicit notices on remote errors and missing key', () => {
    const src = readSrc('components/AskChatDrawer.ts');
    assert.ok(
      src.includes("outcome.kind === 'error'") &&
        src.includes('this.remoteAvailable = false;') &&
        src.includes('Answered with Local Physics below.'),
      'AskChatDrawer must surface error notices and clear remoteAvailable on failure',
    );
    assert.ok(
      src.includes('Local Physics mode active (no server ANTHROPIC_API_KEY detected)'),
      'AskChatDrawer must guide users when no server ANTHROPIC_API_KEY is configured',
    );
  });

  it('computeGoalRunnerReadiness accurately reports Live LLM, missing server key, and Offline Planner', () => {
    assert.equal(
      computeGoalRunnerReadiness({
        provider: 'ollama',
        formApiKey: '',
        sessionApiKey: '',
        settingsProvider: 'ollama',
        useServerEnv: false,
        detectedProviders: null,
      }).mode,
      'live_llm',
    );

    assert.equal(
      computeGoalRunnerReadiness({
        provider: 'anthropic',
        formApiKey: '',
        sessionApiKey: '',
        settingsProvider: 'anthropic',
        useServerEnv: false,
        detectedProviders: null,
      }).mode,
      'offline_planner',
    );

    assert.equal(
      computeGoalRunnerReadiness({
        provider: 'anthropic',
        formApiKey: '',
        sessionApiKey: '',
        settingsProvider: 'anthropic',
        useServerEnv: true,
        detectedProviders: {
          source: 'env',
          ollama: { reachable: false, models: [] },
          env_keys: { anthropic: false, openai: false, gemini: false, openrouter: false, tng: false },
          local_clis: [],
        },
      }).mode,
      'missing_server_key',
    );

    assert.equal(
      computeGoalRunnerReadiness({
        provider: 'anthropic',
        formApiKey: '',
        sessionApiKey: '',
        settingsProvider: 'anthropic',
        useServerEnv: true,
        detectedProviders: {
          source: 'env',
          ollama: { reachable: false, models: [] },
          env_keys: { anthropic: true, openai: false, gemini: false, openrouter: false, tng: false },
          local_clis: [],
        },
      }).mode,
      'live_llm',
    );
  });

  it('AgentDashboardModal does not interpolate sessionApiKey into HTML value attribute and aborts active requests on close/destroy', () => {
    const src = readSrc('components/AgentDashboardModal.ts');
    assert.ok(
      !src.includes('value="${escapeHtml(this.sessionApiKey)}"'),
      'sessionApiKey must not be interpolated into HTML value attribute',
    );
    assert.ok(
      src.includes('apiKeyInput.value = this.sessionApiKey;'),
      'sessionApiKey must be assigned via DOM .value property',
    );
    assert.ok(
      src.includes('data-agent-mode-readiness='),
      'Goal Runner must display mode readiness before submission',
    );
    assert.ok(
      src.includes('abortActiveRequests()') &&
        src.includes('AGENT_RUN_TIMEOUT_MS') &&
        src.includes('PROXY_TIMEOUT_MS') &&
        src.includes('TOOL_EXEC_TIMEOUT_MS') &&
        src.includes('AUTOMATION_RUN_TIMEOUT_MS'),
      'AgentDashboardModal must enforce AbortControllers and timeouts across long-running requests',
    );
  });

  it('AgentDashboardModal.destroy() aborts in-flight proxy/agent/tool/automation requests and suppresses finally DOM updates', async () => {
    const modal = Object.create(AgentDashboardModal.prototype) as Record<string, unknown>;
    let renderCalls = 0;
    let bannerCalls = 0;
    let capturedSignal: AbortSignal | undefined;

    modal.destroyed = false;
    modal.openState = true;
    modal.apiBase = '';
    modal.provider = 'ollama';
    modal.model = 'llama3';
    modal.endpointUrl = '';
    modal.sessionApiKey = '';
    modal.useServerEnv = false;
    modal.proxyPrompt = 'Summarize O VI';
    modal.proxyBusy = false;
    modal.errorBanner = '';
    modal.proxyReply = '';
    modal.proxyLatencyMs = null;
    modal.proxyAbortCtrl = null;
    modal.refreshAbortCtrl = null;
    modal.agentAbortCtrl = null;
    modal.automationAbortCtrl = null;
    modal.execAbortCtrl = null;
    modal.refreshSeq = 0;
    modal.unsubSettings = null;
    modal.el = { remove() {} };
    modal.updateStatusBanner = () => {
      bannerCalls += 1;
    };
    modal.renderBody = () => {
      renderCalls += 1;
    };
    modal.fetchImpl = (_input: unknown, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => reject(new Error('Aborted')));
      });
    };

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      removeEventListener: () => {},
    };
    try {
      const pending = (modal as unknown as { sendProxyPrompt(): Promise<void> }).sendProxyPrompt();
      assert.equal(renderCalls, 1);
      assert.equal(bannerCalls, 1);
      assert.ok(capturedSignal, 'sendProxyPrompt must pass an AbortSignal');
      assert.equal(capturedSignal!.aborted, false);

      (modal as unknown as { destroy(): void }).destroy();
      assert.equal(capturedSignal!.aborted, true, 'destroy() must abort in-flight proxy fetch');

      await pending;
      assert.equal(renderCalls, 1, 'finally block must not call renderBody() after destroy()');
      assert.equal(bannerCalls, 1, 'finally block must not call updateStatusBanner() after destroy()');
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('AgentDashboardModal pre-creates a server task for Goal Runner and calls /api/ai/tasks/{id}/cancel on cancel/abort', async () => {
    const modal = Object.create(AgentDashboardModal.prototype) as Record<string, unknown>;
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    let planRunSignal: AbortSignal | undefined;

    modal.destroyed = false;
    modal.openState = true;
    modal.apiBase = '';
    modal.agentGoal = 'Inspect O VI absorption';
    modal.agentPolicy = 'full_auto';
    modal.agentMaxSteps = 3;
    modal.toolAllowlist = [];
    modal.provider = 'ollama';
    modal.model = 'llama3';
    modal.endpointUrl = '';
    modal.sessionApiKey = '';
    modal.useServerEnv = false;
    modal.agentBusy = false;
    modal.agentError = '';
    modal.agentAbortCtrl = null;
    modal.activeAgentTaskId = null;
    modal.refreshAbortCtrl = null;
    modal.automationAbortCtrl = null;
    modal.proxyAbortCtrl = null;
    modal.execAbortCtrl = null;
    modal.refreshSeq = 0;
    modal.unsubSettings = null;
    modal.el = { remove() {} };
    modal.renderBody = () => {};
    modal.refreshAll = async () => {};
    modal.fetchImpl = (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, body });
      if (url.endsWith('/api/ai/tasks') && method === 'POST') {
        return Promise.resolve(
          new Response(JSON.stringify({ task: { id: 'task-cancel-42', status: 'running' } }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.endsWith('/api/ai/agent/plan-and-run')) {
        planRunSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          planRunSignal?.addEventListener('abort', () => reject(new Error('Aborted')));
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    };

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      removeEventListener: () => {},
    };
    try {
      const pending = (
        modal as unknown as { runAutonomousGoal(confirmed: boolean): Promise<void> }
      ).runAutonomousGoal(false);

      // Yield microtasks so POST /api/ai/tasks resolves and plan-and-run starts.
      await new Promise((r) => setTimeout(r, 10));

      assert.ok(planRunSignal, 'plan-and-run must be invoked with an AbortSignal');
      const planCall = calls.find((c) => c.url.endsWith('/api/ai/agent/plan-and-run'));
      assert.ok(planCall?.body?.includes('task-cancel-42'), 'plan-and-run must pass pre-created task_id');

      (modal as unknown as { cancelActiveAgentTask(): void }).cancelActiveAgentTask();
      (modal.agentAbortCtrl as AbortController | null)?.abort();
      await pending;

      assert.ok(
        calls.some((c) => c.url.endsWith('/api/ai/tasks/task-cancel-42/cancel') && c.method === 'POST'),
        'cancelling an active agent run must invoke POST /api/ai/tasks/{id}/cancel',
      );
      assert.equal(modal.agentBusy, false);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('AskChatDrawer only clears busy state in finally when activeTurnController matches current turn', () => {
    const src = readSrc('components/AskChatDrawer.ts');
    assert.ok(
      src.includes('if (this.activeTurnController === turnController) {\n        this.activeTurnController = null;\n        this.setBusy(false);\n      }'),
      'AskChatDrawer finally block must guard setBusy(false) with activeTurnController === turnController',
    );
  });

  it('splitMarkdownBlocks does not treat inline triple backticks as an unclosed code fence', () => {
    const md = 'Use ```inline``` here.\n\nNext paragraph.';
    const blocks = splitMarkdownBlocks(md);
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0], 'Use ```inline``` here.');
    assert.equal(blocks[1], 'Next paragraph.');
  });
});
