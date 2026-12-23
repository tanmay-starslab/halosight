import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { layoutSightlineTag } from '../components/FitsWorkspace';

const REPO_ROOT = resolve(process.cwd(), '..');
const readRepo = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

describe('Issue #1459: App smoke P2 leftovers regression suite', () => {
  const unified3d = readRepo('portals/unified3d/index.html');
  const studioCss = readRepo('ui/src/styles/studio.css');
  const topHeader = readRepo('ui/src/components/TopHeader.ts');
  const guideMd = readRepo('docs/GUIDE.md');
  const apiMd = readRepo('docs/API.md');

  it('3D status pill clears left rail and Render Studio button at 390px and Split View (< 480px) without truncation', () => {
    const narrowBlockMatch = unified3d.match(
      /@media\s*\(max-width:\s*719px\)\s*\{([\s\S]*?)\n  \}/,
    );
    assert.ok(narrowBlockMatch, 'Expected @media (max-width: 719px) block in portals/unified3d/index.html');
    const narrowBlock = narrowBlockMatch[1];

    const msgMatch = narrowBlock.match(/#v3d-stage\s+\.v3d-msg\s*\{([^}]*)\}/);
    assert.ok(msgMatch, 'Expected #v3d-stage .v3d-msg rule inside @media (max-width: 719px)');
    const msgBody = msgMatch[1];

    const leftPx = Number(msgBody.match(/left:\s*(\d+)px/)?.[1]);
    const topPx = Number(msgBody.match(/top:\s*(\d+)px/)?.[1]);
    const reserveMatch = msgBody.match(/max-width:\s*calc\(\s*100%\s*-\s*(\d+)px\s*\)/);
    assert.ok(reserveMatch, 'Expected calc(100% - Npx) max-width on narrow .v3d-msg');
    const reservePx = Number(reserveMatch[1]);

    // Must allow wrapping on narrow viewports so progress messages are not truncated
    assert.match(msgBody, /white-space:\s*normal/);
    assert.match(msgBody, /overflow:\s*visible/);

    // Verify exact geometry against left rail (12..54px) and Render Studio toggle (top 48..80px, right 12..148px)
    for (const stageWidth of [390, 450, 600]) {
      const msgLeft = leftPx;
      const msgRight = msgLeft + (stageWidth - reservePx);
      const leftRailRight = 54;
      const renderStudioLeft = stageWidth - 12 - 136;

      assert.ok(
        msgLeft >= leftRailRight + 8,
        `[${stageWidth}px] .v3d-msg left (${msgLeft}) must clear left rail (${leftRailRight})`,
      );
      assert.ok(
        msgRight <= renderStudioLeft - 8,
        `[${stageWidth}px] .v3d-msg right (${msgRight}) must clear Render Studio left (${renderStudioLeft})`,
      );
      assert.ok(topPx >= 44, `[${stageWidth}px] .v3d-msg top (${topPx}) must clear top-row scale bar`);
    }

    // Desktop non-empty .v3d-msg must allow hover for full tooltip and all 4 viewers must mirror text onto data-tooltip
    assert.match(unified3d, /#v3d-stage\s+\.v3d-msg:not\(:empty\)\s*\{[^}]*pointer-events:\s*auto/);
    for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
      const src = readRepo(`portals/${portal}/js/viewer3d.js`);
      assert.match(src, /msgEl\.dataset\.tooltip\s*=\s*fullTip/, `${portal}/viewer3d.js must set msgEl.dataset.tooltip`);
      assert.doesNotMatch(src, /msgEl\.title\s*=/, `${portal}/viewer3d.js must not assign raw msgEl.title`);
    }
  });

  it('2D sightline tag layout compacts/wraps and stays strictly inside mapRect at 390px and narrow widths', () => {
    // Monospace 10.5px approximation (~6.4px per character)
    const measure = (text: string) => text.replace(/\{|\}/g, '').length * 6.4;

    // 1. Wide desktop map (600px): keeps full single-line label
    const wideRect = { x: 40, y: 20, w: 600, h: 400 };
    const wide = layoutSightlineTag({
      tagName: 'Sightline b',
      bText: '22 Mpc',
      bProjText: '14 Mpc',
      foreshortened: true,
      inBounds: true,
      rx: 320,
      ry: 200,
      mapRect: wideRect,
      measureWidth: measure,
    });
    assert.equal(wide.lines.length, 1);
    assert.equal(wide.lines[0], 'Sightline b = 22 Mpc (b_{proj} = 14 Mpc)');
    assert.ok(wide.tx >= wideRect.x + 6);
    assert.ok(wide.tx + wide.boxW <= wideRect.x + wideRect.w - 6);

    // 2. Phone map (250px wide at 390px viewport): compacts prefix and never overflows right/left edge
    const phoneRect = { x: 24, y: 16, w: 250, h: 250 };
    for (const rx of [35, 140, 260]) {
      const phone = layoutSightlineTag({
        tagName: 'Sightline b',
        bText: '22 Mpc',
        bProjText: '14 Mpc',
        foreshortened: true,
        inBounds: true,
        rx,
        ry: 120,
        mapRect: phoneRect,
        measureWidth: measure,
      });
      assert.ok(phone.tx >= phoneRect.x + 6, `rx=${rx}: left edge (${phone.tx}) must stay inside mapRect`);
      assert.ok(
        phone.tx + phone.boxW <= phoneRect.x + phoneRect.w - 6,
        `rx=${rx}: right edge (${phone.tx + phone.boxW}) must stay inside mapRect (${phoneRect.x + phoneRect.w - 6})`,
      );
      assert.ok(phone.lines.join(' ').includes('22 Mpc'), 'must preserve b value');
      assert.ok(phone.lines.join(' ').includes('14 Mpc'), 'must preserve b_proj value');
    }

    // 3. Very narrow map (170px) with off-map tag: splits cleanly to 2 lines inside mapRect
    const tinyRect = { x: 10, y: 10, w: 170, h: 170 };
    const tiny = layoutSightlineTag({
      tagName: 'Sightline offset',
      bText: '420 kpc',
      bProjText: '310 kpc',
      foreshortened: true,
      inBounds: false,
      rx: 190,
      ry: 80,
      mapRect: tinyRect,
      measureWidth: measure,
    });
    assert.equal(tiny.lines.length, 2);
    assert.ok(tiny.tx >= tinyRect.x + 6);
    assert.ok(tiny.tx + tiny.boxW <= tinyRect.x + tinyRect.w - 6);
    assert.ok(tiny.lines[1].includes('(off-map)'));
  });

  it('Header object chip exposes the full object name in data-tip-title even when tooltip details are off', () => {
    assert.match(
      topHeader,
      /this\.breadcrumbEl\.dataset\.tipTitle\s*=\s*fullObjectLabel/,
      'TopHeader must set breadcrumb data-tip-title to the full object name',
    );
    assert.match(
      topHeader,
      /this\.breadcrumbEl\.dataset\.tip\s*=\s*'Search objects and commands'/,
      'TopHeader must keep Search objects and commands in data-tip',
    );
    assert.match(
      topHeader,
      /this\.breadcrumbEl\.setAttribute\('aria-label',\s*`\$\{fullObjectLabel\} — Search objects and commands`\)/,
      'TopHeader must include full object name in breadcrumb aria-label',
    );
  });

  it('Rail card metrics use content-aware grid tracks so suite names like SIMBA-100 never wrap at the hyphen', () => {
    const metricsMatch = studioCss.match(/\.rail-active-metrics\s*\{([^}]*)\}/);
    assert.ok(metricsMatch, 'Expected .rail-active-metrics rule in studio.css');
    assert.match(
      metricsMatch[1],
      // the mass track keeps its content width, so a long suite name (DREAMS CDM SB5) gives way with an ellipsis instead
      /grid-template-columns:\s*minmax\(0,\s*auto\)\s+auto\s+minmax\(max-content,\s*1fr\)/,
      '.rail-active-metrics must use content-aware tracks instead of fixed fractions',
    );
    assert.match(
      studioCss,
      /\.rail-active-metrics\s+\.rail-metric:nth-child\(1\)\s+\.rail-metric-val[\s\S]*?white-space:\s*nowrap/,
      'Suite metric value must stay on one unbroken line',
    );
  });

  it('Status bar preserves full unclipped workspace label on 390px phones', () => {
    const phoneStatusMatch = studioCss.match(
      /@media\s*\(max-width:\s*560px\)\s*\{([\s\S]*?)\n\}/,
    );
    assert.ok(phoneStatusMatch, 'Expected @media (max-width: 560px) status bar rule in studio.css');
    const block = phoneStatusMatch[1];
    assert.match(block, /grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\)\s+auto/);
    assert.match(block, /\.status-group-left\s*\{[^}]*overflow:\s*visible/);
    assert.match(block, /\[data-slot='workspace-ctx'\]\s*~\s*\*\s*\{[^}]*display:\s*none/);
    assert.match(block, /\[data-action='open-github'\]/);
  });

  it('Docs explain why the UI toolkit registry displays 47 entries vs 46 canonical Dual-Engine toolkits', () => {
    assert.match(guideMd, /47 entries.*Native `yt` Workbench/i);
    assert.match(apiMd, /47 entries.*Native `yt` Workbench/i);
  });
});
