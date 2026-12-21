import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  buildLocalSubsetFluxFallback,
  buildLosParcelsFromProfile,
  canonicalIonKey,
  extractActiveVelocityRange,
  findSubsetProfileForIon,
  formatSubsetBadgeLabel,
  normalizeVelocityWindow,
  pixelXToVelocity,
  resolveSubsetOverlaySeries,
  resolveSubsetStrokeColor,
  velocityToPixelX,
} from '../velocityBrush';
import { selectionStore, type SubsetIonFluxOverlay } from '../../state/selection';

afterEach(() => {
  selectionStore.clearAll();
});

describe('velocityBrush coordinate mapping', () => {
  it('round-trips pixelXToVelocity and velocityToPixelX with clamping', () => {
    const plotX = 40;
    const plotW = 200;
    const vWin = 500;

    assert.equal(pixelXToVelocity(plotX, plotX, plotW, vWin), -500);
    assert.equal(pixelXToVelocity(plotX + plotW * 0.5, plotX, plotW, vWin), 0);
    assert.equal(pixelXToVelocity(plotX + plotW, plotX, plotW, vWin), 500);
    // Clamps out-of-bounds pixels
    assert.equal(pixelXToVelocity(plotX - 50, plotX, plotW, vWin), -500);
    assert.equal(pixelXToVelocity(plotX + plotW + 50, plotX, plotW, vWin), 500);

    for (const v of [-500, -175, 0, 120, 500]) {
      const px = velocityToPixelX(v, plotX, plotW, vWin);
      const back = pixelXToVelocity(px, plotX, plotW, vWin);
      assert.ok(Math.abs(back - v) < 1e-9, `expected ${back} ~= ${v}`);
    }
  });

  it('normalizes and validates velocity drag windows', () => {
    assert.deepEqual(normalizeVelocityWindow(120, -40, 500), [-40, 120]);
    assert.deepEqual(normalizeVelocityWindow(-900, 900, 500), [-500, 500]);
    assert.equal(normalizeVelocityWindow(10, 11, 500, 2), null);
    assert.equal(normalizeVelocityWindow(Number.NaN, 50, 500), null);
  });
});

describe('selectionStore.brushVelocityRange & bidirectional sync', () => {
  it('creates an origin: "spectra" range1d(vlos_kms) subset and clears cleanly', () => {
    const seenEvents: unknown[] = [];
    const prevWin = (globalThis as { window?: unknown }).window;
    const prevFetch = globalThis.fetch;

    // Mock minimal window + fetch for Node test environment
    (globalThis as { window?: unknown }).window = {
      dispatchEvent: (ev: { type?: string; detail?: unknown }) => {
        seenEvents.push(ev);
        return true;
      },
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({}), { status: 500 })) as typeof fetch;

    try {
      const sub = selectionStore.brushVelocityRange(85, -65, 'O VI 1031.9');
      assert.equal(sub.origin, 'spectra');
      assert.equal(sub.name, 'O VI [-65, +85] km/s');
      assert.equal(sub.predicates.length, 1);
      assert.deepEqual(sub.predicates[0], {
        kind: 'range1d',
        field: 'vlos_kms',
        min: -65,
        max: 85,
      });

      const activeWin = extractActiveVelocityRange(selectionStore.get().subsets);
      assert.ok(activeWin);
      assert.equal(activeWin.vMin, -65);
      assert.equal(activeWin.vMax, 85);
      assert.ok(seenEvents.length >= 1, 'should broadcast cgs-set-subset-mask');

      // Clearing removes all subsets and active velocity window
      selectionStore.clearAll();
      assert.equal(selectionStore.hasActiveSubsets(), false);
      assert.equal(extractActiveVelocityRange(selectionStore.get().subsets), null);
    } finally {
      (globalThis as { window?: unknown }).window = prevWin;
      globalThis.fetch = prevFetch;
    }
  });
});

