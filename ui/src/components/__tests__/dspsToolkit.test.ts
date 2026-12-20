import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildDspsCsv,
  DSPS_DEFAULT_REQUEST,
  DSPS_PRESET_MAP,
  type DspsToolkitResult,
} from '../DspsToolkitModal';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { getToolkitGlassIcon, TOOLKIT_GLASS_ICONS } from '../../icons/toolkitGlassIcons';
import { normalizeToolkitId } from '../../lib/toolkitIds';
import { getToolkitById } from '../../lib/toolkitRegistry';
import { parseDeepLinkParams } from '../../lib/deepLinks';
import { labApi, type LabManifest } from '../../lib/labClient';
import { withDom } from '../../test/domHarness';
import { assertModalShell } from '../../test/modalShell';
import { DspsToolkitModal } from '../DspsToolkitModal';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('Dual-Engine DSPS / Diffstar Toolkit (UI, Icon, Registry, DeepLinks, CSV)', () => {
  it('registers dsps in toolkitIds, toolkitRegistry, LabsHubCatalog, deepLinks, and main.ts', () => {
    assert.equal(normalizeToolkitId('dsps'), 'dsps');
    assert.equal(normalizeToolkitId('dsps-toolkit'), 'dsps');
    assert.equal(normalizeToolkitId('dsps-diffstar'), 'dsps');
    assert.equal(normalizeToolkitId('diffstar'), 'dsps');

    const spec = getToolkitById('dsps');
    assert.ok(spec, 'Expected dsps in toolkitRegistry');
    assert.equal(spec.domain, 'sed-sps');
    assert.equal(spec.canonicalDeckFilename, 'run_dsps.py');

    const hubEntry = LABS_HUB_CATALOG.find((e) => e.id === 'dsps');
    assert.ok(hubEntry, 'Expected dsps in LABS_HUB_CATALOG');
    assert.equal(hubEntry.actionKey, 'onOpenDspsToolkit');

    const dl = parseDeepLinkParams('?lab=dsps');
    assert.equal(dl.lab, 'dsps');

    const mainSrc = readSrc('main.ts');
    assert.match(mainSrc, /onOpenDspsToolkit:/);
    assert.match(mainSrc, /DspsToolkitModal/);
  });

  it('provides a bespoke Glossy Prismatic-Glass icon with globally unique hstk-dsps-* defs IDs', () => {
    const raw = TOOLKIT_GLASS_ICONS.dsps;
    assert.ok(raw, 'Expected dsps icon in TOOLKIT_GLASS_ICONS');
    assert.ok(raw.includes('id="hstk-dsps-bg"'));
    assert.ok(raw.includes('id="hstk-dsps-sfh"'));
    assert.ok(raw.includes('id="hstk-dsps-grad"'));
    const sized = getToolkitGlassIcon('dsps', 32);
    assert.ok(sized.includes('width="32" height="32"'));
  });

  it('renders hints as data-tooltip, with no dot separators, native title attributes, and with light and reduced-motion rules', async () => {
    await assertModalShell({ name: 'DspsToolkitModal', create: () => new DspsToolkitModal(), tabs: 4, panels: 2, liveRegion: true, tooltips: true, themeRules: true });
  });

  it('uses copyTextToClipboard with failure reporting, toggles aria-selected on tabs, and exposes lg_eps_ms/n_time/n_wave', () => {
    const src = readSrc('components/DspsToolkitModal.ts');
    assert.ok(src.includes('copyTextToClipboard'), 'Expected copyTextToClipboard helper');
    assert.equal(
      src.includes('navigator.clipboard?.writeText'),
      false,
      'Must not call navigator.clipboard?.writeText directly',
    );
    assert.ok(
      src.includes('Clipboard unavailable: unable to copy DSPS/Diffstar BibTeX.'),
      'Expected explicit error status on clipboard failure',
    );
    assert.ok(
      src.includes("syncRovingTablistState(Array.from(overlay.querySelectorAll<HTMLButtonElement>('[data-dsps-tab]'))"),
      'Expected syncRovingTablistState update on tab click',
    );
    assert.ok(src.includes('data-param="lg_eps_ms"'), 'Expected lg_eps_ms control');
    assert.ok(src.includes('data-param="n_time"'), 'Expected n_time control');
    assert.ok(src.includes('data-param="n_wave"'), 'Expected n_wave control');
    assert.ok(src.includes('Analytical Preview'), 'Expected honest Analytical Preview badge label');
  });

  it('exports valid CSV rows with SED fluxes and analytic parameter gradients', () => {
    const sample: DspsToolkitResult = {
      ...DSPS_DEFAULT_REQUEST,
      summary: {
        t_obs_gyr: 13.1,
        luminosity_distance_mpc: 229.0,
        distance_modulus: 36.8,
        log10_mstar_formed: 10.6,
        log10_mstar_surviving: 10.4,
        sfr_now_msun_yr: 2.1,
        log10_ssfr_yr: -10.1,
        mass_weighted_age_gyr: 6.4,
        mass_weighted_lg_z_solar: -0.08,
        is_quenched: false,
        quenched_fraction_now: 0.01,
        u_minus_v_rest: 1.12,
        v_minus_j_rest: 0.84,
        dn4000: 1.38,
        log10_lbol_lsun: 10.5,
        f_dust_absorbed: 0.34,
        peak_grad_lgm_crit: 1.1,
        peak_grad_t_quench: 0.05,
        peak_grad_a_v: 1.2,
      },
      sfh_profile: [],
      sed_profile: [
        {
          wave_rest_a: 5500.0,
          wave_obs_a: 5775.0,
          log10_lnu_intrinsic: 28.9,
          log10_lnu_attenuated: 28.68,
          fnu_obs_ujy: 780.0,
          dust_atten_mag: 0.55,
          dlog10_lnu_dlgm_crit: 0.85,
          dlog10_lnu_dt_quench: 0.012,
          dlog10_lnu_da_v: -0.4,
        },
      ],
      photometry: [],
      run_dsps_py: '',
      bibtex: '',
      presets: [],
      elapsed_ms: 1.4,
    };

    const csv = buildDspsCsv(sample);
    assert.ok(csv.startsWith('wave_rest_A,wave_obs_A,'));
    assert.ok(csv.includes('dlog10Lnu_dlgm_crit,dlog10Lnu_dt_quench,dlog10Lnu_dAv'));
    assert.ok(csv.includes('5500.00,5775.00,'));
    assert.equal(Object.keys(DSPS_PRESET_MAP).length, 4);
  });

  it('forwards LabView notifications through DspsToolkitModal onNotify and wires onNotify in main.ts (happy-dom)', async () => {
    const mainSrc = readSrc('main.ts');
    const block =
      mainSrc.match(/new m\.DspsToolkitModal\(\{[\s\S]*?\}\),\s*lazyModalBase/)?.[0] ?? '';
    assert.match(
      block,
      /onNotify:\s*\(msg,\s*sub\)\s*=>\s*showToast\(msg,\s*sub\)/,
      'main.ts must wire onNotify into DspsToolkitModal',
    );

    const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;
      const origRun = labApi.run;
      const notices: Array<{ msg: string; sub?: string }> = [];

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({}), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      const manifest: LabManifest = {
        id: 'dsps',
        name: 'DSPS / Diffstar',
        summary: 'Upstream dsps lab',
        upstream: {
          package: 'dsps',
          import: 'dsps',
          citation: 'Hearin et al. 2023',
          backend_id: 'dsps',
        },
        inputs: [],
        options: [{ id: 'figure', type: 'bool', label: 'Plot', default: true }],
        actions: [
          {
            id: 'synthesize',
            label: 'Run dsps',
            entry: 'adapter.py:synthesize',
            timeout_s: 60,
            outputs: ['table:summary'],
          },
        ],
      };

      labApi.getLab = async () => ({
        manifest,
        engine: { available: true, package: 'dsps', version: '0.4.8', python: 'python3' },
      });
      labApi.getSession = async () => null;
      labApi.sessions = async () => [];
      labApi.run = async () => {
        throw new Error('dsps lab boom');
      };

      const modal = new DspsToolkitModal({
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      try {
        modal.open();
        await tick();
        document.body.querySelector<HTMLButtonElement>('#dsps-tab-lab')?.click();
        await tick();
        document.body
          .querySelector<HTMLButtonElement>('[data-lab-toolkit="dsps"] [data-lab-run="synthesize"]')
          ?.click();
        await tick();
        assert.deepEqual(notices, [{ msg: 'Run failed', sub: 'dsps lab boom' }]);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
        labApi.run = origRun;
      }
    });
  });
});
