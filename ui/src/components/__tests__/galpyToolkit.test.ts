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

  it('provides Light-theme WCAG 2.2 AA overrides and semantic tokens for all modal surfaces', () => {
    const modalSrc = src('components/GalpyToolkitModal.ts');

    // Semantic CSS variables for KPI values and canvas titles (no hardcoded dark-only foregrounds)
    assert.match(
      modalSrc,
      /\.galpy-tk-kpi-val\s*\{(?:\$\{[^}]+\}|[^}])*color:\s*var\(--text-primary\b/,
      '.galpy-tk-kpi-val must use var(--text-primary) instead of hardcoded #f8fafc',
    );
    assert.match(
      modalSrc,
      /\.galpy-tk-canvas-title\s*\{(?:\$\{[^}]+\}|[^}])*color:\s*var\(--text-secondary\b/,
      '.galpy-tk-canvas-title must use var(--text-secondary) instead of hardcoded #cbd5e1',
    );

    // Required [data-theme="light"] overrides
    const requiredLightSelectors = [
      /\[data-theme="light"\]\s+\.galpy-tk-badge\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-badge\.bridge-ready\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-kpi\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-tab\[aria-selected="true"\]\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-canvas-card\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-code\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-error\s*\{/,
    ];
    for (const pattern of requiredLightSelectors) {
      assert.match(modalSrc, pattern, `Missing Light-theme override matching ${pattern}`);
    }

    // Mathematical WCAG 2.2 AA contrast verification (>= 4.5:1) for parsed Light-theme rules
    const parseHex = (hex: string): [number, number, number] => {
      const clean = hex.replace('#', '');
      return [
        Number.parseInt(clean.slice(0, 2), 16),
        Number.parseInt(clean.slice(2, 4), 16),
        Number.parseInt(clean.slice(4, 6), 16),
      ];
    };
    const compositeRgba = (
      rgba: [number, number, number, number],
      bg: [number, number, number],
    ): [number, number, number] => {
      const [r, g, b, a] = rgba;
      return [
        r * a + bg[0] * (1 - a),
        g * a + bg[1] * (1 - a),
        b * a + bg[2] * (1 - a),
      ];
    };
    const relLum = ([r, g, b]: [number, number, number]): number => {
      const ch = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    const contrastRatio = (
      fg: [number, number, number],
      bg: [number, number, number],
    ): number => {
      const l1 = Math.max(relLum(fg), relLum(bg));
      const l2 = Math.min(relLum(fg), relLum(bg));
      return (l1 + 0.05) / (l2 + 0.05);
    };

    const extractBlock = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = modalSrc.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
      assert.ok(m, `Expected CSS block for ${selector}`);
      return m[1];
    };
    const extractColor = (block: string): [number, number, number] => {
      const m = block.match(/(?:^|[\s;])color:\s*(#[0-9a-fA-F]{6})/);
      assert.ok(m, `Expected hex color in block: ${block}`);
      return parseHex(m[1]);
    };
    const extractBgComposite = (
      block: string,
      underlay: [number, number, number],
    ): [number, number, number] => {
      const rgbaMatch = block.match(
        /background:\s*rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/,
      );
      if (rgbaMatch) {
        return compositeRgba(
          [
            Number(rgbaMatch[1]),
            Number(rgbaMatch[2]),
            Number(rgbaMatch[3]),
            Number(rgbaMatch[4]),
          ],
          underlay,
        );
      }
      const hexMatch = block.match(/background:\s*(#[0-9a-fA-F]{6})/);
      assert.ok(hexMatch, `Expected hex or rgba background in block: ${block}`);
      return parseHex(hexMatch[1]);
    };

    const lightPanel = parseHex('#fcfcf9');
    const lightHeader = compositeRgba([233, 233, 226, 0.94], lightPanel);

    const activeTabBlock = extractBlock('[data-theme="light"] .galpy-tk-tab[aria-selected="true"]');
    assert.ok(
      contrastRatio(extractColor(activeTabBlock), extractBgComposite(activeTabBlock, lightPanel)) >= 4.5,
      'Light-theme active tab must meet WCAG AA >= 4.5:1 contrast',
    );

    const badgeBlock = extractBlock('[data-theme="light"] .galpy-tk-badge');
    assert.ok(
      contrastRatio(extractColor(badgeBlock), extractBgComposite(badgeBlock, lightHeader)) >= 4.5,
      'Light-theme engine status badge must meet WCAG AA >= 4.5:1 contrast',
    );

    const readyBadgeBlock = extractBlock('[data-theme="light"] .galpy-tk-badge.bridge-ready');
    assert.ok(
      contrastRatio(extractColor(readyBadgeBlock), extractBgComposite(readyBadgeBlock, lightHeader)) >= 4.5,
      'Light-theme bridge-ready badge must meet WCAG AA >= 4.5:1 contrast',
    );

    const errorBlock = extractBlock('[data-theme="light"] .galpy-tk-error');
    assert.ok(
      contrastRatio(extractColor(errorBlock), extractBgComposite(errorBlock, lightPanel)) >= 4.5,
      'Light-theme error banner must meet WCAG AA >= 4.5:1 contrast',
    );

    const codeBlock = extractBlock('[data-theme="light"] .galpy-tk-code');
    assert.ok(
      contrastRatio(extractColor(codeBlock), extractBgComposite(codeBlock, lightPanel)) >= 4.5,
      'Light-theme code block must meet WCAG AA >= 4.5:1 contrast',
    );

    const kpiBlock = extractBlock('[data-theme="light"] .galpy-tk-kpi');
    const lightKpiBg = extractBgComposite(kpiBlock, lightPanel);
    assert.ok(
      contrastRatio(parseHex('#111318'), lightKpiBg) >= 4.5,
      'Light-theme KPI value (--text-primary) must meet WCAG AA >= 4.5:1 contrast',
    );
  });
});
