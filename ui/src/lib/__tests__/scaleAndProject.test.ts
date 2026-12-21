import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildLocalFallbackQuery,
  buildProjectSlug,
  CGS_PROJECT_SCHEMA_VERSION,
  type CgsProjectBundle,
  isValidColormapId,
  isValidFieldId,
  isValidThemeMode,
  isValidUiMode,
  parseProjectBundleJson,
  sanitizeProjectBundle,
  serializeProjectBundle,
} from '../projectBundle';
import {
  COSMIC_RUNG_ANCHORS,
  findNearestRungIndex,
  formatDominantPhysicalSpan,
  formatLightTravelTime,
  formatSciValue,
  getDominantUnit,
  logPcToUnits,
  PC_TO_AU,
  PC_TO_KM,
  PC_TO_LY,
  SEC_PER_YR,
  toUnicodeSupInt,
} from '../scaleUnits';

describe('Cosmic Scale Ladder logarithmic unit conversions (18 orders of magnitude)', () => {
  it('converts 10^-9 pc through 10^9 pc with exact IAU km, AU, pc, kpc, Mpc, Gpc, and ly ratios', () => {
    // Exoplanet atmosphere scale: 10^-9 pc -> ~3.0857e4 km
    const exo = logPcToUnits(-9);
    assert.equal(exo.dominantUnit, 'km');
    assert.ok(Math.abs(exo.km - 1e-9 * PC_TO_KM) / exo.km < 1e-12);
    assert.ok(exo.dominantSpanLabel.endsWith('km'));

    // Protoplanetary disk scale: 10^-4 pc -> ~20.626 AU
    const disk = logPcToUnits(-4);
    assert.equal(disk.dominantUnit, 'au');
    assert.ok(Math.abs(disk.au - 1e-4 * PC_TO_AU) / disk.au < 1e-12);
    assert.ok(disk.dominantSpanLabel.endsWith('AU'));

    // Exact 1 pc = 3.261563777 ly
    const onePc = logPcToUnits(0);
    assert.equal(onePc.dominantUnit, 'pc');
    assert.ok(Math.abs(onePc.pc - 1.0) < 1e-12);
    assert.ok(Math.abs(onePc.ly - 3.26156) < 1e-4);
    assert.ok(Math.abs(onePc.ly - PC_TO_LY) < 1e-12);
    assert.equal(onePc.dominantSpanLabel, '1.00 pc');

    // 1 kpc = 10^3 pc
    const oneKpc = logPcToUnits(3);
    assert.equal(oneKpc.dominantUnit, 'kpc');
    assert.ok(Math.abs(oneKpc.kpc - 1.0) < 1e-12);
    assert.equal(oneKpc.dominantSpanLabel, '1.00 kpc');

    // 1 Mpc = 10^6 pc
    const oneMpc = logPcToUnits(6);
    assert.equal(oneMpc.dominantUnit, 'mpc');
    assert.ok(Math.abs(oneMpc.mpc - 1.0) < 1e-12);
    assert.equal(oneMpc.dominantSpanLabel, '1.00 Mpc');

    // 1 Gpc = 10^9 pc
    const oneGpc = logPcToUnits(9);
    assert.equal(oneGpc.dominantUnit, 'gpc');
    assert.ok(Math.abs(oneGpc.gpc - 1.0) < 1e-12);
    assert.equal(oneGpc.dominantSpanLabel, '1.00 Gpc');
  });

  it('selects exact dominant unit boundaries from km to Gpc and handles non-finite inputs safely', () => {
    assert.equal(getDominantUnit(1e-9), 'km');
    assert.equal(getDominantUnit(9.9e-7), 'km');
    assert.equal(getDominantUnit(1e-6), 'au');
    assert.equal(getDominantUnit(0.049), 'au');
    assert.equal(getDominantUnit(0.05), 'pc');
    assert.equal(getDominantUnit(999), 'pc');
    assert.equal(getDominantUnit(1e3), 'kpc');
    assert.equal(getDominantUnit(9.9e5), 'kpc');
    assert.equal(getDominantUnit(1e6), 'mpc');
    assert.equal(getDominantUnit(9.9e8), 'mpc');
    assert.equal(getDominantUnit(1e9), 'gpc');
    assert.equal(getDominantUnit(Number.NaN), 'km');
    assert.equal(formatDominantPhysicalSpan(1e6), '1.00 Mpc');
  });

  it('formats scientific values and Unicode exponents without middle dots or NaN leaks', () => {
    assert.equal(toUnicodeSupInt(-9), '⁻⁹');
    assert.equal(toUnicodeSupInt(14), '¹⁴');
    assert.equal(formatSciValue(Number.NaN), '0');
    assert.equal(formatSciValue(-5), '0');
    assert.equal(formatSciValue(250), '250');
    assert.equal(formatSciValue(42.5), '42.5');
    assert.equal(formatSciValue(3.26), '3.26');
    const large = formatSciValue(3.085e13);
    assert.equal(large, '3.1 × 10¹³');
    assert.equal(large.includes('\u00b7'), false);
    assert.equal(large.includes('\u2022'), false);
    assert.equal(formatSciValue(0.0999), '1.0 × 10⁻¹');
    assert.equal(formatSciValue(9.99e5), '1.0 × 10⁶');
  });

  it('formats light-travel times accurately across ms, s, min, hr, days, yr, kyr, Myr, and Gyr', () => {
    // 10^-9 pc (~30,857 km) -> ~103 ms
    assert.equal(formatLightTravelTime(1e-9), '103 ms');

    // 0.05 AU -> ~25 s
    const fivePctAuPc = 0.05 / PC_TO_AU;
    assert.ok(formatLightTravelTime(fivePctAuPc).endsWith(' s'));

    // Exact 1 AU -> ~499.0 s (~8.3 min)
    const oneAuPc = 1 / PC_TO_AU;
    const oneAu = logPcToUnits(Math.log10(oneAuPc));
    assert.ok(Math.abs(oneAu.lightTravelSec - 499.005) < 0.05);
    assert.equal(formatLightTravelTime(oneAuPc), '8.3 min');

    // 30 AU (Neptune orbit) -> ~4.2 hr
    assert.equal(formatLightTravelTime(30 / PC_TO_AU), '4.2 hr');

    // 5000 AU -> ~28.9 days
    assert.ok(formatLightTravelTime(5000 / PC_TO_AU).endsWith(' days'));

    // 1 pc -> 3.26 yr
    assert.equal(formatLightTravelTime(1), '3.26 yr');

    // 1 kpc -> 3.26 kyr
    assert.equal(formatLightTravelTime(1e3), '3.26 kyr');

    // 1 Mpc -> 3.26 Myr
    assert.equal(formatLightTravelTime(1e6), '3.26 Myr');

    // 1 Gpc -> 3.26 Gyr
    assert.equal(formatLightTravelTime(1e9), '3.26 Gyr');

    // Non-positive / NaN guard
    assert.equal(formatLightTravelTime(0), '0 ms');
    assert.equal(formatLightTravelTime(Number.NaN), '0 ms');
  });

  it('snaps every Cosmic Scale Ladder anchor and midpoint cleanly across all 8 rungs', () => {
    assert.equal(COSMIC_RUNG_ANCHORS.length, 8);
    // Exact anchor positions map to their own 0-based index
    COSMIC_RUNG_ANCHORS.forEach((rung, idx) => {
      assert.equal(findNearestRungIndex(rung.log10Pc), idx);
    });

    // Midpoint boundaries snap monotonically from rung 0 to rung 7
    assert.equal(findNearestRungIndex(-12.0), 0); // clamped below exoplanets
    assert.equal(findNearestRungIndex(-6.5), 0); // closer to -9.0 than -3.5 (midpoint -6.25)
    assert.equal(findNearestRungIndex(-6.0), 1); // closer to -3.5 (protodisks)
    assert.equal(findNearestRungIndex(-1.5), 2); // closer to 0.0 (gmcs)
    assert.equal(findNearestRungIndex(2.5), 3); // closer to 2.7 (ism)
    assert.equal(findNearestRungIndex(4.0), 4); // closer to 3.9 (smbh)
    assert.equal(findNearestRungIndex(5.2), 5); // cgm
    assert.equal(findNearestRungIndex(6.6), 6); // icm
    assert.equal(findNearestRungIndex(8.2), 7); // cosmicweb
    assert.equal(findNearestRungIndex(12.0), 7); // clamped above 1 Gpc
  });

  it('hardens superscript, scientific, span, light-travel, and rung edge cases (NaN/Inf/zero/negative/subnormal/overflow/rounding)', () => {
    // Superscript integer edge cases
    assert.equal(toUnicodeSupInt(0), '⁰');
    assert.equal(toUnicodeSupInt(-0), '⁰');
    assert.equal(toUnicodeSupInt(-0.4), '⁰');
    assert.equal(toUnicodeSupInt(2.6), '³');
    assert.equal(toUnicodeSupInt(Number.NaN), '⁰');
    assert.equal(toUnicodeSupInt(Number.POSITIVE_INFINITY), '⁰');
    assert.equal(toUnicodeSupInt(Number.NEGATIVE_INFINITY), '⁰');
    assert.equal(toUnicodeSupInt(1e25), '¹ᵉ⁺²⁵');

    // formatSciValue non-finite, zero, negative, subnormal, extreme, and rounding boundaries
    for (const bad of [0, -0, -1, -1e30, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(formatSciValue(bad), '0');
    }
    assert.equal(formatSciValue(Number.MIN_VALUE), '4.9 × 10⁻³²⁴');
    assert.equal(formatSciValue(1e-320), '1.0 × 10⁻³²⁰');
    assert.equal(formatSciValue(9.99e307), '1.0 × 10³⁰⁸');
    assert.equal(formatSciValue(Number.MAX_VALUE), '1.8 × 10³⁰⁸');
    assert.equal(formatSciValue(9.994), '9.99');
    assert.equal(formatSciValue(9.995), '10.0');
    assert.equal(formatSciValue(99.94), '99.9');
    assert.equal(formatSciValue(99.95), '100');
    assert.equal(formatSciValue(999.4), '999');
    assert.equal(formatSciValue(999.5), '1.0 × 10³');

    // Dominant unit & span fallbacks for non-finite, zero, negative, and extreme scales
    for (const bad of [0, -0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(getDominantUnit(bad), 'km');
      assert.equal(formatDominantPhysicalSpan(bad), '0 km');
      assert.equal(formatLightTravelTime(bad), '0 ms');
    }
    assert.equal(getDominantUnit(1e-320), 'km');
    assert.equal(getDominantUnit(1e300), 'gpc');
    assert.equal(formatDominantPhysicalSpan(1e300), '1.0 × 10²⁹¹ Gpc');
    assert.ok(!/NaN|Infinity/.test(formatDominantPhysicalSpan(1e-320)));

    // Light-travel precision rollovers, tiny positive, and overflow safety
    const secToPc = (sec: number) => sec / (PC_TO_LY * SEC_PER_YR);
    assert.equal(formatLightTravelTime(1e-15), '< 0.1 ms');
    assert.equal(formatLightTravelTime(1e-320), '< 0.1 ms');
    assert.equal(formatLightTravelTime(secToPc(0.9999)), '1.0 s');
    assert.equal(formatLightTravelTime(secToPc(59.99)), '1.0 min');
    assert.equal(formatLightTravelTime(secToPc(3599)), '1.0 hr');
    assert.equal(formatLightTravelTime(secToPc(86399)), '1.0 days');
    assert.equal(formatLightTravelTime(9.996 / PC_TO_LY), '10 yr');
    assert.equal(formatLightTravelTime(999.8 / PC_TO_LY), '1.00 kyr');
    assert.equal(formatLightTravelTime(999960 / PC_TO_LY), '1.00 Myr');
    assert.equal(formatLightTravelTime(999960000 / PC_TO_LY), '1.00 Gyr');
    assert.equal(formatLightTravelTime(1e12), '3.3 × 10³ Gyr');
    const secOverflow = formatLightTravelTime(1e301);
    assert.equal(secOverflow, '3.3 × 10²⁹² Gyr');
    const lyOverflow = formatLightTravelTime(Number.MAX_VALUE);
    assert.equal(lyOverflow, '5.9 × 10²⁹⁹ Gyr');

    // logPcToUnits normalizes -0 and ±Infinity safely with clean clamped labels
    assert.equal(Object.is(logPcToUnits(-0).log10Pc, 0), true);
    for (const badLog of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const u = logPcToUnits(badLog);
      assert.equal(u.log10Pc, 0);
      assert.equal(u.pc, 1);
      assert.ok(!/NaN|Infinity/.test(u.dominantSpanLabel));
      assert.ok(!/NaN|Infinity/.test(u.lightTravelLabel));
    }
    const clampedHi = logPcToUnits(1e6);
    assert.equal(clampedHi.log10Pc, 15);
    assert.equal(clampedHi.lightTravelLabel, '3.3 × 10⁶ Gyr');
    const clampedLo = logPcToUnits(-1e6);
    assert.equal(clampedLo.log10Pc, -15);
    assert.equal(clampedLo.lightTravelLabel, '< 0.1 ms');

    // findNearestRungIndex edge cases: empty, non-finite query, non-finite anchors, ties
    assert.equal(findNearestRungIndex(0, []), 0);
    assert.equal(findNearestRungIndex(Number.NaN), 2); // gmcs at log10Pc = 0.0
    assert.equal(findNearestRungIndex(Number.POSITIVE_INFINITY), 2);
    assert.equal(findNearestRungIndex(Number.NEGATIVE_INFINITY), 2);
    assert.equal(findNearestRungIndex(0, [{ log10Pc: Number.NaN }, { log10Pc: 5 }]), 1);
    assert.equal(
      findNearestRungIndex(1e308, [{ log10Pc: Number.POSITIVE_INFINITY }, { log10Pc: -1e308 }]),
      1,
    );
    assert.equal(findNearestRungIndex(0, [{ log10Pc: Number.NaN }, { log10Pc: Number.NEGATIVE_INFINITY }]), 0);
    assert.equal(findNearestRungIndex(1, [{ log10Pc: 0 }, { log10Pc: 2 }]), 0);
  });
});

describe('.cgsproj.json project bundle round-trip & schema sanitization', () => {
  const sampleBundle: CgsProjectBundle = {
    schema_version: CGS_PROJECT_SCHEMA_VERSION,
    app_version: '0.6.0',
    title: 'TNG50-1 Subhalo 472 O VI Sightline',
    author: 'Tanmay Singh',
    notes: 'Multiphase CGM absorber comparison against COS-Halos.',
    created_utc: '2026-11-26T00:00:00.000Z',
    ui_mode: 'research',
    theme: 'dark',
    dataset: {
      id: 'native-tng50-472',
      simulation_code: 'TNG50-1',
      halo_id: 'Subhalo 472',
      redshift: 0.25,
    },
    viewport: {
      layer: 'OVI',
      palette: 'inferno',
      stretch: 'log',
      azimuth_deg: 42.5,
      elevation_deg: 18.0,
      zoom_kpc: 280.0,
      adaptive_svo_enabled: true,
    },
    sightline: {
      enabled: true,
      impact_kpc: 62.5,
      angle_deg: 30.0,
      ions: ['HI', 'MgII', 'CIV', 'OVI'],
    },
    active_lab: {
      lab_id: 'bayesian-lab',
      preset_id: 'cos_halos_ovi',
    },
    tags: ['CGM', 'TNG50', 'OVI'],
    fingerprint: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  };

  it('round-trips a valid .cgsproj.json bundle losslessly with zero sanitization warnings', () => {
    const serialized = serializeProjectBundle(sampleBundle);
    const parsed = parseProjectBundleJson(serialized);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.warnings, []);
    assert.deepEqual(parsed.bundle, sampleBundle);
  });

  it('sanitizes out-of-range numbers, invalid enums, duplicate ions, and control characters', () => {
    const dirtyPayload = {
      schema_version: '1.0.0',
      app_version: '0.6.0',
      title: '  Dirty\u0007 Bundle\nTitle  ',
      author: 'A'.repeat(200),
      notes: 'ok',
      created_utc: '2026-11-26T00:00:00.000Z',
      ui_mode: 'superuser',
      theme: 'ultraviolet',
      dataset: {
        id: 'fire2_m12i',
        simulation_code: 'FIRE-2',
        halo_id: 'm12i',
        redshift: 99.5,
      },
      viewport: {
        layer: 'bogus_layer',
        palette: 'neon_rainbow',
        stretch: 'hyperbolic',
        azimuth_deg: 999,
        elevation_deg: -140,
        zoom_kpc: Number.NaN,
        adaptive_svo_enabled: 1,
      },
      sightline: {
        enabled: true,
        impact_kpc: -50,
        angle_deg: 500,
        ions: ['HI', 'HI', '<script>', 'OVI', 'MgII'],
      },
      active_lab: {
        lab_id: 'unknown_lab_xyz',
        preset_id: 'bad<preset>',
      },
      tags: ['CGM', 'CGM', '  ', 'FIRE-2'],
      fingerprint: 'not-a-valid-hex-digest!',
    };

    const { bundle, warnings } = sanitizeProjectBundle(dirtyPayload);
    assert.ok(warnings.length >= 8);
    assert.equal(bundle.ui_mode, 'research');
    assert.equal(bundle.theme, 'dark');
    assert.equal(bundle.dataset.redshift, 30.0);
    assert.equal(bundle.viewport.layer, 'OVI');
    assert.equal(bundle.viewport.palette, 'inferno');
    assert.equal(bundle.viewport.stretch, 'log');
    assert.equal(bundle.viewport.azimuth_deg, 360.0);
    assert.equal(bundle.viewport.elevation_deg, -90.0);
    assert.equal(bundle.viewport.zoom_kpc, 240.0);
    assert.equal(bundle.viewport.adaptive_svo_enabled, true);
    assert.equal(bundle.sightline.impact_kpc, 0.0);
    assert.equal(bundle.sightline.angle_deg, 360.0);
    assert.deepEqual(bundle.sightline.ions, ['HI', 'OVI', 'MgII']);
    assert.equal(bundle.active_lab, null);
    assert.deepEqual(bundle.tags, ['CGM', 'FIRE-2']);
    assert.equal(bundle.fingerprint, '');
    assert.equal(bundle.title.includes('\u0007'), false);
    assert.equal(bundle.author.length, 120);
  });

  it('normalizes aliased lab IDs and case-insensitive layers during sanitization', () => {
    const { bundle, warnings } = sanitizeProjectBundle({
      ui_mode: 'Explorer',
      theme: 'LIGHT',
      viewport: { layer: 'neviii', palette: 'Cividis', stretch: 'ASINH' },
      active_lab: { lab_id: 'tov', preset_id: 'sly4' },
    });
    assert.deepEqual(warnings, []);
    assert.equal(bundle.ui_mode, 'explorer');
    assert.equal(bundle.theme, 'light');
    assert.equal(bundle.viewport.layer, 'NeVIII');
    assert.equal(bundle.viewport.palette, 'cividis');
    assert.equal(bundle.viewport.stretch, 'asinh');
    assert.deepEqual(bundle.active_lab, { lab_id: 'neutron-star', preset_id: 'sly4' });
  });

  it('rejects empty, malformed, and non-object JSON payloads cleanly', () => {
    const emptyRes = parseProjectBundleJson('   ');
    assert.equal(emptyRes.ok, false);

    const badJson = parseProjectBundleJson('{ not valid json');
    assert.equal(badJson.ok, false);

    const arrRes = parseProjectBundleJson('[1, 2, 3]');
    assert.equal(arrRes.ok, false);
  });

  it('builds deterministic filename slugs, local deep-link queries, and validates enum guards', () => {
    assert.equal(
      buildProjectSlug('TNG50-1 Subhalo #472: O VI Analysis!'),
      'tng50-1-subhalo-472-o-vi-analysis',
    );
    assert.equal(buildProjectSlug('!!!', 'fallback-proj'), 'fallback-proj');
    assert.equal(buildProjectSlug('!!!'), 'halosight-project');

    const query = buildLocalFallbackQuery(sampleBundle);
    assert.equal(
      query,
      '?mode=research&theme=dark&layer=OVI&palette=inferno&dataset=native-tng50-472&lab=bayesian-lab&preset=cos_halos_ovi',
    );

    assert.equal(isValidColormapId('cividis'), true);
    assert.equal(isValidColormapId('rainbow'), false);
    assert.equal(isValidFieldId('OVI'), true);
    assert.equal(isValidFieldId('BogusIon'), false);
    assert.equal(isValidThemeMode('light'), true);
    assert.equal(isValidThemeMode('sepia'), false);
    assert.equal(isValidUiMode('explorer'), true);
    assert.equal(isValidUiMode('admin'), false);
  });

  it('clamps extreme or non-finite log10Pc inputs and preserves exact 1 pc -> AU & km identities', () => {
    const onePc = logPcToUnits(0);
    assert.ok(Math.abs(onePc.au - 206264.806247) < 1e-4);
    assert.ok(Math.abs(onePc.km - 3.08567758149e13) / onePc.km < 1e-10);

    const nanFallback = logPcToUnits(Number.NaN);
    assert.equal(nanFallback.log10Pc, 0);
    assert.equal(nanFallback.pc, 1);

    const clampedHi = logPcToUnits(999);
    assert.equal(clampedHi.log10Pc, 15);
    assert.equal(Number.isFinite(clampedHi.pc), true);

    const clampedLo = logPcToUnits(-999);
    assert.equal(clampedLo.log10Pc, -15);
    assert.equal(Number.isFinite(clampedLo.km), true);
  });

  it('omits lab and preset parameters from local fallback query when active_lab is null', () => {
    const noLabBundle: CgsProjectBundle = {
      ...sampleBundle,
      ui_mode: 'explorer',
      theme: 'light',
      viewport: { ...sampleBundle.viewport, layer: 'temperature', palette: 'viridis' },
      active_lab: null,
    };
    const q = buildLocalFallbackQuery(noLabBundle);
    assert.equal(q.includes('lab='), false);
    assert.equal(q.includes('preset='), false);
    assert.equal(
      q,
      '?mode=explorer&theme=light&layer=temperature&palette=viridis&dataset=native-tng50-472',
    );
  });
});
