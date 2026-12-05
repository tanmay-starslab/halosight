import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

const srcRoot = resolve(process.cwd(), 'src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : walk(full);
    return /\.(css|ts)$/.test(name) ? [full] : [];
  });
}

describe('responsive and touch layout', () => {
  it('sizes viewport-height boxes with the dynamic --vh token, never a bare 100vh', () => {
    const studioCss = readFileSync(join(srcRoot, 'styles/studio.css'), 'utf8');
    assert.match(studioCss, /:root\s*\{\s*--vh:\s*100vh;\s*\}/);
    assert.match(studioCss, /@supports\s*\(height:\s*100dvh\)\s*\{\s*:root\s*\{\s*--vh:\s*100dvh;\s*\}\s*\}/);

    const offenders: string[] = [];
    for (const file of [...walk(join(srcRoot, 'styles')), ...walk(join(srcRoot, 'components'))]) {
      const text = readFileSync(file, 'utf8')
        .replace(/var\(--vh, 100vh\)/g, '')
        .replace(/--vh:\s*100vh;/g, '');
      text.split('\n').forEach((line, i) => {
        if (/\b100vh\b/.test(line)) offenders.push(`${file.slice(srcRoot.length + 1)}:${i + 1}`);
      });
    }
    assert.deepEqual(offenders, []);
  });
});
