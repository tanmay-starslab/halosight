import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { Viewport3D } from '../Viewport3D';
import { SettingsModal, type SettingsTabId } from '../SettingsModal';
import { SETTINGS_STORAGE_KEY, SettingsStore, getDefaultSettings, settingsStore } from '../../state/settings';
import { store } from '../../state/store';

async function withModal(fn: (el: HTMLElement, modal: SettingsModal) => void | Promise<void>): Promise<void> {
  await withDom(async ({ document }) => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
    settingsStore.reset();
    const modal = new SettingsModal();
    document.body.appendChild(modal.el);
    try {
      modal.open();
      await fn(modal.el, modal);
    } finally {
      modal.destroy();
      settingsStore.reset();
      globalThis.fetch = origFetch;
    }
  });
}

const activePane = (el: HTMLElement) =>
  Array.from(el.querySelectorAll<HTMLElement>('[data-settings-pane]'))
    .filter((p) => !p.hidden)
    .map((p) => p.dataset.settingsPane)
    .join();
const paneOf = (el: HTMLElement, sel: string) =>
  el.querySelector(sel)?.closest<HTMLElement>('[data-settings-pane]')?.dataset.settingsPane;

/** Written by the real 0.9.4 store with every one of its 53 keys away from the default. */
const BLOB_094 = readFileSync(resolve(process.cwd(), 'src/components/__tests__/fixtures/settings-0.9.4.json'), 'utf8');

describe('Settings categories', () => {
  it('opens on General, and every tab id used before still opens a pane', async () => {
    await withModal((el, modal) => {
      assert.equal(activePane(el), 'general');
      const expected: Record<string, string> = {
        appearance: 'appearance', rendering: 'rendering', spectra: 'spectra', data_hpc: 'data_hpc',
        scientific_backends: 'scientific_backends', ai_providers: 'ai_providers', shortcuts: 'shortcuts',
        tooltips: 'general', audio: 'general', diagnostics: 'data_hpc', nonsense: 'general',
      };
      for (const [id, pane] of Object.entries(expected)) {
        modal.open(id as SettingsTabId);
        assert.equal(activePane(el), pane, id);
      }
    });
  });

  it('puts each moved row in its new category, once', async () => {
    await withModal((el) => {
      for (const [sel, pane] of [
        ['[data-setting="tooltipsEnabled"]', 'general'],
        ['[data-setting="soundEnabled"]', 'general'],
        ['[data-action="reset-display"]', 'general'],
        ['[data-action="export-settings"]', 'general'],
        ['[data-setting-seg="themePreference"][data-value="dark"]', 'appearance'],
        ['[data-setting-seg="gpuTier"][data-value="low"]', 'rendering'],
        ['[data-setting-range="viewportExposure"]', 'rendering'],
        ['[data-setting-range="terminalFontSize"]', 'terminal'],
        ['[data-setting-input="slurmPartition"]', 'data_hpc'],
      ]) {
        assert.equal(el.querySelectorAll(sel).length, 1, sel);
        assert.equal(paneOf(el, sel), pane, sel);
      }
    });
  });

  it('lists the sections of the active category and hides them while searching', async () => {
    await withModal((el, modal) => {
      const nav = el.querySelector<HTMLElement>('[data-slot="settings-subnav"]')!;
      const links = () => Array.from(nav.children, (b) => b.textContent);
      modal.setTab('rendering');
      assert.deepEqual(links(), ['Quality', 'Performance', 'Camera']);
      assert.equal(nav.closest('[role="tablist"]'), null, 'a tablist may only own tabs');
      let scrolled = '';
      const camera = Array.from(el.querySelectorAll<HTMLElement>('[data-settings-pane="rendering"] .settings-group-heading'))[2];
      camera.scrollIntoView = () => void (scrolled = camera.textContent!);
      (nav.children[2] as HTMLElement).click();
      assert.equal(scrolled, 'Camera');
      modal.setTab('spectra');
      assert.equal(nav.hidden, true);
      modal.setTab('scientific_backends');
      assert.deepEqual(links(), ['Runtime', 'Environments', 'Packages']);
      const search = el.querySelector<HTMLInputElement>('[data-slot="settings-search"]')!;
      search.value = 'theme';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      assert.equal(nav.hidden, true);
    });
  });
});

