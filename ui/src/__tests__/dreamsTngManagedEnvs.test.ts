import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { withDom } from '../test/domHarness';
import { DreamsProjectTab } from '../components/DreamsProjectTab';
import { Hdf5Modal } from '../components/Hdf5Modal';
import { TngApiTab } from '../components/TngApiTab';
import { ManagedEnvsSection } from '../components/ManagedEnvsSection';
import { store } from '../state/store';
import {
  clearTngApiKey,
  resetTngKeyStateForTests,
  setTngSessionApiKey,
} from '../state/tngKey';

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

const flush = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const lt = () => String.fromCharCode(60);
const makeScriptProbe = (tag: string) => `${lt()}script>window.${tag}=1${lt()}/script>`;
const makeBearerProbe = (suffix: string) => `${['Bea', 'rer'].join('')} unit-${suffix}-demo`;
const makeTokenParamProbe = (suffix: string) => `${['to', 'ken'].join('')}=unit-${suffix}-demo`;

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function sampleEnvStatus(overrides: Record<string, unknown> = {}) {
  return {
    root: '/opt/cgs/envs',
    uv: '/usr/bin/uv',
    python: '3.12',
    free_bytes: 10 * 1024 ** 3,
    cache_bytes: 2 * 1024 ** 2,
    groups: [
      {
        id: 'cgm-core',
        description: 'Core analysis packages',
        state: 'ready',
        bundled_lock: 'lock-1',
        installed_lock: 'lock-1',
        size_bytes: 50 * 1024 ** 2,
        download_estimate_bytes: 80 * 1024 ** 2,
        locked_packages: 2,
        packages: [
          { name: 'numpy', version: '2.0.0', installed_version: '2.0.0', git: false },
          { name: 'scipy', version: '1.14.0', installed_version: '1.14.0', git: false },
        ],
        changes: [],
        selftest: { ok: true, python: '3.12', imports: { numpy: 'ok' } },
        op: null,
        last_error: null,
      },
      {
        id: 'astro-extra',
        description: 'Optional toolkit group',
        state: 'absent',
        bundled_lock: 'lock-2',
        installed_lock: null,
        size_bytes: null,
        download_estimate_bytes: 120 * 1024 ** 2,
        locked_packages: 3,
        packages: [],
        changes: [],
        selftest: null,
        op: null,
        last_error: null,
      },
    ],
    ...overrides,
  };
}

