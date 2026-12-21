import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { TopHeader, setMenuDropdownCssLoaderForTest, type TopHeaderActions } from '../components/TopHeader';
import { WorkspaceBar } from '../components/WorkspaceBar';
import { formatDeepLinkQuery, parseDeepLinkParams } from '../lib/deepLinks';
import {
  bindRovingTablist,
  installDelegatedRovingTablist,
  isRovingTabAvailable,
  syncRovingTablistState,
} from '../lib/rovingTablist';
import { resolveInitialLayoutMode } from '../state/store';
import {
  buildWorkspaceUrl,
  hasExplicitWorkspaceInSearch,
  parseWorkspaceFromSearch,
  WORKSPACES,
  WorkspaceRouter,
  workspaceRouter,
  type WorkspaceId,
} from '../state/workspaceRouter';
import { withDom } from '../test/domHarness';

function makeHeaderActions(overrides: Partial<TopHeaderActions> = {}): TopHeaderActions {
  return {
    onRecenter: () => {},
    onExportCsv: () => {},
    onSavePng: () => {},
    onToggleHandsFree: () => {},
    ...overrides,
  };
}

const flush = (ms = 15) => new Promise((r) => setTimeout(r, ms));

describe('R5 Track 3 Wave 3 PR B — ui.shell.header & ui.shell.tabs a11y and routing (happy-dom)', () => {
  it('TopHeader wires aria-controls/aria-labelledby, supports ArrowDown/ArrowUp/Home/End, skips hidden items, and keeps aria-disabled focusable', async () => {
    await withDom(async ({ window, document }) => {
      const header = new TopHeader(makeHeaderActions());
      document.body.appendChild(header.el);

      try {
        for (const menu of ['file', 'view', 'help'] as const) {
          const trigger = header.el.querySelector<HTMLButtonElement>(`[data-menu="${menu}"]`)!;
          const dropdown = header.el.querySelector<HTMLElement>(`[data-dropdown="${menu}"]`)!;
          assert.equal(trigger.getAttribute('aria-controls'), dropdown.id);
          assert.equal(dropdown.getAttribute('aria-labelledby'), trigger.id);
          assert.ok(trigger.id.length > 0 && dropdown.id.length > 0);
        }

        const fileTrigger = header.el.querySelector<HTMLButtonElement>('[data-menu="file"]')!;
        const fileDropdown = header.el.querySelector<HTMLElement>('[data-dropdown="file"]')!;
        const allItems = Array.from(
          fileDropdown.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemcheckbox"]'),
        );
        assert.ok(allItems.length >= 5);

        // Hide the first item via hidden attr, second via aria-hidden, last via display:none
        allItems[0].hidden = true;
        allItems[1].setAttribute('aria-hidden', 'true');
        allItems[allItems.length - 1].style.display = 'none';
        // Mark the third item aria-disabled (must stay focusable per WAI-ARIA APG)
        allItems[2].setAttribute('aria-disabled', 'true');
        const expectedFirst = allItems[2];
        const expectedSecond = allItems[3];
        const expectedLast = allItems[allItems.length - 2];

        // ArrowDown opens menu and focuses first visible enabled item (skipping hidden items)
        fileTrigger.focus();
        fileTrigger.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await flush();
        assert.equal(fileTrigger.getAttribute('aria-expanded'), 'true');
        assert.equal(document.activeElement, expectedFirst);

        // ArrowDown advances to next visible item
        expectedFirst.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, expectedSecond);

        // ArrowUp wraps back to first visible item, then wraps to last visible item (skipping display:none last)
        expectedSecond.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, expectedFirst);

        expectedFirst.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, expectedLast);

        // Home returns to first visible item; End goes to last visible item
        expectedLast.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, expectedFirst);

        expectedFirst.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, expectedLast);

        // Escape inside dropdown closes menu, consumes event, and returns focus to trigger
        const escEv = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        expectedLast.dispatchEvent(escEv as unknown as Event);
        assert.equal(escEv.defaultPrevented, true);
        assert.equal(fileDropdown.classList.contains('open'), false);
        assert.equal(fileTrigger.getAttribute('aria-expanded'), 'false');
        assert.equal(document.activeElement, fileTrigger);

        // ArrowUp on trigger opens menu at last visible enabled item
        fileTrigger.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(fileDropdown.classList.contains('open'), true);
        assert.equal(document.activeElement, expectedLast);

        // Escape on trigger closes menu and keeps focus on trigger
        const escTriggerEv = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        fileTrigger.dispatchEvent(escTriggerEv as unknown as Event);
        assert.equal(escTriggerEv.defaultPrevented, true);
        assert.equal(fileDropdown.classList.contains('open'), false);
        assert.equal(document.activeElement, fileTrigger);
      } finally {
        header.destroy();
      }
    });
  });

  it('TopHeader handles hover menu switch without leaving stale focus or dropdown key handling, and closes on modal/focusin/outside clicks', async () => {
    await withDom(async ({ window, document }) => {
      const header = new TopHeader(makeHeaderActions());
      const outsideBtn = document.createElement('button');
      outsideBtn.type = 'button';
      outsideBtn.textContent = 'Outside';
      const modalBtn = document.createElement('button');
      modalBtn.type = 'button';
      modalBtn.textContent = 'Modal Focus Target';
      document.body.append(header.el, outsideBtn, modalBtn);

      try {
        const fileTrigger = header.el.querySelector<HTMLButtonElement>('[data-menu="file"]')!;
        const viewTrigger = header.el.querySelector<HTMLButtonElement>('[data-menu="view"]')!;
        const fileDropdown = header.el.querySelector<HTMLElement>('[data-dropdown="file"]')!;
        const viewDropdown = header.el.querySelector<HTMLElement>('[data-dropdown="view"]')!;
        const fileFirstItem = fileDropdown.querySelector<HTMLButtonElement>('[role="menuitem"]')!;

        // Open File and focus its first item, then hover View
        fileTrigger.focus();
        fileTrigger.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        await flush();
        assert.equal(document.activeElement, fileFirstItem);

        viewTrigger.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: false }) as unknown as Event);
        assert.equal(fileDropdown.classList.contains('open'), false);
        assert.equal(viewDropdown.classList.contains('open'), true);
        assert.equal(document.activeElement, viewTrigger, 'Hovering View must move focus out of closed File dropdown');

        // Stale keydown dispatched on closed File dropdown must not move focus back into File
        const staleArrow = new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
        fileFirstItem.dispatchEvent(staleArrow as unknown as Event);
        assert.equal(staleArrow.defaultPrevented, false);
        assert.equal(document.activeElement, viewTrigger);

        // Stale Escape dispatched on closed File dropdown must not close View via File handler
        fileFirstItem.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: false, cancelable: true }) as unknown as Event,
        );
        assert.equal(viewDropdown.classList.contains('open'), true);

        // Outside focusin (e.g. non-ModalManager modal grabbing focus) closes open menu without stealing focus back
        modalBtn.focus();
        modalBtn.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event);
        assert.equal(viewDropdown.classList.contains('open'), false);
        assert.equal(document.activeElement, modalBtn);

        // Clicking outside (including inside header outside menu controls) closes open menu
        const askBtn = header.el.querySelector<HTMLButtonElement>('[data-action="toggle-ask"]')!;
        fileTrigger.click();
        assert.equal(fileDropdown.classList.contains('open'), true);
        askBtn.dispatchEvent(new window.Event('pointerdown', { bubbles: true }) as unknown as Event);
        assert.equal(fileDropdown.classList.contains('open'), false);

        // Window click closes menu even when pointerdown was skipped
        fileTrigger.click();
        assert.equal(fileDropdown.classList.contains('open'), true);
        window.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        assert.equal(fileDropdown.classList.contains('open'), false);

        // cgs:modal-opened closes menu without stealing focus from modal
        fileTrigger.click();
        assert.equal(fileDropdown.classList.contains('open'), true);
        modalBtn.focus();
        window.dispatchEvent(new window.CustomEvent('cgs:modal-opened', { detail: { id: 'test-modal' } }));
        assert.equal(fileDropdown.classList.contains('open'), false);
        assert.equal(document.activeElement, modalBtn);

        // Async pending CSS load cancelled on Escape restores focus to trigger
        let resolveCss: (ok: boolean) => void = () => {};
        setMenuDropdownCssLoaderForTest(
          () =>
            new Promise<boolean>((resolve) => {
              resolveCss = resolve;
            }),
        );
        outsideBtn.focus();
        fileTrigger.click();
        assert.equal(header.hasOpenMenu(), true);
        const pendingEsc = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        window.dispatchEvent(pendingEsc);
        assert.equal(pendingEsc.defaultPrevented, true);
        assert.equal(header.hasOpenMenu(), false);
        assert.equal(document.activeElement, fileTrigger);
        resolveCss(true);
        await flush();
        assert.equal(fileDropdown.classList.contains('open'), false);
      } finally {
        setMenuDropdownCssLoaderForTest(null);
        header.destroy();
      }
    });
  });

  it('TopHeader.destroy detaches scroll and focusin listeners cleanly', async () => {
    await withDom(async ({ window, document }) => {
      const header = new TopHeader(makeHeaderActions());
      const outside = document.createElement('button');
      outside.type = 'button';
      document.body.append(header.el, outside);

      const fileTrigger = header.el.querySelector<HTMLButtonElement>('[data-menu="file"]')!;
      fileTrigger.click();
      await flush();
      assert.equal(header.hasOpenMenu(), true);

      header.destroy();
      // Dispatching scroll and focusin after destroy must be safe no-ops
      header.el.dispatchEvent(new window.Event('scroll') as unknown as Event);
      outside.focus();
      outside.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event);
      assert.equal(header.el.isConnected, false);
    });
  });

  it('WorkspaceBar roving tabindex skips hidden, disabled, aria-disabled, aria-hidden, and inert tabs across ArrowLeft/ArrowRight/Home/End', async () => {
    await withDom(({ window, document }) => {
      const prevWs = workspaceRouter.getActive();
      const selected: WorkspaceId[] = [];
      workspaceRouter.setActive('cgm', { updateUrl: false });

      const bar = new WorkspaceBar({
        onSelectWorkspace: (ws) => {
          selected.push(ws);
          workspaceRouter.setActive(ws, { updateUrl: false });
        },
        onPopOutWorkspace: () => {},
      });
      document.body.appendChild(bar.el);

      try {
        const cgm = bar.el.querySelector<HTMLButtonElement>('#cgs-ws-tab-cgm')!;
        const fits = bar.el.querySelector<HTMLButtonElement>('#cgs-ws-tab-fits')!;
        const spectra = bar.el.querySelector<HTMLButtonElement>('#cgs-ws-tab-spectra')!;
        const studio = bar.el.querySelector<HTMLButtonElement>('#cgs-ws-tab-studio')!;
        const indicator = bar.el.querySelector<HTMLElement>('[data-slot="tab-indicator"]')!;

        // Hide fits (hidden attr) and spectra (inert attr) so only cgm and studio are navigable
        fits.hidden = true;
        spectra.setAttribute('inert', '');

        // Active tab hidden -> syncRovingTablistState falls back tabindex="0" to first available tab (cgm)
        workspaceRouter.setActive('fits', { updateUrl: false });
        assert.equal(fits.getAttribute('tabindex'), '-1');
        assert.equal(fits.getAttribute('aria-selected'), 'false');
        assert.equal(cgm.getAttribute('tabindex'), '0');
        assert.equal(indicator.style.opacity, '0');

        // ArrowRight from cgm skips hidden fits and inert spectra -> studio
        cgm.focus();
        cgm.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, studio);
        assert.equal(studio.getAttribute('aria-selected'), 'true');
        assert.equal(studio.getAttribute('tabindex'), '0');
        assert.equal(cgm.getAttribute('tabindex'), '-1');
        assert.equal(fits.getAttribute('tabindex'), '-1');
        assert.equal(spectra.getAttribute('tabindex'), '-1');

        // ArrowLeft wraps back to cgm
        studio.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, cgm);
        assert.equal(cgm.getAttribute('aria-selected'), 'true');

        // Restore fits & spectra; disable studio; test Home/End
        fits.hidden = false;
        spectra.removeAttribute('inert');
        studio.disabled = true;

        cgm.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, spectra, 'End must skip disabled studio tab');
        assert.equal(spectra.getAttribute('aria-selected'), 'true');

        spectra.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, cgm);
        assert.equal(cgm.getAttribute('aria-selected'), 'true');

        assert.deepEqual(selected, ['studio', 'cgm', 'spectra', 'cgm']);
      } finally {
        bar.destroy();
        workspaceRouter.setActive(prevWs, { updateUrl: false });
      }
    });
  });

  it('rovingTablist repairs multiple tabindex="0" tabs, respects inert/visibility:collapse/visibility:visible override, and isolates nested tablists', async () => {
    await withDom(({ window, document }) => {
      // Visibility override & inert checks
      const hiddenParent = document.createElement('div');
      hiddenParent.style.visibility = 'hidden';
      const visibleChild = document.createElement('button');
      visibleChild.setAttribute('role', 'tab');
      visibleChild.style.visibility = 'visible';
      const inheritedHiddenChild = document.createElement('button');
      inheritedHiddenChild.setAttribute('role', 'tab');
      hiddenParent.append(visibleChild, inheritedHiddenChild);

      const inertParent = document.createElement('div');
      inertParent.setAttribute('inert', '');
      const inertTab = document.createElement('button');
      inertTab.setAttribute('role', 'tab');
      inertParent.appendChild(inertTab);

      const collapseTab = document.createElement('button');
      collapseTab.setAttribute('role', 'tab');
      collapseTab.style.visibility = 'collapse';

      document.body.append(hiddenParent, inertParent, collapseTab);

      assert.equal(isRovingTabAvailable(visibleChild), true);
      assert.equal(isRovingTabAvailable(inheritedHiddenChild), false);
      assert.equal(isRovingTabAvailable(inertTab), false);
      assert.equal(isRovingTabAvailable(collapseTab), false);

      // Multiple tabindex="0" repair via delegated focusin
      const multiList = document.createElement('div');
      multiList.setAttribute('role', 'tablist');
      multiList.innerHTML = `
        <button type="button" role="tab" id="m1" aria-selected="false" tabindex="0">One</button>
        <button type="button" role="tab" id="m2" aria-selected="true" tabindex="0">Two</button>
        <button type="button" role="tab" id="m3" aria-selected="false" tabindex="-1">Three</button>
      `;
      document.body.appendChild(multiList);

      // Nested tablist isolation
      const outer = document.createElement('div');
      outer.setAttribute('role', 'tablist');
      outer.innerHTML = `
        <button type="button" role="tab" id="o1" aria-selected="true" tabindex="0">Outer 1</button>
        <div role="tablist" id="inner-list">
          <button type="button" role="tab" id="i1" aria-selected="true" tabindex="0">Inner 1</button>
          <button type="button" role="tab" id="i2" aria-selected="false" tabindex="-1">Inner 2</button>
        </div>
        <button type="button" role="tab" id="o2" aria-selected="false" tabindex="-1">Outer 2</button>
      `;
      document.body.appendChild(outer);

      const disposeDelegated = installDelegatedRovingTablist(document);
      const disposeOuter = bindRovingTablist(outer);
      try {
        const m1 = document.getElementById('m1') as HTMLButtonElement;
        const m2 = document.getElementById('m2') as HTMLButtonElement;
        const m3 = document.getElementById('m3') as HTMLButtonElement;
        m1.focus();
        m1.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event);
        assert.equal(m1.getAttribute('tabindex'), '-1', 'Extra tabindex="0" must be cleared');
        assert.equal(m2.getAttribute('tabindex'), '0', 'Selected tab must keep tabindex="0"');
        assert.equal(m3.getAttribute('tabindex'), '-1');

        const o1 = document.getElementById('o1') as HTMLButtonElement;
        const o2 = document.getElementById('o2') as HTMLButtonElement;
        const i1 = document.getElementById('i1') as HTMLButtonElement;
        const i2 = document.getElementById('i2') as HTMLButtonElement;

        o1.focus();
        o1.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, o2, 'Outer tablist must skip nested inner tabs');

        i1.focus();
        i1.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, i2, 'Inner tablist must navigate its own tabs independently');

        // syncRovingTablistState when all tabs unavailable leaves all tabindex="-1"
        syncRovingTablistState([inertTab, collapseTab], () => true);
        assert.equal(inertTab.getAttribute('tabindex'), '-1');
        assert.equal(collapseTab.getAttribute('tabindex'), '-1');
      } finally {
        disposeOuter();
        disposeDelegated();
      }
    });
  });

  it('workspace deep-link round-trip preserves valid tabs, handles empty primary param, and falls back safely on invalid tabs', async () => {
    await withDom(({ document }) => {
      const prevWs = workspaceRouter.getActive();
      const baseHref = 'http://127.0.0.1:8790/?theme=light&mode=research#scale=CGM&obj=tng50_0&swap=1';

      try {
        for (const ws of WORKSPACES) {
          const url = buildWorkspaceUrl(ws.id, baseHref);
          const parsedUrl = new URL(url);
          assert.equal(parsedUrl.searchParams.get('workspace'), ws.id);
          assert.equal(parsedUrl.searchParams.get('theme'), 'light');
          assert.equal(parsedUrl.searchParams.get('mode'), 'research');
          assert.equal(parsedUrl.hash, '#scale=CGM&obj=tng50_0&swap=1');
          assert.equal(hasExplicitWorkspaceInSearch(parsedUrl.search), true);
          assert.equal(parseWorkspaceFromSearch(parsedUrl.search), ws.id);

          const router = new WorkspaceRouter({ autoConnect: false, initialWorkspace: parseWorkspaceFromSearch(parsedUrl.search) });
          assert.equal(router.getActive(), ws.id);
        }

        // Empty ?workspace= falls through to non-empty ?tab=spectra consistently across router and store
        assert.equal(parseWorkspaceFromSearch('?workspace=&tab=spectra'), 'spectra');
        assert.equal(hasExplicitWorkspaceInSearch('?workspace=&tab=spectra'), true);
        assert.equal(
          resolveInitialLayoutMode({ hashLayoutMode: '3d', savedLayoutMode: '3d', search: '?workspace=&tab=spectra' }),
          'spectra',
        );

        // Explicit invalid ?workspace=invalid falls back safely to cgm and is not hijacked by stale tab=spectra
        assert.equal(parseWorkspaceFromSearch('?workspace=invalid&tab=spectra'), 'cgm');
        assert.equal(hasExplicitWorkspaceInSearch('?workspace=invalid&tab=spectra'), false);
        assert.equal(parseWorkspaceFromSearch('?workspace=%20%20'), 'cgm');

        // Runtime invalid workspace id normalizes safely in constructor, setActive, and buildWorkspaceUrl
        const badRouter = new WorkspaceRouter({
          initialWorkspace: 'not-a-tab' as WorkspaceId,
          autoConnect: false,
        });
        assert.equal(badRouter.getActive(), 'cgm');
        badRouter.setActive('invalid-ws' as WorkspaceId, { updateUrl: false });
        assert.equal(badRouter.getActive(), 'cgm');
        assert.equal(
          new URL(buildWorkspaceUrl('invalid-ws' as WorkspaceId, baseHref)).searchParams.get('workspace'),
          'cgm',
        );

        // Mount WorkspaceBar from a deep-linked URL and verify active tab matches round-tripped workspace
        const spectraUrl = buildWorkspaceUrl('spectra', baseHref);
        const restored = parseWorkspaceFromSearch(new URL(spectraUrl).search);
        workspaceRouter.setActive(restored, { updateUrl: false });
        const bar = new WorkspaceBar({
          onSelectWorkspace: (ws) => workspaceRouter.setActive(ws, { updateUrl: false }),
          onPopOutWorkspace: () => {},
        });
        document.body.appendChild(bar.el);
        try {
          const spectraTab = bar.el.querySelector<HTMLButtonElement>('#cgs-ws-tab-spectra')!;
          assert.equal(spectraTab.getAttribute('aria-selected'), 'true');
          assert.equal(spectraTab.getAttribute('tabindex'), '0');
        } finally {
          bar.destroy();
        }

        // deepLinks format/parse round-trip strips invalid values safely
        const dlQuery = formatDeepLinkQuery({
          mode: 'research',
          theme: 'dark',
          layer: 'OVI',
          palette: 'cividis',
          dataset: 'tng50_0',
        });
        assert.deepEqual(parseDeepLinkParams(dlQuery), {
          mode: 'research',
          theme: 'dark',
          layer: 'OVI',
          palette: 'cividis',
          dataset: 'tng50_0',
        });
        assert.deepEqual(parseDeepLinkParams('?mode=nope&theme=nope&layer=nope&palette=nope'), {});
      } finally {
        workspaceRouter.setActive(prevWs, { updateUrl: false });
      }
    });
  });
});
