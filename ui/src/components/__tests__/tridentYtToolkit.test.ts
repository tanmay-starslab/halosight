import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  ALL_IONS,
  INSTRUMENTS,
  SIM_CODES,
  defaultTridentYtRequest,
} from '../TridentYtToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('TridentYtToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 7 simulation codes, 6 instruments, and 9 CGM/IGM ions', () => {
    assert.deepEqual(SIM_CODES, [
      'IllustrisTNG',
      'FIRE-2/GIZMO',
      'EAGLE',
      'SIMBA',
      'Enzo',
      'RAMSES',
      'SWIFT',
    ]);
    assert.deepEqual(INSTRUMENTS, [
      'COS-G130M',
      'COS-G160M',
      'HIRES',
      'UVES',
      'MUSE',
      'X-IFU',
    ]);
    assert.equal(ALL_IONS.length, 9);
    assert.ok(ALL_IONS.includes('H I'));
    assert.ok(ALL_IONS.includes('O VI'));
    assert.ok(ALL_IONS.includes('O VIII'));
  });

  it('produces a valid, bounded defaultTridentYtRequest payload', () => {
    const req = defaultTridentYtRequest();
    assert.equal(req.sim_code, 'IllustrisTNG');
    assert.equal(req.instrument, 'COS-G130M');
    for (const c of [...req.ray_start, ...req.ray_end]) {
      assert.ok(Number.isFinite(c) && c >= 0 && c <= 1, `Coordinate out of [0,1]: ${c}`);
    }
    const dx = req.ray_end[0] - req.ray_start[0];
    const dy = req.ray_end[1] - req.ray_start[1];
    const dz = req.ray_end[2] - req.ray_start[2];
    assert.ok(Math.hypot(dx, dy, dz) > 1e-4, 'Ray length must be positive');
    assert.ok(req.impact_param_kpc >= 0 && req.impact_param_kpc <= 2500);
    assert.ok(req.r200_kpc >= 10 && req.r200_kpc <= 3000);
    assert.ok(req.snr >= 1 && req.snr <= 500);
    assert.ok(req.ions.length >= 1);
    assert.ok(req.salsa.min_impact_kpc < req.salsa.max_impact_kpc);
  });

  it('satisfies WCAG 2.2 AA modal semantics, Dual-Engine status probe, and clean typography', () => {
    const modalSrc = src('components/TridentYtToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role.*dialog/);
    assert.match(modalSrc, /aria-modal.*true/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /aria-pressed=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /\/api\/toolkits\/trident-yt\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/trident-yt\/run/);
  });

  it('is registered in LabsHubModal, toolkitRegistry, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'trident-yt');
    assert.ok(entry, 'trident-yt entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenTridentYtToolkit');

    const toolkitSpec = getToolkitById('trident');
    assert.ok(toolkitSpec, 'trident entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'trident-yt');
    assert.equal(normalizeToolkitId('trident-yt'), 'trident');
    assert.equal(parseToolkitFromSearch('?toolkit=trident-yt'), 'trident');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'tridentYtToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('trident'\)/);
    assert.doesNotMatch(mainSrc, /dlToolkit === 'trident-yt'/);
    assert.match(mainSrc, /onOpenTridentYtToolkit:/);

    const modalSrc = src('components/TridentYtToolkitModal.ts');
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.match(modalSrc, /workspaceRouter\.popOutToolkit\('trident'\)/);
  });
});
