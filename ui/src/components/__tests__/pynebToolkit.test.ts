import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { PynebToolkitModal } from '../PynebToolkitModal';
import { labApi, type LabJobView, type LabManifest } from '../../lib/labClient';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { withDom } from '../../test/domHarness';

const readUi = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PynebToolkitModal registration, Dual-Engine wiring, and WCAG 2.2 AA invariants', () => {
  it('is registered in LABS_HUB_CATALOG and lazily wired in main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'pyneb-toolkit');
    assert.ok(entry, 'pyneb-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenPynebToolkit');
    assert.equal(entry.category, 'galaxy-ism');

    const mainSrc = readUi('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'pynebToolkit'/);
    assert.match(mainSrc, /import\('\.\/components\/PynebToolkitModal'\)/);
    assert.match(mainSrc, /onOpenPynebToolkit:\s*\(\)\s*=>\s*openPynebToolkit\(\)/);
  });

  it('wires both Dual-Engine API endpoints and engine mode options', () => {
    const src = readUi('components/PynebToolkitModal.ts');
    assert.match(src, /\/api\/toolkits\/pyneb\/status/);
    assert.match(src, /\/api\/toolkits\/pyneb\/run/);
    assert.match(src, /value="native_rust"/);
    assert.match(src, /value="external_pyneb"/);
    assert.match(src, /external_engine_note/);
  });

  it('satisfies WCAG 2.2 AA ARIA, focus-visible, finite-safe formatting, and zero forbidden chars', () => {
    const src = readUi('components/PynebToolkitModal.ts');
    assert.equal(src.includes('\u00b7'), false, 'Forbidden middle dot U+00B7 found');
    assert.equal(src.includes('\u2022'), false, 'Forbidden bullet U+2022 found');
    assert.match(src, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(src, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(src, /role="tablist"/);
    assert.match(src, /role="tab"/);
    assert.match(src, /aria-selected=/);
    assert.match(src, /:focus-visible/);
    assert.match(src, /import \{ safeFixed \} from '\.\.\/utils\/safeFormat'/);

    // Ensure no raw LaTeX $...$ in canvas fillText calls
    const fillTextCalls = src.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText calls');
    for (const call of fillTextCalls) {
      assert.equal(/\$[^$]+\$/.test(call), false, `Raw LaTeX in fillText: ${call}`);
    }
  });

  it('registers ?toolkit=pyneb pop-out parity and guards in-flight fetches with AbortController', () => {
    const spec = getToolkitById('pyneb');
    assert.ok(spec, 'pyneb toolkit spec missing from toolkitRegistry');
    assert.equal(spec.supportsPopout, true);
    assert.equal(spec.deepLinkLabId, 'pyneb-toolkit');
    assert.equal(normalizeToolkitId('pyneb-toolkit'), 'pyneb');

    const mainSrc = readUi('main.ts');
    assert.match(mainSrc, /case 'pyneb-toolkit':\s*case 'pyneb':\s*openPynebToolkit\(\);/);

    const modalSrc = readUi('components/PynebToolkitModal.ts');
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runRequestGen/);
    assert.match(modalSrc, /this\.statusRequestGen/);
    assert.match(modalSrc, /this\.runAbortController\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbortController\.abort\(\)/);
  });
});

function makeMockPynebResponse() {
  return {
    preset: 'orion',
    engine_used: 'native_rust',
    external_engine_note: null,
    te_primary_k: 8750,
    ne_primary_cm3: 2400,
    log_ne_primary: 3.38,
    te_high_k: 8750,
    te_low_k: 9100,
    intersections: [
      {
        temp_diag: '[O III] 4363/5007',
        density_diag: '[S II] 6716/6731',
        te_k: 8750,
        ne_cm3: 2400,
        log_ne: 3.38,
        iterations: 5,
        is_primary: true,
      },
    ],
    curves: [],
    ionic_abundances: [],
    total_abundances: {
      o_plus_over_h: 1e-4,
      o_2plus_over_h: 2e-4,
      n_plus_over_h: 2e-5,
      s_plus_over_h: 3e-6,
      icf_o: 1.0,
      icf_n: 3.0,
      icf_s: 2.5,
      o_over_h: 3e-4,
      log12_o_h: 8.48,
      n_over_h: 6e-5,
      log12_n_h: 7.78,
      log_n_over_o: -0.7,
      s_over_h: 7.5e-6,
      log12_s_h: 6.88,
      z_over_z_solar: 0.61,
    },
    run_pyneb_py: 'import pyneb as pn\n',
    bibtex: '@article{Luridiana2015}',
  };
}

