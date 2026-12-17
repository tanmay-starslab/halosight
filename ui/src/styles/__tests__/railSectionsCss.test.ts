// Source-level on purpose: the contract is flex and overflow declarations in rail-sections.css and happy-dom does no layout; the rendered fill is measured by ui/scripts/qa_rail_sections_layout.mjs in headless Chromium.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';

const css = readFileSync(resolve(process.cwd(), 'src/styles/rail-sections.css'), 'utf8');
const rule = (sel: string): string => {
  const m = new RegExp(`${sel.replace(/[.[\]'=*]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(m, `rule ${sel} missing`);
  return m[1].replace(/\s+/g, ' ');
};

describe('rail sections layout contract', () => {
  test('the stack grows to fill the rail and cannot collapse to nothing', () => {
    const r = rule('.scale-rail .rail-sections');
    assert.match(r, /flex:\s*1 1 auto/);
    assert.match(r, /min-height:\s*\d+px/);
  });
  test('open sections share the leftover height, collapsed ones are header only', () => {
    assert.match(rule(".rail-sec[data-open='1']"), /flex:\s*1 1 auto/);
    assert.match(rule('.rail-sec'), /flex:\s*0 0 auto/);
  });
  test('bodies scroll inside, never grow the rail', () => {
    const r = rule('.rail-sec-body');
    assert.match(r, /overflow-y:\s*auto/);
    assert.match(r, /min-height:\s*0/);
  });
  test('no title= and no dot separators in the component', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/RailSections.ts'), 'utf8');
    assert.ok(!/\btitle="/.test(src));
    assert.ok(!new RegExp(`[${String.fromCharCode(0xb7, 0x2022)}]`).test(src));
  });
  test('rows meet the 24px target size and scroll bodies are keyboard focusable', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/rail-sections.css'), 'utf8');
    assert.match(css, /\.rail-row \{[^}]*min-height:\s*24px/);
    const src = readFileSync(resolve(process.cwd(), 'src/components/RailSections.ts'), 'utf8');
    assert.match(src, /class="rail-sec-body"[^>]*tabindex="0"/);
  });
});
