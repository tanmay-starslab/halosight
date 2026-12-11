// Source-level on purpose: asserts @media rules and button width boxes, which need real layout; real behaviour covered by the e2e_hud_layout.py Playwright job (390px phone viewport).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const studioCss = readFileSync(
  resolve(process.cwd(), 'src/styles/studio.css'),
  'utf8',
);
const statusBarTs = readFileSync(
  resolve(process.cwd(), 'src/components/StatusBar.ts'),
  'utf8',
);

function extractPhoneStatusMediaBlock(css: string): string {
  const match = css.match(/@media\s*\(max-width:\s*560px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(match, 'Expected @media (max-width: 560px) status bar block in studio.css');
  return match[1];
}

describe('Issue #2084: StatusBar 390px phone 2D Maps overlap regression', () => {
  it('compacts .status-group-center quick-action buttons on <=560px phones to fit 4 buttons inside <=120px while meeting WCAG 2.2 SC 2.5.8', () => {
    const phoneBlock = extractPhoneStatusMediaBlock(studioCss);

    const centerGapMatch = phoneBlock.match(
      /\.status-bar\s+\.status-group-center\s*\{[^}]*gap:\s*(\d+)px;/,
    );
    assert.ok(centerGapMatch, 'Expected explicit gap on .status-bar .status-group-center in @media (max-width: 560px)');
    const centerGap = Number(centerGapMatch[1]);

    const btnRuleMatch = phoneBlock.match(
      /\.status-bar\s+\.status-group-center\s+\.sb-icon-btn\s*\{([^}]*)\}/,
    );
    assert.ok(
      btnRuleMatch,
      'Expected 3-class selector .status-bar .status-group-center .sb-icon-btn so it beats injected StatusBar.ts .status-bar .sb-icon-btn specificity',
    );
    const btnBody = btnRuleMatch[1];

    const widthMatch = btnBody.match(/(?:^|[\s;])width:\s*(\d+)px;/);
    const minWidthMatch = btnBody.match(/min-width:\s*(\d+)px;/);
    const paddingMatch = btnBody.match(/padding:\s*0\s+(\d+)px;/);
    assert.ok(widthMatch, 'Expected explicit width on compact center quick-action buttons');
    assert.ok(minWidthMatch, 'Expected explicit min-width on compact center quick-action buttons');
    assert.ok(paddingMatch, 'Expected compact horizontal padding on center quick-action buttons');

    const btnWidth = Number(widthMatch[1]);
    const btnMinWidth = Number(minWidthMatch[1]);
    const btnPadX = Number(paddingMatch[1]);

    // WCAG 2.2 SC 2.5.8 target size minimum is 24x24px.
    assert.ok(btnWidth >= 24, `Expected button width >= 24px (WCAG 2.2 SC 2.5.8), got ${btnWidth}px`);
    assert.ok(btnMinWidth >= 24, `Expected button min-width >= 24px (WCAG 2.2 SC 2.5.8), got ${btnMinWidth}px`);

    // 18px icon + 2*padding + 2px border must fit within btnWidth so icon is not clipped.
    assert.ok(
      18 + 2 * btnPadX + 2 <= btnWidth,
      `Expected 18px icon + padding (${2 * btnPadX}px) + 2px border to fit within ${btnWidth}px`,
    );

    // Zero out icon margin-right inside icon-only phone buttons so icons stay centered.
    assert.match(
      phoneBlock,
      /\.status-bar\s+\.status-group-center\s+\.sb-icon\s*\{[^}]*margin-right:\s*0;/,
      'Expected .status-bar .status-group-center .sb-icon to reset margin-right: 0 on phones',
    );

    // 2D Maps ('fits') workspace renders 4 center quick-action buttons: 3D Sync, PV Slit, FITS, PNG.
    const fitsCenterMatch = statusBarTs.match(
      /this\.renderedCenterWs\s*=\s*'fits';[\s\S]*?this\.centerCtxEl\.innerHTML\s*=\s*`([\s\S]*?)`;/,
    );
    assert.ok(fitsCenterMatch, 'Expected fits workspace centerCtxEl markup in StatusBar.ts');
    const fitsButtonCount = (fitsCenterMatch[1].match(/<button\b/g) ?? []).length;
    assert.equal(fitsButtonCount, 4, 'Expected 4 center quick-action buttons in 2D Maps workspace');

    // Total width of 4 buttons + 3 gaps must fit cleanly inside <= 120px (well under 145.2px center track on 390px phone).
    const totalCenterWidth = fitsButtonCount * btnWidth + (fitsButtonCount - 1) * centerGap;
    assert.ok(
      totalCenterWidth <= 120,
      `Expected 4 center buttons + gaps (${totalCenterWidth}px) <= 120px to prevent 390px overlap`,
    );
  });

  it('does not constrain .status-group-center .sb-icon-btn width on desktop or tablet viewports (>560px)', () => {
    const cssWithoutPhoneMedia = studioCss.replace(
      /@media\s*\(max-width:\s*560px\)\s*\{[\s\S]*?\n\}/,
      '',
    );
    assert.doesNotMatch(
      cssWithoutPhoneMedia,
      /\.status-group-center\s+\.sb-icon-btn\s*\{[^}]*width:\s*28px/,
      'Compact 28px width must be scoped strictly to @media (max-width: 560px)',
    );
  });
});
