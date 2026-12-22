import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  MacroRecorderModal,
  parseMacroParamInputValue,
} from '../components/MacroRecorderModal';
import { PerfProfilerModal } from '../components/PerfProfilerModal';
import {
  macroStore,
  MAX_MACRO_BUNDLE_BYTES,
} from '../state/macroStore';
import { withDom } from '../test/domHarness';

interface TrackedLifecycle {
  listeners: Set<string>;
  intervals: Set<unknown>;
  timeouts: Set<unknown>;
  rafs: Set<number>;
  resizeDisconnects: number;
}

function instrumentEnvironment(win: Window & typeof globalThis): {
  tracked: TrackedLifecycle;
  restore: () => void;
} {
  const tracked: TrackedLifecycle = {
    listeners: new Set(),
    intervals: new Set(),
    timeouts: new Set(),
    rafs: new Set(),
    resizeDisconnects: 0,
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

  const restoreFns: Array<() => void> = [];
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
    restoreFns.push(() => {
      target.addEventListener = origAdd;
      target.removeEventListener = origRemove;
    });
  }

  const origWinSetInterval = win.setInterval.bind(win);
  const origWinClearInterval = win.clearInterval.bind(win);
  win.setInterval = ((...args: Parameters<typeof win.setInterval>) => {
    const id = origWinSetInterval(...args);
    tracked.intervals.add(id);
    return id;
  }) as typeof win.setInterval;
  win.clearInterval = ((id?: number) => {
    tracked.intervals.delete(id);
    return origWinClearInterval(id);
  }) as typeof win.clearInterval;
  restoreFns.push(() => {
    win.setInterval = origWinSetInterval;
    win.clearInterval = origWinClearInterval;
  });

  const g = globalThis as Record<string, unknown>;
  const origSetTimeout = g.setTimeout as typeof setTimeout;
  const origClearTimeout = g.clearTimeout as typeof clearTimeout;
  const origRaf = g.requestAnimationFrame as typeof requestAnimationFrame;
  const origCaf = g.cancelAnimationFrame as typeof cancelAnimationFrame;
  const origRo = g.ResizeObserver;

  let rafSeq = 1;
  const rafTimers = new Map<number, ReturnType<typeof setTimeout>>();

  g.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    const id = origSetTimeout(
      () => {
        tracked.timeouts.delete(id);
        fn();
      },
      ms,
      ...(rest as []),
    );
    if (typeof ms === 'number' && ms >= 50) {
      tracked.timeouts.add(id);
    }
    return id;
  }) as typeof setTimeout;
  g.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    tracked.timeouts.delete(id);
    return origClearTimeout(id);
  }) as typeof clearTimeout;

  g.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = rafSeq++;
    tracked.rafs.add(id);
    const timer = origSetTimeout(() => {
      rafTimers.delete(id);
      tracked.rafs.delete(id);
      cb(Date.now());
    }, 10);
    rafTimers.set(id, timer);
    return id;
  }) as typeof requestAnimationFrame;
  g.cancelAnimationFrame = ((id: number) => {
    tracked.rafs.delete(id);
    const timer = rafTimers.get(id);
    if (timer !== undefined) {
      origClearTimeout(timer);
      rafTimers.delete(id);
    }
  }) as typeof cancelAnimationFrame;

  class CountingResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {
      tracked.resizeDisconnects += 1;
    }
  }
  g.ResizeObserver = CountingResizeObserver;

  restoreFns.push(() => {
    for (const timer of rafTimers.values()) {
      origClearTimeout(timer);
    }
    rafTimers.clear();
    g.setTimeout = origSetTimeout;
    g.clearTimeout = origClearTimeout;
    g.requestAnimationFrame = origRaf;
    g.cancelAnimationFrame = origCaf;
    g.ResizeObserver = origRo;
  });

  return {
    tracked,
    restore: () => {
      for (const fn of restoreFns) fn();
    },
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as Response;
}

