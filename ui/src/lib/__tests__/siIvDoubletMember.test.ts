import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildHostedIonSpectra, type DecodedTngs, type HostedSightlineEntry } from '../../api/coreClient';
import { resolveIonAtomicConstants } from '../../components/VoigtLabModal';
import { getIonAtomicLine } from '../kinematics';
import { getLineListPreset } from '../lineListOverlay';
import type { SpectraControls } from '../../types';

// The hosted portals store Si IV as the 1402.77 A line (portals/*/index.html DATA: "Si IV 1403", f = 0.255).
// Si IV 1402.7729 A and f = 0.254: Morton (2003, ApJS 149, 205), the existing lineListOverlay.ts row.
// Gamma = 8.63e8 s^-1: the portal DATA gamma_s for this line (lineListOverlay has no Gamma).
describe('Si IV 1403 is never labelled or computed as Si IV 1394', () => {
  it('pins the 1403 atomic constants to the line-list value (Morton 2003)', () => {
    const a = getIonAtomicLine('SiIV_1403');
    assert.equal(a.lambda0A, 1402.7729);
    assert.equal(a.fOsc, 0.254);
    assert.equal(a.gammaS, 8.63e8);
    const overlay = getLineListPreset('cgm-uv').lines.find((l) => l.id === 'SiIV_1403');
    assert.equal(overlay?.lambda0A, a.lambda0A);
    assert.equal(overlay?.fOsc, a.fOsc);
  });

  it('resolves the sibling transition when the rest wavelength belongs to it', () => {
    const viaOldId = getIonAtomicLine('SiIV_1394', 1402.77);
    assert.equal(viaOldId.id, 'SiIV_1403');
    assert.equal(viaOldId.fOsc, 0.254);
    assert.equal(viaOldId.lambda0A, 1402.77);
    // Small catalogue-vs-data offsets keep the original line.
    assert.equal(getIonAtomicLine('CIV_1548', 1548.187).fOsc, 0.1899);
    assert.equal(getIonAtomicLine('SiIV_1394', 1393.755).fOsc, 0.513);
    assert.equal(resolveIonAtomicConstants('SiIV_1403', 1402.77).fOsc, 0.254);
  });

  it('labels a hosted Si IV 1402.77 line as 1403 with the 1403 oscillator strength', () => {
    const n = 64;
    const flux = new Float64Array(n).fill(1);
    flux[32] = 0.6;
    const decoded: DecodedTngs = {
      version: 2,
      vSys: 0,
      skipped: [],
      lines: { SiIV: { n, u0: -320, du: 10, rest: 1402.77, flux }, HI: { n, u0: -320, du: 10, rest: 1215.67, flux } },
    };
    const entry: HostedSightlineEntry = { id: 'test', b_kpc: 50 };
    const controls: SpectraControls = {
      rUV: 20000, rEUV: 20000, rXray: 2000, snr: 20, velWindow: 300,
      showIntrinsic: true, showNoise: true, showVoigtFit: true, bandFilter: 'ALL',
    };
    const comps = { ions: { SiIV: [{ v: 0, logN: 13, b: 20 }] }, atomic: {} } as unknown as Parameters<
      typeof buildHostedIonSpectra
    >[2];
    const { spectra } = buildHostedIonSpectra(entry, decoded, comps, controls);
    const si = spectra.find((s) => s.ionId.startsWith('SiIV'));
    assert.ok(si);
    assert.equal(si.ionId, 'SiIV_1403');
    assert.match(si.label, /1403$/);
    assert.equal(si.wavelengthA, 1402.77);
    assert.equal(getIonAtomicLine(si.ionId, si.wavelengthA).fOsc, 0.254);
    const hi = spectra.find((s) => s.ionId.startsWith('HI'));
    assert.equal(hi?.ionId, 'HI_1216');
  });
});
