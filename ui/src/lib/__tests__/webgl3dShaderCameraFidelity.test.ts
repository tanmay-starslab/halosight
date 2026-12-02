import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import {
  RAYMARCH_COMPUTE_WGSL,
  computeCameraBasis,
  // @ts-expect-error -- plain JS portal module without type declarations
} from '../../../../portals/cgm/js/webgpu_engine.js';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function dot3(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function len3(a: number[]): number {
  return Math.hypot(a[0], a[1], a[2]);
}

test('WebGPU computeCameraBasis stays orthonormal at poles and zero-distance target', () => {
  const cases: Array<{ name: string; pos: number[]; tgt: number[]; up: number[] }> = [
    { name: 'standard view', pos: [0, 0, 2.8], tgt: [0, 0, 0], up: [0, 1, 0] },
    { name: 'north pole collinear +Y', pos: [0, 5, 0], tgt: [0, 0, 0], up: [0, 1, 0] },
    { name: 'south pole collinear -Y', pos: [0, -5, 0], tgt: [0, 0, 0], up: [0, 1, 0] },
    { name: 'face-on collinear +Z', pos: [0, 0, 5], tgt: [0, 0, 0], up: [0, 0, 1] },
    { name: 'zero-distance target', pos: [1, 2, 3], tgt: [1, 2, 3], up: [0, 1, 0] },
    { name: 'degenerate zero up hint', pos: [3, 0, 4], tgt: [0, 0, 0], up: [0, 0, 0] },
  ];

  for (const tc of cases) {
    const { fwd, right, up } = computeCameraBasis(tc.pos, tc.tgt, tc.up);
    for (const vec of [fwd, right, up]) {
      assert.ok(vec.every(Number.isFinite), `${tc.name}: basis contains non-finite component`);
      assert.ok(Math.abs(len3(vec) - 1) < 1e-6, `${tc.name}: expected unit vector, got len=${len3(vec)}`);
    }
    assert.ok(Math.abs(dot3(fwd, right)) < 1e-6, `${tc.name}: fwd and right not orthogonal`);
    assert.ok(Math.abs(dot3(fwd, up)) < 1e-6, `${tc.name}: fwd and up not orthogonal`);
    assert.ok(Math.abs(dot3(right, up)) < 1e-6, `${tc.name}: right and up not orthogonal`);
  }

  // WGSL also guards normalize(rdRaw) against zero-length vectors
  assert.match(RAYMARCH_COMPUTE_WGSL, /let rdLen = length\(rdRaw\);/);
  assert.match(RAYMARCH_COMPUTE_WGSL, /select\(vec3<f32>\(0\.0, 0\.0, -1\.0\), rdRaw \/ rdLen, rdLen > 1e-8\)/);
});

test('All sibling 3D portals dispose GPU resources, unregister context-loss listeners, and clamp prCap on restore', () => {
  const portals = [
    'portals/cgm/js/viewer3d.js',
    'portals/icm/js/viewer3d.js',
    'portals/igm/js/viewer3d.js',
    'portals/ism/js/viewer3d.js',
  ];
  for (const rel of portals) {
    const src = readRepoFile(rel);
    assert.match(src, /let prCap = Infinity;/, `${rel}: missing prCap`);
    assert.match(src, /const onCtxLost = ev => \{/, `${rel}: missing named onCtxLost`);
    assert.match(src, /const onCtxRestored = \(\) => \{/, `${rel}: missing named onCtxRestored`);
    assert.match(src, /prCap = Math\.min\(prCap, 1\); PR = Math\.min\(PR, 1\); exactPR = Math\.min\(exactPR, 1\);/, `${rel}: missing prCap/PR/exactPR clamp on restore`);
    assert.match(src, /canvas\.removeEventListener\("webglcontextlost", onCtxLost\)/, `${rel}: missing webglcontextlost removal`);
    assert.match(src, /canvas\.removeEventListener\("webglcontextrestored", onCtxRestored\)/, `${rel}: missing webglcontextrestored removal`);
    assert.match(src, /clearTimeout\(restoreTimer\)/, `${rel}: missing restoreTimer clear`);
    assert.match(src, /disposeObj\(RM\.empty1\); disposeObj\(RM\.empty4\); disposeObj\(RM\.tfTex\); disposeObj\(tfTex\);/, `${rel}: missing RM texture disposal`);
    assert.match(src, /disposeObj\(volMesh\.geometry\); disposeObj\(blitGeom\);/, `${rel}: missing volMesh/blitGeom disposal`);
    assert.match(src, /tfEd\.dispose\?\.\(\);/, `${rel}: missing tfEd disposal`);
    assert.match(src, /renderer\.forceContextLoss\?\.\(\);/, `${rel}: missing forceContextLoss()`);
  }
});

test('3D-to-2D sightline picking clips segments against near plane in all 4 portals', () => {
  const portals = [
    'portals/cgm/js/viewer3d.js',
    'portals/icm/js/viewer3d.js',
    'portals/igm/js/viewer3d.js',
    'portals/ism/js/viewer3d.js',
  ];
  for (const rel of portals) {
    const src = readRepoFile(rel);
    assert.match(src, /const zNear = -Math\.max\(camera\.near \|\| 1e-4, 1e-4\);/, `${rel}: missing near-plane zNear`);
    assert.match(src, /if \(v0\.z > zNear && v1\.z > zNear\) return null;/, `${rel}: missing both-behind reject`);
    assert.match(src, /if \(v0\.z > zNear\) \{ const t = \(zNear - v0\.z\) \/ \(v1\.z - v0\.z\); v0\.lerp\(v1, t\); \}/, `${rel}: missing v0 near clip`);
    assert.match(src, /else if \(v1\.z > zNear\) \{ const t = \(zNear - v1\.z\) \/ \(v0\.z - v1\.z\); v1\.lerp\(v0, t\); \}/, `${rel}: missing v1 near clip`);
  }

  // Numerical verification with a real Three.js PerspectiveCamera
  const cam = new THREE.PerspectiveCamera(45, 1, 0.5, 5000);
  cam.position.set(0, 0, 50);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();

  // Sightline spanning from behind the camera (+400) to in front (-400) along z, offset at x=0, y=0
  const v0 = new THREE.Vector3(0, 0, 400).applyMatrix4(cam.matrixWorldInverse);
  const v1 = new THREE.Vector3(0, 0, -400).applyMatrix4(cam.matrixWorldInverse);
  const zNear = -cam.near;
  assert.ok(v0.z > zNear && v1.z < zNear, 'test setup: one endpoint behind near plane, one in front');
  const t = (zNear - v0.z) / (v1.z - v0.z);
  v0.lerp(v1, t);
  assert.ok(Math.abs(v0.z - zNear) < 1e-6);
  v0.applyMatrix4(cam.projectionMatrix);
  v1.applyMatrix4(cam.projectionMatrix);
  assert.ok(Number.isFinite(v0.x) && Number.isFinite(v0.y));
  assert.ok(Number.isFinite(v1.x) && Number.isFinite(v1.y));
  assert.ok(Math.abs(v0.x) < 1e-6 && Math.abs(v0.y) < 1e-6, 'clipped segment projects to viewport center');
});

test('Custom ray picker handles OrthographicCamera without NaN and cleans up GPU + keydown listener', () => {
  const pickers = [
    'portals/shared/js/picker.js',
    'portals/icm/js/picker.js',
    'portals/igm/js/picker.js',
  ];
  for (const rel of pickers) {
    const src = readRepoFile(rel);
    assert.match(src, /if \(cam\.isOrthographicCamera \|\| !Number\.isFinite\(cam\.fov\)\)/, `${rel}: missing orthographic guard in kpcPerPx`);
    assert.match(src, /const onKey = ev => \{ if \(ev\.key === "Escape" && mode\) exit\(\); \};/, `${rel}: missing named onKey`);
    assert.match(src, /removeEventListener\("keydown", onKey\);/, `${rel}: missing keydown listener removal in destroy()`);
    assert.match(src, /for \(const o of \[G\.disc, G\.ring, G\.h0, G\.h1, G\.line, G\.cone\]\)/, `${rel}: missing geometry/material disposal in destroy()`);
  }

  // Numerical check with real Three.js OrthographicCamera
  const ortho = new THREE.OrthographicCamera(-200, 200, 150, -150, 0.1, 5000);
  ortho.zoom = 2;
  const h = 600;
  const kpcPerPx = Math.abs(ortho.top - ortho.bottom) / (Math.max(1e-6, ortho.zoom || 1) * h);
  assert.ok(Number.isFinite(kpcPerPx) && Math.abs(kpcPerPx - 0.25) < 1e-12);
});

test('Keyboard pitch orbit clamps polar angle away from poles and goTo guards antiparallel camera.up', () => {
  const portals = [
    'portals/cgm/js/viewer3d.js',
    'portals/icm/js/viewer3d.js',
    'portals/igm/js/viewer3d.js',
    'portals/ism/js/viewer3d.js',
  ];
  for (const rel of portals) {
    const src = readRepoFile(rel);
    assert.match(src, /const POLAR_EPS = 0\.02;/, `${rel}: missing POLAR_EPS polar clamp`);
    assert.match(src, /targetPhi = Math\.max\(POLAR_EPS, Math\.min\(Math\.PI - POLAR_EPS, phi - deg \* Math\.PI \/ 180\)\)/, `${rel}: missing clamped polar pitch`);
    assert.match(src, /if \(camera\.up\.lengthSq\(\) < 1e-8\)/, `${rel}: missing antiparallel goTo up fallback`);
  }

  // Simulate repeated ArrowDown presses toward north pole: never crosses POLAR_EPS or produces NaN
  const POLAR_EPS = 0.02;
  const upN = new THREE.Vector3(0, 1, 0);
  const off = new THREE.Vector3(0, 0, 500);
  for (let i = 0; i < 40; i++) {
    const right = new THREE.Vector3().crossVectors(off, upN);
    if (right.lengthSq() < 1e-10) right.set(1, 0, 0);
    right.normalize();
    const phi = off.angleTo(upN);
    const targetPhi = Math.max(POLAR_EPS, Math.min(Math.PI - POLAR_EPS, phi - 5 * Math.PI / 180));
    const delta = phi - targetPhi;
    if (Math.abs(delta) > 1e-7) off.applyAxisAngle(right, delta);
  }
  const finalPhi = off.angleTo(upN);
  assert.ok(Number.isFinite(finalPhi), 'final polar angle must be finite');
  assert.ok(Math.abs(finalPhi - POLAR_EPS) < 1e-5, `expected clamped phi ~ ${POLAR_EPS}, got ${finalPhi}`);
});

test('Optically thin dust shader preserves analytic (1 - exp(-tau)) / tau -> 1 limit across all portals', () => {
  const portals = [
    'portals/cgm/js/viewer3d.js',
    'portals/icm/js/viewer3d.js',
    'portals/igm/js/viewer3d.js',
    'portals/ism/js/viewer3d.js',
  ];
  for (const rel of portals) {
    const src = readRepoFile(rel);
    assert.doesNotMatch(src, /\/ max\(tau, vec3\(1e-5\)\)/, `${rel}: still has broken 1e-5 denominator clamp`);
    assert.match(src, /vec3 dustPhi = mix\(\(1\.0 - att\) \/ max\(tau, vec3\(1e-4\)\), 1\.0 - 0\.5 \* tau, vec3\(lessThan\(tau, vec3\(1e-4\)\)\)\);/, `${rel}: missing small-tau Taylor guard`);
  }

  // Numerical accuracy check across optically thin and thick regimes
  const dustPhi = (tau: number) => (tau < 1e-4 ? 1.0 - 0.5 * tau : (1.0 - Math.exp(-tau)) / tau);
  for (const tau of [0, 1e-9, 1e-7, 1e-5, 1e-4, 1e-2, 0.5, 2.0]) {
    const val = dustPhi(tau);
    const exact = tau === 0 ? 1.0 : -Math.expm1(-tau) / tau;
    assert.ok(Math.abs(val - exact) < 1e-8, `tau=${tau}: got ${val}, expected ${exact}`);
  }
});

test('Additive cloud-shell shader guards zero-length vN and vV against NaN bloom poisoning', () => {
  const src = readRepoFile('portals/learn/how-a-spectrum-is-made/js/stage/shells.js');
  assert.doesNotMatch(src, /normalize\(vN\)/, 'shells.js must not call unguarded normalize(vN)');
  assert.doesNotMatch(src, /normalize\(vV\)/, 'shells.js must not call unguarded normalize(vV)');
  assert.match(src, /float nLen = length\(vN\), vLen = length\(vV\);/);
  assert.match(src, /if \(nLen < 1e-6 \|\| vLen < 1e-6\) \{ o = vec4\(0\.0\); return; \}/);
});

test('Explainer stage refreshes DPR on resize, disposes GPU/timer queries, and unified3d syncs point-size DPR', () => {
  const stageSrc = readRepoFile('portals/learn/how-a-spectrum-is-made/js/stage/stage.js');
  assert.match(stageSrc, /const calcDpr = \(\) => Math\.min\(opts\.dpr \?\? globalThis\.devicePixelRatio \?\? 1, opts\.maxDpr \?\? 2\);/);
  assert.match(stageSrc, /function resize\(\) \{\s*renderer\.setPixelRatio\(calcDpr\(\)\);/);
  assert.match(stageSrc, /while \(qPend\.length\) \{ const p = qPend\.shift\(\); try \{ gl\.deleteQuery\(p\.q\); \}/);
  assert.match(stageSrc, /RM\.empty1\?\.dispose\?\.\(\); RM\.empty4\?\.dispose\?\.\(\); RM\.lutTex\?\.dispose\?\.\(\); RM\.tfTex\?\.dispose\?\.\(\);/);
  assert.match(stageSrc, /renderer\.forceContextLoss\?\.\(\); renderer\.dispose\(\);/);

  const u3dSrc = readRepoFile('portals/unified3d/index.html');
  assert.match(u3dSrc, /smbhPoint\.onBeforeRender = \(r\) => \{[\s\S]*?smbhMat\.uniforms\.uSize\.value = 26 \* prNow;/);
  assert.match(u3dSrc, /subsetPointsObj\.onBeforeRender = \(r\) => \{[\s\S]*?mat\.uniforms\.uSize\.value = baseSubsetSize \* prNow;/);
});