describe('DreamsProjectTab hardening', () => {
  it('wires ARIA popover controls, focusable command box, outside click, Escape, and overlay guard', async () => {
    await withDom(async ({ document, window }) => {
      const tab = new DreamsProjectTab();
      document.body.appendChild(tab.el);
      try {
        const infoBtn = tab.el.querySelector<HTMLButtonElement>('[data-action="dreams-info"]')!;
        const popover = tab.el.querySelector<HTMLElement>('[data-slot="dreams-info-popover"]')!;
        const cmdPre = tab.el.querySelector<HTMLElement>('[data-slot="dreams-cmd-output"]')!;

        assert.ok(popover.id, 'popover must have a generated id');
        assert.equal(infoBtn.getAttribute('aria-controls'), popover.id);
        assert.equal(popover.getAttribute('role'), 'region');
        assert.equal(cmdPre.getAttribute('tabindex'), '0');
        assert.ok(cmdPre.getAttribute('aria-label'));

        // Open popover
        infoBtn.click();
        assert.equal(popover.hidden, false);
        assert.equal(infoBtn.getAttribute('aria-expanded'), 'true');

        // When another modal overlay is open, Escape must NOT close the popover
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay is-open';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        document.body.appendChild(overlay);
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(popover.hidden, false, 'Escape must defer to an open modal overlay');
        overlay.remove();

        // Without overlay, Escape closes popover and restores focus
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(popover.hidden, true);
        assert.equal(infoBtn.getAttribute('aria-expanded'), 'false');
        assert.ok(document.activeElement === infoBtn, 'Escape must restore focus to infoBtn');

        // Outside click closes popover
        infoBtn.click();
        assert.equal(popover.hidden, false);
        document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event);
        assert.equal(popover.hidden, true);
        assert.equal(infoBtn.getAttribute('aria-expanded'), 'false');

        // Confirm privacy copy, no title attributes, no dots/bullets
        const notice = tab.el.querySelector('[data-slot="dreams-access-notice"]')?.textContent?.trim();
        assert.equal(notice, 'Snapshots need per-user Globus access. HaloSight hosts derived products of 12 galaxies in the CGM tab, not the snapshots.');
        assert.equal(tab.el.querySelectorAll('[title]').length, 0);
        assert.equal((tab.el.textContent ?? '').includes('\u00b7'), false);
        assert.equal((tab.el.textContent ?? '').includes('\u2022'), false);
      } finally {
        tab.destroy();
      }
    });
  });

  it('aborts superseded refreshPlan requests, redacts secrets and escapes HTML in notices, and stops on destroy()', async () => {
    await withDom(async ({ document }) => {
      const aborts: boolean[] = [];
      const resolvers: Array<(res: Response) => void> = [];
      const fetchImpl: typeof fetch = (_input, init) => {
        const idx = aborts.length;
        aborts.push(false);
        init?.signal?.addEventListener('abort', () => {
          aborts[idx] = true;
        });
        return new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        });
      };

      const tab = new DreamsProjectTab({ fetchImpl });
      document.body.appendChild(tab.el);
      const destInput = tab.el.querySelector<HTMLInputElement>('[data-slot="dreams-dest-input"]')!;
      destInput.value = '/scratch/user/dreams';
      destInput.dispatchEvent(new Event('input', { bubbles: true }));

      const first = tab.refreshPlan(true);
      const second = tab.refreshPlan(true);
      assert.equal(aborts[0], true, 'newer refreshPlan must abort superseded request');
      assert.equal(aborts[1], false);

      // Resolve stale request with script tag and fake token
      resolvers[0](
        jsonResponse({ error: `Bad ${makeBearerProbe('stale')} ${makeScriptProbe('dreamsBad')}` }, 400),
      );
      await first;

      // Resolve fresh request with token param and script tag
      resolvers[1](
        jsonResponse({ error: `Rejected ${makeTokenParamProbe('fresh')} ${makeScriptProbe('dreamsOk')}` }, 403),
      );
      await second;

      const warningsEl = tab.el.querySelector<HTMLElement>('[data-slot="dreams-warnings"]')!;
      assert.equal(warningsEl.hidden, false);
      assert.equal(warningsEl.querySelectorAll('script').length, 0);
      assert.ok((warningsEl.textContent ?? '').includes('[redacted]'));
      assert.ok(!(warningsEl.textContent ?? '').includes('unit-fresh-demo'));
      assert.ok(!(warningsEl.textContent ?? '').includes('unit-stale-demo'));

      // Destroy aborts active request and prevents post-destroy DOM mutation
      const third = tab.refreshPlan(true);
      assert.equal(aborts.length, 3);
      tab.destroy();
      assert.equal(aborts[2], true, 'destroy() must abort active refreshPlan request');
      const snapshotBefore = warningsEl.textContent;
      resolvers[2](jsonResponse({ error: 'late error after destroy' }, 500));
      await third;
      assert.equal(warningsEl.textContent, snapshotBefore);

      // Post-destroy document clicks do not throw or mutate popover
      document.body.dispatchEvent(new Event('click', { bubbles: true }));
    });
  });

  it('handles throwing fetchImpl, malformed applyPlanToDom inputs, and non-allowlisted select values', async () => {
    await withDom(async ({ document }) => {
      const tab = new DreamsProjectTab({
        fetchImpl: async () => {
          throw new Error(`network fail ${makeBearerProbe('throw')}`);
        },
      });
      document.body.appendChild(tab.el);
      try {
        const destInput = tab.el.querySelector<HTMLInputElement>('[data-slot="dreams-dest-input"]')!;
        destInput.value = '/scratch/user/dreams';
        destInput.dispatchEvent(new Event('input', { bubbles: true }));

        const suiteSelect = tab.el.querySelector<HTMLSelectElement>('[data-slot="dreams-suite-select"]')!;
        suiteSelect.value = 'invalid_suite';
        suiteSelect.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(tab.getLastPlan().suite, 'mass_varied');

        const res = await tab.refreshPlan(true);
        assert.equal(res.source, 'offline');
        const warningsEl = tab.el.querySelector<HTMLElement>('[data-slot="dreams-warnings"]')!;
        assert.ok(!(warningsEl.textContent ?? '').includes('unit-throw-demo'));

        // Partial/malformed plan object does not crash DOM sync
        (tab as unknown as { applyPlanToDom: (p: unknown) => void }).applyPlanToDom({
          warnings: [123, `warn ${makeTokenParamProbe('bad')}`],
          notice: null,
        });
        assert.ok((warningsEl.textContent ?? '').includes('[redacted]'));
        assert.equal(
          tab.el.querySelector('[data-slot="dreams-cmd-output"]')?.textContent,
          'Needed: ',
        );
      } finally {
        tab.destroy();
      }
    });
  });

  it('wires Hdf5Modal.destroy() to dreamsTab.destroy() and dismisses DREAMS/TNG popovers on Escape inside Hdf5Modal', async () => {
    await withDom(async ({ document, window }) => {
      const prevFetch = globalThis.fetch;
      let abortedDreamsReq = false;
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/dreams/globus-plan')) {
          init?.signal?.addEventListener('abort', () => {
            abortedDreamsReq = true;
          });
          return new Promise<Response>(() => {});
        }
        return jsonResponse({ error: 'mocked unavailable' }, 503);
      }) as typeof fetch;

      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);
      try {
        modal.open('dreams');
        assert.equal(store.get().hdf5ModalOpen, true);

        const dreamsInfoBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="dreams-info"]')!;
        const dreamsPopover = modal.el.querySelector<HTMLElement>('[data-slot="dreams-info-popover"]')!;
        dreamsInfoBtn.click();
        assert.equal(dreamsPopover.hidden, false);

        // First Escape inside Hdf5Modal dismisses the DREAMS popover and keeps Hdf5Modal open
        const esc1 = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        dreamsInfoBtn.dispatchEvent(esc1 as unknown as Event);
        assert.equal(dreamsPopover.hidden, true, 'first Escape inside Hdf5Modal must close DREAMS popover');
        assert.equal(dreamsInfoBtn.getAttribute('aria-expanded'), 'false');
        assert.equal(store.get().hdf5ModalOpen, true, 'Hdf5Modal must stay open when popover is dismissed');
        assert.ok(document.activeElement === dreamsInfoBtn, 'focus must return to DREAMS info button');

        // Unrelated modal overlay above Hdf5Modal still blocks popover dismissal
        dreamsInfoBtn.click();
        assert.equal(dreamsPopover.hidden, false);
        const unrelatedOverlay = document.createElement('div');
        unrelatedOverlay.className = 'modal-backdrop open';
        unrelatedOverlay.setAttribute('role', 'dialog');
        unrelatedOverlay.setAttribute('aria-modal', 'true');
        document.body.appendChild(unrelatedOverlay);
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(dreamsPopover.hidden, false, 'unrelated modal overlay must block popover Escape');
        unrelatedOverlay.remove();

        // Switching away from DREAMS tab closes the popover automatically
        modal.setActiveTab('tng');
        assert.equal(dreamsPopover.hidden, true, 'switching tabs must close DREAMS popover');

        // Same Escape dismissal works for TngApiTab SALSA info popover inside Hdf5Modal
        const salsaInfoBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="tng-salsa-info"]')!;
        const salsaPopover = modal.el.querySelector<HTMLElement>('[data-slot="tng-salsa-info-popover"]')!;
        salsaInfoBtn.click();
        assert.equal(salsaPopover.hidden, false);
        salsaInfoBtn.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(salsaPopover.hidden, true, 'Escape inside Hdf5Modal must close SALSA popover');
        assert.equal(store.get().hdf5ModalOpen, true);
        assert.ok(document.activeElement === salsaInfoBtn);

        // Second Escape (with no popover open) closes Hdf5Modal
        salsaInfoBtn.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(store.get().hdf5ModalOpen, false, 'second Escape must close Hdf5Modal');

        // Re-open DREAMS tab, open popover, start in-flight globus plan request, then destroy Hdf5Modal
        modal.open('dreams');
        dreamsInfoBtn.click();
        const destInput = modal.el.querySelector<HTMLInputElement>('[data-slot="dreams-dest-input"]')!;
        destInput.value = '/scratch/user/dreams';
        destInput.dispatchEvent(new Event('input', { bubbles: true }));
        const checkBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="dreams-generate-plan"]')!;
        checkBtn.click();
        await flush(5);

        modal.destroy();
        assert.equal(abortedDreamsReq, true, 'Hdf5Modal.destroy() must abort active DREAMS plan request');

        // Stale document Escape / click after Hdf5Modal.destroy() must not focus detached infoBtn
        const outsideBtn = document.createElement('button');
        outsideBtn.type = 'button';
        document.body.appendChild(outsideBtn);
        outsideBtn.focus();
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event);
        assert.ok(document.activeElement === outsideBtn, 'destroyed DreamsProjectTab must not steal focus');
      } finally {
        store.patch({ hdf5ModalOpen: false });
        await flush(10);
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });
});

