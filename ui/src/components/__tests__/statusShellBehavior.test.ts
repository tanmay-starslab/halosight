import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { createLazyBgActivityController } from '../../lib/bgActivityLazy';
import { createToastController } from '../../lib/toastController';
import { installUnifiedTooltip, unifiedTooltip } from '../../lib/unifiedTooltip';
import { createActivityStore, type ActivitySnapshot } from '../../state/activityStore';
import { macroStore } from '../../state/macroStore';
import { settingsStore } from '../../state/settings';
import { store } from '../../state/store';
import { workspaceRouter } from '../../state/workspaceRouter';
import { BackgroundActivityDrawer } from '../BackgroundActivityDrawer';
import { PerfHud, trimRendererString } from '../PerfHud';
import { StatusBar } from '../StatusBar';

function mockJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
}

describe('R17 ui.shell.status DOM behavioral coverage (happy-dom)', () => {
  it('StatusBar renders all 4 workspaces and updates telemetry & command states in place without dropping focus', async () => {
    await withDom(async ({ window, document }) => {
      const prevWs = workspaceRouter.getActive();
      const prevTelemetry = { ...store.get().telemetry };
      const prevLayers = { ...store.get().layers };
      const prevScale = store.get().activeObject.scale;

      workspaceRouter.setActive('cgm', { updateUrl: false });
      const statusBar = new StatusBar({
        onOpenPerfProfiler: () => {},
        onTogglePerfHud: () => {},
      });
      document.body.appendChild(statusBar.el);

      try {
        // 1. CGM workspace: FPS updates preserve DOM node identity and focus
        const gpuBefore = statusBar.el.querySelector('[data-slot="gpu-fps"]');
        const virialBefore = statusBar.el.querySelector<HTMLButtonElement>(
          '[data-sb-cmd="toggle-virial"]',
        );
        assert.ok(gpuBefore && virialBefore);
        virialBefore.focus();
        assert.equal(document.activeElement, virialBefore);

        statusBar.setTelemetry({
          fps: 58,
          renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)',
        });
        assert.equal(
          statusBar.el.querySelector('[data-slot="gpu-fps"]'),
          gpuBefore,
          'FPS update must preserve gpu-fps DOM element identity',
        );
        assert.equal(
          statusBar.el.querySelector('[data-sb-cmd="toggle-virial"]'),
          virialBefore,
          'FPS update must preserve toggle-virial DOM element identity',
        );
        assert.equal(document.activeElement, virialBefore);
        assert.equal(
          statusBar.el.querySelector('[data-slot="gpu-renderer-short"]')?.textContent,
          'Apple M3 Pro',
        );

        virialBefore.click();
        assert.equal(
          statusBar.el.querySelector('[data-sb-cmd="toggle-virial"]'),
          virialBefore,
          'toggle-virial click must preserve button identity and focus',
        );
        assert.equal(document.activeElement, virialBefore);

        // 2. 2D Maps (fits) workspace: axis, live-sync, pv-slit preserve focus
        statusBar.setActiveWorkspace('fits');
        const axisBtn = statusBar.el.querySelector<HTMLButtonElement>('[data-sb-cmd="cycle-axis"]')!;
        const liveSyncBtn = statusBar.el.querySelector<HTMLButtonElement>(
          '[data-sb-cmd="toggle-live-sync"]',
        )!;
        const pvSlitBtn = statusBar.el.querySelector<HTMLButtonElement>(
          '[data-sb-cmd="toggle-pv-slit"]',
        )!;
        assert.ok(axisBtn && liveSyncBtn && pvSlitBtn);

        axisBtn.focus();
        axisBtn.click();
        assert.equal(document.activeElement, axisBtn);
        assert.match(axisBtn.textContent ?? '', /Axis XZ/);

        liveSyncBtn.focus();
        liveSyncBtn.click();
        assert.equal(document.activeElement, liveSyncBtn);
        assert.equal(liveSyncBtn.getAttribute('aria-pressed'), 'false');

        pvSlitBtn.focus();
        pvSlitBtn.click();
        assert.equal(document.activeElement, pvSlitBtn);
        assert.equal(pvSlitBtn.getAttribute('aria-pressed'), 'true');

        // 3. Spectra workspace: toggle-spectra-frame preserves focus
        statusBar.setActiveWorkspace('spectra');
        const frameBtn = statusBar.el.querySelector<HTMLButtonElement>(
          '[data-sb-cmd="toggle-spectra-frame"]',
        )!;
        assert.ok(frameBtn);
        frameBtn.focus();
        frameBtn.click();
        assert.equal(document.activeElement, frameBtn);

        // 4. Studio workspace: macroStore updates preserve focus + Perf button ARIA sync
        statusBar.setActiveWorkspace('studio');
        const macroBtn = statusBar.el.querySelector<HTMLButtonElement>(
          '[data-sb-cmd="open-macro-recorder"]',
        )!;
        assert.ok(macroBtn);
        macroBtn.focus();
        macroStore.start('Test macro');
        assert.equal(document.activeElement, macroBtn);
        assert.equal(macroBtn.getAttribute('aria-pressed'), 'true');
        macroStore.stop();
        assert.equal(document.activeElement, macroBtn);
        assert.equal(macroBtn.getAttribute('aria-pressed'), 'false');

        const perfBtn = statusBar.getPerfTriggerEl();
        assert.equal(perfBtn.getAttribute('aria-pressed'), 'false');
        statusBar.setPerfActive(true);
        assert.equal(perfBtn.getAttribute('aria-pressed'), 'true');
        assert.equal(perfBtn.classList.contains('active'), true);
        statusBar.setPerfActive(false);
        assert.equal(perfBtn.getAttribute('aria-pressed'), 'false');

        // 5. UnifiedTooltip stays connected on StatusBar in-place update & hides when detached
        const prevDelay = settingsStore.get().tooltipDelayMs;
        settingsStore.update({ tooltipDelayMs: 120 });
        installUnifiedTooltip();
        try {
          statusBar.setActiveWorkspace('cgm');
          const gpuSlot = statusBar.el.querySelector<HTMLElement>('[data-slot="gpu-fps"]')!;
          gpuSlot.getBoundingClientRect = () =>
            ({
              left: 60,
              top: 860,
              right: 180,
              bottom: 884,
              width: 120,
              height: 24,
              x: 60,
              y: 860,
              toJSON: () => ({}),
            }) as DOMRect;
          gpuSlot.dispatchEvent(
            new window.MouseEvent('pointerover', { bubbles: true }) as unknown as Event,
          );
          await new Promise((r) => setTimeout(r, 160));
          const tipEl = document.getElementById('cgs-unified-tooltip')!;
          assert.equal(tipEl.getAttribute('aria-hidden'), 'false');

          statusBar.setTelemetry({ fps: 42, renderer: 'Apple M3 Pro' });
          await flushMicrotasks();
          assert.equal(gpuSlot.isConnected, true);
          assert.equal(tipEl.getAttribute('aria-hidden'), 'false');
          assert.match(tipEl.textContent ?? '', /42 fps/);

          // Removing an anchor hides its active tooltip via MutationObserver
          gpuSlot.remove();
          await flushMicrotasks();
          assert.equal(tipEl.getAttribute('aria-hidden'), 'true');
        } finally {
          unifiedTooltip.dispose();
          settingsStore.update({ tooltipDelayMs: prevDelay });
        }
      } finally {
        statusBar.destroy();
        workspaceRouter.setActive(prevWs, { updateUrl: false });
        store.updateTelemetry(prevTelemetry);
        store.updateLayers(prevLayers);
        store.patch({ activeObject: { ...store.get().activeObject, scale: prevScale } });
      }
    });
  });

  it('createLazyBgActivityController cleans up and re-arms on import rejection and mounts on retry', async () => {
    await withDom(async ({ document }) => {
      let intervalClears = 0;
      const localStore = createActivityStore({
        pollIntervalMs: 2500,
        fetchImpl: async () => mockJson({}),
        setIntervalImpl: () => 42 as unknown as ReturnType<typeof setInterval>,
        clearIntervalImpl: () => {
          intervalClears += 1;
        },
      });
      const statusBar = new StatusBar();
      document.body.appendChild(statusBar.el);

      let shouldFail = true;
      let loadAttempts = 0;
      const errors: string[] = [];

      const ctrl = createLazyBgActivityController({
        store: localStore,
        root: document.body,
        loadDrawer: async () => {
          loadAttempts += 1;
          if (shouldFail) {
            throw new Error('chunk 404');
          }
          return { BackgroundActivityDrawer };
        },
        getTriggerEl: () => statusBar.getActivityTriggerEl(),
        onError: (err) => errors.push(err instanceof Error ? err.message : String(err)),
      });

      try {
        localStore.open();
        await flushMicrotasks();

        assert.equal(loadAttempts, 1);
        assert.deepEqual(errors, ['chunk 404']);
        assert.equal(localStore.get().isOpen, false, 'Failed lazy load must close activityStore');
        assert.equal(intervalClears, 1, 'Failed lazy load must stop polling interval');
        assert.equal(ctrl.getDrawerEl(), undefined);

        // Retry succeeds once chunk loads
        shouldFail = false;
        localStore.open();
        await flushMicrotasks();

        assert.equal(loadAttempts, 2);
        assert.equal(localStore.get().isOpen, true);
        assert.ok(ctrl.getDrawerEl()?.isConnected, 'Drawer must mount on retry');
      } finally {
        ctrl.dispose();
        localStore.dispose();
        statusBar.destroy();
      }
    });
  });

  it('BackgroundActivityDrawer handles Explorer chip toggle without re-opening, preserves clear-timings focus, renders diagnostics/overflow/a11y, and clears offline counts', async () => {
    await withDom(async ({ window, document }) => {
      let pollMode: 'populated' | 'unchanged' | 'offline' = 'populated';
      let pollCount = 0;
      const localStore = createActivityStore({
        pollIntervalMs: 60_000,
        fetchImpl: async (input) => {
          const url = String(input);
          if (pollMode === 'offline') {
            throw new Error('offline');
          }
          if (url.endsWith('/api/telemetry')) {
            return mockJson({
              engine_mode: 'native-kdtree-rayon',
              cpu_cores: 16,
              rss_mb: 256,
              ram_used_mb: 256,
              ram_total_mb: 1024,
              local_viz_hits: 9,
              local_viz_misses: 1,
              local_viz_entries: 12,
              local_viz_bytes: 4096,
            });
          }
          if (url.endsWith('/api/tng/spectra/archive/status')) {
            const jobs = [
              ...Array.from({ length: 5 }, (_, i) => ({
                job_id: `term-${i}`,
                filename: `archive_${i}.hdf5`,
                sim: 'TNG50-1',
                snapshot: 90 + i,
                status: i === 0 ? 'failed' : 'completed',
                bytes_downloaded: 400,
                total_bytes: 1000,
                error: i === 0 ? '<script>bad</script> checksum mismatch' : null,
                updated_unix_s: 1_700_000_100 + i,
              })),
              {
                job_id: 'active-6',
                filename: 'active_priority.hdf5',
                sim: 'TNG100-1',
                snapshot: 99,
                status: 'downloading',
                bytes_downloaded: 500,
                total_bytes: 1000,
                error: null,
                updated_unix_s: 1_700_000_001,
              },
            ];
            return mockJson({ jobs });
          }
          if (url.endsWith('/api/ai/tasks')) {
            pollCount += 1;
            const tasks = [
              ...Array.from({ length: 5 }, (_, i) => ({
                id: `task-term-${i}`,
                title: `Done Task ${i}`,
                status: i === 0 ? 'failed' : i === 1 ? 'cancelled' : 'completed',
                progress: i === 0 ? 55 : i === 1 ? 20 : 100,
                summary: i === 0 ? 'Solver diverged' : i === 1 ? 'User aborted' : 'OK',
                updated_at_ms: 1_700_000_500_000 - i,
              })),
              {
                id: 'task-active',
                title: 'Active Voigt Fit',
                status: 'running',
                progress: 70,
                summary: 'Fitting sightline 3/5',
                updated_at_ms: 1_700_000_000_000,
              },
            ];
            return mockJson({ tasks });
          }
          return mockJson({}, 404);
        },
      });

      const statusBar = new StatusBar();
      document.body.appendChild(statusBar.el);

      // Sync StatusBar with localStore to verify offline LED/count clearing
      const unsubStatus = localStore.subscribe((snap: ActivitySnapshot) => {
        const led = statusBar.el.querySelector('[data-slot="activity-led"]')!;
        const count = statusBar.el.querySelector<HTMLElement>('[data-slot="activity-count"]')!;
        const active = snap.online ? snap.totalActiveCount : 0;
        led.classList.toggle('busy', active > 0);
        count.hidden = active === 0;
        if (active > 0) count.textContent = String(active);
      });

      // Simulated Explorer chip trigger outside drawer while in Explorer mode
      document.documentElement.setAttribute('data-ui-mode', 'explorer');
      const explorerChip = document.createElement('button');
      explorerChip.type = 'button';
      explorerChip.className = 'exp-activity-chip';
      explorerChip.setAttribute('data-action', 'toggle-activity');
      explorerChip.setAttribute('aria-controls', 'cgs-bg-activity-drawer');
      explorerChip.addEventListener('click', () => {
        localStore.toggle();
      });
      document.body.appendChild(explorerChip);

      const drawer = new BackgroundActivityDrawer(localStore);
      drawer.attachTrigger(statusBar.getActivityTriggerEl());
      document.body.appendChild(drawer.el);

      try {
        localStore.open();
        await flushMicrotasks();
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(localStore.get().isOpen, true);
        assert.equal(drawer.el.hidden, false);

        // All progressbar elements must have accessible names
        const bars = Array.from(drawer.el.querySelectorAll('[role="progressbar"]'));
        assert.ok(bars.length >= 4);
        for (const bar of bars) {
          const label = bar.getAttribute('aria-label')?.trim() ?? '';
          assert.ok(label.length > 0, 'Every role="progressbar" must have an aria-label');
        }

        // Active items sorted ahead of terminal items & overflow note shown beyond 5
        const archiveNames = Array.from(
          drawer.el.querySelectorAll('.bg-act-section:nth-of-type(3) .bg-act-row-name'),
        ).map((el) => el.textContent);
        assert.equal(archiveNames[0], 'active_priority.hdf5');
        assert.match(drawer.el.textContent ?? '', /Showing 5 of 6/);

        // Failed job error & task summary rendered safely + distinct err/cancelled classes
        assert.ok(drawer.el.querySelector('.bg-act-status.err'));
        assert.ok(drawer.el.querySelector('.bg-act-bar-fill.err'));
        assert.ok(drawer.el.querySelector('.bg-act-status.cancelled'));
        assert.ok(drawer.el.querySelector('.bg-act-bar-fill.cancelled'));
        assert.match(drawer.el.textContent ?? '', /<script>bad<\/script> checksum mismatch/);
        assert.equal(drawer.el.querySelector('script'), null, 'Must HTML-escape job.error');
        assert.match(drawer.el.textContent ?? '', /Solver diverged/);
        assert.match(drawer.el.textContent ?? '', /User aborted/);

        // Focus clear-timings and run a poll: must preserve button identity & focus
        const clearBtnBefore = drawer.el.querySelector<HTMLButtonElement>(
          '[data-action="clear-timings"]',
        )!;
        clearBtnBefore.focus();
        assert.equal(document.activeElement, clearBtnBefore);

        pollMode = 'unchanged';
        await localStore.pollNow();
        assert.ok(pollCount >= 2);
        const clearBtnAfter = drawer.el.querySelector<HTMLButtonElement>(
          '[data-action="clear-timings"]',
        )!;
        assert.equal(document.activeElement, clearBtnAfter, 'Poll must not drop focus on clear-timings');

        // Explorer chip pointerdown + click must close cleanly without re-opening
        explorerChip.dispatchEvent(
          new window.PointerEvent('pointerdown', { bubbles: true }) as unknown as Event,
        );
        explorerChip.click();
        assert.equal(
          localStore.get().isOpen,
          false,
          'Explorer chip click must close drawer instead of pointerdown+click race re-opening it',
        );

        // Re-open, then Escape restores focus to visible Explorer chip (not hidden StatusBar button)
        localStore.open();
        await flushMicrotasks();
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(localStore.get().isOpen, false);
        assert.equal(document.activeElement, explorerChip);

        // Offline transition clears active counts & StatusBar busy LED
        localStore.open();
        await flushMicrotasks();
        pollMode = 'offline';
        await localStore.pollNow();
        assert.equal(localStore.get().online, false);
        assert.equal(localStore.get().totalActiveCount, 0);
        assert.equal(
          statusBar.el.querySelector('[data-slot="activity-led"]')?.classList.contains('busy'),
          false,
        );
        assert.equal(
          statusBar.el.querySelector<HTMLElement>('[data-slot="activity-count"]')?.hidden,
          true,
        );
      } finally {
        unsubStatus();
        drawer.dispose();
        localStore.dispose();
        statusBar.destroy();
        explorerChip.remove();
        document.documentElement.removeAttribute('data-ui-mode');
      }
    });
  });

  it('PerfHud formats ANGLE GPU strings, handles fps: 0, pauses fallback RAF during fresh telemetry, and cleans up on destroy', async () => {
    await withDom(async ({ window, document }) => {
      assert.equal(
        trimRendererString('ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)'),
        'Apple M3 Pro',
      );
      assert.equal(
        trimRendererString('ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'),
        'Intel Iris Xe',
      );
      assert.equal(
        trimRendererString('ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)'),
        'GeForce RTX 4090',
      );
      assert.equal(
        trimRendererString('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)'),
        'SwiftShader Device',
      );

      let rafCalls = 0;
      let cancelCalls = 0;
      let nextRafId = 1;
      window.requestAnimationFrame = (() => {
        rafCalls += 1;
        return nextRafId++;
      }) as unknown as typeof window.requestAnimationFrame;
      window.cancelAnimationFrame = (() => {
        cancelCalls += 1;
      }) as unknown as typeof window.cancelAnimationFrame;

      const hud = new PerfHud();
      document.body.appendChild(hud.el);
      const visEvents: boolean[] = [];
      hud.onVisibilityChange((v) => visEvents.push(v));
      hud.onVisibilityChange(() => {
        throw new Error('listener error');
      });

      try {
        hud.setVisible(true);
        assert.deepEqual(visEvents, [true]);
        assert.equal(rafCalls, 1, 'Starts fallback RAF when no iframe telemetry yet');

        // Fresh iframe telemetry with fps: 0 must update display to 0 FPS and stop fallback RAF
        hud.updateGpuTelemetry({
          fps: 0,
          frameMs: 0,
          renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)',
        });
        assert.equal(hud.el.querySelector('[data-slot="perf-fps"]')?.textContent, '0 FPS');
        assert.equal(hud.el.querySelector('[data-slot="perf-framems"]')?.textContent, '0.0 ms');
        assert.equal(hud.el.querySelector('[data-slot="perf-renderer"]')?.textContent, 'Apple M3 Pro');
        assert.equal(cancelCalls, 1, 'Fallback RAF must stop once fresh iframe telemetry arrives');

        const rafCountAfterTelemetry = rafCalls;
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(rafCalls, rafCountAfterTelemetry, 'Must not schedule RAF while iframe telemetry is fresh');

        hud.setVisible(false);
        assert.deepEqual(visEvents, [true, false]);
        assert.equal(hud.el.hidden, true);
      } finally {
        hud.destroy();
        assert.equal(hud.el.isConnected, false);
      }
    });
  });

  it('createToastController guards CSS failure, stacks concurrent toasts cleanly, auto-dismisses, and cgs-toast.css clamps long text', async () => {
    await withDom(async ({ document }) => {
      let allowCss = false;
      const showToast = createToastController(document.body, {
        durationMs: 120,
        maxVisible: 3,
        loadCss: async () => {
          if (!allowCss) throw new Error('css load failed');
        },
      });

      // 1. CSS failure does not show unstyled .cgs-toast
      showToast('Should stay hidden', 'no css');
      await flushMicrotasks();
      assert.equal(document.querySelectorAll('.cgs-toast.visible').length, 0);

      // 2. Retry succeeds once CSS loads, sets ARIA attributes, and stacks up to 3
      allowCss = true;
      showToast('First toast', 'sub 1');
      await flushMicrotasks();
      showToast('Second toast', 'sub 2');
      showToast('Third toast', 'sub 3');

      const visibleToasts = Array.from(document.querySelectorAll<HTMLElement>('.cgs-toast.visible'));
      assert.equal(visibleToasts.length, 3);
      assert.equal(visibleToasts[0].getAttribute('role'), 'status');
      assert.equal(visibleToasts[0].getAttribute('aria-live'), 'polite');
      assert.equal(visibleToasts[0].getAttribute('aria-atomic'), 'true');
      assert.equal(visibleToasts[1].style.getPropertyValue('--cgs-toast-offset'), '44px');

      // 4th concurrent toast evicts oldest to stay capped at 3
      showToast('Fourth toast');
      const capped = Array.from(document.querySelectorAll<HTMLElement>('.cgs-toast.visible'));
      assert.equal(capped.length, 3);
      assert.match(capped[2].textContent ?? '', /Fourth toast/);

      // Auto-dismiss cleans up visible toasts
      await new Promise((r) => setTimeout(r, 170));
      assert.equal(document.querySelectorAll('.cgs-toast.visible').length, 0);

      // 3. CSS ellipsis clamping & overflow guard
      const css = readFileSync(resolve(process.cwd(), 'src/styles/cgs-toast.css'), 'utf8');
      const toastRule = css.match(/\.cgs-toast\s*\{[^}]*\}/)?.[0] ?? '';
      const textRule = css.match(/\.cgs-toast-text\s*\{[^}]*\}/)?.[0] ?? '';
      assert.match(toastRule, /overflow:\s*hidden;/);
      assert.match(textRule, /min-width:\s*0;/);
      assert.match(textRule, /overflow:\s*hidden;/);
      assert.match(textRule, /text-overflow:\s*ellipsis;/);
    });
  });
});
