import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RailSections } from '../components/RailSections';
import { ScaleRail } from '../components/ScaleRail';
import { CATALOG_OBJECTS, ensureFullCatalogLoaded, scaleObjectLabel } from '../data/catalog';
import { SAVED_SUITE_FILTER, resolvePickerView } from '../lib/objectFilter';
import { shortcutsStore } from '../state/shortcutsStore';
import { store } from '../state/store';
import { workspaceRouter } from '../state/workspaceRouter';
import { withDom } from '../test/domHarness';
import type { CosmicObject, ScaleId } from '../types';

function makeSnapshot(overrides: Partial<CosmicObject> = {}): CosmicObject {
  return {
    id: 'native-test-1',
    name: 'Local Halo Alpha',
    scale: 'CGM',
    suite: 'LocalSuiteA',
    redshift: 0,
    massLabel: 'Local Simulation',
    boxSize: 320,
    unit: 'kpc',
    cells: 128,
    hdf5Path: '/tmp/local_alpha.h5',
    ...overrides,
  };
}

function snapshotStoreState() {
  const s = store.get();
  return {
    activeObject: s.activeObject,
    activeScale: s.activeScale,
    railCollapsed: s.railCollapsed,
    suiteFilter: s.suiteFilter,
    searchQuery: s.searchQuery,
    sortBy: s.sortBy,
    nativeSnapshots: s.nativeSnapshots,
  };
}

function restoreStoreState(prev: ReturnType<typeof snapshotStoreState>) {
  store.selectObject(prev.activeObject);
  store.patch({
    activeScale: prev.activeScale,
    railCollapsed: prev.railCollapsed,
    suiteFilter: prev.suiteFilter,
    searchQuery: prev.searchQuery,
    sortBy: prev.sortBy,
    nativeSnapshots: prev.nativeSnapshots,
  });
}