const search = (el: HTMLElement, q: string) => {
  const input = el.querySelector<HTMLInputElement>('[data-slot="settings-search"]')!;
  input.value = q;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const shownRows = (el: HTMLElement) =>
  Array.from(el.querySelectorAll<HTMLElement>('[data-search-row]')).filter((r) => !r.hidden && !r.closest('[data-settings-pane][hidden]'));
const shownTitles = (el: HTMLElement) =>
  shownRows(el).map((r) => r.querySelector('.settings-row-title, .settings-ai-label')!.textContent!.trim().split('\n')[0]);

describe('Settings search', () => {
  it('has focus on open, and / or Ctrl+F returns to it', async () => {
    await withModal((el, modal) => {
      const input = el.querySelector<HTMLInputElement>('[data-slot="settings-search"]')!;
      assert.equal(document.activeElement, input);
      const tab = el.querySelector<HTMLElement>('#cgs-settings-tab-terminal')!;
      for (const init of [{ key: '/' }, { key: 'f', ctrlKey: true }, { key: 'f', metaKey: true }]) {
        tab.focus();
        const ev = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
        tab.dispatchEvent(ev);
        assert.equal(document.activeElement, input, JSON.stringify(init));
        assert.equal(ev.defaultPrevented, true);
      }
      modal.setTab('data_hpc');
      const text = el.querySelector<HTMLInputElement>('[data-setting-input="slurmPartition"]')!;
      text.focus();
      text.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
      assert.equal(document.activeElement, text, 'a slash typed into a field stays there');
    });
  });

  it('finds every setting by its stored key', async () => {
    await withModal((el) => {
      // theme follows themePreference, showBeginnerExplanations follows experienceMode, the others are set by their row
      const elsewhere = new Set(['theme', 'showBeginnerExplanations', 'aiUseServerEnv', 'aiProfiles']);
      for (const key of Object.keys(getDefaultSettings())) {
        if (elsewhere.has(key)) continue;
        search(el, key);
        assert.ok(shownRows(el).length >= 1, key);
      }
      search(el, 'fpsCap');
      assert.deepEqual(shownTitles(el), ['Frame Rate Cap']);
      search(el, 'cgs_tng_api_key');
      assert.deepEqual(shownTitles(el), ['IllustrisTNG API Key']);
    });
  });

  it('matches labels and descriptions, all words in any order', async () => {
    await withModal((el) => {
      search(el, 'height terminal');
      assert.deepEqual(shownTitles(el), ['Terminal Drawer Height']);
      search(el, 'okabe-ito');
      assert.deepEqual(shownTitles(el), ['Colorblind-Safe Palette']);
    });
  });

  it('@modified lists exactly the rows that differ from the default', async () => {
    await withModal((el) => {
      const entry = el.querySelector<HTMLElement>('[data-action="show-modified"]')!;
      assert.match(entry.textContent!, /Modified \(0\)/);
      entry.click();
      assert.deepEqual(shownTitles(el), []);
      settingsStore.update({ fpsCap: 30, slurmCores: 16, aiMaxToolSteps: 3 });
      settingsStore.updateAiProviderProfile('anthropic', { temperature: 0.9 });
      assert.match(entry.textContent!, /Modified \(4\)/);
      assert.deepEqual(shownTitles(el), ['Frame Rate Cap', 'Default SLURM Cores', 'Temperature', 'Max Tool Steps']);
      search(el, '@modified slurm');
      assert.deepEqual(shownTitles(el), ['Default SLURM Cores']);
      assert.equal(entry.getAttribute('aria-pressed'), 'true');
      entry.click();
      assert.equal(entry.getAttribute('aria-pressed'), 'false');
      assert.equal(activePane(el), 'general');
    });
  });
});

describe('Settings reset per row', () => {
  const resetOf = (el: HTMLElement, sel: string) =>
    el.querySelector(sel)!.closest('[data-search-row]')!.querySelector<HTMLElement>('.settings-row-reset')!;

  it('every row loaded from a 0.9.4 blob can be reset on its own, back to the defaults', async () => {
    await withModal((el) => {
      const { schema, schemaVersion, backendModeByToolkit, aiUseServerEnv, ...saved } = JSON.parse(BLOB_094);
      settingsStore.update({ ...saved, rendererPreference: 'cpu' });
      const buttons = Array.from(el.querySelectorAll<HTMLElement>('[data-search-row].is-modified .settings-row-reset'));
      assert.equal(buttons.length, el.querySelectorAll('[data-search-row].is-modified').length - 1, 'all but Base URL, which has its own');
      assert.ok(buttons.length >= 45, String(buttons.length));
      el.querySelector<HTMLElement>('[data-action="reset-ai-url"]')!.click();
      // the provider goes last: profile rows reset the active provider
      const provider = resetOf(el, '[data-ai-provider-card]');
      for (const b of [...buttons.filter((x) => x !== provider), provider]) b.click();
      assert.deepEqual(settingsStore.get(), getDefaultSettings());
      assert.equal(el.querySelectorAll('.is-modified').length, 0);
    });
  });

  it('resets only its own row, tells the server about the cache quota, and keeps focus in the row', async () => {
    await withModal(async (el) => {
      const calls: string[] = [];
      globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        calls.push(`${String(url)} ${String(init?.body ?? '')}`);
        return new Response('{}', { status: 404 });
      }) as typeof fetch;
      settingsStore.update({ cacheQuotaMb: 256, slurmCores: 16 });
      const btn = resetOf(el, '[data-setting-seg="cacheQuotaMb"]');
      assert.equal(btn.getAttribute('aria-label'), 'Reset Local Cache Quota to default');
      btn.click();
      assert.equal(settingsStore.get().cacheQuotaMb, 1024);
      assert.equal(settingsStore.get().slurmCores, 16);
      assert.ok(btn.closest('[data-search-row]')!.contains(document.activeElement));
      assert.notEqual(document.activeElement, btn);
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(calls.some((c) => /1024/.test(c)), calls.join());
    });
  });

  it('the layout preset says it also resets density and split', async () => {
    await withModal((el) => {
      settingsStore.update({ workspaceLayoutPreset: 'compact' });
      const btn = resetOf(el, '[data-setting-seg="workspaceLayoutPreset"]');
      assert.match(btn.getAttribute('aria-label')!, /with density and split/);
      btn.click();
      const s = settingsStore.get();
      assert.deepEqual([s.workspaceLayoutPreset, s.uiDensity, s.defaultSpectraSplitPct], ['balanced', 'standard', 58]);
    });
  });
});

