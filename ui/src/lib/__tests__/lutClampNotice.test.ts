import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { castCompoundRay } from '../../api/coreClient';
import {
  buildLutClampNotice,
  formatLutOutOfRangeAxes,
  parseCompoundRayDiagnostics,
} from '../lutClampNotice';
import type { SightlineAnomalyFlag, SightlineProvenanceCapsule } from '../../types';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function makeCapsule(
  overrides: Partial<SightlineProvenanceCapsule> = {},
): SightlineProvenanceCapsule {
  return {
    cloudy_table: 'CLOUDY c17.03 / FG11',
    stars_source: 'gas-proxy',
    eeos_applied: false,
    eeos_sightline_fraction: 0,
    lut_clamped_fraction: 0,
    lut_z_clamped: false,
    lut_out_of_range: {
      z_clamped: false,
      frac_path_z: 0,
      frac_path_nh_low: 0,
      frac_path_nh_high: 0,
      frac_path_t_low: 0,
      frac_path_t_high: 0,
      frac_path_z_met_low: 0,
      frac_path_z_met_high: 0,
      frac_path_any: 0,
    },
    median_log_nh: -3.2,
    median_log_t: 5.1,
    log10_total_nh_cm2: 19.4,
    redshift: 0.5,
    num_cells_intersected: 40,
    snapshot_format: 'ArepoTng',
    ...overrides,
  };
}

