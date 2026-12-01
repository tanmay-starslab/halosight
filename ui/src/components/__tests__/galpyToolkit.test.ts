import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GALPY_PRESET_IDS,
  defaultGalpyRequest,
  fmtFinite,
  fmtSci,
} from '../GalpyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GalpyToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 galactic dynamics presets and a valid default request', () => {
    assert.deepEqual(GALPY_PRESET_IDS, [
      'solar_circle',
      'gd1_stream',
      'pal5_bar',
      'thick_disk',
      'sgr_triaxial',
    ]);
    const req = defaultGalpyRequest();
    assert.equal(req.preset_id, 'gd1_stream');
    assert.equal(req.integrator, 'leapfrog');
    assert.ok(req.t_total_gyr >= 0.05 && req.t_total_gyr <= 10.0);
    assert.ok(req.n_steps >= 50 && req.n_steps <= 4000);
    assert.ok(req.potential.disk_mass_1e10 > 0);
    assert.ok(req.potential.halo_mass_1e10 > 0);
    assert.ok(req.stream.n_particles >= 2 && req.stream.n_particles <= 240);
    assert.equal(req.stream.n_particles % 2, 0);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(12.345, 2), '12.35');
    assert.equal(fmtFinite(-3.5, 1), '\u22123.5');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtSci(1.23e-6, 1), '1.2e-6');
    assert.equal(fmtSci(Number.NaN, 1), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/GalpyToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /\/api\/toolkits\/galpy-gala\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/galpy-gala\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes('python_executable'), 'Must not reference raw python_executable path');
    assert.match(modalSrc, /python_version:/);
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'galpy-gala');
    assert.ok(entry, 'galpy-gala entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenGalpyToolkit');

    const toolkitSpec = getToolkitById('galpy-gala');
    assert.ok(toolkitSpec, 'galpy-gala entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'galpy-gala');
    assert.equal(normalizeToolkitId('galpy'), 'galpy-gala');
    assert.equal(normalizeToolkitId('gala'), 'galpy-gala');
    assert.equal(parseToolkitFromSearch('?toolkit=galpy'), 'galpy-gala');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'galpyToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('galpy-gala'\)/);
    assert.match(mainSrc, /onOpenGalpyToolkit:/);
  });
});
