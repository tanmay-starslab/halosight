import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import {
  castSightlineRay,
  isProceduralServerSnapshot,
  HOSTED_OPTION_B_PROVENANCE,
  LIVE_RUST_PROVENANCE,
  PROCEDURAL_OBJECT_PROVENANCE,
} from '../../api/coreClient';
import {
  resolveSpectraProvenanceDisplay,
  type SpectraProvenanceInput,
} from '../SpectraPane';
import type { CosmicObject, SightlineProvenanceCapsule, SpectraControls } from '../../types';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const catalogObject: CosmicObject = {
  id: 'cgm-488530',
  name: 'TNG50 Subhalo 488530',
  scale: 'CGM',
  suite: 'TNG50-1',
  redshift: 0,
  massLabel: 'log M* = 10.8',
  boxSize: 492.8,
  unit: 'kpc',
  cells: 0,
};

const localObject: CosmicObject = {
  ...catalogObject,
  id: 'native-488530',
  suite: 'ArepoTng',
  hdf5Path: '/data/cutout_488530.hdf5',
};

const controls: SpectraControls = {
  rUV: 20000,
  rEUV: 20000,
  rXray: 3000,
  snr: 30,
  velWindow: 600,
  showIntrinsic: true,
  showNoise: true,
  showVoigtFit: true,
  bandFilter: 'ALL',
};

