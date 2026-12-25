import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  BLINK_NEEDS_REFERENCE_REASON,
  COLUMN_INTENSIVE_REASON,
  COS_SEGMENT_GAP_A,
  FIELD_NEEDS_SNAPSHOT_REASON,
  FITS_MODE_REASON,
  FRAME_REST_ONLY_REASON,
  HOSTED_COS_REASON,
  LSF_GAUSSIAN_REASON,
  LIBRARY_TURB_REASON,
  LSF_OFF_REASON,
  NO_MAP_REASON,
  NOISE_OFF_REASON,
  PV_NONE_REASON,
  SALSA_FIXED_REASON,
  cosInSegmentGap,
  cosTableCovers,
  SLICE_DEPTH_REASON,
  axisPlaneLabel,
  cosGratingReason,
  effectiveMaps2DMode,
  effectiveUvLsf,
  coldPhaseWarning,
  estimatorLabel,
  LIBRARY_RAY_REASON,
  map2DFieldReason,
  maps2DControlRules,
  rayLabels,
  spectraControlRules,
  spectraLsfLabel,
  type Maps2DFacts,
  type SpectraFacts,
} from '../mapSpectraRules';
import { mapStoreFieldTo2DField } from '../fitsFieldMeta';
import { Live2DSyncController } from '../fitsWorkspaceSync';

import { withDom } from '../../test/domHarness';
import { StatusBar } from '../../components/StatusBar';
import { Observatory2DInspector, type Map2DDescriptor } from '../../components/Observatory2DInspector';

const readUi = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const realMap: Maps2DFacts = {
  hasRealMap: true,
  loadedFits: false,
  pvSource: 'snapshot',
  fieldExtensive: true,
  hasVolumeCube: true,
  hasReferenceMap: true,
};

// FUV lines of the default ion set (rest wavelengths, A).
const FUV = [1215.67, 1031.93, 1548.2, 1238.8, 1393.76, 1206.5];

const spectra = (over: Partial<SpectraFacts> = {}): SpectraFacts => ({
  lsfMode: 'instrument',
  salsaFixed: false,
  hosted: false,
  zObs: 0,
  showNoise: true,
  uvLinesRestA: FUV,
  ...over,
});

describe('2D Maps rule table (audit c4 edge-2d-spectra)', () => {
  it('a real map leaves every control on', () => {
    const r = maps2DControlRules(realMap);
    for (const k of ['export', 'regionTools', 'blink', 'pvSlit', 'mode', 'mode:column', 'sliceDepth']) {
      assert.equal(r[k], null, k);
    }
  });

  it('finding 8: no map or the procedural placeholder disables exports, region tools, PV and Blink', () => {
    const r = maps2DControlRules({ ...realMap, hasRealMap: false });
    for (const k of ['export', 'regionTools', 'blink', 'pvSlit']) assert.equal(r[k], NO_MAP_REASON, k);
  });

  it('finding 8c: Blink needs a real reference map', () => {
    assert.equal(maps2DControlRules({ ...realMap, hasReferenceMap: false }).blink, BLINK_NEEDS_REFERENCE_REASON);
  });

  it('finding 1: PV is off when the map has no velocity source, with the map reason when given', () => {
    assert.equal(maps2DControlRules({ ...realMap, pvSource: 'none' }).pvSlit, PV_NONE_REASON);
    assert.equal(maps2DControlRules({ ...realMap, pvSource: 'none', pvNoneReason: 'hosted pack' }).pvSlit, 'hosted pack');
  });

  it('finding 2: Column is not offered for intensive fields and a pinned Column falls back', () => {
    assert.equal(maps2DControlRules({ ...realMap, fieldExtensive: false })['mode:column'], COLUMN_INTENSIVE_REASON);
    assert.equal(effectiveMaps2DMode('column', false), 'density_weighted');
    assert.equal(effectiveMaps2DMode('column', true), 'column');
    assert.equal(effectiveMaps2DMode('slice', false), 'slice');
    assert.equal(effectiveMaps2DMode('max', false), 'max');
  });

  it('a loaded FITS image fixes the mode; slice depth needs a volume cube (finding 13)', () => {
    assert.equal(maps2DControlRules({ ...realMap, loadedFits: true }).mode, FITS_MODE_REASON);
    assert.equal(maps2DControlRules({ ...realMap, hasVolumeCube: false }).sliceDepth, SLICE_DEPTH_REASON);
  });

  it('finding 7: velocity fields need a loaded snapshot on hosted objects', () => {
    assert.equal(map2DFieldReason(false, false), FIELD_NEEDS_SNAPSHOT_REASON);
    assert.equal(map2DFieldReason(false, true), null);
    assert.equal(map2DFieldReason(true, false), null);
  });

  it('finding 6: 3D fields with no 2D map are never mapped to a proxy quantity', () => {
    for (const f of ['NeVIII', 'EM', 'tcool', 'Mach'] as const) assert.equal(mapStoreFieldTo2DField(f), null, f);
    assert.equal(mapStoreFieldTo2DField('OVI'), 'OVI');
    const ctrl = new Live2DSyncController('OVI');
    const res = ctrl.onStoreFieldChanged('NeVIII');
    assert.equal(res.shouldFetch, false);
    assert.equal(ctrl.getSnapshot().field, 'OVI');
    assert.equal(ctrl.getSnapshot().unsyncedStoreField, 'NeVIII');
    ctrl.onStoreFieldChanged('HI');
    assert.equal(ctrl.getSnapshot().field, 'HI');
    assert.equal(ctrl.getSnapshot().unsyncedStoreField, null);
  });

  it('finding 12: box scales use box-frame labels', () => {
    assert.equal(axisPlaneLabel('xy', 'CGM'), 'XY (Face-On)');
    assert.equal(axisPlaneLabel('xz', 'IGM'), 'XZ plane');
    assert.equal(rayLabels('IGM').impact, 'Offset from centre');
    assert.equal(rayLabels('ICM').mapTag, 'Sightline offset');
    assert.equal(rayLabels('CGM').impact, 'Impact b');
  });
});

