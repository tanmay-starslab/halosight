import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  createRealDataBridgeBar,
  augmentScriptWithUpload,
  buildReproducibleProvenanceBundle,
  resolveHonestEngineProvenance,
  uploadAndInspectToolkitFile,
  type ToolkitUploadInspectResult,
} from '../toolkitRealDataBridge';

const SAMPLE_UPLOAD: ToolkitUploadInspectResult = {
  upload_ref: 'upload://arepo-sublink/up-1/snap_099.hdf5',
  toolkit: 'arepo-sublink',
  filename: 'snap_099.hdf5',
  format: 'hdf5',
  bytes: 4096,
  sha256: 'a'.repeat(64),
  inspection_engine: 'h5py',
  h5py_available: true,
  summary: 'HDF5 verified (3 top-level groups, 5 datasets inspected)',
  detected_params: { redshift: 0.0, box_size: 35000.0 },
  h5_groups: ['Header', 'PartType0', 'PartType4'],
  h5_datasets: [{ path: 'PartType0/Coordinates', shape: [128, 3], dtype: 'float32' }],
  fits_hdus: [],
  table_columns: [],
  row_count: 0,
  preview_lines: [],
  warnings: [],
};

describe('toolkitRealDataBridge (Wave 3b real upload, honest provenance, hand-off)', () => {
  it('enforces honest Upstream vs Analytical Preview engine provenance', () => {
    const upstream = resolveHonestEngineProvenance({
      upstreamLabel: 'CLOUDY c25',
      upstreamExecuted: true,
      upstreamDetected: true,
      upstreamVersion: '25.00',
      envGroup: 'cgm',
      envState: 'ready',
    });
    assert.equal(upstream.mode, 'upstream');
    assert.equal(upstream.modeLabel, 'Upstream');
    assert.match(upstream.badgeText, /^Upstream: CLOUDY c25 v25\.00$/);

    const detectedOnly = resolveHonestEngineProvenance({
      upstreamLabel: 'SKIRT 9 / RADMC-3D',
      upstreamExecuted: false,
      upstreamDetected: true,
      envGroup: 'cgm',
      envState: 'absent',
    });
    assert.equal(detectedOnly.mode, 'analytical_preview');
    assert.equal(detectedOnly.modeLabel, 'Analytical Preview');
    assert.match(detectedOnly.badgeText, /Analytical Preview/);
    assert.match(detectedOnly.badgeText, /detected for export/);

    const absent = resolveHonestEngineProvenance({
      upstreamLabel: 'RASCAS / COLT',
      upstreamExecuted: false,
      upstreamDetected: false,
      envGroup: 'cgm',
    });
    assert.equal(absent.mode, 'analytical_preview');
    assert.equal(absent.modeLabel, 'Analytical Preview');
    assert.equal(absent.badgeText, 'Analytical Preview');
  });

  it('supports real HDF5, FITS, CSV, and native deck extensions for all RT/sim toolkits', () => {
    for (const slug of ['cloudy', 'skirt', 'radmc3d', 'rascas', 'arepo-sublink', 'gizmo-fire'] as const) {
      const accept = TOOLKIT_UPLOAD_ACCEPT[slug];
      assert.ok(accept.includes('.hdf5'), `${slug} must accept .hdf5`);
      assert.ok(accept.includes('.fits'), `${slug} must accept .fits`);
      assert.ok(accept.includes('.csv'), `${slug} must accept .csv`);
    }
    assert.ok(TOOLKIT_UPLOAD_ACCEPT.cloudy.includes('.in'));
    assert.ok(TOOLKIT_UPLOAD_ACCEPT.skirt.includes('.ski'));
    assert.ok(TOOLKIT_UPLOAD_ACCEPT.radmc3d.includes('.inp'));
    assert.ok(TOOLKIT_UPLOAD_ACCEPT.rascas.includes('.cfg'));
    assert.ok(TOOLKIT_UPLOAD_ACCEPT['arepo-sublink'].includes('.param'));
  });

  it('augments exported Python and shell scripts with safe upload provenance and loaders', () => {
    const basePy = 'print("run")\n';
    assert.equal(augmentScriptWithUpload(basePy, null, 'python'), basePy);

    const pyWithH5 = augmentScriptWithUpload(basePy, SAMPLE_UPLOAD, 'python');
    assert.match(pyWithH5, /HALOSIGHT_UPLOAD_REF = "upload:\/\/arepo-sublink\/up-1\/snap_099\.hdf5"/);
    assert.match(pyWithH5, /HALOSIGHT_UPLOAD_SHA256 = "a{64}"/);
    assert.match(pyWithH5, /h5py\.File/);
    assert.ok(pyWithH5.endsWith(basePy));

    const shWithIn = augmentScriptWithUpload('cloudy -r model\n', {
      ...SAMPLE_UPLOAD,
      toolkit: 'cloudy',
      filename: 'cgm.in',
      format: 'cloudy_in',
    }, 'shell');
    assert.match(shWithIn, /USER_INPUT_FILE="cgm\.in"/);
    assert.match(shWithIn, /cloudy -r model/);
  });

  it('builds a deterministic reproducible provenance hand-off bundle', () => {
    const prov = resolveHonestEngineProvenance({
      upstreamLabel: 'AREPO / illustris_python',
      upstreamExecuted: false,
      upstreamDetected: false,
      envGroup: 'cgm',
    });
    const raw = buildReproducibleProvenanceBundle({
      toolkit: 'arepo-sublink',
      toolkitName: 'AREPO / SubLink Voronoi & Merger-Tree Studio',
      provenance: prov,
      envGroup: 'cgm',
      params: { zFinal: 0.0, log10M200: 12.1 },
      upload: SAMPLE_UPLOAD,
      scriptFilename: 'run_sublink.py',
      scriptContent: 'import illustris_python as il\n',
      bibtex: '@article{Springel2010,...}',
    });
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    assert.equal(parsed.schema_version, 'halosight.reproducible-handoff.v1');
    assert.equal(parsed.toolkit, 'arepo-sublink');
    assert.equal(parsed.managed_env_group, 'cgm');
    assert.equal((parsed.engine_provenance as Record<string, unknown>).label, 'Analytical Preview');
    assert.equal((parsed.uploaded_dataset as Record<string, unknown>).sha256, 'a'.repeat(64));
    assert.equal((parsed.reproducible_script as Record<string, unknown>).filename, 'run_sublink.py');
  });

  it('uploads files to /api/toolkit-upload/inspect and propagates server errors cleanly', async () => {
    let seenUrl = '';
    const mockFile = {
      name: 'test.csv',
      async arrayBuffer() {
        return new TextEncoder().encode('a,b\n1,2\n').buffer;
      },
    } as unknown as File;

    const okResult = await uploadAndInspectToolkitFile('cloudy', mockFile, {
      apiBase: 'http://127.0.0.1:8080',
      fetchImpl: (async (input: RequestInfo | URL) => {
        seenUrl = String(input);
        return new Response(JSON.stringify(SAMPLE_UPLOAD), { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(seenUrl, 'http://127.0.0.1:8080/api/toolkit-upload/inspect?toolkit=cloudy&filename=test.csv');
    assert.equal(okResult.upload_ref, SAMPLE_UPLOAD.upload_ref);

    await assert.rejects(
      () =>
        uploadAndInspectToolkitFile('cloudy', mockFile, {
          apiBase: 'http://127.0.0.1:8080',
          fetchImpl: (async () =>
            new Response(JSON.stringify({ error: 'Unsupported file extension' }), {
              status: 400,
            })) as typeof fetch,
        }),
      /Unsupported file extension/,
    );
  });

  it('mounted bar: data-tooltip only, no dot separators, light theme restyle, inspect endpoint', async () => {
    await withDom(async ({ document }) => {
      const requests: string[] = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        requests.push(url);
        return new Response(JSON.stringify(SAMPLE_UPLOAD), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;
      try {
        const bar = createRealDataBridgeBar({ toolkit: 'arepo-sublink', toolkitName: 'Arepo', upstreamLabel: 'arepo', envGroup: 'cgm' });
        document.body.appendChild(bar.element);
        const el = bar.element;
        assert.equal(el.getAttribute('title'), null);
        assert.equal(el.querySelectorAll('[title]').length, 0, 'native title= tooltips are forbidden');
        const buttons = Array.from(el.querySelectorAll('button'));
        assert.ok(buttons.length >= 4);
        for (const b of buttons) assert.ok(b.dataset.tooltip, `button "${b.textContent}" needs data-tooltip`);
        assert.equal(/[\u00b7\u2022]/.test(el.textContent ?? ''), false, 'no middle dot or bullet');
        assert.equal(el.querySelector('[data-role="env-install-btn"]')?.textContent, 'Install cgm env');

        const dark = getComputedStyle(el).color;
        document.documentElement.setAttribute('data-theme', 'light');
        const probe = createRealDataBridgeBar({ toolkit: 'arepo-sublink', toolkitName: 'Arepo', upstreamLabel: 'arepo' });
        document.body.appendChild(probe.element);
        const light = getComputedStyle(probe.element).color;
        probe.destroy();
        assert.notEqual(light, dark, `bar must restyle under light: ${dark} vs ${light}`);

        const input = el.querySelector<HTMLInputElement>('[data-role="real-upload-input"]')!;
        Object.defineProperty(input, 'files', { value: [new File(['x'], 'snap_099.hdf5')], configurable: true });
        input.dispatchEvent(new Event('change'));
        for (let k = 0; k < 50 && !bar.getUpload(); k++) await new Promise((r) => setTimeout(r, 5));
        assert.ok(requests.some((u) => u.includes('/api/toolkit-upload/inspect?toolkit=arepo-sublink&filename=snap_099.hdf5')));
        assert.equal(bar.getUpload()?.filename, 'snap_099.hdf5');
        assert.match(el.querySelector('[data-role="real-upload-summary"]')?.textContent ?? '', /^snap_099\.hdf5: /);
        bar.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('source-level: light-theme restyle rule and no dot separators anywhere in the module', () => {
    // happy-dom does not apply the injected <style>, so the CSS rule and unrendered strings stay a source check
    const src = readFileSync(resolve(process.cwd(), 'src/lib/toolkitRealDataBridge.ts'), 'utf8');
    assert.match(src, /\[data-theme="light"\] \.hs-real-bridge-bar/);
    assert.equal(/[\u00b7\u2022]/.test(src), false, 'no middle dot or bullet in module source');
  });
});
