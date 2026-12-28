import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  HOSTED_CELLS_PROVENANCE,
  LIVE_RUST_PROVENANCE,
  PROCEDURAL_OBJECT_PROVENANCE,
  type HostedSightlineMeta,
} from '../api/coreClient';
import {
  resolveSpectraProvenanceDisplay,
  type SpectraProvenanceInput,
} from '../components/SpectraPane';
import { resolveSpectraCursor } from '../lib/cursorState';
import { customRayOutcome, customRaySupport } from '../lib/customRays';
import type { CosmicObject, SightlineProvenanceCapsule } from '../types';

function makeCapsule(fmt: string): SightlineProvenanceCapsule {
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
    num_cells_intersected: 64,
    snapshot_format: fmt,
  };
}

function makeHostedMeta(sid: string, bKpc = 42.5): HostedSightlineMeta {
  return {
    sid,
    bKpc,
    azimuthDeg: 30,
    inclinationDeg: 65,
    orientation: 'custom',
    vSys: 0,
    totalComponents: 4,
    catalogSize: 1,
    sightlineIndex: 0,
    entryIds: [sid],
    entries: [],
    provenanceLabel: `${HOSTED_CELLS_PROVENANCE} custom ray`,
    cacheStatus: 'HOSTED-CELLS',
    componentsByIonId: {},
  };
}

function baseProvenanceInput(over: Partial<SpectraProvenanceInput> = {}): SpectraProvenanceInput {
  return {
    salsaProv: null,
    hasSpectra: true,
    retryBarVisible: false,
    lastSource: 'rust-local',
    lastProvenance: HOSTED_CELLS_PROVENANCE,
    provenanceCapsule: makeCapsule('ArepoTng'),
    serverSource: 'hosted_option_b',
    serverSynthetic: false,
    isLocal: false,
    isCustomRay: true,
    hasLocalSurvey: false,
    isHostedActive: false,
    activeHosted: makeHostedMeta('cust_0123456789', 42.5),
    localSurveyCount: 0,
    spectraCount: 16,
    physB: 42.5,
    unit: 'kpc',
    ...over,
  };
}

