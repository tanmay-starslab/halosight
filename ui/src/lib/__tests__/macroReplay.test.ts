import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseMacroParamInputValue } from '../../components/MacroRecorderModal';
import {
  applyMacroCastSightline,
  applyMacroLabOrExportStep,
  applyMacroSetCamera,
  applyMacroSetRendering,
  type MacroReplayDeps,
} from '../macroReplay';
import type { CosmicObject, StudioState } from '../../types';

function makeStubObject(): CosmicObject {
  return {
    id: 'native-tng50-472',
    name: 'TNG50-1 Subhalo #472',
    scale: 'CGM',
    suite: 'TNG50-1',
    redshift: 0.2,
    boxSize: 300,
    unit: 'kpc',
    cells: 128000,
    description: 'Stub object',
  } as unknown as CosmicObject;
}

function makeDepsHarness() {
  const obj = makeStubObject();
  const state = {
    activeObject: obj,
    renderMode: 'volume',
    activeField: 'OVI',
    activeEmissionLine: 'Ha_6563',
    zoomHalfExtent: 150,
    ray: { impactB: 0.3, azimuthDeg: 38, inclinationDeg: 64 },
    spectraControls: { rUV: 18000, snr: 25, velWindow: 300 },
  } as unknown as StudioState;

  const calls: Record<string, unknown[]> = {
    patchStore: [],
    updateRay: [],
    updateTransfer: [],
    updateSpectraControls: [],
    setCameraPreset: [],
    setProjection: [],
    setFov: [],
    stepCamera: [],
    setCloudyModel: [],
    setSelectedIon: [],
    castRay: [],
    voigt: [],
    diskIsm: [],
    bayesian: [],
    outflows: [],
    dmHalo: [],
    igmP1d: [],
    mhd: [],
    fitsExport: [],
    voInterop: [],
    projectBibtex: [],
  };

  const deps: MacroReplayDeps = {
    getState: () => state,
    patchStore: (p) => {
      calls.patchStore.push(p);
      Object.assign(state, p);
    },
    updateRay: (p) => calls.updateRay.push(p),
    updateTransfer: (p) => calls.updateTransfer.push(p),
    updateSpectraControls: (p) => calls.updateSpectraControls.push(p),
    unitToKpcFactor: () => 1,
    setCameraPreset: (p) => calls.setCameraPreset.push(p),
    setProjection: (mode, fov) => calls.setProjection.push({ mode, fov }),
    setFov: (fov) => calls.setFov.push(fov),
    stepCamera: (s) => calls.stepCamera.push(s),
    setCloudyModel: (m) => calls.setCloudyModel.push(m),
    setSelectedIon: (ion) => calls.setSelectedIon.push(ion),
    castRay: async () => {
      calls.castRay.push(true);
    },
    findReplayObject: () => obj,
    selectAndAwaitObject: async () => true,
    getAllObjects: () => [obj],
    setAnalysisTab: () => {},
    openArchiveCollector: () => {},
    openVoigtLabWithParams: (p) => {
      calls.voigt.push(p);
    },
    openDiskIsmWithParams: (p) => {
      calls.diskIsm.push(p);
    },
    openBayesianWithParams: (p) => {
      calls.bayesian.push(p);
    },
    openOutflowsWithParams: (p) => {
      calls.outflows.push(p);
    },
    openDmHaloWithParams: (p) => {
      calls.dmHalo.push(p);
    },
    openIgmP1dWithParams: (p) => {
      calls.igmP1d.push(p);
    },
    openMhdWithParams: (p) => {
      calls.mhd.push(p);
    },
    openFitsExportWithParams: (p) => {
      calls.fitsExport.push(p);
    },
    openVoInteropWithParams: (p) => {
      calls.voInterop.push(p);
    },
    openProjectBibtexWithParams: (p) => {
      calls.projectBibtex.push(p);
    },
  };

  return { deps, calls };
}