describe('lutClampNotice', () => {
  it('stays hidden for unclamped rays', () => {
    const notice = buildLutClampNotice(makeCapsule(), []);
    assert.equal(notice.visible, false);
    assert.equal(notice.badgeLabel, '');
    assert.deepEqual(notice.axesSummary, []);
  });

  it('surfaces a compound-ray z-clamp warning even when cell fraction is below 5%', () => {
    const cap = makeCapsule({
      lut_clamped_fraction: 0.025,
      lut_z_clamped: true,
      lut_out_of_range: {
        z_clamped: true,
        frac_path_z: 0.03,
        frac_path_nh_low: 0,
        frac_path_nh_high: 0,
        frac_path_t_low: 0,
        frac_path_t_high: 0,
        frac_path_z_met_low: 0,
        frac_path_z_met_high: 0,
        frac_path_any: 0.03,
      },
    });
    const anomalies: SightlineAnomalyFlag[] = [
      {
        kind: 'LutBoundaryClamped',
        severity: 'warning',
        summary:
          '3% of sightline path clamped at CLOUDY c17.03 LUT boundary; UV background redshift outside z = 0 to 3 held at the table edge',
      },
    ];
    const notice = buildLutClampNotice(cap, anomalies, { isCompound: true });
    assert.equal(notice.visible, true);
    assert.equal(notice.severity, 'warning');
    assert.equal(notice.badgeLabel, 'Compound LUT z-clamped');
    assert.equal(notice.tooltipTitle, 'Compound-Ray CLOUDY LUT Clamping');
    assert.ok(notice.axesSummary.includes('z edge (3.0% path)'));
    assert.ok(notice.tooltipLines.some((l) => l.includes('Path-weighted clamped: 3.0%')));
  });

  it('reports per-axis path-weighted fractions when density/temperature/metallicity clamp', () => {
    const cap = makeCapsule({
      lut_clamped_fraction: 0.15,
      lut_out_of_range: {
        z_clamped: false,
        frac_path_z: 0,
        frac_path_nh_low: 0.22,
        frac_path_nh_high: 0,
        frac_path_t_low: 0,
        frac_path_t_high: 0.08,
        frac_path_z_met_low: 0.004,
        frac_path_z_met_high: 0,
        frac_path_any: 0.3,
      },
    });
    const axes = formatLutOutOfRangeAxes(cap.lut_out_of_range);
    assert.deepEqual(axes, ['nH low 22%', 'T high 8.0%', 'Z low <1%']);

    const notice = buildLutClampNotice(cap, []);
    assert.equal(notice.visible, true);
    assert.equal(notice.severity, 'warning');
    assert.equal(notice.badgeLabel, 'LUT clamped 30%');
    assert.ok(notice.tooltipLines.some((l) => l.includes('nH low 22%')));
  });

  it('parses compound-ray response payloads into typed provenance and anomalies', () => {
    const cap = makeCapsule({ lut_z_clamped: true });
    const parsed = parseCompoundRayDiagnostics({
      provenance: cap,
      anomalies: [
        {
          kind: 'LutBoundaryClamped',
          severity: 'warning',
          summary: 'UV background redshift outside z = 0 to 3',
        },
      ],
    });
    assert.equal(parsed.provenanceCapsule?.lut_z_clamped, true);
    assert.equal(parsed.anomalies.length, 1);
    assert.equal(parsed.anomalies[0]?.kind, 'LutBoundaryClamped');

    assert.deepEqual(parseCompoundRayDiagnostics(null), {
      provenanceCapsule: null,
      anomalies: [],
    });
  });

  it('castCompoundRay forwards provenanceCapsule, anomalies, and cosmology from /api/raycast/compound', async () => {
    const cap = makeCapsule({ lut_z_clamped: true, lut_clamped_fraction: 1.0 });
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          z_start: 3.5,
          z_end: 3.1,
          total_length_kpc: 12000,
          delta_x: 0.04,
          num_segments: 3,
          provenance: cap,
          anomalies: [
            {
              kind: 'LutBoundaryClamped',
              severity: 'warning',
              summary: '100% of sightline path clamped at CLOUDY c17.03 LUT boundary',
            },
          ],
          cosmology: { h0_kms_mpc: 67.74, omega_m: 0.3089, omega_l: 0.6911 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const res = await castCompoundRay({ z_start: 3.5, n_segments: 3 });
    assert.equal(res.z_start, 3.5);
    assert.equal(res.provenanceCapsule?.lut_z_clamped, true);
    assert.equal(res.anomalies.length, 1);
    assert.equal(res.cosmology?.h0_kms_mpc, 67.74);

    const notice = buildLutClampNotice(res.provenanceCapsule, res.anomalies, {
      isCompound: true,
    });
    assert.equal(notice.visible, true);
    assert.equal(notice.badgeLabel, 'Compound LUT z-clamped');
  });

  it('ignores NaN, Infinity, -Infinity, negative, and non-numeric fractions in formatLutOutOfRangeAxes', () => {
    assert.deepEqual(formatLutOutOfRangeAxes(undefined), []);
    assert.deepEqual(formatLutOutOfRangeAxes(null), []);
    assert.deepEqual(formatLutOutOfRangeAxes('bad' as unknown as null), []);
    assert.deepEqual(formatLutOutOfRangeAxes([] as unknown as null), []);

    assert.deepEqual(
      formatLutOutOfRangeAxes({
        z_clamped: 'false' as unknown as boolean,
        frac_path_z: Infinity,
        frac_path_nh_low: NaN,
        frac_path_nh_high: -0.2,
        frac_path_t_low: -Infinity,
        frac_path_t_high: '0.5' as unknown as number,
        frac_path_z_met_low: 1.4,
        frac_path_z_met_high: 0,
        frac_path_any: NaN,
      }),
      ['Z low 100%'],
    );

    assert.deepEqual(
      formatLutOutOfRangeAxes({
        z_clamped: true,
        frac_path_z: -0.1,
        frac_path_nh_low: 0,
        frac_path_nh_high: 0,
        frac_path_t_low: 0,
        frac_path_t_high: 0,
        frac_path_z_met_low: 0,
        frac_path_z_met_high: 0,
        frac_path_any: 0,
      }),
      ['z edge clamped'],
    );
  });

  it('handles NaN/Infinity/negative/overshoot fractions and malformed inputs in buildLutClampNotice', () => {
    // Infinity path fraction must not fabricate a 100% warning notice.
    const infCap = makeCapsule({
      lut_clamped_fraction: 0,
      lut_out_of_range: {
        z_clamped: false,
        frac_path_z: 0,
        frac_path_nh_low: 0,
        frac_path_nh_high: 0,
        frac_path_t_low: 0,
        frac_path_t_high: 0,
        frac_path_z_met_low: 0,
        frac_path_z_met_high: 0,
        frac_path_any: Infinity,
      },
    });
    assert.equal(buildLutClampNotice(infCap, []).visible, false);

    // Negative/NaN path fraction falls back cleanly to valid cell fraction.
    const negPathCap = makeCapsule({
      lut_clamped_fraction: 0.2,
      lut_out_of_range: {
        z_clamped: false,
        frac_path_z: 0,
        frac_path_nh_low: 0,
        frac_path_nh_high: 0,
        frac_path_t_low: 0,
        frac_path_t_high: 0,
        frac_path_z_met_low: 0,
        frac_path_z_met_high: 0,
        frac_path_any: -0.5,
      },
    });
    const negNotice = buildLutClampNotice(negPathCap, []);
    assert.equal(negNotice.visible, true);
    assert.equal(negNotice.severity, 'info');
    assert.equal(negNotice.badgeLabel, 'LUT clamped 20%');
    assert.ok(negNotice.tooltipLines.includes('Clamped cells: 20.0%'));

    // Finite overshoot > 1 clamps cleanly to 100%.
    const overCap = makeCapsule({
      cloudy_table: '',
      lut_clamped_fraction: 1.5,
      lut_out_of_range: {
        z_clamped: false,
        frac_path_z: 0,
        frac_path_nh_low: 0,
        frac_path_nh_high: 0,
        frac_path_t_low: 0,
        frac_path_t_high: 0,
        frac_path_z_met_low: 0,
        frac_path_z_met_high: 0,
        frac_path_any: 2.3,
      },
    });
    const overNotice = buildLutClampNotice(overCap, []);
    assert.equal(overNotice.visible, true);
    assert.equal(overNotice.severity, 'warning');
    assert.equal(overNotice.badgeLabel, 'LUT clamped 100%');
    assert.ok(overNotice.tooltipLines.includes('Path-weighted clamped: 100.0% (cells: 100.0%)'));
    assert.ok(!overNotice.tooltipLines.some((l) => l.startsWith('Table:')));

    // Null/non-object cap, anomalies, opts, and sparse anomaly elements must not throw.
    assert.equal(
      buildLutClampNotice(
        'bad' as unknown as null,
        null as unknown as SightlineAnomalyFlag[],
        null as unknown as undefined,
      ).visible,
      false,
    );
    const sparseFlagNotice = buildLutClampNotice(
      null,
      [
        null as unknown as SightlineAnomalyFlag,
        undefined as unknown as SightlineAnomalyFlag,
        { kind: 'LutBoundaryClamped', severity: 'critical', summary: '   ' },
      ],
    );
    assert.equal(sparseFlagNotice.visible, true);
    assert.equal(sparseFlagNotice.severity, 'warning');
    assert.equal(sparseFlagNotice.badgeLabel, 'LUT clamped 0.0%');
    assert.deepEqual(sparseFlagNotice.tooltipLines, []);
  });

  it('respects exact visibility and severity thresholds (0.05 and 0.25)', () => {
    assert.equal(buildLutClampNotice(makeCapsule({ lut_clamped_fraction: 0.05 }), []).visible, false);
    const at25 = buildLutClampNotice(makeCapsule({ lut_clamped_fraction: 0.25 }), []);
    assert.equal(at25.visible, true);
    assert.equal(at25.severity, 'info');
    const above25 = buildLutClampNotice(makeCapsule({ lut_clamped_fraction: 0.26 }), []);
    assert.equal(above25.visible, true);
    assert.equal(above25.severity, 'warning');
  });

  it('filters malformed provenance and anomaly entries in parseCompoundRayDiagnostics', () => {
    assert.deepEqual(parseCompoundRayDiagnostics([]), {
      provenanceCapsule: null,
      anomalies: [],
    });
    assert.deepEqual(parseCompoundRayDiagnostics(new Date()), {
      provenanceCapsule: null,
      anomalies: [],
    });
    assert.equal(parseCompoundRayDiagnostics({ provenance: new Map(), anomalies: [] }).provenanceCapsule, null);
    const parsed = parseCompoundRayDiagnostics({
      provenance: [],
      anomalies: [
        null,
        undefined,
        'oops',
        [],
        {},
        { kind: '' },
        { kind: 'LutBoundaryClamped', severity: 'warning', summary: 'clamped' },
      ],
    });
    assert.equal(parsed.provenanceCapsule, null);
    assert.equal(parsed.anomalies.length, 1);
    assert.equal(parsed.anomalies[0]?.kind, 'LutBoundaryClamped');
  });
});
