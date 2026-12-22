/**
 * Mounted replacement for the SettingsModal source greps in settingsStore.test.ts: opens the real
 * modal in happy-dom and checks the rendered tablist wiring, search live regions, brand-logo tiles,
 * provider switch behaviour and model-capability disabling.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { SettingsModal } from '../SettingsModal';
import { BRAND_LOGO_OPTIONS, settingsStore } from '../../state/settings';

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
      modal.close({ silent: true });
      settingsStore.reset();
      globalThis.fetch = origFetch;
    }
  });
}

const CATEGORIES = ['general', 'appearance', 'rendering', 'spectra', 'data_hpc', 'terminal', 'scientific_backends', 'ai_providers', 'shortcuts'];

describe('SettingsModal mounted', () => {
  it('source has no middle-dot or bullet separators', () => {
    // source-level on purpose: separators in strings that are not rendered by default (errors, hints) are invisible to the DOM check
    const src = readFileSync(resolve(process.cwd(), 'src/components/SettingsModal.ts'), 'utf8');
    assert.equal(/[\u00b7\u2022]/.test(src), false);
  });

  it('renders the Orca-style categories as a WAI-ARIA tablist with roving tabindex and no dot separators', async () => {
    await withModal((el) => {
      for (const cat of CATEGORIES) {
        const tab = el.querySelector<HTMLElement>(`[data-settings-nav="${cat}"]`);
        const pane = el.querySelector<HTMLElement>(`[data-settings-pane="${cat}"]`);
        assert.ok(tab, `Missing nav tab ${cat}`);
        assert.ok(pane, `Missing pane ${cat}`);
        assert.equal(tab.getAttribute('role'), 'tab');
        assert.equal(tab.id, `cgs-settings-tab-${cat}`);
        assert.equal(tab.getAttribute('aria-controls'), `cgs-settings-panel-${cat}`);
        assert.equal(pane.id, `cgs-settings-panel-${cat}`);
        assert.equal(pane.getAttribute('aria-labelledby'), `cgs-settings-tab-${cat}`);
      }
      // roving tabindex follows the selected tab
      el.querySelector<HTMLElement>('[data-settings-nav="spectra"]')!.click();
      const tabs = Array.from(el.querySelectorAll<HTMLElement>('[data-settings-nav]'));
      for (const t of tabs) {
        assert.equal(t.getAttribute('tabindex'), t.dataset.settingsNav === 'spectra' ? '0' : '-1', t.dataset.settingsNav);
      }
      assert.equal(el.querySelector('[data-settings-nav="spectra"]')?.getAttribute('aria-selected'), 'true');
      assert.equal(/[\u00b7\u2022]/.test(el.textContent ?? ''), false, 'no middle dot or bullet separators');
      assert.equal(el.querySelectorAll('[title]').length, 0, 'no native title= tooltips');
    });
  });

  it('instant search announces counts and the empty state through polite atomic live regions', async () => {
    await withModal((el) => {
      const input = el.querySelector<HTMLInputElement>('[data-slot="settings-search"]');
      assert.ok(input, 'Missing instant settings search');
      for (const slot of ['settings-search-count', 'settings-search-empty']) {
        const region = el.querySelector(`[data-slot="${slot}"]`);
        assert.equal(region?.getAttribute('role'), 'status', slot);
        assert.equal(region?.getAttribute('aria-live'), 'polite', slot);
        assert.equal(region?.getAttribute('aria-atomic'), 'true', slot);
      }
      const banner = el.querySelector<HTMLElement>('[data-slot="settings-search-banner"]')!;
      const empty = el.querySelector<HTMLElement>('[data-slot="settings-search-empty"]')!;
      assert.equal(banner.hidden, true);
      input.value = 'zzzz-no-such-setting';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      assert.equal(empty.hidden, false, 'empty state must show when nothing matches');
      input.value = 'theme';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      assert.equal(empty.hidden, true);
      assert.equal(banner.hidden, false);
      assert.match(el.querySelector('[data-slot="settings-search-count"]')?.textContent ?? '', /\d+ matching setting/);
    });
  });

  it('renders one brand-logo tile per option and selecting a tile updates the store', async () => {
    await withModal((el) => {
      const tiles = Array.from(el.querySelectorAll<HTMLButtonElement>('[data-setting-seg="brandLogo"]'));
      assert.deepEqual(tiles.map((t) => t.dataset.value), BRAND_LOGO_OPTIONS.map((o) => o.id));
      const other = tiles.find((t) => t.getAttribute('aria-pressed') === 'false')!;
      other.click();
      assert.equal(settingsStore.get().brandLogo, other.dataset.value);
      assert.equal(
        el.querySelector('[data-setting-seg="brandLogo"][aria-pressed="true"]')?.getAttribute('data-value'),
        other.dataset.value,
      );
    });
  });

  it('switching AI provider clears and remasks an unsaved key input', async () => {
    await withModal((el) => {
      const key = el.querySelector<HTMLInputElement>('[data-slot="ai-key-input"]')!;
      key.value = 'sk-unsaved';
      key.type = 'text';
      el.querySelector<HTMLElement>('[data-ai-provider-card="openai"]')!.click();
      assert.equal(settingsStore.get().aiProvider, 'openai');
      assert.equal(key.value, '');
      assert.equal(key.type, 'password');
    });
  });

  it('disables effort buttons and temperature through aria-disabled when the model fixes them', async () => {
    await withModal((el) => {
      settingsStore.updateAiProviderProfile('anthropic', { modelId: 'claude-3-5-haiku-20241022' });
      settingsStore.update({ aiProvider: 'anthropic' });
      for (const b of Array.from(el.querySelectorAll('[data-ai-effort]'))) {
        assert.equal(b.getAttribute('aria-disabled'), 'true', 'effort must be disabled for a model without effort');
      }
      const temp = el.querySelector<HTMLInputElement>('[data-slot="ai-temperature"]')!;
      assert.equal(temp.getAttribute('aria-disabled'), null);
      settingsStore.updateAiProviderProfile('anthropic', { modelId: 'claude-sonnet-4-20250514' });
      assert.equal(temp.getAttribute('aria-disabled'), 'true');
      assert.equal(temp.readOnly, true);
      assert.match(temp.dataset.tooltip ?? '', /fixes temperature at 1/);
      for (const b of Array.from(el.querySelectorAll('[data-ai-effort]'))) {
        assert.notEqual(b.getAttribute('aria-disabled'), 'true');
      }
    });
  });

  it('switching AI provider aborts an in-flight connection probe and ignores its late response', async () => {
    await withModal(async (el) => {
      const signals: AbortSignal[] = [];
      let release!: (r: Response) => void;
      globalThis.fetch = ((_u: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        return new Promise<Response>((res) => (release = res));
      }) as typeof fetch;
      el.querySelector<HTMLElement>('[data-action="test-ai-connection"]')!.click();
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(signals.length, 1, 'probe must send an abortable request');
      assert.equal(signals[0].aborted, false);
      el.querySelector<HTMLElement>('[data-ai-provider-card="openai"]')!.click();
      assert.equal(signals[0].aborted, true, 'provider switch must abort the in-flight probe');
      release(new Response(JSON.stringify({ ok: true, message: 'Connected' }), { status: 200 }));
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(el.querySelector('[data-slot="ai-test-result"]')?.textContent ?? '', '', 'late response must not repaint the result');
    });
  });
});