function makeServerSpectrumResponse(overrides: Record<string, unknown>) {
  return new Response(
    JSON.stringify({
      source: 'rust-object-local',
      snapshot_source: 'rust-object:cgm-488530',
      synthetic: true,
      spectra: [
        {
          ion: 'HI',
          wave_a: 1215.67,
          band: 'UV',
          velocity_kms: [-100, 0, 100],
          flux_intrinsic: [1.0, 0.4, 1.0],
          flux_lsf: [1.0, 0.45, 1.0],
          flux_noisy: [1.0, 0.44, 1.0],
          log_n: 14.5,
          ew_a: 0.15,
          tau_max: 0.9,
          b_eff: 20.0,
        },
      ],
      los_profile: [],
      total_ms: 3.1,
      provenance: {
        cloudy_table: 'CLOUDY c17.03 FG11',
        stars_source: 'gas-proxy',
        eeos_applied: false,
        eeos_sightline_fraction: 0,
        lut_clamped_fraction: 0,
        median_log_nh: -3.2,
        median_log_t: 5.4,
        log10_total_nh_cm2: 20.1,
        redshift: 0,
        num_cells_intersected: 48,
        snapshot_format: 'Synthetic',
      },
      ...overrides,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function capsule(fmt: string): SightlineProvenanceCapsule {
  return {
    cloudy_table: 'CLOUDY c17.03 FG11',
    stars_source: 'gas-proxy',
    eeos_applied: false,
    eeos_sightline_fraction: 0,
    lut_clamped_fraction: 0,
    median_log_nh: -3.2,
    median_log_t: 5.4,
    log10_total_nh_cm2: 20.1,
    redshift: 0,
    num_cells_intersected: 48,
    snapshot_format: fmt,
  };
}

function baseDisplayInput(over: Partial<SpectraProvenanceInput> = {}): SpectraProvenanceInput {
  return {
    salsaProv: null,
    hasSpectra: true,
    retryBarVisible: false,
    lastSource: 'rust-local',
    lastProvenance: PROCEDURAL_OBJECT_PROVENANCE,
    provenanceCapsule: capsule('Synthetic'),
    serverSource: 'rust-object-local',
    serverSynthetic: true,
    isLocal: false,
    isCustomRay: false,
    hasLocalSurvey: false,
    isHostedActive: false,
    activeHosted: null,
    localSurveyCount: 0,
    spectraCount: 16,
    physB: 49.28,
    unit: 'kpc',
    ...over,
  };
}

describe('Issue #1612: honest procedural provenance for server snapshots', () => {
  it('detects procedural server snapshots from synthetic flag, rust-object-local, or Synthetic format', () => {
    assert.equal(isProceduralServerSnapshot({ synthetic: true }), true);
    assert.equal(isProceduralServerSnapshot({ serverSource: 'rust-object-local' }), true);
    assert.equal(isProceduralServerSnapshot({ provenanceCapsule: capsule('Synthetic') }), true);
    assert.equal(
      isProceduralServerSnapshot({
        serverSource: 'rust-loaded',
        synthetic: false,
        provenanceCapsule: capsule('ArepoTng'),
      }),
      false,
    );
  });

  it('castSightlineRay labels /api/spectrum procedural fallback as procedural, not Live Rust SALSA + CLOUDY', async () => {
    globalThis.fetch = (async () =>
      makeServerSpectrumResponse({
        source: 'rust-object-local',
        synthetic: true,
      })) as typeof fetch;

    const res = await castSightlineRay({
      engineMode: 'hf-cloud',
      object: catalogObject,
      ray: { impactB: 0.25, azimuthDeg: 30, inclinationDeg: 60 },
      controls,
      customRay: true,
    });

    assert.equal(res.source, 'rust-local');
    assert.equal(res.serverSource, 'rust-object-local');
    assert.equal(res.serverSynthetic, true);
    assert.equal(res.provenance, PROCEDURAL_OBJECT_PROVENANCE);
    assert.doesNotMatch(res.provenance, /Live Rust SALSA/);
  });

  it('castSightlineRay labels loaded demo-cgm (/api/ray/cast with Synthetic) as procedural, real HDF5 as live', async () => {
    globalThis.fetch = (async () =>
      makeServerSpectrumResponse({
        source: 'rust-loaded',
        snapshot_source: 'demo-cgm',
        synthetic: true,
        provenance: capsule('Synthetic'),
      })) as typeof fetch;

    const demoRes = await castSightlineRay({
      engineMode: 'rust-local',
      object: localObject,
      ray: { impactB: 0.25, azimuthDeg: 30, inclinationDeg: 60 },
      controls,
    });
    assert.equal(demoRes.serverSynthetic, true);
    assert.equal(demoRes.provenance, PROCEDURAL_OBJECT_PROVENANCE);

    globalThis.fetch = (async () =>
      makeServerSpectrumResponse({
        source: 'rust-loaded',
        snapshot_source: '/data/cutout_488530.hdf5',
        synthetic: false,
        provenance: capsule('ArepoTng'),
      })) as typeof fetch;

    const realRes = await castSightlineRay({
      engineMode: 'rust-local',
      object: localObject,
      ray: { impactB: 0.25, azimuthDeg: 30, inclinationDeg: 60 },
      controls,
    });
    assert.equal(realRes.serverSynthetic, false);
    assert.equal(realRes.provenance, LIVE_RUST_PROVENANCE);
  });

  it('sends the chosen sightline estimator and keeps the one the server used', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      const reply = makeServerSpectrumResponse({ source: 'rust-loaded', synthetic: false });
      const json = await reply.json();
      return new Response(JSON.stringify({ ...json, estimator: { id: 'nearest_cell', reason: 'requested' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const args = { engineMode: 'rust-local' as const, object: catalogObject, ray: { impactB: 0.25, azimuthDeg: 30, inclinationDeg: 60 } };
    const res = await castSightlineRay({ ...args, controls: { ...controls, estimator: 'nearest_cell' } });
    assert.equal(bodies.at(-1)?.estimator, 'nearest_cell');
    assert.equal(res.spectra[0].estimator, 'nearest_cell');
    await castSightlineRay({ ...args, controls });
    assert.equal('estimator' in bodies.at(-1)!, false);
  });

  it('SpectraPane footer shows gold Procedural object model for custom rays, fallbacks, and demo snapshots', () => {
    const fallbackView = resolveSpectraProvenanceDisplay(baseDisplayInput({ isCustomRay: false }));
    assert.equal(fallbackView.badgeText, 'Procedural object model');
    assert.equal(fallbackView.badgeColor, 'var(--gold)');
    assert.match(fallbackView.detailHtml, /Procedural fallback/);
    assert.match(fallbackView.detailTip ?? '', /Procedural object model/);
    assert.doesNotMatch(fallbackView.detailTip ?? '', /Live Rust SALSA/);

    const customRayView = resolveSpectraProvenanceDisplay(baseDisplayInput({ isCustomRay: true }));
    assert.equal(customRayView.badgeText, 'Procedural object model');
    assert.equal(customRayView.badgeColor, 'var(--gold)');
    assert.match(customRayView.detailHtml, /Custom ray \(procedural\)/);
    assert.match(customRayView.detailTip ?? '', /not simulation data/);
    assert.doesNotMatch(customRayView.detailTip ?? '', /Live Rust SALSA/);

    const demoLocalView = resolveSpectraProvenanceDisplay(
      baseDisplayInput({
        isLocal: true,
        serverSource: 'rust-loaded',
        serverSynthetic: true,
        provenanceCapsule: capsule('Synthetic'),
      }),
    );
    assert.equal(demoLocalView.badgeText, 'Procedural object model');
    assert.equal(demoLocalView.badgeColor, 'var(--gold)');
    assert.match(demoLocalView.detailHtml, /Procedural snapshot/);
    assert.doesNotMatch(demoLocalView.detailHtml, /Local HDF5/);

    const realLocalView = resolveSpectraProvenanceDisplay(
      baseDisplayInput({
        isLocal: true,
        lastProvenance: LIVE_RUST_PROVENANCE,
        serverSource: 'rust-loaded',
        serverSynthetic: false,
        provenanceCapsule: capsule('ArepoTng'),
      }),
    );
    assert.equal(realLocalView.badgeText, LIVE_RUST_PROVENANCE);
    assert.equal(realLocalView.badgeColor, 'var(--emerald)');
    assert.match(realLocalView.detailHtml, /Local HDF5/);
  });

  it('unified3d picker note distinguishes Synthetic local manifests from real loaded snapshots', () => {
    const html = readFileSync(resolve(process.cwd(), '../portals/unified3d/index.html'), 'utf8');
    assert.match(html, /isSyntheticLocal/);
    assert.match(html, /Procedural object model \(not simulation data\)/);
  });

  it('castSightlineRay tries /api/hosted/raycast first on hosted custom rays and displays Hosted Option B (HF) provenance', async () => {
    const seenUrls: string[] = [];
    globalThis.fetch = (async (u: string | URL | Request) => {
      seenUrls.push(String(u));
      return makeServerSpectrumResponse({
        source: 'hosted_option_b',
        snapshot_source: 'https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main/gas.cgs1',
        synthetic: false,
        provenance: capsule('ArepoTng'),
      });
    }) as typeof fetch;

    const res = await castSightlineRay({
      engineMode: 'hf-cloud',
      object: catalogObject,
      ray: { impactB: 0.25, azimuthDeg: 30, inclinationDeg: 60 },
      controls,
      customRay: true,
      rayEndpoints: { p0: [20, -100, 0], p1: [20, 100, 0] },
    });

    assert.equal(seenUrls.length, 1);
    assert.match(seenUrls[0], /\/api\/hosted\/raycast$/);
    assert.equal(res.source, 'rust-local');
    assert.equal(res.serverSource, 'hosted_option_b');
    assert.equal(res.serverSynthetic, false);
    assert.equal(res.provenance, HOSTED_OPTION_B_PROVENANCE);

    const hostedOptionBView = resolveSpectraProvenanceDisplay(
      baseDisplayInput({
        isLocal: false,
        isCustomRay: true,
        lastProvenance: HOSTED_OPTION_B_PROVENANCE,
        serverSource: 'hosted_option_b',
        serverSynthetic: false,
        provenanceCapsule: capsule('ArepoTng'),
      }),
    );
    assert.equal(hostedOptionBView.badgeText, HOSTED_OPTION_B_PROVENANCE);
    assert.equal(hostedOptionBView.badgeColor, 'var(--emerald)');
    assert.match(hostedOptionBView.detailHtml, /Hosted Option B \(HF\)/);
  });

  it('castSightlineRay cleanly falls back to /api/spectrum procedural preview with fallbackReason when /api/hosted/raycast returns 404', async () => {
    const seenUrls: string[] = [];
    globalThis.fetch = (async (u: string | URL | Request) => {
      const url = String(u);
      seenUrls.push(url);
      if (url.endsWith('/api/hosted/raycast')) {
        return new Response(
          JSON.stringify({
            available: false,
            source: 'hosted_option_b_unavailable',
            fallback_reason: 'No Option B CGS1 gas bundle is published on Hugging Face yet for cgm-488530.',
          }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return makeServerSpectrumResponse({
        source: 'rust-object-local',
        synthetic: true,
        provenance: capsule('Synthetic'),
      });
    }) as typeof fetch;

    const res = await castSightlineRay({
      engineMode: 'hf-cloud',
      object: catalogObject,
      ray: { impactB: 0.25, azimuthDeg: 30, inclinationDeg: 60 },
      controls,
      customRay: true,
      rayEndpoints: { p0: [20, -100, 0], p1: [20, 100, 0] },
    });

    assert.equal(seenUrls.length, 2);
    assert.match(seenUrls[0], /\/api\/hosted\/raycast$/);
    assert.match(seenUrls[1], /\/api\/spectrum$/);
    assert.equal(res.serverSynthetic, true);
    assert.equal(res.provenance, PROCEDURAL_OBJECT_PROVENANCE);
    assert.match(res.fallbackReason ?? '', /No Option B CGS1 gas bundle/);

    const fallbackView = resolveSpectraProvenanceDisplay(
      baseDisplayInput({
        isCustomRay: true,
        hostedFallbackReason: res.fallbackReason,
      }),
    );
    assert.equal(fallbackView.badgeText, 'Procedural object model');
    assert.equal(fallbackView.badgeColor, 'var(--gold)');
    assert.match(fallbackView.detailTip ?? '', /No Option B CGS1 gas bundle/);
  });
});