describe('Wave 165B: Hosted Option B custom sightline provenance & UX', () => {
  it('displays honest hosted-cells provenance badge and preserves custom rayId', () => {
    const view = resolveSpectraProvenanceDisplay(baseProvenanceInput());
    assert.equal(view.badgeText, HOSTED_CELLS_PROVENANCE);
    assert.equal(view.badgeColor, 'var(--emerald)');
    assert.equal(view.rayId, 'cust_0123456789');
    assert.doesNotMatch(view.detailHtml, /simulation cells/, 'the badge beside it already names the source');
    assert.match(view.detailHtml, /42\.5 kpc/);
    assert.match(view.detailTipTitle ?? '', /^Hosted simulation cells/);
    assert.match(`${view.badgeTip} ${view.detailTip}`, /own gas cells, published on Hugging Face/);
    assert.doesNotMatch(JSON.stringify(view), /Option B|\(HF/);
  });

  it('distinguishes Hosted Option B vs Local Snapshot vs Precomputed Catalog vs Procedural fallback', () => {
    const localView = resolveSpectraProvenanceDisplay(
      baseProvenanceInput({
        isLocal: true,
        isCustomRay: false,
        lastProvenance: LIVE_RUST_PROVENANCE,
        serverSource: 'rust-loaded',
        serverSynthetic: false,
      }),
    );
    assert.equal(localView.badgeText, LIVE_RUST_PROVENANCE);
    assert.match(localView.detailHtml, /Local HDF5/);

    const catalogView = resolveSpectraProvenanceDisplay(
      baseProvenanceInput({
        isLocal: false,
        isCustomRay: false,
        isHostedActive: true,
        lastSource: 'hf-cloud',
        lastProvenance: 'THOR / CLOUDY c17.03 (stored spectra)',
        serverSource: null,
        activeHosted: makeHostedMeta('ray_0042', 68.0),
      }),
    );
    assert.match(catalogView.badgeText, /THOR \+ CLOUDY c17\.03/);
    assert.equal(catalogView.rayId, 'ray_0042');

    const proceduralView = resolveSpectraProvenanceDisplay(
      baseProvenanceInput({
        isLocal: false,
        isCustomRay: true,
        lastProvenance: PROCEDURAL_OBJECT_PROVENANCE,
        serverSource: 'rust-object-local',
        serverSynthetic: true,
        provenanceCapsule: makeCapsule('Synthetic'),
        hostedFallbackReason: 'No Option B bundle published yet',
      }),
    );
    assert.equal(proceduralView.badgeText, 'Procedural object model');
    assert.equal(proceduralView.badgeColor, 'var(--gold)');
    assert.match(proceduralView.detailTip ?? '', /No Option B bundle published yet/);
  });

  it('allows custom raycasting on hosted CGM catalog galaxies without local-only refusal', () => {
    const hostedGalaxy: CosmicObject = {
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
    const support = customRaySupport(hostedGalaxy);
    assert.equal(support.ok, true);
    assert.match(support.text, /hosted simulation cells/);
    assert.doesNotMatch(support.text, /needs to be loaded locally/i);

    const outcome = customRayOutcome({
      source: 'rust-local',
      serverSource: 'hosted_option_b',
      serverSynthetic: false,
      provenanceCapsule: makeCapsule('ArepoTng'),
    });
    assert.equal(outcome.ok, true);
    assert.match(outcome.message, /hosted simulation cells/);
  });

  it('preserves #2178 semantic cursors for zoomed pan, hover crosshair, caliper handle, and markers', () => {
    assert.equal(resolveSpectraCursor({ inPlot: true }), 'crosshair');
    assert.equal(resolveSpectraCursor({ canPan: true, inPlot: true }), 'grab');
    assert.equal(resolveSpectraCursor({ panning: true, canPan: true, inPlot: true }), 'grabbing');
    assert.equal(resolveSpectraCursor({ handleActive: true, inPlot: true }), 'col-resize');
    assert.equal(resolveSpectraCursor({ hoveringMarker: true, canPan: true }), 'pointer');
    assert.equal(resolveSpectraCursor({}), 'default');
  });

  it('SpectraPane wires Undo/Redo/Reset Zoom toolbar controls, focus-scoped shortcuts, and non-blocking Option B loading', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/SpectraPane.ts'), 'utf8');
    // Toolbar controls
    assert.match(src, /data-slot="spectra-history-undo"/);
    assert.match(src, /data-slot="spectra-history-redo"/);
    assert.match(src, /data-slot="spectra-reset-zoom"/);
    // Focus-scoped shortcuts with editable-target guard
    assert.match(src, /matchSpectraHistoryShortcut\(e\)/);
    assert.match(src, /this\.el\.contains\(activeEl\)/);
    assert.match(src, /isEditableShortcutTarget\(e\.target\)/);
    // Non-blocking Option B loading label on #2180 computing pill
    // the pill must not promise Option B cells before the response says what was cast
    assert.match(src, /'Casting custom ray…'/);
    assert.doesNotMatch(src, /Raycasting Option B \(HF\)…/);
    assert.match(src, /data-slot="spectra-loading-hairline"/);
    assert.match(src, /data-slot="spectra-computing-pill"/);
    // Hosted Option B custom ray meta does not force local-only cacheStatus
    assert.match(src, /cacheStatus:\s*hostedCustom \? hostedCustom\.cacheStatus : 'LOCAL-SURVEY'/);
    // hosted custom-ray label and cache status come from the cast response, not the object type
    assert.match(src, /this\.buildLocalSurveyHostedMeta\(activeEntry, activeIdx, customRayOutcome\(res\)\.cells \?\? null\)/);
    // Shift+Drag velocity brush maps through zoomed [vMin, vMax] viewport
    assert.match(src, /vMin:\s*number;\s*\n\s*vMax:\s*number;/);
    assert.match(src, /drag\.vMin \+ localFrac \* \(drag\.vMax - drag\.vMin\)/);
    // Sightline transitions flush wheel history and record a snapshot so Undo stays on the active sightline
    assert.match(
      src,
      /this\.flushPendingWheelHistory\(\);\s*\n\s*store\.selectSightline\(nextSid, rayPatch\);\s*\n\s*this\.recordHistorySnapshot\(\);/,
    );
  });
});
