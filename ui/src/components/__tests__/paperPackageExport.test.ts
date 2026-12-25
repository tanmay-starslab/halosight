import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { waitFor } from '../../test/toolkitModalProUx';
import {
  buildPaperPackageRequestPayload,
  buildPaperPackageSummarySvg,
  ExportModal,
  type ExportContext,
} from '../ExportModal';

function makeMockContext(overrides: Partial<ExportContext> = {}): ExportContext {
  return {
    scale: 'CGM',
    objectId: 'tng50_halo_99',
    galaxyLabel: 'TNG50-1 Halo 99 <MW>',
    suite: 'TNG50-1',
    bKpc: 45.5,
    rVirKpc: 215,
    redshift: 0.25,
    activeField: 'OVI',
    rayEnds: { p0: [0, 45, -250], p1: [0, 45, 250] },
    activeTab: 'spectra',
    theme: 'light',
    rUV: 20000,
    snr: 30,
    azimuthDeg: 15,
    inclinationDeg: 60,
    capture3dDataUrl: async () => null,
    captureRightCanvases: () => [],
    serializeSession: () => ({ schemaVersion: 1, splitRatio: 0.42 }),
    getCatalogRows: () => [
      { ray_id: 'R001', b_kpc: 25, logN_OVI: 14.32 },
      { ray_id: 'R002', b_kpc: 60.5, logN_OVI: 13.85 },
    ],
    ...overrides,
  };
}

describe('Wave 74H: Export Paper Package (.zip)', () => {
  it('mounted ExportModal renders the Paper Package (.zip) action with one data-tooltip and no title or dot separators', async () => {
    await withDom(async () => {
      const modal = new ExportModal({ getContext: () => makeMockContext(), onImportSession: () => {} });
      document.body.appendChild(modal.el);
      const btn = modal.el.querySelector<HTMLButtonElement>('[data-export-paper-package]');
      assert.ok(btn, 'ExportModal must render a button with data-export-paper-package');
      assert.equal(btn.textContent?.trim(), 'Paper Package (.zip)');
      assert.ok(btn.classList.contains('export-paper-package-btn'), 'Tactile Elevated class');
      assert.ok(btn.dataset.tooltip && btn.dataset.tooltip.includes('.zip'), 'single unified data-tooltip');
      assert.equal(btn.hasAttribute('title'), false, 'no native title attribute');
      assert.equal(btn.hasAttribute('data-tip'), false, 'no legacy data-tip attribute');
      assert.ok(!/[\u00b7\u2022]/.test(btn.outerHTML), 'no middle dots or bullets');
      const css = Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('');
      assert.ok(css.includes('.export-paper-package-btn:hover:not(:disabled)'), 'Tactile Elevated hover style injected');
      modal.close({ silent: true });
    });
  });

  it('buildPaperPackageSummarySvg escapes XML entities and supports light/dark themes', () => {
    const ctx = makeMockContext();
    const lightSvg = buildPaperPackageSummarySvg(ctx, 'light');
    assert.ok(lightSvg.startsWith('<svg '), 'must start with <svg>');
    assert.ok(lightSvg.includes('TNG50-1 Halo 99 &lt;MW&gt;'), 'must XML-escape angle brackets');
    assert.ok(lightSvg.includes('fill="#ffffff"'), 'light theme must use white background');

    const darkSvg = buildPaperPackageSummarySvg(ctx, 'dark');
    assert.ok(darkSvg.includes('fill="#0b0e14"'), 'dark theme must use dark background');
  });

  it('buildPaperPackageRequestPayload assembles metadata, aligned tables, citations, runnable script, and provenance', () => {
    const ctx = makeMockContext();
    const payload = buildPaperPackageRequestPayload(ctx, {
      figurePngB64: 'data:image/png;base64,iVBORw0KGgo=',
      figureTheme: 'light',
      activeToolkits: ['voigtfit', 'cloudy', 'voigtfit'],
      baseUrlOverride: 'http://127.0.0.1:8790',
    });

    assert.equal(payload.object_id, 'tng50_halo_99');
    assert.equal(payload.galaxy_label, 'TNG50-1 Halo 99 <MW>');
    assert.equal(payload.scale, 'CGM');
    assert.equal(payload.suite, 'TNG50-1');
    assert.equal(payload.redshift, 0.25);
    assert.equal(payload.b_kpc, 45.5);
    assert.equal(payload.r_vir_kpc, 215);
    assert.equal(payload.active_field, 'OVI');
    assert.equal(payload.theme, 'light');
    assert.equal(payload.figure_filename, 'figure1');
    assert.equal(payload.figure_png_b64, 'data:image/png;base64,iVBORw0KGgo=');
    assert.ok(payload.figure_svg?.includes('<svg'));
    assert.deepEqual(payload.table_columns, ['ray_id', 'b_kpc', 'logN_OVI']);
    assert.equal(payload.table_rows?.length, 2);
    assert.equal(
      payload.latex_table,
      undefined,
      'must let server generate tables/table1.tex from table_rows so LaTeX and data.csv stay aligned',
    );
    assert.ok(payload.citations_bibtex.includes('@'), 'must include BibTeX entries');
    assert.deepEqual(payload.active_toolkits, ['cloudy', 'voigtfit']);
    assert.ok(payload.reproduce_script.includes('from cgs_client import CgsClient'));
    assert.ok(
      payload.reproduce_script.includes('cgs.radial_profiles(n_bins=24)') && payload.reproduce_script.includes("profiles['bins']"),
      'the profile is of the open file: `scale` would bin the demo halo',
    );
    assert.ok(
      !/radial_profiles\([^)]*(?:object_id|suite)=/.test(payload.reproduce_script),
      'radial_profiles must not pass unsupported object_id or suite kwargs',
    );
    assert.deepEqual(payload.session_metadata, { schemaVersion: 1, splitRatio: 0.42 });
  });

  it('clicking Paper Package posts to /api/export/paper-package and recovers cleanly from a server error', async () => {
    const prevFetch = globalThis.fetch;
    await withDom(async () => {
      let capturedUrl = '';
      let capturedBody = '';
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedBody = String(init?.body ?? '');
        return new Response(JSON.stringify({ error: 'simulated server failure' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;
      const modal = new ExportModal({ getContext: () => makeMockContext(), onImportSession: () => {} });
      document.body.appendChild(modal.el);
      const btn = modal.el.querySelector<HTMLButtonElement>('[data-export-paper-package]')!;
      btn.click();
      await waitFor(() => capturedUrl !== '' && !btn.disabled, 'paper package request settles');
      assert.ok(capturedUrl.endsWith('/api/export/paper-package'));
      assert.equal((JSON.parse(capturedBody) as Record<string, unknown>).object_id, 'tng50_halo_99');
      assert.equal(btn.disabled, false, 'button must be re-enabled after failure');
      const status = modal.el.querySelector('[data-export-status]')!;
      assert.ok((status.textContent ?? '').includes('simulated server failure'), 'error shown to the user');
      assert.ok(status.classList.contains('is-error'), 'error tone (was statusCalls tone === error in the old test)');
      modal.close({ silent: true });
    }).finally(() => {
      globalThis.fetch = prevFetch;
    });
  });
});
