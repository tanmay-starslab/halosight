import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ANALYSIS_IONS,
  DEFAULT_FC_THRESH,
  FC_THRESH_BASE_RANGE,
  ION_OPTION_MAP,
  normalizeAnalysisIonKey,
  normalizeCloudyIonKey,
  type CloudyIonLocusSlice,
  type CloudyIonRatioBand,
} from '../analysisTypes';
import {
  boxMuller,
  clipRatioBandToRect,
  computeCoveringFractionBins,
  computeRunningIqrProfile,
  computeRunningProfile,
  deriveSightlineAzimuthDeg,
  estimateMissingIonLogN,
  extractMarchingSquaresPolylines,
  findAxisBracket,
  fionColor,
  getPhaseBounds,
  impactParamColor,
  lruPut,
  metallicityColor,
  mulberry32,
  niceTicks,
  normalizeLosProfileSamples,
  orientationToIncDeg,
  parseCloudyIonLocus,
  parseCloudyIonRatio,
  phaseColor,
  phaseName,
  quantileSorted,
  sampleAzimuthalLogNColor,
  sampleCloudyFion,
  sampleCloudyGrid,
  smoothstep,
  wilsonScoreInterval,
  wrapDeg360,
} from '../analysisStats';
import {
  buildAnalysisExportFilename,
  buildCatalogExportRows,
  formatAzimuthalPValue,
  formatCatalogRowsAsCsv,
  formatCloudyRatioMetallicityTag,
  formatCoveringFractionLatexTable,
  formatRatioGuideLabel,
  formatTickValue,
} from '../analysisExport';
import type { HostedCatalog, HostedSightlineEntry } from '../../../api/client';
import type { CosmicObject, RadialSightlinePoint } from '../../../types';

const MOCK_OBJECT: CosmicObject = {
  id: 'tng50-halo-1',
  name: 'TNG50 Halo 1',
  scale: 'CGM',
  suite: 'TNG50',
  unit: 'kpc',
  boxSize: 600,
  redshift: 0.25,
  r200c: 220,
  m200c: 1.2e12,
  massLabel: '1.2e12 Msun',
  cells: 1000,
  description: 'Mock Milky Way-like CGM halo',
} as unknown as CosmicObject;

describe('analysisTypes', () => {
  it('maintains consistent ANALYSIS_IONS, ION_OPTION_MAP, and covering-fraction defaults', () => {
    assert.equal(ANALYSIS_IONS.length, 10);
    assert.equal(ION_OPTION_MAP.size, ANALYSIS_IONS.length);
    for (const opt of ANALYSIS_IONS) {
      assert.equal(ION_OPTION_MAP.get(opt.key), opt);
      const [lo, hi] = FC_THRESH_BASE_RANGE[opt.key];
      const def = DEFAULT_FC_THRESH[opt.key];
      assert.ok(def >= lo && def <= hi, `default threshold for ${opt.key} within base range`);
    }
  });

  it('normalizes analysis ion keys across labels, wavelengths, and Ly-alpha aliases', () => {
    assert.equal(normalizeAnalysisIonKey('HI'), 'HI');
    assert.equal(normalizeAnalysisIonKey('Lyα'), 'HI');
    assert.equal(normalizeAnalysisIonKey('lyalpha'), 'HI');
    assert.equal(normalizeAnalysisIonKey('CIV 1548'), 'CIV');
    assert.equal(normalizeAnalysisIonKey('C IV 1548 Å'), 'CIV');
    assert.equal(normalizeAnalysisIonKey('OVI_1032'), 'OVI');
    assert.equal(normalizeAnalysisIonKey('Fe XVII 15.01'), 'FeXVII');
    assert.equal(normalizeAnalysisIonKey('   '), null);
    assert.equal(normalizeAnalysisIonKey('UnknownIon'), null);
  });

  it('normalizes CLOUDY ion keys with canonical casing and fallback', () => {
    assert.equal(normalizeCloudyIonKey('OVI 1032'), 'OVI');
    assert.equal(normalizeCloudyIonKey('hi_1216'), 'HI');
    assert.equal(normalizeCloudyIonKey('mgii-2796'), 'MgII');
    assert.equal(normalizeCloudyIonKey('FeXVII 15.01'), 'FeXVII');
    assert.equal(normalizeCloudyIonKey('   '), 'OVI');
  });
});

