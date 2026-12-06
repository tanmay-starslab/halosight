import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { AgentDashboardModal } from '../AgentDashboardModal';
import { FloatingWindowManager } from '../FloatingWindowManager';

function makeMockFetch(): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ ok: true, templates: [], dags: [], tasks: [], workers: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch;
}

describe('AgentDashboardModal floating window lifecycle integration', () => {
  it('closes AgentDashboardModal when floating AstroOrcaPanel or TerminalWorkbenchPanel and preserves terminal DOM across tab switches', async () => {
    await withDom(async ({ document }) => {
      const mgr = new FloatingWindowManager({
        broadcastChannelFactory: () => null,
        getViewport: () => ({ width: 1280, height: 800, topInset: 48, bottomInset: 56, sideInset: 12 }),
        syncStore: false,
      });

      const modal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: makeMockFetch(),
        floatingWindowManager: mgr,
      });
      document.body.appendChild(modal.el);

      try {
        // 1. Float AstroOrcaPanel from open AgentDashboardModal -> modal closes so floating window is visible
        modal.open('orchestrator');
        assert.equal(modal.isOpen(), true);
        const orcaHandle = modal.getOrcaPanel().floatStudio();
        assert.ok(orcaHandle);
        assert.equal(modal.isOpen(), false, 'AgentDashboardModal must close when floating DAG Studio');
        assert.equal(modal.el.classList.contains('open'), false);
        assert.equal(mgr.listWindows().length, 1);
        orcaHandle.close();

        // 2. Float TerminalWorkbenchPanel from open AgentDashboardModal -> modal closes and terminal moves into floating window
        modal.open('terminal');
        assert.equal(modal.isOpen(), true);
        const terminalPanel = modal.getTerminalPanel()!;
        assert.ok(terminalPanel);
        assert.equal(terminalPanel.toggleFloatWindow(), true);
        assert.equal(modal.isOpen(), false, 'AgentDashboardModal must close when floating Terminal Workbench');
        assert.equal(terminalPanel.isFloated(), true);

        const floatTermWin = mgr.getWindow('terminal-workbench');
        assert.ok(floatTermWin);
        const termWinEl = document.querySelector('[data-floating-window-id="terminal-workbench"]')!;
        assert.ok(termWinEl.contains(terminalPanel.el), 'terminal panel element must be inside floating window');

        // 3. Re-open AgentDashboardModal, switch tabs (wiping bodyEl.innerHTML and anchor comment), then switch back to terminal
        modal.open('tasks');
        assert.equal(modal.isOpen(), true);
        modal.setTab('terminal');
        assert.ok(
          termWinEl.contains(terminalPanel.el),
          'switching back to terminal tab must NOT steal floated terminalPanel.el out of floating window',
        );
        const placeholder = modal.el.querySelector('[data-terminal-floated-placeholder]');
        assert.ok(placeholder, 'terminal tab must render floated placeholder while terminal is floated');

        // 4. Dock terminal back while modal is open on terminal tab -> cleanly restores into modal bodyEl
        const dockHereBtn = modal.el.querySelector<HTMLButtonElement>('[data-terminal-dock-here]')!;
        dockHereBtn.click();
        assert.equal(terminalPanel.isFloated(), false);
        assert.equal(mgr.getWindow('terminal-workbench'), null);
        assert.ok(modal.el.contains(terminalPanel.el), 'terminalPanel.el must be restored into AgentDashboardModal body');
        assert.equal(modal.el.querySelector('[data-terminal-floated-placeholder]'), null);

        // 5. Float again, switch to tasks tab (destroying anchor), dock from floating window, then switch to terminal tab
        assert.equal(terminalPanel.toggleFloatWindow(), true);
        modal.open('tasks');
        assert.equal(mgr.dockWindow('terminal-workbench'), true);
        assert.equal(terminalPanel.isFloated(), false);
        modal.setTab('terminal');
        assert.ok(
          modal.el.contains(terminalPanel.el),
          'terminalPanel.el must mount cleanly even after anchorNode was cleared by tab switch',
        );
      } finally {
        modal.destroy();
        mgr.dispose();
      }
    });
  });

  it('pauses terminal polling on close when docked, preserves floated AstroOrcaPanel requests on close, and preserves WorkerSupervisorPanel DOM across refreshAll', async () => {
    await withDom(async ({ document }) => {
      const mgr = new FloatingWindowManager({
        broadcastChannelFactory: () => null,
        getViewport: () => ({ width: 1280, height: 800, topInset: 48, bottomInset: 56, sideInset: 12 }),
        syncStore: false,
      });

      let workerFetches = 0;
      let templatesAbortSignal: AbortSignal | undefined;
      let resolveTemplates!: (res: Response) => void;
      let holdTemplates = false;

      const fetchImpl: typeof fetch = (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/workers')) {
          workerFetches += 1;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                workers: [
                  {
                    id: 'w-1',
                    name: 'voigt-01',
                    role: 'analyst',
                    kind: 'python_science',
                    workdir: '/tmp/w1',
                    status: 'running',
                    heartbeat_ms: 1,
                    heartbeat_age_ms: 500,
                    created_at_ms: 1,
                    command_preview: 'python3 -m platform',
                    stdout_tail: ['ready'],
                    artifacts: [],
                    messages: [],
                  },
                ],
                total: 1,
                running: 1,
                stalled: 0,
                idle: 0,
                completed: 0,
                failed: 0,
                killed: 0,
                stall_threshold_ms: 30000,
              }),
              { status: 200 },
            ),
          );
        }
        if (url.endsWith('/api/orchestrator/templates') && holdTemplates) {
          templatesAbortSignal = init?.signal ?? undefined;
          return new Promise<Response>((resolve) => {
            resolveTemplates = resolve;
          });
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              templates: [],
              dags: [],
              tasks: [],
              artifacts: [],
              skills: [],
              automations: [],
              tools: [],
              active_jobs: [],
              sessions: [],
            }),
            { status: 200 },
          ),
        );
      };

      const modal = new AgentDashboardModal({
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl,
        floatingWindowManager: mgr,
      });
      document.body.appendChild(modal.el);

      try {
        // 1. Closing modal while terminal tab is active & docked calls pausePolling()
        modal.open('terminal');
        const terminalPanel = modal.getTerminalPanel()!;
        let pauseCalls = 0;
        const origPause = terminalPanel.pausePolling.bind(terminalPanel);
        terminalPanel.pausePolling = () => {
          pauseCalls += 1;
          origPause();
        };
        modal.close();
        assert.equal(pauseCalls, 1, 'modal.close() must pause terminal polling when docked');

        // 2. Floated AstroOrcaPanel in-flight request is NOT aborted when modal opens & closes
        modal.open('orchestrator');
        const orca = modal.getOrcaPanel();
        const orcaHandle = orca.floatStudio();
        assert.ok(orcaHandle);
        holdTemplates = true;
        const refreshPromise = orca.refresh();
        modal.open('tasks');
        modal.close();
        assert.equal(
          templatesAbortSignal?.aborted,
          false,
          'modal.close() must NOT abort in-flight requests of a floated AstroOrcaPanel',
        );
        holdTemplates = false;
        resolveTemplates(new Response(JSON.stringify({ templates: [] }), { status: 200 }));
        await refreshPromise;
        orcaHandle.close();

        // 3. open('workers') + refreshAll() preserves mounted WorkerSupervisorPanel DOM & input value
        workerFetches = 0;
        modal.open('workers');
        await new Promise((r) => setTimeout(r, 20));
        const msgInput = modal.el.querySelector<HTMLInputElement>('[data-worker-message-input]')!;
        assert.ok(msgInput, 'WorkerSupervisorPanel message input must be mounted');
        msgInput.value = 'keep this draft';
        msgInput.dispatchEvent(new Event('input', { bubbles: true }));
        await modal.refreshAll();
        const msgInputAfter = modal.el.querySelector<HTMLInputElement>('[data-worker-message-input]')!;
        assert.equal(
          msgInputAfter,
          msgInput,
          'refreshAll() must preserve the mounted WorkerSupervisorPanel DOM node',
        );
        assert.equal(msgInputAfter.value, 'keep this draft');
        assert.equal(
          workerFetches,
          1,
          'open(workers) + refreshAll() must not trigger duplicate /api/workers mount fetches',
        );
      } finally {
        modal.destroy();
        mgr.dispose();
      }
    });
  });
});
