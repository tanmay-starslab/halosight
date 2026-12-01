import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  SWIFT_PRESETS,
  defaultSwiftToolkitRequest,
  normalizeSwiftPresetId,
} from '../SwiftToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('SwiftToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 EAGLE-XL / COLIBRE / FLAMINGO presets with valid bounded defaults', () => {
    assert.equal(SWIFT_PRESETS.length, 5);
    const ids = SWIFT_PRESETS.map((p) => p.id);
    assert.ok(ids.includes('eagle_xl'));
    assert.ok(ids.includes('colibre'));
    assert.ok(ids.includes('flamingo_l1_m8'));
    assert.ok(ids.includes('flamingo_l2p8_m9'));
    assert.ok(ids.includes('flamingo_jet_fgas_m8'));

    for (const preset of SWIFT_PRESETS) {
      const req = defaultSwiftToolkitRequest(preset.id);
      assert.equal(req.preset, preset.id);
      assert.ok(Number.isFinite(req.redshift) && req.redshift >= 0 && req.redshift <= 8);
      assert.ok(Number.isFinite(req.log_m500c_msun) && req.log_m500c_msun >= 11.5 && req.log_m500c_msun <= 15.5);
      assert.ok(Number.isFinite(req.box_size_cmpc) && req.box_size_cmpc >= 12.5 && req.box_size_cmpc <= 3000);
      assert.ok(Number.isFinite(req.agn_delta_t_log10) && req.agn_delta_t_log10 >= 7.0 && req.agn_delta_t_log10 <= 9.5);
      assert.ok(Number.isFinite(req.agn_feedback_scale) && req.agn_feedback_scale >= 0.2 && req.agn_feedback_scale <= 2.5);
      assert.ok(Number.isFinite(req.sn_feedback_scale) && req.sn_feedback_scale >= 0.2 && req.sn_feedback_scale <= 2.5);
    }

    assert.equal(normalizeSwiftPresetId('EAGLE-XL'), 'eagle_xl');
    assert.equal(normalizeSwiftPresetId('colibre'), 'colibre');
    assert.equal(normalizeSwiftPresetId('unknown_preset'), null);
  });

  it('satisfies WCAG 2.2 AA modal semantics, request cancellation, and typography invariants', () => {
    const modalSrc = src('components/SwiftToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /aria-pressed=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /\/api\/toolkits\/swift\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/swift\/run/);
    // Baryon fraction plot x-axis lower bound aligns with swt-m500 slider min="11.5" and clamps marker
    assert.match(modalSrc, /id="swt-m500"[^>]*min="11\.5"/);
    assert.match(modalSrc, /const xMin = 11\.5;/);
    assert.match(modalSrc, /clamp\(this\.lastResult\.log_m500c_msun,\s*xMin,\s*xMax\)/);
  });

  it('is registered in LabsHubModal, toolkitRegistry, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'swift');
    assert.ok(entry, 'swift entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenSwiftToolkit');

    const toolkitSpec = getToolkitById('swift');
    assert.ok(toolkitSpec, 'swift entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'swift');
    assert.equal(normalizeToolkitId('swiftsimio'), 'swift');
    assert.equal(parseToolkitFromSearch('?toolkit=swiftsimio'), 'swift');

    const preview = generateCanonicalDeckPreview(toolkitSpec, { objectName: 'FLAMINGO_Cluster_0' });
    assert.match(preview, /import swiftsimio as sw/);

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'swiftToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('swift'\)/);
    assert.doesNotMatch(mainSrc, /dlToolkit === 'swift'/);
    assert.match(mainSrc, /onOpenSwiftToolkit:/);
    assert.match(mainSrc, /openSwiftToolkit\(\{\s*presetId:/);
  });
});
