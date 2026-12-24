import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import { store } from '../state/store';
import {
  AdaptiveLodModal,
  clampGradThreshold,
  clampLodDepth,
  clampSightlineBoost,
  clampVramBudgetMb,
} from '../components/AdaptiveLodModal';
import {
  ExportModal,
  buildCatalogCsv,
  buildPaperPackageRequestPayload,
  buildPaperPackageSummarySvg,
  buildReproducibleScriptsForContext,
  injectPngDpi,
  type ExportContext,
} from '../components/ExportModal';
import type { AdaptiveLodViewportState } from '../components/Viewport3D';

function makeTinyPngBytes(): Uint8Array {
  // Minimal valid PNG header + 13-byte IHDR chunk + 12-byte trailing padding (45 bytes total).
  const bytes = new Uint8Array(45);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, 1, false);
  dv.setUint32(20, 1, false);
  bytes[24] = 8;
  bytes[25] = 6;
  return bytes;
}

function makeExportContext(overrides: Partial<ExportContext> = {}): ExportContext {
  return {
    scale: 'CGM',
    objectId: 'subhalo-472',
    galaxyLabel: 'TNG50-1 Halo 472',
    suite: 'TNG50-1',
    bKpc: 42.5,
    rVirKpc: 210,
    redshift: 0.25,
    activeField: 'OVI',
    activeTab: 'spectra',
    theme: 'dark',
    rUV: 20000,
    snr: 30,
    azimuthDeg: 15,
    inclinationDeg: 60,
    capture3dDataUrl: async () => null,
    captureRightCanvases: () => [],
    serializeSession: () => ({ schemaVersion: 1, scale: 'CGM', favorites: ['h1', 'h2'] }),
    getCatalogRows: () => [
      { ray_id: 'r1', b_kpc: 30, logN_OVI: 14.2 },
      { ray_id: 'r2', b_kpc: 80, logN_OVI: 13.1 },
    ],
    ...overrides,
  };
}

async function flushMicrotasks(ms = 15): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