describe('R5 Track 3 Wave 4 PR A — ui.shell.rail counts, filters, empty states, and a11y (happy-dom)', () => {
  it('object counts match the loaded catalog across all scales, deduplicate duplicate snapshot IDs, and refresh on in-place snapshot replacement', async () => {
    await ensureFullCatalogLoaded();
    await withDom(async ({ document }) => {
      const prev = snapshotStoreState();
      const prevWs = workspaceRouter.getActive();
      workspaceRouter.setActive('cgm', { updateUrl: false });
      localStorage.clear();
      store.patch({
        activeScale: 'CGM',
        railCollapsed: false,
        suiteFilter: 'ALL',
        searchQuery: '',
        sortBy: 'default',
        nativeSnapshots: [],
      });

      const rail = new ScaleRail({});
      document.body.appendChild(rail.el);

      try {
        const countEl = rail.el.querySelector<HTMLElement>('[data-slot="object-count"]')!;
        const objectSelect = rail.el.querySelector<HTMLSelectElement>('[data-slot="object-select"]')!;
        const browseBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-browse"]')!;
        const listbox = rail.el.querySelector<HTMLElement>('[data-slot="object-list"]')!;
        const suiteSelect = rail.el.querySelector<HTMLSelectElement>('[data-slot="suite-select"]')!;

        // Live region attributes on object count
        assert.equal(countEl.getAttribute('aria-live'), 'polite');
        assert.equal(countEl.getAttribute('aria-atomic'), 'true');

        // Verify counts across every cosmic scale match catalog_901.json
        for (const scale of ['ISM', 'CGM', 'ICM', 'IGM'] as ScaleId[]) {
          const expected = CATALOG_OBJECTS.filter((o) => o.scale === scale).length;
          const pill = rail.el.querySelector<HTMLButtonElement>(`.rail-scale-pill[data-scale="${scale}"]`)!;
          pill.click();
          assert.equal(store.get().activeScale, scale);
          assert.equal(countEl.textContent, scaleObjectLabel(scale, expected));
          assert.equal(objectSelect.options.length, expected);
          assert.match(pill.dataset.tip ?? '', new RegExp(`\\(${scaleObjectLabel(scale, expected)}\\)`));
        }

        // Duplicate ID in nativeSnapshots must not double-count in scale badge, countEl, select, or Saved
        rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="CGM"]')!.click();
        const baseCgmCount = CATALOG_OBJECTS.filter((o) => o.scale === 'CGM').length;
        const dupSnap = makeSnapshot({
          id: 'cgm-488530',
          name: 'Local Override 488530',
          suite: 'LocalOverride',
          scale: 'CGM',
        });
        store.patch({ nativeSnapshots: [dupSnap] });
        assert.equal(countEl.textContent, scaleObjectLabel('CGM', baseCgmCount));
        assert.equal(objectSelect.options.length, baseCgmCount);
        const cgmPill = rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="CGM"]')!;
        assert.match(cgmPill.dataset.tip ?? '', new RegExp(`\\(${scaleObjectLabel('CGM', baseCgmCount)}\\)`));
        const favStorageId = 'cgs_favorites_v1';
        localStorage.setItem(favStorageId, JSON.stringify(['cgm-488530']));
        window.dispatchEvent(new window.StorageEvent('storage', { key: favStorageId }));
        assert.match(rail.el.querySelector('[data-favorites-toggle]')!.textContent ?? '', /Saved \(1\)/);

        // In-place snapshot replacement with SAME array length (1 -> 1) refreshes count, suite options, select, and Browse rows
        browseBtn.click();
        const snapA = makeSnapshot({ id: 'native-a', name: 'Snapshot Alpha', scale: 'CGM', suite: 'LocalSuiteA' });
        store.patch({ nativeSnapshots: [snapA] });
        assert.equal(countEl.textContent, scaleObjectLabel('CGM', baseCgmCount + 1));
        assert.equal(objectSelect.options.length, baseCgmCount + 1);
        assert.ok(Array.from(suiteSelect.options).some((o) => o.value === 'LocalSuiteA'));
        assert.ok(
          Array.from(listbox.querySelectorAll('[role="option"]')).some(
            (el) => el.getAttribute('data-object-id') === 'native-a',
          ),
        );

        const snapB = makeSnapshot({ id: 'native-b', name: 'Snapshot Beta', scale: 'ICM', suite: 'LocalSuiteB' });
        store.patch({ nativeSnapshots: [snapB] });
        assert.equal(countEl.textContent, scaleObjectLabel('CGM', baseCgmCount));
        assert.equal(objectSelect.options.length, baseCgmCount);
        assert.ok(!Array.from(suiteSelect.options).some((o) => o.value === 'LocalSuiteA'));
        const icmPill = rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="ICM"]')!;
        const baseIcmCount = CATALOG_OBJECTS.filter((o) => o.scale === 'ICM').length;
        assert.match(icmPill.dataset.tip ?? '', new RegExp(`\\(${scaleObjectLabel('ICM', baseIcmCount + 1)}\\)`));

        // Same ID, updated name/suite refreshes option text in objectSelect
        const snapBUpdated = makeSnapshot({ id: 'native-b', name: 'Snapshot Beta Renamed', scale: 'ICM', suite: 'LocalSuiteC' });
        store.patch({ nativeSnapshots: [snapBUpdated] });
        icmPill.click();
        assert.ok(
          Array.from(objectSelect.options).some((o) => o.value === 'native-b' && o.textContent?.includes('Snapshot Beta Renamed')),
        );
        assert.ok(Array.from(suiteSelect.options).some((o) => o.value === 'LocalSuiteC'));

        // Same ID/name/suite/massLabel, updated m200c invalidates nativeSig and re-orders mass-desc list
        const snapMass1 = makeSnapshot({
          id: 'native-m1',
          name: 'Mass Snapshot One',
          scale: 'ICM',
          suite: 'LocalSuiteC',
          m200c: 1e13,
        });
        const snapMass2 = makeSnapshot({
          id: 'native-m2',
          name: 'Mass Snapshot Two',
          scale: 'ICM',
          suite: 'LocalSuiteC',
          m200c: 1e14,
        });
        store.patch({ sortBy: 'mass-desc', nativeSnapshots: [snapMass1, snapMass2] });
        const orderBefore = Array.from(objectSelect.options).map((o) => o.value);
        assert.ok(orderBefore.indexOf('native-m2') < orderBefore.indexOf('native-m1'));

        store.patch({
          nativeSnapshots: [
            { ...snapMass1, m200c: 1e16 },
            snapMass2,
          ],
        });
        const orderAfter = Array.from(objectSelect.options).map((o) => o.value);
        assert.ok(orderAfter.indexOf('native-m1') < orderAfter.indexOf('native-m2'));
        store.patch({ sortBy: 'default' });
      } finally {
        rail.destroy();
        localStorage.clear();
        restoreStoreState(prev);
        workspaceRouter.setActive(prevWs, { updateUrl: false });
      }
    });
  });

  it('surfaces non-canonical and stale suiteFilter honestly in suiteSelect, resets cleanly, and handles collapsed scale round-trip & pending debounce', async () => {
    await ensureFullCatalogLoaded();
    await withDom(async ({ window, document }) => {
      const prev = snapshotStoreState();
      const prevWs = workspaceRouter.getActive();
      workspaceRouter.setActive('cgm', { updateUrl: false });
      localStorage.clear();
      store.patch({
        activeScale: 'CGM',
        railCollapsed: false,
        suiteFilter: 'ALL',
        searchQuery: '',
        sortBy: 'default',
        nativeSnapshots: [],
      });

      const rail = new ScaleRail({});
      document.body.appendChild(rail.el);

      try {
        const suiteSelect = rail.el.querySelector<HTMLSelectElement>('[data-slot="suite-select"]')!;
        const massSelect = rail.el.querySelector<HTMLSelectElement>('[data-slot="mass-select"]')!;
        const countEl = rail.el.querySelector<HTMLElement>('[data-slot="object-count"]')!;
        const objectSelect = rail.el.querySelector<HTMLSelectElement>('[data-slot="object-select"]')!;
        const searchInput = rail.el.querySelector<HTMLInputElement>('[data-slot="object-search"]')!;
        const resetBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')!;
        const baseCgmCount = CATALOG_OBJECTS.filter((o) => o.scale === 'CGM').length;

        // 1. Canonical CAMELS filter groups all CAMELS-* suites
        const expectedCamels = CATALOG_OBJECTS.filter((o) => o.scale === 'CGM' && o.suite.startsWith('CAMELS')).length;
        suiteSelect.value = 'CAMELS';
        suiteSelect.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(suiteSelect.value, 'CAMELS');
        assert.equal(countEl.textContent, `${expectedCamels} / ${baseCgmCount}`);

        // 2. Non-canonical exact CAMELS-IllustrisTNG sub-suite stays visibly selected (distinct from CAMELS)
        const expectedSub = CATALOG_OBJECTS.filter((o) => o.scale === 'CGM' && o.suite === 'CAMELS-IllustrisTNG').length;
        store.patch({ suiteFilter: 'CAMELS-IllustrisTNG' });
        assert.equal(suiteSelect.value, 'CAMELS-IllustrisTNG');
        assert.equal(countEl.textContent, `${expectedSub} / ${baseCgmCount}`);
        const subOpt = Array.from(suiteSelect.options).find((o) => o.value === 'CAMELS-IllustrisTNG')!;
        assert.notEqual(subOpt.textContent, 'CAMELS', 'sub-suite label must not collide with canonical CAMELS option');

        // 3. Stale/unknown suiteFilter shows honestly (never "All Suites") with 0 matches, Reset recovers cleanly
        store.patch({ suiteFilter: 'RemovedLocalSuite' });
        assert.equal(suiteSelect.value, 'RemovedLocalSuite');
        assert.equal(countEl.textContent, `0 / ${baseCgmCount}`);
        assert.equal(objectSelect.disabled, true);
        assert.equal(resetBtn.hidden, false);
        resetBtn.focus();
        resetBtn.click();
        assert.equal(store.get().suiteFilter, 'ALL');
        assert.equal(suiteSelect.value, 'ALL');
        assert.ok(!Array.from(suiteSelect.options).some((o) => o.value === 'RemovedLocalSuite'));
        assert.equal(countEl.textContent, scaleObjectLabel('CGM', baseCgmCount));
        assert.equal(objectSelect.disabled, false);
        assert.equal(document.activeElement, searchInput);

        // 4. Collapsed scale round-trip (CGM mid -> collapse -> ISM -> CGM -> expand) resets massBand to ALL
        massSelect.value = 'mid';
        massSelect.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(massSelect.value, 'mid');
        store.patch({ railCollapsed: true });
        store.patch({ activeScale: 'ISM' });
        store.patch({ activeScale: 'CGM' });
        store.patch({ railCollapsed: false });
        assert.equal(massSelect.value, 'ALL');

        // 5. Clicking the already-active scale pill keeps an in-flight search debounce intact
        searchInput.value = 'FIRE-2';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="CGM"]')!.click();
        await new Promise((r) => setTimeout(r, 110));
        assert.equal(store.get().searchQuery, 'FIRE-2');
        assert.equal(searchInput.value, 'FIRE-2');

        // 6. External scale change cancels pending search debounce so old query does not overwrite new scale
        searchInput.value = 'zzznonexistent';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        const icmObj = CATALOG_OBJECTS.find((o) => o.scale === 'ICM')!;
        store.selectObject(icmObj);
        await new Promise((r) => setTimeout(r, 110));
        assert.equal(store.get().activeScale, 'ICM');
        assert.equal(store.get().searchQuery, '');
        assert.equal(searchInput.value, '');

        // 7. In Saved mode, cross-scale object pick keeps an in-flight search debounce intact
        const savedBtn = rail.el.querySelector<HTMLButtonElement>('[data-favorites-toggle]')!;
        const cgmObj = CATALOG_OBJECTS.find((o) => o.scale === 'CGM')!;
        const favStorageId = 'cgs_favorites_v1';
        localStorage.setItem(favStorageId, JSON.stringify([cgmObj.id, icmObj.id]));
        window.dispatchEvent(new window.StorageEvent('storage', { key: favStorageId }));
        savedBtn.click();
        searchInput.value = 'FIRE';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        store.selectObject(cgmObj);
        await new Promise((r) => setTimeout(r, 110));
        assert.equal(store.get().activeScale, 'CGM');
        assert.equal(store.get().suiteFilter, SAVED_SUITE_FILTER);
        assert.equal(store.get().searchQuery, 'FIRE');
        assert.equal(searchInput.value, 'FIRE');
        savedBtn.click();

        // 8. Two-stage Escape on searchInput: 1st Escape clears active text (keeps focus), 2nd Escape blurs
        searchInput.focus();
        searchInput.value = 'zzznonexistent';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 110));
        assert.equal(resetBtn.hidden, false);
        searchInput.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(searchInput.value, '');
        assert.equal(store.get().searchQuery, '');
        assert.equal(resetBtn.hidden, true);
        assert.equal(document.activeElement, searchInput);
        searchInput.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.notEqual(document.activeElement, searchInput);
      } finally {
        rail.destroy();
        localStorage.clear();
        restoreStoreState(prev);
        workspaceRouter.setActive(prevWs, { updateUrl: false });
      }
    });
  });

  it('handles zero-result search and Saved empty states consistently, recovers focus, and supports cross-tab localStorage.clear()', async () => {
    await ensureFullCatalogLoaded();
    await withDom(async ({ window, document }) => {
      const prev = snapshotStoreState();
      const prevWs = workspaceRouter.getActive();
      workspaceRouter.setActive('cgm', { updateUrl: false });
      localStorage.clear();
      store.patch({
        activeScale: 'CGM',
        railCollapsed: false,
        suiteFilter: 'ALL',
        searchQuery: '',
        sortBy: 'default',
        nativeSnapshots: [],
      });

      const rail = new ScaleRail({});
      document.body.appendChild(rail.el);

      try {
        const countEl = rail.el.querySelector<HTMLElement>('[data-slot="object-count"]')!;
        const objectSelect = rail.el.querySelector<HTMLSelectElement>('[data-slot="object-select"]')!;
        const browseBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-browse"]')!;
        const listbox = rail.el.querySelector<HTMLElement>('[data-slot="object-list"]')!;
        const searchInput = rail.el.querySelector<HTMLInputElement>('[data-slot="object-search"]')!;
        const resetBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')!;
        const savedBtn = rail.el.querySelector<HTMLButtonElement>('[data-favorites-toggle]')!;

        // 1. Focus on objectSelect recovers to searchInput when results drop to 0 and disable objectSelect
        objectSelect.focus();
        assert.equal(document.activeElement, objectSelect);
        store.patch({ searchQuery: 'zzznonexistent999' });
        assert.equal(objectSelect.disabled, true);
        assert.equal(objectSelect.options[0]?.textContent, 'No matching objects');
        assert.equal(document.activeElement, searchInput);

        // 2. Empty Browse listbox uses role="presentation" (no invalid non-option children) and zero [role="option"] rows
        browseBtn.click();
        assert.equal(listbox.querySelectorAll('[role="option"]').length, 0);
        const emptyEl = listbox.querySelector<HTMLElement>('.rail-empty-state')!;
        assert.equal(emptyEl.getAttribute('role'), 'presentation');
        assert.equal(emptyEl.textContent, 'No matching objects.');

        // Reset recovers selection and Browse rows
        resetBtn.focus();
        resetBtn.click();
        assert.equal(objectSelect.disabled, false);
        assert.ok(listbox.querySelectorAll('[role="option"]').length > 5);
        assert.equal(document.activeElement, searchInput);

        // 3. Saved mode with 1 favorite: search mismatch vs Reset keeps Saved mode active
        rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]')!.click();
        savedBtn.click();
        assert.equal(store.get().suiteFilter, SAVED_SUITE_FILTER);
        assert.equal(countEl.textContent, '1 saved');

        store.patch({ searchQuery: 'zzznonexistent999' });
        assert.equal(countEl.textContent, '0 of 1 saved');
        assert.equal(objectSelect.options[0]?.textContent, 'No matching objects');
        assert.equal(listbox.querySelector('.rail-empty-state')?.textContent, 'No saved objects match this search.');

        resetBtn.focus();
        resetBtn.click();
        assert.equal(store.get().suiteFilter, SAVED_SUITE_FILTER);
        assert.equal(countEl.textContent, '1 saved');
        assert.equal(listbox.querySelectorAll('[role="option"]').length, 1);

        // 4. Unstarring the last saved object via 'F' key recovers focus to browseToggleBtn and shows consistent empty copy
        const favObjId = store.get().activeObject.id;
        const savedRow = listbox.querySelector<HTMLElement>(`[role="option"][data-object-id="${favObjId}"]`)!;
        savedRow.focus();
        savedRow.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(countEl.textContent, '0 saved');
        assert.equal(objectSelect.options[0]?.textContent, 'No saved objects');
        assert.match(listbox.querySelector('.rail-empty-state')?.textContent ?? '', /No saved objects yet/);
        assert.equal(document.activeElement, browseBtn);

        // Same consistent empty copy even when searchQuery is non-empty and savedCount === 0
        store.patch({ searchQuery: 'still-empty' });
        assert.equal(countEl.textContent, '0 saved');
        assert.equal(objectSelect.options[0]?.textContent, 'No saved objects');
        assert.match(listbox.querySelector('.rail-empty-state')?.textContent ?? '', /No saved objects yet/);

        // 5. Cross-tab localStorage.clear() (StorageEvent with key: null) reloads both favorites and shortcuts
        savedBtn.click();
        store.patch({ searchQuery: '' });
        rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]')!.click();
        assert.match(savedBtn.textContent ?? '', /Saved \(1\)/);
        shortcutsStore.unpin(shortcutsStore.getIds()[0]);
        assert.equal(shortcutsStore.isDefault(), false);
        localStorage.clear();
        window.dispatchEvent(new window.StorageEvent('storage', { key: null as unknown as string }));
        assert.match(savedBtn.textContent ?? '', /Saved \(0\)/);
        assert.equal(shortcutsStore.isDefault(), true);
      } finally {
        rail.destroy();
        localStorage.clear();
        shortcutsStore.resetDefaults();
        restoreStoreState(prev);
        workspaceRouter.setActive(prevWs, { updateUrl: false });
      }
    });
  });

  it('guards modified keys on Browse rows, recovers shortcut reset focus, uses data-tip-placement in RailSections, and normalizes NaN redshifts', async () => {
    await ensureFullCatalogLoaded();
    await withDom(async ({ window, document }) => {
      const prev = snapshotStoreState();
      const prevWs = workspaceRouter.getActive();
      workspaceRouter.setActive('cgm', { updateUrl: false });
      localStorage.clear();
      shortcutsStore.resetDefaults();
      store.patch({
        activeScale: 'CGM',
        railCollapsed: false,
        suiteFilter: 'ALL',
        searchQuery: '',
        sortBy: 'default',
        nativeSnapshots: [],
      });

      const rail = new ScaleRail({});
      document.body.appendChild(rail.el);

      try {
        // 1. Ctrl+F / Cmd+F / Alt+ArrowDown on Browse row must NOT bookmark or change selection
        rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-browse"]')!.click();
        const listbox = rail.el.querySelector<HTMLElement>('[data-slot="object-list"]')!;
        const firstRow = listbox.querySelector<HTMLElement>('[role="option"]')!;
        const firstId = firstRow.dataset.objectId!;
        firstRow.focus();
        firstRow.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }) as unknown as Event,
        );
        firstRow.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(localStorage.getItem('cgs_favorites_v1'), null);
        firstRow.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(store.get().activeObject.id, firstId);

        // 2. Resetting quick shortcuts while focused shifts focus to shortcuts search input
        rail.el.querySelector<HTMLButtonElement>('[data-action="customize-shortcuts"]')!.click();
        shortcutsStore.unpin(shortcutsStore.getIds()[0]);
        await new Promise((r) => setTimeout(r, 30));
        const resetShortcutsBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="reset-shortcuts"]')!;
        const shortcutsSearch = rail.el.querySelector<HTMLInputElement>('[data-slot="shortcuts-search"]')!;
        assert.equal(resetShortcutsBtn.disabled, false);
        resetShortcutsBtn.focus();
        resetShortcutsBtn.click();
        assert.equal(resetShortcutsBtn.disabled, true);
        assert.equal(document.activeElement, shortcutsSearch);

        // 3. RailSections headers use unified data-tip-placement (not dead data-tooltip-placement) and no native title=
        const heads = Array.from(rail.el.querySelectorAll<HTMLElement>('.rail-sec-head'));
        assert.equal(heads.length, 3);
        for (const h of heads) {
          assert.equal(h.getAttribute('data-tip-placement'), 'right');
          assert.equal(h.getAttribute('data-tooltip-placement'), null);
          assert.equal(h.getAttribute('title'), null);
        }

        // Direct standalone RailSections check for zero dot/pipe separators and zero native title=
        const host = document.createElement('div');
        document.body.appendChild(host);
        const sections = new RailSections(host);
        try {
          assert.equal(host.querySelectorAll('[title]').length, 0);
          assert.ok(!/[\u00b7\u2022|]/.test(host.textContent ?? ''));
        } finally {
          sections.destroy();
          host.remove();
        }

        // 4. resolvePickerView normalizes non-finite redshifts cleanly for rules and sorting
        const nanObjs: CosmicObject[] = [
          makeSnapshot({ id: 'z-nan', name: 'NaN z', redshift: Number.NaN, mstar: 1e10 }),
          makeSnapshot({ id: 'z-zero', name: 'Zero z', redshift: 0, mstar: 2e10 }),
        ];
        const sameView = resolvePickerView(nanObjs, {
          scale: 'CGM',
          suiteFilter: 'ALL',
          searchQuery: '',
          massBand: 'ALL',
          sortBy: 'redshift-desc',
        });
        assert.equal(sameView.rules.redshiftSort.enabled, false);
        assert.equal(sameView.sortBy, 'default');

        const mixedView = resolvePickerView(
          [
            makeSnapshot({ id: 'z-nan', name: 'NaN z', redshift: Number.NaN, mstar: 1e10 }),
            makeSnapshot({ id: 'z-mid', name: 'Mid z', redshift: 0.5, mstar: 2e10 }),
            makeSnapshot({ id: 'z-high', name: 'High z', redshift: 1.5, mstar: 1e10 }),
          ],
          {
            scale: 'CGM',
            suiteFilter: 'ALL',
            searchQuery: '',
            massBand: 'ALL',
            sortBy: 'redshift-desc',
          },
        );
        assert.equal(mixedView.rules.redshiftSort.enabled, true);
        assert.deepEqual(
          mixedView.objects.map((o) => o.id),
          ['z-high', 'z-mid', 'z-nan'],
        );

        // Zero native title= attributes anywhere in ScaleRail
        assert.equal(rail.el.querySelectorAll('[title]').length, 0);
      } finally {
        rail.destroy();
        localStorage.clear();
        shortcutsStore.resetDefaults();
        restoreStoreState(prev);
        workspaceRouter.setActive(prevWs, { updateUrl: false });
      }
    });
  });
});
