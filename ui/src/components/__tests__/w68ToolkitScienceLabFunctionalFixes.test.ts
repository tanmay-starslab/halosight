import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { formatEazyEngineLabel } from '../EazySextractorToolkitModal';
import { formatPynebEngineLabel } from '../PynebToolkitModal';
import {
  buildMergerHistoryMergersCsv,
  buildMergerHistoryMpbCsv,
  sanitizeMergerHistoryFilenamePart,
} from '../MergerHistoryModal';
import { buildDiskIsmCsvExports } from '../DiskIsmModal';
import { buildMorphEnvCsv } from '../MorphEnvModal';
import { PRESET_DEFAULTS as TRANSIENT_PRESETS } from '../TransientsModal';
import type {
  AssemblyHistory,
  EnvironmentAnalysisResponse,
  MorphologyAnalysisResponse,
} from '../../api/client';

const readUi = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function extractInputTag(src: string, marker: string): string {
  const idx = src.indexOf(marker);
  assert.notEqual(idx, -1, `Could not find marker "${marker}"`);
  const start = src.lastIndexOf('<input', idx);
  const end = src.indexOf('>', idx);
  assert.ok(start !== -1 && end !== -1 && start < end, `Malformed <input> tag for "${marker}"`);
  return src.slice(start, end + 1);
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? m[1] : null;
}