describe('3D and GPU settings', () => {
  it('Allow WebGPU Overlay reads the four values older versions stored and only writes on a click', async () => {
    await withModal(async (el) => {
      Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });
      try {
        const sw = el.querySelector<HTMLElement>('[data-setting="rendererPreference"]')!;
        for (const [stored, on] of [['auto', true], ['webgpu', true], ['webgl2', false], ['cpu', false]] as const) {
          settingsStore.update({ rendererPreference: stored });
          assert.equal(sw.getAttribute('aria-checked'), String(on), stored);
          assert.equal(sw.closest('[data-search-row]')!.classList.contains('is-modified'), !on, stored);
          assert.equal(settingsStore.get().rendererPreference, stored, 'showing the row must not rewrite the value');
        }
        sw.click();
        assert.equal(settingsStore.get().rendererPreference, 'auto');
        sw.click();
        assert.equal(settingsStore.get().rendererPreference, 'webgl2');
        settingsStore.update({ rendererPreference: 'auto', powerSaveMode: true });
        assert.equal(sw.getAttribute('aria-checked'), 'false');
        assert.equal(sw.getAttribute('aria-disabled'), 'true');
      } finally {
        delete (navigator as unknown as Record<string, unknown>).gpu;
      }
    });
  });

  it('the 3D page refuses the overlay while the switch is off', () => {
    const page = readFileSync(resolve(process.cwd(), '../portals/unified3d/index.html'), 'utf8');
    assert.match(page, /webgpuAllowed = msg\.rendererPreference !== "webgl2" && msg\.rendererPreference !== "cpu";\s+scheduleView3dRules\(\);/);
    assert.match(page, /if \(!webgpuAllowed\) rules\.webgpu = "Turn on Allow WebGPU Overlay in Settings first";/);
  });

  it('Low asks for a 128 grid for local snapshots, every other tier for 256', async () => {
    await withDom(({ document }) => {
      settingsStore.reset();
      const vp = new Viewport3D();
      document.body.appendChild(vp.el);
      const inner = vp as unknown as { buildParams(s: unknown): Record<string, unknown>; localVizN: number | null };
      const state = store.get();
      const local = { ...state, activeObject: { ...state.activeObject, vizBaseUrl: undefined, vizManifestUrl: undefined } };
      try {
        for (const [tier, n] of [['auto', 256], ['low', 128], ['mid', 256], ['high', 256]] as const) {
          settingsStore.update({ gpuTier: tier });
          const p = inner.buildParams(local);
          assert.equal(p.mode, 'local');
          assert.equal(p.n, n, tier);
        }
        inner.localVizN = 128;
        settingsStore.update({ gpuTier: 'mid' });
        assert.equal(inner.buildParams(local).n, 256, 'a new tier replaces an earlier pick in the 3D panel');
      } finally {
        vp.dispose();
        settingsStore.reset();
      }
    });
  });
});