describe('Spectra rule table (audit c4 edge-2d-spectra)', () => {
  it('the default live cast leaves every control on', () => {
    const r = spectraControlRules(spectra({ zObs: 0.1 }));
    for (const k of ['preset', 'uvLsf', 'estimator', 'rUV', 'rEUV', 'rXray', 'snr', 'bTurb', 'frame', 'uvLsf:cos_g130m_lp4']) {
      assert.equal(r[k], null, k);
    }
  });

  it('turbulence is off on a library ray until a generated line that uses it is shown', () => {
    assert.equal(spectraControlRules(spectra({ hosted: true })).bTurb, LIBRARY_TURB_REASON);
    assert.equal(spectraControlRules(spectra({ hosted: true, generatedLines: true })).bTurb, null);
  });

  it('a library ray keeps its estimator until a generated line that uses it is shown; the shown name is the one the server used', () => {
    assert.equal(spectraControlRules(spectra({ hosted: true })).estimator, LIBRARY_RAY_REASON);
    assert.equal(spectraControlRules(spectra({ hosted: true, generatedLines: true })).estimator, null);
    assert.equal(coldPhaseWarning('not applied: each GZ28 zoom varies its threshold'), 'Star-forming gas not corrected');
    assert.equal(coldPhaseWarning('sh03_eeos: cells with SFR > 0 at 1000 K'), '');
    assert.equal(coldPhaseWarning(undefined), '');
    assert.equal(estimatorLabel('kernel_integral'), 'Kernel integral');
    assert.equal(estimatorLabel('grid_cell_intersection'), 'Grid cells');
    assert.equal(estimatorLabel('nearest_cell'), 'Nearest cell');
    assert.equal(estimatorLabel('nearest_cell_fixed_step'), 'Nearest cell');
    assert.equal(estimatorLabel(undefined), '');
  });

  it('finding 10: a SALSA spectrum fixes instrument, R, S/N and the preset, and wins over other reasons', () => {
    const r = spectraControlRules(spectra({ salsaFixed: true, lsfMode: 'none', showNoise: false, hosted: true }));
    for (const k of ['preset', 'uvLsf', 'estimator', 'rUV', 'rEUV', 'rXray', 'snr']) assert.equal(r[k], SALSA_FIXED_REASON, k);
    assert.equal(spectraLsfLabel({ lsfMode: 'instrument', uvLsf: undefined, bandFilter: 'ALL', rActive: 18000, salsa: { instrument: 'COS-G130M' } }), 'COS-G130M');
  });

  it('finding 5: LSF None disables the spectrograph and R sliders; Gaussian disables only the COS kernels', () => {
    const off = spectraControlRules(spectra({ lsfMode: 'none' }));
    for (const k of ['uvLsf', 'rUV', 'rEUV', 'rXray', 'uvLsf:cos_g160m_lp4']) assert.equal(off[k], LSF_OFF_REASON, k);
    assert.equal(off.snr, null);
    const gauss = spectraControlRules(spectra({ lsfMode: 'gaussian' }));
    assert.equal(gauss.uvLsf, null);
    assert.equal(gauss.rUV, null);
    assert.equal(gauss['uvLsf:cos_g130m_lp4'], LSF_GAUSSIAN_REASON);
    assert.equal(spectraLsfLabel({ lsfMode: 'none', uvLsf: undefined, bandFilter: 'ALL', rActive: 18000 }), 'No LSF');
  });

  it('finding 3: hosted spectra never claim the COS LSF', () => {
    const f = spectra({ hosted: true });
    assert.equal(spectraControlRules(f).uvLsf, HOSTED_COS_REASON);
    assert.equal(effectiveUvLsf('cos_g130m_lp4', 'hst-cos', f), undefined);
    assert.equal(spectraLsfLabel({ lsfMode: 'instrument', uvLsf: undefined, bandFilter: 'ALL', rActive: 18000 }), 'R 18k');
  });

  it('finding 4: a COS kernel only applies with the HST/COS observatory', () => {
    assert.equal(effectiveUvLsf('cos_g130m_lp4', 'keck-hires', spectra()), undefined);
    assert.equal(effectiveUvLsf('cos_g130m_lp4', 'hst-cos', spectra()), 'cos_g130m_lp4');
    assert.equal(spectraLsfLabel({ lsfMode: 'instrument', uvLsf: 'cos_g160m_lp4', bandFilter: 'UV', rActive: 18000 }), 'COS G160M');
    assert.equal(spectraLsfLabel({ lsfMode: 'instrument', uvLsf: 'cos_g160m_lp4', bandFilter: 'X-ray', rActive: 2500 }), 'R 2.5k');
  });

  it('finding 11: a grating with no line in its range at z_obs is refused', () => {
    // z = 0: G130M covers O VI 1032? no (1134-1430), but H I 1216 yes; G160M covers C IV 1548.
    assert.equal(cosGratingReason('cos_g130m_lp4', 0, FUV), null);
    assert.equal(cosGratingReason('cos_g160m_lp4', 0, FUV), null);
    // z = 0.5: 1032 -> 1548 (G160M), 1216 -> 1824 (outside both); nothing lands in 1134-1430.
    assert.match(cosGratingReason('cos_g130m_lp4', 0.5, FUV) ?? '', /No line falls in COS G130M/);
    assert.equal(cosGratingReason('cos_g160m_lp4', 0.5, FUV), null);
    // No spectra yet: nothing to check, so the choice stays open.
    assert.equal(cosGratingReason('cos_g130m_lp4', 0.5, []), null);
    assert.equal(effectiveUvLsf('cos_g130m_lp4', 'hst-cos', spectra({ zObs: 0.5 })), undefined);
  });

  it('finding 9: a band with no line in the observatory window is disabled', () => {
    const r = spectraControlRules(spectra({ presetName: 'HST/COS', bandObservable: { UV: true, EUV: false, 'X-ray': false } }));
    assert.equal(r['band:UV'], null);
    assert.match(r['band:EUV'] ?? '', /No EUV line falls in the HST\/COS window at z = 0\.00/);
    assert.equal(spectraControlRules(spectra())['band:EUV'], null, 'unknown coverage keeps the band on');
  });

  it('finding 14: frame toggle needs z_obs > 0, S/N needs the noise layer', () => {
    assert.equal(spectraControlRules(spectra({ zObs: 0 })).frame, FRAME_REST_ONLY_REASON);
    assert.equal(spectraControlRules(spectra({ showNoise: false })).snr, NOISE_OFF_REASON);
  });

  it('pins COS table coverage and FUVB/FUVA detector segment gaps', () => {
    assert.deepEqual(COS_SEGMENT_GAP_A.cos_g130m_lp4, [1274, 1310]);
    assert.deepEqual(COS_SEGMENT_GAP_A.cos_g160m_lp4, [1580, 1617]);
    assert.equal(cosTableCovers('cos_g130m_lp4', 1215.67), true);
    assert.equal(cosTableCovers('cos_g130m_lp4', 1548.20), false);
    assert.equal(cosTableCovers('cos_g160m_lp4', 1031.93 * 1.5), true);
    assert.equal(cosTableCovers('cos_g160m_lp4', 1548.20 * 1.5), false);
    assert.equal(cosInSegmentGap('cos_g130m_lp4', 1302.17), true);
    assert.equal(cosInSegmentGap('cos_g130m_lp4', 1274), false);
    assert.equal(cosInSegmentGap('cos_g160m_lp4', 1600), true);
    assert.equal(cosInSegmentGap('cos_g160m_lp4', 1548.2), false);
  });

  it('guards invalid grating keys, non-finite redshifts/resolutions, and missing facts', () => {
    const badLsf = 'toString' as unknown as 'cos_g130m_lp4';
    assert.equal(cosTableCovers(badLsf, 1215.67), false);
    assert.equal(cosTableCovers('cos_g130m_lp4', Number.NaN), false);
    assert.equal(cosInSegmentGap(badLsf, 1300), false);
    assert.equal(cosInSegmentGap('cos_g130m_lp4', Number.POSITIVE_INFINITY), false);
    assert.match(cosGratingReason(badLsf, 0.1, FUV) ?? '', /Unknown COS grating/);
    assert.match(cosGratingReason('cos_g130m_lp4', Number.NaN, [Number.NaN, -12, Number.POSITIVE_INFINITY]) ?? '', /at z = 0\.00/);
    assert.equal(cosGratingReason('cos_g130m_lp4', -1, []), null);

    // Invalid/missing pvSource disables PV slit safely, whitespace pvNoneReason falls back.
    assert.equal(maps2DControlRules({ ...realMap, pvSource: undefined as unknown as 'none', pvNoneReason: '   ' }).pvSlit, PV_NONE_REASON);
    assert.equal(maps2DControlRules({ ...realMap, pvSource: 'none', pvNoneReason: '  hosted pack  ' }).pvSlit, 'hosted pack');
    assert.equal(maps2DControlRules({ ...realMap, pvSource: 'bogus' as unknown as 'none' }).pvSlit, PV_NONE_REASON);
    assert.equal(axisPlaneLabel('zz' as unknown as 'xy', 'CGM'), 'ZZ plane');

    // Non-finite or negative zObs never leaks NaN/Infinity into frame or band tooltips.
    for (const badZ of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.5]) {
      const r = spectraControlRules(spectra({ zObs: badZ, presetName: '  ', bandObservable: { UV: false } }));
      assert.equal(r.frame, FRAME_REST_ONLY_REASON);
      assert.equal(r['band:UV'], 'No UV line falls in the observatory window at z = 0.00');
    }

    // Invalid stored LSF id never slips through effectiveUvLsf or spectraLsfLabel.
    assert.equal(effectiveUvLsf(badLsf, 'hst-cos', spectra()), undefined);
    assert.equal(effectiveUvLsf('unknown' as unknown as 'cos_g130m_lp4', 'hst-cos', spectra()), undefined);
    assert.equal(spectraLsfLabel({ lsfMode: 'instrument', uvLsf: badLsf, bandFilter: 'UV', rActive: 18000 }), 'R 18k');
    assert.equal(spectraLsfLabel({ lsfMode: 'instrument', uvLsf: undefined, bandFilter: 'ALL', rActive: Number.NaN }), 'R —');
    assert.equal(spectraLsfLabel({ lsfMode: 'instrument', uvLsf: undefined, bandFilter: 'ALL', rActive: Number.POSITIVE_INFINITY }), 'R —');
    assert.equal(spectraLsfLabel({ lsfMode: 'instrument', uvLsf: undefined, bandFilter: 'ALL', rActive: -100 }), 'R —');
    assert.equal(spectraLsfLabel({ lsfMode: 'instrument', uvLsf: undefined, bandFilter: 'ALL', rActive: 18000, salsa: { instrument: '   ', resolutionR: Number.POSITIVE_INFINITY } }), 'SALSA');
  });
});

