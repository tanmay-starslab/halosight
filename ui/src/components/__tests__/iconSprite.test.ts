import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const spriteSource = readFileSync(
  resolve(process.cwd(), 'src', 'components', 'IconSprite.ts'),
  'utf8',
);

function extractSymbol(id: string): string {
  const re = new RegExp(`<symbol\\s+id="${id}"[\\s\\S]*?<\\/symbol>`);
  const match = spriteSource.match(re);
  assert.ok(match, `Expected symbol #${id} in IconSprite.ts`);
  return match[0];
}

function extractPathD(symbolMarkup: string): string {
  const match = symbolMarkup.match(/<path\s+d="([^"]+)"/);
  assert.ok(match, 'Expected <path d="..."> inside symbol');
  return match[1];
}

describe('IconSprite #cgs-settings cogwheel glyph', () => {
  it('uses a closed toothed gear path distinct from #cgs-sun', () => {
    const settingsSymbol = extractSymbol('cgs-settings');
    const sunSymbol = extractSymbol('cgs-sun');

    const settingsPath = extractPathD(settingsSymbol);
    const sunPath = extractPathD(sunSymbol);

    assert.match(
      settingsPath,
      /[zZ]\s*$/,
      '#cgs-settings should use a closed gear outline path ending in z/Z',
    );
    assert.ok(
      settingsSymbol.includes('<circle cx="12" cy="12" r="3"'),
      '#cgs-settings should include a center gear bore circle',
    );
    assert.notEqual(
      settingsPath,
      sunPath,
      '#cgs-settings path must be distinct from #cgs-sun',
    );
    assert.ok(
      !sunPath.endsWith('z') && !sunPath.endsWith('Z'),
      '#cgs-sun uses open radial rays, visually distinct from the closed gear',
    );
  });
});
