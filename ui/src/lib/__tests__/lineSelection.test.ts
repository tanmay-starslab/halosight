import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ENGINE_ONLY_LINES, IONS_16, SPECTRA_LINE_CATALOG } from '../../data/catalog';
import {
  GRID_FIT_MAX_PANELS,
  LIBRARY_ION_KEYS,
  LINE_FAVORITES_STORAGE_KEY,
  LINE_SELECTION_STORAGE_KEY,
  MAX_STORED_LINE_IDS,
  buildPickerLines,
  canonicalLineId,
  effectiveBandFilter,
  filterBySelection,
  gridCanvasHeight,
  gridColumns,
  groupLines,
  loadLineFavorites,
  loadLineSelection,
  presetLineIds,
  sameLineIds,
  sanitizeLineIds,
  saveLineFavorites,
  saveLineSelection,
  searchLines,
} from '../lineSelection';
import { sanitizeSpectraControlsImport } from '../mainLifecycleGuards';
import { createDefaultSpectraSnapshot, spectraSnapshotsEqual } from '../spectraHistory';

// The 16 engine ions as the server names them: O I and Fe II arrive without a wavelength suffix.
const ENGINE_IDS = [
  'HI_1216', 'OI', 'MgII_2796', 'FeII', 'SiII_1260', 'CII_1335', 'SiIII_1206', 'CIII_977',
  'SiIV_1394', 'CIV_1548', 'NV_1239', 'OVI_1032', 'NeVIII_770', 'OVII_21.6', 'OVIII_18.97', 'FeXVII_15.01',
];

function spectrum(ionId: string) {
  const meta = SPECTRA_LINE_CATALOG.find((t) => t.id === canonicalLineId(ionId, SPECTRA_LINE_CATALOG))!;
  return { ionId, label: meta.label, band: meta.band, wavelengthA: meta.wavelengthA };
}
const ENGINE = ENGINE_IDS.map(spectrum);
const LIBRARY = ENGINE.filter((s) => LIBRARY_ION_KEYS.includes(s.ionId.split('_')[0]));

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('lineSelection: catalog and ids', () => {
  it('gives O I and Fe II catalog entries without changing the 16', () => {
    assert.equal(IONS_16.length, 16);
    assert.deepEqual(ENGINE_ONLY_LINES.map((t) => t.id), ['OI_1302', 'FeII_2600']);
    assert.equal(SPECTRA_LINE_CATALOG.length, 18);
    assert.equal(new Set(SPECTRA_LINE_CATALOG.map((t) => t.id)).size, 18);
  });

  it('maps the bare engine names to catalog ids and leaves full ids alone', () => {
    assert.equal(canonicalLineId('OI', SPECTRA_LINE_CATALOG), 'OI_1302');
    assert.equal(canonicalLineId('FeII', SPECTRA_LINE_CATALOG), 'FeII_2600');
    assert.equal(canonicalLineId('OVI_1032', SPECTRA_LINE_CATALOG), 'OVI_1032');
    assert.equal(canonicalLineId('OVI_1037', SPECTRA_LINE_CATALOG), 'OVI_1037');
    assert.equal(canonicalLineId('XeII', SPECTRA_LINE_CATALOG), 'XeII');
  });

  it('accepts only safe, unique ids and caps the list', () => {
    assert.deepEqual(sanitizeLineIds(['OVI_1032', 'OVI_1032', 'OVII_21.6', 7, '<img>', '__proto__', '', 'a b']), [
      'OVI_1032',
      'OVII_21.6',
    ]);
    assert.equal(sanitizeLineIds([]), null);
    assert.equal(sanitizeLineIds('OVI_1032'), null);
    assert.equal(sanitizeLineIds({ length: 1, 0: 'OVI_1032' }), null);
    assert.equal(sanitizeLineIds([null, {}, '<x>']), null);
    const many = Array.from({ length: MAX_STORED_LINE_IDS + 50 }, (_, i) => `L${i}`);
    assert.equal(sanitizeLineIds(many)?.length, MAX_STORED_LINE_IDS);
  });

  it('compares selections with null and undefined as the same "show all"', () => {
    assert.equal(sameLineIds(null, undefined), true);
    assert.equal(sameLineIds(['a'], ['a']), true);
    assert.equal(sameLineIds(['a'], null), false);
    assert.equal(sameLineIds(['a', 'b'], ['b', 'a']), false);
  });
});