describe('subset overlay data resolution & fallback', () => {
  const sampleSpec = {
    ionId: 'OVI_1032',
    label: 'O VI 1031.9',
    velocity: [-200, -100, -50, 0, 50, 100, 200],
    intrinsic: [1.0, 0.9, 0.4, 0.2, 0.5, 0.85, 1.0],
    voigtFit: [1.0, 0.9, 0.4, 0.2, 0.5, 0.85, 1.0],
  };

  const backendProfiles: SubsetIonFluxOverlay[] = [
    {
      ion: 'OVI',
      label: 'O VI 1031.9',
      velocity_kms: [-200, 0, 200],
      tau_subset: [0.0, 1.2, 0.0],
      flux_subset: [1.0, Math.exp(-1.2), 1.0],
      tau_total: [0.0, 1.6, 0.0],
      flux_total: [1.0, Math.exp(-1.6), 1.0],
    },
  ];

  it('canonicalizes ion keys and matches backend subset profiles', () => {
    assert.equal(canonicalIonKey('O VI 1031.9'), 'ovi');
    assert.equal(canonicalIonKey('OVI_1032'), 'ovi');
    assert.equal(canonicalIonKey('H I 1215.7'), 'hi');

    const matched = findSubsetProfileForIon(backendProfiles, 'OVI_1032', 'O VI 1031.9');
    assert.ok(matched);
    assert.equal(matched.ion, 'OVI');
  });

  it('prefers exact backend subset profile when available and falls back smoothly during live drag', () => {
    const subsets = [
      {
        id: 'sub-1',
        name: 'O VI [-60, +60] km/s',
        color: '#38bdf8',
        predicates: [{ kind: 'range1d' as const, field: 'vlos_kms' as const, min: -60, max: 60 }],
        combine_op: 'union' as const,
        enabled: true,
        origin: 'spectra' as const,
      },
    ];

    const exact = resolveSubsetOverlaySeries(sampleSpec, subsets, backendProfiles, null);
    assert.ok(exact);
    assert.equal(exact.isExactBackend, true);
    assert.equal(exact.flux_subset.length, 3);

    const live = resolveSubsetOverlaySeries(sampleSpec, subsets, backendProfiles, [-50, 50]);
    assert.ok(live);
    assert.equal(live.isExactBackend, false);
    assert.equal(live.flux_subset[0], 1.0); // far outside window -> continuum
    assert.equal(live.flux_subset[3], 0.2); // inside window -> exact local trough

    const local = buildLocalSubsetFluxFallback(sampleSpec, -50, 50, 10);
    assert.equal(local.flux_subset[0], 1.0);
    assert.equal(local.flux_subset[3], 0.2);
    assert.equal(local.flux_subset[6], 1.0);
  });

  it('converts LOS profile samples into backend LosParcelPayload entries', () => {
    const parcels = buildLosParcelsFromProfile(
      [
        { s_kpc: -20, log_nh: -3.2, log_t: 5.4, log_z: -0.3, v_los_kms: -45, dl_kpc: 5 },
        { s_kpc: -15, log_nh: -2.8, log_t: 4.3, log_z: -0.2, v_los_kms: 30 },
      ],
      200,
    );
    assert.ok(parcels);
    assert.equal(parcels.length, 2);
    assert.equal(parcels[0].dl_kpc, 5);
    assert.equal(parcels[0].v_los_kms, -45);
    assert.equal(parcels[1].v_los_kms, 30);
    assert.equal(buildLosParcelsFromProfile(null, 200), undefined);
  });

  it('ignores synthetic reference-chord backend profiles on hosted rays and guarantees F_subset(v) >= F_total(v)', () => {
    const hostedSpec = {
      ionId: 'SiIII_1206',
      label: 'SiIII 1206',
      velocity: [-400, -250, -150, -100, -58, 0, 100, 300],
      // Continuum F = 1.0 across [-400, -58], real trough only near v = 0
      intrinsic: [1.0, 1.0, 1.0, 1.0, 1.0, 0.25, 0.9, 1.0],
      voigtFit: [1.0, 1.0, 1.0, 1.0, 1.0, 0.25, 0.9, 1.0],
    };
    const syntheticBackendProfiles: SubsetIonFluxOverlay[] = [
      {
        ion: 'SiIII',
        label: 'Si III 1206.5',
        velocity_kms: [-400, -150, -100, -58, 0, 300],
        // Phantom synthetic trough dropping to F=0.05 where hosted spectrum is F=1.0
        tau_subset: [0.0, 3.0, 3.0, 2.5, 0.0, 0.0],
        flux_subset: [1.0, 0.05, 0.05, 0.08, 1.0, 1.0],
        tau_total: [0.0, 3.0, 3.0, 2.5, 0.0, 0.0],
        flux_total: [1.0, 0.05, 0.05, 0.08, 1.0, 1.0],
      },
    ];
    const subsets = [
      {
        id: 'sub-hosted',
        name: 'HI [-561, -58] km/s',
        color: '#38bdf8',
        predicates: [
          { kind: 'range1d' as const, field: 'vlos_kms' as const, min: -561, max: -58 },
        ],
        combine_op: 'union' as const,
        enabled: true,
        origin: 'spectra' as const,
      },
    ];

    // With losIsReference = true, backend synthetic-chord profile MUST be ignored
    const hostedOverlay = resolveSubsetOverlaySeries(
      hostedSpec,
      subsets,
      syntheticBackendProfiles,
      null,
      true,
    );
    assert.ok(hostedOverlay);
    assert.equal(hostedOverlay.isExactBackend, false);
    assert.equal(hostedOverlay.flux_subset.length, hostedSpec.velocity.length);
    for (let i = 0; i < hostedSpec.velocity.length; i++) {
      assert.ok(
        hostedOverlay.flux_subset[i] >= hostedSpec.intrinsic[i] - 1e-12,
        `pixel ${i} (v=${hostedSpec.velocity[i]}): F_subset=${hostedOverlay.flux_subset[i]} < F_total=${hostedSpec.intrinsic[i]}`,
      );
    }
    // Specifically inside [-150, -58] where spectrum is continuum 1.0, no phantom trough
    assert.equal(hostedOverlay.flux_subset[2], 1.0);
    assert.equal(hostedOverlay.flux_subset[3], 1.0);
  });

  it('formats docked subset badge using brushed ionLabel and omits synthetic log N on hosted rays', () => {
    const syntheticContribs = [
      { ion: 'OVI', label: 'O VI 1031.9', subset_log_n: 12.43, total_log_n: 14.73, contribution_frac: 0.01 },
      { ion: 'HI', label: 'H I 1215.7', subset_log_n: 16.5, total_log_n: 16.7, contribution_frac: 0.63 },
    ];

    const hostedLabel = formatSubsetBadgeLabel({
      activeSubsetName: 'HI [-561, -58] km/s',
      brushIonLabel: 'HI 1216',
      velocityWindow: [-561, -58],
      selectedIonId: null,
      ionContributions: syntheticContribs,
      massFraction: 0.227,
      hasExplicitLos: false,
    });
    assert.equal(hostedLabel, 'Brushed: HI 1216 [-561, -58] km/s; f_M 22.7%');
    assert.ok(!hostedLabel.includes('log N'), 'hosted sightline badge must omit synthetic-chord log N');
    assert.ok(!hostedLabel.includes('O VI'), 'hosted sightline badge must not default to O VI');

    const localLabel = formatSubsetBadgeLabel({
      activeSubsetName: 'HI [-561, -58] km/s',
      brushIonLabel: 'HI 1216',
      velocityWindow: [-561, -58],
      selectedIonId: null,
      ionContributions: syntheticContribs,
      massFraction: 0.227,
      hasExplicitLos: true,
    });
    assert.equal(localLabel, 'Brushed: HI 1216 63% of log N (16.50 / 16.70)');
  });

  it('docks .spectra-subset-badge in the spectra toolbar outside .spectra-canvas-wrap (zero header occlusion)', () => {
    const spectraPanePath = resolve(process.cwd(), 'src/components/SpectraPane.ts');
    const spectraCssPath = resolve(process.cwd(), 'src/styles/spectra-observatory.css');
    const src = readFileSync(spectraPanePath, 'utf8');
    const cssSrc = readFileSync(spectraCssPath, 'utf8');

    const badgeCssMatch = cssSrc.match(/\.spectra-subset-badge\s*\{[^}]*\}/);
    assert.ok(badgeCssMatch, '.spectra-subset-badge CSS rule must exist');
    assert.ok(
      !badgeCssMatch[0].includes('position: absolute'),
      '.spectra-subset-badge must be docked, not position: absolute',
    );

    const stripIdx = src.indexOf('data-slot="subset-contrib-strip"');
    const badgeIdx = src.indexOf('data-slot="subset-contrib-badge"');
    const canvasWrapIdx = src.indexOf('class="spectra-canvas-wrap"');
    assert.ok(stripIdx > 0 && badgeIdx > stripIdx, 'subset badge must be nested inside docked strip');
    assert.ok(
      badgeIdx < canvasWrapIdx,
      'subset badge must appear in the toolbar before .spectra-canvas-wrap so it never occludes spectrum headers',
    );
  });
});