describe('analysisStats', () => {
  it('enforces LRU capacity and promotes recently accessed keys', () => {
    const m = new Map<string, number>();
    lruPut(m, 'a', 1, 2);
    lruPut(m, 'b', 2, 2);
    lruPut(m, 'a', 10, 2);
    lruPut(m, 'c', 3, 2);
    assert.deepEqual([...m.entries()], [
      ['a', 10],
      ['c', 3],
    ]);
  });

  it('brackets ascending and descending axes accurately', () => {
    const asc = findAxisBracket([0, 1, 3, 7], 2);
    assert.deepEqual(asc, { idx: 1, frac: 0.5 });
    assert.equal(findAxisBracket([0, 1, 3], -0.1), null);
    assert.equal(findAxisBracket([0, 1, 3], 3.5), null);

    const desc = findAxisBracket([10, 6, 2], 4);
    assert.deepEqual(desc, { idx: 1, frac: 0.5 });
    assert.equal(findAxisBracket([5], 5), null);
  });

  it('bilinearly interpolates CLOUDY grids and clamps out-of-bounds queries in sampleCloudyFion', () => {
    const slice: CloudyIonLocusSlice = {
      ion: 'OVI',
      z: 0.2,
      model: 'c17-fg11',
      logNhAxis: [-5, -3],
      logTAxis: [5, 6],
      values: new Float32Array([0.0, 0.4, 0.2, 0.8]),
      nT: 2,
      nNh: 2,
      fMax: 0.8,
      ciePeakLogT: 5.5,
      piePeakLogNh: -4,
      contours05: [],
      contours25: [],
      contours50: [],
    };
    assert.ok(Math.abs(sampleCloudyGrid(slice, -4, 5.5) - 0.35) < 1e-6);
    assert.equal(sampleCloudyGrid(slice, -10, 5.5), 0);
    assert.ok(Math.abs((sampleCloudyFion(slice, -4, 5.5) ?? -1) - 0.35) < 1e-6);
    // Clamps to corner (-5, 5) -> 0.0 and (-3, 6) -> 0.8
    assert.ok(Math.abs((sampleCloudyFion(slice, -99, 1) ?? -1) - 0.0) < 1e-6);
    assert.ok(Math.abs((sampleCloudyFion(slice, 99, 99) ?? -1) - 0.8) < 1e-6);
    assert.equal(sampleCloudyFion(slice, Number.NaN, 5.5), null);
    assert.equal(sampleCloudyFion(null, -4, 5.5), null);
  });

  it('computes smoothstep and extracts closed marching-squares contours around a 2D peak', () => {
    assert.equal(smoothstep(0, 1, -0.5), 0);
    assert.equal(smoothstep(0, 1, 0.5), 0.5);
    assert.equal(smoothstep(0, 1, 1.5), 1);

    const logNh = [-6, -5, -4, -3, -2];
    const logT = [4, 5, 6, 7, 8];
    const values = new Float32Array(25);
    for (let iT = 0; iT < 5; iT++) {
      for (let iNh = 0; iNh < 5; iNh++) {
        const d2 = (logNh[iNh] + 4) ** 2 + (logT[iT] - 6) ** 2;
        values[iT * 5 + iNh] = Math.exp(-d2 / 1.2);
      }
    }
    const polys = extractMarchingSquaresPolylines(logNh, logT, values, 5, 5, 0.5);
    assert.equal(polys.length, 1);
    assert.ok(polys[0].length >= 5);
  });

  it('parses CLOUDY ion locus in both standard and transposed layouts and parses ion ratio bands', () => {
    const raw = {
      ion: 'OVI 1032',
      z: 0.3,
      model: 'c23-fg20',
      log_nh_axis: [-5, -4, -3],
      log_t_axis: [4.5, 5.5],
      grid: [
        [0.02, 0.1, 0.04],
        [0.15, 0.6, 0.2],
      ],
      f_max: 0.6,
      cie_peak_log_t: 5.5,
      pie_peak_log_nh: -4,
    };
    const parsed = parseCloudyIonLocus(raw, 'OVI', 0.0);
    assert.ok(parsed);
    assert.equal(parsed.ion, 'OVI');
    assert.equal(parsed.model, 'c23-fg20');
    assert.ok(parsed.contours25.length > 0);
    assert.ok(Math.abs(parsed.values[1 * 3 + 1] - 0.6) < 1e-6);

    // Transposed grid[i_nh][i_t]
    const transposed = parseCloudyIonLocus(
      {
        ...raw,
        grid: [
          [0.02, 0.15],
          [0.1, 0.6],
          [0.04, 0.2],
        ],
      },
      'OVI',
      0.0,
    );
    assert.ok(transposed);
    assert.ok(Math.abs(transposed.values[1 * 3 + 1] - 0.6) < 1e-6);
    assert.equal(parseCloudyIonLocus(null, 'OVI', 0), null);

    const ratio = parseCloudyIonRatio(
      {
        ion_num: 'OVI 1032',
        ion_den: 'CIV 1548',
        z: 0.25,
        cie_ratio_min: 0.8,
        cie_ratio_max: -0.2,
      },
      'OVI',
      'CIV',
      0.25,
    );
    assert.ok(ratio);
    assert.equal(ratio.cieRatioMin, -0.2);
    assert.equal(ratio.cieRatioMax, 0.8);
    assert.ok(Math.abs((ratio.cieRatioPeak ?? 0) - 0.3) < 1e-6);
    assert.equal(parseCloudyIonRatio({ ion_num: 'OVI', ion_den: 'OVI' }, 'OVI', 'OVI', 0), null);
  });

  it('clips ratio bands to a plot rectangle', () => {
    const poly = clipRatioBandToRect(12, 16, 12, 16, -1, 1);
    assert.ok(poly.length >= 4);
    for (const [x, y] of poly) {
      assert.ok(x >= 12 - 1e-6 && x <= 16 + 1e-6);
      assert.ok(y >= 12 - 1e-6 && y <= 16 + 1e-6);
      assert.ok(y - x >= -1 - 1e-6 && y - x <= 1 + 1e-6);
    }
  });

  it('computes deterministic RNG, quantiles, azimuth angles, Wilson intervals, and ticks', () => {
    const r1 = mulberry32(42);
    const r2 = mulberry32(42);
    assert.equal(r1(), r2());
    assert.ok(Number.isFinite(boxMuller(r1)));

    assert.equal(quantileSorted([10, 20, 30, 40], 0.5), 25);
    assert.equal(quantileSorted([], 0.5), 0);
    assert.equal(orientationToIncDeg('face-on'), 12);
    assert.equal(orientationToIncDeg('edge-on'), 86);
    assert.equal(orientationToIncDeg('random'), 58);
    assert.equal(wrapDeg360(-30), 330);
    assert.equal(wrapDeg360(Number.NaN), 0);

    assert.equal(deriveSightlineAzimuthDeg({ id: 's1', b_kpc: 50, azimuth_deg: 390 } as HostedSightlineEntry), 30);
    assert.equal(deriveSightlineAzimuthDeg({ id: 'rand_b031_a145_s1', b_kpc: 31 } as HostedSightlineEntry), 145);
    assert.ok(
      Math.abs(
        deriveSightlineAzimuthDeg({
          id: 'geom',
          b_kpc: 10,
          p0: [0, 10, -50],
          p1: [0, 10, 50],
        } as HostedSightlineEntry) - 90,
      ) < 1e-6,
    );

    const w0 = wilsonScoreInterval(0, 10);
    assert.equal(w0.fc, 0);
    assert.equal(w0.lo, 0);
    assert.ok(w0.hi > 0 && w0.hi < 1);
    const wFull = wilsonScoreInterval(10, 10);
    assert.equal(wFull.fc, 1);
    assert.ok(wFull.lo > 0 && wFull.lo < 1);
    assert.ok(Math.abs(wFull.hi - 1) < 1e-12);
    assert.deepEqual(wilsonScoreInterval(0, 0), { fc: 0, lo: 0, hi: 0 });

    const ticks = niceTicks(0, 100, 5);
    assert.deepEqual(ticks, [0, 20, 40, 60, 80, 100]);
  });

  it('produces valid CSS colors and phase labels across light and dark modes', () => {
    assert.match(metallicityColor(-1.0, false), /^rgb\(\d+,\d+,\d+\)$/);
    assert.match(metallicityColor(0.2, true), /^rgb\(\d+,\d+,\d+\)$/);
    assert.match(fionColor(0.25, 0.5, false), /^rgb\(\d+,\d+,\d+\)$/);
    assert.match(fionColor(null, 0.5, true), /^rgb\(\d+,\d+,\d+\)$/);
    assert.match(impactParamColor(0.5, false), /^rgb\(\d+,\d+,\d+\)$/);
    assert.match(sampleAzimuthalLogNColor(0.5, true, false), /^rgb\(\d+,\d+,\d+\)$/);
    assert.match(sampleAzimuthalLogNColor(0.5, false, true), /^rgb\(\d+,\d+,\d+\)$/);

    const pal = { phaseCold: '#111', phaseWarm: '#222', phaseHot: '#333' };
    assert.equal(phaseColor(4.0, pal), '#111');
    assert.equal(phaseColor(5.0, pal), '#222');
    assert.equal(phaseColor(6.2, pal), '#333');
    assert.match(phaseName(4.0), /Cold/);
    assert.match(phaseName(5.0), /Cool\/Warm/);
    assert.match(phaseName(6.2), /Hot/);
  });

  it('estimates missing ion column densities, normalizes LOS profiles, and bins covering fractions & running profiles', () => {
    const entry = { id: 's1', b_kpc: 40, logN: { HI: 17.5, OVII: 15.8 } } as HostedSightlineEntry;
    assert.equal(estimateMissingIonLogN(entry, 'HI', MOCK_OBJECT), 17.5);
    const estOviii = estimateMissingIonLogN(entry, 'OVIII', MOCK_OBJECT);
    assert.ok(estOviii !== null && estOviii >= 10.5);
    const estCiv = estimateMissingIonLogN(entry, 'CIV', MOCK_OBJECT);
    assert.ok(estCiv !== null && estCiv >= 10.2);

    const los = normalizeLosProfileSamples([
      { s_kpc: 100, log_nh: -3.5, log_t: 5.2, log_z: -0.5, v_los_kms: 20 },
      { s_kpc: 0, log_nh: -12.0, log_t: 11.0, log_z: 2.0, v_los_kms: -15 },
      { s_kpc: Number.NaN, log_nh: -3, log_t: 5, log_z: 0, v_los_kms: 0 },
    ]);
    assert.equal(los.length, 2);
    assert.equal(los[0].s_kpc, -50);
    assert.equal(los[1].s_kpc, 50);
    assert.equal(los[0].log_nh, -9.0);
    assert.equal(los[0].log_t, 9.0);
    assert.equal(los[0].log_z, 0.8);

    const pts: RadialSightlinePoint[] = Array.from({ length: 40 }, (_, i) => ({
      index: i,
      id: `sl-${i}`,
      bPhys: (i + 1) * 5,
      bKpc: (i + 1) * 5,
      logN: 16.0 - i * 0.08,
      nComp: 1,
      azimuthDeg: (i * 19) % 360,
      inclinationDeg: 58,
      orientation: 'random',
      isStarred: false,
      isActive: i === 0,
      isEstimated: false,
    }));
    const fc = computeCoveringFractionBins(pts, 14.2);
    assert.equal(fc.overallN, 40);
    assert.ok(fc.bins.length >= 6);
    assert.ok(fc.bins[0].fc > fc.bins[fc.bins.length - 1].fc);

    const iqr = computeRunningIqrProfile(pts);
    const prof = computeRunningProfile(pts);
    assert.equal(iqr.length, 5);
    assert.equal(prof.length, 5);
    assert.ok(prof[0].p16 <= prof[0].med && prof[0].med <= prof[0].p84);
    assert.ok(iqr[0].p25 <= iqr[0].med && iqr[0].med <= iqr[0].p75);

    assert.equal(getPhaseBounds('ISM').xMax, 4.2);
    assert.equal(getPhaseBounds('ICM').yMax, 8.6);
    assert.equal(getPhaseBounds('IGM').xMin, -7.2);
    assert.equal(getPhaseBounds('CGM').yMin, 3.4);
  });
});