function attachMockFile(
  input: HTMLInputElement,
  file: { name: string; size: number; text?: () => Promise<string> },
): void {
  const list = {
    0: file,
    length: 1,
    item: (idx: number) => (idx === 0 ? file : null),
  };
  Object.defineProperty(input, 'files', {
    configurable: true,
    get: () => list,
  });
}

function assertCleanUiTaste(html: string): void {
  assert.equal(html.includes('\u00b7'), false, 'must not contain middle dot U+00B7');
  assert.equal(html.includes('\u2022'), false, 'must not contain bullet U+2022');
  assert.equal(html.includes(' | '), false, 'must not contain pipe separator');
  assert.equal(/\p{Extended_Pictographic}/u.test(html), false, 'must not contain emoji');
  assert.equal(/\stitle=/.test(html), false, 'must not contain native title= attribute');
}

function stubMacroCompileFetch(overrides?: {
  onBatchBody?: (body: Record<string, unknown>) => void;
  validate?: unknown;
  python?: unknown;
  notebook?: unknown;
  batch?: unknown;
  status?: number;
}): () => void {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const status = overrides?.status ?? 200;
    if (url.includes('/api/macro/validate')) {
      return makeJsonResponse(
        overrides && 'validate' in overrides
          ? overrides.validate
          : {
              valid: true,
              integrity_verified: true,
              computed_sha256: 'deadbeefcafebabe12345678',
              total_step_count: 1,
              enabled_step_count: 1,
              lifted_params: [
                {
                  name: 'impact_kpc',
                  label: 'Impact Parameter',
                  kind: 'float',
                  value: 45,
                  unit: 'kpc',
                  description: 'Sightline impact parameter',
                },
              ],
              referenced_labs: ['CGM'],
              warnings: [],
              errors: [],
            },
        status,
      );
    }
    if (url.includes('/api/macro/compile-python')) {
      return makeJsonResponse(
        overrides && 'python' in overrides
          ? overrides.python
          : {
              filename: 'pipeline.py',
              python_script: "label = 'it\\'s 42'\nprint(\"import # not comment\", 12.5)\n",
              sha256_fingerprint: 'deadbeefcafebabe12345678',
              lifted_params: [],
              referenced_labs: ['CGM'],
              line_count: 2,
            },
        status,
      );
    }
    if (url.includes('/api/macro/compile-ipynb')) {
      return makeJsonResponse(
        overrides && 'notebook' in overrides
          ? overrides.notebook
          : {
              filename: 'pipeline.ipynb',
              nbformat: 4,
              nbformat_minor: 5,
              ipynb_json: JSON.stringify({ nbformat: 4, nbformat_minor: 5, cells: [] }),
              sha256_fingerprint: 'deadbeefcafebabe12345678',
              cell_count: 2,
              cells: [
                {
                  id: 'c1',
                  cell_type: 'markdown',
                  title: 'Overview',
                  source_text: '# CGM <img src=x onerror=void(0)>',
                },
                {
                  id: 'c2',
                  cell_type: 'code',
                  title: 'Run',
                  source_text: "name = 'halo\\'s edge'\nval = 10\n",
                },
              ],
              lifted_params: [],
              referenced_labs: ['CGM'],
            },
        status,
      );
    }
    if (url.includes('/api/macro/batch-plan')) {
      if (init?.body && overrides?.onBatchBody) {
        overrides.onBatchBody(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      return makeJsonResponse(
        overrides && 'batch' in overrides
          ? overrides.batch
          : {
              sweep_param: 'subhalo_id',
              target_count: 3,
              output_csv: 'batch.csv',
              python_filename: 'batch.py',
              ipynb_filename: 'batch.ipynb',
              python_script: 'print("batch")\n',
              ipynb_json: JSON.stringify({ nbformat: 4, nbformat_minor: 5, cells: [] }),
              cells: [],
              sha256_fingerprint: 'deadbeefcafebabe12345678',
            },
        status,
      );
    }
    throw new Error(`Unexpected offline fetch URL: ${url}`);
  }) as typeof fetch;

  return () => {
    globalThis.fetch = prevFetch;
  };
}