describe('velocityBrush edge-case hardening', () => {
  it('guards pixelXToVelocity and velocityToPixelX against zero/negative widths, NaN, and Infinity', () => {
    assert.equal(pixelXToVelocity(Number.NaN, 40, 200, 500), 0);
    assert.equal(pixelXToVelocity(100, Number.NaN, 200, 500), 0);
    assert.equal(pixelXToVelocity(Number.POSITIVE_INFINITY, 40, 200, 500), 500);
    assert.equal(pixelXToVelocity(Number.NEGATIVE_INFINITY, 40, 200, 500), -500);
    assert.equal(pixelXToVelocity(40, 40, 0, 0), -1);
    assert.equal(pixelXToVelocity(41, 40, -100, Number.NaN), 1);
    assert.equal(pixelXToVelocity(140, 40, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY), 1);

    assert.equal(velocityToPixelX(Number.NaN, 40, 200, 500), 140);
    assert.equal(velocityToPixelX(Number.POSITIVE_INFINITY, 40, 200, 500), 240);
    assert.equal(velocityToPixelX(Number.NEGATIVE_INFINITY, 40, 200, 500), 40);
    assert.equal(velocityToPixelX(0, Number.NaN, Number.NaN, Number.NaN), 0.5);
    assert.equal(velocityToPixelX(0, 40, -50, 0), 40.5);
    // Avoids 2 * safeWin overflow to Infinity for extreme finite velocity windows
    const extremePx = velocityToPixelX(1e308, 40, 200, 1e308);
    assert.ok(Number.isFinite(extremePx));
    assert.equal(extremePx, 240);
  });

  it('guards normalizeVelocityWindow against inverted ranges, zero/negative/NaN/Inf minWidthKms, and non-finite inputs', () => {
    assert.deepEqual(normalizeVelocityWindow(80, -30, 500), [-30, 80]);
    assert.equal(normalizeVelocityWindow(10, 10, 500, Number.NaN), null);
    assert.equal(normalizeVelocityWindow(10, 50, 500, Number.POSITIVE_INFINITY), null);
    assert.deepEqual(normalizeVelocityWindow(10, 10, 500, 0), [10, 10]);
    assert.deepEqual(normalizeVelocityWindow(10, 10, 500, -5), [10, 10]);
    assert.equal(normalizeVelocityWindow(Number.NEGATIVE_INFINITY, 50, 500), null);
    assert.equal(normalizeVelocityWindow(-50, 50, Number.NaN), null);
    assert.deepEqual(normalizeVelocityWindow(-10, 10, 0, 2), [-1, 1]);
  });

  it('handles empty subsets, inverted/non-finite predicates, and missing predicates array in extractActiveVelocityRange', () => {
    assert.equal(extractActiveVelocityRange([]), null);
    const bad = [
      {
        id: 'bad-1',
        name: 'bad',
        color: '#38bdf8',
        predicates: [{ kind: 'range1d' as const, field: 'vlos_kms' as const, min: Number.NaN, max: 50 }],
        combine_op: 'union' as const,
        enabled: true,
      },
      {
        id: 'missing',
        name: 'missing',
        color: '#10b981',
        predicates: undefined as unknown as [],
        combine_op: 'union' as const,
        enabled: true,
      },
    ];
    assert.equal(extractActiveVelocityRange(bad), null);
    const inverted = extractActiveVelocityRange([
      {
        id: 'inv',
        name: 'inv',
        color: '#f59e0b',
        predicates: [{ kind: 'range1d' as const, field: 'vlos_kms' as const, min: 120, max: -40 }],
        combine_op: 'union' as const,
        enabled: true,
      },
    ]);
    assert.deepEqual(inverted, { vMin: -40, vMax: 120, color: '#f59e0b', name: 'inv' });
  });

  it('handles empty spectra, length mismatches, inverted windows, and NaN/Inf inputs in buildLocalSubsetFluxFallback and resolveSubsetOverlaySeries', () => {
    const emptyRes = buildLocalSubsetFluxFallback({ velocity: [], intrinsic: [], voigtFit: [] }, -50, 50);
    assert.deepEqual(emptyRes, { velocity_kms: [], flux_subset: [] });

    const mismatch = buildLocalSubsetFluxFallback(
      { velocity: [-100, 0, 100], intrinsic: [0.2], voigtFit: [0.3, 0.4] },
      -50,
      50,
    );
    assert.deepEqual(mismatch.flux_subset, [1, 1, 1]);

    const nonFinite = buildLocalSubsetFluxFallback(
      {
        velocity: [-100, Number.NaN, 0, 50, 100],
        intrinsic: [0.1, 0.2, Number.NaN, Number.NEGATIVE_INFINITY, 0.2],
        voigtFit: [],
      },
      50,
      -50,
      Number.POSITIVE_INFINITY,
    );
    // Infinite taper falls back to finite default (8 km/s), non-finite v/flux become continuum 1.0
    assert.deepEqual(nonFinite.flux_subset, [1, 1, 1, 1, 1]);

    const nanWin = buildLocalSubsetFluxFallback(
      { velocity: [-10, 0, 10], intrinsic: [0.2, 0.2, 0.2], voigtFit: [] },
      Number.NaN,
      50,
    );
    assert.deepEqual(nanWin.flux_subset, [1, 1, 1]);

    const subsets = [
      {
        id: 's1',
        name: 'vel',
        color: '',
        predicates: [{ kind: 'range1d' as const, field: 'vlos_kms' as const, min: -40, max: 40 }],
        combine_op: 'union' as const,
        enabled: true,
      },
    ];
    const spec = {
      ionId: 'OVI_1032',
      label: 'O VI 1031.9',
      velocity: [-100, 0, 100],
      intrinsic: [1, 0.4, 1],
      voigtFit: [1, 0.4, 1],
    };
    assert.equal(resolveSubsetOverlaySeries(spec, subsets, [], [Number.NaN, 10]), null);
    const nanBackend: SubsetIonFluxOverlay[] = [
      {
        ion: 'OVI',
        label: 'O VI 1031.9',
        velocity_kms: [-100, 0, 100],
        tau_subset: [0, 1, 0],
        flux_subset: [1, Number.NaN, 1],
        tau_total: [0, 1, 0],
        flux_total: [1, 0.4, 1],
      },
    ];
    const fallback = resolveSubsetOverlaySeries(spec, subsets, nanBackend, null, false);
    assert.ok(fallback);
    assert.equal(fallback.isExactBackend, false);
    assert.equal(fallback.color, '#38bdf8');
    assert.equal(resolveSubsetStrokeColor('#38bdf8', true), '#0369a1');
    assert.equal(resolveSubsetStrokeColor('#123456', true), '#123456');
  });

  it('guards formatSubsetBadgeLabel and buildLosParcelsFromProfile against non-finite values', () => {
    const label = formatSubsetBadgeLabel({
      activeSubsetName: 'Custom',
      brushIonLabel: 'O VI',
      velocityWindow: [Number.NaN, 50],
      selectedIonId: 'OVI_1032',
      ionContributions: [
        {
          ion: 'OVI',
          label: 'O VI 1031.9',
          subset_log_n: Number.POSITIVE_INFINITY,
          total_log_n: 14.5,
          contribution_frac: Number.NaN,
        },
        {
          ion: 'HI',
          label: 'H I 1215.7',
          subset_log_n: 15.0,
          total_log_n: 15.5,
          contribution_frac: 0.4,
        },
      ],
      massFraction: Number.NaN,
      hasExplicitLos: true,
    });
    assert.doesNotMatch(label, /NaN|Infinity/);
    assert.equal(label, 'Brushed: H I 40% of log N (15.00 / 15.50)');

    // When the brushed ion itself has positive finite contribution, preserve brushIonLabel formatting
    const matchingLabel = formatSubsetBadgeLabel({
      activeSubsetName: 'Custom',
      brushIonLabel: 'O VI 1031.9',
      velocityWindow: [-50, 50],
      selectedIonId: 'OVI_1032',
      ionContributions: [
        {
          ion: 'OVI',
          label: 'O VI 1031.9',
          subset_log_n: 14.1,
          total_log_n: 14.5,
          contribution_frac: 0.4,
        },
        {
          ion: 'HI',
          label: 'H I 1215.7',
          subset_log_n: 15.0,
          total_log_n: 15.5,
          contribution_frac: 0.6,
        },
      ],
      massFraction: 0.25,
      hasExplicitLos: true,
    });
    assert.equal(matchingLabel, 'Brushed: O VI 1031.9 40% of log N (14.10 / 14.50)');

    const hostedBadWin = formatSubsetBadgeLabel({
      activeSubsetName: 'Fallback Subset',
      brushIonLabel: 'HI 1216',
      velocityWindow: [Number.NEGATIVE_INFINITY, 10],
      selectedIonId: null,
      ionContributions: [],
      massFraction: Number.POSITIVE_INFINITY,
      hasExplicitLos: false,
    });
    assert.equal(hostedBadWin, 'Brushed: Fallback Subset');

    assert.equal(buildLosParcelsFromProfile([], 200), undefined);
    assert.equal(
      buildLosParcelsFromProfile(
        [{ s_kpc: 0, log_nh: Number.NaN, log_t: 5, log_z: -1, v_los_kms: 0 }],
        Number.NaN,
      ),
      undefined,
    );
    const parcels = buildLosParcelsFromProfile(
      [
        { s_kpc: -1e308, log_nh: -3, log_t: 5, log_z: -0.5, v_los_kms: 10, dl_kpc: -5 },
        { s_kpc: 1e308, log_nh: -3, log_t: 5, log_z: -0.5, v_los_kms: 20 },
        { s_kpc: Number.NaN, log_nh: -3, log_t: 5, log_z: -0.5, v_los_kms: 30 },
        { s_kpc: 10, log_nh: Number.POSITIVE_INFINITY, log_t: 5, log_z: -0.5, v_los_kms: 40 },
      ],
      Number.NaN,
    );
    assert.ok(parcels);
    assert.equal(parcels.length, 3);
    assert.equal(parcels[0].dl_kpc, 0.5);
    assert.equal(parcels[2].radius_kpc, 0);
    for (const p of parcels) {
      assert.ok(Number.isFinite(p.dl_kpc) && p.dl_kpc > 0);
      assert.ok(typeof p.radius_kpc === 'number' && Number.isFinite(p.radius_kpc) && p.radius_kpc >= 0);
    }

    // Caps output at 256 parcels even with > 300 valid samples
    const many = Array.from({ length: 300 }, (_, i) => ({
      s_kpc: i,
      log_nh: -3,
      log_t: 5,
      log_z: -0.5,
      v_los_kms: i - 150,
    }));
    assert.equal(buildLosParcelsFromProfile(many, 300)?.length, 256);
  });
});
