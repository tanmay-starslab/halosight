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
    for (const k of ['preset', 'uvLsf', 'rUV', 'rEUV', 'rXray', 'snr', 'frame', 'uvLsf:cos_g130m_lp4']) {
      assert.equal(r[k], null, k);
    }
  });

  it('finding 10: a SALSA spectrum fixes instrument, R, S/N and the preset, and wins over other reasons', () => {
    const r = spectraControlRules(spectra({ salsaFixed: true, lsfMode: 'none', showNoise: false, hosted: true }));
    for (const k of ['preset', 'uvLsf', 'rUV', 'rEUV', 'rXray', 'snr']) assert.equal(r[k], SALSA_FIXED_REASON, k);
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
});

describe('surfaces read the rule table', () => {
  const spectraSrc = readUi('components/SpectraPane.ts');
  const fitsSrc = readUi('components/FitsWorkspace.ts');
  const inspectorSrc = readUi('components/Observatory2DInspector.ts');
  const statusSrc = readUi('components/StatusBar.ts');

  it('Spectra sends only the effective LSF to the cast and the status bar', () => {
    assert.match(spectraSrc, /controls: \{ \.\.\.st\.spectraControls, uvLsf: this\.castUvLsf\(st\) \}/);
    assert.doesNotMatch(spectraSrc, /Boolean\(\w+\.spectraControls\.uvLsf\) && settingsStore/);
    assert.match(statusSrc, /this\.spectraState\.lsfLabel/);
    assert.doesNotMatch(statusSrc, /sc\.uvLsf \? 'COS LSF'/);
  });

  it('a non-COS observatory clears the COS kernel and a COS kernel selects HST/COS', () => {
    assert.match(spectraSrc, /const uvLsf = preset\.id === 'hst-cos' \? store\.get\(\)\.spectraControls\.uvLsf : undefined;/);
    assert.match(spectraSrc, /if \(uvLsf && getObservatoryState\(\)\.presetId !== 'hst-cos'\) setObservatoryPreset\('hst-cos'\);/);
  });

  it('2D actions are guarded, not only their buttons', () => {
    assert.match(fitsSrc, /if \(nextTool === 'slit' && this\.mapRules\(\)\.pvSlit\) return;/);
    assert.match(fitsSrc, /if \(!desc \|\| this\.mapRules\(\)\.export\) \{/);
    assert.match(inspectorSrc, /if \(this\.tool === next \|\| this\.toolReason\(next\)\) return;/);
    assert.match(inspectorSrc, /if \(this\.ruleReasons\.blink && !this\.blinkCtrl\.isActive\(\)\) return false;/);
    assert.doesNotMatch(fitsSrc, /fallbackBlinkRefMap/);
    assert.match(inspectorSrc, /const map = this\.ruleReasons\.regionTools \? null : this\.opts\.getActiveMap\(\);/);
    assert.match(fitsSrc, /rules\['mode:column'\] \?\? base,/);
  });

  it('finding 15: the FITS export keeps its icon', () => {
    assert.doesNotMatch(inspectorSrc, /btn\.textContent = 'Exporting FITS\.\.\.'/);
    assert.match(inspectorSrc, /btn\.setAttribute\('aria-busy', 'true'\)/);
  });
});
