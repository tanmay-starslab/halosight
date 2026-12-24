/**
 * Line picker of the Spectra pane: the popover on its own, then mounted in the real pane
 * (happy-dom). Covers what the user can do: pick 1 to N lines, search, presets, favorites,
 * keyboard, and a selection that survives object, scale and reload changes.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LinePicker } from '../LinePicker';
import { SpectraPane } from '../SpectraPane';
import { CATALOG_OBJECTS, SPECTRA_LINE_CATALOG } from '../../data/catalog';
import {
  LINE_FAVORITES_STORAGE_KEY,
  LINE_SELECTION_STORAGE_KEY,
  buildPickerLines,
  canonicalLineId,
  gridCanvasHeight,
} from '../../lib/lineSelection';
import { StudioStore, store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import type { IonSpectrum } from '../../types';

const ENGINE_IDS = [
  'HI_1216', 'OI', 'MgII_2796', 'FeII', 'SiII_1260', 'CII_1335', 'SiIII_1206', 'CIII_977',
  'SiIV_1394', 'CIV_1548', 'NV_1239', 'OVI_1032', 'NeVIII_770', 'OVII_21.6', 'OVIII_18.97', 'FeXVII_15.01',
];

function spectrum(ionId: string): IonSpectrum {
  const meta = SPECTRA_LINE_CATALOG.find((t) => t.id === canonicalLineId(ionId, SPECTRA_LINE_CATALOG))!;
  const flat = new Float32Array([1, 1, 1]);
  return {
    ionId,
    label: meta.label,
    band: meta.band,
    wavelengthA: meta.wavelengthA,
    velocity: new Float32Array([-100, 0, 100]),
    intrinsic: flat,
    noisy: flat,
    voigtFit: flat,
    logNTotal: 14,
    ewMilliA: 50,
    components: [],
  };
}
const ENGINE = ENGINE_IDS.map(spectrum);

function key(target: Element, k: string): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
}

function box(root: ParentNode, id: string): HTMLInputElement {
  const el = root.querySelector<HTMLInputElement>(`input[data-lp-line="${id}"]`);
  assert.ok(el, `row ${id} must render`);
  return el;
}

describe('LinePicker popover', () => {
  it('lists every line grouped by element, with wavelength, f and a star, and no native title', async () => {
    await withDom(({ document }) => {
      const picker = new LinePicker({ onChange: () => {} });
      document.body.appendChild(picker.el);
      picker.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0);
      assert.equal(picker.el.querySelectorAll('input[data-lp-line]').length, 18);
      assert.deepEqual(
        Array.from(picker.el.querySelectorAll('.line-picker-group-head')).map((h) => h.textContent),
        ['Hydrogen', 'Carbon', 'Nitrogen', 'Oxygen', 'Neon', 'Magnesium', 'Silicon', 'Iron'],
      );
      const row = picker.el.querySelector('[data-lp-row="OVI_1032"]')!;
      assert.match(row.textContent ?? '', /O VI 1032\s+1031\.93 Å\s+f0\.133/);
      assert.equal(row.querySelector('[data-lp-star]')?.getAttribute('data-tooltip'), 'Favorite');
      assert.equal(picker.el.querySelectorAll('[title]').length, 0);
      assert.equal(picker.el.querySelector('[data-lp="status"]')?.textContent, 'All 16 shown');
      // Lines the data lacks are listed, tagged and cannot be picked.
      const mgx = picker.el.querySelector('[data-lp-row="MgX_610"]')!;
      assert.equal(box(picker.el, 'MgX_610').disabled, true);
      assert.match(mgx.textContent ?? '', /not in this data/);
      picker.destroy();
    });
  });

  it('emits the picked ids in list order and null when nothing is left', async () => {
    await withDom(({ document }) => {
      const seen: Array<string[] | null> = [];
      const picker = new LinePicker({ onChange: (ids) => seen.push(ids) });
      document.body.appendChild(picker.el);
      picker.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0);
      box(picker.el, 'OVI_1032').click();
      box(picker.el, 'HI_1216').click();
      assert.deepEqual(seen, [['OVI_1032'], ['HI_1216', 'OVI_1032']]);
      assert.equal(picker.el.querySelector('[data-lp="status"]')?.textContent, '2 of 16 shown');
      assert.equal(box(picker.el, 'HI_1216').checked, true);
      box(picker.el, 'OVI_1032').click();
      box(picker.el, 'HI_1216').click();
      assert.equal(seen.at(-1), null);
      box(picker.el, 'CIV_1548').click();
      picker.el.querySelector<HTMLButtonElement>('[data-lp="clear"]')!.click();
      assert.equal(seen.at(-1), null);
      assert.equal(box(picker.el, 'CIV_1548').checked, false);
      picker.destroy();
    });
  });

  it('filters rows by the search box and regroups by band', async () => {
    await withDom(({ document, window }) => {
      const picker = new LinePicker({ onChange: () => {} });
      document.body.appendChild(picker.el);
      picker.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0);
      const search = picker.el.querySelector<HTMLInputElement>('[data-lp="search"]')!;
      search.value = 'oxygen';
      search.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
      assert.deepEqual(
        Array.from(picker.el.querySelectorAll<HTMLInputElement>('input[data-lp-line]')).map((b) => b.dataset.lpLine),
        ['OI_1302', 'OVI_1032', 'OVII_21.6', 'OVIII_18.97'],
      );
      search.value = 'zzz';
      search.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
      assert.equal(picker.el.querySelector('.line-picker-empty')?.textContent, 'No line matches');
      search.value = '';
      search.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
      picker.el.querySelector<HTMLButtonElement>('[data-lp-group="band"]')!.click();
      assert.deepEqual(
        Array.from(picker.el.querySelectorAll('.line-picker-group-head')).map((h) => h.textContent),
        ['UV', 'EUV', 'X-ray'],
      );
      picker.destroy();
    });
  });

  it('says when none of the picked lines is in this data and lets that line be unchecked', async () => {
    await withDom(({ document }) => {
      const picker = new LinePicker({ onChange: () => {} });
      document.body.appendChild(picker.el);
      picker.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0);
      picker.setSelection(['MgX_610']);
      // The wording is short on purpose: a longer one was cut off with an ellipsis in the 348 px popover.
      assert.equal(picker.el.querySelector('[data-lp="status"]')?.textContent, 'None here, all 16 shown');
      assert.equal(box(picker.el, 'MgX_610').checked, true);
      assert.equal(box(picker.el, 'MgX_610').disabled, false);
      picker.destroy();
    });
  });

  it('starts from an empty search and the full list when reopened', async () => {
    await withDom(({ document, window }) => {
      const picker = new LinePicker({ onChange: () => {} });
      document.body.appendChild(picker.el);
      picker.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0);
      const search = picker.el.querySelector<HTMLInputElement>('[data-lp="search"]')!;
      picker.open();
      search.value = 'ovi';
      search.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
      assert.equal(picker.el.querySelectorAll('[data-lp-row]').length, 3);
      picker.close();
      picker.open();
      assert.equal(search.value, '', 'typing must not append to the last search');
      assert.equal(picker.el.querySelectorAll('[data-lp-row]').length, SPECTRA_LINE_CATALOG.length);
      picker.destroy();
    });
  });

  it('applies presets from wavelength and redshift and disables the ones with no line', async () => {
    await withDom(({ document }) => {
      const seen: Array<string[] | null> = [];
      const picker = new LinePicker({ onChange: (ids) => seen.push(ids) });
      document.body.appendChild(picker.el);
      const chip = (id: string) => picker.el.querySelector<HTMLButtonElement>(`[data-lp-preset="${id}"]`)!;
      picker.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0);
      assert.equal(chip('optical').disabled, true);
      assert.equal(chip('optical').dataset.tooltip, 'No such line in this data');
      assert.equal(chip('favorites').disabled, true);
      assert.equal(chip('xray').dataset.tooltip, 'Rest wavelength below 100 Å');
      chip('xray').click();
      assert.deepEqual(seen.at(-1), ['OVII_21.6', 'OVIII_18.97', 'FeXVII_15.01']);
      assert.equal(chip('xray').getAttribute('aria-pressed'), 'true');
      assert.equal(chip('euv').getAttribute('aria-pressed'), 'false');
      // The same lines at z = 0.3: Mg II and Fe II reach the optical.
      picker.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0.3);
      assert.equal(chip('optical').disabled, false);
      assert.equal(chip('optical').dataset.tooltip, 'Lines observed from 3200 to 10000 Å at z = 0.30');
      chip('optical').click();
      assert.deepEqual(seen.at(-1), ['MgII_2796', 'FeII_2600']);
      picker.destroy();
    });
  });

  it('stores favorites under their own key and offers them as a preset', async () => {
    await withDom(({ document }) => {
      const seen: Array<string[] | null> = [];
      const picker = new LinePicker({ onChange: (ids) => seen.push(ids) });
      document.body.appendChild(picker.el);
      picker.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0);
      const star = picker.el.querySelector<HTMLButtonElement>('[data-lp-star="CIV_1548"]')!;
      star.click();
      assert.equal(star.getAttribute('aria-pressed'), 'true');
      assert.equal(localStorage.getItem(LINE_FAVORITES_STORAGE_KEY), '["CIV_1548"]');
      assert.equal(localStorage.getItem(LINE_SELECTION_STORAGE_KEY), null);
      assert.equal(seen.length, 0, 'starring a line does not change what is shown');
      picker.el.querySelector<HTMLButtonElement>('[data-lp-preset="favorites"]')!.click();
      assert.deepEqual(seen.at(-1), ['CIV_1548']);
      // A new picker (a reload) reads the stars back.
      const again = new LinePicker({ onChange: () => {} });
      again.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0);
      assert.equal(again.el.querySelector('[data-lp-star="CIV_1548"]')?.getAttribute('aria-pressed'), 'true');
      star.click();
      assert.equal(localStorage.getItem(LINE_FAVORITES_STORAGE_KEY), null);
      picker.destroy();
    });
  });

  it('is fully usable from the keyboard', async () => {
    await withDom(({ document }) => {
      const seen: Array<string[] | null> = [];
      let closed = 0;
      const picker = new LinePicker({ onChange: (ids) => seen.push(ids), onClose: () => closed++ });
      document.body.appendChild(picker.el);
      picker.setLines(buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG), 0);
      picker.open();
      const search = picker.el.querySelector<HTMLInputElement>('[data-lp="search"]')!;
      assert.ok(document.activeElement === search, 'opening focuses the search box');
      key(search, 'ArrowDown');
      assert.equal((document.activeElement as HTMLElement).dataset.lpLine, 'HI_1216');
      key(document.activeElement!, 'ArrowDown');
      assert.equal((document.activeElement as HTMLElement).dataset.lpLine, 'CII_1335');
      key(document.activeElement!, 'Enter');
      assert.deepEqual(seen.at(-1), ['CII_1335']);
      key(document.activeElement!, 'ArrowRight');
      assert.equal((document.activeElement as HTMLElement).dataset.lpStar, 'CII_1335');
      key(document.activeElement!, 'ArrowLeft');
      assert.equal((document.activeElement as HTMLElement).dataset.lpLine, 'CII_1335');
      key(document.activeElement!, 'End');
      // The last selectable line: Mg X and Ne IX are not in this data and are skipped.
      assert.equal((document.activeElement as HTMLElement).dataset.lpLine, 'FeXVII_15.01');
      key(document.activeElement!, 'Home');
      key(document.activeElement!, 'ArrowUp');
      assert.ok(document.activeElement === search, 'Arrow Up from the first line returns to the search box');
      const esc = key(search, 'Escape');
      assert.equal(esc.defaultPrevented, true);
      assert.equal(picker.isOpen(), false);
      assert.equal(picker.el.hidden, true);
      assert.equal(closed, 1);
      picker.destroy();
    });
  });

  it('shows on hover why a line cannot be picked, or its caveats', async () => {
    await withDom(({ document }) => {
      const picker = new LinePicker({ onChange: () => {} });
      document.body.appendChild(picker.el);
      const line = { ion: 'X', element: 'X', label: 'X', wavelengthA: 1, band: 'UV' as const };
      picker.setLines(
        [
          { ...line, id: 'a', availability: 'unavailable', reason: 'why not' },
          { ...line, id: 'b', availability: 'on-the-fly', note: 'a caveat' },
          { ...line, id: 'c', availability: 'on-the-fly', note: '' },
        ],
        0,
      );
      const tip = (id: string) => box(picker.el, id).closest('label')?.getAttribute('data-tooltip') ?? null;
      assert.deepEqual(['a', 'b', 'c'].map(tip), ['why not', 'a caveat', null]);
      picker.destroy();
    });
  });

  it('escapes labels and tags that come from a server', async () => {
    await withDom(({ document }) => {
      const picker = new LinePicker({ onChange: () => {} });
      document.body.appendChild(picker.el);
      picker.setLines(
        [{ id: 'XI_1', ion: 'XI', element: 'X', label: '<b>X I</b> 1', wavelengthA: 1, band: 'UV', availability: 'on-the-fly', tag: '<b>on the fly</b>' }],
        0,
      );
      assert.equal(picker.el.querySelectorAll('.line-picker-name b').length, 0);
      assert.equal(picker.el.querySelector('.line-picker-name')?.textContent, '<b>X I</b> 1');
      assert.equal(picker.el.querySelector('[data-lp-star]')?.getAttribute('aria-label'), 'Favorite <b>X I</b> 1');
      assert.equal(picker.el.querySelectorAll('.line-picker-tag b').length, 0);
      assert.equal(picker.el.querySelector('.line-picker-tag')?.textContent, '<b>on the fly</b>');
      // An on-the-fly line is selectable: the tag is the only difference in the row.
      assert.equal(box(picker.el, 'XI_1').disabled, false);
      picker.destroy();
    });
  });
});

type PaneInternals = {
  spectra: IonSpectrum[];
  canvasWrap: HTMLElement;
  canvas: HTMLCanvasElement;
  syncControls(st: unknown): void;
  getVisibleSpectra(): IonSpectrum[];
};

async function withPane(fn: (pane: SpectraPane, inner: PaneInternals, document: Document) => void | Promise<void>): Promise<void> {
  await withDom(async ({ document }) => {
    const before = { ...store.get().spectraControls };
    const beforeObject = store.get().activeObject;
    const pane = new SpectraPane({ deferInitialCast: true });
    document.body.appendChild(pane.el);
    const inner = pane as unknown as PaneInternals;
    inner.spectra = ENGINE;
    inner.syncControls(store.get());
    try {
      await fn(pane, inner, document);
    } finally {
      pane.destroy();
      store.selectObject(beforeObject);
      store.updateSpectraControls({ ...before, selectedLineIds: null });
    }
  });
}

const shown = (inner: PaneInternals) => inner.getVisibleSpectra().map((s) => s.ionId);

describe('SpectraPane line selection', () => {
  it('has a Lines button beside the band filter that opens the picker', async () => {
    await withPane((pane, _inner, document) => {
      const btn = pane.el.querySelector<HTMLButtonElement>('[data-slot="line-picker-btn"]')!;
      assert.ok(btn, 'Lines button must render');
      assert.equal(btn.textContent, 'Lines');
      assert.equal(btn.dataset.tooltip, 'Choose which lines are shown');
      assert.equal(btn.hasAttribute('title'), false);
      const anchor = btn.parentElement!;
      assert.equal(anchor.previousElementSibling?.getAttribute('data-slot'), 'band-filter-group');
      const picker = pane.el.querySelector<HTMLElement>('.line-picker')!;
      assert.equal(picker.hidden, true);
      btn.click();
      assert.equal(picker.hidden, false);
      assert.equal(btn.getAttribute('aria-expanded'), 'true');
      assert.equal(picker.querySelectorAll('input[data-lp-line]:not(:disabled)').length, 16);
      // A click elsewhere closes it; a click inside does not.
      picker.click();
      assert.equal(picker.hidden, false);
      document.body.click();
      assert.equal(picker.hidden, true);
      assert.equal(btn.getAttribute('aria-expanded'), 'false');
    });
  });

  it('draws only the picked lines, from 1 to N, and says so on the button', async () => {
    await withPane((pane, inner) => {
      assert.equal(shown(inner).length, 16);
      const btn = pane.el.querySelector<HTMLButtonElement>('[data-slot="line-picker-btn"]')!;
      btn.click();
      box(pane.el, 'OVI_1032').click();
      assert.deepEqual(shown(inner), ['OVI_1032']);
      assert.equal(btn.textContent, '1 line');
      box(pane.el, 'HI_1216').click();
      box(pane.el, 'FeII_2600').click();
      assert.deepEqual(shown(inner), ['HI_1216', 'FeII', 'OVI_1032']);
      assert.equal(btn.textContent, '3 lines');
      assert.deepEqual(store.get().spectraControls.selectedLineIds, ['HI_1216', 'FeII_2600', 'OVI_1032']);
      assert.equal(pane.el.querySelector('[data-slot="all-band-btn"]')?.textContent, 'All 3');
      pane.el.querySelector<HTMLButtonElement>('[data-lp="clear"]')!.click();
      assert.equal(shown(inner).length, 16);
      assert.equal(btn.textContent, 'Lines');
      assert.equal(store.get().spectraControls.selectedLineIds, null);
    });
  });

  it('applies the band filter after the selection and never leaves the pane blank', async () => {
    await withPane((pane, inner) => {
      // Without a selection the band buttons are not gated by it, even for a band this data lacks.
      inner.spectra = ENGINE.filter((s) => s.band !== 'EUV');
      inner.syncControls(store.get());
      assert.equal(pane.el.querySelector<HTMLButtonElement>('[data-band="EUV"]')!.disabled, false);
      inner.spectra = ENGINE;
      store.updateSpectraControls({ selectedLineIds: ['OVI_1032', 'OVII_21.6'] });
      assert.deepEqual(shown(inner), ['OVI_1032', 'OVII_21.6']);
      store.updateSpectraControls({ bandFilter: 'X-ray' });
      assert.deepEqual(shown(inner), ['OVII_21.6']);
      // With only an X-ray line picked, the UV band button is off and says why.
      store.updateSpectraControls({ selectedLineIds: ['OVII_21.6'] });
      const uv = pane.el.querySelector<HTMLButtonElement>('[data-band="UV"]')!;
      assert.equal(uv.disabled, true);
      assert.equal(uv.getAttribute('data-tip-title'), 'None of the picked lines is UV');
      // Dropping the last X-ray line while the X-ray band is active falls back to all bands.
      pane.el.querySelector<HTMLButtonElement>('[data-slot="line-picker-btn"]')!.click();
      box(pane.el, 'OVI_1032').click();
      assert.equal(store.get().spectraControls.bandFilter, 'X-ray');
      assert.deepEqual(shown(inner), ['OVII_21.6']);
      assert.equal(uv.disabled, false);
      box(pane.el, 'OVII_21.6').click();
      assert.equal(store.get().spectraControls.bandFilter, 'ALL');
      assert.deepEqual(shown(inner), ['OVI_1032']);
    });
  });

  it('falls back to all bands when new data lacks the picked line of the active band', async () => {
    await withPane((pane, inner) => {
      store.updateSpectraControls({ selectedLineIds: ['OVI_1032', 'FeXVII_15.01'], bandFilter: 'X-ray' });
      assert.deepEqual(shown(inner), ['FeXVII_15.01']);
      // The next object has no Fe XVII: O VI is still picked, and the X-ray band would be empty.
      inner.spectra = ENGINE.filter((s) => s.ionId !== 'FeXVII_15.01');
      inner.syncControls(store.get());
      assert.deepEqual(shown(inner), ['OVI_1032']);
      assert.equal(pane.el.querySelector('[data-band="ALL"]')?.classList.contains('active'), true);
      assert.equal(pane.el.querySelector('[data-band="X-ray"]')?.classList.contains('active'), false);
      // Back on data that has it, the stored band applies again.
      inner.spectra = ENGINE;
      inner.syncControls(store.get());
      assert.deepEqual(shown(inner), ['FeXVII_15.01']);
      assert.equal(pane.el.querySelector('[data-band="X-ray"]')?.classList.contains('active'), true);
    });
  });

  it('keeps the selection across object and scale changes and a reload', async () => {
    await withPane((_pane, inner) => {
      store.updateSpectraControls({ selectedLineIds: ['OVI_1032', 'FeXVII_15.01'] });
      assert.equal(localStorage.getItem(LINE_SELECTION_STORAGE_KEY), '["OVI_1032","FeXVII_15.01"]');
      const cur = store.get().activeObject;
      const otherScale = CATALOG_OBJECTS.find((o) => o.scale !== cur.scale);
      const otherObject = CATALOG_OBJECTS.find((o) => o.scale === cur.scale && o.id !== cur.id);
      assert.ok(otherScale && otherObject, 'the seed catalog has other objects and scales');
      store.selectObject(otherObject);
      assert.deepEqual(store.get().spectraControls.selectedLineIds, ['OVI_1032', 'FeXVII_15.01']);
      store.selectObject(otherScale);
      assert.deepEqual(store.get().spectraControls.selectedLineIds, ['OVI_1032', 'FeXVII_15.01']);
      // The new object has the 12 library ions only: O VI is drawn, Fe XVII is kept for later.
      inner.spectra = ENGINE.filter((s) => s.ionId !== 'FeXVII_15.01');
      inner.syncControls(store.get());
      assert.deepEqual(shown(inner), ['OVI_1032']);
      assert.deepEqual(store.get().spectraControls.selectedLineIds, ['OVI_1032', 'FeXVII_15.01']);
      // A reload builds a new store, which reads the selection back from its own key.
      assert.deepEqual(new StudioStore().get().spectraControls.selectedLineIds, ['OVI_1032', 'FeXVII_15.01']);
      store.updateSpectraControls({ selectedLineIds: null });
      assert.equal(localStorage.getItem(LINE_SELECTION_STORAGE_KEY), null);
      assert.equal(new StudioStore().get().spectraControls.selectedLineIds, null);
    });
  });

  it('undoes a selection change with the view history', async () => {
    await withPane((pane, inner) => {
      pane.el.querySelector<HTMLButtonElement>('[data-slot="line-picker-btn"]')!.click();
      box(pane.el, 'OVI_1032').click();
      box(pane.el, 'CIV_1548').click();
      assert.deepEqual(shown(inner), ['CIV_1548', 'OVI_1032']);
      assert.equal(pane.undoView(), true);
      assert.deepEqual(shown(inner), ['OVI_1032']);
      assert.equal(pane.undoView(), true);
      assert.equal(shown(inner).length, 16);
      assert.equal(pane.redoView(), true);
      assert.deepEqual(store.get().spectraControls.selectedLineIds, ['OVI_1032']);
    });
  });

  it('closes on Escape and when another popover opens, and hides outside the spectra view', async () => {
    await withPane((pane, _inner, document) => {
      const btn = pane.el.querySelector<HTMLButtonElement>('[data-slot="line-picker-btn"]')!;
      const picker = pane.el.querySelector<HTMLElement>('.line-picker')!;
      btn.click();
      key(document.body, 'Escape');
      assert.equal(picker.hidden, true);
      btn.click();
      pane.el.querySelector<HTMLButtonElement>('[data-action="toggle-controls"]')!.click();
      assert.equal(picker.hidden, true);
      btn.click();
      assert.equal(pane.el.querySelector('[data-slot="controls-popover"]')?.classList.contains('open'), false);
      pane.el.querySelector<HTMLButtonElement>('[data-view="detectability"]')!.click();
      assert.equal(picker.hidden, true);
      assert.equal(btn.parentElement!.hidden, true);
      pane.el.querySelector<HTMLButtonElement>('[data-view="spectra"]')!.click();
      assert.equal(btn.parentElement!.hidden, false);
    });
  });

  it('returns focus to the Lines button on Escape and leaves focus alone on an outside click', async () => {
    await withPane((pane, _inner, document) => {
      const btn = pane.el.querySelector<HTMLButtonElement>('[data-slot="line-picker-btn"]')!;
      const picker = pane.el.querySelector<HTMLElement>('.line-picker')!;
      const search = picker.querySelector<HTMLInputElement>('[data-lp="search"]')!;
      btn.click();
      assert.ok(document.activeElement === search, 'opening puts focus in the search box');
      key(search, 'Escape');
      assert.equal(picker.hidden, true);
      assert.ok(document.activeElement === btn, 'Escape returns focus to the button');
      // Focus that already left the picker is not pulled back when a click elsewhere closes it.
      btn.click();
      const other = pane.el.querySelector<HTMLButtonElement>('[data-action="toggle-controls"]')!;
      other.focus();
      document.body.click();
      assert.equal(picker.hidden, true);
      assert.ok(document.activeElement === other, 'focus stays where the user put it');
    });
  });

  it('leaves the Detectability view on every line', async () => {
    await withPane((pane, inner) => {
      store.updateSpectraControls({ selectedLineIds: ['OVI_1032'] });
      assert.deepEqual(shown(inner), ['OVI_1032']);
      pane.el.querySelector<HTMLButtonElement>('[data-view="detectability"]')!.click();
      assert.equal(shown(inner).length, 16, 'the selection filters the Spectra view only');
      pane.el.querySelector<HTMLButtonElement>('[data-view="spectra"]')!.click();
      assert.deepEqual(shown(inner), ['OVI_1032']);
    });
  });

  it('scrolls the grid above 16 panels and fits it again in stack layout', async () => {
    await withPane((pane, inner) => {
      Object.defineProperty(inner.canvasWrap, 'clientWidth', { configurable: true, value: 900 });
      Object.defineProperty(inner.canvasWrap, 'clientHeight', { configurable: true, value: 518 });
      pane.resize();
      assert.equal(inner.canvasWrap.classList.contains('is-grid-scroll'), false);
      assert.equal(inner.canvas.style.height, '');
      // 20 panels: lane U2 can deliver this; here four copies stand in for on-the-fly lines.
      inner.spectra = [...ENGINE, ...['a', 'b', 'c', 'd'].map((s) => ({ ...ENGINE[11], ionId: `OVI_1032${s}` }))];
      pane.resize();
      assert.equal(inner.canvasWrap.classList.contains('is-grid-scroll'), true);
      assert.equal(inner.canvas.style.height, `${gridCanvasHeight(20, 900, 518)}px`);
      assert.equal(inner.canvas.style.height, '638px');
      // The wheel scrolls a scrolling grid; with Ctrl it zooms the velocity axis as before.
      inner.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 638, width: 900, height: 638, x: 0, y: 0, toJSON: () => ({}) });
      const wheel = (ctrlKey: boolean): boolean => {
        const ev = new Event('wheel', { bubbles: true, cancelable: true });
        Object.assign(ev, { clientX: 300, clientY: 100, deltaY: -100, ctrlKey, metaKey: false });
        inner.canvas.dispatchEvent(ev);
        return ev.defaultPrevented;
      };
      assert.equal(wheel(false), false, 'plain wheel is left to scroll the grid');
      assert.equal(wheel(true), true, 'Ctrl plus wheel zooms');
      pane.setSpectraLayout('stack');
      assert.equal(inner.canvasWrap.classList.contains('is-grid-scroll'), false);
      assert.equal(inner.canvas.style.height, '');
      pane.setSpectraLayout('grid');
      assert.equal(inner.canvasWrap.classList.contains('is-grid-scroll'), true);
      // Picking three of them fits the pane again.
      store.updateSpectraControls({ selectedLineIds: ['OVI_1032', 'HI_1216', 'CIV_1548'] });
      pane.resize();
      assert.equal(inner.canvasWrap.classList.contains('is-grid-scroll'), false);
      assert.equal(wheel(false), true, 'a grid that fits zooms on a plain wheel, as before');
    });
  });
});