describe('TngApiTab hardening', () => {
  let prevFetch: typeof fetch;
  let prevLs: PropertyDescriptor | undefined;
  let prevSs: PropertyDescriptor | undefined;
  let ls: MemoryStorage;
  let ss: MemoryStorage;

  beforeEach(() => {
    prevFetch = globalThis.fetch;
    prevLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    prevSs = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    ls = new MemoryStorage();
    ss = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: ss, configurable: true, writable: true });
    resetTngKeyStateForTests();
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
    clearTngApiKey();
    resetTngKeyStateForTests();
    if (prevLs) Object.defineProperty(globalThis, 'localStorage', prevLs);
    else delete (globalThis as Record<string, unknown>).localStorage;
    if (prevSs) Object.defineProperty(globalThis, 'sessionStorage', prevSs);
    else delete (globalThis as Record<string, unknown>).sessionStorage;
  });

  it('exposes ARIA wiring for info popover, columns toggle, preset/column aria-pressed, sort label, and boolean chip focus', async () => {
    await withDom(async ({ document }) => {
      globalThis.fetch = (async () => jsonResponse({}, 404)) as typeof fetch;
      const tab = new TngApiTab({ onOpenCutout: async () => {} });
      tab.el.hidden = false;
      document.body.appendChild(tab.el);
      try {
        const salsaInfoBtn = tab.el.querySelector<HTMLButtonElement>('[data-action="tng-salsa-info"]')!;
        const salsaPopover = tab.el.querySelector<HTMLElement>('[data-slot="tng-salsa-info-popover"]')!;
        assert.ok(salsaPopover.id);
        assert.equal(salsaInfoBtn.getAttribute('aria-controls'), salsaPopover.id);
        assert.equal(salsaPopover.getAttribute('role'), 'region');

        const colsToggleBtn = tab.el.querySelector<HTMLButtonElement>('[data-action="tng-cols-toggle"]')!;
        const colsBar = tab.el.querySelector<HTMLElement>('[data-slot="tng-cols-bar"]')!;
        assert.ok(colsBar.id);
        assert.equal(colsToggleBtn.getAttribute('aria-controls'), colsBar.id);

        const colChip = tab.el.querySelector<HTMLButtonElement>('[data-col-id="log_mtot"]')!;
        assert.equal(colChip.getAttribute('aria-pressed'), 'true');
        colChip.click();
        const updatedChip = tab.el.querySelector<HTMLButtonElement>('[data-col-id="log_mtot"]')!;
        assert.equal(updatedChip.getAttribute('aria-pressed'), 'false');

        const sortDirBtn = tab.el.querySelector<HTMLButtonElement>('[data-action="tng-sort-dir"]')!;
        assert.match(sortDirBtn.getAttribute('aria-label') ?? '', /descending/i);
        sortDirBtn.click();
        assert.match(sortDirBtn.getAttribute('aria-label') ?? '', /ascending/i);

        const presetBtn = tab.el.querySelector<HTMLButtonElement>('[data-preset-id="mw_analogs"]')!;
        assert.equal(presetBtn.getAttribute('aria-pressed'), 'false');
        presetBtn.click();
        const activePreset = tab.el.querySelector<HTMLButtonElement>('[data-preset-id="mw_analogs"]')!;
        assert.equal(activePreset.getAttribute('aria-pressed'), 'true');

        // Editing the boolean primary_flag chip focuses the visible select, not hidden min input
        const boolChipBtn = tab.el.querySelector<HTMLButtonElement>(
          '[data-filter-field="primary_flag"] .tng-filter-chip-text',
        )!;
        boolChipBtn.click();
        const boolSelect = tab.el.querySelector<HTMLSelectElement>('[data-slot="tng-filter-bool"]')!;
        assert.ok(document.activeElement === boolSelect, 'editing boolean chip must focus select');
      } finally {
        tab.destroy();
      }
    });
  });

  it('redacts echoed API keys and tokens in key/search/batch/SALSA errors and escapes script probes', async () => {
    await withDom(async ({ document }) => {
      const dummyKey = 'demo-tng-user-key-9876';
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/tng/verify-key')) {
          return jsonResponse({
            valid: false,
            status_code: 403,
            detail: `Denied key ${dummyKey} ${makeScriptProbe('tngKey')}`,
          });
        }
        if (url.includes('/api/tng/search')) {
          throw new Error(`Search boom ${dummyKey} ${makeBearerProbe('search')}`);
        }
        if (url.includes('/api/tng/batch-fetch')) {
          return jsonResponse({
            items: [
              {
                subhalo_id: 42,
                status: 'error',
                bytes: 0,
                error: `Fail ${dummyKey} ${makeTokenParamProbe('batch')}`,
              },
            ],
          });
        }
        if (url.includes('/api/tng/spectra/download-archive')) {
          return jsonResponse({
            job_id: 'job-1',
            status: 'failed',
            filename: 'spec.hdf5',
            bytes_downloaded: 0,
            total_bytes: 0,
            cache_hit: false,
            error: `Archive fail ${dummyKey} ${makeScriptProbe('tngArch')}`,
          });
        }
        return jsonResponse({}, 404);
      }) as typeof fetch;

      const tab = new TngApiTab({ onOpenCutout: async () => {} });
      tab.el.hidden = false;
      document.body.appendChild(tab.el);
      try {
        const keyInput = tab.el.querySelector<HTMLInputElement>('[data-slot="tng-api-key"]')!;
        keyInput.value = dummyKey;
        keyInput.dispatchEvent(new Event('input', { bubbles: true }));

        tab.el.querySelector<HTMLButtonElement>('[data-action="tng-verify-key"]')!.click();
        await flush(20);
        const keyStatus = tab.el.querySelector<HTMLElement>('[data-slot="tng-key-status"]')!;
        assert.equal(keyStatus.getAttribute('role'), 'alert');
        assert.equal(keyStatus.getAttribute('aria-live'), 'assertive');
        assert.ok(!(keyStatus.textContent ?? '').includes(dummyKey));
        assert.ok((keyStatus.textContent ?? '').includes('[redacted]'));
        assert.equal(keyStatus.querySelectorAll('script').length, 0);

        tab.el.querySelector<HTMLButtonElement>('[data-action="tng-search"]')!.click();
        await flush(20);
        const statusBox = tab.el.querySelector<HTMLElement>('[data-slot="tng-status-box"]')!;
        const statusText = tab.el.querySelector<HTMLElement>('[data-slot="tng-status-text"]')!;
        assert.equal(statusBox.getAttribute('role'), 'alert');
        assert.equal(statusBox.getAttribute('aria-live'), 'assertive');
        assert.ok(!(statusText.textContent ?? '').includes(dummyKey));
        assert.ok(!(statusText.textContent ?? '').includes('unit-search-demo'));

        const batchInput = tab.el.querySelector<HTMLInputElement>('[data-slot="tng-batch-ids"]')!;
        batchInput.value = '42';
        tab.el.querySelector<HTMLButtonElement>('[data-action="tng-batch-add"]')!.click();
        tab.el.querySelector<HTMLButtonElement>('[data-action="tng-batch-run"]')!.click();
        await flush(20);
        const batchList = tab.el.querySelector<HTMLElement>('[data-slot="tng-batch-list"]')!;
        assert.ok(!(batchList.textContent ?? '').includes(dummyKey));
        assert.ok(!(batchList.textContent ?? '').includes('unit-batch-demo'));
        assert.ok((batchList.textContent ?? '').includes('[redacted]'));

        tab.setLoadMode('spectra_only');
        tab.el.querySelector<HTMLButtonElement>('[data-action="tng-salsa-download-archive"]')!.click();
        await flush(20);
        const salsaBox = tab.el.querySelector<HTMLElement>('[data-slot="tng-salsa-status-box"]')!;
        const salsaText = tab.el.querySelector<HTMLElement>('[data-slot="tng-salsa-status-text"]')!;
        assert.equal(salsaBox.getAttribute('role'), 'alert');
        assert.ok(!(salsaText.textContent ?? '').includes(dummyKey));
        assert.equal(salsaText.querySelectorAll('script').length, 0);
      } finally {
        tab.destroy();
      }
    });
  });

  it('guards destroy() cleanup for paste timer, revealed password, blob URL revocation, and stale metadata responses', async () => {
    await withDom(async ({ document }) => {
      const revokedUrls: string[] = [];
      const prevCreateObj = URL.createObjectURL;
      const prevRevokeObj = URL.revokeObjectURL;
      URL.createObjectURL = () => 'blob:unit-test-download-1';
      URL.revokeObjectURL = (url: string) => {
        revokedUrls.push(url);
      };

      const simResolvers: Array<(r: Response) => void> = [];
      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/tng/simulations')) {
          return new Promise<Response>((resolve) => {
            simResolvers.push(resolve);
          });
        }
        if (url.includes('/api/tng/cache')) {
          return jsonResponse({}, 404);
        }
        return jsonResponse({}, 404);
      }) as typeof fetch;

      try {
        const tab = new TngApiTab({ onOpenCutout: async () => {} });
        document.body.appendChild(tab.el);
        try {
          // Two overlapping refreshMetadata calls: second resolves first with TNG300-1 cache entry,
          // first resolves later with stale TNG50-1 entry -> stale must be ignored.
          const r1 = tab.refreshMetadata();
          const r2 = tab.refreshMetadata();
          simResolvers[1](
            jsonResponse({
              simulations: [],
              redshift_presets: [],
              cached_cutouts: [
                {
                  sim: 'TNG300-1',
                  snap: 99,
                  subhalo_id: 777,
                  path: '/cache/777.hdf5',
                  size_bytes: 1024,
                  meta: null,
                },
              ],
            }),
          );
          await r2;
          simResolvers[0](
            jsonResponse({
              simulations: [],
              redshift_presets: [],
              cached_cutouts: [
                {
                  sim: 'TNG50-1',
                  snap: 99,
                  subhalo_id: 111,
                  path: '/cache/111.hdf5',
                  size_bytes: 512,
                  meta: null,
                },
              ],
            }),
          );
          await r1;
          const cachedText = tab.el.querySelector('[data-slot="tng-cached-strip"]')?.textContent ?? '';
          assert.ok(cachedText.includes('777'), 'fresh metadata response must win');
          assert.ok(!cachedText.includes('111'), 'stale metadata response must be dropped');

          // Reveal key, schedule paste timer, and trigger a blob download before destroy()
          const toggleKeyBtn = tab.el.querySelector<HTMLButtonElement>('[data-action="tng-toggle-key-vis"]')!;
          toggleKeyBtn.click();
          const keyInput = tab.el.querySelector<HTMLInputElement>('[data-slot="tng-api-key"]')!;
          assert.equal(keyInput.type, 'text');
          assert.equal(toggleKeyBtn.getAttribute('aria-label'), 'Hide API key');
          keyInput.value = 'paste-after-destroy-val';
          keyInput.dispatchEvent(new Event('paste', { bubbles: true }));

          (tab as unknown as { triggerBrowserDownload: (t: string, f: string, c: string) => void })
            .triggerBrowserDownload('a,b', 'rays.csv', 'text/csv');

          tab.destroy();
          await flush(15);
          assert.equal(keyInput.type, 'password', 'destroy() must re-mask revealed API key input');
          assert.equal(toggleKeyBtn.getAttribute('aria-label'), 'Show API key');
          assert.equal(toggleKeyBtn.getAttribute('aria-pressed'), 'false');
          assert.equal(ls.getItem('cgs_tng_api_key'), null, 'cancelled paste timer must not write storage');
          assert.deepEqual(revokedUrls, ['blob:unit-test-download-1'], 'destroy() must revoke pending blob URL');

          // Post-destroy API key broadcasts must not overwrite input
          setTngSessionApiKey('other-tab-val');
          assert.equal(keyInput.value, 'paste-after-destroy-val');
        } finally {
          tab.destroy();
        }
      } finally {
        URL.createObjectURL = prevCreateObj;
        URL.revokeObjectURL = prevRevokeObj;
      }
    });
  });

  it('handles malformed payloads, prototype keys, missing select options, invalid cutout coords, and Escape in hosted-files filter', async () => {
    await withDom(async ({ document, window }) => {
      globalThis.fetch = (async () => jsonResponse({}, 404)) as typeof fetch;
      const tab = new TngApiTab({ onOpenCutout: async () => {} });
      tab.el.hidden = false;
      document.body.appendChild(tab.el);
      try {
        // Render cached SALSA ray whose sim is not present in cutout_only simSelect options
        const internal = tab as unknown as {
          salsaCachedEntries: unknown[];
          renderSalsaCachedList: () => void;
          setActiveCutoutPos: (sim: string, snap: number, pos: unknown) => void;
          activeCutoutPos: unknown;
          renderSalsaHostedFiles: (files: unknown[], heading: string) => void;
          searchRows: unknown[];
          activeFilters: unknown[];
          renderSearchRows: () => void;
        };
        const simSelect = tab.el.querySelector<HTMLSelectElement>('[data-slot="tng-sim-select"]')!;
        const initialSim = simSelect.value;
        const rayIdxInput = tab.el.querySelector<HTMLInputElement>('[data-slot="tng-salsa-ray-index"]')!;
        const initialRayIdx = rayIdxInput.value;
        internal.salsaCachedEntries = [
          {
            sim: 'NonExistentSim',
            snap: 99,
            config: 'n1000d2-fullbox',
            instrument: 'idealized',
            ion: 'OVI',
            ray_index: 5,
            size_bytes: 128,
          },
        ];
        internal.renderSalsaCachedList();
        tab.el.querySelector<HTMLButtonElement>('[data-action="tng-open-salsa-cached"]')!.click();
        await flush(10);
        assert.equal(simSelect.value, initialSim, 'missing option must not blank simSelect');
        assert.equal(rayIdxInput.value, initialRayIdx, 'missing sim option must abort before mutating SALSA fields');
        assert.equal(
          tab.el.querySelector<HTMLElement>('[data-slot="tng-salsa-status-box"]')?.dataset.status,
          'error',
        );

        // Invalid cutout coordinates are rejected
        internal.setActiveCutoutPos('TNG50-1', 99, [NaN, 1, 2]);
        assert.equal(internal.activeCutoutPos, null);
        internal.setActiveCutoutPos('TNG50-1', 99, [1, 2]);
        assert.equal(internal.activeCutoutPos, null);

        // extra_fields prototype key does not render inherited Function string
        internal.activeFilters = [{ field: 'constructor', min: 1 }];
        internal.searchRows = [
          { id: 1, sim: 'TNG50-1', snap: 99, log_mstar: 10.5, sfr: 1.2, extra_fields: {} },
        ];
        internal.renderSearchRows();
        const tbodyText = tab.el.querySelector('[data-slot="tng-search-tbody"]')?.textContent ?? '';
        assert.ok(!tbodyText.includes('function Object'));

        // Escape in hosted-files filter clears query first, then hides list and focuses Browse button
        tab.setLoadMode('spectra_only');
        internal.renderSalsaHostedFiles(
          [
            {
              filename: 'abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_OVI.hdf5',
              sim: 'TNG50-1',
              z_tag: '0.0',
              redshift: 0.0,
              snapshot: 99,
              config: 'n1000d2-fullbox',
              instrument: 'idealized',
              ion: 'OVI',
              ext: 'hdf5',
              is_integral: false,
              url: null,
              size_bytes: null,
              cached_locally: false,
              local_path: null,
            },
          ],
          `1 hosted ${makeScriptProbe('tngHost')}`,
        );
        const listEl = tab.el.querySelector<HTMLElement>('[data-slot="tng-salsa-files-list"]')!;
        assert.equal(listEl.querySelectorAll('script').length, 0);
        const filterInput = listEl.querySelector<HTMLInputElement>('.tng-salsa-files-filter')!;
        filterInput.value = 'OVI';
        filterInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(filterInput.value, '');
        assert.equal(listEl.hidden, false);
        filterInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(listEl.hidden, true);
        assert.ok(
          document.activeElement === tab.el.querySelector('[data-action="tng-salsa-browse-files"]'),
          'second Escape must restore focus to Browse Hosted Files button',
        );
      } finally {
        tab.destroy();
      }
    });
  });

  it('disables cached delete button while delete is in flight and re-enables on error', async () => {
    await withDom(async ({ document }) => {
      let rejectDelete!: (err: Error) => void;
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'DELETE' && url.includes('/api/tng/cache/')) {
          return new Promise<Response>((_res, reject) => {
            rejectDelete = reject;
          });
        }
        return jsonResponse({}, 404);
      }) as typeof fetch;

      const tab = new TngApiTab({ onOpenCutout: async () => {} });
      tab.el.hidden = false;
      document.body.appendChild(tab.el);
      try {
        const internal = tab as unknown as {
          cachedCutouts: unknown[];
          renderCachedCutouts: () => void;
        };
        internal.cachedCutouts = [
          {
            sim: 'TNG50-1',
            snap: 99,
            subhalo_id: 909,
            path: '/cache/909.hdf5',
            size_bytes: 1024,
            meta: null,
          },
        ];
        internal.renderCachedCutouts();
        const delBtn = tab.el.querySelector<HTMLButtonElement>('[data-action="tng-delete-cached"]')!;
        delBtn.click();
        assert.equal(delBtn.disabled, true);
        rejectDelete(new Error(`Delete denied ${makeBearerProbe('del')}`));
        await flush(10);
        assert.equal(delBtn.disabled, false);
        assert.ok(!(tab.el.querySelector('[data-slot="tng-status-text"]')?.textContent ?? '').includes('unit-del-demo'));
      } finally {
        tab.destroy();
      }
    });
  });
});