describe('w68 Toolkit & Science Lab UI functional fixes', () => {
  it('EazySextractorToolkitModal renders active_engine provenance, fallback notices, and guards unloaded downloads', () => {
    assert.equal(formatEazyEngineLabel('native_rust'), 'Native Rust Core');
    assert.equal(formatEazyEngineLabel('eazy_cli'), 'EAZY CLI');
    assert.equal(formatEazyEngineLabel('sep_python'), 'SEP (Python)');

    const src = readUi('components/EazySextractorToolkitModal.ts');
    assert.match(src, /data-ezs-engine-badge/);
    assert.match(src, /data-ezs-fallback-banner/);
    assert.match(src, /engine\.active_engine/);
    assert.match(src, /engine\.fallback_reason/);
    assert.match(src, /label: 'Active Engine'/);
    assert.match(src, /if \(!this\.data\?\.exports\) return;/);
    assert.match(src, /id="ezs-dl-btn" \$\{disabledAttr\}/);
  });

  it('PynebToolkitModal renders engine_used provenance badge and fallback state', () => {
    assert.equal(formatPynebEngineLabel('native_rust'), 'Native Rust (5-Level)');
    assert.equal(formatPynebEngineLabel('external_pyneb'), 'Local PyNeb');

    const src = readUi('components/PynebToolkitModal.ts');
    assert.match(src, /data-pyneb-engine-badge/);
    assert.match(src, /d\.engine_used/);
    assert.match(src, /this\.req\.engine_mode === 'external_pyneb' && d\.engine_used !== 'external_pyneb'/);
    assert.match(src, /badge\.classList\.toggle\('is-fallback', fellBack\)/);
  });

  it('MergerHistoryModal exports separate RFC 4180 MPB and Mergers CSVs with escaping, finite guards, and sanitized filenames', () => {
    const history = {
      meta: {
        sim_name: '../TNG 100/Main',
        subhalo_id: 42,
        source_kind: 'demo',
      },
      mpb: [
        {
          snap_num: 99,
          redshift: 0.0,
          lookback_gyr: Number.NaN,
          subfind_id: 42,
          m200c_msun: 1e12,
          mstar_msun: Number.POSITIVE_INFINITY,
          mstar_insitu_msun: 4e10,
          mstar_exsitu_msun: 1e10,
          mgas_msun: 5e10,
          sfr_msun_yr: 1.5,
          ssfr_yr_inv: 3e-11,
          z_gas_zsun: 1.0,
          rhalf_star_kpc: 5.2,
          mbh_msun: 1e8,
          mdot_bh_msun_yr: 1e-3,
          eddington_ratio: 1e-4,
          chi_kin_threshold: 2e-3,
          cum_egy_therm_erg: 1e59,
          cum_egy_kin_erg: 2e58,
        },
      ],
      mergers: [
        {
          merger_id: 'M-1, "major"\nline2',
          snap_num: 50,
          redshift: 1.0,
          t_lb_gyr: 7.8,
          classification: 'Major, "wet"',
          mass_ratio: Number.NaN,
          m1_msun: 5e10,
          m2_msun: Number.NEGATIVE_INFINITY,
          progenitor_subfind_id: 77,
          gas_frac_progenitor: 0.35,
          is_wet: true,
        },
      ],
    } as unknown as AssemblyHistory;

    const mpbCsv = buildMergerHistoryMpbCsv(history);
    const mpbLines = mpbCsv.trimEnd().split('\n');
    assert.equal(mpbLines.length, 2);
    assert.ok(!mpbCsv.startsWith('#'), 'MPB CSV must not prepend # comments');
    assert.ok(!mpbCsv.includes('NaN') && !mpbCsv.includes('Infinity'));
    assert.ok(mpbLines[0].startsWith('sim_name,subhalo_id,source_kind,'));
    assert.ok(mpbLines[1].startsWith('../TNG 100/Main,42,demo,'));
    assert.equal(mpbLines[0].split(',').length, 22);
    assert.equal(mpbLines[1].split(',').length, 22);

    const mergersCsv = buildMergerHistoryMergersCsv(history);
    assert.ok(!mergersCsv.startsWith('#'), 'Mergers CSV must not prepend # comments');
    assert.ok(!mergersCsv.includes('NaN') && !mergersCsv.includes('Infinity'));
    assert.ok(mergersCsv.startsWith('sim_name,subhalo_id,source_kind,'));
    assert.ok(mergersCsv.includes('../TNG 100/Main,42,demo,'));
    assert.ok(mergersCsv.includes('"M-1, ""major""\nline2"'));
    assert.ok(mergersCsv.includes('"Major, ""wet"""'));

    assert.equal(sanitizeMergerHistoryFilenamePart('../TNG 100/Main'), 'tng_100_main');
    assert.equal(sanitizeMergerHistoryFilenamePart('///'), 'sim');

    const mhSrc = readUi('components/MergerHistoryModal.ts');
    assert.match(mhSrc, /data-mh-export-csv/);
    assert.match(mhSrc, /data-mh-export-mergers-csv/);
  });

  it('DiskIsmModal exports separate kinematics and HI/H2 CSV files via separate user-initiated buttons', () => {
    const exportsList = buildDiskIsmCsvExports(
      { snapshot_name: 'TNG50 / Subhalo 8', csv: 'eps,frac\n0.8,0.4\n' },
      { csv: 'r_kpc,sigma_hi,sigma_h2\n1.0,10.2,25.4\n' },
      'br06',
    );
    assert.equal(exportsList.length, 2);
    assert.equal(exportsList[0].kind, 'kinematics');
    assert.equal(exportsList[0].filename, 'tng50_subhalo_8_disk_kinematics.csv');
    assert.equal(exportsList[1].kind, 'hih2');
    assert.equal(exportsList[1].filename, 'tng50_subhalo_8_disk_hih2_br06.csv');
    assert.ok(!exportsList[0].content.includes('\n#\n'));
    assert.ok(!exportsList[1].content.includes('\n#\n'));

    const diskSrc = readUi('components/DiskIsmModal.ts');
    assert.match(diskSrc, /data-action="export-csv"/);
    assert.match(diskSrc, /data-action="export-hih2-csv"/);
  });

  it('MorphEnvModal exports RFC 4180 CSV with escaped strings, no # comments, and finite number guards', () => {
    const morph = {
      source_label: 'TNG50, "Spiral"\nRow2',
      metrics: {
        sersic: { sersic_n: 1.25 },
        r_half_kpc: Number.NaN,
        r_petrosian_kpc: 8.4,
        concentration_c: 3.1,
        asymmetry_a: Number.POSITIVE_INFINITY,
        smoothness_s: 0.08,
        gini: 0.52,
        m20: -1.85,
        is_merger: false,
      },
      photometry: {
        m_r_abs: -21.4,
        g_minus_r: 0.62,
        u_minus_v: 1.21,
        v_minus_j: 0.88,
        is_quiescent_uvj: false,
      },
    } as unknown as MorphologyAnalysisResponse;

    const env = {
      halo_class: 'Filament, "dense"',
      halo_eigenvalues: [0.42, Number.NaN, -0.15],
      halo_shear_qr: 0.31,
      disperse: {
        d_skel_mpc_h: 0.45,
        d_node_mpc_h: 2.1,
        d_minima_mpc_h: 4.5,
        delta_5: Number.NEGATIVE_INFINITY,
      },
    } as unknown as EnvironmentAnalysisResponse;

    const csv = buildMorphEnvCsv(morph, env);
    assert.ok(csv.startsWith('metric,value,unit\n'));
    assert.ok(!csv.includes('# '), 'MorphEnv CSV must not include # comment lines');
    assert.ok(!csv.includes('NaN') && !csv.includes('Infinity'));
    assert.ok(csv.includes('source_label,"TNG50, ""Spiral""\nRow2",label'));
    assert.ok(csv.includes('tweb_class,"Filament, ""dense""",class'));
    assert.ok(csv.includes('r_half_kpc,,kpc'));
    assert.ok(csv.includes('delta_5,,overdensity'));
  });

  it('TransientsModal slider bounds cover all PRESET_DEFAULTS (including kilonova and TDE) without clamping', () => {
    const src = readUi('components/TransientsModal.ts');
    const sliderMap: Array<{ slider: string; key: 'z' | 'mEj' | 'mNi' | 'e51' }> = [
      { slider: 'z', key: 'z' },
      { slider: 'mej', key: 'mEj' },
      { slider: 'mni', key: 'mNi' },
      { slider: 'e51', key: 'e51' },
    ];

    for (const { slider, key } of sliderMap) {
      const tag = extractInputTag(src, `data-slider="${slider}"`);
      const min = Number(attr(tag, 'min'));
      const max = Number(attr(tag, 'max'));
      const step = Number(attr(tag, 'step'));
      assert.ok(Number.isFinite(min) && Number.isFinite(max) && Number.isFinite(step));

      for (const [presetName, preset] of Object.entries(TRANSIENT_PRESETS)) {
        const val = preset[key];
        assert.ok(
          val >= min - 1e-12 && val <= max + 1e-12,
          `Transients ${presetName}.${key}=${val} out of slider [${min}, ${max}]`,
        );
        const k = (val - min) / step;
        assert.ok(
          Math.abs(k - Math.round(k)) < 1e-9,
          `Transients ${presetName}.${key}=${val} misaligned with min=${min}, step=${step} (k=${k})`,
        );
      }
    }

    assert.doesNotMatch(src, /setSlider\('mej', Math\.max\(/);
    assert.doesNotMatch(src, /setSlider\('mni', Math\.max\(/);
    assert.doesNotMatch(src, /setSlider\('e51', Math\.max\(/);
  });

  it('SkirtToolkitModal guards download-code and copy-code against null data', () => {
    const src = readUi('components/SkirtToolkitModal.ts');
    assert.match(src, /action === 'copy-code' && this\.data/);
    assert.match(src, /action === 'download-code' && this\.data/);
  });
});