describe('lineSelection: picker rows, search and groups', () => {
  it('lists the lines of the data first and marks the rest as not in this data', () => {
    const rows = buildPickerLines(LIBRARY, SPECTRA_LINE_CATALOG);
    assert.equal(rows.length, 18);
    assert.equal(rows.filter((r) => r.availability === 'available').length, 12);
    assert.deepEqual(rows.slice(0, 12).map((r) => r.id), LIBRARY.map((s) => s.ionId));
    const fe = rows.find((r) => r.id === 'FeXVII_15.01')!;
    assert.equal(fe.availability, 'unavailable');
    assert.equal(fe.tag, 'not in this data');
    const ovi = rows.find((r) => r.id === 'OVI_1032')!;
    assert.deepEqual([ovi.ion, ovi.element, ovi.label, ovi.fOsc, ovi.tag], ['OVI', 'O', 'O VI 1032', 0.1325, undefined]);
  });

  it('gives the bare engine ions their catalog id and label', () => {
    const rows = buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG);
    assert.equal(rows.filter((r) => r.availability === 'available').length, 16);
    assert.equal(rows.find((r) => r.id === 'OI_1302')?.label, 'O I 1302');
    assert.equal(rows.find((r) => r.id === 'FeII_2600')?.availability, 'available');
    // Mg X and Ne IX are in the UI catalog only: no engine spectrum, so they are not selectable.
    assert.deepEqual(rows.filter((r) => r.availability === 'unavailable').map((r) => r.id), ['MgX_610', 'NeIX_13.45']);
  });

  it('searches by ion, element symbol, element name, wavelength and range', () => {
    const rows = buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG);
    const ids = (q: string) => searchLines(rows, q).map((r) => r.id).sort();
    assert.deepEqual(ids('O VI 1032'), ['OVI_1032']);
    // Matching is by prefix as you type, so "O VI" still lists O VII and O VIII.
    assert.deepEqual(ids('O VI'), ['OVI_1032', 'OVII_21.6', 'OVIII_18.97'].sort());
    assert.deepEqual(ids('ovi'), ids('O VI'));
    assert.deepEqual(ids('O'), ['OI_1302', 'OVIII_18.97', 'OVII_21.6', 'OVI_1032'].sort());
    assert.deepEqual(ids('oxygen'), ids('O'));
    assert.deepEqual(ids('Si'), ['SiIII_1206', 'SiII_1260', 'SiIV_1394'].sort());
    assert.deepEqual(ids('1032'), ['OVI_1032']);
    assert.deepEqual(ids('21.6'), ['OVII_21.6']);
    assert.deepEqual(ids('1200-1300'), ['HI_1216', 'NV_1239', 'SiIII_1206', 'SiII_1260'].sort());
    assert.deepEqual(ids('1300 to 1200'), ids('1200-1300'));
    assert.equal(ids('').length, 18);
    assert.deepEqual(ids('zzz'), []);
  });

  it('groups by element in atomic-number order and by band', () => {
    const rows = buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG);
    const byElement = groupLines(rows, 'element');
    assert.deepEqual(byElement.map((g) => g.key), ['H', 'C', 'N', 'O', 'Ne', 'Mg', 'Si', 'Fe']);
    assert.equal(byElement[3].label, 'Oxygen');
    assert.deepEqual(byElement[3].lines.map((l) => l.id), ['OI_1302', 'OVI_1032', 'OVII_21.6', 'OVIII_18.97']);
    const byBand = groupLines(rows, 'band');
    assert.deepEqual(byBand.map((g) => g.key), ['UV', 'EUV', 'X-ray']);
    assert.deepEqual(byBand[2].lines.map((l) => l.id), ['NeIX_13.45', 'FeXVII_15.01', 'OVIII_18.97', 'OVII_21.6']);
    assert.equal(byBand.reduce((n, g) => n + g.lines.length, 0), 18);
  });
});

