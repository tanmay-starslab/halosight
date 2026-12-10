import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { formatMathHtml } from '../mathFormat';

// Bridge unit_warnings come from untrusted snapshot files and reach the tooltip body through
// `innerHTML = formatMathHtml(...)` (unifiedTooltip.ts), so they must be escaped.
describe('import warnings in the load-status tooltip', () => {
  it('escapes markup carried in a warning string', () => {
    const html = formatMathHtml('<img src=x onerror=alert(1)> UnitLength_in_cm not found, assuming kpc/h');
    assert.ok(!html.includes('<img'), html);
    assert.ok(html.includes('&lt;img'), html);
  });

  it('keeps every word of real bridge warnings readable', () => {
    const warnings = [
      'Gas Density not found; placeholder rho = 1e-27 g/cm^3 for every cell',
      'SWIFT HydroScheme Kernel gamma not found; SmoothingLengths scaled to support radius assuming SWIFT\'s default Cubic spline (M4) kernel',
    ];
    for (const w of warnings) {
      const text = formatMathHtml(w).replace(/<[^>]+>/g, '');
      for (const word of ['not found', 'placeholder', 'Kernel gamma'].filter((k) => w.includes(k))) {
        assert.ok(text.includes(word), `${word} lost in ${text}`);
      }
    }
  });

  it('Hdf5Modal renders the list through the unified tooltip, not a title attribute', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/Hdf5Modal.ts'), 'utf8');
    const body = src.slice(src.indexOf('private renderLoadFeedback'), src.indexOf('private formatStreamingTelemetry'));
    assert.match(body, /setAttribute\('data-tip', this\.lastLoadWarnings\.join\('\\n'\)\)/);
    assert.ok(!/\.title\s*=|'title'/.test(body));
  });
});
