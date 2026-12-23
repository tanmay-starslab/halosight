import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { uploadToBar } from '../../test/realToolsModal';
import { labApi, type LabJobView, type LabManifest } from '../../lib/labClient';
import { PynbodyToolkitModal } from '../PynbodyToolkitModal';
import { DspsToolkitModal } from '../DspsToolkitModal';
import { RockstarToolkitModal } from '../RockstarToolkitModal';
import { GalfitToolkitModal } from '../GalfitToolkitModal';
import { CigaleToolkitModal } from '../CigaleToolkitModal';
import { EmceeDynestyToolkitModal } from '../EmceeDynestyToolkitModal';
import { EazySextractorToolkitModal } from '../EazySextractorToolkitModal';
import { HalotoolsToolkitModal } from '../HalotoolsToolkitModal';
import { ReboundToolkitModal } from '../ReboundToolkitModal';

interface Wave5LabCase {
  labId: string;
  pkgName: string;
  tabSelector: string;
  builtinTabSelector: string;
  bodyLabSelector: string;
  create: () => {
    el?: HTMLElement;
    open: () => void | Promise<void>;
    close: (opts?: { silent?: boolean }) => void;
    destroy?: () => void;
    dispose?: () => void;
  };
}

const WAVE5_CASES: readonly Wave5LabCase[] = [
  {
    labId: 'pynbody-tangos',
    pkgName: 'pynbody',
    tabSelector: '#pynbody-tab-lab',
    builtinTabSelector: '#pynbody-tab-profiles',
    bodyLabSelector: '.pynbody-tk-body.pynbody-tk-body-lab',
    create: () => new PynbodyToolkitModal(),
  },
  {
    labId: 'dsps',
    pkgName: 'dsps',
    tabSelector: '#dsps-tab-lab',
    builtinTabSelector: '#dsps-tab-sfh',
    bodyLabSelector: '.dsps-body.dsps-body-lab',
    create: () => new DspsToolkitModal(),
  },
  {
    labId: 'rockstar',
    pkgName: 'ytree',
    tabSelector: '#rockstar-tab-lab',
    builtinTabSelector: '#rockstar-tab-phase',
    bodyLabSelector: '.rockstar-tk-body.rockstar-tk-body-lab',
    create: () => new RockstarToolkitModal(),
  },
  {
    labId: 'galfit',
    pkgName: 'statmorph',
    tabSelector: '#gf-main-tab-lab',
    builtinTabSelector: '#gf-main-tab-fit',
    bodyLabSelector: '.gf-body.gf-body-lab',
    create: () => new GalfitToolkitModal(),
  },
  {
    labId: 'cigale',
    pkgName: 'pcigale',
    tabSelector: '#cigale-tab-lab',
    builtinTabSelector: '#cigale-tab-sed',
    bodyLabSelector: '.cigale-body.cigale-body-lab',
    create: () => new CigaleToolkitModal(),
  },
  {
    labId: 'emcee-dynesty',
    pkgName: 'emcee',
    tabSelector: '#ed-tab-lab',
    builtinTabSelector: '#ed-tab-corner',
    bodyLabSelector: '.emcee-dynesty-body.emcee-dynesty-body-lab',
    create: () => new EmceeDynestyToolkitModal(),
  },
  {
    labId: 'eazy-sextractor',
    pkgName: 'eazy',
    tabSelector: '#ezs-tab-lab',
    builtinTabSelector: '#ezs-tab-eazy',
    bodyLabSelector: '#ezs-panel-lab:not([hidden])',
    create: () => new EazySextractorToolkitModal(),
  },
  {
    labId: 'halotools',
    pkgName: 'halotools',
    tabSelector: '#ht-tab-lab',
    builtinTabSelector: '#ht-tab-charts',
    bodyLabSelector: '.ht-body.ht-body-lab',
    create: () => new HalotoolsToolkitModal(),
  },
  {
    labId: 'rebound',
    pkgName: 'rebound',
    tabSelector: '#rebound-tab-lab',
    builtinTabSelector: '#rebound-tab-orbits',
    bodyLabSelector: '.rebound-tk-body.rebound-tk-body-lab',
    create: () => new ReboundToolkitModal(),
  },
];