describe('lineSelection: presets follow wavelength and redshift', () => {
  const rows = buildPickerLines(ENGINE, SPECTRA_LINE_CATALOG);

  it('computes COS FUV, COS NUV and optical from the observed wavelength', () => {
    assert.deepEqual(presetLineIds('cos-fuv', rows, 0), [
      'HI_1216', 'OI_1302', 'SiII_1260', 'CII_1335', 'SiIII_1206', 'SiIV_1394', 'CIV_1548', 'NV_1239',
    ]);
    // At z = 0.2 O VI 1032 moves into the FUV window (1238 Å) and C IV leaves it (1858 Å).
    const fuv = presetLineIds('cos-fuv', rows, 0.2);
    assert.equal(fuv.includes('OVI_1032'), true);
    assert.equal(fuv.includes('CIV_1548'), false);
    assert.deepEqual(presetLineIds('cos-nuv', rows, 0), ['MgII_2796', 'FeII_2600']);
    assert.deepEqual(presetLineIds('optical', rows, 0), []);
    assert.deepEqual(presetLineIds('optical', rows, 0.3), ['MgII_2796', 'FeII_2600']);
  });

  it('computes EUV and X-ray from the rest wavelength and never offers a line this data lacks', () => {
    assert.deepEqual(presetLineIds('euv', rows, 0), ['NeVIII_770']);
    assert.deepEqual(presetLineIds('xray', rows, 2), ['OVII_21.6', 'OVIII_18.97', 'FeXVII_15.01']);
    assert.deepEqual(presetLineIds('xray', buildPickerLines(LIBRARY, SPECTRA_LINE_CATALOG), 0), ['OVII_21.6']);
  });

  it('offers the 12 library ions and the starred lines', () => {
    assert.equal(presetLineIds('library', rows, 0).length, 12);
    assert.deepEqual(presetLineIds('favorites', rows, 0, ['OVI_1032', 'MgX_610', 'nope']), ['OVI_1032']);
    assert.deepEqual(presetLineIds('favorites', rows, 0), []);
  });
});

describe('lineSelection: which panels are drawn', () => {
  it('shows everything without a selection', () => {
    assert.equal(filterBySelection(ENGINE, null, SPECTRA_LINE_CATALOG), ENGINE);
    assert.equal(filterBySelection(ENGINE, undefined, SPECTRA_LINE_CATALOG), ENGINE);
    assert.equal(filterBySelection(ENGINE, [], SPECTRA_LINE_CATALOG), ENGINE);
  });

  it('shows only the picked lines, in the order of the data, from 1 to N', () => {
    const pick = (ids: string[]) => filterBySelection(ENGINE, ids, SPECTRA_LINE_CATALOG).map((s) => s.ionId);
    assert.deepEqual(pick(['OVI_1032']), ['OVI_1032']);
    assert.deepEqual(pick(['OVI_1032', 'HI_1216', 'CIV_1548']), ['HI_1216', 'CIV_1548', 'OVI_1032']);
    // The bare engine names are matched through their catalog id.
    assert.deepEqual(pick(['FeII_2600', 'OI_1302']), ['OI', 'FeII']);
  });

  it('keeps a selection across data sets and is never blank', () => {
    const picked = ['OVI_1032', 'FeXVII_15.01'];
    // The library has O VI but not Fe XVII: one panel, and the stored ids are untouched.
    assert.deepEqual(filterBySelection(LIBRARY, picked, SPECTRA_LINE_CATALOG).map((s) => s.ionId), ['OVI_1032']);
    assert.deepEqual(picked, ['OVI_1032', 'FeXVII_15.01']);
    // Nothing picked exists here: every line is shown instead of an empty pane.
    assert.equal(filterBySelection(LIBRARY, ['FeXVII_15.01'], SPECTRA_LINE_CATALOG).length, 12);
    assert.deepEqual(filterBySelection([], picked, SPECTRA_LINE_CATALOG), []);
  });
});

describe('lineSelection: band filter with a selection', () => {
  const picked = [{ band: 'UV' }, { band: 'X-ray' }];
  it('keeps a band that holds a picked line and falls back to all bands otherwise', () => {
    assert.equal(effectiveBandFilter('X-ray', picked, true), 'X-ray');
    assert.equal(effectiveBandFilter('EUV', picked, true), 'ALL');
    assert.equal(effectiveBandFilter('ALL', picked, true), 'ALL');
    // Without a selection the band filter is untouched, even for a band the data lacks.
    assert.equal(effectiveBandFilter('EUV', picked, false), 'EUV');
  });
});