describe('PynebToolkitModal behavioral DOM tests (happy-dom)', () => {
  it('preserves roving tabindex and Arrow/Home/End navigation across renderMain() and tab switches', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = window.requestAnimationFrame;
      window.requestAnimationFrame = (() => 0) as unknown as typeof window.requestAnimationFrame;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/toolkits/pyneb/status')) {
          return new Response(
            JSON.stringify({
              available: false,
              python_executable: 'python3',
              pyneb_version: null,
              default_engine: 'native_rust',
              message: 'native',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/pyneb/run')) {
          return new Response(JSON.stringify(makeMockPynebResponse()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new PynebToolkitModal();
        document.body.appendChild(modal.el);
        modal.open();
        // Let initial runCalculation() microtasks settle
        await new Promise((r) => setTimeout(r, 20));

        const getTabs = () =>
          Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-pyneb-tabbar] [role="tab"]'));

        let tabs = getTabs();
        assert.equal(tabs.length, 4);
        assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');

        // Focus first tab and press ArrowRight -> should activate second tab ('diagnostics')
        tabs[0].focus();
        tabs[0].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as unknown as Event,
        );
        tabs = getTabs();
        assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[1].getAttribute('tabindex'), '0');
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');

        // Press End -> should activate fourth tab ('script')
        tabs[1].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true }) as unknown as Event,
        );
        tabs = getTabs();
        assert.equal(tabs[3].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[3].getAttribute('tabindex'), '0');

        // Press Home -> back to first tab ('lab')
        tabs[3].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }) as unknown as Event,
        );
        tabs = getTabs();
        assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
        assert.equal(tabs[0].getAttribute('tabindex'), '0');

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        window.requestAnimationFrame = origRaf;
      }
    });
  });

  it('rejects 0 for ratio_* inputs, surfaces server 400 JSON errors, passes ratio_ar4_4711_4740, and exports upstream JSON', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = window.requestAnimationFrame;
      window.requestAnimationFrame = (() => 0) as unknown as typeof window.requestAnimationFrame;
      let runCalls = 0;
      const recordedBodies: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/pyneb/run')) {
          runCalls += 1;
          recordedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          if (runCalls === 1) {
            return new Response(JSON.stringify(makeMockPynebResponse()), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(
            JSON.stringify({
              error: "Diagnostic line ratio 'ratio_o3_4363_5007' must be a finite positive number (> 0)",
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const modal = new PynebToolkitModal();
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 20));

        // Switch to diagnostics tab so error banner renders in main host
        const diagTab = modal.el.querySelector<HTMLButtonElement>('[data-pyneb-tab="diagnostics"]');
        diagTab?.click();

        // Attempting to set ratio_o3_4363_5007 to 0 must NOT commit 0 into req
        const ratioInput = modal.el.querySelector<HTMLInputElement>(
          '[data-pyneb-num="ratio_o3_4363_5007"]',
        );
        assert.ok(ratioInput, 'ratio_o3_4363_5007 input should exist');
        ratioInput.value = '0';
        ratioInput.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event);

        // Trigger second calculation (returns 400 JSON error)
        const runBtn = modal.el.querySelector<HTMLButtonElement>('[data-pyneb-run]');
        runBtn?.click();
        await new Promise((r) => setTimeout(r, 20));

        const lastBody = recordedBodies[recordedBodies.length - 1];
        assert.ok(lastBody && Number(lastBody.ratio_o3_4363_5007) > 0, '0 must not be committed to ratio_o3_4363_5007');
        const mainText = modal.el.querySelector('[data-pyneb-main]')?.textContent ?? '';
        assert.match(
          mainText,
          /must be a finite positive number \(> 0\)/,
          'server 400 JSON error detail must surface in error banner',
        );

        // Verify Wave3dRealToolsBar config includes ratio_ar4_4711_4740 and exports upstreamResult
        const barCfg = (modal as unknown as {
          realToolsBar: {
            cfg: {
              getParams: () => Record<string, unknown>;
              getJsonExport: (p: unknown, u: unknown, up: unknown) => { filename: string; data: unknown } | null;
            };
          };
        }).realToolsBar.cfg;
        const params = barCfg.getParams();
        assert.ok(
          typeof params.ratio_ar4_4711_4740 === 'number' && params.ratio_ar4_4711_4740 > 0,
          'Wave3d getParams must include ratio_ar4_4711_4740',
        );

        const upstreamExport = barCfg.getJsonExport(null, null, {
          engine_mode: 'upstream',
          result: { te_k: 13500, ne_cm3: 450, dens_diagnostic: '[ArIV] 4740/4711' },
        });
        assert.ok(upstreamExport, 'getJsonExport must return payload when upstreamResult is present');
        assert.match(upstreamExport.filename, /pyneb_upstream_/);
        assert.deepEqual(
          (upstreamExport.data as { upstream_result: unknown }).upstream_result,
          { te_k: 13500, ne_cm3: 450, dens_diagnostic: '[ArIV] 4740/4711' },
        );

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        window.requestAnimationFrame = origRaf;
      }
    });
  });

  it('disposes LabView on close() (stopping poll timer) and remounts cleanly when open() is called with cached data', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origRaf = window.requestAnimationFrame;
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;
      const origRun = labApi.run;
      const origJob = labApi.job;
      const origCreateObjectURL = globalThis.URL.createObjectURL;
      const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

      window.requestAnimationFrame = (() => 0) as unknown as typeof window.requestAnimationFrame;

      const requestedLabIds: string[] = [];
      let jobPolls = 0;
      let runCalls = 0;

      (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () =>
        'blob:pyneb-test';
      (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/toolkits/pyneb/status')) {
          return new Response(
            JSON.stringify({
              available: false,
              python_executable: 'python3',
              pyneb_version: null,
              default_engine: 'native_rust',
              message: 'native',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/pyneb/run')) {
          runCalls += 1;
          return new Response(JSON.stringify(makeMockPynebResponse()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({}), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const pynebManifest: LabManifest = {
        id: 'pyneb',
        name: 'PyNeb',
        summary: 'Upstream PyNeb lab',
        upstream: {
          package: 'PyNeb',
          import: 'pyneb',
          citation: 'Luridiana et al. 2015',
          backend_id: 'pyneb',
        },
        inputs: [
          {
            id: 'lines',
            kind: 'table',
            label: 'Line fluxes',
            required: false,
            extensions: ['.csv', '.tsv'],
            max_bytes: 1024,
          },
        ],
        options: [{ id: 'figure', type: 'bool', label: 'Plot', default: true }],
        actions: [
          {
            id: 'run',
            label: 'Run PyNeb',
            entry: 'adapter.py:run',
            timeout_s: 60,
            outputs: ['table:summary'],
          },
        ],
      };

      labApi.getLab = async (id: string) => {
        requestedLabIds.push(id);
        return {
          manifest: pynebManifest,
          engine: { available: true, package: 'PyNeb', version: '1.1.18', python: 'python3' },
        };
      };
      labApi.getSession = async () => null;
      labApi.sessions = async () => [];
      labApi.run = async () => ({ job_id: 'pyneb-job-1' });
      labApi.job = async (jobId: string): Promise<LabJobView> => {
        jobPolls += 1;
        return {
          job: { job_id: jobId, toolkit: 'pyneb', action: 'run', status: 'running' },
          progress: 0.5,
          stage: 'running',
          engines: [{ step: 'run', package: 'PyNeb', version: '1.1.18' }],
          artifacts: [],
          messages: [],
          summary: null,
          log_tail: '',
        };
      };

      const modal = new PynebToolkitModal();
      try {
        document.body.appendChild(modal.el);
        modal.open();
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(runCalls, 1, 'initial open should populate this.data');
        assert.deepEqual(requestedLabIds, ['pyneb']);

        const labViewEl = document.body.querySelector<HTMLElement>('.lab-view[data-lab-toolkit="pyneb"]');
        assert.ok(labViewEl, 'LabView should be mounted on initial open');

        // Start a running job to verify poll timer stops on close()
        labViewEl.querySelector<HTMLButtonElement>('[data-lab-run="run"]')?.click();
        await new Promise((r) => setTimeout(r, 30));
        const pollsAtClose = jobPolls;
        assert.ok(pollsAtClose >= 1, 'expected at least 1 job poll while running');

        modal.close({ silent: true });
        assert.equal(
          document.body.querySelector('.lab-view[data-lab-toolkit="pyneb"]'),
          null,
          'close() must destroy and remove LabView from DOM',
        );

        await new Promise((r) => setTimeout(r, 1100));
        assert.equal(jobPolls, pollsAtClose, 'close() must stop LabView poll timer');

        // Re-open when this.data is already populated -> must remount LabView cleanly
        modal.open();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(runCalls, 1, 're-open with cached data should not re-fetch /run');
        assert.equal(requestedLabIds.length, 2, 're-open must create and load a fresh LabView');
        assert.ok(
          document.body.querySelector('.lab-view[data-lab-toolkit="pyneb"]'),
          're-open must remount LabView into DOM',
        );
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        window.requestAnimationFrame = origRaf;
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
        labApi.run = origRun;
        labApi.job = origJob;
        (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = origCreateObjectURL;
        (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = origRevokeObjectURL;
      }
    });
  });
});
