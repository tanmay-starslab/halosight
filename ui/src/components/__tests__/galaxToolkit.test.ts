import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GALAX_PRESET_IDS,
  defaultGalaxRequest,
  fmtGalaxFinite,
  fmtGalaxSci,
} from '../GalaxToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';
import { getToolkitGlassIcon, hasToolkitGlassIcon } from '../../icons/toolkitGlassIcons';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GalaxToolkitModal configuration, icon, registration, and UI invariants', () => {
  it('exposes all 5 presets and a valid default Yoshida4 + Chen+25 request', () => {
    assert.deepEqual(GALAX_PRESET_IDS, [
      'gd1_chen25',
      'solar_circle',
      'pal5_fardal15',
      'sgr_triaxial',
      'orphan_chenab',
    ]);
    const req = defaultGalaxRequest();
    assert.equal(req.preset_id, 'gd1_chen25');
    assert.equal(req.integrator, 'yoshida4');
    assert.equal(req.stream.method, 'chen25');
    assert.equal(req.compute_gradients, true);
    assert.ok(req.t_total_gyr >= 0.05 && req.t_total_gyr <= 10.0);
    assert.ok(req.n_steps >= 50 && req.n_steps <= 4000);
    assert.equal(req.stream.n_particles % 2, 0);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtGalaxFinite(12.345, 2), '12.35');
    assert.equal(fmtGalaxFinite(-3.5, 1), '\u22123.5');
    assert.equal(fmtGalaxFinite(Number.NaN, 2), '--');
    assert.equal(fmtGalaxFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtGalaxSci(1.23e-9, 1), '1.2e-9');
    assert.equal(fmtGalaxSci(Number.NaN, 1), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/GalaxToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.ok(!/\btitle=/.test(modalSrc), 'Must use data-tooltip instead of native title attribute');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /prefers-reduced-motion:\s*reduce/);
    assert.match(modalSrc, /\/api\/toolkits\/galax\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/galax\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.galax-tk-badge/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.galax-tk-kpi/);
    assert.match(modalSrc, /\[data-theme="light"\]\s+\.galax-tk-code/);
  });

  it('is registered in toolkitGlassIcons, toolkitRegistry, LabsHubModal, CommandPalette, deepLinks, and main.ts', () => {
    assert.equal(hasToolkitGlassIcon('galax'), true);
    const svg = getToolkitGlassIcon('galax', 28);
    assert.ok(svg.includes('<svg'));
    assert.ok(svg.includes('hstk-galax-'));

    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'galax');
    assert.ok(entry, 'galax entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenGalaxToolkit');

    const toolkitSpec = getToolkitById('galax');
    assert.ok(toolkitSpec, 'galax entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'galax');
    assert.equal(normalizeToolkitId('galax'), 'galax');
    assert.equal(normalizeToolkitId('galax-jax'), 'galax');
    assert.equal(parseToolkitFromSearch('?toolkit=galax'), 'galax');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'galaxToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('galax'\)/);
    assert.match(mainSrc, /onOpenGalaxToolkit:/);
  });
});
