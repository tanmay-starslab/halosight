import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { labApi, type LabJobView, type LabManifest } from '../../lib/labClient';
import { TridentYtToolkitModal } from '../TridentYtToolkitModal';
import { ProspectorToolkitModal } from '../ProspectorToolkitModal';
import { CloudyToolkitModal } from '../CloudyToolkitModal';
import { VpfitToolkitModal } from '../VpfitToolkitModal';
import { XspecToolkitModal } from '../XspecToolkitModal';
import { SkirtToolkitModal } from '../SkirtToolkitModal';
import { RascasToolkitModal } from '../RascasToolkitModal';
import { ThorToolkitModal } from '../ThorToolkitModal';
import { AthenaToolkitModal } from '../AthenaToolkitModal';

interface Wave3LabCase {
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

const WAVE3_CASES: readonly Wave3LabCase[] = [
  {
    labId: 'trident-yt',
    pkgName: 'trident',
    tabSelector: '#tyt-tab-lab',
    builtinTabSelector: '#tyt-tab-preview',
    bodyLabSelector: '.tyt-body.tyt-body-lab',
    create: () => new TridentYtToolkitModal(),
  },
  {
    labId: 'prospector',
    pkgName: 'astro-prospector',
    tabSelector: '#prospector-tab-lab',
    builtinTabSelector: '#prospector-tab-sed',
    bodyLabSelector: '.prospector-layout.prospector-layout-lab',
    create: () => new ProspectorToolkitModal(),
  },
  {
    labId: 'cloudy',
    pkgName: 'cloudy',
    tabSelector: '#cloudy-tab-lab',
    builtinTabSelector: '#cloudy-tab-model',
    bodyLabSelector: '.cloudy-tk-body.cloudy-tk-body-lab',
    create: () => new CloudyToolkitModal(),
  },
  {
    labId: 'vpfit',
    pkgName: 'vpfit',
    tabSelector: '#vpfit-main-tab-lab',
    builtinTabSelector: '#vpfit-main-tab-fit',
    bodyLabSelector: '.vpfit-body.vpfit-body-lab',
    create: () => new VpfitToolkitModal(),
  },
  {
    labId: 'xspec',
    pkgName: 'pyxspec',
    tabSelector: '#xspec-main-tab-lab',
    builtinTabSelector: '#xspec-main-tab-spectrum',
    bodyLabSelector: '.xspec-body.xspec-body-lab',
    create: () => new XspecToolkitModal(),
  },
  {
    labId: 'skirt',
    pkgName: 'skirt',
    tabSelector: '#skirt-tab-lab',
    builtinTabSelector: '#skirt-tab-maps',
    bodyLabSelector: '.skirt-body.skirt-body-lab',
    create: () => new SkirtToolkitModal(),
  },
  {
    labId: 'rascas',
    pkgName: 'rascas',
    tabSelector: '#rascas-tab-lab',
    builtinTabSelector: '#rascas-tab-maps',
    bodyLabSelector: '.rascas-tk-body.rascas-tk-body-lab',
    create: () => new RascasToolkitModal(),
  },
  {
    labId: 'thor',
    pkgName: 'thor',
    tabSelector: '#thor-tab-lab',
    builtinTabSelector: '#thor-tab-summary',
    bodyLabSelector: '.thor-body.thor-body-lab',
    create: () => new ThorToolkitModal(),
  },
  {
    labId: 'athena',
    pkgName: 'athena',
    tabSelector: '#athena-tab-lab',
    builtinTabSelector: '#athena-tab-field',
    bodyLabSelector: '.athena-layout.athena-layout-lab',
    create: () => new AthenaToolkitModal(),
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

describe('Wave-3 real-upstream LabView integration in existing modals (happy-dom)', () => {
  for (const c of WAVE3_CASES) {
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
});
