import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { SettingsModal, type SettingsTabId } from '../SettingsModal';
import { SETTINGS_STORAGE_KEY, SettingsStore, getDefaultSettings, settingsStore } from '../../state/settings';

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
