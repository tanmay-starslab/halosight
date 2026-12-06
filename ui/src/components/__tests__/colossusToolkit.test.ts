import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  COLOSSUS_PRESET_MAP,
  DEFAULT_COLOSSUS_PARAMS,
  SLIDER_DEBOUNCE_MS,
  formatColossusNumber,
} from '../ColossusToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { generateCanonicalDeckPreview, getToolkitById } from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('ColossusToolkitModal helpers and registration invariants', () => {
  it('formats finite numbers with Unicode minus and guards NaN/Inf/null', () => {
    assert.equal(formatColossusNumber(-3.456, 2), '\u22123.46');
    assert.equal(formatColossusNumber(1.234, 2), '1.23');
    assert.equal(formatColossusNumber(Number.NaN), 'N/A');
    assert.equal(formatColossusNumber(Number.POSITIVE_INFINITY), 'N/A');
    assert.equal(formatColossusNumber(null), 'N/A');
    assert.equal(formatColossusNumber(undefined), 'N/A');
  });

  it('provides physically bounded Planck18 default parameters', () => {
    assert.equal(DEFAULT_COLOSSUS_PARAMS.cosmology_name, 'planck18');
    assert.ok(DEFAULT_COLOSSUS_PARAMS.omega_m > 0.2 && DEFAULT_COLOSSUS_PARAMS.omega_m < 0.4);
    assert.ok(DEFAULT_COLOSSUS_PARAMS.sigma8 > 0.7 && DEFAULT_COLOSSUS_PARAMS.sigma8 < 0.9);
    assert.equal(DEFAULT_COLOSSUS_PARAMS.hmf_model, 'tinker08');
    assert.equal(DEFAULT_COLOSSUS_PARAMS.conc_model, 'diemer19');
    assert.ok(DEFAULT_COLOSSUS_PARAMS.gamma_accretion > 0);
  });

  it('registers ColossusToolkitModal cleanly in LabsHubModal, toolkitRegistry, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'colossus-toolkit');
    assert.ok(entry, 'colossus-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenColossusToolkit');

    const toolkitSpec = getToolkitById('colossus');
    assert.ok(toolkitSpec, 'colossus entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'colossus-toolkit');
    assert.equal(toolkitSpec.canonicalDeckFilename, 'run_colossus.py');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'colossusToolkit'/);
    assert.match(mainSrc, /onOpenColossusToolkit:\s*\(\)\s*=>\s*openColossusToolkit\(\)/);
    assert.match(mainSrc, /case\s+'colossus-toolkit':/);
    assert.ok(
      !mainSrc.includes('const dlToolkit'),
      'main.ts must not duplicate ?toolkit= routing',
    );
  });

  it('meets WCAG 2.2 AA, AbortController teardown, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/ColossusToolkitModal.ts');

    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in ColossusToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in ColossusToolkitModal.ts');

    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    assert.match(
      modalSrc,
      /\.colossus-tk-backdrop\s*\{[\s\S]*?z-index:\s*var\(--z-modal(?:,\s*\d+)?\)/,
      '.colossus-tk-backdrop must use var(--z-modal)',
    );

    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /e\.key\s*===\s*'Escape'/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
  });

  it('debounces slider input, supports deep-linked presets, avoids host path leakage, and emits valid COLOSSUS deck', () => {
    const modalSrc = src('components/ColossusToolkitModal.ts');

    // Security: no raw host filesystem path leakage
    assert.ok(
      !modalSrc.includes('python_executable'),
      'ColossusToolkitModal.ts must not reference python_executable',
    );
    assert.match(modalSrc, /python_version/);

    // Performance: slider input debounced and cleared on close()
    assert.ok(SLIDER_DEBOUNCE_MS >= 100 && SLIDER_DEBOUNCE_MS <= 500);
    assert.match(modalSrc, /scheduleDebouncedRun\(/);
    assert.match(modalSrc, /clearDebounceTimer\(/);

    // UX: deep-linked preset map + pendingPresetId fallback + select sync
    for (const id of ['planck18_cluster', 'mw_halo', 'high_z_cluster', 'wmap9_group', 'bolshoi_highz']) {
      assert.ok(COLOSSUS_PRESET_MAP[id], `Missing preset '${id}' in COLOSSUS_PRESET_MAP`);
    }
    assert.equal(COLOSSUS_PRESET_MAP.mw_halo.log10_halo_mass, 12.1);
    assert.equal(COLOSSUS_PRESET_MAP.bolshoi_highz.redshift, 2.0);
    assert.match(modalSrc, /pendingPresetId/);
    assert.match(modalSrc, /applyPresetById\(/);

    // Exported deck preview validity: 2-tuple splashbackRadius with R=R200m
    const spec = getToolkitById('colossus');
    assert.ok(spec);
    const deck = generateCanonicalDeckPreview(spec, {
      objectName: 'Abell 2744',
      scale: 'Cluster',
      redshift: 0.308,
      impactB: 1.0,
    });
    assert.ok(deck.includes('mass_defs.changeMassDefinition'));
    assert.ok(deck.includes('R_sp_kpc, _ = splashback.splashbackRadius('));
    assert.ok(deck.includes('R=R200m'));
    assert.ok(!deck.includes('R_sp, M_sp, _'));
  });

  it('supports user CSV/FITS/JSON upload, honest provenance with 1-click install, and script/JSON/CSV export', () => {
    const modalSrc = src('components/ColossusToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /\/api\/toolkits\/colossus\/upstream/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
  });
});