function makeManifest(labId: string, pkgName: string): LabManifest {
  return {
    id: labId,
    name: labId,
    summary: `Upstream ${pkgName} lab`,
    upstream: {
      package: pkgName,
      import: pkgName.replace(/-/g, '_'),
      citation: 'Test citation',
      backend_id: labId,
    },
    inputs: [
      {
        id: 'input',
        kind: 'table',
        label: 'Input file',
        required: false,
        extensions: ['.dat', '.hdf5', '.csv'],
        max_bytes: 1024,
      },
    ],
    options: [
      {
        id: 'figure',
        type: 'bool',
        label: 'Plot',
        default: true,
      },
    ],
    actions: [
      {
        id: 'run',
        label: `Run ${pkgName}`,
        entry: 'adapter.py:run',
        timeout_s: 60,
        outputs: ['table:summary'],
      },
    ],
  };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('Wave-5 real-upstream LabView integration in existing modals (happy-dom)', () => {
  for (const c of WAVE5_CASES) {
    it(`${c.labId}: mounts LabView with exact manifest id, switches tabs cleanly, and disposes on close()`, async () => {
      await withDom(async ({ document }) => {
        const origFetch = globalThis.fetch;
        const origGetLab = labApi.getLab;
        const origGetSession = labApi.getSession;
        const origSessions = labApi.sessions;
        const origJob = labApi.job;
        const origRun = labApi.run;
        const origCreateObjectURL = globalThis.URL.createObjectURL;
        const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

        const requestedLabIds: string[] = [];
        let jobPolls = 0;

        let urlSeq = 0;
        (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () =>
          `blob:${c.labId}-${++urlSeq}`;
        (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};

        globalThis.fetch = (async () =>
          new Response(JSON.stringify({}), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })) as typeof fetch;

        labApi.getLab = async (id: string) => {
          requestedLabIds.push(id);
          return {
            manifest: makeManifest(id, c.pkgName),
            engine: { available: true, package: c.pkgName, version: '1.0.0', python: 'python3' },
          };
        };
        labApi.getSession = async () => null;
        labApi.sessions = async () => [];
        labApi.run = async () => ({ job_id: `${c.labId}-job-1` });
        labApi.job = async (jobId: string): Promise<LabJobView> => {
          jobPolls += 1;
          return {
            job: { job_id: jobId, toolkit: c.labId, action: 'run', status: 'running' },
            progress: 0.5,
            stage: 'running',
            engines: [{ step: 'run', package: c.pkgName, version: '1.0.0' }],
            artifacts: [],
            messages: [],
            summary: null,
            log_tail: '',
          };
        };

        const modal = c.create();
        try {
          if (modal.el && !modal.el.isConnected) document.body.appendChild(modal.el);
          await modal.open();
          await tick();

          // LabView is lazy-mounted only when switching to the Your data tab
          assert.equal(requestedLabIds.length, 0);
          const labTab = document.body.querySelector<HTMLButtonElement>(c.tabSelector);
          assert.ok(labTab, `${c.labId}: missing ${c.tabSelector}`);
          assert.equal(labTab.getAttribute('role'), 'tab');
          assert.equal(labTab.getAttribute('aria-selected'), 'false');
          assert.equal(labTab.dataset.cursor, 'pointer');
          assert.ok((labTab.dataset.tooltip ?? '').length > 0, `${c.labId}: lab tab needs data-tooltip`);

          labTab.click();
          await tick();

          assert.equal(labTab.getAttribute('aria-selected'), 'true');
          assert.equal(labTab.getAttribute('tabindex'), '0');
          assert.deepEqual(requestedLabIds, [c.labId]);
          assert.ok(document.body.querySelector(c.bodyLabSelector), `${c.labId}: missing ${c.bodyLabSelector}`);

          const labViewEl = document.body.querySelector<HTMLElement>(`.lab-view[data-lab-toolkit="${c.labId}"]`);
          assert.ok(labViewEl, `${c.labId}: LabView element not mounted with data-lab-toolkit="${c.labId}"`);
          assert.ok(labViewEl.querySelector(`[data-lab-run="run"]`), `${c.labId}: LabView action button not rendered`);
          assert.match(labViewEl.querySelector('[data-lab-badge]')?.textContent ?? '', new RegExp(`${c.pkgName} 1\\.0\\.0`));

          // No dots/pipes or native title attributes in mounted LabView
          assert.doesNotMatch(labViewEl.textContent ?? '', /[\u00b7\u2022]/);
          assert.equal(labViewEl.querySelectorAll('[title]').length, 0);

          // Switching to built-in tab preserves existing UI & clicking back preserves LabView
          const builtinTab = document.body.querySelector<HTMLButtonElement>(c.builtinTabSelector);
          assert.ok(builtinTab, `${c.labId}: missing ${c.builtinTabSelector}`);
          builtinTab.click();
          await tick(10);
          assert.equal(builtinTab.getAttribute('aria-selected'), 'true');
          assert.equal(document.body.querySelector(c.bodyLabSelector), null);

          labTab.click();
          await tick(10);
          assert.equal(requestedLabIds.length, 1, `${c.labId}: LabView should not reload on tab switch`);

          // Start a running job to verify poll timer cleanup on close()
          labViewEl.querySelector<HTMLButtonElement>('[data-lab-run="run"]')?.click();
          await tick(30);
          const pollsAtClose = jobPolls;
          assert.ok(pollsAtClose >= 1, `${c.labId}: expected at least 1 poll while running`);

          // Closing modal disposes LabView cleanly and stops polling
          modal.close({ silent: true });
          assert.equal(
            document.body.querySelector(`.lab-view[data-lab-toolkit="${c.labId}"]`),
            null,
            `${c.labId}: close() must remove LabView from DOM`,
          );

          await tick(1100);
          assert.equal(jobPolls, pollsAtClose, `${c.labId}: poll timer must stop on close()`);

          // Re-opening on the lab tab mounts a fresh LabView cleanly
          await modal.open();
          await tick();
          assert.equal(requestedLabIds.length, 2);
          assert.ok(document.body.querySelector(`.lab-view[data-lab-toolkit="${c.labId}"]`));
        } finally {
          modal.destroy?.();
          modal.dispose?.();
          globalThis.fetch = origFetch;
          labApi.getLab = origGetLab;
          labApi.getSession = origGetSession;
          labApi.sessions = origSessions;
          labApi.job = origJob;
          labApi.run = origRun;
          (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = origCreateObjectURL;
          (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = origRevokeObjectURL;
        }
      });
    });
  }

  it('eazy-sextractor: keeps fallback banner hidden on Your data during status refresh and syncs visibility on async upstream result', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;

      let resolveEnv!: (res: Response) => void;
      let resolveUpstream!: (res: Response) => void;

      globalThis.fetch = ((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/envs')) {
          return new Promise<Response>((resolve) => {
            resolveEnv = resolve;
          });
        }
        if (url.includes('/api/toolkits/eazy-sextractor/run')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                engine: {
                  requested_mode: 'auto',
                  active_engine: 'analytical_rust',
                  fallback_reason: 'eazy_py not installed in managed env',
                  probe: {
                    native_rust_ready: true,
                    eazy_cli: { name: 'eazy', available: false, binary_or_module: 'eazy', version_hint: null },
                    eazy_py: { name: 'eazy', available: false, binary_or_module: 'eazy', version_hint: null },
                    sextractor_cli: { name: 'sex', available: false, binary_or_module: 'sex', version_hint: null },
                    sep_python: { name: 'sep', available: false, binary_or_module: 'sep', version_hint: null },
                  },
                },
                eazy: {
                  preset: 'jades_z8',
                  z_true_ref: 8.5,
                  z_peak: 8.48,
                  z_med: 8.47,
                  z_16: 8.31,
                  z_84: 8.62,
                  odds: 0.94,
                  chi2_min: 1.1,
                  chi2_red: 0.55,
                  pz_integral: 1.0,
                  pz_curve: [{ z: 8.4, chi2: 1.2, pz: 0.8, cdf: 0.4 }],
                  band_fits: [
                    {
                      band: 'F090W',
                      lambda_um: 0.9,
                      flux_obs_ujy: 0.01,
                      flux_err_ujy: 0.02,
                      flux_model_ujy: 0.0,
                      residual_sigma: 0.5,
                    },
                  ],
                  template_weights: [{ name: 't1', weight: 1, fraction: 1 }],
                },
                sextractor: {
                  width: 8,
                  height: 8,
                  global_back: 0,
                  global_rms: 1,
                  mesh_nx: 1,
                  mesh_ny: 1,
                  mesh_back: [0],
                  mesh_rms: [1],
                  image: new Array(64).fill(0),
                  background_2d: new Array(64).fill(0),
                  sub_image: new Array(64).fill(0),
                  segmap: new Array(64).fill(0),
                  sources: [],
                  n_detected: 0,
                  n_deblended: 0,
                },
                exports: {
                  zphot_param: '',
                  default_sex: '',
                  run_sep_py: 'fits_path: str = "science.fits"',
                  bibtex: '',
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (url.includes('/api/mcmc-sim/inspect-upload')) {
          return new Response(JSON.stringify({ filename: 'data.csv', format: 'csv', warnings: [] }), { status: 200 });
        }
        if (url.includes('/api/mcmc-sim/upstream-run')) {
          return new Promise<Response>((resolve) => {
            resolveUpstream = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 404, headers: { 'Content-Type': 'application/json' } }),
        );
      }) as typeof fetch;

      labApi.getLab = async (id: string) => ({
        manifest: makeManifest(id, 'eazy'),
        engine: { available: true, package: 'eazy', version: '1.0.0', python: 'python3' },
      });
      labApi.getSession = async () => null;
      labApi.sessions = async () => [];

      const modal = new EazySextractorToolkitModal();
      try {
        document.body.appendChild(modal.el);
        modal.open('eazy');
        await tick(20);

        const banner = modal.el.querySelector<HTMLElement>('[data-ezs-fallback-banner]')!;
        const bodyPanel = modal.el.querySelector<HTMLElement>('#ezs-tabpanel')!;
        const labPanel = modal.el.querySelector<HTMLElement>('#ezs-panel-lab')!;
        const rtSlot = modal.el.querySelector<HTMLElement>('[data-ezs-realtools-slot]')!;
        const badge = modal.el.querySelector<HTMLElement>('[data-ezs-engine-badge]')!;
        const sepTab = modal.el.querySelector<HTMLButtonElement>('#ezs-tab-sextractor')!;
        const labTab = modal.el.querySelector<HTMLButtonElement>('#ezs-tab-lab')!;

        // Fallback banner is shown on built-in tab
        assert.equal(banner.hidden, false);

        // Start an async upstream run, then switch to Your data before it completes
        await uploadToBar(modal.el);
        modal.el.querySelector<HTMLButtonElement>('[data-rt-run-upstream]')!.click();
        labTab.click();
        await tick(10);
        assert.equal(banner.hidden, true);
        assert.equal(labPanel.hidden, false);

        // Resolve env probe while on Your data -> onStatusChanged must keep fallback banner hidden
        resolveEnv(
          new Response(
            JSON.stringify({
              uv_available: true,
              groups: [{ id: 'sed', state: 'ready', packages: ['eazy', 'sep'] }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await tick(20);
        assert.equal(banner.hidden, true, 'fallback banner must remain hidden while on Your data');
        assert.equal(badge.hidden, true);
        assert.equal(rtSlot.hidden, true);

        // Resolve upstream SEP result while on Your data -> must sync panels via setTab()
        resolveUpstream(
          new Response(
            JSON.stringify({
              engine_mode: 'upstream',
              upstream_available: true,
              env_group: 'sed',
              packages: [{ name: 'sep', installed: true, version: '1.4.1' }],
              warnings: [],
              result: {
                mode: 'sep_extract',
                width: 8,
                height: 8,
                back_size: 8,
                global_back: 0,
                global_rms: 1,
                n_sources: 1,
                n_deblended: 0,
                preview_width: 8,
                preview_height: 8,
                preview_sub_image: new Array(64).fill(0),
                sources: [
                  {
                    id: 1,
                    x: 4,
                    y: 4,
                    a_px: 1.5,
                    b_px: 1.2,
                    ellipticity: 0.2,
                    kron_radius: 2.5,
                    flux_auto: 123.4,
                    mag_auto: 22.1,
                    peak_snr: 25.0,
                    flags: 0,
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
        await tick(20);

        assert.equal(sepTab.getAttribute('aria-selected'), 'true');
        assert.equal(labPanel.hidden, true, 'lab panel must hide when async result switches to built-in tab');
        assert.equal(bodyPanel.hidden, false, 'built-in panel must unhide on async result');
        assert.equal(rtSlot.hidden, false, 'realtools slot must unhide on async result');
        assert.equal(badge.hidden, false, 'engine badge must unhide on async result');
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
      }
    });
  });

  it('rebound: reopening on Your data focuses a visible tab rather than hidden sidebar control', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({}), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;
      labApi.getLab = async (id: string) => ({
        manifest: makeManifest(id, 'rebound'),
        engine: { available: true, package: 'rebound', version: '1.0.0', python: 'python3' },
      });
      labApi.getSession = async () => null;
      labApi.sessions = async () => [];

      const modal = new ReboundToolkitModal();
      try {
        document.body.appendChild(modal.el);
        modal.open();
        await tick();

        const labTab = modal.el.querySelector<HTMLButtonElement>('#rebound-tab-lab')!;
        labTab.click();
        await tick();

        modal.close({ silent: true });
        modal.open();
        await tick();

        const activeEl = document.activeElement as HTMLElement | null;
        assert.ok(activeEl, 'expected an activeElement after reopening ReboundToolkitModal');
        assert.equal(activeEl, labTab, 'expected focus on visible Your data tab when reopening in lab mode');
        assert.equal(activeEl.closest('.rebound-tk-sidebar'), null, 'focus must not land inside hidden sidebar');
      } finally {
        modal.close({ silent: true });
        globalThis.fetch = origFetch;
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
      }
    });
  });
});
