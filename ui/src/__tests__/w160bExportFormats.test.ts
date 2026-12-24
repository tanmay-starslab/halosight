import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCatalogCsv,
  buildPaperPackageSummarySvg,
  injectPngDpi,
} from '../components/ExportModal';
import { formatAgamaProfileCsv, formatAgamaStarsCsv } from '../components/AgamaToolkitModal';
import { buildDspsCsv } from '../components/DspsToolkitModal';
import { fitsToCsv } from '../components/spectra/sightlineFit';
import { buildCsvContent, escapeCsvCell, escapeLatex } from '../lib/exportUtils';
import {
  formatLatexTable,
  formatRadialEnsembleCsv,
  formatRadialEnsembleLatex,
} from '../lib/kinematics';

describe('Wave 160B Data-Export Format Quality', () => {
  it('enforces RFC-4180 CSV escaping and finite-only numeric output across UI CSV exporters', () => {
    assert.equal(escapeCsvCell('O VI, "1032"\nline2'), '"O VI, ""1032""\nline2"');
    assert.equal(escapeCsvCell(Number.NaN), '');
    assert.equal(escapeCsvCell(Number.POSITIVE_INFINITY), '');

    const csv = buildCsvContent(
      ['ion,name', 'logN'],
      [
        ['O VI "a,b"', Number.NaN],
        ['C IV', Number.NEGATIVE_INFINITY],
      ],
    );
    assert.ok(csv.includes('"ion,name",logN'));
    assert.ok(csv.includes('"O VI ""a,b""",'));
    assert.doesNotMatch(csv, /NaN|Infinity/);

    const cat = buildCatalogCsv([
      { object: 'NGC_123, "A"', b_kpc: Number.NaN, redshift: 0.15 },
    ]);
    assert.ok(cat.csv.includes('"NGC_123, ""A"""'));
    assert.doesNotMatch(cat.csv, /NaN|Infinity/);

    const agamaStars = formatAgamaStarsCsv([
      {
        id: 1,
        component: 'disk, "thin"',
        r_kpc: 8.2,
        z_kpc: Number.NaN,
        phi_rad: 0.5,
        v_r_kms: Number.POSITIVE_INFINITY,
        v_phi_kms: 220,
        v_z_kms: 0,
        j_r_kpc_kms: 10,
        j_z_kpc_kms: 1,
        j_phi_kpc_kms: 1800,
        r_peri_kpc: 7,
        r_apo_kpc: 9,
        z_max_kpc: 0.5,
        eccentricity: 0.12,
        log10_f_j: -3.4,
        omega_r_kms_kpc: 30,
        omega_z_kms_kpc: 55,
        omega_phi_kms_kpc: 26,
        energy_kms2: -100000,
      },
    ]);
    assert.ok(agamaStars.includes('"disk, ""thin"""'));
    assert.doesNotMatch(agamaStars, /NaN|Infinity/);

    const agamaProf = formatAgamaProfileCsv([
      {
        r_kpc: 5,
        v_circ_total_kms: 210,
        v_circ_bulge_kms: 80,
        v_circ_disk_kms: 150,
        v_circ_halo_kms: Number.NaN,
        v_mean_phi_kms: 200,
        sigma_r_kms: 30,
        sigma_phi_kms: 22,
        sigma_z_kms: 18,
        sigma_z_over_sigma_r: Number.POSITIVE_INFINITY,
        beta_anisotropy: 0.2,
        phi_kms2: -120000,
        rho_total_msun_kpc3: 1e7,
        sigma_surf_msun_kpc2: 5e7,
        omega_kms_kpc: 42,
        kappa_kms_kpc: 58,
        nu_kms_kpc: 75,
      },
    ]);
    assert.doesNotMatch(agamaProf, /NaN|Infinity/);

    const dspsCsv = buildDspsCsv({
      sed_profile: [
        {
          wave_rest_a: 1500,
          wave_obs_a: 3000,
          log10_lnu_intrinsic: 28.5,
          log10_lnu_attenuated: Number.NaN,
          fnu_obs_ujy: Number.POSITIVE_INFINITY,
          dust_atten_mag: 0.4,
          dlog10_lnu_dlgm_crit: 0.1,
          dlog10_lnu_dt_quench: -0.05,
          dlog10_lnu_da_v: -0.4,
        },
      ],
    } as Parameters<typeof buildDspsCsv>[0]);
    assert.doesNotMatch(dspsCsv, /NaN|Infinity/);

    const fitCsv = fitsToCsv(
      [
        {
          ionId: 'ovi',
          label: 'O VI, "1032"',
          components: [
            {
              v: 10,
              dv: 1,
              logN: 14.2,
              dlogN: 0.05,
              logNLo: null,
              b: 25,
              db: 2,
              flags: 0,
              limit: false,
            },
          ],
          chi2Nu: 1.1,
          nPix: 200,
          R: 18000,
          lsf: 'cos_g130m_lp4',
          column: null,
          warnings: [],
          gasLogN: null,
        } as unknown as Parameters<typeof fitsToCsv>[0][number],
      ],
      ['target: QSO\nINJECTED'],
    );
    assert.equal(fitCsv.split('\n')[0], '# target: QSO INJECTED');
    assert.ok(fitCsv.includes('"O VI, ""1032"""'));
  });

  it('escapes LaTeX special characters and produces valid SVG/PNG exports', () => {
    assert.equal(
      escapeLatex('A_B & C% $1 #2 {3} ~^\\'),
      'A\\_B \\& C\\% \\$1 \\#2 \\{3\\} \\textasciitilde{}\\textasciicircum{}\\textbackslash{}',
    );

    const tex = formatLatexTable(
      { haloLabel: 'TNG50_488530 & 100%', suite: 'Illustris_TNG', bKpc: 45 },
      [
        {
          ion: 'O_VI',
          lambda0A: 1031.93,
          logN: 14.2,
          ewMa: 110,
          ewErrMa: 8,
          dv90Kms: 95,
          vCentroidKms: -12,
          logNAod: 14.18,
          saturated: false,
        },
      ],
    );
    assert.ok(tex.includes('TNG50\\_488530 \\& 100\\%'));
    assert.ok(tex.includes('O\\_VI'));
    assert.doesNotMatch(tex, /NaN|Infinity/);

    const radStats = {
      haloName: 'MW_Halo, "A"',
      ion: 'O_VI',
      logNThreshold: 13.5,
      totalRays: 10,
      totalDetected: 8,
      overallMedianLogN: 14.1,
      overallP25LogN: 13.8,
      overallP75LogN: 14.4,
      overallCoveringFraction: 0.8,
      overallFcCi68Lo: 0.65,
      overallFcCi68Hi: 0.9,
      bins: [
        {
          bMinKpc: 0,
          bMaxKpc: 50,
          nRays: 10,
          nDetected: 8,
          medianLogN: 14.1,
          p25LogN: 13.8,
          p75LogN: 14.4,
          iqrLogN: 0.6,
          coveringFraction: 0.8,
          fcCi68Lo: 0.65,
          fcCi68Hi: 0.9,
        },
      ],
    };
    const radCsv = formatRadialEnsembleCsv(radStats);
    assert.ok(radCsv.includes('"MW_Halo, ""A"""'));
    const radTex = formatRadialEnsembleLatex(radStats);
    assert.ok(radTex.includes('MW\\_Halo'));
    assert.ok(radTex.includes('O\\_VI'));

    const svg = buildPaperPackageSummarySvg(
      {
        galaxyLabel: 'Halo <A&B> "Test"',
        suite: 'TNG50',
        scale: 'CGM',
        redshift: 0.2,
        bKpc: 50,
        rVirKpc: 210,
        activeTab: 'spectra',
      },
      'light',
    );
    assert.ok(svg.includes('Halo &lt;A&amp;B&gt; &quot;Test&quot;'));
    assert.ok(svg.startsWith('<svg '));
    assert.ok(svg.endsWith('</svg>'));

    // Minimal valid 33-byte PNG header (8-byte sig + 25-byte IHDR chunk)
    const minPng = new Uint8Array(33);
    minPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const withDpi = injectPngDpi(minPng, 300);
    assert.equal(withDpi.length, 54);
    assert.equal(
      String.fromCharCode(withDpi[37], withDpi[38], withDpi[39], withDpi[40]),
      'pHYs',
    );
  });
});
