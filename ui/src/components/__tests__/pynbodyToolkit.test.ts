import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_PYNBODY_PARAMS,
  PYNBODY_PRESET_PARAMS,
  formatFinite,
  resolvePynbodyPresetParams,
} from '../PynbodyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PynbodyToolkitModal helpers and registration invariants', () => {
  it('formats finite numbers with Unicode minus and guards non-finite inputs', () => {
    assert.equal(formatFinite(-1.25), '\u22121.25');
    assert.equal(formatFinite(215.4, 1), '215.4');
    assert.equal(formatFinite(0), '0.00');
    assert.equal(formatFinite(Number.NaN), 'N/A');
    assert.equal(formatFinite(Number.POSITIVE_INFINITY), 'N/A');
    assert.equal(formatFinite(Number.NEGATIVE_INFINITY), 'N/A');
    assert.equal(formatFinite(null), 'N/A');
  });

  it('provides physically bounded default pynbody / Tangos studio parameters', () => {
    assert.equal(DEFAULT_PYNBODY_PARAMS.sim_format, 'tipsy');
    assert.equal(DEFAULT_PYNBODY_PARAMS.alignment, 'face_on');
    assert.ok(DEFAULT_PYNBODY_PARAMS.log_m200_msun >= 9.5 && DEFAULT_PYNBODY_PARAMS.log_m200_msun <= 15);
    assert.ok(DEFAULT_PYNBODY_PARAMS.bulge_fraction >= 0 && DEFAULT_PYNBODY_PARAMS.bulge_fraction <= 0.95);
    assert.ok(DEFAULT_PYNBODY_PARAMS.n_radial_bins >= 16 && DEFAULT_PYNBODY_PARAMS.n_radial_bins <= 80);
    assert.ok(DEFAULT_PYNBODY_PARAMS.n_tree_steps >= 8 && DEFAULT_PYNBODY_PARAMS.n_tree_steps <= 32);
  });

  it('registers PynbodyToolkitModal cleanly in toolkitRegistry, LabsHubModal, and main.ts', () => {
    assert.equal(normalizeToolkitId('pynbody'), 'pynbody-tangos');
    assert.equal(normalizeToolkitId('tangos'), 'pynbody-tangos');
    assert.equal(normalizeToolkitId('pynbody-tangos'), 'pynbody-tangos');

    const spec = getToolkitById('pynbody-tangos');
    assert.ok(spec, 'pynbody-tangos missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'pynbody-tangos');
    assert.equal(spec.canonicalDeckFilename, 'run_pynbody_tangos.py');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'NIHAO_MW', redshift: 0 });
    assert.ok(preview.includes('import pynbody, tangos'));

    const hubEntry = LABS_HUB_CATALOG.find((e) => e.id === 'pynbody-tangos');
    assert.ok(hubEntry, 'pynbody-tangos missing from LABS_HUB_CATALOG');
    assert.equal(hubEntry.actionKey, 'onOpenPynbodyToolkit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'pynbodyToolkit'/);
    assert.match(mainSrc, /onOpenPynbodyToolkit:\s*\(\)\s*=>\s*openPynbodyToolkit\(\)/);
    assert.match(mainSrc, /case\s+'pynbody-tangos':/);
    assert.ok(!mainSrc.includes('const dlToolkit'), 'main.ts must not duplicate ?toolkit= routing');
  });

  it('meets WCAG 2.2 AA, AbortController + generation guard, popout URL hygiene, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/PynbodyToolkitModal.ts');

    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in PynbodyToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in PynbodyToolkitModal.ts');

    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    const zMatch = modalSrc.match(/\.pynbody-tk-backdrop\s*\{[\s\S]*?z-index:\s*(\d+)/);
    assert.ok(zMatch, '.pynbody-tk-backdrop z-index rule not found');
    assert.ok(Number(zMatch[1]) <= 100, `Expected backdrop z-index <= 100, got ${zMatch[1]}`);

    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /e\.key\s*===\s*'Escape'/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /this\.requestGen/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('step'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('lab'\)/);
    assert.ok(!modalSrc.includes('python_executable'), 'UI bridge type must not reference python_executable');
    assert.match(modalSrc, /resolvePynbodyPresetParams\(options\.presetId/);
    assert.match(modalSrc, /this\.pendingPresetId/);
  });

  it('resolves built-in and server presets for deep-linked open({ presetId }) without leaking defaults', () => {
    const tng50 = resolvePynbodyPresetParams('tng50_highz_disk');
    assert.ok(tng50, 'tng50_highz_disk preset must resolve');
    assert.equal(tng50.halo_id, 104210);
    assert.equal(tng50.sim_format, 'arepo');
    assert.equal(tng50.alignment, 'edge_on');
    assert.equal(tng50.redshift, 2.0);

    const romulus = resolvePynbodyPresetParams('romulus25_etg');
    assert.ok(romulus, 'romulus25_etg preset must resolve');
    assert.equal(romulus.alignment, 'principal_axes');
    assert.equal(romulus.halo_id, 12);

    const customServer = resolvePynbodyPresetParams('custom_sim', [
      {
        id: 'custom_sim',
        params: { ...PYNBODY_PRESET_PARAMS.fire2_dwarf, halo_id: 987654, target_name: 'Custom Sim' },
      },
    ]);
    assert.ok(customServer, 'server-supplied preset must resolve');
    assert.equal(customServer.halo_id, 987654);
    assert.equal(customServer.target_name, 'Custom Sim');

    assert.equal(resolvePynbodyPresetParams('nonexistent_preset'), null);
  });
});
