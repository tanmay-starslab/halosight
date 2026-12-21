import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  AdaptiveLodModal,
  clampGradThreshold,
  clampLodDepth,
  clampSightlineBoost,
  clampVramBudgetMb,
} from '../AdaptiveLodModal';
import type { AdaptiveLodViewportState } from '../Viewport3D';

function makeMockManifest(overrides: Record<string, unknown> = {}) {
  return {
    source_label: 'TNG50-1 Halo 472',
    field: 'nH',
    refinement_mode: 'simulation_driven',
    max_depth: 4,
    brick_size: 16,
    padded_brick_size: 18,
    domain_center_kpc: [10, -5, 2],
    domain_half_size_kpc: 160,
    total_nodes: 42,
    leaf_nodes: 24,
    non_empty_leaf_nodes: 18,
    empty_leaf_nodes: 6,
    empty_space_skip_pct: 62.5,
    effective_uniform_resolution: 256,
    finest_voxel_kpc: 1.25,
    coarsest_voxel_kpc: 20.0,
    svo_vram_mb: 1.2,
    uniform_512_vram_mb: 128,
    uniform_1024_vram_mb: 1024,
    vram_savings_vs_512_pct: 99.1,
    vram_savings_vs_1024_pct: 99.9,
    build_ms: 4.2,
    cache_hit: false,
    level_histogram: [
      { depth: 0, total_nodes: 1, leaf_nodes: 0, non_empty_nodes: 1, empty_nodes: 0, voxel_size_kpc: 20, vram_mb: 0.01 },
      { depth: 4, total_nodes: 18, leaf_nodes: 18, non_empty_nodes: 18, empty_nodes: 0, voxel_size_kpc: 1.25, vram_mb: 1.19 },
    ],
    hotspots: [
      {
        node_id: 7,
        depth: 4,
        center_kpc: [48.0, -22.0, 11.0],
        half_size_kpc: 10.0,
        radius_kpc: 53.9,
        voxel_size_kpc: 1.25,
        peak_val: -1.4,
        gradient_score: 2.3,
        density_excess_dex: 1.8,
        filament_score: 0.72,
        is_off_center: true,
        classification: 'Off-Center Satellite',
      },
    ],
    wireframe_bricks: [
      {
        node_id: 7,
        depth: 4,
        center_kpc: [48.0, -22.0, 11.0],
        half_size_kpc: 10.0,
        gradient_score: 2.3,
        peak_val: -1.4,
        is_hotspot: true,
      },
    ],
    midplane_slice: {
      axis: 'z',
      resolution: 4,
      min_val: -6,
      max_val: -1,
      values: new Array(16).fill(-3),
    },
    origin_pinned_baseline: {
      total_nodes: 32,
      non_empty_leaf_nodes: 12,
      svo_vram_mb: 0.9,
      off_center_hotspot_radius_kpc: 53.9,
      adaptive_hotspot_dx_kpc: 1.25,
      origin_pinned_hotspot_dx_kpc: 5.0,
      off_center_resolution_gain: 4.0,
      midplane_slice: {
        axis: 'z',
        resolution: 4,
        min_val: -6,
        max_val: -1,
        values: new Array(16).fill(-4),
      },
    },
    ...overrides,
  };
}

function makeMockBricks() {
  return {
    source_label: 'TNG50-1 Halo 472',
    field: 'nH',
    refinement_mode: 'simulation_driven',
    domain_center_kpc: [10, -5, 2],
    domain_half_size_kpc: 160,
    total_non_empty_bricks: 18,
    frustum_visible_bricks: 12,
    frustum_culled_bricks: 6,
    frustum_cull_pct: 33.3,
    vram_budget_mb: 256,
    resident_vram_mb: 0.4,
    vram_budget_bytes: 256 * 1024 * 1024,
    resident_vram_bytes: 409600,
    evicted_count: 0,
    progressive_coarse_count: 2,
    fine_leaf_count: 10,
    beer_lambert_step_ref_kpc: 1.25,
    bricks: [],
    elapsed_ms: 1.1,
  };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 10));
}

