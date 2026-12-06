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
});
