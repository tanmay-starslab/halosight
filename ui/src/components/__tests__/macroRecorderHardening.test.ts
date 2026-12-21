import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  macroStore,
  MAX_MACRO_BUNDLE_BYTES,
  MAX_MACRO_PARAMS,
  MacroStore,
} from '../../state/macroStore';
import { withDom } from '../../test/domHarness';
import { MacroRecorderModal } from '../MacroRecorderModal';

interface TrackedHandles {
  listeners: Set<string>;
  intervals: Set<unknown>;
  timeouts: Set<unknown>;
}

function instrumentDomAndTimers(win: Window & typeof globalThis): TrackedHandles {
  const tracked: TrackedHandles = {
    listeners: new Set(),
    intervals: new Set(),
    timeouts: new Set(),
  };
  const fnIds = new Map<unknown, number>();
  const getId = (fn: unknown): number => {
    if (!fnIds.has(fn)) fnIds.set(fn, fnIds.size + 1);
    return fnIds.get(fn)!;
  };
  const makeKey = (tag: string, type: string, fn: unknown, opt: unknown): string => {
    const capture =
      typeof opt === 'boolean'
        ? opt
        : Boolean((opt as { capture?: boolean } | undefined)?.capture);
    return `${tag}:${type}:${capture}:#${getId(fn)}`;
  };

  for (const target of [win, win.document] as unknown as EventTarget[]) {
    const tag = target === (win as unknown as EventTarget) ? 'window' : 'document';
    const origAdd = target.addEventListener.bind(target);
    const origRemove = target.removeEventListener.bind(target);
    target.addEventListener = ((type: string, fn: EventListener, opt?: unknown) => {
      tracked.listeners.add(makeKey(tag, type, fn, opt));
      return origAdd(type, fn, opt as boolean);
    }) as typeof target.addEventListener;
    target.removeEventListener = ((type: string, fn: EventListener, opt?: unknown) => {
      tracked.listeners.delete(makeKey(tag, type, fn, opt));
      return origRemove(type, fn, opt as boolean);
    }) as typeof target.removeEventListener;
  }

  const g = globalThis as unknown as Record<string, (...args: unknown[]) => unknown>;
  const origSetTimeout = g.setTimeout;
  const origClearTimeout = g.clearTimeout;
  const origSetInterval = g.setInterval;
  const origClearInterval = g.clearInterval;

  g.setTimeout = (fn: unknown, ms?: unknown, ...rest: unknown[]) => {
    const id = origSetTimeout(
      () => {
        tracked.timeouts.delete(id);
        (fn as () => void)();
      },
      ms,
      ...rest,
    );
    if (typeof ms === 'number' && ms >= 50) {
      tracked.timeouts.add(id);
    }
    return id;
  };
  g.clearTimeout = (id: unknown) => {
    tracked.timeouts.delete(id);
    return origClearTimeout(id);
  };
  g.setInterval = (...args: unknown[]) => {
    const id = origSetInterval(...args);
    tracked.intervals.add(id);
    return id;
  };
  g.clearInterval = (id: unknown) => {
    tracked.intervals.delete(id);
    return origClearInterval(id);
  };

  return tracked;
}

function stubCompileFetch(): () => void {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.includes('validate')
      ? {
          valid: true,
          integrity_verified: true,
          computed_sha256: 'abc123def4567890',
          total_step_count: 1,
          enabled_step_count: 1,
          lifted_params: [],
          referenced_labs: ['CGM'],
          warnings: [],
          errors: [],
        }
      : url.includes('compile-python')
        ? {
            filename: 'macro.py',
            python_script: 'print("ok")',
            sha256_fingerprint: 'abc123def4567890',
            lifted_params: [],
            referenced_labs: ['CGM'],
            line_count: 1,
          }
        : url.includes('compile-ipynb')
          ? {
              filename: 'macro.ipynb',
              nbformat: 4,
              nbformat_minor: 5,
              ipynb_json: '{}',
              sha256_fingerprint: 'abc123def4567890',
              cell_count: 1,
              cells: [
                {
                  id: 'cell-1',
                  cell_type: 'code',
                  title: 'Step 1',
                  source_text: 'print("ok")',
                },
              ],
              lifted_params: [],
              referenced_labs: ['CGM'],
            }
          : {
              sweep_param: 'subhalo_id',
              target_count: 1,
              output_csv: 'out.csv',
              python_filename: 'batch.py',
              ipynb_filename: 'batch.ipynb',
              python_script: 'print("batch")',
              ipynb_json: '{}',
              cells: [],
              sha256_fingerprint: 'abc123def4567890',
            };
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as unknown as Response;
  }) as typeof fetch;
  return () => {
    globalThis.fetch = prevFetch;
  };
}

