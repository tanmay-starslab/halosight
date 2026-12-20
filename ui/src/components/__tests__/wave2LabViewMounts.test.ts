import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { labApi, type LabJobView, type LabManifest } from '../../lib/labClient';
import { RamsesToolkitModal } from '../RamsesToolkitModal';
import { EnzoGrackleToolkitModal } from '../EnzoGrackleToolkitModal';
import { VoigtfitToolkitModal } from '../VoigtfitToolkitModal';
import { LinetoolsToolkitModal } from '../LinetoolsToolkitModal';
import { BagpipesToolkitModal } from '../BagpipesToolkitModal';
import { ColossusToolkitModal } from '../ColossusToolkitModal';
import { GalpyToolkitModal } from '../GalpyToolkitModal';
import { CambClassToolkitModal } from '../CambClassToolkitModal';

interface Wave2LabCase {
  labId: string;
  pkgName: string;
  tabSelector: string;
  builtinTabSelector: string;
  bodyLabSelector: string;
  create: () => {
    el?: HTMLElement;
    open: () => void;
    close: (opts?: { silent?: boolean }) => void;
    destroy: () => void;
  };
}

const WAVE2_CASES: readonly Wave2LabCase[] = [
  {
    labId: 'ramses',
    pkgName: 'osyris',
    tabSelector: '#ramses-plot-tab-lab',
    builtinTabSelector: '#ramses-plot-tab-octree',
    bodyLabSelector: '.ramses-body.ramses-body-lab',
    create: () => new RamsesToolkitModal(),
  },
  {
    labId: 'enzo-grackle',
    pkgName: 'gracklepy',
    tabSelector: '#enzo-tab-lab',
    builtinTabSelector: '#enzo-tab-cooling',
    bodyLabSelector: '.enzo-body.enzo-body-lab',
    create: () => new EnzoGrackleToolkitModal(),
  },
  {
    labId: 'voigtfit',
    pkgName: 'VoigtFit',
    tabSelector: '#vf-main-tab-lab',
    builtinTabSelector: '#vf-main-tab-fit',
    bodyLabSelector: '.vf-tk-body.vf-tk-body-lab',
    create: () => new VoigtfitToolkitModal(),
  },
  {
    labId: 'linetools',
    pkgName: 'linetools',
    tabSelector: '#lt-tab-lab',
    builtinTabSelector: '#lt-tab-stack',
    bodyLabSelector: '.lt-tk-body.lt-tk-body-lab',
    create: () => new LinetoolsToolkitModal(),
  },
  {
    labId: 'bagpipes',
    pkgName: 'bagpipes',
    tabSelector: '#bagpipes-tab-lab',
    builtinTabSelector: '#bagpipes-tab-joint',
    bodyLabSelector: '.sps-body.sps-body-lab',
    create: () => new BagpipesToolkitModal(),
  },
  {
    labId: 'colossus',
    pkgName: 'colossus',
    tabSelector: '#colossus-tab-lab',
    builtinTabSelector: '#colossus-tab-profiles',
    bodyLabSelector: '.colossus-tk-body.colossus-tk-body-lab',
    create: () => new ColossusToolkitModal(),
  },
  {
    labId: 'galpy-gala',
    pkgName: 'galpy',
    tabSelector: '#galpy-tab-lab',
    builtinTabSelector: '#galpy-tab-orbit',
    bodyLabSelector: '.galpy-tk-body.galpy-tk-body-lab',
    create: () => new GalpyToolkitModal(),
  },
  {
    labId: 'camb-class',
    pkgName: 'camb',
    tabSelector: '#camb-tab-lab',
    builtinTabSelector: '#camb-tab-cmb',
    bodyLabSelector: '.camb-modal-body.camb-body-lab',
    create: () => new CambClassToolkitModal(),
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
        extensions: ['.dat', '.hdf5'],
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

describe('Wave-2 real-upstream LabView integration in existing modals (happy-dom)', () => {
  for (const c of WAVE2_CASES) {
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
        const createdUrls: string[] = [];
        const revokedUrls: string[] = [];
        let jobPolls = 0;

        (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => {
          const url = `blob:${c.labId}-${createdUrls.length + 1}`;
          createdUrls.push(url);
          return url;
        };
        (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = (u: string) => {
          revokedUrls.push(u);
        };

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
          modal.open();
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
          modal.open();
          await tick();
          assert.equal(requestedLabIds.length, 2);
          assert.ok(document.body.querySelector(`.lab-view[data-lab-toolkit="${c.labId}"]`));
        } finally {
          modal.destroy();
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

  it('galpy-gala: detaches LabView when switching back to built-in tabs while simulation is failed or pending', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;

      let getLabCalls = 0;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: 'solver offline' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;
      labApi.getLab = async (id: string) => {
        getLabCalls += 1;
        return {
          manifest: makeManifest(id, 'galpy'),
          engine: { available: true, package: 'galpy', version: '1.10.2', python: 'python3' },
        };
      };
      labApi.getSession = async () => null;
      labApi.sessions = async () => [];

      const modal = new GalpyToolkitModal();
      try {
        modal.open();
        await tick();

        const labTab = document.body.querySelector<HTMLButtonElement>('#galpy-tab-lab')!;
        labTab.click();
        await tick();

        const stage = document.body.querySelector<HTMLElement>('#galpy-stage')!;
        assert.ok(stage.querySelector('.lab-view[data-lab-toolkit="galpy-gala"]'));

        // Clicking LabView's Built-in (HaloSight) button detaches LabView even when this.result is null
        stage.querySelector<HTMLButtonElement>('[data-lab-builtin]')?.click();
        await tick();
        assert.equal(stage.querySelector('.lab-view'), null);
        assert.equal(document.body.querySelector('.galpy-tk-body.galpy-tk-body-lab'), null);
        assert.match(stage.textContent ?? '', /solver offline/);

        // Switching back to Your data preserves the existing LabView without reloading
        labTab.click();
        await tick();
        assert.ok(stage.querySelector('.lab-view[data-lab-toolkit="galpy-gala"]'));
        assert.equal(getLabCalls, 1);

        // Switching to rotcurve / conservation / export also detaches LabView when this.result is null
        for (const tabId of ['#galpy-tab-rotcurve', '#galpy-tab-conservation', '#galpy-tab-export']) {
          labTab.click();
          await tick(5);
          assert.ok(stage.querySelector('.lab-view[data-lab-toolkit="galpy-gala"]'));
          document.body.querySelector<HTMLButtonElement>(tabId)?.click();
          await tick(5);
          assert.equal(stage.querySelector('.lab-view'), null, `${tabId} must detach LabView`);
        }
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
      }
    });
  });
});