describe('AdaptiveLodModal hardening (offline)', () => {
  it('toggles aria-hidden on open/close, sets dialog tabindex, and guards backdrop drag-out clicks', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ source_label: 'Offline Halo', hotspots: [], level_histogram: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      try {
        const modal = new AdaptiveLodModal();
        document.body.appendChild(modal.el);

        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        const dialog = modal.el.querySelector<HTMLElement>('[role="dialog"]')!;
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.equal(dialog.getAttribute('tabindex'), '-1');

        modal.open();
        await flushMicrotasks();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Pointer drag starting inside dialog and releasing on backdrop must NOT close modal.
        dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true, 'drag-out from dialog must not close AdaptiveLodModal');

        // Genuine backdrop click closes modal and restores aria-hidden.
        modal.el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: false, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: false, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: false, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), false);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('rejects non-object manifest/bricks JSON payloads and sanitizes NaN/Inf/undefined metrics', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const prevState = store.get();
      store.patch({
        ray: {
          ...prevState.ray,
          impactB: Number.NaN,
          azimuthDeg: Number.POSITIVE_INFINITY,
        },
      });

      let stage = 0;
      const brickPayloads: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/volume/svo-manifest')) {
          if (stage === 0) {
            return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(
            JSON.stringify({
              source_label: '',
              max_depth: 4,
              brick_size: Number.NaN,
              padded_brick_size: Number.POSITIVE_INFINITY,
              effective_uniform_dim: undefined,
              domain_center_kpc: [Number.NaN, 0, 1],
              domain_half_size_kpc: -10,
              finest_voxel_kpc: Number.NaN,
              empty_space_skip_pct: Number.POSITIVE_INFINITY,
              estimated_raymarch_speedup: Number.NaN,
              total_bricks_vram_mb: Number.POSITIVE_INFINITY,
              uniform_equiv_vram_mb: Number.NaN,
              uniform_512_vram_mb: 128,
              uniform_1024_vram_mb: 1e308,
              memory_savings_factor: Number.NaN,
              non_empty_leaf_nodes: Number.NaN,
              empty_leaf_nodes: -5,
              level_histogram: [
                {
                  depth: Number.NaN,
                  voxel_size_kpc: Number.NaN,
                  total_nodes: 2,
                  leaf_nodes: 2,
                  non_empty_leaves: Number.NaN,
                  empty_leaves: -1,
                  vram_mb: 0.1,
                },
              ],
              hotspots: [
                {
                  node_id: Number.NaN,
                  depth: 4,
                  center_kpc: [1, 2, 3],
                  half_size_kpc: 5,
                  radius_kpc: 3.7,
                  voxel_size_kpc: 1.2,
                  peak_val: -1.0,
                  gradient_score: 2.0,
                  cell_count: 10,
                  is_off_center: true,
                  classification: 'Bad ID',
                },
                {
                  node_id: 9,
                  depth: Number.NaN,
                  center_kpc: [Number.NaN, 0, 0],
                  half_size_kpc: -4,
                  radius_kpc: Number.NaN,
                  voxel_size_kpc: Number.POSITIVE_INFINITY,
                  peak_val: Number.NaN,
                  gradient_score: Number.NaN,
                  cell_count: 10,
                  is_off_center: false,
                  classification: '',
                },
              ],
              wireframe_bricks: null,
              midplane_slice: {
                axis: 'z',
                resolution: 2,
                domain_half_size_kpc: 100,
                min_val: Number.NaN,
                max_val: Number.POSITIVE_INFINITY,
                values: [Number.NaN, -2, -3, -4],
                bricks: [
                  { node_id: 1, depth: 1, u0: Number.NaN, v0: 0, u1: 0.5, v1: 0.5, empty: false, gradient_score: 1, is_hotspot: false },
                ],
              },
              elapsed_ms: Number.POSITIVE_INFINITY,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        brickPayloads.push(body);
        if (stage === 0) {
          return new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(
          JSON.stringify({
            frustum_cull_pct: Number.NaN,
            frustum_culled_bricks: undefined,
            total_non_empty_bricks: -2,
            progressive_coarse_count: Number.POSITIVE_INFINITY,
            fine_leaf_count: undefined,
            resident_vram_mb: Number.NaN,
            vram_budget_mb: Number.POSITIVE_INFINITY,
            evicted_count: undefined,
            beer_lambert_step_ref_kpc: -1,
            bricks: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      try {
        const synced: AdaptiveLodViewportState[] = [];
        const notifications: Array<{ title: string; body?: string }> = [];
        const modal = new AdaptiveLodModal({
          onSyncViewportLod: (st) => synced.push(st),
          onNotify: (title, body) => notifications.push({ title, body }),
        });
        document.body.appendChild(modal.el);

        // Stage 0: array manifest rejected cleanly.
        modal.open();
        await flushMicrotasks();
        assert.match(
          modal.el.querySelector('[data-slot="status-text"]')?.textContent ?? '',
          /Invalid SVO manifest response/,
        );

        // Stage 1: malformed numeric fields never leak NaN, Infinity, or undefined.
        stage = 1;
        modal.el.querySelector<HTMLButtonElement>('[data-depth="4"]')?.click();
        await flushMicrotasks();

        const kpiText = modal.el.querySelector('[data-slot="kpi-grid"]')?.textContent ?? '';
        const streamText = modal.el.querySelector('[data-slot="stream-metrics"]')?.textContent ?? '';
        const sliceMeta = modal.el.querySelector('[data-slot="slice-meta"]')?.textContent ?? '';
        const histMeta = modal.el.querySelector('[data-slot="hist-meta"]')?.textContent ?? '';
        const statusText = modal.el.querySelector('[data-slot="status-text"]')?.textContent ?? '';
        const tbodyHtml = modal.el.querySelector('[data-slot="hotspot-tbody"]')?.innerHTML ?? '';

        for (const text of [kpiText, streamText, sliceMeta, histMeta, statusText]) {
          assert.equal(/NaN|Infinity|undefined/.test(text), false, `unexpected non-finite text: ${text}`);
        }
        assert.equal(tbodyHtml.includes('data-inspect-hotspot="NaN"'), false);
        assert.equal(tbodyHtml.includes('data-inspect-hotspot="9"'), true);
        assert.match(statusText, /SVO Ready/);

        // Outgoing sightline ray coordinates in bricks query must stay finite numbers (not null from NaN JSON).
        const sentSightline = brickPayloads[brickPayloads.length - 1].sightline as {
          origin_kpc: number[];
        };
        assert.ok(sentSightline.origin_kpc.every((n) => typeof n === 'number' && Number.isFinite(n)));

        // Inspecting hotspot with invalid center_kpc yields null focusHotspot, safe viewport bounds, and sanitized onNotify.
        modal.el.querySelector<HTMLButtonElement>('[data-inspect-hotspot="9"]')?.click();
        const state = synced[synced.length - 1];
        assert.ok(state);
        assert.equal(state.focusHotspot, null);
        assert.equal(state.brickSize, 16);
        assert.equal(state.domainHalfSizeKpc, 200);
        assert.deepEqual(state.domainCenterKpc, [0, 0, 0]);
        assert.equal(state.beerLambertStepRefKpc, 1.0);
        assert.deepEqual(state.bricks, []);
        const lastNote = notifications[notifications.length - 1];
        assert.ok(lastNote);
        assert.equal(lastNote.title, 'Focused Hotspot in 3D');
        assert.equal(lastNote.body, 'r = — kpc   L0 (dx = — kpc)');
        assert.equal(/NaN|Infinity|undefined/.test(`${lastNote.title} ${lastNote.body ?? ''}`), false);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        store.patch({ ray: prevState.ray });
      }
    });
  });

  it('unbinds backdrop click listener and blocks interactions after destroy()', async () => {
    await withDom(async ({ window, document }) => {
      let closeCount = 0;
      const modal = new AdaptiveLodModal({
        onClose: () => {
          closeCount++;
        },
      });
      document.body.appendChild(modal.el);
      modal.open();
      modal.destroy();
      assert.equal(closeCount, 1);

      modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: false, button: 0 }) as unknown as Event);
      assert.equal(closeCount, 1, 'destroyed modal must not respond to backdrop click');

      assert.equal(clampLodDepth(Number.NaN), 4);
      assert.equal(clampVramBudgetMb(Number.POSITIVE_INFINITY), 256);
      assert.equal(clampGradThreshold(Number.NEGATIVE_INFINITY), 0.35);
      assert.equal(clampSightlineBoost(-1), 4.0);
    });
  });
});

describe('ExportModal hardening (offline)', () => {
  it('validates injectPngDpi inputs, clamps extreme DPI, and sanitizes buildCatalogCsv & scripts', () => {
    const png = makeTinyPngBytes();
    assert.equal(injectPngDpi(png, Number.NaN), png);
    assert.equal(injectPngDpi(png, 0), png);
    assert.equal(injectPngDpi(png, -300), png);
    assert.equal(injectPngDpi(png, Number.POSITIVE_INFINITY), png);
    const shortBuf = new Uint8Array(10);
    assert.equal(injectPngDpi(shortBuf, 300), shortBuf);

    const clamped = injectPngDpi(png, 1e12);
    assert.equal(clamped.length, png.length + 21);
    const dv = new DataView(clamped.buffer, clamped.byteOffset, clamped.byteLength);
    assert.equal(dv.getUint32(41, false), 0xffffffff);
    assert.equal(dv.getUint32(45, false), 0xffffffff);

    const emptyCsv = buildCatalogCsv(null as unknown as Array<Record<string, string | number>>);
    assert.deepEqual(emptyCsv, { csv: '\r\n', columns: [] });

    const { python, cli } = buildReproducibleScriptsForContext(
      {
        scale: 'CGM',
        objectId: undefined,
        galaxyLabel: 'Halo """\n# inject',
        suite: 'TNG50-1',
        bKpc: Number.NaN,
        rVirKpc: Number.POSITIVE_INFINITY,
        redshift: Number.NaN,
        azimuthDeg: Number.NEGATIVE_INFINITY,
        rUV: -500,
        snr: Number.NaN,
        activeTab: 'spectra',
        rayEnds: { p0: [0, 0, -250], p1: [0, 0, 250] },
      },
      'http://127.0.0.1:8790',
    );
    assert.equal(/NaN|Infinity/.test(python), false);
    assert.equal(/NaN|Infinity/.test(cli), false);
    assert.match(python, /length_kpc=500,/);
    assert.match(python, /resolving_power=20000\.0/);
    assert.match(python, /snr=30\.0/);

    const svg = buildPaperPackageSummarySvg({
      galaxyLabel: '<Halo & "Test">',
      suite: 'TNG50-1',
      scale: 'CGM',
      redshift: Number.NaN,
      bKpc: Number.POSITIVE_INFINITY,
      rVirKpc: 200,
      activeTab: 'analysis',
    });
    assert.ok(svg.includes('&lt;Halo &amp; &quot;Test&quot;&gt;'));
    assert.equal(/NaN|Infinity/.test(svg), false);

    const pkg = buildPaperPackageRequestPayload(
      makeExportContext({
        serializeSession: () => ['bad'] as unknown as Record<string, unknown>,
        getCatalogRows: () => {
          throw new Error('boom');
        },
      }),
      { baseUrlOverride: 'http://127.0.0.1:8790' },
    );
    assert.equal(pkg.table_rows, undefined);
    assert.equal(pkg.object_id, 'subhalo-472');
    assert.deepEqual(pkg.session_metadata, {});
  });

  it('guards backdrop drag-out clicks, IME Escape, and listener disposal', async () => {
    await withDom(async ({ window, document }) => {
      let closeCount = 0;
      const modal = new ExportModal({
        getContext: () => makeExportContext(),
        onImportSession: () => {},
        onClose: () => {
          closeCount++;
        },
      });
      document.body.appendChild(modal.el);
      modal.open('session');
      await flushMicrotasks();

      const card = modal.el.querySelector<HTMLElement>('.export-card')!;
      card.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }) as unknown as Event);
      modal.el.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, button: 0 }) as unknown as Event);
      modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
      assert.equal(modal.isOpen(), true, 'drag-out from ExportModal card must not close dialog');

      // IME composition Escape (isComposing or keyCode 229) must be ignored.
      const imeEsc = new window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      document.dispatchEvent(imeEsc as unknown as Event);
      assert.equal(modal.isOpen(), true, 'IME composing Escape must not close ExportModal');

      const kc229Esc = new window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
        keyCode: 229,
      });
      document.dispatchEvent(kc229Esc as unknown as Event);
      assert.equal(modal.isOpen(), true, 'keyCode 229 Escape must not close ExportModal');

      // Genuine Escape closes modal.
      const realEsc = new window.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(realEsc as unknown as Event);
      assert.equal(modal.isOpen(), false);
      assert.equal(closeCount, 1);

      // Re-open, dispose, and verify retained backdrop & mode buttons stay inert.
      modal.open('session');
      modal.dispose();
      const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-export-close]')!;
      closeBtn.click();
      modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: false, button: 0 }) as unknown as Event);
      assert.equal(closeCount, 1, 'disposed ExportModal must ignore retained DOM listeners');
    });
  });

  it('rejects NaN/negative session file sizes, guards post-dispose async imports, and ignores null angles', async () => {
    await withDom(async ({ document }) => {
      let textCalls = 0;
      let importCalls = 0;
      let resolveText!: (value: string) => void;
      const modal = new ExportModal({
        getContext: () =>
          makeExportContext({
            serializeSession: () => ({
              schemaVersion: 1,
              ray: { azimuthDeg: '   ', inclinationDeg: [] },
              favoritesCount: -3.7,
            }),
          }),
        onImportSession: async () => {
          importCalls++;
        },
      });
      document.body.appendChild(modal.el);
      modal.open('session');
      await flushMicrotasks();

      const summaryText = modal.el.querySelector('[data-session-summary]')?.textContent ?? '';
      assert.equal(summaryText.includes('φ 0°'), false, 'whitespace azimuthDeg must not render φ 0°');
      assert.equal(summaryText.includes('i 0°'), false, 'array inclinationDeg must not render i 0°');
      assert.ok(summaryText.includes('0 objects'), 'negative favoritesCount must clamp to 0');

      (modal as unknown as { renderSessionSummary: (ctx: ExportContext) => void }).renderSessionSummary(
        makeExportContext({
          serializeSession: () => ({
            schemaVersion: 1,
            ray: { azimuthDeg: null, inclinationDeg: '' },
          }),
        }),
      );
      const nullSummaryText = modal.el.querySelector('[data-session-summary]')?.textContent ?? '';
      assert.equal(nullSummaryText.includes('φ 0°'), false, 'null azimuthDeg must not render φ 0°');
      assert.equal(nullSummaryText.includes('i 0°'), false, 'blank inclinationDeg must not render i 0°');

      const handleFile = (modal as unknown as { handleSessionFileSelected: (f: File) => Promise<void> })
        .handleSessionFileSelected.bind(modal);

      await handleFile({
        name: 'nan.json',
        size: Number.NaN,
        text: async () => {
          textCalls++;
          return '{}';
        },
      } as unknown as File);
      await handleFile({
        name: 'neg.json',
        size: -10,
        text: async () => {
          textCalls++;
          return '{}';
        },
      } as unknown as File);
      assert.equal(textCalls, 0, 'NaN and negative file sizes must be rejected before file.text()');

      const pendingImport = handleFile({
        name: 'late.json',
        size: 32,
        text: () =>
          new Promise<string>((resolve) => {
            resolveText = resolve;
          }),
      } as unknown as File);
      modal.dispose();
      resolveText(JSON.stringify({ schemaVersion: 1 }));
      await pendingImport;
      assert.equal(importCalls, 0, 'disposed ExportModal must not call onImportSession after late file read');
    });
  });

  it('aborts Paper Package upload when disposed during preview capture and prevents stuck Copied button label', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
      const origGlobalNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      let fetchCalls = 0;
      let resolveCapture!: (val: string | null) => void;

      globalThis.fetch = (async () => {
        fetchCalls++;
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      }) as typeof fetch;

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          clipboard: {
            writeText: async () => {},
          },
        },
      });

      try {
        const modal = new ExportModal({
          getContext: () =>
            makeExportContext({
              capture3dDataUrl: () =>
                new Promise<string | null>((resolve) => {
                  resolveCapture = resolve;
                }),
            }),
          onImportSession: () => {},
        });
        document.body.appendChild(modal.el);
        modal.open('ensemble');
        await flushMicrotasks();

        // Trigger Paper Package while preview cache is empty, then close during capture.
        modal.el.querySelector<HTMLButtonElement>('[data-export-paper-package]')?.click();
        await flushMicrotasks();
        modal.close({ silent: true });
        resolveCapture(null);
        await flushMicrotasks();
        assert.equal(fetchCalls, 0, 'closing ExportModal during preview capture must cancel Paper Package POST');

        // Re-open ensemble and verify rapid double-click on Copy ApJ LaTeX restores canonical label.
        modal.open('ensemble');
        const copyBtn = modal.el.querySelector<HTMLButtonElement>('[data-ensemble-copy-latex]')!;
        copyBtn.click();
        await flushMicrotasks();
        assert.equal(copyBtn.textContent, 'Copied ✓');
        copyBtn.click();
        await flushMicrotasks();
        assert.equal(copyBtn.textContent, 'Copied ✓');
        await flushMicrotasks(1900);
        assert.equal(copyBtn.textContent, 'Copy ApJ LaTeX');

        // Confirm saveSessionJson handles array return from serializeSession safely.
        const origCreateObjectURL = globalThis.URL.createObjectURL;
        const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
        const capturedBlobs: Blob[] = [];
        globalThis.URL.createObjectURL = (blob: Blob) => {
          capturedBlobs.push(blob);
          return 'blob:session-test';
        };
        globalThis.URL.revokeObjectURL = () => {};
        try {
          const arrModal = new ExportModal({
            getContext: () =>
              makeExportContext({
                serializeSession: () => ['bad'] as unknown as Record<string, unknown>,
              }),
            onImportSession: () => {},
          });
          document.body.appendChild(arrModal.el);
          arrModal.el.querySelector<HTMLButtonElement>('[data-session-save]')?.click();
          await flushMicrotasks();
          assert.equal(capturedBlobs.length, 1);
          const jsonText = await capturedBlobs[0].text();
          const parsed = JSON.parse(jsonText) as Record<string, unknown>;
          assert.equal(parsed.schema, 'cgs-session');
          assert.equal('0' in parsed, false, 'array serializeSession must not spread index keys');
          arrModal.dispose();
        } finally {
          globalThis.URL.createObjectURL = origCreateObjectURL;
          globalThis.URL.revokeObjectURL = origRevokeObjectURL;
        }

        modal.dispose();
      } finally {
        globalThis.fetch = origFetch;
        if (origGlobalNav) {
          Object.defineProperty(globalThis, 'navigator', origGlobalNav);
        }
        if (origClipboard) {
          Object.defineProperty(window.navigator, 'clipboard', origClipboard);
        }
      }
    });
  });
});