describe('Macro PARAMS validation and replayMacroStep parameter propagation', () => {
  it('parseMacroParamInputValue rejects invalid numeric/boolean PARAMS instead of coercing to 0', () => {
    assert.equal(parseMacroParamInputValue('abc', 'integer').ok, false);
    assert.equal(parseMacroParamInputValue('12abc', 'integer').ok, false);
    assert.equal(parseMacroParamInputValue('3.5', 'integer').ok, false);
    assert.deepEqual(parseMacroParamInputValue('472', 'integer'), { ok: true, value: 472 });

    assert.equal(parseMacroParamInputValue('not-a-float', 'float').ok, false);
    assert.equal(parseMacroParamInputValue('', 'float').ok, false);
    assert.equal(parseMacroParamInputValue('Infinity', 'float').ok, false);
    assert.deepEqual(parseMacroParamInputValue('0.25', 'float'), { ok: true, value: 0.25 });

    assert.equal(parseMacroParamInputValue('maybe', 'boolean').ok, false);
    assert.deepEqual(parseMacroParamInputValue('true', 'boolean'), { ok: true, value: true });
    assert.deepEqual(parseMacroParamInputValue('false', 'boolean'), { ok: true, value: false });
  });

  it('applyMacroSetCamera applies preset, projection, fov_deg, azimuth/elevation, and distance_kpc', () => {
    const { deps, calls } = makeDepsHarness();
    const res = applyMacroSetCamera(
      {
        type: 'set_camera',
        preset: 'edge-on',
        projection: 'perspective',
        azimuth_deg: 38,
        elevation_deg: 18,
        distance_kpc: 260,
        fov_deg: 42,
      },
      deps,
    );
    assert.equal(res.applied, true);
    assert.deepEqual(calls.setCameraPreset, ['edge-on']);
    assert.deepEqual(calls.setProjection, [{ mode: 'persp', fov: 42 }]);
    assert.deepEqual(calls.updateRay, [{ azimuthDeg: 38, inclinationDeg: 72 }]);
    assert.equal(calls.stepCamera.length, 1);
    assert.deepEqual(calls.patchStore, [{ zoomHalfExtent: 130 }]);
  });

  it('applyMacroSetRendering applies cloudy_model alongside render_mode, field, and transfer', () => {
    const { deps, calls } = makeDepsHarness();
    const res = applyMacroSetRendering(
      {
        type: 'set_rendering',
        render_mode: 'volume',
        field: 'OVI',
        colormap: 'inferno',
        density_gain: 1.65,
        gamma: 0.95,
        cloudy_model: 'c23-fg20',
      },
      deps,
    );
    assert.equal(res.applied, true);
    assert.deepEqual(calls.setCloudyModel, ['c23-fg20']);
    assert.deepEqual(calls.updateTransfer, [{ colormap: 'inferno', densityGain: 1.65, gamma: 0.95 }]);
  });

  it('applyMacroCastSightline applies cloudy_model and ion before casting ray', async () => {
    const { deps, calls } = makeDepsHarness();
    const res = await applyMacroCastSightline(
      {
        type: 'cast_sightline',
        object_id: 'native-tng50-472',
        impact_kpc: 45,
        azimuth_deg: 38,
        inclination_deg: 64,
        ion: 'OVI',
        resolving_power: 18000,
        snr: 25,
        cloudy_model: 'c23-fg20',
      },
      deps,
    );
    assert.equal(res.applied, true);
    assert.deepEqual(calls.setCloudyModel, ['c23-fg20']);
    assert.deepEqual(calls.setSelectedIon, ['OVI']);
    assert.equal(calls.castRay.length, 1);
  });

  it('applyMacroLabOrExportStep forwards all recorded parameters for all 10 lab/export step types', async () => {
    const { deps, calls } = makeDepsHarness();

    await applyMacroLabOrExportStep(
      {
        type: 'fit_voigt_multiplet',
        ion: 'OVI',
        components: 3,
        v_min_kms: -250,
        v_max_kms: 250,
        resolving_power: 45000,
        snr: 30,
        tied_kinematics: false,
      },
      deps,
    );
    assert.deepEqual(calls.voigt, [
      {
        ion: 'OVI',
        components: 3,
        vMinKms: -250,
        vMaxKms: 250,
        resolvingPower: 45000,
        tiedKinematics: false,
      },
    ]);

    await applyMacroLabOrExportStep(
      {
        type: 'compute_galaxy_props',
        object_id: 'native-tng50-472',
        h2_model: 'KMT09',
        compute_ks: false,
      },
      deps,
    );
    assert.deepEqual(calls.diskIsm, [{ h2Model: 'KMT09', computeKs: false }]);

    await applyMacroLabOrExportStep(
      {
        type: 'run_bayesian_absorber',
        ion: 'CIV',
        log_n_prior: [12.5, 16.5],
        log_t_prior: [3.8, 5.4],
        n_walkers: 48,
        n_steps: 400,
        cloudy_model: 'c23-fg20',
      },
      deps,
    );
    assert.deepEqual(calls.bayesian, [
      {
        ion: 'CIV',
        logNPrior: [12.5, 16.5],
        logTPrior: [3.8, 5.4],
        nWalkers: 48,
        nSteps: 400,
        cloudyModel: 'c23-fg20',
      },
    ]);

    await applyMacroLabOrExportStep(
      {
        type: 'run_outflow_analysis',
        object_id: 'native-tng50-472',
        r_shell_kpc: 35,
        v_cut_kms: 120,
        phases: ['warm', 'hot'],
      },
      deps,
    );
    assert.deepEqual(calls.outflows, [{ rShellKpc: 35, vCutKms: 120, phases: ['warm', 'hot'] }]);

    await applyMacroLabOrExportStep(
      {
        type: 'run_dm_halo_fit',
        object_id: 'native-tng50-472',
        profile_model: 'NFW',
        r_max_kpc: 180,
      },
      deps,
    );
    assert.deepEqual(calls.dmHalo, [{ profileModel: 'NFW', rMaxKpc: 180 }]);

    await applyMacroLabOrExportStep(
      {
        type: 'run_igm_p1d',
        redshift: 2.8,
        n_skewers: 128,
        k_min_s_km: 0.002,
        k_max_s_km: 0.04,
      },
      deps,
    );
    assert.deepEqual(calls.igmP1d, [
      { redshift: 2.8, nSkewers: 128, kMinSKm: 0.002, kMaxSKm: 0.04 },
    ]);

    await applyMacroLabOrExportStep(
      {
        type: 'run_mhd_topology',
        object_id: 'native-tng50-472',
        field: 'plasma_beta',
        grid_size: 64,
        compute_rm: true,
      },
      deps,
    );
    assert.deepEqual(calls.mhd, [{ field: 'plasma_beta', gridSize: 64, computeRm: true }]);

    await applyMacroLabOrExportStep(
      {
        type: 'export_fits',
        kind: 'column',
        output_path: 'ovi_column.fits',
        field: 'OVI',
      },
      deps,
    );
    assert.deepEqual(calls.fitsExport, [
      { kind: 'column', outputPath: 'ovi_column.fits', field: 'OVI' },
    ]);

    await applyMacroLabOrExportStep(
      {
        type: 'export_votable',
        kind: 'radial_profiles',
        output_path: 'profiles.vot',
        broadcast_samp: true,
      },
      deps,
    );
    assert.deepEqual(calls.voInterop, [
      { kind: 'radial_profiles', outputPath: 'profiles.vot', broadcastSamp: true },
    ]);

    await applyMacroLabOrExportStep(
      {
        type: 'generate_bibtex',
        suite: 'TNG50-1',
        scale: 'CGM',
        cloudy_model: 'c23-fg20',
        active_overlays: ['virial_shell', 'sightline'],
      },
      deps,
    );
    assert.deepEqual(calls.projectBibtex, [
      {
        suite: 'TNG50-1',
        scale: 'CGM',
        cloudyModel: 'c23-fg20',
        activeOverlays: ['virial_shell', 'sightline'],
      },
    ]);
  });

  it('rejects malformed, unknown, array, and prototype-inherited macro step payloads safely', async () => {
    const { deps, calls } = makeDepsHarness();

    assert.equal(applyMacroSetCamera(null as never, deps).applied, false);
    assert.equal(applyMacroSetCamera([] as never, deps).applied, false);
    assert.equal(
      applyMacroSetCamera(
        {
          type: 'set_camera',
          preset: 'unknown-preset',
          projection: 'cylindrical',
          fov_deg: Number.NaN,
          azimuth_deg: Number.NaN,
          distance_kpc: -5,
        } as never,
        deps,
      ).applied,
      false,
    );
    assert.equal(calls.setCameraPreset.length, 0);
    assert.equal(calls.updateRay.length, 0);
    assert.equal(calls.patchStore.length, 0);

    // Inherited prototype fields must not be applied
    const inheritedCamera = Object.create({ preset: 'edge-on', fov_deg: 42 });
    assert.equal(applyMacroSetCamera(inheritedCamera, deps).applied, false);
    assert.equal(calls.setCameraPreset.length, 0);

    // Invalid set_rendering fields and NaN transfer patches are rejected/skipped
    assert.equal(
      applyMacroSetRendering({ type: 'set_rendering', render_mode: 'volume', field: '__proto__' }, deps)
        .applied,
      false,
    );
    assert.equal(
      applyMacroSetRendering({ type: 'set_rendering', render_mode: 'volume', field: 'BOGUS' }, deps)
        .applied,
      false,
    );
    const validRender = applyMacroSetRendering(
      {
        type: 'set_rendering',
        render_mode: 'invalid' as never,
        field: 'OVI',
        colormap: 'not-a-cmap',
        density_gain: Number.NaN,
        gamma: Infinity,
      },
      deps,
    );
    assert.equal(validRender.applied, true);
    assert.equal(calls.updateTransfer.length, 0, 'empty/invalid transfer patch must not be sent');

    // Unknown and prototype-key lab/export step types
    assert.equal(
      (await applyMacroLabOrExportStep({ type: '__proto__' } as never, deps)).applied,
      false,
    );
    assert.equal(
      (await applyMacroLabOrExportStep({ type: 'constructor' } as never, deps)).applied,
      false,
    );
    assert.equal(
      (await applyMacroLabOrExportStep({ type: 'unknown_step' } as never, deps)).applied,
      false,
    );
    assert.equal(
      (await applyMacroLabOrExportStep({ type: { bad: true } } as never, deps)).applied,
      false,
    );
    // Missing required numeric fields must return applied=false instead of throwing
    assert.equal(
      (await applyMacroLabOrExportStep({ type: 'run_igm_p1d' } as never, deps)).applied,
      false,
    );
    assert.equal(
      (
        await applyMacroLabOrExportStep(
          { type: 'export_fits', kind: 'column', output_path: 'bad\npath.fits' },
          deps,
        )
      ).applied,
      false,
    );
    // Oversized string arrays are rejected cleanly
    assert.equal(
      (
        await applyMacroLabOrExportStep(
          {
            type: 'run_outflow_analysis',
            r_shell_kpc: 35,
            v_cut_kms: 100,
            phases: Array.from({ length: 300 }, (_, i) => `p${i}`),
          },
          deps,
        )
      ).applied,
      false,
    );
    // Shallow-copy prevents caller mutation of phases array
    const phases = ['warm', 'hot'];
    const okOutflow = await applyMacroLabOrExportStep(
      {
        type: 'run_outflow_analysis',
        r_shell_kpc: 35,
        v_cut_kms: 100,
        phases,
      },
      deps,
    );
    assert.equal(okOutflow.applied, true);
    phases.push('mutated');
    assert.deepEqual((calls.outflows[0] as { phases: string[] }).phases, ['warm', 'hot']);
  });

  it('guards NaN unitToKpcFactor and AbortSignal cancellation before/after async replay steps', async () => {
    const { deps, calls } = makeDepsHarness();
    deps.unitToKpcFactor = () => Number.NaN;
    const camRes = applyMacroSetCamera(
      { type: 'set_camera', distance_kpc: 200 },
      deps,
    );
    assert.equal(camRes.applied, true);
    const patchedExtent = (calls.patchStore[0] as { zoomHalfExtent: number }).zoomHalfExtent;
    assert.equal(Number.isFinite(patchedExtent), true);

    // Pre-aborted cast_sightline must not mutate state or cast ray
    const abortedCtrl = new AbortController();
    abortedCtrl.abort();
    const preAborted = await applyMacroCastSightline(
      {
        type: 'cast_sightline',
        impact_kpc: 20,
        azimuth_deg: 10,
        inclination_deg: 45,
        ion: 'OVI',
        resolving_power: 18000,
        snr: 25,
      },
      deps,
      abortedCtrl.signal,
    );
    assert.deepEqual(preAborted, { applied: false, detail: 'Cancelled' });
    assert.equal(calls.castRay.length, 0);

    // Abort triggered during object load must prevent ray cast and state mutation
    const midCtrl = new AbortController();
    deps.selectAndAwaitObject = async () => {
      midCtrl.abort();
      return true;
    };
    const midAborted = await applyMacroCastSightline(
      {
        type: 'cast_sightline',
        object_id: 'native-tng50-472',
        impact_kpc: 20,
        azimuth_deg: 10,
        inclination_deg: 45,
        ion: 'OVI',
        resolving_power: 18000,
        snr: 25,
      },
      deps,
      midCtrl.signal,
    );
    assert.deepEqual(midAborted, { applied: false, detail: 'Cancelled' });
    assert.equal(calls.castRay.length, 0);

    // Abort triggered during object load in lab step must not open lab modal
    const labCtrl = new AbortController();
    deps.selectAndAwaitObject = async () => {
      labCtrl.abort();
      return true;
    };
    const labAborted = await applyMacroLabOrExportStep(
      {
        type: 'run_dm_halo_fit',
        object_id: 'native-tng50-472',
        profile_model: 'NFW',
        r_max_kpc: 180,
      },
      deps,
      labCtrl.signal,
    );
    assert.deepEqual(labAborted, { applied: false, detail: 'Cancelled' });
    assert.equal(calls.dmHalo.length, 0);
  });
});