function attachMockFileList(input: HTMLInputElement, file: Partial<File>): void {
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: {
      length: 1,
      0: file,
      item: (i: number) => (i === 0 ? file : null),
    },
  });
}

afterEach(() => {
  macroStore.stop();
  macroStore.clear();
});

describe('MacroRecorderModal & MacroStore behavioral hardening (HappyDOM)', () => {
  it('surfaces honest warnings and step markers when replay hits stale selectors or missing targets', async () => {
    await withDom(async ({ document }) => {
      const restoreFetch = stubCompileFetch();
      const notifications: Array<{ msg: string; sub?: string }> = [];
      macroStore.clear();
      macroStore.recordStep(
        'Set Camera',
        { type: 'set_camera', preset: 'edge-on' },
        { force: true },
      );
      macroStore.recordStep(
        'Cast Stale Sightline',
        {
          type: 'cast_sightline',
          object_id: 'stale-object-404',
          impact_kpc: 45,
          azimuth_deg: 0,
          inclination_deg: 60,
          ion: 'OVI',
          resolving_power: 18000,
          snr: 25,
        },
        { force: true },
      );

      const modal = new MacroRecorderModal({
        stepDelayMs: 0,
        stepTimeoutMs: 500,
        onReplayStep: async (step) => {
          if (step.kind.type === 'cast_sightline') {
            return { applied: false, detail: 'Object "stale-object-404" not found' };
          }
          return { applied: true };
        },
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
      });

      try {
        document.body.appendChild(modal.el);
        modal.open();

        const replayBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="replay"]')!;
        replayBtn.click();
        await new Promise((r) => setTimeout(r, 30));

        const status = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.match(
          status,
          /Replayed 1\/2 steps \(1 skipped: Cast Stale Sightline: Object "stale-object-404" not found\)/,
        );
        assert.equal(notifications.at(-1)?.msg, 'Pipeline replay completed with warnings');
        assert.match(notifications.at(-1)?.sub ?? '', /stale-object-404/);

        const warnedItems = modal.el.querySelectorAll('.mrm-step-item.warning');
        assert.equal(warnedItems.length, 1);
        const warningText = warnedItems[0].querySelector('.mrm-step-warning')?.textContent ?? '';
        assert.equal(warningText, 'Object "stale-object-404" not found');
        assert.equal(replayBtn.textContent, 'Replay Pipeline');
      } finally {
        modal.destroy();
        restoreFetch();
      }
    });
  });

  it('reports replay failure honestly when every step is skipped or when a step throws', async () => {
    await withDom(async ({ document }) => {
      const restoreFetch = stubCompileFetch();
      const notifications: Array<{ msg: string; sub?: string }> = [];
      macroStore.clear();
      macroStore.recordStep(
        'Load Missing Halo',
        { type: 'load_snapshot', object_id: 'missing-halo' },
        { force: true },
      );

      const modal = new MacroRecorderModal({
        stepDelayMs: 0,
        stepTimeoutMs: 500,
        onReplayStep: async () => ({ applied: false, detail: 'Selector [data-halo="missing-halo"] not found' }),
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
      });

      try {
        document.body.appendChild(modal.el);
        modal.open();
        modal.el.querySelector<HTMLButtonElement>('[data-action="replay"]')!.click();
        await new Promise((r) => setTimeout(r, 30));

        const status = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.match(status, /Pipeline replay failed: 0\/1 applied/);
        assert.match(status, /Selector \[data-halo="missing-halo"\] not found/);
        assert.equal(notifications.at(-1)?.msg, 'Pipeline replay failed');

        // Also test synchronous/async throw resilience
        const modalThrow = new MacroRecorderModal({
          stepDelayMs: 0,
          stepTimeoutMs: 500,
          onReplayStep: async () => {
            throw new Error('Stale DOM target #voigt-panel missing');
          },
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        try {
          document.body.appendChild(modalThrow.el);
          modalThrow.open();
          modalThrow.el.querySelector<HTMLButtonElement>('[data-action="replay"]')!.click();
          await new Promise((r) => setTimeout(r, 30));

          const throwStatus = modalThrow.el.querySelector('[data-slot="status"]')?.textContent ?? '';
          assert.match(throwStatus, /Pipeline replay failed: Stale DOM target #voigt-panel missing/);
          assert.equal(modalThrow.el.querySelectorAll('.mrm-step-item.warning').length, 1);
        } finally {
          modalThrow.destroy();
        }
      } finally {
        modal.destroy();
        restoreFetch();
      }
    });
  });

  it('times out a hanging replay step cleanly instead of hanging forever', async () => {
    await withDom(async ({ document }) => {
      const restoreFetch = stubCompileFetch();
      const notifications: Array<{ msg: string; sub?: string }> = [];
      let receivedSignal: AbortSignal | undefined;

      macroStore.clear();
      macroStore.recordStep(
        'Hanging Step',
        { type: 'set_camera', preset: 'face-on' },
        { force: true },
      );

      const modal = new MacroRecorderModal({
        stepDelayMs: 0,
        stepTimeoutMs: 35,
        onReplayStep: (_step, signal) => {
          receivedSignal = signal;
          // Intentionally ignore signal and never resolve
          return new Promise(() => {});
        },
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
      });

      try {
        document.body.appendChild(modal.el);
        modal.open();
        modal.el.querySelector<HTMLButtonElement>('[data-action="replay"]')!.click();
        await new Promise((r) => setTimeout(r, 80));

        assert.equal(receivedSignal?.aborted, true, 'step AbortSignal must be aborted on timeout');
        const status = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.match(status, /Pipeline replay failed: Step "Hanging Step" timed out after 35ms/);
        assert.equal(notifications.at(-1)?.msg, 'Pipeline replay failed');
        assert.equal(modal.el.querySelectorAll('.mrm-step-item.warning').length, 1);
        assert.equal(
          modal.el.querySelector<HTMLButtonElement>('[data-action="replay"]')?.textContent,
          'Replay Pipeline',
        );
      } finally {
        modal.destroy();
        restoreFetch();
      }
    });
  });

  it('validates malformed JSON, missing fields, and oversize macro imports without mutating store', async () => {
    const storeInstance = new MacroStore();
    storeInstance.recordStep(
      'Existing Step',
      { type: 'set_camera', preset: 'edge-on' },
      { force: true },
    );

    // 1. Oversize raw bundle rejected before JSON.parse
    const oversizePayload = 'x'.repeat(MAX_MACRO_BUNDLE_BYTES + 1024);
    const oversizeRes = storeInstance.importBundle(oversizePayload);
    assert.equal(oversizeRes.ok, false);
    assert.match(oversizeRes.error ?? '', /exceeds maximum allowed/);

    // 2. Empty / non-text bundle
    assert.equal(storeInstance.importBundle('   ').ok, false);

    // 3. Malformed JSON syntax
    const syntaxRes = storeInstance.importBundle('{ "schema_version": "1.0", ');
    assert.equal(syntaxRes.ok, false);
    assert.ok((syntaxRes.error ?? '').length > 0);

    // 4. Mistyped / empty title, bad description, bad enabled boolean, bad params
    assert.equal(
      storeInstance.importBundle(
        JSON.stringify({ schema_version: '1.0', title: '', steps: [] }),
      ).ok,
      false,
    );
    assert.equal(
      storeInstance.importBundle(
        JSON.stringify({ schema_version: '1.0', title: 'Ok', description: 42, steps: [] }),
      ).ok,
      false,
    );
    assert.equal(
      storeInstance.importBundle(
        JSON.stringify({
          schema_version: '1.0',
          title: 'Ok',
          steps: [{ id: 's1', label: 'Cam', enabled: 'yes', kind: { type: 'set_camera', preset: 'iso' } }],
        }),
      ).ok,
      false,
    );
    assert.equal(
      storeInstance.importBundle(
        JSON.stringify({
          schema_version: '1.0',
          title: 'Ok',
          steps: [],
          params: 'not-an-array-or-object',
        }),
      ).ok,
      false,
    );

    // 5. Too many params (> MAX_MACRO_PARAMS)
    const tooManyParams = Array.from({ length: MAX_MACRO_PARAMS + 1 }, (_, i) => ({
      name: `p_${i}`,
      label: `Param ${i}`,
      kind: 'integer',
      value: i,
      description: '',
    }));
    const tooManyParamsRes = storeInstance.importBundle(
      JSON.stringify({ schema_version: '1.0', title: 'Ok', steps: [], params: tooManyParams }),
    );
    assert.equal(tooManyParamsRes.ok, false);
    assert.match(tooManyParamsRes.error ?? '', /exceeding maximum allowed/);

    // Original step preserved through all rejections
    assert.equal(storeInstance.get().steps.length, 1);
    assert.equal(storeInstance.get().steps[0].label, 'Existing Step');

    // 6. Modal file-input rejects oversize File BEFORE calling file.text(), and reports malformed JSON in UI
    await withDom(async ({ window, document }) => {
      const restoreFetch = stubCompileFetch();
      const notifications: Array<{ msg: string; sub?: string }> = [];
      macroStore.clear();
      const modal = new MacroRecorderModal({
        onReplayStep: async () => ({ applied: true }),
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
      });
      try {
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 15));

        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-slot="file-input"]')!;
        let textCalled = false;
        attachMockFileList(fileInput, {
          name: 'huge.cgs-macro.json',
          size: MAX_MACRO_BUNDLE_BYTES + 10,
          text: async () => {
            textCalled = true;
            return '{}';
          },
        });
        fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(textCalled, false, 'oversize file must be rejected before calling file.text()');
        const status = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.match(status, /Import failed: Macro file size/);
        assert.equal(notifications.at(-1)?.msg, 'Import failed');

        // Malformed JSON file shows honest error in statusEl and notification
        attachMockFileList(fileInput, {
          name: 'broken.cgs-macro.json',
          size: 16,
          text: async () => '{broken json',
        });
        fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        await new Promise((r) => setTimeout(r, 20));

        const badStatus = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.match(badStatus, /Import failed:/);
        assert.equal(notifications.at(-1)?.msg, 'Import failed');

        // Valid JSON file imports cleanly
        attachMockFileList(fileInput, {
          name: 'good.cgs-macro.json',
          size: 128,
          text: async () =>
            JSON.stringify({
              schema_version: '1.0',
              title: 'Imported Valid Macro',
              steps: [
                {
                  id: 'step-1',
                  label: 'Set Iso Camera',
                  enabled: true,
                  kind: { type: 'set_camera', preset: 'iso' },
                },
              ],
            }),
        });
        fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(macroStore.get().steps.length, 1);
        assert.equal(macroStore.get().title, 'Imported Valid Macro');
        assert.equal(notifications.at(-1)?.msg, 'Imported .cgs-macro.json');
      } finally {
        modal.destroy();
        restoreFetch();
      }
    });
  });

  it('disposes all listeners, timers, subscriptions, and ignores late async work on close() and destroy()', async () => {
    await withDom(async ({ window, document }) => {
      const restoreFetch = stubCompileFetch();
      const tracked = instrumentDomAndTimers(window as unknown as Window & typeof globalThis);
      const baselineListeners = new Set(tracked.listeners);

      const origSubscribe = macroStore.subscribe.bind(macroStore);
      let liveSubscriptions = 0;
      (macroStore as unknown as { subscribe: typeof macroStore.subscribe }).subscribe = (fn) => {
        const off = origSubscribe(fn);
        liveSubscriptions += 1;
        let done = false;
        return () => {
          if (!done) {
            done = true;
            liveSubscriptions -= 1;
          }
          off();
        };
      };

      const notifications: Array<{ msg: string; sub?: string }> = [];
      let closeCalls = 0;
      const opener = document.createElement('button');
      opener.textContent = 'Open Macros';
      document.body.appendChild(opener);
      opener.focus();

      macroStore.clear();
      macroStore.loadDemoPipeline();

      let resolveFileRead!: (raw: string) => void;
      const modal = new MacroRecorderModal({
        stepDelayMs: 5000,
        stepTimeoutMs: 5000,
        onReplayStep: async () => ({ applied: true }),
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
        onClose: () => {
          closeCalls += 1;
        },
      });

      try {
        assert.equal(liveSubscriptions, 1);
        document.body.appendChild(modal.el);
        modal.open();

        // Start a replay so sleepWithSignal / step timers and AbortController are active
        modal.el.querySelector<HTMLButtonElement>('[data-action="replay"]')!.click();
        await new Promise((r) => setTimeout(r, 15));
        assert.ok(tracked.timeouts.size > 0, 'replay delay timer should be active');

        // Start an async file.text() read that resolves AFTER close()
        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-slot="file-input"]')!;
        attachMockFileList(fileInput, {
          name: 'late.cgs-macro.json',
          size: 64,
          text: () =>
            new Promise<string>((res) => {
              resolveFileRead = res;
            }),
        });
        fileInput.dispatchEvent(new window.Event('change') as unknown as Event);

        // Close modal: must cancel replay timers, remove document keydown trap, restore focus, invoke onClose
        modal.close();
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCalls, 1);
        assert.equal(document.activeElement, opener);
        assert.equal(tracked.timeouts.size, 0, 'all replay timers must be cleared on close()');
        assert.deepEqual(
          [...tracked.listeners].filter((k) => !baselineListeners.has(k)),
          [],
          'document keydown focus-trap listener must be detached on close()',
        );

        // Resolve the pre-close file read late: must NOT mutate macroStore
        const stepCountBeforeLateRead = macroStore.get().steps.length;
        resolveFileRead(
          JSON.stringify({
            schema_version: '1.0',
            title: 'Late Import',
            steps: [],
          }),
        );
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(macroStore.get().steps.length, stepCountBeforeLateRead);

        // Re-open, switch tabs, start replay again, then destroy()
        modal.open('batch');
        modal.el.querySelector<HTMLButtonElement>('[data-tab="python"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="replay"]')!.click();
        await new Promise((r) => setTimeout(r, 15));

        modal.destroy();
        // Second destroy() and post-destroy open() must be safe no-ops
        modal.destroy();
        modal.open();

        assert.equal(modal.isOpen(), false);
        assert.equal(closeCalls, 1, 'destroy() must call close({ silent: true }) without firing onClose');
        assert.equal(liveSubscriptions, 0, 'destroy() must unsubscribe from macroStore');
        assert.equal(tracked.timeouts.size, 0, 'destroy() must clear all pending timeouts');
        assert.equal(tracked.intervals.size, 0, 'destroy() must leave zero intervals');
        assert.deepEqual(
          [...tracked.listeners].filter((k) => !baselineListeners.has(k)),
          [],
          'destroy() must leave zero leaked window/document listeners',
        );
        assert.equal(document.body.contains(modal.el), false, 'destroy() must remove modal.el');
      } finally {
        (macroStore as unknown as { subscribe: typeof macroStore.subscribe }).subscribe = origSubscribe;
        restoreFetch();
      }
    });
  });

  it('rejects duplicate explicit step IDs and prevents explicit/default step ID collisions during import, session restore, and replay', async () => {
    const storeInstance = new MacroStore();
    storeInstance.recordStep(
      'Baseline Step',
      { type: 'set_camera', preset: 'iso' },
      { force: true },
    );

    // 1. Duplicate explicit IDs rejected atomically without mutating store
    const dupRes = storeInstance.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        title: 'Duplicate IDs',
        steps: [
          { id: 'dup-1', label: 'First', kind: { type: 'set_camera', preset: 'edge-on' } },
          { id: ' dup-1 ', label: 'Second', kind: { type: 'set_camera', preset: 'face-on' } },
        ],
      }),
    );
    assert.equal(dupRes.ok, false);
    assert.match(dupRes.error ?? '', /duplicate step id "dup-1"/);
    assert.equal(storeInstance.get().steps.length, 1);
    assert.equal(storeInstance.get().steps[0].label, 'Baseline Step');

    // 2. Explicit `step-2` followed by omitted ID generates non-colliding fallback ID
    const forwardCollisionRes = storeInstance.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        title: 'Explicit then implicit',
        steps: [
          { id: 'step-2', label: 'First', kind: { type: 'set_camera', preset: 'edge-on' } },
          { label: 'Second (implicit step-2)', kind: { type: 'set_camera', preset: 'face-on' } },
        ],
      }),
    );
    assert.equal(forwardCollisionRes.ok, true);
    assert.equal(forwardCollisionRes.stepCount, 2);
    const forwardIds = storeInstance.get().steps.map((s) => s.id);
    assert.equal(new Set(forwardIds).size, 2);
    assert.equal(forwardIds[0], 'step-2');

    // 3. Omitted ID followed by explicit `step-1` generates non-colliding fallback ID
    const reverseCollisionRes = storeInstance.importBundle(
      JSON.stringify({
        schema_version: '1.0',
        title: 'Implicit then explicit',
        steps: [
          { label: 'First (implicit step-1)', kind: { type: 'set_camera', preset: 'edge-on' } },
          { id: 'step-1', label: 'Second', kind: { type: 'set_camera', preset: 'face-on' } },
        ],
      }),
    );
    assert.equal(reverseCollisionRes.ok, true);
    const reverseIds = storeInstance.get().steps.map((s) => s.id);
    assert.equal(new Set(reverseIds).size, 2);
    assert.equal(reverseIds[1], 'step-1');

    // 4. restoreFromSession() deduplicates duplicate explicit IDs & avoids explicit/default collisions
    const prevSession = globalThis.sessionStorage;
    const mem = new Map<string, string>();
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => void mem.set(k, v),
        removeItem: (k: string) => void mem.delete(k),
      },
    });
    try {
      mem.set(
        'cgs_macro_recorder_v1',
        JSON.stringify({
          title: 'Session Collisions',
          steps: [
            { id: 'step-2', label: 'S1', kind: { type: 'set_camera', preset: 'edge-on' } },
            { id: 'step-2', label: 'S2', kind: { type: 'set_camera', preset: 'face-on' } },
            { label: 'S3', kind: { type: 'set_camera', preset: 'iso' } },
          ],
        }),
      );
      const restored = new MacroStore();
      assert.equal(restored.get().steps.length, 3);
      const restoredIds = restored.get().steps.map((s) => s.id);
      assert.equal(new Set(restoredIds).size, 3);
      assert.deepEqual(
        restored.get().steps.map((s) => s.label),
        ['S1', 'S2', 'S3'],
      );
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', { value: prevSession, configurable: true });
    }

    // 5. HappyDOM replay of imported explicit/default collision bundle executes both distinct steps in order
    await withDom(async ({ document }) => {
      const restoreFetch = stubCompileFetch();
      const replayedLabels: string[] = [];
      macroStore.clear();
      const importRes = macroStore.importBundle(
        JSON.stringify({
          schema_version: '1.0',
          title: 'Replay Distinct Steps',
          steps: [
            { id: 'step-2', label: 'First', kind: { type: 'set_camera', preset: 'edge-on' } },
            { label: 'Second (implicit step-2)', kind: { type: 'set_camera', preset: 'face-on' } },
          ],
        }),
      );
      assert.equal(importRes.ok, true);

      const modal = new MacroRecorderModal({
        stepDelayMs: 0,
        stepTimeoutMs: 500,
        onReplayStep: async (step) => {
          replayedLabels.push(step.label);
          return { applied: true };
        },
      });
      try {
        document.body.appendChild(modal.el);
        modal.open();
        modal.el.querySelector<HTMLButtonElement>('[data-action="replay"]')!.click();
        await new Promise((r) => setTimeout(r, 30));

        assert.deepEqual(replayedLabels, ['First', 'Second (implicit step-2)']);
        const status = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.match(status, /Replayed 2 steps cleanly/);
      } finally {
        modal.destroy();
        restoreFetch();
      }
    });

    // 6. Disabling a subsequent step mid-replay decrements total in completion summary
    await withDom(async ({ document }) => {
      const restoreFetch = stubCompileFetch();
      macroStore.clear();
      const s1 = macroStore.recordStep('Step One', { type: 'set_camera', preset: 'edge-on' }, { force: true })!;
      const s2 = macroStore.recordStep('Step Two', { type: 'load_snapshot', object_id: 'cgm-472' }, { force: true })!;
      const s3 = macroStore.recordStep(
        'Step Three',
        {
          type: 'cast_sightline',
          impact_kpc: 45,
          azimuth_deg: 0,
          inclination_deg: 60,
          ion: 'OVI',
          resolving_power: 18000,
          snr: 25,
        },
        { force: true },
      )!;
      const modal = new MacroRecorderModal({
        stepDelayMs: 0,
        stepTimeoutMs: 500,
        onReplayStep: async (step) => {
          if (step.id === s1.id) {
            macroStore.toggleStep(s2.id);
            return { applied: true };
          }
          if (step.id === s3.id) {
            return { applied: false, detail: 'Missing sightline target' };
          }
          return { applied: true };
        },
      });
      try {
        document.body.appendChild(modal.el);
        modal.open();
        modal.el.querySelector<HTMLButtonElement>('[data-action="replay"]')!.click();
        await new Promise((r) => setTimeout(r, 30));

        const status = modal.el.querySelector('[data-slot="status"]')?.textContent ?? '';
        assert.match(status, /Replayed 1\/2 steps \(1 skipped:/);
      } finally {
        modal.destroy();
        restoreFetch();
      }
    });
  });

  it('obeys UI taste rules (no middle dots, bullets, pipes, emoji, or native title= attributes)', async () => {
    await withDom(async ({ document }) => {
      const restoreFetch = stubCompileFetch();
      macroStore.clear();
      macroStore.loadDemoPipeline();
      const modal = new MacroRecorderModal({
        stepDelayMs: 0,
        onReplayStep: async () => ({ applied: false, detail: 'Object "demo" missing' }),
      });

      try {
        document.body.appendChild(modal.el);
        modal.open();
        modal.el.querySelector<HTMLButtonElement>('[data-action="replay"]')!.click();
        await new Promise((r) => setTimeout(r, 30));

        const html = modal.el.innerHTML;
        assert.equal(html.includes('\u00b7'), false, 'must not contain middle dot U+00B7');
        assert.equal(html.includes('\u2022'), false, 'must not contain bullet U+2022');
        assert.equal(html.includes(' | '), false, 'must not contain pipe separator');
        assert.equal(/\p{Extended_Pictographic}/u.test(html), false, 'must not contain emoji');
        assert.equal(/\stitle=/.test(html), false, 'must not use native title= attribute');
      } finally {
        modal.destroy();
        restoreFetch();
      }
    });
  });
});
