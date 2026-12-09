import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import { CommandPalette } from '../CommandPalette';
import { TerminalDrawer } from '../TerminalDrawer';
import { SettingsModal } from '../SettingsModal';
import { LabsHubModal } from '../LabsHubModal';

const flushRaf = () => new Promise((r) => setTimeout(r, 25));

describe('Wave 159 WCAG 2.2 AA keyboard, focus trap, aria-live & reduced-motion polish', () => {
  it('CommandPalette announces filter counts via aria-live, supports Arrow keys on focused result rows, and honors prefers-reduced-motion', async () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/command-palette.css'), 'utf8');
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

    await withDom(async ({ window, document }) => {
      const opener = document.createElement('button');
      opener.type = 'button';
      opener.textContent = 'Open Palette';
      document.body.appendChild(opener);
      opener.focus();

      const palette = new CommandPalette(() => {});
      document.body.appendChild(palette.el);

      try {
        store.patch({ paletteOpen: true });
        await flushRaf();

        const meta = palette.el.querySelector<HTMLElement>('[data-slot="meta"]')!;
        assert.equal(meta.getAttribute('role'), 'status');
        assert.equal(meta.getAttribute('aria-live'), 'polite');
        assert.equal(meta.getAttribute('aria-atomic'), 'true');

        const input = palette.el.querySelector<HTMLInputElement>('.palette-input')!;
        input.value = 'settings';
        input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        assert.match(meta.textContent ?? '', /\d+\s+results?/);

        const rows = Array.from(palette.el.querySelectorAll<HTMLButtonElement>('.palette-row'));
        assert.ok(rows.length >= 3, 'expected at least 3 matching rows for "settings"');

        // Keyboard user tabs directly to the second option, then presses ArrowDown -> must advance to third option
        rows[1].focus();
        assert.equal(document.activeElement, rows[1]);
        assert.equal(rows[1].getAttribute('aria-selected'), 'true');
        assert.equal(input.getAttribute('aria-activedescendant'), rows[1].id);

        rows[1].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, rows[2]);
        assert.equal(rows[2].getAttribute('aria-selected'), 'true');
        assert.equal(input.getAttribute('aria-activedescendant'), rows[2].id);

        rows[2].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, rows[1]);
        assert.equal(rows[1].getAttribute('aria-selected'), 'true');

        // Escape closes and restores focus to opener
        rows[1].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await flushRaf();
        assert.equal(store.get().paletteOpen, false);
        assert.equal(document.activeElement, opener);
      } finally {
        store.patch({ paletteOpen: false });
        palette.dispose();
        opener.remove();
      }
    });
  });

  it('TerminalDrawer focuses immediately before status fetch settles, announces status pill live, dismisses on Escape, and resolves menu-dropdown opener', async () => {
    await withDom(async ({ window, document }) => {
      const menuWrap = document.createElement('div');
      menuWrap.className = 'menu-item-wrap';
      const menuTrigger = document.createElement('button');
      menuTrigger.type = 'button';
      menuTrigger.className = 'menu-trigger';
      menuTrigger.textContent = 'Tools';
      const dropdown = document.createElement('div');
      dropdown.className = 'menu-dropdown';
      const menuItem = document.createElement('button');
      menuItem.type = 'button';
      menuItem.textContent = 'Local Terminal';
      dropdown.appendChild(menuItem);
      menuWrap.append(menuTrigger, dropdown);
      document.body.appendChild(menuWrap);
      menuItem.focus();

      let resolveFetch!: (resp: Response) => void;
      const prevFetch = globalThis.fetch;
      globalThis.fetch = (() =>
        new Promise<Response>((res) => {
          resolveFetch = res;
        })) as typeof fetch;

      const drawer = new TerminalDrawer({ apiBase: '' });
      document.body.appendChild(drawer.el);

      try {
        const pill = drawer.el.querySelector<HTMLElement>('.terminal-status-pill')!;
        assert.equal(pill.getAttribute('role'), 'status');
        assert.equal(pill.getAttribute('aria-live'), 'polite');
        assert.equal(pill.getAttribute('aria-atomic'), 'true');

        drawer.open();
        // Focus must already be inside the dialog before the async status fetch settles
        assert.equal(drawer.isOpen(), true);
        assert.ok(
          document.activeElement instanceof HTMLElement && drawer.el.contains(document.activeElement),
          'TerminalDrawer must capture focus immediately on open before status fetch completes',
        );

        // Escape must dismiss even while status fetch is still in flight, restoring focus to .menu-trigger
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await flushRaf();
        assert.equal(drawer.isOpen(), false);
        assert.equal(document.activeElement, menuTrigger);

        // Settle deferred fetch cleanly
        resolveFetch(
          new Response(JSON.stringify({ enabled: false, requires_auth: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
        await flushRaf();
      } finally {
        globalThis.fetch = prevFetch;
        drawer.destroy();
        menuWrap.remove();
      }
    });
  });

  it('SettingsModal and LabsHubModal expose accessible tablists, aria-live regions, Escape dismissal, and focus restoration', async () => {
    await withDom(async ({ window, document }) => {
      const opener = document.createElement('button');
      opener.type = 'button';
      opener.textContent = 'Open Modal';
      document.body.appendChild(opener);

      const settings = new SettingsModal({});
      document.body.appendChild(settings.el);
      const labsHub = new LabsHubModal({} as never);
      document.body.appendChild(labsHub.el);

      try {
        opener.focus();
        settings.open('appearance');
        await flushRaf();
        assert.equal(settings.isOpen(), true);
        assert.ok(settings.el.querySelector('[role="tablist"][aria-orientation="vertical"]'));
        assert.ok(settings.el.querySelector('[role="status"][aria-live="polite"]'));

        settings.el.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await flushRaf();
        assert.equal(settings.isOpen(), false);
        assert.equal(document.activeElement, opener);

        opener.focus();
        labsHub.open();
        await flushRaf();
        assert.equal(labsHub.isOpen(), true);
        assert.ok(labsHub.el.querySelector('[role="tablist"]'));
        assert.ok(labsHub.el.querySelector('[role="tabpanel"]'));
        assert.ok(labsHub.el.querySelector('[aria-live="polite"]'));

        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await flushRaf();
        assert.equal(labsHub.isOpen(), false);
        assert.equal(document.activeElement, opener);
      } finally {
        settings.destroy();
        labsHub.destroy();
        opener.remove();
      }
    });
  });

  it('Every *ToolkitModal.ts with role="tab" wires role="tabpanel", valid aria-controls IDs, and aria-live status announcements', () => {
    const componentsDir = resolve(process.cwd(), 'src/components');
    const toolkitFiles = readdirSync(componentsDir)
      .filter((f) => f.endsWith('ToolkitModal.ts'))
      .sort();
    assert.ok(toolkitFiles.length >= 40, `expected >= 40 toolkit modals, found ${toolkitFiles.length}`);

    for (const file of toolkitFiles) {
      const src = readFileSync(resolve(componentsDir, file), 'utf8');
      assert.ok(
        src.includes('aria-live') || src.includes('role="status"') || src.includes('role="alert"'),
        `${file} must declare an aria-live / role="status" / role="alert" announcement region`,
      );
      if (src.includes('role="tab"')) {
        assert.ok(src.includes('role="tabpanel"'), `${file} has role="tab" without role="tabpanel"`);
        assert.ok(src.includes('aria-controls'), `${file} has role="tab" without aria-controls`);
        for (const m of src.matchAll(/aria-controls="([^"$]+)"/g)) {
          const targetId = m[1];
          assert.ok(
            src.includes(`id="${targetId}"`) || src.includes(`id='${targetId}'`),
            `${file} aria-controls="${targetId}" has no matching id="${targetId}"`,
          );
        }
      }
    }
  });
});