afterEach(() => {
  macroStore.clear();
});

describe('PerfProfilerModal offline hardening', () => {
  it('cleans up listeners, intervals, RAFs, ResizeObserver, and aborts in-flight requests on close/destroy', async () => {
    await withDom(async ({ window, document }) => {
      const { tracked, restore } = instrumentEnvironment(
        window as unknown as Window & typeof globalThis,
      );
      const baselineListeners = new Set(tracked.listeners);
      const prevFetch = globalThis.fetch;
      const abortedSignals: Array<{ url: string; signal: AbortSignal }> = [];
      const notifications: Array<{ msg: string; sub?: string }> = [];
      let closeCount = 0;

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.signal) {
          abortedSignals.push({ url, signal: init.signal });
        }
        return new Promise<Response>(() => {
          // Intentionally unresolved to test abort-on-close/destroy
        });
      }) as typeof fetch;

      const opener = document.createElement('button');
      opener.textContent = 'Open Profiler';
      document.body.appendChild(opener);
      opener.focus();

      const modal = new PerfProfilerModal({
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
        onClose: () => {
          closeCount += 1;
        },
      });

      try {
        document.body.appendChild(modal.el);
        modal.open('benchmarks');

        assert.equal(modal.isOpen(), true);
        assert.equal(tracked.intervals.size, 1, 'auto-refresh interval should start on open');
        assert.ok(tracked.rafs.size >= 1, 'redraw RAF should be scheduled on open');

        // Spy on redrawVisibleCharts to verify the scheduled redraw RAF is actually cancelled on close
        let redrawCallsAfterClose = 0;
        const origRedraw = (modal as unknown as { redrawVisibleCharts: () => void }).redrawVisibleCharts.bind(modal);
        (modal as unknown as { redrawVisibleCharts: () => void }).redrawVisibleCharts = () => {
          redrawCallsAfterClose += 1;
          origRedraw();
        };

        // Start both benchmark requests while telemetry/hdf5-plan are in flight
        modal.el.querySelector<HTMLButtonElement>('[data-action="run-benchmark"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="run-svo-benchmark"]')?.click();
        assert.equal(abortedSignals.length, 4);

        // Escape closes modal via ModalFocusTrap
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );

        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 1);
        assert.equal(tracked.intervals.size, 0, 'interval must clear on close');
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(redrawCallsAfterClose, 0, 'scheduled redraw RAF must not fire after close');
        assert.equal(tracked.rafs.size, 0, 'no pending RAFs remain after close');
        for (const entry of abortedSignals) {
          assert.equal(entry.signal.aborted, true, `request must abort on close: ${entry.url}`);
        }
        assert.equal(
          modal.el.querySelector<HTMLButtonElement>('[data-action="run-benchmark"]')?.disabled,
          false,
          'run-benchmark button must re-enable after close abort',
        );
        assert.equal(
          modal.el.querySelector<HTMLButtonElement>('[data-action="run-svo-benchmark"]')?.disabled,
          false,
          'run-svo-benchmark button must re-enable after close abort',
        );
        assert.deepEqual(
          Array.from(tracked.listeners).filter((k) => !baselineListeners.has(k)),
          [],
          'no leaked document/window listeners after close',
        );
        assert.equal(notifications.length, 0, 'aborted fetches must not emit error notifications');

        // Re-open, trigger pending RAF, then destroy twice and verify post-destroy open is a no-op
        modal.open('memory');
        assert.equal(modal.isOpen(), true);
        modal.destroy();
        modal.destroy();
        modal.open('telemetry');

        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 1, 'destroy must not invoke onClose');
        assert.equal(tracked.intervals.size, 0);
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(tracked.rafs.size, 0);
        assert.equal(redrawCallsAfterClose, 0, 'scheduled redraw RAF must not fire after destroy');
        assert.equal(tracked.resizeDisconnects, 1);
        assert.equal(document.body.contains(modal.el), false);
        assert.deepEqual(
          Array.from(tracked.listeners).filter((k) => !baselineListeners.has(k)),
          [],
        );
      } finally {
        globalThis.fetch = prevFetch;
        restore();
      }
    });
  });

  it('sanitizes NaN/Infinity/negative timing samples, missing subobjects, and malformed payloads without throwing', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      const prevCreateUrl = URL.createObjectURL;
      const prevRevokeUrl = URL.revokeObjectURL;
      const downloadedBlobs: Array<{ size: number; type: string }> = [];

      URL.createObjectURL = ((blob: Blob) => {
        downloadedBlobs.push({ size: blob.size, type: blob.type });
        return 'blob:offline-test';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;

      let telemetryPayload: unknown = {
        process_rss_mb: Number.NaN,
        process_peak_rss_mb: Number.POSITIVE_INFINITY,
        rss_source: 'procfs',
        rayon_threads: -4,
        cpu_cores: Number.NaN,
        uptime_sec: Number.POSITIVE_INFINITY,
        engine_version: '1.0.0',
        active_snapshot: {
          loaded: true,
          name: 'TestHalo',
          num_cells: -10,
          estimated_ram_mb: Number.NaN,
        },
        caches: [
          {
            name: 'TileLRU',
            entries: Number.NaN,
            used_mb: -5,
            max_mb: Number.POSITIVE_INFINITY,
            hits: 10,
            misses: -2,
            evictions: Number.NaN,
            hit_rate_pct: 999,
          },
        ],
        memory_breakdown: {
          snapshot_gas_mb: Number.NaN,
          spatial_index_mb: -3,
          object_cache_mb: Number.POSITIVE_INFINITY,
          local_viz_cache_mb: 12,
          runtime_other_mb: Number.NaN,
          total_rss_mb: Number.NaN,
          peak_rss_mb: Number.NEGATIVE_INFINITY,
        },
        total_tracked_requests: Number.NaN,
        endpoint_latencies: [
          {
            family: 'render',
            label: 'Render',
            count: 5,
            window_samples: 5,
            p50_ms: Number.NaN,
            p95_ms: Number.POSITIVE_INFINITY,
            max_ms: -20,
            mean_ms: Number.NaN,
            recent_ms: [1, Number.NaN, -3, Number.POSITIVE_INFINITY, 4],
          },
        ],
      };

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/perf/telemetry')) {
          return makeJsonResponse(telemetryPayload);
        }
        if (url.includes('/api/perf/benchmark')) {
          return makeJsonResponse({
            n_cells: 16384,
            rayon_threads: 4,
            total_elapsed_ms: Number.NaN,
            geometric_speedup_x: Number.POSITIVE_INFINITY,
            bvh_nodes: -1,
            bvh_depth: Number.NaN,
            bvh_memory_kb: Number.NEGATIVE_INFINITY,
            verification_passed: true,
            max_projection_rel_diff: Number.NaN,
            missed_ray_cells: -2,
            stages: [
              {
                id: 'morton_bvh_build',
                name: 'Morton <img src=x onerror=void(0)>',
                category: 'Spatial',
                accelerated_ms: Number.NaN,
                baseline_ms: Number.POSITIVE_INFINITY,
                speedup_x: -5,
                throughput_value: Number.NaN,
                throughput_unit: 'Mcells/s',
                detail: 'bad sample',
              },
            ],
          });
        }
        if (url.includes('/api/svo/benchmark')) {
          return makeJsonResponse({
            source_label: 'halo_test',
            snapshot_cells: Number.NaN,
            field: 'density',
            max_depth: 4,
            brick_size: 16,
            padded_brick_size: 18,
            effective_uniform_dim: 256,
            rayon_threads: -1,
            octree_build_ms: Number.NaN,
            brick_build_ms: Number.POSITIVE_INFINITY,
            brick_mcells_per_sec: -3,
            sampled_bricks: 4,
            voxels_per_brick: 5832,
            total_voxels_built: Number.NaN,
            total_nodes: 100,
            total_leaf_bricks: 20,
            active_leaf_bricks: 5,
            empty_leaf_bricks: 15,
            empty_space_skip_fraction: 5,
            empty_space_skip_pct: 500,
            dense_equivalent_mb: Number.POSITIVE_INFINITY,
            svo_sparse_mb: Number.NaN,
            memory_compression_ratio: -2,
            ray_count: 16,
            sightline_traversal_us: Number.NaN,
            dense_traversal_us: -10,
            traversal_speedup_x: Number.POSITIVE_INFINITY,
            svo_voxel_samples: 10,
            dense_voxel_samples: 20,
            ray_nodes_visited: 5,
            ray_nodes_skipped: 15,
            column_density_rel_diff: Number.NaN,
            total_elapsed_ms: Number.NaN,
          });
        }
        if (url.includes('/api/perf/hdf5-plan')) {
          return makeJsonResponse({
            dataset_name: 'TNG50-1',
            sim_code: 'Arepo',
            shard_count: Number.NaN,
            total_disk_gb: -10,
            estimated_total_cells: Number.POSITIVE_INFINITY,
            target_loaded_cells: -5,
            subbox_fraction: 2,
            ram_budget_mb: Number.NaN,
            optimal_chunk_cells: Number.NaN,
            stride_step: -1,
            estimated_chunks: Number.NaN,
            full_load_ram_mb: Number.POSITIVE_INFINITY,
            streaming_peak_ram_mb: Number.NaN,
            ram_savings_pct: 150,
            first_frame_speedup_x: Number.NaN,
            recommended_mode: 'streaming',
            inspect_ms: Number.NaN,
            fields: [
              {
                field: 'density',
                hdf5_dataset: 'PartType0/Density',
                dtype: 'f32',
                components: 1,
                bytes_per_cell: 4,
                included: true,
                full_ram_mb: Number.NaN,
                streamed_ram_mb: -1,
              },
            ],
            notes: ['Note <img src=x onerror=void(0)>'],
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as typeof fetch;

      const modal = new PerfProfilerModal({});
      try {
        document.body.appendChild(modal.el);
        modal.open('telemetry');
        await new Promise((r) => setTimeout(r, 30));

        const uptimeText = modal.el.querySelector('[data-slot="kpi-uptime"]')?.textContent ?? '';
        assert.match(uptimeText, /Uptime: 0s/);
        assert.equal(modal.el.textContent?.includes('NaN'), false, 'DOM must not render NaN');
        assert.equal(modal.el.textContent?.includes('Infinity'), false, 'DOM must not render Infinity');
        assert.match(
          modal.el.querySelector('[data-slot="cache-cards"]')?.textContent ?? '',
          /100\.0% hit/,
        );

        // Exercise benchmark and SVO benchmark tabs + exports
        modal.el.querySelector<HTMLButtonElement>('[data-tab="benchmarks"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="run-benchmark"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="run-svo-benchmark"]')?.click();
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(modal.el.querySelector('[data-slot="bench-tbody"]')?.innerHTML.includes('<img'), false);
        assert.equal(modal.el.textContent?.includes('NaN'), false);
        assert.equal(modal.el.textContent?.includes('Infinity'), false);

        modal.el.querySelector<HTMLButtonElement>('[data-action="export-bench-json"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="export-bench-csv"]')?.click();
        assert.equal(downloadedBlobs.length, 2);

        // Exercise memory and hdf5 tabs (canvas redraws with sanitized numbers)
        modal.el.querySelector<HTMLButtonElement>('[data-tab="memory"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-tab="hdf5"]')?.click();
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(modal.el.querySelector('[data-slot="plan-notes"]')?.innerHTML.includes('<img'), false);
        assert.equal(modal.el.textContent?.includes('NaN'), false);
        assert.equal(modal.el.textContent?.includes('Infinity'), false);
        assertCleanUiTaste(modal.el.innerHTML);

        // Malformed root JSON payload gracefully transitions badge to offline mode
        telemetryPayload = ['not', 'an', 'object'];
        modal.el.querySelector<HTMLButtonElement>('[data-action="refresh-now"]')?.click();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(
          modal.el.querySelector('[data-slot="live-status"]')?.textContent,
          'Offline / Hosted Mode',
        );
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
        URL.createObjectURL = prevCreateUrl;
        URL.revokeObjectURL = prevRevokeUrl;
      }
    });
  });

  it('supports ARIA tabpanel wiring, roving tabindex navigation, aria-pressed toggles, and input clamping', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      let lastHdf5Body: Record<string, unknown> | null = null;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/api/perf/hdf5-plan') && init?.body) {
          lastHdf5Body = JSON.parse(String(init.body)) as Record<string, unknown>;
        }
        return makeJsonResponse({}, 503);
      }) as typeof fetch;

      const modal = new PerfProfilerModal({});
      try {
        document.body.appendChild(modal.el);
        modal.open('telemetry');

        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 4);
        assert.equal(tabs[0].getAttribute('aria-controls'), 'pp-panel-telemetry');
        assert.equal(
          modal.el.querySelector('#pp-panel-telemetry')?.getAttribute('role'),
          'tabpanel',
        );
        assert.equal(
          modal.el.querySelector('#pp-panel-telemetry')?.getAttribute('aria-hidden'),
          'false',
        );
        assert.equal(
          modal.el.querySelector('#pp-panel-benchmarks')?.getAttribute('aria-hidden'),
          'true',
        );

        // Roving keyboard navigation ArrowRight -> End -> Home
        tabs[0].focus();
        tabs[0].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(
          modal.el.querySelector('#pp-panel-benchmarks')?.getAttribute('aria-hidden'),
          'false',
        );

        tabs[1].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(tabs[3].getAttribute('aria-selected'), 'true');

        // Toggle auto-refresh updates aria-pressed
        const autoBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="toggle-auto"]')!;
        assert.equal(autoBtn.getAttribute('aria-pressed'), 'true');
        autoBtn.click();
        assert.equal(autoBtn.getAttribute('aria-pressed'), 'false');

        // Cell size & SVO depth selectors update aria-pressed
        const cells32 = modal.el.querySelector<HTMLButtonElement>('[data-bench-cells="32768"]')!;
        cells32.click();
        assert.equal(cells32.getAttribute('aria-pressed'), 'true');
        assert.equal(
          modal.el.querySelector('[data-bench-cells="16384"]')?.getAttribute('aria-pressed'),
          'false',
        );

        const depth5 = modal.el.querySelector<HTMLButtonElement>('[data-svo-depth="5"]')!;
        depth5.click();
        assert.equal(depth5.getAttribute('aria-pressed'), 'true');

        // Control chars stripped from planner path and Enter submits plan
        const pathInput = modal.el.querySelector<HTMLInputElement>('[data-input="hdf5-path"]')!;
        pathInput.value = '  /scratch/halo.hdf5\u0000\u0007  ';
        pathInput.dispatchEvent(new window.Event('input') as unknown as Event);
        pathInput.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event,
        );
        await new Promise((r) => setTimeout(r, 20));
        const sentBody = lastHdf5Body as { path?: string } | null;
        assert.equal(sentBody?.path, '/scratch/halo.hdf5');
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });
});