describe('ManagedEnvsSection hardening', () => {
  let prevFetch: typeof fetch;
  let prevCss: PropertyDescriptor | undefined;

  beforeEach(() => {
    prevFetch = globalThis.fetch;
    prevCss = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
    if (prevCss) Object.defineProperty(globalThis, 'CSS', prevCss);
    else delete (globalThis as Record<string, unknown>).CSS;
  });

  it('supports Escape cancellation on confirm-remove, restores focus, and guards duplicate Install clicks', async () => {
    await withDom(async ({ document, window }) => {
      let installCalls = 0;
      let resolveInstall!: (r: Response) => void;
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/envs?') || url.endsWith('/api/envs')) {
          return jsonResponse(sampleEnvStatus());
        }
        if (url.includes('/api/envs/astro-extra/install') && init?.method === 'POST') {
          installCalls += 1;
          return new Promise<Response>((resolve) => {
            resolveInstall = resolve;
          });
        }
        return jsonResponse({}, 404);
      }) as typeof fetch;

      const host = document.createElement('div');
      document.body.appendChild(host);
      const section = new ManagedEnvsSection(host);
      try {
        await section.refresh(true);

        const removeBtn = host.querySelector<HTMLButtonElement>('[data-env-group="cgm-core"][data-env-action="remove"]')!;
        removeBtn.click();
        const confirmBtn = host.querySelector<HTMLButtonElement>('[data-env-group="cgm-core"][data-env-action="remove"]')!;
        assert.equal(confirmBtn.textContent, 'Confirm');
        assert.equal(confirmBtn.getAttribute('aria-label'), 'Confirm remove cgm-core');

        const escEv = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        host.dispatchEvent(escEv as unknown as Event);
        assert.equal(escEv.defaultPrevented, true);
        const restoredBtn = host.querySelector<HTMLButtonElement>('[data-env-group="cgm-core"][data-env-action="remove"]')!;
        assert.equal(restoredBtn.textContent, 'Remove');
        assert.ok(document.activeElement === restoredBtn, 'Escape must restore focus to Remove button');

        // Rapid double-click on Install sends only one POST request
        const installBtn = host.querySelector<HTMLButtonElement>('[data-env-group="astro-extra"][data-env-action="install"]')!;
        installBtn.click();
        installBtn.click();
        assert.equal(installCalls, 1);
        const disabledInstallBtn = host.querySelector<HTMLButtonElement>('[data-env-group="astro-extra"][data-env-action="install"]')!;
        assert.equal(disabledInstallBtn.disabled, true);

        resolveInstall(jsonResponse({ error: `Install fail ${makeTokenParamProbe('inst')}` }, 500));
        await flush(15);
        const errText = host.querySelector('.settings-env-error')?.textContent ?? '';
        assert.ok(errText.includes('[redacted]'));
        assert.ok(!errText.includes('unit-inst-demo'));
      } finally {
        section.destroy();
      }
    });
  });

  it('recovers Cancel button when cancel fails, preserves superseding follow(), clamps progress without CSS.escape, and redacts/escapes errors', async () => {
    await withDom(async ({ document }) => {
      delete (globalThis as Record<string, unknown>).CSS;

      const notifications: Array<[string, string | undefined]> = [];
      let releaseFirstEvents!: () => void;
      let releaseSecondEvents!: () => void;
      let cancelCalls = 0;

      const status = sampleEnvStatus({
        groups: [
          {
            id: 'env:a.b',
            description: 'Special id group',
            state: 'broken',
            bundled_lock: 'lock-3',
            installed_lock: 'lock-2',
            size_bytes: 1024,
            download_estimate_bytes: 2048,
            locked_packages: 1,
            packages: [null, { name: 'astropy', version: '6.0', installed_version: null, git: false }],
            changes: [null, { name: 'astropy', from: '5.3', to: '6.0' }],
            selftest: {
              ok: false,
              python: '3.12',
              imports: {
                astropy: `ImportError ${makeBearerProbe('st')} ${makeScriptProbe('envSt')}`,
              },
            },
            op: null,
            last_error: null,
          },
        ],
      });

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/envs?') || url.endsWith('/api/envs')) {
          return jsonResponse(status);
        }
        if (url.includes('/events')) {
          if (url.includes('op-1')) {
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                const enc = new TextEncoder();
                controller.enqueue(enc.encode(`${JSON.stringify({ t: 'phase', phase: 'resolve', step: 0, of: 4 })}\n`));
                releaseFirstEvents = () => {
                  try {
                    controller.close();
                  } catch {
                    // already cancelled by abort signal
                  }
                };
              },
            });
            return new Response(stream, {
              status: 200,
              headers: { 'Content-Type': 'application/x-ndjson' },
            });
          }
          const stream2 = new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode(`${JSON.stringify({ t: 'phase', phase: 'download', step: 6, of: 4 })}\n`));
              controller.enqueue(enc.encode(`${JSON.stringify({ t: 'log', line: `fetching ${makeTokenParamProbe('log')}` })}\n`));
              releaseSecondEvents = () => {
                controller.enqueue(enc.encode(`${JSON.stringify({ t: 'done', ok: true, cancelled: false, error: null })}\n`));
                controller.close();
              };
            },
          });
          return new Response(stream2, {
            status: 200,
            headers: { 'Content-Type': 'application/x-ndjson' },
          });
        }
        if (url.includes('/cancel') && init?.method === 'POST') {
          cancelCalls += 1;
          return jsonResponse({ error: `Cancel boom ${makeBearerProbe('cancel')}` }, 500);
        }
        return jsonResponse({}, 404);
      }) as typeof fetch;

      const host = document.createElement('div');
      document.body.appendChild(host);
      const section = new ManagedEnvsSection(host, (title, detail) => notifications.push([title, detail]));
      try {
        await section.refresh(true);

        // Selftest error is redacted and script-escaped, and package summary excludes null entries
        const summaryText = host.querySelector('.settings-env-details summary')?.textContent ?? '';
        assert.equal(summaryText, '1 packages, 1 locked');
        const selftestEl = host.querySelector<HTMLElement>('.settings-env-selftest')!;
        assert.equal(selftestEl.querySelectorAll('script').length, 0);
        assert.ok((selftestEl.textContent ?? '').includes('[redacted]'));
        assert.ok(!(selftestEl.textContent ?? '').includes('unit-st-demo'));

        const internal = section as unknown as {
          follow: (group: string, opId: string) => Promise<void>;
          patchProgress: (group: string, run: unknown) => void;
          runs: Map<string, unknown>;
        };

        // Start op-1, then supersede with op-2
        const f1 = internal.follow('env:a.b', 'op-1');
        await flush(15);

        // patchProgress works without CSS.escape and clamps negative step progress to 0
        const bar = host.querySelector<HTMLElement>('[data-env-progress-bar]')!;
        assert.equal(bar.getAttribute('role'), 'progressbar');
        assert.equal(bar.getAttribute('aria-valuenow'), '0');

        // Cancel fails -> button re-enables and notify receives redacted message
        const cancelBtn = host.querySelector<HTMLButtonElement>('[data-env-action="cancel"]')!;
        cancelBtn.click();
        await flush(15);
        assert.equal(cancelCalls, 1);
        const cancelBtnAfter = host.querySelector<HTMLButtonElement>('[data-env-action="cancel"]')!;
        assert.equal(cancelBtnAfter.disabled, false);
        assert.ok(notifications.some((n) => n[0] === 'Cancel failed' && (n[1] ?? '').includes('[redacted]')));

        // Supersede op-1 with op-2; closing op-1 must not delete op-2's active run
        const f2 = internal.follow('env:a.b', 'op-2');
        await flush(15);
        assert.equal(internal.runs.has('env:a.b'), true);
        const activeBar = host.querySelector<HTMLElement>('[data-env-progress-bar]')!;
        assert.equal(activeBar.getAttribute('aria-valuenow'), '75', 'followEnvOp clamps step=6/of=4 to 4/4 (75%)');
        const pctFn = (section as unknown as { progressPercent: (r: { progress: { step: number; of: number } }) => number }).progressPercent.bind(section);
        assert.equal(pctFn({ progress: { step: 0, of: 4 } }), 0);
        assert.equal(pctFn({ progress: { step: 9, of: 4 } }), 100);
        releaseFirstEvents?.();
        await f1;
        assert.equal(internal.runs.has('env:a.b'), true, 'superseded op-1 must not delete op-2 RunState');
        releaseSecondEvents?.();
        await f2;
        assert.ok(notifications.some((n) => n[0] === 'Environment env:a.b ready'));
      } finally {
        section.destroy();
      }
    });
  });

  it('redacts loadError from fetchEnvs and stops callbacks after destroy()', async () => {
    await withDom(async ({ document }) => {
      globalThis.fetch = (async () => {
        throw new Error(`Proxy fail ${makeBearerProbe('load')} ${makeScriptProbe('envLoad')}`);
      }) as typeof fetch;

      const host = document.createElement('div');
      document.body.appendChild(host);
      const section = new ManagedEnvsSection(host);
      await section.refresh(true);
      const emptyEl = host.querySelector<HTMLElement>('.settings-backends-empty')!;
      assert.equal(emptyEl.querySelectorAll('script').length, 0);
      assert.ok((emptyEl.textContent ?? '').includes('[redacted]'));
      assert.ok(!(emptyEl.textContent ?? '').includes('unit-load-demo'));

      section.destroy();
      const before = host.innerHTML;
      await section.refresh(true);
      assert.equal(host.innerHTML, before);
    });
  });
});
