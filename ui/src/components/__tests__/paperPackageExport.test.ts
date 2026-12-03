import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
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
  it('renders Tactile Elevated Paper Package (.zip) action with single unified data-tooltip', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/ExportModal.ts'), 'utf8');
    const btnMatch = src.match(/<button\b[^>]*data-export-paper-package[^>]*>[\s\S]*?<\/button>/);
    assert.ok(btnMatch, 'ExportModal must render a button with data-export-paper-package');
    const btnHtml = btnMatch[0];
    assert.ok(btnHtml.includes('Paper Package (.zip)'), 'button must be labeled Paper Package (.zip)');
    assert.ok(btnHtml.includes('export-paper-package-btn'), 'button must use Tactile Elevated CSS class');
    assert.ok(btnHtml.includes('data-tooltip="'), 'button must define a single unified data-tooltip');
    assert.ok(!/\btitle=/.test(btnHtml), 'button must not use native title attribute');
    assert.ok(!/\bdata-tip=/.test(btnHtml), 'button must not use legacy data-tip attribute');
    assert.ok(src.includes('.export-paper-package-btn:hover:not(:disabled)'), 'Tactile Elevated hover style required');
    assert.ok(src.includes('/api/export/paper-package'), 'ExportModal must call POST /api/export/paper-package');
    assert.ok(!/[\u00b7\u2022]/.test(btnHtml), 'button copy must not contain middle dots or bullets');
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
      payload.reproduce_script.includes('cgs.radial_profiles(scale="CGM", n_bins=24)'),
      'radial_profiles call must only pass supported CgsClient.radial_profiles kwargs',
    );
    assert.ok(
      !/radial_profiles\([^)]*(?:object_id|suite)=/.test(payload.reproduce_script),
      'radial_profiles must not pass unsupported object_id or suite kwargs',
    );
    assert.deepEqual(payload.session_metadata, { schemaVersion: 1, splitRatio: 0.42 });
  });

  it('downloadPaperPackage posts to /api/export/paper-package and handles error recovery cleanly', async () => {
    const prevFetch = globalThis.fetch;
    let capturedUrl = '';
    let capturedBody = '';
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedBody = String(init?.body ?? '');
        return new Response(JSON.stringify({ error: 'simulated server failure' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const ctx = makeMockContext();
      const statusCalls: Array<{ text: string; tone?: string }> = [];
      const btn = { disabled: false };
      const modal = Object.create(ExportModal.prototype) as Record<string, unknown>;
      modal.opts = { getContext: () => ctx };
      modal.paperPackageBtn = btn;
      modal.figureTheme = 'light';
      modal.resolution = 2;
      modal.cached3dDataUrl = null;
      modal.cached3dImg = null;
      modal.cachedRightCanvases = [];
      modal.refreshPreview = async () => {};
      modal.setFigureStatus = (text: string, tone?: string) => {
        statusCalls.push({ text, tone });
      };

      await (modal.downloadPaperPackage as () => Promise<void>).call(modal);

      assert.ok(capturedUrl.endsWith('/api/export/paper-package'));
      const parsed = JSON.parse(capturedBody) as Record<string, unknown>;
      assert.equal(parsed.object_id, 'tng50_halo_99');
      assert.equal(btn.disabled, false, 'button must be re-enabled after failure');
      assert.equal(statusCalls[statusCalls.length - 1]?.tone, 'error');
      assert.ok(statusCalls[statusCalls.length - 1]?.text.includes('simulated server failure'));
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