describe('AdaptiveLodModal behavioral DOM tests (happy-dom)', () => {
  it('sets and updates aria-pressed on segmented controls, syncs field/maxDepth/vram/center, and avoids duplicate event dispatch', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        fetchCalls.push({ url, body });
        if (url.includes('/api/volume/svo-manifest')) {
          return new Response(
            JSON.stringify(
              makeMockManifest({
                field: String(body.field || 'nH'),
                max_depth: Number(body.max_depth || 4),
              }),
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify(makeMockBricks()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const syncedStates: AdaptiveLodViewportState[] = [];
        let windowEventCount = 0;
        let inspectedCount = 0;
        window.addEventListener('cgs:set-adaptive-lod', () => {
          windowEventCount++;
        });

        const modal = new AdaptiveLodModal({
          onSyncViewportLod: (st) => syncedStates.push(st),
          onInspectHotspot: () => {
            inspectedCount++;
          },
        });
        document.body.appendChild(modal.el);

        // Initial aria-pressed attributes on segmented controls
        assert.equal(
          modal.el.querySelector('[data-mode="simulation_driven"]')?.getAttribute('aria-pressed'),
          'true',
        );
        assert.equal(
          modal.el.querySelector('[data-mode="origin_pinned"]')?.getAttribute('aria-pressed'),
          'false',
        );
        assert.equal(
          modal.el.querySelector('[data-depth="4"]')?.getAttribute('aria-pressed'),
          'true',
        );
        assert.equal(
          modal.el.querySelector('[data-vram="256"]')?.getAttribute('aria-pressed'),
          'true',
        );

        modal.open();
        await flushMicrotasks();

        // Click segmented controls and verify aria-pressed updates
        modal.el.querySelector<HTMLButtonElement>('[data-mode="origin_pinned"]')?.click();
        assert.equal(
          modal.el.querySelector('[data-mode="origin_pinned"]')?.getAttribute('aria-pressed'),
          'true',
        );
        assert.equal(
          modal.el.querySelector('[data-mode="simulation_driven"]')?.getAttribute('aria-pressed'),
          'false',
        );

        modal.el.querySelector<HTMLButtonElement>('[data-depth="5"]')?.click();
        assert.equal(modal.el.querySelector('[data-depth="5"]')?.getAttribute('aria-pressed'), 'true');
        assert.equal(modal.el.querySelector('[data-depth="4"]')?.getAttribute('aria-pressed'), 'false');

        // Change field selector
        const fieldSel = modal.el.querySelector<HTMLSelectElement>('[data-input="field"]')!;
        fieldSel.value = 'T';
        fieldSel.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);
        await flushMicrotasks();

        // Enable 3D wireframe and verify field, maxDepth, brickSize, domainCenterKpc propagate
        modal.el.querySelector<HTMLButtonElement>('[data-action="toggle-wireframe"]')?.click();
        assert.equal(windowEventCount, 0, 'onSyncViewportLod must not duplicate window CustomEvent');
        const lastAfterWireframe = syncedStates[syncedStates.length - 1];
        assert.ok(lastAfterWireframe);
        assert.equal(lastAfterWireframe.wireframeEnabled, true);
        assert.equal(lastAfterWireframe.field, 'T');
        assert.equal(lastAfterWireframe.maxDepth, 5);
        assert.equal(lastAfterWireframe.brickSize, 16);
        assert.deepEqual(lastAfterWireframe.domainCenterKpc, [10, -5, 2]);
        assert.equal(lastAfterWireframe.vramBudgetMb, 256);

        // Changing VRAM budget while wireframe is enabled must sync updated vramBudgetMb to viewport
        const countBeforeVram = syncedStates.length;
        modal.el.querySelector<HTMLButtonElement>('[data-vram="512"]')?.click();
        assert.equal(modal.el.querySelector('[data-vram="512"]')?.getAttribute('aria-pressed'), 'true');
        assert.equal(modal.el.querySelector('[data-vram="256"]')?.getAttribute('aria-pressed'), 'false');
        assert.equal(syncedStates.length, countBeforeVram + 1);
        assert.equal(syncedStates[syncedStates.length - 1].vramBudgetMb, 512);

        // Clicking "Inspect in 3D" on a hotspot must sync once (no duplicate window event)
        const countBeforeInspect = syncedStates.length;
        modal.el.querySelector<HTMLButtonElement>('[data-inspect-hotspot="7"]')?.click();
        assert.equal(inspectedCount, 1);
        assert.equal(syncedStates.length, countBeforeInspect + 1);
        assert.equal(windowEventCount, 0);
        assert.equal(syncedStates[syncedStates.length - 1].focusHotspot?.node_id, 7);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('clamps empty, zero, negative, NaN, non-finite, and out-of-range LOD/budget parameters', () => {
    assert.equal(clampLodDepth(undefined), 4);
    assert.equal(clampLodDepth(''), 4);
    assert.equal(clampLodDepth('   '), 4);
    assert.equal(clampLodDepth(0), 4);
    assert.equal(clampLodDepth(-3), 4);
    assert.equal(clampLodDepth(Number.NaN), 4);
    assert.equal(clampLodDepth(Number.POSITIVE_INFINITY), 4);
    assert.equal(clampLodDepth(true), 4);
    assert.equal(clampLodDepth(1), 2);
    assert.equal(clampLodDepth(3.4), 3);
    assert.equal(clampLodDepth(40), 5);

    assert.equal(clampVramBudgetMb(undefined), 256);
    assert.equal(clampVramBudgetMb(''), 256);
    assert.equal(clampVramBudgetMb(0), 256);
    assert.equal(clampVramBudgetMb(-128), 256);
    assert.equal(clampVramBudgetMb(Number.NaN), 256);
    assert.equal(clampVramBudgetMb(32), 64);
    assert.equal(clampVramBudgetMb(4096), 512);
    assert.equal(clampVramBudgetMb('128'), 128);

    assert.equal(clampGradThreshold(0), 0.35);
    assert.equal(clampGradThreshold(-0.5), 0.35);
    assert.equal(clampGradThreshold(''), 0.35);
    assert.equal(clampGradThreshold(0.01), 0.1);
    assert.equal(clampGradThreshold(5.0), 1.2);

    assert.equal(clampSightlineBoost(0), 4.0);
    assert.equal(clampSightlineBoost(-2), 4.0);
    assert.equal(clampSightlineBoost(Number.NaN), 4.0);
    assert.equal(clampSightlineBoost(0.2), 1.0);
    assert.equal(clampSightlineBoost(99), 8.0);
  });

  it('closes on Escape, restores focus to opener, aborts in-flight requests on level switch, and cleans up listeners on destroy', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const manifestSignals: AbortSignal[] = [];
      const bricksSignals: AbortSignal[] = [];
      let resolveFirstBricks!: (r: Response) => void;
      let fetchCount = 0;

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        fetchCount++;
        const url = String(input);
        const signal = init?.signal as AbortSignal;
        if (url.includes('/api/volume/svo-manifest')) {
          manifestSignals.push(signal);
          return Promise.resolve(
            new Response(
              JSON.stringify(
                makeMockManifest({
                  elapsed_ms: Number.NaN,
                  level_histogram: undefined,
                  midplane_slice: { axis: 'z', resolution: 0, min_val: 0, max_val: 0, values: [] },
                }),
              ),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        bricksSignals.push(signal);
        if (bricksSignals.length === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstBricks = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify(makeMockBricks()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open LOD';
        document.body.appendChild(opener);
        opener.focus();

        let closeCount = 0;
        let inspectCount = 0;
        const modal = new AdaptiveLodModal({
          onClose: () => {
            closeCount++;
          },
          onInspectHotspot: () => {
            inspectCount++;
          },
        });
        document.body.appendChild(modal.el);

        modal.open();
        await flushMicrotasks();
        assert.equal(modal.isOpen(), true);
        assert.equal(bricksSignals.length, 1);
        assert.equal(bricksSignals[0].aborted, false);

        // Switching depth must abort the previous bricks request immediately, even before the new manifest finishes.
        modal.el.querySelector<HTMLButtonElement>('[data-depth="5"]')?.click();
        assert.equal(bricksSignals[0].aborted, true, 'level switch must abort stale bricks fetch');
        resolveFirstBricks(new Response(JSON.stringify(makeMockBricks()), { status: 200 }));
        await flushMicrotasks();

        // Missing/NaN elapsed_ms must not emit "SVO error" or "NaN".
        const statusText = modal.el.querySelector('[data-slot="status-text"]')?.textContent ?? '';
        assert.equal(statusText.includes('NaN'), false);
        assert.equal(statusText.includes('SVO error'), false);

        // Start a fresh in-flight fetch (depth=3), then press Escape before it resolves to verify immediate abort.
        modal.el.querySelector<HTMLButtonElement>('[data-depth="3"]')?.click();
        const inFlightManifestSignal = manifestSignals[manifestSignals.length - 1];
        assert.equal(inFlightManifestSignal.aborted, false);
        const esc = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.dispatchEvent(esc as unknown as Event);
        assert.equal(inFlightManifestSignal.aborted, true, 'Escape close must abort in-flight manifest fetch');
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 1);
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(document.activeElement, opener, 'Escape close must restore focus to opener');

        // Re-open with an invalid data-depth attribute and verify it clamps safely instead of overflowing 1 << d.
        const depthBtn = modal.el.querySelector<HTMLButtonElement>('[data-depth="5"]')!;
        depthBtn.dataset.depth = '40';
        const fetchesBeforeClamp = fetchCount;
        modal.open();
        await flushMicrotasks();
        depthBtn.click();
        assert.equal(modal.el.querySelector('[data-slot="depth-val"]')?.textContent, 'L5 (512³)');
        assert.ok(fetchCount > fetchesBeforeClamp);
        await flushMicrotasks();

        // Destroy detaches listeners, is idempotent, and blocks subsequent open() calls.
        const fetchesBeforeDestroy = fetchCount;
        const closesBeforeDestroy = closeCount;
        modal.destroy();
        modal.destroy();
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, closesBeforeDestroy + 1, 'destroy closes open modal once and second destroy is a no-op');
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(closeCount, closesBeforeDestroy + 1, 'Escape listener must be detached on destroy');
        modal.el.querySelector<HTMLButtonElement>('[data-depth="3"]')?.click();
        modal.el.querySelector<HTMLButtonElement>('[data-inspect-hotspot="7"]')?.click();
        assert.equal(inspectCount, 0, 'delegated hotspot listener must be removed on destroy');
        assert.equal(fetchCount, fetchesBeforeDestroy, 'destroyed modal must not fetch on button click');

        modal.open();
        await flushMicrotasks();
        assert.equal(modal.isOpen(), false, 'open() after destroy() must be a no-op');
        assert.equal(fetchCount, fetchesBeforeDestroy, 'open() after destroy() must not start fetches');
        assert.ok(manifestSignals.length >= 2);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('guards blank hotspot ids, huge/non-finite max_depth, fractional/NaN brick/level depths, and null hotspots', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const zeroHotspot = {
        node_id: 0,
        morton_key: 0,
        depth: 2,
        center_kpc: [12, -8, 0],
        half_size_kpc: 10,
        radius_kpc: 14.4,
        voxel_size_kpc: 2.5,
        peak_val: -1.1,
        gradient_score: 1.9,
        cell_count: 32,
        is_off_center: true,
        classification: 'Origin Satellite',
      };
      const malformedManifest = makeMockManifest({
        max_depth: 1e9,
        hotspots: [null, zeroHotspot],
        level_histogram: [
          { depth: Number.NaN, total_nodes: 1, leaf_nodes: 1, non_empty_leaves: 1, empty_leaves: 0, voxel_size_kpc: 20, vram_mb: 0.1 },
          { depth: 2.7, total_nodes: 4, leaf_nodes: 4, non_empty_leaves: 3, empty_leaves: 1, voxel_size_kpc: 5, vram_mb: 0.2 },
        ],
        midplane_slice: {
          axis: 'z',
          resolution: 4,
          domain_half_size_kpc: 160,
          min_val: -6,
          max_val: -1,
          values: Array.from({ length: 16 }, () => -3),
          bricks: [
            null,
            { node_id: 1, depth: Number.NaN, u0: 0, v0: 0, u1: 0.5, v1: 0.5, empty: false, gradient_score: 1, is_hotspot: false },
            { node_id: 2, depth: 1.5, u0: 0.5, v0: 0.5, u1: 1, v1: 1, empty: false, gradient_score: 2, is_hotspot: true },
          ],
        },
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/volume/svo-manifest')) {
          return new Response(JSON.stringify(malformedManifest), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(makeMockBricks()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const inspectedIds: number[] = [];
        const modal = new AdaptiveLodModal({
          onInspectHotspot: (hs) => inspectedIds.push(hs.node_id),
        });
        document.body.appendChild(modal.el);

        modal.open();
        await flushMicrotasks();

        const statusText = modal.el.querySelector('[data-slot="status-text"]')?.textContent ?? '';
        assert.match(statusText, /TNG50-1 Halo 472/, 'malformed manifest must render without throwing');

        // Blank data-inspect-hotspot="" must NOT coerce to 0 and match node_id=0.
        const tbody = modal.el.querySelector('[data-slot="hotspot-tbody"]')!;
        const blankBtn = document.createElement('button');
        blankBtn.dataset.inspectHotspot = '   ';
        tbody.appendChild(blankBtn);
        blankBtn.click();
        assert.deepEqual(inspectedIds, []);

        // Explicit data-inspect-hotspot="0" still selects node_id=0.
        modal.el.querySelector<HTMLButtonElement>('[data-inspect-hotspot="0"]')?.click();
        assert.deepEqual(inspectedIds, [0]);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
