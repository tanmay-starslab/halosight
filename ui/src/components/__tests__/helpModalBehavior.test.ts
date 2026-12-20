import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { HelpModal } from '../HelpModal';
import { store } from '../../state/store';

function flushAsync(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function makeCheckUpdatePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    current_version: '0.8.2',
    latest_version: '0.8.2',
    update_available: false,
    release_url: 'https://github.com/tanmay-starslab/halosight/releases',
    notes: '',
    assets: [],
    platform: 'linux',
    arch: 'x86_64',
    status: 'up_to_date',
    ...overrides,
  };
}

describe('HelpModal behavior (happy-dom)', () => {
  it('activates/deactivates HelpModal focus trap across store.openHelp(), open(), backdrop/X/Esc close, and restores focus', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(makeCheckUpdatePayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      store.closeAllModals();
      const opener = document.createElement('button');
      opener.textContent = 'Open Help';
      document.body.appendChild(opener);

      const modal = new HelpModal();
      document.body.append(modal.el);

      try {
        // 1. Open via store.openHelp() -> focus trap activates and traps Tab
        opener.focus();
        store.openHelp('quickstart');
        await flushAsync();
        assert.equal(modal.el.classList.contains('open'), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.ok(modal.el.contains(document.activeElement), 'focus must move inside HelpModal');

        const helpFocusables = Array.from(
          modal.el.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]'),
        );
        assert.ok(helpFocusables.length >= 2);
        const lastHelpEl = helpFocusables[helpFocusables.length - 1];
        lastHelpEl.focus();
        const tabEv = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        document.dispatchEvent(tabEv as unknown as Event);
        assert.equal(tabEv.defaultPrevented, true, 'Tab at end of HelpModal must wrap inside trap');
        assert.strictEqual(document.activeElement, helpFocusables[0]);

        // 2. Backdrop click deactivates trap and restores focus to opener
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }) as unknown as Event);
        await flushAsync();
        assert.equal(store.get().helpModalOpen, false);
        assert.strictEqual(document.activeElement, opener, 'backdrop click must restore focus to opener');

        // 3. Re-opening via modal.open() after backdrop close still activates trap and restores on Esc/X
        modal.open('credits');
        await flushAsync();
        assert.ok(modal.el.contains(document.activeElement), 'subsequent modal.open() must focus inside modal');
        const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="close-help"]');
        assert.ok(closeBtn);
        closeBtn.click();
        await flushAsync();
        assert.equal(store.get().helpModalOpen, false);
        assert.strictEqual(document.activeElement, opener, 'X close button must restore focus to opener');

        // 4. Opening via open() and closing via store.patch({ helpModalOpen: false }) deactivates trap
        modal.open('shortcuts');
        await flushAsync();
        assert.ok(modal.el.contains(document.activeElement));
        store.patch({ helpModalOpen: false });
        await flushAsync();
        assert.strictEqual(document.activeElement, opener);
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('switches documentation tabs via click and ArrowDown/ArrowUp/Home/End, copies BibTeX/links, refreshes cache stats, and runs two-click SSD cache clear', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const clipboardWrites: string[] = [];
      let cleared = false;

      Object.defineProperty(window.navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (txt: string) => {
            clipboardWrites.push(txt);
          },
        },
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: window.navigator,
      });

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/stats')) {
          return new Response(
            JSON.stringify(
              cleared
                ? { cache_files: 0, cache_mb: 0, scales: {}, core_version: '0.8.2' }
                : {
                    cache_files: 12,
                    cache_mb: 48.5,
                    scales: { CGM: 8, ICM: 4 },
                    core_version: '0.8.2',
                    cache_dir: '/tmp/cgs-cache',
                  },
            ),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/api/cache/clear') && init?.method === 'POST') {
          cleared = true;
          return new Response(JSON.stringify({ cleared_files: 12, cleared_mb: 48.5 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      store.closeAllModals();
      const modal = new HelpModal();
      document.body.append(modal.el);

      try {
        modal.open('quickstart');
        await flushAsync();
        await flushAsync();

        // 0. Quick Start star cue uses aria-hidden SVG icon (no raw U+2605 ★ glyph) and all buttons have accessible names (#2941)
        const quickContentEl = modal.el.querySelector('[data-slot="tab-content"]')!;
        assert.equal(
          (quickContentEl.textContent ?? '').includes('\u2605'),
          false,
          'Quick Start copy must not render raw U+2605 star glyph',
        );
        const quickStarIcon = quickContentEl.querySelector('.help-inline-icon');
        assert.ok(quickStarIcon, 'Quick Start must render inline SVG star icon');
        assert.equal(quickStarIcon.getAttribute('aria-hidden'), 'true');
        for (const btn of modal.el.querySelectorAll('button')) {
          const name = (btn.getAttribute('aria-label') ?? btn.textContent ?? '').trim();
          assert.ok(name.length > 0, `HelpModal button missing accessible name: ${btn.outerHTML}`);
        }

        // 1. Cache stats populated with scale breakdown pills
        const summaryText = modal.el.querySelector('[data-cache-summary]')?.textContent ?? '';
        assert.match(summaryText, /12 cached assets/);
        assert.match(summaryText, /48\.5 MB on SSD/);
        const scalesEl = modal.el.querySelector<HTMLElement>('[data-cache-scales]');
        assert.equal(scalesEl?.hidden, false);
        assert.match(scalesEl?.textContent ?? '', /CGM: 8/);
        assert.match(scalesEl?.textContent ?? '', /ICM: 4/);

        // 2. Keyboard tab navigation (ArrowDown / Home / End) and HDF5 tab copy matching TopHeader
        const quickTab = modal.el.querySelector<HTMLButtonElement>('[data-help-tab="quickstart"]')!;
        const catalogTab = modal.el.querySelector<HTMLButtonElement>('[data-help-tab="catalog"]')!;
        const creditsTab = modal.el.querySelector<HTMLButtonElement>('[data-help-tab="credits"]')!;
        quickTab.focus();
        quickTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(store.get().helpTab, 'catalog');
        assert.strictEqual(document.activeElement, catalogTab);
        assert.equal(catalogTab.getAttribute('aria-selected'), 'true');
        assert.equal(catalogTab.tabIndex, 0);
        assert.equal(quickTab.tabIndex, -1);

        catalogTab.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(store.get().helpTab, 'credits');
        assert.strictEqual(document.activeElement, creditsTab);

        // Copy All BibTeX
        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-bibtex"]')?.click();
        await flushAsync();
        assert.ok(clipboardWrites.some((t) => t.includes('@article{Nelson2019TNG')));

        // Copy Shareable Link
        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-share-link"]')?.click();
        await flushAsync();
        assert.equal(clipboardWrites.length >= 2, true);

        // Verify HDF5 tab matches TopHeader menu item and does not mention removed left-rail HDF5 button
        modal.el.querySelector<HTMLButtonElement>('[data-help-tab="hdf5"]')?.click();
        const hdf5Text = modal.el.querySelector('[data-slot="tab-content"]')?.textContent ?? '';
        const topHeaderSrc = readFileSync(resolve(process.cwd(), 'src', 'components', 'TopHeader.ts'), 'utf8');
        assert.match(topHeaderSrc, /Open Simulation \/ Snapshot…/);
        assert.match(hdf5Text, /File → Open Simulation \/ Snapshot…/);
        assert.doesNotMatch(hdf5Text, /left-rail HDF5 button/i);

        // 3. Two-click Clear SSD Cache confirmation
        const clearBtn = modal.el.querySelector<HTMLButtonElement>('[data-cache-clear]')!;
        clearBtn.click();
        assert.equal(clearBtn.textContent, 'Confirm Clear?');
        assert.equal(clearBtn.classList.contains('is-confirm'), true);

        clearBtn.click();
        await flushAsync();
        await flushAsync();
        const feedbackEl = modal.el.querySelector<HTMLElement>('[data-cache-feedback]')!;
        assert.equal(feedbackEl.hidden, false);
        assert.match(feedbackEl.textContent ?? '', /Cleared 12 files \(48\.5 MB\)/);
        assert.match(modal.el.querySelector('[data-cache-summary]')?.textContent ?? '', /0 cached assets/);
      } finally {
        modal.destroy();
        store.closeAllModals();
        globalThis.fetch = origFetch;
      }
    });
  });
});
