import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { labApi, type LabJobView, type LabManifest } from '../../lib/labClient';
import { GalapyToolkitModal } from '../GalapyToolkitModal';
import { GalaxToolkitModal } from '../GalaxToolkitModal';
import { HaloxToolkitModal } from '../HaloxToolkitModal';
import { PianistpyToolkitModal } from '../PianistpyToolkitModal';
import { PyigmToolkitModal } from '../PyigmToolkitModal';

interface Wave5bLabCase {
  labId: string;
  pkgName: string;
  tabSelector: string;
  builtinTabSelector: string;
  bodyLabSelector: string;
  labPanelSelector: string;
  create: (opts?: { onNotify?: (msg: string, sub?: string) => void }) => {
    el?: HTMLElement;
    open: () => void | Promise<void>;
    close: (opts?: { silent?: boolean }) => void;
    destroy?: () => void;
  };
}

const WAVE5B_CASES: readonly Wave5bLabCase[] = [
  {
    labId: 'galapy',
    pkgName: 'galapy',
    tabSelector: '#gp-tk-tab-lab',
    builtinTabSelector: '#gp-tk-tab-sed',
    bodyLabSelector: '.gp-tk-body.gp-tk-body-lab',
    labPanelSelector: '#gp-tk-panel-lab',
    create: (opts) => new GalapyToolkitModal(opts),
  },
  {
    labId: 'galax',
    pkgName: 'galax',
    tabSelector: '#galax-tk-tab-lab',
    builtinTabSelector: '#galax-tk-tab-orbits',
    bodyLabSelector: '.galax-tk-body.galax-tk-body-lab',
    labPanelSelector: '#galax-tk-panel-lab',
    create: (opts) => new GalaxToolkitModal(opts),
  },
  {
    labId: 'halox',
    pkgName: 'halox',
    tabSelector: '#halox-tab-lab',
    builtinTabSelector: '#halox-tab-charts',
    bodyLabSelector: '.halox-body.halox-body-lab',
    labPanelSelector: '#halox-panel-lab',
    create: (opts) => new HaloxToolkitModal(opts),
  },
  {
    labId: 'pianistpy',
    pkgName: 'pianistpy',
    tabSelector: '#pianistpy-tab-lab',
    builtinTabSelector: '#pianistpy-tab-density',
    bodyLabSelector: '.hs-pianistpy-body.hs-pianistpy-body-lab',
    labPanelSelector: '#pianistpy-panel-lab',
    create: (opts) => new PianistpyToolkitModal(opts),
  },
  {
    labId: 'pyigm',
    pkgName: 'pyigm',
    tabSelector: '#pyigm-tab-lab',
    builtinTabSelector: '#pyigm-tab-cddf',
    bodyLabSelector: '.pyigm-tk-body.pyigm-tk-body-lab',
    labPanelSelector: '#pyigm-panel-lab',
    create: (opts) => new PyigmToolkitModal(opts),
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
        extensions: ['.csv', '.tsv', '.json'],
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

describe('Wave-5b LabView integration in existing modals (happy-dom)', () => {
  for (const c of WAVE5B_CASES) {
    it(`${c.labId}: lazy-mounts LabView with exact manifest id, preserves existing tabs, and disposes on close()`, async () => {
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

          const labPanel = document.body.querySelector<HTMLElement>(c.labPanelSelector);
          assert.ok(labPanel, `${c.labId}: missing ${c.labPanelSelector}`);
          assert.equal(labPanel.hidden, true);

          labTab.click();
          await tick();

          assert.equal(labTab.getAttribute('aria-selected'), 'true');
          assert.equal(labTab.getAttribute('tabindex'), '0');
          assert.equal(labPanel.hidden, false);
          assert.deepEqual(requestedLabIds, [c.labId]);
          assert.ok(document.body.querySelector(c.bodyLabSelector), `${c.labId}: missing ${c.bodyLabSelector}`);

          const labViewEl = document.body.querySelector<HTMLElement>(`.lab-view[data-lab-toolkit="${c.labId}"]`);
          assert.ok(labViewEl, `${c.labId}: LabView element not mounted with data-lab-toolkit="${c.labId}"`);
          assert.ok(labViewEl.querySelector('[data-lab-run="run"]'), `${c.labId}: LabView action button not rendered`);
          assert.match(labViewEl.querySelector('[data-lab-badge]')?.textContent ?? '', new RegExp(`${c.pkgName} 1\\.0\\.0`));

          // No dots/bullets or native title attributes in mounted LabView
          assert.doesNotMatch(labViewEl.textContent ?? '', /[\u00b7\u2022]/);
          assert.equal(labViewEl.querySelectorAll('[title]').length, 0);

          // Switching to built-in tab preserves existing UI & clicking back preserves LabView
          const builtinTab = document.body.querySelector<HTMLButtonElement>(c.builtinTabSelector);
          assert.ok(builtinTab, `${c.labId}: missing ${c.builtinTabSelector}`);
          builtinTab.click();
          await tick(10);
          assert.equal(builtinTab.getAttribute('aria-selected'), 'true');
          assert.equal(labPanel.hidden, true);
          assert.equal(document.body.querySelector(c.bodyLabSelector), null);

          labTab.click();
          await tick(10);
          assert.equal(labPanel.hidden, false);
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

          // Re-opening on the lab tab mounts a fresh LabView cleanly and keeps focus off hidden sidebar
          await modal.open();
          await tick();
          assert.equal(requestedLabIds.length, 2);
          assert.ok(document.body.querySelector(`.lab-view[data-lab-toolkit="${c.labId}"]`));
          const activeEl = document.activeElement as HTMLElement | null;
          assert.ok(activeEl, `${c.labId}: expected activeElement on reopen`);
          assert.equal(activeEl, labTab, `${c.labId}: expected focus on visible Your data tab on reopen`);
        } finally {
          modal.destroy?.();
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

    it(`${c.labId}: forwards LabView failure notifications through modal onNotify`, async () => {
      await withDom(async ({ document }) => {
        const origFetch = globalThis.fetch;
        const origGetLab = labApi.getLab;
        const origGetSession = labApi.getSession;
        const origSessions = labApi.sessions;
        const origRun = labApi.run;
        const notices: Array<{ msg: string; sub?: string }> = [];

        globalThis.fetch = (async () =>
          new Response(JSON.stringify({}), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })) as typeof fetch;

        labApi.getLab = async (id: string) => ({
          manifest: makeManifest(id, c.pkgName),
          engine: { available: true, package: c.pkgName, version: '1.0.0', python: 'python3' },
        });
        labApi.getSession = async () => null;
        labApi.sessions = async () => [];
        labApi.run = async () => {
          throw new Error('boom');
        };

        const modal = c.create({ onNotify: (msg, sub) => notices.push({ msg, sub }) });
        try {
          if (modal.el && !modal.el.isConnected) document.body.appendChild(modal.el);
          await modal.open();
          await tick();
          document.body.querySelector<HTMLButtonElement>(c.tabSelector)?.click();
          await tick();
          document.body.querySelector<HTMLButtonElement>(`[data-lab-toolkit="${c.labId}"] [data-lab-run="run"]`)?.click();
          await tick();
          assert.deepEqual(notices, [{ msg: 'Run failed', sub: 'boom' }]);
        } finally {
          modal.destroy?.();
          globalThis.fetch = origFetch;
          labApi.getLab = origGetLab;
          labApi.getSession = origGetSession;
          labApi.sessions = origSessions;
          labApi.run = origRun;
        }
      });
    });
  }

  it('ui/src/main.ts wires onNotify into all 5 wave-5b modal factories', () => {
    const mainPath = resolve(process.cwd(), 'src/main.ts');
    const src = readFileSync(mainPath, 'utf8');
    for (const ctor of [
      'GalapyToolkitModal',
      'GalaxToolkitModal',
      'HaloxToolkitModal',
      'PyigmToolkitModal',
      'PianistpyToolkitModal',
    ]) {
      const re = new RegExp(`new m\\.${ctor}\\(\\{[\\s\\S]*?\\}\\),[\\s\\S]*?lazyModalBase`);
      const block = src.match(re)?.[0] ?? '';
      assert.match(block, /onNotify:\s*\(msg,\s*sub\)\s*=>\s*showToast\(msg,\s*sub\)/, `main.ts must wire onNotify into ${ctor}`);
    }
  });
});