// Source-level on purpose (SpectraPane and FitsWorkspace lines only): they need a live ray cast and a loaded FITS pipeline that the happy-dom stubs do not run; real behaviour covered by the Playwright smoke job. StatusBar and Observatory2DInspector below are mounted.
describe('surfaces read the rule table', () => {
  const spectraSrc = readUi('components/SpectraPane.ts');
  const fitsSrc = readUi('components/FitsWorkspace.ts');
  const map2d = (): Map2DDescriptor => ({
    values: new Float32Array(16 * 16).fill(1),
    width: 16,
    height: 16,
    label: 'Test Map',
    unit: 'Jy/beam',
    halfExtentKpc: 10,
    redshift: 0.01,
    distanceMpc: 20,
    yUp: true,
  });
  const mountInspector = (notes: string[] = []) =>
    new Observatory2DInspector({
      scopeId: 'rules',
      isHostOpen: () => true,
      getActiveMap: map2d,
      onRedraw: () => {},
      onNotify: (m) => notes.push(m),
    });

  it('Spectra sends only the effective LSF to the cast and the status bar', async () => {
    assert.match(spectraSrc, /controls: \{ \.\.\.st\.spectraControls, uvLsf: this\.castUvLsf\(st\) \}/);
    assert.doesNotMatch(spectraSrc, /Boolean\(\w+\.spectraControls\.uvLsf\) && settingsStore/);
    await withDom(({ document }) => {
      const bar = new StatusBar();
      document.body.appendChild(bar.el);
      try {
        bar.setActiveWorkspace('spectra');
        const val = () => bar.el.querySelector('[data-slot="spectra-lsf-val"]')?.textContent;
        bar.setSpectraState({ lsfLabel: 'COS G130M LP4' });
        assert.equal(val(), 'COS G130M LP4', 'status bar shows the LSF the rule table reports');
        bar.setSpectraState({ lsfLabel: 'Gaussian R 20,000' });
        assert.equal(val(), 'Gaussian R 20,000');
        assert.ok(!(bar.el.textContent ?? '').includes('COS LSF'), 'no legacy COS LSF label');
      } finally {
        bar.destroy();
      }
    });
  });

  it('a non-COS observatory clears the COS kernel and a COS kernel selects HST/COS', () => {
    assert.match(spectraSrc, /const uvLsf = preset\.id === 'hst-cos' \? store\.get\(\)\.spectraControls\.uvLsf : undefined;/);
    assert.match(spectraSrc, /if \(uvLsf && getObservatoryState\(\)\.presetId !== 'hst-cos'\) setObservatoryPreset\('hst-cos'\);/);
  });

  it('2D actions are guarded, not only their buttons', async () => {
    assert.match(fitsSrc, /if \(nextTool === 'slit' && this\.mapRules\(\)\.pvSlit\) return;/);
    assert.match(fitsSrc, /if \(!desc \|\| this\.mapRules\(\)\.export\) \{/);
    assert.doesNotMatch(fitsSrc, /fallbackBlinkRefMap/);
    assert.match(fitsSrc, /rules\['mode:column'\] \?\? base,/);
    await withDom(() => {
      const notes: string[] = [];
      const insp = mountInspector(notes);
      try {
        const tool = (t: string) => insp.toolbarEl.querySelector<HTMLButtonElement>(`[data-obs2d-tool="${t}"]`)!;
        insp.applyControlRules({ regionTools: NO_MAP_REASON, pvSlit: PV_NONE_REASON, export: NO_MAP_REASON });
        assert.equal(tool('circle').disabled, true);
        assert.equal(tool('slit').disabled, true);
        assert.equal(tool('cursor').disabled, false);
        assert.equal(tool('slit').getAttribute('data-tip-title'), PV_NONE_REASON);
        // The method, not only the button, refuses a gated tool and the gated export.
        insp.setTool('circle');
        assert.equal(tool('cursor').getAttribute('aria-pressed'), 'true');
        assert.equal(tool('circle').getAttribute('aria-pressed'), 'false');
        void insp.exportActiveMapFits(null);
        assert.deepEqual(notes, ['No 2D map loaded']);
        // Lifting the rules re-enables the tool.
        insp.applyControlRules({});
        assert.equal(tool('circle').disabled, false);
        insp.setTool('circle');
        assert.equal(tool('circle').getAttribute('aria-pressed'), 'true');
        // A tool made unavailable while active falls back to the cursor.
        insp.applyControlRules({ regionTools: NO_MAP_REASON });
        assert.equal(tool('cursor').getAttribute('aria-pressed'), 'true');
      } finally {
        insp.destroy();
      }
    });
  });

  it('finding 15: the FITS export keeps its icon', async () => {
    await withDom(async () => {
      const realFetch = globalThis.fetch;
      let release: (r: Response) => void = () => {};
      globalThis.fetch = (() => new Promise<Response>((res) => (release = res))) as typeof fetch;
      const insp = mountInspector();
      try {
        const btn = insp.toolbarEl.querySelector<HTMLButtonElement>('[data-obs2d-export-fits]')!;
        const label = btn.textContent;
        const run = insp.exportActiveMapFits(btn);
        assert.equal(btn.getAttribute('aria-busy'), 'true');
        assert.equal(btn.disabled, true);
        assert.equal(btn.textContent, label, 'label unchanged while busy');
        assert.ok(!/Exporting/.test(btn.textContent ?? ''));
        release(new Response('', { status: 500 }));
        await run;
        assert.equal(btn.hasAttribute('aria-busy'), false);
        assert.equal(btn.disabled, false);
      } finally {
        globalThis.fetch = realFetch;
        insp.destroy();
      }
    });
  });
});
