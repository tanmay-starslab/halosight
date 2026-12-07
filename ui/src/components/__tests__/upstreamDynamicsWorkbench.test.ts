import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { LAB_GLASS_ICONS, getLabGlassIcon } from '../../icons/labGlassIcons';
import {
  DYNAMICS_ENGINES,
  DYNAMICS_PRESET_IDS,
  UpstreamDynamicsWorkbenchModal,
  defaultUpstreamDynamicsRequest,
  dynamicsEnvGroupForEngine,
  formatDynamicsResultsCsv,
  resolveDynamicsPresetRequest,
} from '../UpstreamDynamicsWorkbenchModal';
import { ModalFocusTrap } from '../../lib/modalFocusTrap';
import { withDom } from '../../test/domHarness';

describe('Phase B4 Upstream Galactic Dynamics & Dark Matter Halo Workbench', () => {
  it('provides valid defaults, all 6 engines, and 4 curated presets', () => {
    const req = defaultUpstreamDynamicsRequest();
    assert.equal(req.engine, 'agama');
    assert.equal(req.workflow, 'actions');
    assert.equal(req.potential_components.length, 3);
    assert.equal(req.initial_conditions.length, 3);
    assert.equal(DYNAMICS_ENGINES.length, 8);
    assert.deepEqual(
      DYNAMICS_ENGINES.map((e) => e.id),
      ['agama', 'galax', 'gala', 'galpy', 'halox', 'colossus', 'emcee', 'dynesty'],
    );
    assert.equal(DYNAMICS_PRESET_IDS.length, 4);

    const streamPreset = resolveDynamicsPresetRequest('gd1_tidal_stream');
    assert.ok(streamPreset);
    assert.equal(streamPreset.engine, 'gala');
    assert.equal(streamPreset.workflow, 'stream');

    const hmfPreset = resolveDynamicsPresetRequest('planck18_tinker08_hmf');
    assert.ok(hmfPreset);
    assert.equal(hmfPreset.engine, 'colossus');
    assert.equal(hmfPreset.workflow, 'hmf');

    assert.equal(resolveDynamicsPresetRequest('nonexistent'), null);
  });

  it('formats deterministic CSV exports for actions, streams, and HMF results', () => {
    const baseResp = {
      engine_requested: 'agama',
      engine_used: 'agama_preview',
      engine_mode: 'builtin_preview' as const,
      upstream_version: null,
      fallback_reason: 'agama not installed',
      workflow: 'actions' as const,
      potential_components: [],
      potential_profile: [],
      orbits: [],
      actions: [
        {
          label: 'Solar_Orbit',
          j_r_kpc_kms: 12.443,
          l_z_kpc_kms: -1994.763,
          j_z_kpc_kms: 0.446,
          energy_kms2: -136181.57,
          omega_r_kms_kpc: 34.835,
          omega_phi_kms_kpc: 24.984,
          omega_z_kms_kpc: 60.482,
          r_peri_kpc: 8.0498,
          r_apo_kpc: 9.7455,
          eccentricity: 0.0953,
        },
      ],
      stream: [],
      hmf: [],
      summary: {
        v_circ_solar_kms: 227.2,
        n_orbits: 1,
        n_stream_particles: 0,
        n_hmf_bins: 0,
        max_energy_drift_rel: 1e-5,
        median_lz_kpc_kms: -1994.76,
        median_jr_kpc_kms: 12.44,
        stream_span_kpc: 0,
      },
      reproducible_script: '#!/usr/bin/env python3\n',
      bibtex: '@ARTICLE{Vasiliev2019Agama}',
    };

    const actionsCsv = formatDynamicsResultsCsv(baseResp);
    assert.ok(actionsCsv.startsWith('label,j_r_kpc_kms,l_z_kpc_kms,j_z_kpc_kms,'));
    assert.ok(actionsCsv.includes('Solar_Orbit,12.443,-1994.763,0.446'));

    const hmfCsv = formatDynamicsResultsCsv({
      ...baseResp,
      workflow: 'hmf',
      hmf: [
        {
          log10_m_msun: 12.0,
          dn_dlog10m_mpc3: 1.25e-2,
          sigma_m: 1.42,
          c_200: 8.4,
          bias: 1.15,
        },
      ],
    });
    assert.ok(hmfCsv.startsWith('log10_m_msun,dn_dlog10m_mpc3,sigma_m,c_200,bias'));
    assert.ok(hmfCsv.includes('12.0000,1.2500e-2,1.42000,8.400,1.150'));
  });

  it('is registered in Labs Hub with a prismatic glass icon and respects UI invariants', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'upstream-dynamics-workbench');
    assert.ok(entry, 'Expected upstream-dynamics-workbench in LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenUpstreamDynamicsWorkbench');
    assert.ok(LAB_GLASS_ICONS['upstream-dynamics-workbench']);
    assert.ok((getLabGlassIcon('upstream-dynamics-workbench', 28) ?? '').includes('<svg'));

    const modalSrc = readFileSync(
      resolve(process.cwd(), 'src/components/UpstreamDynamicsWorkbenchModal.ts'),
      'utf-8',
    );
    assert.equal(modalSrc.includes('title="'), false, 'Must use unified data-tooltip, never raw title=');
    assert.equal(modalSrc.includes('\u00b7'), false, 'Must not contain middle dots');
    assert.equal(modalSrc.includes('\u2022'), false, 'Must not contain bullets');
  });

  it('escapes commas, quotes, newlines, and formula prefixes in CSV export and exposes full backend controls (B4-UX-01, B4-UX-02)', () => {
    const csv = formatDynamicsResultsCsv({
      engine_requested: 'agama',
      engine_used: 'agama_preview',
      engine_mode: 'builtin_preview',
      upstream_version: null,
      fallback_reason: null,
      workflow: 'actions',
      potential_components: [],
      potential_profile: [],
      orbits: [],
      actions: [
        {
          label: 'Star, "A"\nline2',
          j_r_kpc_kms: 1.0,
          l_z_kpc_kms: -1000.0,
          j_z_kpc_kms: 0.5,
          energy_kms2: -100000.0,
          omega_r_kms_kpc: 30.0,
          omega_phi_kms_kpc: 25.0,
          omega_z_kms_kpc: 50.0,
          r_peri_kpc: 7.5,
          r_apo_kpc: 9.0,
          eccentricity: 0.09,
        },
        {
          label: '=SUM(A1:A2)',
          j_r_kpc_kms: 2.0,
          l_z_kpc_kms: -1100.0,
          j_z_kpc_kms: 0.6,
          energy_kms2: -99000.0,
          omega_r_kms_kpc: 31.0,
          omega_phi_kms_kpc: 26.0,
          omega_z_kms_kpc: 51.0,
          r_peri_kpc: 7.6,
          r_apo_kpc: 9.1,
          eccentricity: 0.09,
        },
      ],
      stream: [],
      hmf: [],
      summary: {
        v_circ_solar_kms: 220.0,
        n_orbits: 2,
        n_stream_particles: 0,
        n_hmf_bins: 0,
        max_energy_drift_rel: 1e-6,
        median_lz_kpc_kms: -1050.0,
        median_jr_kpc_kms: 1.5,
        stream_span_kpc: 0,
      },
      reproducible_script: '',
      bibtex: '',
    });
    assert.ok(csv.includes('"Star, ""A""\nline2",1.000'));
    assert.ok(csv.includes('"\'=SUM(A1:A2)",2.000'));

    const modalSrc = readFileSync(
      resolve(process.cwd(), 'src/components/UpstreamDynamicsWorkbenchModal.ts'),
      'utf-8',
    );
    assert.ok(modalSrc.includes('AbortController'));
    assert.ok(modalSrc.includes('data-udw-comp-b'));
    assert.ok(modalSrc.includes('data-udw-comp-conc'));
    assert.ok(modalSrc.includes('udw-cosmo-mdef'));
    assert.ok(modalSrc.includes('watson13'));
    assert.ok(modalSrc.includes('udw-stream-particles'));
    assert.ok(modalSrc.includes('udw-prog-mass'));
    assert.ok(modalSrc.includes('/api/upstream-dynamics/upload-ic'));
    assert.ok(modalSrc.includes('udw-export-prov'));
  });

  it('mounts in happy-dom, supports fit workflow + rotation_curve frame, and respects ModalFocusTrap Escape stacking', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            libraries: [],
            any_upstream_installed: false,
            python_version: '3.12.0',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      try {
        const modal = new UpstreamDynamicsWorkbenchModal();
        modal.open({ skipAutoRun: true });
        assert.equal(modal.isOpen(), true);

        const fitBtn = modal.el.querySelector<HTMLButtonElement>('[data-udw-wf="fit"]');
        assert.ok(fitBtn, 'fit workflow button must exist');
        fitBtn.click();

        assert.ok(modal.el.querySelector('#udw-nwalkers'), 'n_walkers input must render in fit workflow');
        assert.ok(modal.el.querySelector('#udw-nlive'), 'n_live input must render in fit workflow');
        const frameSel = modal.el.querySelector<HTMLSelectElement>('#udw-ic-frame');
        assert.ok(
          frameSel && Array.from(frameSel.options).some((o) => o.value === 'rotation_curve'),
          'rotation_curve frame option must exist',
        );

        // Topmost modal Escape stacking: child trap absorbs Escape, parent stays open
        const childEl = document.createElement('div');
        const childBtn = document.createElement('button');
        childEl.appendChild(childBtn);
        document.body.appendChild(childEl);
        let childClosed = false;
        const childTrap = new ModalFocusTrap(childEl, {
          onEscape: () => {
            childClosed = true;
            childTrap.deactivate();
          },
        });
        childTrap.activate();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(childClosed, true, 'topmost child modal must receive Escape');
        assert.equal(modal.isOpen(), true, 'underlying dynamics modal must remain open when child handles Escape');

        // Next Escape closes dynamics modal itself
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(modal.isOpen(), false, 'dynamics modal must close on Escape when topmost');

        childTrap.destroy();
        childEl.remove();
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('maps engines to managed uv env groups and renders honest Analytical Preview badge with 1-click install', async () => {
    assert.equal(dynamicsEnvGroupForEngine('galpy'), 'dyn');
    assert.equal(dynamicsEnvGroupForEngine('gala'), 'dyn');
    assert.equal(dynamicsEnvGroupForEngine('emcee'), 'cgm');
    assert.equal(dynamicsEnvGroupForEngine('dynesty'), 'cgm');
    assert.equal(dynamicsEnvGroupForEngine('galax'), 'jax');
    assert.equal(dynamicsEnvGroupForEngine('agama'), null);

    await withDom(async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/upstream-dynamics/status')) {
          return new Response(
            JSON.stringify({
              python_version: '3.12.7',
              any_upstream_installed: false,
              libraries: [
                { name: 'galpy', installed: false, version: null, role: 'Orbits', capabilities: [], install_hint: 'pip install galpy' },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            engine_requested: 'galpy',
            engine_used: 'builtin_preview',
            engine_mode: 'builtin_preview',
            workflow: 'orbit',
            fallback_reason: 'galpy not installed',
            potential_profile: [],
            orbits: [],
            actions: [],
            python_script: 'import galpy\n',
            bibtex: '@article{Bovy2015}',
            provenance: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      try {
        const modal = new UpstreamDynamicsWorkbenchModal();
        modal.open();
        await new Promise((r) => setTimeout(r, 30));
        const galpyBtn = document.querySelector<HTMLButtonElement>('[data-udw-engine="galpy"]');
        galpyBtn?.click();
        await new Promise((r) => setTimeout(r, 20));
        const panelText = document.querySelector('.udw-panel')?.textContent ?? '';
        assert.match(panelText, /Analytical Preview \(galpy\)/);
        assert.doesNotMatch(panelText, /BUILTIN PREVIEW/);
        const installBtn = document.querySelector<HTMLButtonElement>('#udw-install-env');
        assert.ok(installBtn, 'expected 1-click uv install button for uninstalled galpy engine');
        assert.match(installBtn.textContent ?? '', /Install galpy \(uv dyn\)/);
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
