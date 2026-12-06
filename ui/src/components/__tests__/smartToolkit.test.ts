import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  SMART_PRESET_IDS,
  defaultSmartRequest,
  fmtFinite,
  fmtSci,
} from '../SmartToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitGlassIcon, hasToolkitGlassIcon, resolveToolkitGlassIconId } from '../../icons/toolkitGlassIcons';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('SmartToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 JWST-era presets and a valid default request', () => {
    assert.deepEqual(SMART_PRESET_IDS, [
      'ceers_obscured_agn',
      'jwst_highz_starburst',
      'little_red_dot_z5',
      'local_ulirg_arp220',
      'z11_primordial_break',
    ]);
    const req = defaultSmartRequest();
    assert.equal(req.preset_id, 'ceers_obscured_agn');
    assert.ok(req.redshift >= 0 && req.redshift <= 15);
    assert.ok(req.n_walkers >= 8 && req.n_walkers % 2 === 0);
    assert.ok(req.n_steps >= 100 && req.n_steps <= 1200);
    assert.ok(req.initial_params.f_agn >= 0 && req.initial_params.f_agn <= 0.98);
    assert.ok(req.initial_params.inclination_deg >= 0 && req.initial_params.inclination_deg <= 90);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(10.654, 2), '10.65');
    assert.equal(fmtFinite(-1.25, 2), '\u22121.25');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtSci(125.4, 2), '1.25e+2');
    assert.equal(fmtSci(Number.NaN, 2), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/SmartToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(modalSrc, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion/);
    assert.match(modalSrc, /\/api\/toolkits\/smart\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/smart\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes(' title="'), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.sm-tk-dialog\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.sm-tk-badge\s*\{/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.sm-tk-kpi\s*\{/);
    assert.match(modalSrc, /var\(--font-sans\)/);
    assert.match(modalSrc, /var\(--font-mono\)/);
    assert.match(modalSrc, /#0369a1/);
  });

  it('is registered in toolkitRegistry, toolkitGlassIcons, LabsHubModal, CommandPalette, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'smart');
    assert.ok(entry, 'smart entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenSmartToolkit');

    const toolkitSpec = getToolkitById('smart');
    assert.ok(toolkitSpec, 'smart entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'smart');
    assert.equal(normalizeToolkitId('smart'), 'smart');
    assert.equal(normalizeToolkitId('smart-sed'), 'smart');
    assert.equal(normalizeToolkitId('ch-var-smart'), 'smart');
    assert.equal(parseToolkitFromSearch('?toolkit=smart'), 'smart');

    assert.equal(hasToolkitGlassIcon('smart'), true);
    assert.equal(resolveToolkitGlassIconId('smart-toolkit'), 'smart');
    const svg = getToolkitGlassIcon('smart', 30);
    assert.ok(svg.includes('<svg') && svg.includes('hstk-smart-'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'smartToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('smart'\)/);
    assert.match(mainSrc, /onOpenSmartToolkit:/);
  });

  it('supports Wave 3F photometry upload, honest provenance, 1-click install, upstream RT run, and CSV/JSON export', () => {
    const modalSrc = src('components/SmartToolkitModal.ts');
    assert.match(modalSrc, /TOOLKIT_UPLOAD_ACCEPT/);
    assert.match(modalSrc, /parseUploadedToolkitFile/);
    assert.match(modalSrc, /type="file"/);
    assert.match(modalSrc, /uploadedPhotometry/);
    assert.match(modalSrc, /formatEngineProvenance/);
    assert.match(modalSrc, /triggerToolkitEnvInstall/);
    assert.match(modalSrc, /Analytical Preview/);
    assert.match(modalSrc, /Real Upstream/);
    assert.match(modalSrc, /\/api\/upstream-rt\/run/);
    assert.match(modalSrc, /exportToolkitCsv/);
    assert.match(modalSrc, /exportToolkitJson/);
  });
});
