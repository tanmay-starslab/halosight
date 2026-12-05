import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG as CGM_FRAG, applyEmissionMode, strictPatch } from '../../../../portals/cgm/js/raymarch.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG as ICM_FRAG } from '../../../../portals/icm/js/raymarch.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG as IGM_FRAG } from '../../../../portals/igm/js/raymarch.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG as ISM_FRAG } from '../../../../portals/ism/js/raymarch.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { POSTFX_BLIT_FRAGMENT } from '../../../../portals/cgm/js/renderStudioCompat.js';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

interface GlslFunction {
  name: string;
  startIndex: number;
  body: string;
}

/**
 * Extract top-level GLSL ES 3.00 function definitions (returnType name(args) { ... }).
 * Ignores control-flow statements and struct definitions.
 */
function parseGlslFunctions(rawSrc: string): GlslFunction[] {
  const src = stripGlslComments(rawSrc);
  const fns: GlslFunction[] = [];
  const fnRe =
    /(?:^|\n)\s*(?:highp|mediump|lowp)?\s*(?:void|bool|int|uint|float|vec[234]|ivec[234]|uvec[234]|bvec[234]|mat[234](?:x[234])?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(src)) !== null) {
    const name = m[1];
    const openBraceIdx = src.indexOf('{', m.index + m[0].length - 1);
    if (openBraceIdx < 0) continue;
    let depth = 0;
    let i = openBraceIdx;
    for (; i < src.length; i++) {
      const ch = src[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    fns.push({
      name,
      startIndex: m.index,
      body: src.slice(openBraceIdx + 1, i),
    });
    fnRe.lastIndex = i + 1;
  }
  return fns;
}

/**
 * GLSL ES 3.00 forbids calling a user-defined function before it is declared
 * (unless a forward prototype exists before the call site).
 */
function assertGlslDeclarationBeforeUse(shaderName: string, shaderSrc: string): void {
  const fns = parseGlslFunctions(shaderSrc);
  assert.ok(fns.length > 0, `${shaderName}: expected at least one GLSL function`);
  const declPos = new Map<string, number>();
  for (const fn of fns) {
    if (!declPos.has(fn.name)) declPos.set(fn.name, fn.startIndex);
  }
  const stripped = stripGlslComments(shaderSrc);
  const violations: string[] = [];

  for (const fn of fns) {
    const callRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    let cm: RegExpExecArray | null;
    while ((cm = callRe.exec(fn.body)) !== null) {
      const callee = cm[1];
      if (callee === fn.name) continue;
      const calleePos = declPos.get(callee);
      if (calleePos === undefined) continue;
      if (calleePos > fn.startIndex) {
        // Check for an explicit forward prototype before fn.startIndex
        const prefix = stripped.slice(0, fn.startIndex);
        const protoRe = new RegExp(`\\b${callee}\\s*\\([^)]*\\)\\s*;`);
        if (!protoRe.test(prefix)) {
          violations.push(
            `${shaderName}: function '${fn.name}' calls '${callee}()' before '${callee}' is declared (GLSL3 compile error)`,
          );
        }
      }
    }
  }
  assert.deepEqual(violations, [], violations.join('\n'));
}

/**
 * Replays the exact RM.material.fragmentShader patch chain from portals/cgm/js/viewer3d.js
 * onto portals/cgm/js/raymarch.js FRAG so any broken `.replace(...)` or GLSL3 ordering bug
 * fails immediately in CI.
 */
function buildPatchedCgmFragmentShader(): string {
  const viewerSrc = readRepoFile('portals/cgm/js/viewer3d.js');
  const startMarker = 'const mustHave = t =>';
  const endMarker = 'const half = lv =>';
  const startIdx = viewerSrc.indexOf(startMarker);
  const endIdx = viewerSrc.indexOf(endMarker, startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx, 'Could not locate shader patch block in portals/cgm/js/viewer3d.js');

  const patchBlock = viewerSrc.slice(startIdx, endIdx);
  const RM = { material: { fragmentShader: String(CGM_FRAG) } };
  const U: Record<string, unknown> = {};
  const T = {
    Vector3: class Vector3 {
      constructor(public x = 0, public y = 0, public z = 0) {}
    },
  };
  const runner = new Function('RM', 'U', 'T', 'applyEmissionMode', 'strictPatch', patchBlock);
  runner(RM, U, T, applyEmissionMode, strictPatch);
  return RM.material.fragmentShader;
}

test('P0 3D blank-render regression: patched CGM RM.material fragment shader obeys GLSL3 declaration-before-use', () => {
  const patched = buildPatchedCgmFragmentShader();

  // Verify key patches actually landed
  assert.ok(patched.includes('float starDustVal(vec3 p, int l)'), 'starDustVal must be injected into CGM shader');
  assert.ok(patched.includes('uniform vec3 uClipMin, uClipMax;'), 'clip-plane uniforms must be injected into CGM shader');
  assert.ok(patched.includes('uniform float uDust, uDustScat, uStarCrisp, uStarBloom, uL1Half;'), 'dust/star uniforms must be injected');

  // Specifically verify starDustVal is declared AFTER int pick(...) and BEFORE void main()
  const pickIdx = patched.indexOf('int pick(vec3 have, vec3 p, int below)');
  const starDustValIdx = patched.indexOf('float starDustVal(vec3 p, int l)');
  const mainIdx = patched.indexOf('void main()');
  assert.ok(pickIdx > 0, 'pick() must exist in CGM shader');
  assert.ok(starDustValIdx > pickIdx, 'starDustVal() must be declared after pick() in GLSL ES 3.00');
  assert.ok(mainIdx > starDustValIdx, 'starDustVal() must be declared before main()');

  // Verify EVERY function call in the entire patched CGM fragment shader obeys GLSL3 declaration order
  assertGlslDeclarationBeforeUse('cgm/RM.material.fragmentShader', patched);
});

test('P0 3D shader regression: blitMat and POSTFX_BLIT_FRAGMENT obey GLSL3 declaration-before-use and stay in parity', () => {
  const viewerSrc = readRepoFile('portals/cgm/js/viewer3d.js');
  const blitMatch = viewerSrc.match(
    /const blitMat = new T\.ShaderMaterial\(\{[\s\S]*?fragmentShader:\s*`([^`]*)`/,
  );
  assert.ok(blitMatch && blitMatch[1], 'Could not extract blitMat fragmentShader from portals/cgm/js/viewer3d.js');
  assert.equal(
    blitMatch[1],
    String(POSTFX_BLIT_FRAGMENT),
    'CGM blitMat fragmentShader must stay in exact parity with renderStudioCompat.js POSTFX_BLIT_FRAGMENT',
  );
  assertGlslDeclarationBeforeUse('cgm/blitMat.fragmentShader', blitMatch[1]);
  assertGlslDeclarationBeforeUse('renderStudioCompat/POSTFX_BLIT_FRAGMENT', String(POSTFX_BLIT_FRAGMENT));
});

test('P0 3D shader regression: ICM, IGM, and ISM base raymarch shaders obey GLSL3 declaration-before-use', () => {
  assertGlslDeclarationBeforeUse('icm/raymarch.FRAG', String(ICM_FRAG));
  assertGlslDeclarationBeforeUse('igm/raymarch.FRAG', String(IGM_FRAG));
  assertGlslDeclarationBeforeUse('ism/raymarch.FRAG', String(ISM_FRAG));
});
