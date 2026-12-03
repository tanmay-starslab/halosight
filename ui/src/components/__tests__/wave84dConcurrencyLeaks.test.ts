import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { createAuthenticatedFetchEventSource } from '../TerminalWorkbenchPanel';

const COMPONENTS_DIR = resolve(process.cwd(), 'src/components');

function readComponent(fileName: string): string {
  return readFileSync(resolve(COMPONENTS_DIR, fileName), 'utf8');
}

describe('Wave 84D: Concurrency, SSE/WebSocket, AbortController & Timer Leak Fixes (Audit 58A)', () => {
  it('A58A-03: createAuthenticatedFetchEventSource.close() cancels active reader, releases lock, and clears listeners', async () => {
    let cancelCalled = false;
    let releaseLockCalled = false;
    let resolveRead!: (val: { done: boolean; value?: Uint8Array }) => void;
    const pendingRead = new Promise<{ done: boolean; value?: Uint8Array }>((res) => {
      resolveRead = res;
    });

    const mockReader = {
      read: () => pendingRead,
      cancel: async () => {
        cancelCalled = true;
        resolveRead({ done: true });
      },
      releaseLock: () => {
        releaseLockCalled = true;
      },
    };

    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      assert.ok(init?.signal instanceof AbortSignal, 'fetch must receive AbortSignal');
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => mockReader,
        },
      } as unknown as Response;
    }) as typeof fetch;

    const es = createAuthenticatedFetchEventSource('http://127.0.0.1:8790/api/terminal/sessions/s1/stream', mockFetch, 'http://127.0.0.1:8790');
    let receivedCount = 0;
    es.addEventListener('chunk', () => {
      receivedCount += 1;
    });
    es.addEventListener('error', () => {
      receivedCount += 1;
    });

    // Allow deferred microtask + fetch resolution to enter the read loop.
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(es.readyState, 1, 'stream should be OPEN before close()');

    es.close();
    assert.equal(es.readyState, 2, 'stream should be CLOSED after close()');
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(cancelCalled, true, 'close() must cancel the active ReadableStreamDefaultReader');
    assert.equal(releaseLockCalled, true, 'read loop finally block must release reader lock');
    assert.equal(receivedCount, 0, 'closed stream must not emit post-close events');
  });

  it('A58A-02: TerminalWorkbenchPanel removes dead SSE streams on error and replaces readyState===2 entries on reconnect', () => {
    const src = readComponent('TerminalWorkbenchPanel.ts');
    assert.match(
      src,
      /if\s*\(existing\.readyState\s*===\s*2\)\s*\{\s*this\.disconnectSessionStream\(sessionId\);/,
      'connectSessionStream must replace closed (readyState === 2) stream entries',
    );
    assert.match(
      src,
      /es\.addEventListener\('error',\s*\(\)\s*=>\s*\{\s*this\.disconnectSessionStream\(sessionId\);\s*this\.syncPolling\(\);\s*\}\);/,
      'SSE error listener must disconnect and delete dead stream from this.streams',
    );
  });

  it('A58A-06 & A58A-07: science/export modals and drawers wire AbortController and abort on close/destroy', () => {
    const components = [
      'BayesianAbsorberModal.ts',
      'NotebookConsoleDrawer.ts',
      'TerminalDrawer.ts',
      'AdaptiveLodModal.ts',
      'CamelsSuiteModal.ts',
      'DspsToolkitModal.ts',
      'DustPolarizationModal.ts',
      'ExportModal.ts',
      'FrbTomographyModal.ts',
      'GalacticDynamicsModal.ts',
      'HaloxToolkitModal.ts',
      'LensingPhaseSpaceModal.ts',
      'MsaexpToolkitModal.ts',
      'ShocksCavitiesModal.ts',
    ];

    for (const file of components) {
      const src = readComponent(file);
      assert.match(src, /new AbortController\(\)/, `${file} must instantiate AbortController`);
      assert.match(src, /signal:\s*controller\.signal/, `${file} must pass AbortSignal to fetch()`);
      assert.match(src, /private destroyed\s*=\s*false/, `${file} must track destroyed lifecycle state`);
      assert.match(src, /abortPending(Requests|Exports)\(\)/, `${file} must expose an abortPending helper called on close/destroy`);
      assert.match(src, /destroy\(\):\s*void/, `${file} must implement destroy()`);
    }
  });

  it('A58A-08: store and workflowEngine subscriptions are captured and unsubscribed on destroy()', () => {
    const wfModal = readComponent('WorkflowWorkbenchModal.ts');
    assert.match(wfModal, /this\.unsubWorkflow\s*=\s*workflowEngine\.subscribe\(/);
    assert.match(wfModal, /this\.unsubWorkflow\?\.\(\);/);

    const wfStepper = readComponent('WorkflowStepper.ts');
    assert.match(wfStepper, /this\.unsubWorkflow\s*=\s*workflowEngine\.subscribe\(/);
    assert.match(wfStepper, /destroy\(\):\s*void[\s\S]*?this\.unsubWorkflow\?\.\(\);/);

    const popout = readComponent('ToolkitPopoutView.ts');
    assert.match(popout, /this\.unsubscribers\.push\(/);
    assert.match(popout, /destroy\(\):\s*void[\s\S]*?for\s*\(const unsub of this\.unsubscribers\)/);
  });

  it('A58A-09: modals/drawers allocating ModalFocusTrap and global keydown listeners implement destroy()', () => {
    for (const file of [
      'UpstreamRtWorkbenchModal.ts',
      'YtWorkbenchModal.ts',
      'AskChatDrawer.ts',
      'NotebookConsoleDrawer.ts',
    ]) {
      const src = readComponent(file);
      assert.match(
        src,
        /(?:public\s+)?destroy\(\):\s*void[\s\S]*?focusTrap\?\.destroy\(\)/,
        `${file} must destroy focusTrap inside destroy()`,
      );
    }
  });

  it('A58A-10: IonZoomModal clears COG fetch timeout inside finally block', () => {
    const src = readComponent('IonZoomModal.ts');
    assert.match(
      src,
      /finally\s*\{\s*if\s*\(timer !== undefined\)\s*\{\s*window\.clearTimeout\(timer\);\s*\}/,
      'IonZoomModal COG loader must clearTimeout(timer) inside finally so rejected fetches never leak timers',
    );
  });
});