describe('MacroRecorderModal offline hardening', () => {
  it('validates macro import edge cases, rejects corrupt exports, and handles malformed compiler payloads', async () => {
    await withDom(async ({ window, document }) => {
      const prevCreateUrl = URL.createObjectURL;
      const prevRevokeUrl = URL.revokeObjectURL;
      const downloaded: Array<{ size: number; type: string }> = [];
      URL.createObjectURL = ((blob: Blob) => {
        downloaded.push({ size: blob.size, type: blob.type });
        return 'blob:macro-test';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;

      const notifications: Array<{ msg: string; sub?: string }> = [];
      let restoreFetch = stubMacroCompileFetch({
        notebook: {
          filename: 'bad.ipynb',
          nbformat: 4,
          nbformat_minor: 5,
          ipynb_json: '{not valid json',
          sha256_fingerprint: 'abc123',
          cell_count: 0,
          cells: [],
          lifted_params: [],
          referenced_labs: [],
        },
        python: {
          filename: 'empty.py',
          python_script: '   ',
          sha256_fingerprint: 'abc123',
          lifted_params: [],
          referenced_labs: [],
          line_count: 0,
        },
      });

      const modal = new MacroRecorderModal({
        onReplayStep: async () => ({ applied: true }),
        onNotify: (msg, sub) => notifications.push({ msg, sub }),
      });

      try {
        document.body.appendChild(modal.el);
        modal.open('ipynb');
        await new Promise((r) => setTimeout(r, 25));

        // Corrupt .ipynb and blank .py downloads must be refused
        modal.el.querySelector<HTMLButtonElement>('[data-action="download-ipynb"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-action="download-py"]')?.click();
        assert.equal(downloaded.length, 0);

        // Save .cgs-macro.json falls back cleanly even if normalized_pipeline is circular
        const circular: Record<string, unknown> = { title: 'loop' };
        circular.self = circular;
        (modal as unknown as { validationReport: { normalized_pipeline: unknown } }).validationReport = {
          normalized_pipeline: circular,
        };
        modal.el.querySelector<HTMLButtonElement>('[data-action="save-macro"]')?.click();
        assert.equal(downloaded.length, 1);

        // File import guards: NaN size, missing file.text, lying file.size with oversize raw string
        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-slot="file-input"]')!;
        attachMockFile(fileInput, { name: 'nan.json', size: Number.NaN, text: async () => '{}' });
        fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        await new Promise((r) => setTimeout(r, 10));
        assert.match(modal.el.querySelector('[data-slot="status"]')?.textContent ?? '', /Import failed:/);

        attachMockFile(fileInput, { name: 'notext.json', size: 10 });
        fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        await new Promise((r) => setTimeout(r, 10));
        assert.match(modal.el.querySelector('[data-slot="status"]')?.textContent ?? '', /cannot be read as text/);

        attachMockFile(fileInput, {
          name: 'lying-size.json',
          size: 8,
          text: async () => 'a'.repeat(MAX_MACRO_BUNDLE_BYTES + 16),
        });
        fileInput.dispatchEvent(new window.Event('change') as unknown as Event);
        await new Promise((r) => setTimeout(r, 15));
        assert.match(
          modal.el.querySelector('[data-slot="status"]')?.textContent ?? '',
          /exceeds maximum allowed/,
        );

        // Malformed compiler payload root (missing computed_sha256) shows compiler notice instead of throwing
        restoreFetch();
        restoreFetch = stubMacroCompileFetch({ validate: { ok: true } });
        macroStore.recordStep('Set Camera', { type: 'set_camera', preset: 'iso' }, { force: true });
        await new Promise((r) => setTimeout(r, 30));
        assert.match(
          modal.el.querySelector('[data-slot="preview-scroll"]')?.textContent ?? '',
          /Malformed compiler response payload/,
        );
      } finally {
        modal.destroy();
        restoreFetch();
        URL.createObjectURL = prevCreateUrl;
        URL.revokeObjectURL = prevRevokeUrl;
      }
    });
  });

  it('preserves HTML entities in Python preview, filters invalid batch targets, and enforces ARIA + taste rules', async () => {
    await withDom(async ({ window, document }) => {
      let lastBatchBody: Record<string, unknown> | null = null;
      const restoreFetch = stubMacroCompileFetch({
        onBatchBody: (body) => {
          lastBatchBody = body;
        },
      });
      const opener = document.createElement('button');
      opener.textContent = 'Open Macro';
      document.body.appendChild(opener);
      opener.focus();

      macroStore.clear();
      macroStore.recordStep('Cam', { type: 'set_camera', preset: 'edge-on' }, { force: true });
      const modal = new MacroRecorderModal({
        onReplayStep: async () => ({ applied: true }),
      });

      try {
        document.body.appendChild(modal.el);
        modal.open('ipynb');
        await new Promise((r) => setTimeout(r, 25));

        // Escaped apostrophe entity &#39; must not be split by numeric highlighter
        const codeEl = modal.el.querySelector('.mrm-code-block')!;
        const codeHtml = codeEl.innerHTML;
        assert.equal(codeHtml.includes('&#<span'), false, 'HTML entity &#39; must stay intact');
        assert.equal(codeEl.textContent?.includes("name = 'halo\\'s edge'"), true);

        // Markdown HTML tag must stay escaped
        assert.equal(modal.el.querySelector('.mrm-nb-md-body')?.innerHTML.includes('<img'), false);

        // Record toggle updates aria-pressed
        const recBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="toggle-record"]')!;
        assert.equal(recBtn.getAttribute('aria-pressed'), 'false');
        recBtn.click();
        assert.equal(recBtn.getAttribute('aria-pressed'), 'true');
        recBtn.click();

        // Tablist + tabpanel ARIA wiring and ArrowRight navigation
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const panel = modal.el.querySelector<HTMLElement>('#mrm-preview-panel')!;
        assert.equal(panel.getAttribute('role'), 'tabpanel');
        assert.equal(panel.getAttribute('aria-labelledby'), 'mrm-tab-ipynb');
        tabs[0].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(panel.getAttribute('aria-labelledby'), 'mrm-tab-python');

        // Batch sweep filters NaN, Infinity, negative subhalo IDs, and caps at 256 targets; Enter compiles
        tabs[2].click();
        const targetsInp = modal.el.querySelector<HTMLInputElement>('[data-batch-targets]')!;
        const overList = ['NaN', 'Infinity', '-5', '42', ...Array.from({ length: 270 }, (_, i) => String(i + 1))];
        targetsInp.value = overList.join(', ');
        targetsInp.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event,
        );
        await new Promise((r) => setTimeout(r, 25));

        const sentTargets = (lastBatchBody as { targets?: unknown[] } | null)?.targets ?? [];
        assert.equal(sentTargets.length, 256);
        assert.equal(sentTargets[0], 42);
        assert.equal(
          sentTargets.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0),
          true,
        );

        // Batch format toggle updates aria-pressed
        const ipynbFmtBtn = modal.el.querySelector<HTMLButtonElement>('[data-batch-fmt="ipynb"]')!;
        ipynbFmtBtn.click();
        assert.equal(
          modal.el.querySelector<HTMLButtonElement>('[data-batch-fmt="ipynb"]')?.getAttribute('aria-pressed'),
          'true',
        );
        assert.equal(
          modal.el.querySelector<HTMLButtonElement>('[data-batch-fmt="python"]')?.getAttribute('aria-pressed'),
          'false',
        );

        assertCleanUiTaste(modal.el.innerHTML);

        // Escape closes and restores focus to opener
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.isOpen(), false);
        assert.equal(document.activeElement, opener);

        // Parameter parser sanity checks
        assert.equal(parseMacroParamInputValue('NaN', 'float').ok, false);
        assert.equal(parseMacroParamInputValue('-Infinity', 'float').ok, false);
        assert.equal(parseMacroParamInputValue('9007199254740993', 'integer').ok, false);
        assert.deepEqual(parseMacroParamInputValue('0', 'boolean'), { ok: true, value: false });
      } finally {
        modal.destroy();
        restoreFetch();
      }
    });
  });
});
