import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { JwstAlmaModal } from '../components/JwstAlmaModal';
import { JwstNebularModal } from '../components/JwstNebularModal';
import { XrismSzModal } from '../components/XrismSzModal';
import { FrbTomographyModal } from '../components/FrbTomographyModal';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 174C multi-wavelength observatory modals shimmer skeletons & semantic cursors', () => {
  it('JwstAlmaModal wires shared shimmer skeletons, crosshair plots, and semantic pointer cursors', () => {
    const src = readUiFile('src/components/JwstAlmaModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    for (const slot of ['ja-bpt-canvas', 'ja-map-canvas', 'ja-metal-canvas', 'ja-sed-canvas']) {
      assert.match(
        src,
        new RegExp(`data-slot="${slot}"\\s+data-cursor="crosshair"`),
        `JwstAlmaModal canvas ${slot} must declare data-cursor="crosshair"`,
      );
    }
    assert.match(src, /data-slot="ja-source"\s+data-cursor="pointer"/);
    assert.match(src, /data-ja-dust="calzetti2000"\s+data-cursor="pointer"/);
    assert.match(src, /data-ja-tab="overview"\s+data-cursor="pointer"/);
    assert.match(src, /data-ja-fits\s+data-cursor="pointer"/);
    assert.match(src, /data-ja-csv\s+data-cursor="pointer"/);
    assert.match(src, /data-ja-latex\s+data-cursor="pointer"/);
    assert.match(src, /data-ja-close\s+data-cursor="pointer"/);
    assert.match(src, /data-slot="ja-z-slider"\s+data-cursor="pointer"/);
    assert.match(src, /data-slot="ja-bpt-loading"/);
    assert.doesNotMatch(
      src,
      /ctx\.fillText\('Loading BPT nebular spaxels…'/,
      'JwstAlmaModal must replace raw canvas Loading text with an accessible shimmer skeleton',
    );
    assert.doesNotMatch(src, /style="cursor:pointer;?"/);
  });

  it('JwstAlmaModal.setColdLoadingSkeletons renders accessible shimmer skeletons and clears them cleanly', () => {
    const modal = Object.create(JwstAlmaModal.prototype) as Record<string, unknown>;
    modal.data = null;
    modal.bptLoadingEl = { hidden: true, style: { display: 'none' } };
    modal.kpiStripEl = { innerHTML: '' };
    modal.photTableBodyEl = { innerHTML: '' };

    (modal as unknown as { setColdLoadingSkeletons: (active: boolean) => void }).setColdLoadingSkeletons(true);

    const kpiHtml = (modal.kpiStripEl as { innerHTML: string }).innerHTML;
    const photHtml = (modal.photTableBodyEl as { innerHTML: string }).innerHTML;
    assert.equal((modal.bptLoadingEl as { hidden: boolean }).hidden, false);
    assert.equal((modal.bptLoadingEl as { style: { display: string } }).style.display, 'flex');
    assert.match(kpiHtml, /class="cgs-skeleton-stack"/);
    assert.match(kpiHtml, /role="status"/);
    assert.match(kpiHtml, /aria-busy="true"/);
    assert.match(kpiHtml, /aria-label="Loading JWST and ALMA nebular KPIs"/);
    assert.match(photHtml, /class="cgs-skeleton-stack"/);
    assert.match(photHtml, /role="status"/);
    assert.match(photHtml, /aria-busy="true"/);
    assert.match(photHtml, /aria-label="Loading JWST and ALMA synthetic photometry"/);

    (modal as unknown as { setColdLoadingSkeletons: (active: boolean) => void }).setColdLoadingSkeletons(false);
    assert.equal((modal.bptLoadingEl as { hidden: boolean }).hidden, true);
    assert.equal((modal.bptLoadingEl as { style: { display: string } }).style.display, 'none');
    assert.equal((modal.kpiStripEl as { innerHTML: string }).innerHTML, '');
    assert.equal((modal.photTableBodyEl as { innerHTML: string }).innerHTML, '');
  });

  it('JwstNebularModal wires shared shimmer skeletons, crosshair canvas, and semantic pointer cursors', () => {
    const src = readUiFile('src/components/JwstNebularModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /class="jwst-neb-canvas"\s+role="img"\s+data-cursor="crosshair"/);
    assert.match(src, /class="jwst-neb-close"\s+data-cursor="pointer"/);
    assert.match(src, /id="jwst-neb-preset"\s+data-cursor="pointer"/);
    assert.match(src, /id="jwst-neb-dust"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="analyze"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="csv"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="latex"\s+data-cursor="pointer"/);
    for (const tab of ['bpt_nii', 'vo87_sii', 'vo87_oi', 'whan']) {
      assert.match(src, new RegExp(`data-tab="${tab}"\\s+data-cursor="pointer"`));
    }
    assert.match(src, /data-slot="jwst-neb-canvas-loading"/);
    assert.doesNotMatch(src, /style="cursor:pointer;?"/);
  });

  it('JwstNebularModal.setColdLoadingSkeletons populates cards with accessible shimmer skeletons', () => {
    const modal = Object.create(JwstNebularModal.prototype) as Record<string, unknown>;
    modal.result = null;
    modal.canvasLoadingEl = { hidden: true };
    modal.cardsEl = { innerHTML: '' };

    (modal as unknown as { setColdLoadingSkeletons: (active: boolean) => void }).setColdLoadingSkeletons(true);

    const cardsHtml = (modal.cardsEl as { innerHTML: string }).innerHTML;
    assert.equal((modal.canvasLoadingEl as { hidden: boolean }).hidden, false);
    assert.match(cardsHtml, /class="cgs-skeleton-stack"/);
    assert.match(cardsHtml, /role="status"/);
    assert.match(cardsHtml, /aria-busy="true"/);
    assert.match(cardsHtml, /aria-label="Loading JWST nebular emission-line diagnostics"/);

    (modal as unknown as { setColdLoadingSkeletons: (active: boolean) => void }).setColdLoadingSkeletons(false);
    assert.equal((modal.canvasLoadingEl as { hidden: boolean }).hidden, true);
    assert.equal((modal.cardsEl as { innerHTML: string }).innerHTML, '');
  });

  it('XrismSzModal wires shared shimmer skeletons, crosshair plots, and semantic pointer cursors', () => {
    const src = readUiFile('src/components/XrismSzModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    for (const canvas of ['spectrum', 'tsz', 'ksz', 'sz-radial', 'mass', 'bias', 'ym', 'lxt']) {
      assert.match(
        src,
        new RegExp(`data-canvas="${canvas}"\\s+data-cursor="crosshair"`),
        `XrismSzModal canvas ${canvas} must declare data-cursor="crosshair"`,
      );
    }
    assert.match(src, /data-slot="preset-select"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="export-csv"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="export-latex"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="close"\s+data-cursor="pointer"/);
    for (const tab of ['spectrum', 'sz_maps', 'hydrostatic', 'benchmarks']) {
      assert.match(src, new RegExp(`data-tab="${tab}"\\s+data-cursor="pointer"`));
    }
    assert.match(src, /data-slot="xrism-spec-loading"/);
    assert.doesNotMatch(
      src,
      /Synthesizing XRISM Resolve Fe-K spectrum\.\.\./,
      'XrismSzModal must replace raw canvas loading string with an accessible shimmer skeleton',
    );
    assert.doesNotMatch(src, /style="cursor:pointer;?"/);
  });

  it('XrismSzModal cold loading and renderKpis render accessible shimmer skeletons without blanking', () => {
    const modal = Object.create(XrismSzModal.prototype) as Record<string, unknown>;
    modal.specData = null;
    modal.szData = null;
    modal.benchmarks = null;
    modal.loading = true;
    modal.specLoadingEl = { hidden: true, style: { display: 'none' } };
    modal.kpiStripEl = { innerHTML: '' };
    modal.lineTableBodyEl = { innerHTML: '' };
    modal.benchTableBodyEl = { innerHTML: '' };

    (modal as unknown as { setColdLoadingSkeletons: (active: boolean) => void }).setColdLoadingSkeletons(true);

    assert.equal((modal.specLoadingEl as { hidden: boolean }).hidden, false);
    assert.equal((modal.specLoadingEl as { style: { display: string } }).style.display, 'flex');
    assert.match((modal.kpiStripEl as { innerHTML: string }).innerHTML, /aria-label="Loading XRISM and SZ cluster KPIs"/);
    assert.match((modal.lineTableBodyEl as { innerHTML: string }).innerHTML, /aria-label="Loading Fe-K microcalorimeter line table"/);
    assert.match((modal.benchTableBodyEl as { innerHTML: string }).innerHTML, /aria-label="Loading XRISM and SZ cluster benchmarks"/);

    (modal.kpiStripEl as { innerHTML: string }).innerHTML = '';
    (modal as unknown as { renderKpis: () => void }).renderKpis();
    const kpiHtml = (modal.kpiStripEl as { innerHTML: string }).innerHTML;
    assert.match(kpiHtml, /class="cgs-skeleton-stack"/);
    assert.match(kpiHtml, /role="status"/);
    assert.match(kpiHtml, /aria-busy="true"/);

    (modal as unknown as { setColdLoadingSkeletons: (active: boolean) => void }).setColdLoadingSkeletons(false);
    assert.equal((modal.specLoadingEl as { hidden: boolean }).hidden, true);
    assert.equal((modal.specLoadingEl as { style: { display: string } }).style.display, 'none');
    assert.equal((modal.kpiStripEl as { innerHTML: string }).innerHTML, '');
    assert.equal((modal.lineTableBodyEl as { innerHTML: string }).innerHTML, '');
    assert.equal((modal.benchTableBodyEl as { innerHTML: string }).innerHTML, '');
  });

  it('FrbTomographyModal wires shared shimmer skeletons, crosshair plots, pointer cursors, and >=24px touch targets', () => {
    const src = readUiFile('src/components/FrbTomographyModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    for (const canvas of ['macquart', 'pdf', 'halo', 'posterior', 'budget', 'rmdm', 'scattering']) {
      assert.match(
        src,
        new RegExp(`data-canvas="${canvas}"\\s+data-cursor="crosshair"`),
        `FrbTomographyModal canvas ${canvas} must declare data-cursor="crosshair"`,
      );
    }
    for (const tab of ['macquart', 'halo', 'partition', 'catalog']) {
      assert.match(src, new RegExp(`data-tab="${tab}"\\s+data-cursor="pointer"`));
    }
    assert.match(src, /data-action="close"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="refresh-halo"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="export-csv"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="export-latex"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="copy-bibtex"\s+data-cursor="pointer"/);
    assert.match(src, /data-check="fg-only"\s+data-cursor="pointer"/);
    assert.match(src, /data-slot="macquart-loading"/);
    assert.match(src, /data-slot="halo-loading"/);
    assert.match(src, /\.frb-tab-btn\s*\{[\s\S]*?min-height:\s*24px;/);
    assert.match(src, /\.frb-btn\s*\{[\s\S]*?min-height:\s*24px;/);
    assert.match(src, /\.frb-chip\s*\{[\s\S]*?min-height:\s*24px;/);
    assert.doesNotMatch(
      src,
      /style="cursor:pointer;?"/,
      'FrbTomographyModal must use data-cursor="pointer" instead of inline style="cursor:pointer;"',
    );
  });

  it('FrbTomographyModal.renderShell seeds cold KPI, overlay, and table slots with accessible shimmer skeletons', () => {
    const modal = Object.create(FrbTomographyModal.prototype) as Record<string, unknown>;
    modal.el = { innerHTML: '' };
    modal.fD = 0.83;
    modal.fFeedback = 0.2;
    modal.dmHostRest = 50;
    modal.logM200c = 12.1;
    modal.zHalo = 0.15;
    modal.freqGhz = 1.0;

    (modal as unknown as { renderShell: () => void }).renderShell();
    const html = (modal.el as { innerHTML: string }).innerHTML;

    for (const label of [
      'Loading Macquart relation KPIs',
      'Loading Planck18 Macquart relation plot',
      'Loading CGM halo profile KPIs',
      'Loading CGM halo free-electron profile',
      'Loading CGM feedback regime scorecard',
      'Loading cosmic baryon partition KPIs',
      'Loading localized FRB benchmark catalog',
    ]) {
      assert.match(html, new RegExp(`aria-label="${label}"`));
    }
    assert.match(html, /role="status" aria-busy="true"/);

    // Cold-load failure clears skeletons without leaving stuck aria-busy placeholders
    const slots = new Map<string, { innerHTML: string }>([
      ['macquart-kpis', { innerHTML: '<div aria-busy="true"></div>' }],
      ['partition-kpis', { innerHTML: '<div aria-busy="true"></div>' }],
      ['catalog-table-body', { innerHTML: '<div aria-busy="true"></div>' }],
      ['halo-kpis', { innerHTML: '<div aria-busy="true"></div>' }],
      ['halo-table-body', { innerHTML: '<div aria-busy="true"></div>' }],
    ]);
    modal.macquartData = null;
    modal.haloData = null;
    modal.el = {
      querySelector: (sel: string) => {
        const m = sel.match(/\[data-slot="([^"]+)"\]/);
        return m ? (slots.get(m[1]) ?? null) : null;
      },
    };
    (modal as unknown as { clearColdSkeletons: (scope: 'macquart' | 'halo') => void }).clearColdSkeletons('macquart');
    (modal as unknown as { clearColdSkeletons: (scope: 'macquart' | 'halo') => void }).clearColdSkeletons('halo');
    for (const node of slots.values()) {
      assert.equal(node.innerHTML, '');
    }
  });

  it('preserves dark/light skeleton contrast, reduced-motion rules, and contextual cursor CSS rules', () => {
    const skeletonCss = readUiFile('src/styles/nonblocking-loading.css');
    const cursorCss = readUiFile('src/styles/contextual-cursors.css');

    assert.match(skeletonCss, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(skeletonCss, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
    assert.match(skeletonCss, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
  });
});
