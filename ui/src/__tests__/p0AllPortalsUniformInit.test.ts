// Source-level on purpose: checks the order in which the vendored portal JS files declare uniforms, which needs a WebGL context to execute and which happy-dom does not provide; scripts/e2e_portal_pages.py now loads all four portals in headless Chromium on software GL and fails on any page or console error, which catches an init that throws at load but not a wrong order that fails silently.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const REPO_ROOT = resolve(process.cwd(), '..');
const PORTALS = ['cgm', 'icm', 'igm', 'ism'] as const;
const NON_CGM_PORTALS = ['icm', 'igm', 'ism'] as const;

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function extractMakeMaterialUniforms(raymarchSrc: string, portal: string): Set<string> {
  const m = raymarchSrc.match(
    /export\s+function\s+makeMaterial\b[\s\S]*?const\s+uniforms\s*=\s*\{([\s\S]*?)\};\s*\n\s*const\s+mat\b/,
  );
  assert.ok(m, `${portal}: failed to locate makeMaterial uniforms block in raymarch.js`);
  const keys = new Set<string>();
  for (const match of m[1].matchAll(/\b(u[A-Za-z0-9_]+)\s*:/g)) {
    keys.add(match[1]);
  }
  return keys;
}

function extractViewerEarlyInitLines(viewerSrc: string): Map<string, number> {
  const initLine = new Map<string, number>();
  const lines = viewerSrc.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const match of line.matchAll(/\b(?:RM\.uniforms|U)\.(u[A-Za-z0-9_]+)\s*=\s*\{/g)) {
      const name = match[1];
      if (!initLine.has(name)) {
        initLine.set(name, i + 1);
      }
    }
  }
  return initLine;
}

function isExplicitlyGuardedOnLine(line: string, uniformName: string): boolean {
  const escaped = uniformName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Matches:
  //   if (U.uFoo) U.uFoo.value ...
  //   if (cond && U.uFoo) U.uFoo.value ...
  //   if (!U.uFoo) U.uFoo = {value: ...}; else U.uFoo.value = ...
  //   U.uFoo && U.uFoo.value ...
  const guardPatterns = [
    new RegExp(`if\\s*\\([^)]*\\bU\\.${escaped}\\b`),
    new RegExp(`\\bU\\.${escaped}\\s*&&\\s*U\\.${escaped}\\.value\\b`),
  ];
  return guardPatterns.some((re) => re.test(line));
}

describe('P0 (Wave 99B) — All Portals 3D Uniform Initialization Guard', () => {
  it('initializes uBoxHalf in makeMaterial() in canonical shared/js/raymarch.js', () => {
    const raymarchSrc = readRepoFile('portals/shared/js/raymarch.js');
    const uniforms = extractMakeMaterialUniforms(raymarchSrc, 'shared');
    assert.ok(
      uniforms.has('uBoxHalf'),
      'shared/js/raymarch.js makeMaterial() must initialize uBoxHalf',
    );
  });

  it('guards U.uBoxHalf assignments in ICM, IGM, and ISM viewer3d.js', () => {
    for (const portal of NON_CGM_PORTALS) {
      const viewerSrc = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      const lines = viewerSrc.split('\n');
      const uBoxHalfLines = lines
        .map((text, idx) => ({ text, lineNo: idx + 1 }))
        .filter(({ text }) => /\bU\.uBoxHalf\.value\b/.test(text));

      assert.ok(
        uBoxHalfLines.length > 0,
        `${portal}/js/viewer3d.js should reference U.uBoxHalf.value`,
      );
      for (const { text, lineNo } of uBoxHalfLines) {
        assert.ok(
          /if\s*\(\s*!U\.uBoxHalf\s*\)\s*U\.uBoxHalf\s*=\s*\{\s*value\s*:/.test(text),
          `${portal}/js/viewer3d.js:${lineNo} must guard U.uBoxHalf before writing .value: ${text.trim()}`,
        );
      }
    }
  });

  it('ensures every U.<name>.value reference in cgm/icm/igm/ism viewer3d.js is initialized in shared raymarch.js, initialized earlier, or explicitly guarded', () => {
    const raymarchSrc = readRepoFile('portals/shared/js/raymarch.js');
    for (const portal of PORTALS) {
      const viewerSrc = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      const baseUniforms = extractMakeMaterialUniforms(raymarchSrc, portal);
      const earlyInitLine = extractViewerEarlyInitLines(viewerSrc);

      const lines = viewerSrc.split('\n');
      const uninitialized: string[] = [];

      for (let i = 0; i < lines.length; i++) {
        const lineNo = i + 1;
        const line = lines[i];
        // Skip single-line comments
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

        for (const match of line.matchAll(/\bU\.(u[A-Za-z0-9_]+)\.value\b/g)) {
          const name = match[1];
          if (baseUniforms.has(name)) continue;
          const initAt = earlyInitLine.get(name);
          if (initAt !== undefined && initAt <= lineNo) continue;
          if (isExplicitlyGuardedOnLine(line, name)) continue;

          uninitialized.push(`${portal}/js/viewer3d.js:${lineNo} -> U.${name}.value (${trimmed})`);
        }
      }

      assert.deepEqual(
        uninitialized,
        [],
        `Found uninitialized/unguarded U.<name>.value references in ${portal}:\n${uninitialized.join('\n')}`,
      );
    }
  });

  it('ensures zero uninitialized uniforms are accessed before attachRenderStudioParity() in non-CGM portals', () => {
    const raymarchSrc = readRepoFile('portals/shared/js/raymarch.js');
    for (const portal of NON_CGM_PORTALS) {
      const viewerSrc = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      const baseUniforms = extractMakeMaterialUniforms(raymarchSrc, portal);
      const earlyInitLine = extractViewerEarlyInitLines(viewerSrc);

      const parityIdx = viewerSrc.indexOf('attachRenderStudioParity(');
      assert.ok(
        parityIdx > 0,
        `${portal}/js/viewer3d.js must call attachRenderStudioParity()`,
      );
      const preParityLines = viewerSrc.slice(0, parityIdx).split('\n');
      const violations: string[] = [];

      for (let i = 0; i < preParityLines.length; i++) {
        const lineNo = i + 1;
        const line = preParityLines[i];
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

        for (const match of line.matchAll(/\bU\.(u[A-Za-z0-9_]+)\.value\b/g)) {
          const name = match[1];
          if (baseUniforms.has(name)) continue;
          const initAt = earlyInitLine.get(name);
          if (initAt !== undefined && initAt <= lineNo) continue;
          if (isExplicitlyGuardedOnLine(line, name)) continue;
          violations.push(`${portal}/js/viewer3d.js:${lineNo} -> U.${name}.value`);
        }
      }

      assert.deepEqual(
        violations,
        [],
        `${portal}: uninitialized uniform access before attachRenderStudioParity():\n${violations.join('\n')}`,
      );
    }
  });
});