describe('Updates slot', () => {
  it('stays empty and out of search without the module', async () => {
    await withModal((el, modal) => {
      const inner = modal as unknown as { updates: unknown };
      const slot = el.querySelector<HTMLElement>('[data-slot="settings-updates"]')!;
      assert.equal(inner.updates, null);
      assert.equal(slot.hidden, true);
      assert.equal(slot.childElementCount, 0);
    });
  });

  it('mounts the section, refreshes it on open, hands it a way to close, and destroys it', async () => {
    await withModal((el, modal) => {
      const log: string[] = [];
      let close = () => {};
      class UpdateSettingsSection {
        constructor(host: HTMLElement, closeSettings?: () => void) {
          host.innerHTML =
            '<div class="settings-row" data-search-row>Check now</div><div class="settings-row" data-search-row hidden>Skipped<span data-slot="update-skipped-version"></span></div>';
          close = closeSettings!;
        }
        render() { log.push('render'); }
        destroy() { log.push('destroy'); }
      }
      (modal as unknown as { mountUpdates(m: unknown): void }).mountUpdates({ UpdateSettingsSection });
      modal.setTab('general');
      assert.match(el.querySelector('[data-slot="settings-subnav"]')!.textContent!, /Updates/);
      const skipped = el.querySelector<HTMLElement>('[data-slot="update-skipped-version"]')!.parentElement!;
      assert.equal(skipped.hidden, true, 'nothing skipped: the row stays hidden');
      search(el, 'check now');
      assert.equal(shownRows(el).length, 1);
      search(el, 'skipped');
      assert.equal(skipped.hidden, true);
      close();
      assert.equal(modal.isOpen(), false);
      modal.open();
      assert.deepEqual(log, ['render']);
      modal.destroy();
      assert.deepEqual(log, ['render', 'destroy']);
    });
  });
});

describe('settings saved by 0.9.4', () => {
  it('load with every value intact', async () => {
    await withDom(() => {
      const { schema, schemaVersion, ...saved } = JSON.parse(BLOB_094);
      const defaults = getDefaultSettings() as unknown as Record<string, unknown>;
      assert.deepEqual(Object.keys(saved).sort(), Object.keys(defaults).sort(), 'no key was added or dropped');
      for (const key of Object.keys(saved)) assert.notDeepEqual(saved[key], defaults[key], `${key} must be away from its default`);
      localStorage.setItem(SETTINGS_STORAGE_KEY, BLOB_094);
      const store = new SettingsStore();
      try {
        assert.deepEqual({ ...store.get() }, saved);
      } finally {
        localStorage.clear();
      }
    });
  });
});
