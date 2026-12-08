import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';

function readComponent(name: string): string {
  return readFileSync(resolve(process.cwd(), `src/components/${name}`), 'utf8');
}

function readStyle(name: string): string {
  return readFileSync(resolve(process.cwd(), `src/styles/${name}`), 'utf8');
}

describe('Wave 172B cosmology & IGM modals Pro-Studio UX', () => {
  const modalSpecs = [
    {
      file: 'CosmoEvolutionModal.ts',
      expectedCanvases: 6,
      skeletonLabels: [
        'Loading cosmological halo assembly metrics',
        'Loading baryon-cycle benchmarks',
        'Scanning local simulation snapshots',
      ],
    },
    {
      file: 'LssBaoModal.ts',
      expectedCanvases: 8,
      skeletonLabels: [
        'Loading LSS and BAO metrics',
        'Loading baryonic feedback models',
        'Loading RSD and AP diagnostics',
        'Loading DESI Y1 BAO benchmarks',
        'Loading halo mass function table',
      ],
    },
    {
      file: 'ReionizationModal.ts',
      expectedCanvases: 7,
      skeletonLabels: [
        'Loading cosmic dawn and reionization metrics',
        'Loading reionization preset scorecard',
        'Loading neutral fraction constraints',
        'Loading 21 cm radio experiments',
      ],
    },
    {
      file: 'IgmEorModal.ts',
      expectedCanvases: 10,
      skeletonLabels: [
        'Loading Ly-alpha forest metrics',
        'Loading 21 cm EoR metrics',
        'Loading Ly-alpha benchmark scorecards',
        'Loading He II to H I opacity diagnostics',
        'Loading 21 cm observatory upper limits',
      ],
    },
  ] as const;

  for (const spec of modalSpecs) {
    it(`${spec.file} uses shared shimmer skeletons and avoids raw Loading... flashes`, () => {
      const src = readComponent(spec.file);

      assert.match(
        src,
        /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
      );

      for (const label of spec.skeletonLabels) {
        assert.ok(
          src.includes(label),
          `${spec.file} should include skeleton label "${label}"`,
        );
      }

      assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);
      assert.doesNotMatch(src, /Loading Ly-alpha forest\.\.\./);
      assert.doesNotMatch(src, /Loading 21 cm EoR cube\.\.\./);
    });

    it(`${spec.file} sets data-cursor="crosshair" on every plot canvas and data-cursor="pointer" on interactive controls`, () => {
      const src = readComponent(spec.file);

      const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
      assert.equal(
        canvasTags.length,
        spec.expectedCanvases,
        `${spec.file} should declare ${spec.expectedCanvases} plot canvases`,
      );
      for (const tag of canvasTags) {
        assert.match(
          tag,
          /data-cursor="crosshair"/,
          `Canvas in ${spec.file} missing data-cursor="crosshair": ${tag}`,
        );
      }

      const buttonTags = src.match(/<button\b[\s\S]*?>/g) ?? [];
      assert.ok(buttonTags.length > 0, `${spec.file} should have interactive buttons`);
      for (const tag of buttonTags) {
        assert.match(
          tag,
          /data-cursor="pointer"/,
          `Button in ${spec.file} missing data-cursor="pointer": ${tag}`,
        );
      }

      const selectTags = src.match(/<select\b[^>]*>/g) ?? [];
      assert.ok(selectTags.length > 0, `${spec.file} should have interactive selects`);
      for (const tag of selectTags) {
        assert.match(
          tag,
          /data-cursor="pointer"/,
          `Select in ${spec.file} missing data-cursor="pointer": ${tag}`,
        );
      }
    });
  }

  it('keeps clickable benchmark rows wired with data-cursor="pointer"', () => {
    const cosmo = readComponent('CosmoEvolutionModal.ts');
    const lss = readComponent('LssBaoModal.ts');
    const reion = readComponent('ReionizationModal.ts');

    assert.match(cosmo, /class="cosmo-evo-bench-click[^"]*"[^>]*data-cursor="pointer"/);
    assert.match(lss, /class="lss-row-click[^"]*"[^>]*data-baryon-row[^>]*data-cursor="pointer"/);
    assert.match(lss, /data-desi-z="[^"]*" data-cursor="pointer"/);
    assert.match(reion, /class="reion-bench-click[^"]*"[^>]*data-cursor="pointer"/);
  });

  it('produces accessible role="status" and aria-busy="true" markup for all cosmology modal skeletons', () => {
    const kpiHtml = renderSkeletonLines({
      label: 'Loading LSS and BAO metrics',
      widths: [58, 86],
      includeTitle: true,
      compact: true,
    });
    assert.match(kpiHtml, /role="status"/);
    assert.match(kpiHtml, /aria-busy="true"/);
    assert.match(kpiHtml, /aria-label="Loading LSS and BAO metrics"/);

    const tableHtml = renderSkeletonCardStack({
      label: 'Loading DESI Y1 BAO benchmarks',
      cards: [{ titleWidth: 42, lineWidths: [82, 66], compact: true }],
    });
    assert.match(tableHtml, /role="status"/);
    assert.match(tableHtml, /aria-busy="true"/);
    assert.match(tableHtml, /aria-label="Loading DESI Y1 BAO benchmarks"/);
  });

  it('preserves failed KPI error state in IgmEorModal instead of restoring aria-busy skeletons on tab switch', () => {
    const igm = readComponent('IgmEorModal.ts');
    assert.match(igm, /private lyaError: string \| null = null;/);
    assert.match(igm, /private eorError: string \| null = null;/);
    assert.match(igm, /if \(this\.lyaError\)/);
    assert.match(igm, /if \(this\.eorError\)/);
  });

  it('preserves WCAG touch target floor, dark/light contrast, contextual cursors, and reduced-motion rules', () => {
    const igm = readComponent('IgmEorModal.ts');
    assert.match(igm, /min-width:\s*24px;\s*\n\s*min-height:\s*24px;/);
    assert.match(igm, /\[data-theme="light"\] \.igm-badge-ok/);
    assert.match(igm, /@media \(prefers-reduced-motion: reduce\)/);

    const loadingCss = readStyle('nonblocking-loading.css');
    assert.match(loadingCss, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(loadingCss, /@media \(prefers-reduced-motion: reduce\)/);

    const cursorCss = readStyle('contextual-cursors.css');
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
  });
});