describe('lineSelection: persistence under its own storage keys', () => {
  it('round-trips the selection and removes the key for "show all"', () => {
    const storage = memoryStorage();
    assert.equal(loadLineSelection(storage), null);
    saveLineSelection(['OVI_1032', 'CIV_1548'], storage);
    assert.equal(storage.data.get(LINE_SELECTION_STORAGE_KEY), '["OVI_1032","CIV_1548"]');
    assert.deepEqual(loadLineSelection(storage), ['OVI_1032', 'CIV_1548']);
    saveLineSelection(null, storage);
    assert.equal(storage.data.has(LINE_SELECTION_STORAGE_KEY), false);
  });

  it('keeps favorites apart from the selection', () => {
    const storage = memoryStorage();
    saveLineFavorites(['HI_1216'], storage);
    assert.deepEqual(loadLineFavorites(storage), ['HI_1216']);
    assert.equal(loadLineSelection(storage), null);
    assert.notEqual(LINE_FAVORITES_STORAGE_KEY, LINE_SELECTION_STORAGE_KEY);
  });

  it('survives corrupt, hostile and unavailable storage', () => {
    assert.equal(loadLineSelection(memoryStorage({ [LINE_SELECTION_STORAGE_KEY]: '{not json' })), null);
    assert.equal(loadLineSelection(memoryStorage({ [LINE_SELECTION_STORAGE_KEY]: '{"a":1}' })), null);
    assert.deepEqual(
      loadLineSelection(memoryStorage({ [LINE_SELECTION_STORAGE_KEY]: '["OVI_1032","<script>",3]' })),
      ['OVI_1032'],
    );
    assert.deepEqual(loadLineFavorites(memoryStorage({ [LINE_FAVORITES_STORAGE_KEY]: 'null' })), []);
    assert.equal(loadLineSelection(null), null);
    const throwing = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    assert.equal(loadLineSelection(throwing), null);
    assert.doesNotThrow(() => saveLineSelection(['OVI_1032'], throwing));
  });
});

describe('lineSelection: session import and view history', () => {
  it('sanitizes an imported selection', () => {
    assert.deepEqual(sanitizeSpectraControlsImport({ selectedLineIds: ['OVI_1032', '<b>', 5] }), {
      selectedLineIds: ['OVI_1032'],
    });
    assert.deepEqual(sanitizeSpectraControlsImport({ selectedLineIds: 'OVI_1032' }), { selectedLineIds: null });
    assert.deepEqual(sanitizeSpectraControlsImport({ snr: 30 }), { snr: 30 });
  });

  it('treats a changed selection as a new history entry', () => {
    const none = createDefaultSpectraSnapshot(600);
    const some = createDefaultSpectraSnapshot(600, { selectedLineIds: ['OVI_1032'] });
    const other = createDefaultSpectraSnapshot(600, { selectedLineIds: ['CIV_1548'] });
    assert.equal('selectedLineIds' in none, false);
    assert.deepEqual(some.selectedLineIds, ['OVI_1032']);
    assert.equal(spectraSnapshotsEqual(none, some), false);
    assert.equal(spectraSnapshotsEqual(some, other), false);
    assert.equal(spectraSnapshotsEqual(some, createDefaultSpectraSnapshot(600, { selectedLineIds: ['OVI_1032'] })), true);
    assert.equal(spectraSnapshotsEqual(none, createDefaultSpectraSnapshot(600, { selectedLineIds: null })), true);
    // Garbage in a snapshot is dropped, not stored.
    const bad = createDefaultSpectraSnapshot(600, { selectedLineIds: ['<x>'] as string[] });
    assert.equal('selectedLineIds' in bad, false);
  });
});

describe('lineSelection: grid rule', () => {
  it('keeps the column rule of the pane: 1 up to 4 panels, 2 up to 8, then 2 to 4 by width', () => {
    assert.deepEqual([1, 4, 5, 8].map((n) => gridColumns(n, 900)), [1, 1, 2, 2]);
    assert.deepEqual([400, 500, 900].map((w) => gridColumns(12, w)), [2, 3, 4]);
    assert.equal(gridColumns(64, 1900), 4);
  });

  it('fits up to 16 panels in the pane and scrolls above that at the same row height', () => {
    assert.equal(GRID_FIT_MAX_PANELS, 16);
    for (const n of [0, 1, 2, 3, 8, 16]) assert.equal(gridCanvasHeight(n, 900, 518), 518);
    // 16 panels at 4 columns give 4 rows of (518 - 38) / 4 = 120 px; 17 to 20 panels add one such row.
    assert.equal(gridCanvasHeight(17, 900, 518), 38 + 5 * 120);
    assert.equal(gridCanvasHeight(20, 900, 518), 38 + 5 * 120);
    assert.equal(gridCanvasHeight(64, 900, 518), 38 + 16 * 120);
    // A short pane never squeezes a row below 96 px.
    assert.equal(gridCanvasHeight(17, 900, 200), 38 + 5 * 96);
    // Narrow panes keep their own column count.
    assert.equal(gridCanvasHeight(18, 400, 838), 38 + 9 * 100);
    assert.equal(gridCanvasHeight(20, 900, 0), 0);
  });
});
