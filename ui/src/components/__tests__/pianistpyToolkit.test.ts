import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { assertModalShell, assertRequestLifecycle } from '../../test/modalShell';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { getToolkitGlassIcon, TOOLKIT_GLASS_ICONS } from '../../icons/toolkitGlassIcons';
import { normalizeDeepLinkLabId } from '../../lib/deepLinks';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import {
  defaultPianistpyRequest,
  formatParticlesCsv,
  formatParticlesGadgetAscii,
  PIANISTPY_PRESET_IDS,
  resolvePianistpyPresetRequest,
  type PianistpyToolkitResponse,
  PianistpyToolkitModal,
} from '../PianistpyToolkitModal';

describe('Dual-Engine PIANISTpy Toolkit Modal & Wiring', () => {
  it('opens as an accessible dialog with 4 selectable tabs, no dot separators, no native titles and the shipped theme rules', async () => {
    await assertModalShell({ name: 'PianistpyToolkitModal', create: () => new PianistpyToolkitModal(), tabs: 4, themeRules: true, canvases: true, liveRegion: true });
  });

  it('asks the status endpoint on open, posts the run, and aborts the in-flight run on close', async () => {
    await assertRequestLifecycle({
      name: 'PianistpyToolkitModal',
      create: () => new PianistpyToolkitModal(),
      statusPath: '/api/toolkits/pianistpy/status',
      runPath: '/api/toolkits/pianistpy/run',
      runSelector: '[data-action="run"]',
      statusNotAbortable: true,
    });
  });

  it('exposes valid defaults, preset IDs, and deterministic CSV/ASCII exporters', () => {
    const req = defaultPianistpyRequest();
    assert.equal(req.preset_id, 'mw_nfw_om');
    assert.equal(req.profile, 'nfw');
    assert.equal(req.anisotropy, 'osipkov_merritt');
    assert.ok(req.r_t_kpc > 1.5 * req.r_s_kpc);
    assert.equal(PIANISTPY_PRESET_IDS.length, 4);
    const dwarf = resolvePianistpyPresetRequest('dwarf_hernquist_iso');
    assert.ok(dwarf);
    assert.equal(dwarf.profile, 'hernquist');
    assert.equal(dwarf.anisotropy, 'isotropic');
    assert.equal(dwarf.mass_msun, 1.0e9);
    const cuddeford = resolvePianistpyPresetRequest('cuspy_dehnen_cuddeford');
    assert.ok(cuddeford);
    assert.equal(cuddeford.profile, 'dehnen');
    assert.equal(cuddeford.anisotropy, 'cuddeford');
    assert.equal(cuddeford.beta_0, 0.25);
    assert.equal(resolvePianistpyPresetRequest('nonexistent_preset'), null);

    const sampleParticle = {
      id: 0,
      x_kpc: 1.5,
      y_kpc: -2.25,
      z_kpc: 3.75,
      r_kpc: 4.62,
      vx_kms: 45.0,
      vy_kms: -30.0,
      vz_kms: 12.5,
      v_r_kms: 18.2,
      v_t_kms: 52.4,
      energy_kms2: -25000.0,
      l_kpc_kms: 240.0,
      mass_msun: 1.0e9,
    };

    const csv = formatParticlesCsv([sampleParticle]);
    assert.ok(csv.startsWith('id,x_kpc,y_kpc,z_kpc,vx_kms,vy_kms,vz_kms,v_r_kms,v_t_kms,mass_msun\n'));
    assert.ok(csv.includes('1.500000,-2.250000,3.750000'));

    const mockResp = {
      profile: 'nfw',
      anisotropy: 'osipkov_merritt',
      seed: 42,
      virial: { virial_ratio_2t_over_w: 1.002, bound_fraction: 1.0 },
      particles: [sampleParticle],
    } as unknown as PianistpyToolkitResponse;
    const gadget = formatParticlesGadgetAscii(mockResp);
    assert.ok(gadget.includes('ASCII particle table (not a GADGET IC file)'));
    assert.ok(gadget.includes('Virial_2T_over_W=1.00200'));
    assert.ok(gadget.includes('1.000000e-1'));
  });

  it('registers bespoke Glossy Prismatic-Glass icon, registry metadata, deepLinks, LabsHub, and main.ts wiring', () => {
    assert.ok(TOOLKIT_GLASS_ICONS.pianistpy.includes('id="hstk-pianistpy-core"'));
    assert.ok(TOOLKIT_GLASS_ICONS.pianistpy.includes('id="hstk-pianistpy-orb"'));
    const sized = getToolkitGlassIcon('pianistpy', 28);
    assert.ok(sized.includes('width="28" height="28"'));

    const spec = getToolkitById('pianistpy');
    assert.ok(spec, 'Expected pianistpy in toolkitRegistry');
    assert.equal(spec.canonicalDeckFilename, 'run_pianistpy.py');
    assert.equal(normalizeToolkitId('pianistpy-toolkit'), 'pianistpy');
    assert.equal(normalizeDeepLinkLabId('pianistpy'), 'pianistpy');
    assert.equal(normalizeDeepLinkLabId('pianistpy-toolkit'), 'pianistpy');

    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'pianistpy');
    assert.ok(entry, 'Expected pianistpy in LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenPianistpyToolkit');

    // Source-level on purpose (main.ts wiring only): main.ts boots the whole app and cannot be imported; real behaviour covered by the Playwright smoke job.
    const mainSrc = readFileSync(resolve(process.cwd(), 'src', 'main.ts'), 'utf8');
    assert.match(mainSrc, /PianistpyToolkitModal/);
    assert.match(mainSrc, /onOpenPianistpyToolkit:/);
  });
});
