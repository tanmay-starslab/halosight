import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { AdaptiveLodModal } from '../AdaptiveLodModal';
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
});