describe('analysisExport', () => {
  it('formats ticks, p-values, ratio guide labels, and CLOUDY metallicity tags', () => {
    assert.equal(formatTickValue(Number.NaN), '\u2014');
    assert.equal(formatTickValue(0), '0');
    assert.equal(formatTickValue(125.4), '125');
    assert.equal(formatTickValue(12.34), '12.3');
    assert.equal(formatTickValue(1.25), '1.25');

    assert.equal(formatAzimuthalPValue(0.0002), 'p < 0.001');
    assert.equal(formatAzimuthalPValue(0.0042), 'p = 0.004');
    assert.equal(formatAzimuthalPValue(0.18), 'p = 0.18');
    assert.equal(formatAzimuthalPValue(Number.NaN), 'p = 1.00');

    assert.equal(formatRatioGuideLabel(0), '1×');
    assert.equal(formatRatioGuideLabel(1), '10×');
    assert.equal(formatRatioGuideLabel(-1), '0.1×');
    assert.equal(formatRatioGuideLabel(-3), '10⁻³×');

    const ratio: CloudyIonRatioBand = {
      ionNum: 'OVI',
      ionDen: 'HI',
      z: 0.2,
      model: 'c17-fg11',
      logZSunAssumed: Math.log10(0.3),
      cieRatioMin: null,
      cieRatioMax: null,
      cieRatioPeak: null,
      ciePeakLogT: null,
      pieRatioMin: null,
      pieRatioMax: null,
      pieRatioPeak: null,
      piePeakLogNh: null,
    };
    assert.equal(formatCloudyRatioMetallicityTag(ratio), 'Z=0.3Z☉');
    assert.equal(formatCloudyRatioMetallicityTag({ ...ratio, logZSunAssumed: 0 }), 'Z=Z☉');
    assert.equal(formatCloudyRatioMetallicityTag({ ...ratio, logZSunAssumed: -2.0 }), 'logZ=-2.0');
  });

  it('builds sanitized export filenames for all sub-modes', () => {
    assert.equal(buildAnalysisExportFilename('map', 'halo/1', 'OVI', 'HI'), 'halosight_map_halo_1_2x.png');
    assert.equal(buildAnalysisExportFilename('profiles', 'halo 1', 'OVI', 'HI'), 'halosight_radial_profiles_halo_1_2x.png');
    assert.equal(buildAnalysisExportFilename('azimuthal', 'h1', 'MgII', 'HI'), 'halosight_azimuthal_h1_MgII_2x.png');
    assert.equal(buildAnalysisExportFilename('los', 'h1', 'OVI', 'HI'), 'halosight_los_profile_h1_2x.png');
    assert.equal(buildAnalysisExportFilename('fc-ion', 'h1', 'OVI', 'CIV'), 'halosight_fc_ion_h1_OVI_vs_CIV_2x.png');
    assert.equal(buildAnalysisExportFilename('radial-phase', 'h1', 'OVI', 'HI'), 'halosight_analysis_h1_OVI_2x.png');
  });

  it('builds catalog export rows, serializes RFC-4180 CSV, and formats LaTeX covering-fraction tables', () => {
    const catalog: HostedCatalog = {
      galaxy: { redshift: 0.25, R200c_kpc: 200, sim: 'TNG50' },
      ions: ['HI', 'OVI'],
      entries: [
        {
          id: 'sl_a045',
          b_kpc: 50,
          orientation: 'edge-on',
          logN: { HI: 16.5, OVI: 14.3 },
          W_kms: { OVI: 85.2 },
          n_fit: { OVI: 2 },
          showcase: true,
        } as HostedSightlineEntry,
      ],
    } as HostedCatalog;

    const rows = buildCatalogExportRows({
      catalog,
      radialPoints: [],
      selectedIon: 'OVI',
      activeObject: MOCK_OBJECT,
      activeSid: 'sl_a045',
      activeHosted: null,
      ray: null,
      spectra: [],
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sightline_id, 'sl_a045');
    assert.equal(rows[0].b_over_r200, 0.25);
    assert.equal(rows[0].azimuth_deg, 45);
    assert.equal(rows[0].inclination_deg, 86);
    assert.equal(rows[0].is_active, 1);
    assert.equal(rows[0].logN_OVI, 14.3);
    assert.equal(rows[0].W_kms_OVI, 85.2);
    assert.equal(rows[0].n_comp_OVI, 2);

    const csv = formatCatalogRowsAsCsv([
      { name: 'Halo, "A"', value: 14.3 },
      { name: 'Halo B', value: 15.1 },
    ]);
    assert.equal(csv, 'name,value\n"Halo, ""A""",14.3\nHalo B,15.1');

    const latex = formatCoveringFractionLatexTable(
      [{ binIndex: 0, bLo: 0, bHi: 50, bMid: 25, bMedian: 24, k: 8, n: 10, fc: 0.8, lo: 0.65, hi: 0.9 }],
      'O VI',
      13.5,
    );
    assert.match(latex, /\\begin\{tabular\}\{cccc\}/);
    assert.match(latex, /0\.0--50\.0 & 8\/10 & \$0\.800\$ & \$0\.800_\{-0\.150\}\^\{\+0\.100\}\$ \\\\/);
    assert.match(latex, /\\end\{tabular\}/);
  });
});
