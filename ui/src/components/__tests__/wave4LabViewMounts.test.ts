import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { labApi, type LabJobView, type LabManifest } from '../../lib/labClient';
import { RadexToolkitModal } from '../RadexToolkitModal';
import { PpxfToolkitModal } from '../PpxfToolkitModal';
import { LenstronomyToolkitModal } from '../LenstronomyToolkitModal';
import { PhoebeToolkitModal } from '../PhoebeToolkitModal';

interface Wave4LabCase {
  labId: string;
  pkgName: string;
  tabSelector: string;
  builtinTabSelector: string;
  bodyLabSelector: string;
  controlsSelector: string;
  assertComputedHidden?: boolean;
  create: () => {
    el?: HTMLElement;
    open: () => void | Promise<void>;
    close: (opts?: { silent?: boolean }) => void;
    destroy?: () => void;
    dispose?: () => void;
  };
}

const WAVE4_CASES: readonly Wave4LabCase[] = [
  {
    labId: 'radex',
    pkgName: 'pythonradex',
    tabSelector: '#radex-tab-lab',
    builtinTabSelector: '#radex-tab-sled',
    bodyLabSelector: '.radex-body.radex-body-lab',
    controlsSelector: '.radex-controls',
    create: () => new RadexToolkitModal(),
  },
  {
    labId: 'ppxf',
    pkgName: 'ppxf',
    tabSelector: '#ppxf-tab-lab',
    builtinTabSelector: '#ppxf-tab-spectrum',
    bodyLabSelector: '.ppxf-dialog.ppxf-dialog-lab',
    controlsSelector: '.ppxf-controls',
    assertComputedHidden: true,
    create: () => new PpxfToolkitModal(),
  },
  {
    labId: 'lenstronomy',
    pkgName: 'lenstronomy',
    tabSelector: '#lens-tab-lab',
    builtinTabSelector: '#lens-tab-image',
    bodyLabSelector: '.lenstronomy-body.lenstronomy-body-lab',
    controlsSelector: '.lenstronomy-controls',
    create: () => new LenstronomyToolkitModal(),
  },
  {
    labId: 'phoebe',
    pkgName: 'phoebe',
    tabSelector: '#phoebe-tab-lab',
    builtinTabSelector: '#phoebe-tab-lc_rv',
    bodyLabSelector: '.phoebe-body.phoebe-body-lab',
    controlsSelector: '.phoebe-controls',
    assertComputedHidden: true,
    create: () => new PhoebeToolkitModal(),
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
        extensions: ['.dat', '.csv'],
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

describe('Wave-4 real-upstream LabView integration in existing modals (happy-dom)', () => {
  for (const c of WAVE4_CASES) {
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

          const controlsEl = document.body.querySelector<HTMLElement>(c.controlsSelector);
          assert.ok(controlsEl, `${c.labId}: missing ${c.controlsSelector}`);
          assert.equal(controlsEl.style.display, '', `${c.labId}: controls must not carry inline display override`);
          if (c.assertComputedHidden) {
            const win = document.defaultView;
            assert.ok(win, `${c.labId}: missing document.defaultView`);
            assert.equal(win.getComputedStyle(controlsEl).display, 'none', `${c.labId}: controls must be hidden on lab tab`);
          }
          if (c.labId === 'phoebe') {
            assert.equal(controlsEl.hidden, true, 'phoebe: .phoebe-controls must be hidden on lab tab');
          }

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
          if (c.assertComputedHidden) {
            const win = document.defaultView;
            assert.ok(win);
            assert.notEqual(win.getComputedStyle(controlsEl).display, 'none', `${c.labId}: controls must restore on built-in tab`);
          }
          if (c.labId === 'phoebe') {
            assert.equal(controlsEl.hidden, false, 'phoebe: .phoebe-controls must restore on built-in tab');
          }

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
