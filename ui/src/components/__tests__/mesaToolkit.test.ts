import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { assertModalShell } from '../../test/modalShell';
import { MesaToolkitModal } from '../MesaToolkitModal';
import {
  MESA_PRESETS,
  MESA_TRACK_CSV_COLUMNS,
  buildMesaPopoutUrl,
  buildMesaResultJson,
  buildMesaTrackCsv,
  formatMesaFinite,
  formatMesaLifetime,
  parseMesaUrlConfig,
  type MesaRunResponse,
} from '../MesaToolkitModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
} from '../../lib/toolkitRegistry';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('MesaToolkitModal (MESA 1D Stellar Evolution & Kippenhahn Studio)', () => {
  it('exposes five calibrated stellar evolution presets with valid physical bounds', () => {
    const keys = Object.keys(MESA_PRESETS);
    assert.deepEqual(keys, [
      'solar_1msun',
      'intermediate_5msun',
      'massive_15msun',
      'massive_40msun_wr',
      'metal_poor_pop2',
    ]);

    for (const [id, preset] of Object.entries(MESA_PRESETS)) {
      assert.ok(preset.label.length > 0, `preset ${id} must have a label`);
      assert.ok(
        preset.initial_mass_msun >= 0.5 && preset.initial_mass_msun <= 60.0,
        `preset ${id} mass out of range`,
      );
      assert.ok(
        preset.metallicity_z >= 1e-4 && preset.metallicity_z <= 0.04,
        `preset ${id} Z out of range`,
      );
      assert.ok(
        preset.overshoot_f_ov >= 0.0 && preset.overshoot_f_ov <= 0.05,
        `preset ${id} f_ov out of range`,
      );
      assert.ok(preset.project_name.length > 0);
    }

    assert.equal(MESA_PRESETS.massive_15msun.wind_scheme, 'dutch');
    assert.equal(MESA_PRESETS.intermediate_5msun.wind_scheme, 'blocker');
    assert.ok(MESA_PRESETS.metal_poor_pop2.metallicity_z < 0.001);
  });

  it('formats KPI numbers and lifetimes safely for finite and non-finite inputs', () => {
    assert.equal(formatMesaFinite(1.234, 2, ' M\u2609'), '1.23 M\u2609');
    assert.equal(formatMesaFinite(Number.NaN, 2), 'N/A');
    assert.equal(formatMesaFinite(Number.POSITIVE_INFINITY, 2), 'N/A');
    assert.equal(formatMesaFinite(null, 2), 'N/A');

    assert.equal(formatMesaLifetime(9800), '9.80 Gyr');
    assert.equal(formatMesaLifetime(12.5), '12.5 Myr');
    assert.equal(formatMesaLifetime(-1), 'N/A');
    assert.equal(formatMesaLifetime(Number.NaN), 'N/A');
  });

  it('obeys WCAG 2.2 AA, AbortController lifecycle, and UI invariant rules', () => {
    const code = readSrc('components/MesaToolkitModal.ts');
    assert.ok(code.includes('<label for="mesa-mass-input"'));
    assert.ok(code.includes('/api/toolkits/mesa/run'));
    assert.ok(code.includes('/api/toolkits/mesa/status'));
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('public destroy(): void'));
    assert.ok(code.includes('options?.presetId'));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      assert.ok(!/\$[^$]+\$/.test(call), `raw LaTeX found in canvas fillText: ${call}`);
    }
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts cleanly', () => {
    const spec = getToolkitById('mesa');
    assert.ok(spec, 'mesa must be registered in toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'mesa');
    assert.equal(spec.canonicalDeckFilename, 'inlist_project');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'SolarTrack' });
    assert.ok(preview.includes('&controls'));
    assert.ok(preview.includes('initial_mass'));

    const hub = readSrc('data/labsHubCatalog.ts');
    const main = readSrc('main.ts');
    assert.ok(hub.includes("'onOpenMesaToolkit'"));
    assert.ok(hub.includes("id: 'mesa-toolkit'"));
    assert.ok(main.includes("'mesaToolkit'"));
    assert.ok(main.includes("case 'mesa':"));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling');
    assert.ok(
      main.includes('openLabByDeepLinkId(deepLinkLabId, urlPreset)'),
      'ToolkitPopoutView Launch Native Engine must forward URL preset param',
    );
  });

  it('preserves selected presets and custom slider configs across Pop Out and avoids stale presets', () => {
    const code = readSrc('components/MesaToolkitModal.ts');
    assert.ok(
      code.includes('preset: this.config.preset,'),
      'runModel must pass this.config.preset directly without stale fallback',
    );
    assert.ok(
      !code.includes('this.config.preset ?? this.activePreset'),
      'must not fall back to stale activePreset after slider edits',
    );

    const presetUrl = buildMesaPopoutUrl('https://halosight.local/?toolkit=mesa', {
      preset: 'massive_15msun',
      ...MESA_PRESETS.massive_15msun,
    });
    const parsedPresetUrl = new URL(presetUrl);
    assert.equal(parsedPresetUrl.searchParams.get('toolkit'), null);
    assert.equal(parsedPresetUrl.searchParams.get('lab'), 'mesa');
    assert.equal(parsedPresetUrl.searchParams.get('popout'), '1');
    assert.equal(parsedPresetUrl.searchParams.get('preset'), 'massive_15msun');
    assert.deepEqual(parseMesaUrlConfig(parsedPresetUrl.search), {
      preset: 'massive_15msun',
    });

    const customUrl = buildMesaPopoutUrl('https://halosight.local/?preset=solar_1msun', {
      preset: null,
      initial_mass_msun: 7.5,
      metallicity_z: 0.004,
      overshoot_f_ov: 0.025,
      wind_scheme: 'dutch',
      wind_eta: 0.65,
      mixing_length_alpha: 1.9,
      n_steps: 140,
      project_name: 'custom_7p5msun',
    });
    const parsedCustomUrl = new URL(customUrl);
    assert.equal(parsedCustomUrl.searchParams.get('preset'), null);
    assert.equal(parsedCustomUrl.searchParams.get('lab'), 'mesa');
    assert.equal(parsedCustomUrl.searchParams.get('popout'), '1');
    assert.deepEqual(parseMesaUrlConfig(parsedCustomUrl.search), {
      preset: null,
      initial_mass_msun: 7.5,
      metallicity_z: 0.004,
      overshoot_f_ov: 0.025,
      wind_scheme: 'dutch',
      wind_eta: 0.65,
      mixing_length_alpha: 1.9,
      project_name: 'custom_7p5msun',
    });

    // Non-default n_steps and activeTab round-trip across Pop Out
    const kippUrl = buildMesaPopoutUrl(
      'https://halosight.local/?toolkit=mesa',
      {
        preset: 'solar_1msun',
        ...MESA_PRESETS.solar_1msun,
        n_steps: 96,
      },
      'kippenhahn',
    );
    const parsedKipp = new URL(kippUrl);
    assert.equal(parsedKipp.searchParams.get('steps'), '96');
    assert.equal(parsedKipp.searchParams.get('tab'), 'kippenhahn');
    assert.deepEqual(parseMesaUrlConfig(parsedKipp.search), {
      preset: 'solar_1msun',
      n_steps: 96,
      tab: 'kippenhahn',
    });
  });

  it('exports complete CSV and JSON with all track and Kippenhahn columns and enforces honest UI state', () => {
    const mockRes: MesaRunResponse = {
      toolkit_id: 'mesa',
      engine_mode: 'analytical_preview',
      engine_label: 'Analytical Preview (MIST/Tout+96 Parametric)',
      config: {
        preset: 'solar_1msun',
        ...MESA_PRESETS.solar_1msun,
        feh_dex: 0.0,
        initial_y: 0.27,
        initial_x: 0.7158,
      },
      summary: {
        zams_log_l: -0.15,
        zams_log_teff: 3.75,
        zams_radius_rsun: 0.89,
        ms_lifetime_myr: 9800,
        total_lifetime_myr: 11500,
        peak_log_l: 3.32,
        max_radius_rsun: 150,
        final_mass_msun: 0.57,
        total_mass_lost_msun: 0.43,
        max_conv_core_frac: 0.0,
        max_log_tc_k: 8.55,
        max_log_rhoc_cgs: 6.45,
        remnant_type: 'CO White Dwarf',
        spectral_type_zams: 'G',
        feh_dex: 0.0,
      },
      track: [
        {
          model_number: 1,
          age_yr: 0,
          log_age_yr: 0,
          phase: 'zams',
          mass_msun: 1.0,
          he_core_mass_msun: 0.0,
          co_core_mass_msun: 0.0,
          log_l_lsun: -0.15,
          log_teff_k: 3.75,
          log_r_rsun: -0.05,
          log_g_cgs: 4.54,
          log_tc_k: 7.18,
          log_rhoc_cgs: 2.05,
          center_h1: 0.7158,
          center_he4: 0.27,
          center_c12: 0.0,
          log_mdot_msun_yr: -14.0,
          conv_core_top_msun: 0.0,
          overshoot_top_msun: 0.0,
          conv_env_bot_msun: 0.977,
          h_burn_bot_msun: 0.0,
          h_burn_top_msun: 0.18,
          he_burn_bot_msun: 0.0,
          he_burn_top_msun: 0.0,
          log_eps_nuc_max: 1.2,
        },
      ],
      markers: [],
      inlist_project: '&controls\n/',
      run_mesa_sh: '#!/usr/bin/env bash\n',
      bibtex: '@ARTICLE{Paxton2011ApJS..192....3P}',
    };

    const csv = buildMesaTrackCsv(mockRes);
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(lines[0], MESA_TRACK_CSV_COLUMNS.join(','));
    assert.equal(lines[1].split(',').length, MESA_TRACK_CSV_COLUMNS.length);
    assert.ok(lines[0].includes('conv_env_bot_msun'));
    assert.ok(lines[0].includes('he_burn_top_msun'));

    const json = JSON.parse(
      buildMesaResultJson(mockRes, [{ label: 'Sun', log_teff_k: 3.7613, log_l_lsun: 0.0 }]),
    );
    assert.equal(json.engine_mode, 'analytical_preview');
    assert.equal(json.track.length, 1);
    assert.equal(json.observed_hrd_targets.length, 1);
    assert.equal(json.observed_hrd_targets[0].label, 'Sun');

    const code = readSrc('components/MesaToolkitModal.ts');
    assert.ok(!code.includes('Converged ${data.track.length} models'), 'must not claim Converged for analytical preview');
    assert.ok(code.includes('/api/toolkits/mesa/upload'), 'must wire history.data / CSV upload endpoint');
    assert.ok(code.includes('data-mesa-download="csv"'), 'must expose CSV download button');
    assert.ok(code.includes('data-mesa-download="json"'), 'must expose JSON download button');
    assert.ok(code.includes('this.clearOutputs('), 'must clear stale outputs on runModel error');
    assert.ok(code.includes('#mesa-steps-input'), 'must expose n_steps control');
    assert.ok(code.includes("label: 'Conv. Core'"), 'must draw Kippenhahn legend');
    assert.ok(code.includes('if (track.length === 0)'), 'must guard against empty track in canvas renderers');
    assert.ok(code.includes('mesa-install-env-btn'), 'must expose 1-click py_mesa_reader install button');
    assert.ok(code.includes('triggerToolkitEnvInstall'), 'must wire 1-click managed dyn env install');
  });
  it('mounts as a labelled dialog with tabs, a live region, data-tooltip hints and no dot separators or native titles', async () => {
    await assertModalShell({ name: 'MesaToolkitModal', create: () => new MesaToolkitModal(), tabs: 4, liveRegion: true, tooltips: false });
  });
});
