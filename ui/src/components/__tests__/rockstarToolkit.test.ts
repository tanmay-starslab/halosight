import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_ROCKSTAR_PARAMS,
  formatFinite,
  resolveAppliedPresetParams,
} from '../RockstarToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('RockstarToolkitModal helpers and registration invariants', () => {
  it('formats finite numbers with Unicode minus and guards non-finite inputs', () => {
    assert.equal(formatFinite(-1.25), '\u22121.25');
    assert.equal(formatFinite(0.036, 3), '0.036');
    assert.equal(formatFinite(Number.NaN), 'N/A');
    assert.equal(formatFinite(Number.POSITIVE_INFINITY), 'N/A');
    assert.equal(formatFinite(null), 'N/A');
  });

  it('provides physically bounded default ROCKSTAR 6D halo finder parameters', () => {
    assert.equal(DEFAULT_ROCKSTAR_PARAMS.mass_definition, 'vir');
    assert.ok(DEFAULT_ROCKSTAR_PARAMS.log_host_mass >= 8.5 && DEFAULT_ROCKSTAR_PARAMS.log_host_mass <= 15.8);
    assert.ok(DEFAULT_ROCKSTAR_PARAMS.fof_linking_length >= 0.12 && DEFAULT_ROCKSTAR_PARAMS.fof_linking_length <= 0.50);
    assert.ok(DEFAULT_ROCKSTAR_PARAMS.fof_fraction >= 0.25 && DEFAULT_ROCKSTAR_PARAMS.fof_fraction <= 0.92);
    assert.ok(DEFAULT_ROCKSTAR_PARAMS.n_particles >= 300 && DEFAULT_ROCKSTAR_PARAMS.n_particles <= 3600);
  });

  it('registers RockstarToolkitModal cleanly in LabsHubModal, toolkitRegistry, and main.ts without duplicate ?toolkit= routing', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'rockstar-toolkit');
    assert.ok(entry, 'rockstar-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenRockstarToolkit');

    assert.equal(normalizeToolkitId('rockstar-trees'), 'rockstar');
    assert.equal(normalizeToolkitId('consistent-trees'), 'rockstar');
    const toolkitSpec = getToolkitById('rockstar');
    assert.ok(toolkitSpec, 'rockstar entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'rockstar-toolkit');

    const preview = generateCanonicalDeckPreview(toolkitSpec, {
      objectName: 'TNG50_Subhalo_0',
      scale: 'CGM',
      redshift: 0.2,
    });
    assert.ok(preview.includes('rockstar.cfg'));
    assert.ok(preview.includes('FOF_LINKING_LENGTH'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'rockstarToolkit'/);
    assert.match(mainSrc, /onOpenRockstarToolkit:\s*\(\)\s*=>\s*openRockstarToolkit\(\)/);
    assert.match(mainSrc, /case\s+'rockstar-toolkit':/);
    assert.ok(
      !mainSrc.includes('const dlToolkit'),
      'main.ts must not duplicate ?toolkit= routing outside workspaceRouter.getActiveToolkit()',
    );
  });

  it('meets WCAG 2.2 AA, AbortController teardown, popout URL hygiene, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/RockstarToolkitModal.ts');

    // Zero dot separators
    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in RockstarToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in RockstarToolkitModal.ts');

    // Zero raw $...$ LaTeX in canvas fillText()
    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    // Backdrop z-index must use the unified --z-modal token so Command Palette, DnD, and Toasts stack above it
    assert.match(
      modalSrc,
      /\.rockstar-tk-backdrop\s*\{[\s\S]*?z-index:\s*var\(--z-modal(?:,\s*\d+)?\)/,
      '.rockstar-tk-backdrop must use var(--z-modal)',
    );

    // Keyboard accessibility, tablist ARIA, Dual-Engine badge, and XSS escaping
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /e\.key\s*===\s*'Escape'/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);

    // AbortController + requestGen guard + close() teardown + popout URL cleanup
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /this\.requestGen/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('step'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('lab'\)/);

    // No raw host path fields or broken preset_id self-comparison gate
    assert.ok(!modalSrc.includes('rockstar_binary_path'));
    assert.ok(!modalSrc.includes('consistent_trees_path'));
    assert.ok(!modalSrc.includes('matched.id !== this.params.preset_id'));
  });

  it('applies deep-linked / pre-load preset parameters unconditionally when applyPresetId matches', () => {
    const comaParams = {
      ...DEFAULT_ROCKSTAR_PARAMS,
      title: 'Coma-Like Massive Cluster',
      preset_id: 'coma_cluster',
      log_host_mass: 15.1,
      concentration: 4.2,
      n_subhalos: 18,
    };
    const presets = [
      { id: 'mw_lstar', params: { ...DEFAULT_ROCKSTAR_PARAMS } },
      { id: 'coma_cluster', params: comaParams },
    ];

    const resolved = resolveAppliedPresetParams(presets, 'coma_cluster');
    assert.ok(resolved);
    assert.equal(resolved.preset_id, 'coma_cluster');
    assert.equal(resolved.log_host_mass, 15.1);
    assert.equal(resolved.concentration, 4.2);
    assert.notEqual(resolved, comaParams, 'should return a fresh shallow copy');

    assert.equal(resolveAppliedPresetParams(presets, 'unknown_preset'), null);
    assert.equal(resolveAppliedPresetParams(presets, undefined), null);
  });

  it('supports user CSV/TSV/JSON/FITS/HDF5 upload, honest external-binary provenance, upstream inspection, and CSV/JSON export', () => {
    const modalSrc = src('components/RockstarToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /data-action="upload-file"/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /envGroup:\s*null/);
    assert.match(modalSrc, /backendId:\s*'rockstar'/);
    assert.doesNotMatch(modalSrc, /probeToolkitEnvReady\('dyn'/);
    assert.doesNotMatch(modalSrc, /\/api\/toolkits\/halotools\/upstream/);
    assert.match(modalSrc, /\/api\/upstream\/inspect/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /data-action="install-env"/);
    assert.match(modalSrc, /data-action="run-upstream"/);
    assert.match(modalSrc, /data-action="export-json"/);
    assert.match(modalSrc, /data-action="export-csv"/);
    assert.match(modalSrc, /exportToolkitJson/);
    assert.match(modalSrc, /exportToolkitCsv/);
    assert.match(modalSrc, /extractNumericPairs/);
  });
});
