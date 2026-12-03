import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const readComponent = (name: string): string =>
  readFileSync(resolve(process.cwd(), 'src', 'components', name), 'utf8');

const TARGET_MODALS = [
  'DspsToolkitModal.ts',
  'PowderdayToolkitModal.ts',
  'BayesianAbsorberModal.ts',
  'UpstreamDynamicsWorkbenchModal.ts',
  'UniversalImporterModal.ts',
  'VoInteropModal.ts',
  'YtWorkbenchModal.ts',
] as const;

/**
 * Verify that every visible <input>, <select>, and <textarea> in a component
 * source file has an explicit WCAG 1.3.1 / 4.1.2 accessible name via:
 *   - aria-label or aria-labelledby attribute
 *   - an enclosing <label>...</label>
 *   - a matching <label for="<id>"> in the same template
 */
function findUnlabeledFormControls(source: string): string[] {
  const violations: string[] = [];
  const tagRe = /<(input|select|textarea)\b[^>]*>/gs;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(source)) !== null) {
    const tag = match[0];
    // Ignore hidden file inputs or type="hidden"
    if (/\btype=["']hidden["']/.test(tag)) continue;
    if (/\btype=["']file["']/.test(tag) && /\bhidden\b/.test(tag)) continue;

    if (/\baria-label(?:ledby)?=/.test(tag)) continue;

    const before = source.slice(0, match.index);
    const lineno = before.split('\n').length;

    // Check for enclosing <label> within the preceding 600 chars
    const lookback = before.slice(-600);
    const lastLabelOpen = lookback.lastIndexOf('<label');
    const lastLabelClose = lookback.lastIndexOf('</label>');
    if (lastLabelOpen !== -1 && lastLabelOpen > lastLabelClose) {
      continue;
    }

    // Check for <label for="..."> matching this element's id="..."
    const idMatch = /\bid=["']([^"']+)["']/.exec(tag);
    if (idMatch) {
      const escapedId = idMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const forRe = new RegExp(`<label\\b[^>]*\\bfor=["']${escapedId}["']`);
      if (forRe.test(source)) {
        continue;
      }
    }

    violations.push(`line ${lineno}: ${tag.split('\n')[0].slice(0, 120)}`);
  }
  return violations;
}

describe('Wave-78B WCAG 1.3.1 / 4.1.2 modal form control accessible names (A54A-05)', () => {
  for (const modalFile of TARGET_MODALS) {
    it(`ensures every visible form control in ${modalFile} has an accessible name`, () => {
      const src = readComponent(modalFile);
      const violations = findUnlabeledFormControls(src);
      assert.deepEqual(
        violations,
        [],
        `Unlabeled visible form controls in ${modalFile}:\n${violations.join('\n')}`,
      );
    });
  }

  it('associates DspsToolkitModal sliders and selects with <label for="...">', () => {
    const src = readComponent('DspsToolkitModal.ts');
    const expectedIds = [
      'dsps-redshift',
      'dsps-lgm-halo',
      'dsps-lgm-crit',
      'dsps-t-quench',
      'dsps-dt-quench',
      'dsps-lg-q-drop',
      'dsps-lg-z-solar',
      'dsps-a-v',
      'dsps-dust-law',
      'dsps-filter-suite',
    ];
    for (const id of expectedIds) {
      assert.ok(src.includes(`for="${id}"`), `Missing <label for="${id}"> in DspsToolkitModal.ts`);
      assert.ok(src.includes(`id="${id}"`), `Missing id="${id}" in DspsToolkitModal.ts`);
    }
  });

  it('associates PowderdayToolkitModal selects and sliderHtml range inputs with <label for="...">', () => {
    const src = readComponent('PowderdayToolkitModal.ts');
    for (const id of ['pd-preset-select', 'pd-suite-select', 'pd-dust-law-select']) {
      assert.ok(src.includes(`for="${id}"`), `Missing <label for="${id}"> in PowderdayToolkitModal.ts`);
      assert.ok(src.includes(`id="${id}"`), `Missing id="${id}" in PowderdayToolkitModal.ts`);
    }
    assert.ok(
      src.includes('<label for="${inputId}">${label}</label>') &&
        src.includes('<input id="${inputId}" class="pd-range"'),
      'Expected sliderHtml() to associate <label for="${inputId}"> with <input id="${inputId}">',
    );
  });

  it('provides explicit aria-label attributes for table/inline controls in the remaining 5 modals', () => {
    const ba = readComponent('BayesianAbsorberModal.ts');
    assert.match(ba, /data-col="ion"\s+aria-label=/);
    assert.match(ba, /data-col="log_n"\s+aria-label=/);
    assert.match(ba, /data-col="sigma"\s+aria-label=/);
    assert.match(
      ba,
      /\[data-col="log_n"\]'\)?\??\.setAttribute\(\s*'aria-label',\s*`Log10 column density for \$\{nextIon\} row \$\{idx \+ 1\}`/,
      'Expected ion selector change handler to sync log_n aria-label',
    );
    assert.match(
      ba,
      /\[data-col="sigma"\]'\)?\??\.setAttribute\(\s*'aria-label',\s*`Column density uncertainty sigma for \$\{nextIon\} row \$\{idx \+ 1\}`/,
      'Expected ion selector change handler to sync sigma aria-label',
    );

    const udw = readComponent('UpstreamDynamicsWorkbenchModal.ts');
    assert.match(udw, /id="udw-ic-path"\s+aria-label=/);
    assert.match(udw, /id="udw-ic-frame"\s+aria-label=/);

    const uimp = readComponent('UniversalImporterModal.ts');
    assert.match(uimp, /data-slot="path-input"\s+aria-label=/);

    const vo = readComponent('VoInteropModal.ts');
    assert.match(vo, /data-session-paste\s+aria-label=/);

    const yt = readComponent('YtWorkbenchModal.ts');
    assert.match(yt, /data-input="cut-combinator"\s+aria-label=/);
  });
});

describe('Wave-78B MacroRecorderModal failing response selection (A54A-06)', () => {
  it('reads error text and HTTP status from the actual failing response rather than unconditionally pyRes', () => {
    const src = readComponent('MacroRecorderModal.ts');
    assert.match(
      src,
      /const\s+failedRes\s*=\s*\[valRes,\s*pyRes,\s*nbRes\]\.find\(\(r\)\s*=>\s*!r\.ok\)/,
      'Expected MacroRecorderModal to select the first non-OK response from [valRes, pyRes, nbRes]',
    );
    assert.match(src, /await\s+failedRes\.text\(\)/);
    assert.match(src, /HTTP \$\{failedRes\.status\}/);
    assert.doesNotMatch(
      src,
      /if\s*\(!valRes\.ok\s*\|\|\s*!pyRes\.ok\s*\|\|\s*!nbRes\.ok\)\s*\{\s*const\s+errBody\s*=\s*await\s+pyRes\.text\(\)/s,
    );
  });
});
