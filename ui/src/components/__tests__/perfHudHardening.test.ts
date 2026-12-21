import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { PerfHud, type GpuTelemetryData } from '../PerfHud';

const NO_BAD_NUMBER = /\b(NaN|Infinity|-Infinity|undefined|null)\b/;

describe('PerfHud hardening', () => {
  it('guards NaN, Infinity, negative, zero, and subnormal FPS or frameMs without leaking bad strings', async () => {
    await withDom(async ({ window, document }) => {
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
      try {
        hud.setVisible(true);
        const rafAfterShow = rafCalls;
        assert.equal(rafAfterShow, 1);

        // Null/non-object payloads at runtime must be ignored without throwing
        hud.updateGpuTelemetry(null as unknown as GpuTelemetryData);
        hud.updateGpuTelemetry(undefined as unknown as GpuTelemetryData);
        hud.updateGpuTelemetry('bad' as unknown as GpuTelemetryData);

        // All non-finite / negative timing must not suppress fallback RAF or overwrite valid readouts
        hud.updateGpuTelemetry({ fps: Number.NaN, frameMs: Number.POSITIVE_INFINITY, renderer: '' });
        hud.updateGpuTelemetry({ fps: Number.NEGATIVE_INFINITY, frameMs: -12, renderer: '' });
        assert.equal(cancelCalls, 0, 'invalid timing must not cancel fallback RAF');
        assert.equal(hud.el.querySelector('[data-slot="perf-fps"]')?.textContent, '60 FPS');
        assert.equal(hud.el.querySelector('[data-slot="perf-framems"]')?.textContent, '16.7 ms');

        // Zero frameMs with NaN fps must not divide by zero into Infinity FPS
        hud.updateGpuTelemetry({ fps: Number.NaN, frameMs: 0, renderer: '' });
        assert.equal(hud.el.querySelector('[data-slot="perf-fps"]')?.textContent, '60 FPS');
        assert.equal(hud.el.querySelector('[data-slot="perf-framems"]')?.textContent, '0.0 ms');

        // Finite frameMs with NaN fps derives finite FPS
        hud.updateGpuTelemetry({ fps: Number.NaN, frameMs: 50, renderer: '' });
        assert.equal(hud.el.querySelector('[data-slot="perf-fps"]')?.textContent, '20 FPS');
        assert.equal(hud.el.querySelector('[data-slot="perf-framems"]')?.textContent, '50.0 ms');

        // Zero fps with NaN frameMs yields 0 FPS and 0.0 ms
        hud.updateGpuTelemetry({ fps: 0, frameMs: Number.NaN, renderer: '' });
        assert.equal(hud.el.querySelector('[data-slot="perf-fps"]')?.textContent, '0 FPS');
        assert.equal(hud.el.querySelector('[data-slot="perf-framems"]')?.textContent, '0.0 ms');

        // Subnormal positive fps whose 1000/fps overflows to Infinity renders em-dash ms
        hud.updateGpuTelemetry({ fps: 1e-320, frameMs: Number.NaN, renderer: '' });
        assert.equal(hud.el.querySelector('[data-slot="perf-fps"]')?.textContent, '0 FPS');
        assert.equal(hud.el.querySelector('[data-slot="perf-framems"]')?.textContent, '— ms');

        // Subnormal positive frameMs whose 1000/frameMs overflows to Infinity leaves fps finite
        hud.updateGpuTelemetry({ fps: Number.NaN, frameMs: 1e-320, renderer: '' });
        assert.equal(hud.el.querySelector('[data-slot="perf-fps"]')?.textContent, '0 FPS');
        assert.equal(hud.el.querySelector('[data-slot="perf-framems"]')?.textContent, '0.0 ms');

        // Non-finite server latencies and memory reset to em-dash placeholders
        hud.updateMemoryMb(512);
        hud.updateServerLatencies(12.3, 4.5);
        assert.equal(hud.el.querySelector('[data-slot="perf-mem"]')?.textContent, 'Mem 512 MB');
        assert.equal(hud.el.querySelector('[data-slot="perf-ray"]')?.textContent, 'Ray 12.3 ms');
        assert.equal(hud.el.querySelector('[data-slot="perf-vox"]')?.textContent, 'Vox 4.5 ms');

        hud.updateMemoryMb(Number.NaN);
        hud.updateServerLatencies(Number.POSITIVE_INFINITY, -1);
        assert.equal(hud.el.querySelector('[data-slot="perf-mem"]')?.textContent, 'Mem —');
        assert.equal(hud.el.querySelector('[data-slot="perf-ray"]')?.textContent, 'Ray —');
        assert.equal(hud.el.querySelector('[data-slot="perf-vox"]')?.textContent, 'Vox —');

        // Corrupted internal frameMs/fps fields still render safely
        const priv = hud as unknown as { fps: number; frameMs: number; syncDisplay: () => void };
        priv.fps = Number.NaN;
        priv.frameMs = Number.NEGATIVE_INFINITY;
        priv.syncDisplay();
        assert.equal(hud.el.querySelector('[data-slot="perf-fps"]')?.textContent, '0 FPS');
        assert.equal(hud.el.querySelector('[data-slot="perf-framems"]')?.textContent, '— ms');

        assert.doesNotMatch(hud.el.textContent ?? '', NO_BAD_NUMBER);
      } finally {
        hud.destroy();
      }
    });
  });

  it('sanitizes renderer strings against HTML markup and control characters', async () => {
    await withDom(async ({ document }) => {
      const hud = new PerfHud();
      document.body.appendChild(hud.el);
      try {
        hud.setVisible(true);
        const untrusted = '  <b>Renderer</b>\n\r\t"test"  ';
        hud.updateGpuTelemetry({ fps: 60, frameMs: 16.7, renderer: untrusted });

        const rendererEl = hud.el.querySelector('[data-slot="perf-renderer"]')!;
        assert.equal(rendererEl.querySelectorAll('*').length, 0, 'renderer slot must not parse HTML');
        const tip = rendererEl.getAttribute('data-tooltip') ?? '';
        assert.ok(!/[\r\n\t]/.test(tip), 'data-tooltip must strip control characters');
        assert.ok(tip.startsWith('WebGL2 Renderer: '), 'tooltip prefix preserved');

        // Extremely long renderer string is bounded in data-tooltip
        hud.updateGpuTelemetry({ fps: 60, frameMs: 16.7, renderer: 'G'.repeat(600) });
        const longTip = rendererEl.getAttribute('data-tooltip') ?? '';
        assert.ok(longTip.length <= 280, `tooltip length should be bounded, got ${longTip.length}`);

        // Truncating at 256 chars never leaves a trailing lone UTF-16 high surrogate
        hud.updateGpuTelemetry({
          fps: 60,
          frameMs: 16.7,
          renderer: `${'G'.repeat(255)}\uD83D\uDE80`,
        });
        const surrTip = (rendererEl.getAttribute('data-tooltip') ?? '').replace('WebGL2 Renderer: ', '');
        assert.equal(surrTip.length, 255);
        assert.ok(!/[\uD800-\uDBFF]$/.test(surrTip), 'must not end with lone high surrogate');
      } finally {
        hud.destroy();
      }
    });
  });

  it('cleans up close button listener, RAF, expiry timer, and post-destroy updates/listeners', async () => {
    await withDom(async ({ window, document }) => {
      let rafCb: FrameRequestCallback | null = null;
      let cancelCalls = 0;
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const clearedTimers = new Set<unknown>();
      const scheduledTimers = new Set<unknown>();

      window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafCb = cb;
        return 42;
      }) as unknown as typeof window.requestAnimationFrame;
      window.cancelAnimationFrame = (() => {
        cancelCalls += 1;
      }) as unknown as typeof window.cancelAnimationFrame;

      globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        const id = origSetTimeout(fn, ms, ...args);
        if (typeof ms === 'number' && ms >= 1000) scheduledTimers.add(id);
        return id;
      }) as unknown as typeof setTimeout;
      globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
        if (id !== undefined) clearedTimers.add(id);
        return origClearTimeout(id);
      }) as unknown as typeof clearTimeout;

      try {
        const hud = new PerfHud();
        document.body.appendChild(hud.el);
        const closeBtn = hud.el.querySelector<HTMLButtonElement>('[data-action="close-perf-hud"]')!;
        const visEvents: boolean[] = [];
        hud.onVisibilityChange((v) => visEvents.push(v));

        // Close button works before destroy
        hud.setVisible(true);
        assert.equal(hud.isVisible(), true);
        closeBtn.click();
        assert.equal(hud.isVisible(), false);
        assert.deepEqual(visEvents, [true, false]);

        // Re-open, trigger NaN RAF timestamp guard, schedule expiry timer, then destroy
        hud.setVisible(true);
        assert.ok(rafCb, 'expected fallback RAF callback');
        (rafCb as FrameRequestCallback)(Number.NaN);
        assert.doesNotMatch(hud.el.textContent ?? '', NO_BAD_NUMBER);

        hud.updateGpuTelemetry({ fps: 60, frameMs: 16.7, renderer: 'Apple M3' });
        assert.ok(scheduledTimers.size >= 1, 'expected expiry timer to be scheduled');

        const cancelBeforeDestroy = cancelCalls;
        hud.destroy();
        // Idempotent second destroy does not throw or double-cancel
        hud.destroy();
        assert.equal(cancelCalls, cancelBeforeDestroy);
        for (const id of scheduledTimers) {
          assert.ok(clearedTimers.has(id), 'expiry timer must be cleared on destroy');
        }
        assert.equal(hud.el.isConnected, false);

        // Post-destroy mutations and listener registrations are no-ops
        let lateCalled = false;
        const unsub = hud.onVisibilityChange(() => {
          lateCalled = true;
        });
        hud.updateMemoryMb(256);
        hud.updateServerLatencies(5, 6);
        hud.setVisible(true);
        closeBtn.click();
        unsub();
        assert.equal(lateCalled, false);
        assert.equal(hud.isVisible(), false);
        assert.equal(hud.el.querySelector('[data-slot="perf-mem"]')?.textContent, 'Mem —');
        assert.equal(hud.el.querySelector('[data-slot="perf-ray"]')?.textContent, 'Ray —');
      } finally {
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
      }
    });
  });
});
