import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  frameCount,
  parseCameraPose,
  pathDuration,
  poseAtFrame,
  poseAtTime,
  slerpUnit,
  type CameraKeyframe,
  type Vec3,
} from '../cameraPath';

const R = 300;
const key = (position: Vec3, duration = 2, target: Vec3 = [0, 0, 0], up: Vec3 = [0, 0, 1], fov = 40): CameraKeyframe => ({
  position,
  target,
  up,
  fov,
  duration,
});
// Four keys 90 deg apart on a circle of radius R around a fixed target, closing back on the first.
const orbit: CameraKeyframe[] = [
  key([R, 0, 0]),
  key([0, R, 0]),
  key([-R, 0, 0]),
  key([0, -R, 0]),
  key([R, 0, 0]),
];
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('camera path keyframes', () => {
  it('counts frames from the path duration, independent of display rate', () => {
    assert.equal(pathDuration(orbit), 8);
    assert.equal(frameCount(orbit, 30), 241);
    assert.equal(frameCount(orbit, 24), 193);
    assert.equal(frameCount([], 30), 0);
    assert.equal(frameCount([orbit[0]], 30), 1);
  });

  it('hits every stored pose within 1e-6 at its key time, also with unequal durations', () => {
    const keys = [key([R, 0, 0], 1.3, [1, 2, 3], [0, 0, 1], 30), key([0, 200, 50], 0.7, [4, -1, 2], [0, 1, 1], 55), key([-90, 10, 400], 5, [0, 0, 0], [1, 0, 0], 70)];
    let t = 0;
    for (const k of keys) {
      const p = poseAtTime(keys, t);
      assert.ok(dist(p.position, k.position) < 1e-6);
      assert.ok(dist(p.target, k.target) < 1e-6);
      assert.ok(dist(p.up, k.up) < 1e-6);
      assert.ok(Math.abs(p.fov - k.fov) < 1e-6);
      t += k.duration;
    }
    // Frame index lands on key times exactly when they are whole frames: 1.3 s and 2.0 s at 10 fps.
    assert.ok(dist(poseAtFrame(keys, 10, 13).position, keys[1].position) < 1e-6);
    assert.ok(dist(poseAtFrame(keys, 10, 20).position, keys[2].position) < 1e-6);
  });

  it('keeps an orbit on its circle and the target centred between keys', () => {
    for (let i = 0; i <= 240; i++) {
      const p = poseAtFrame(orbit, 30, i);
      assert.ok(Math.abs(dist(p.position, p.target) - R) < 1e-9, `radius at frame ${i}`);
      assert.ok(dist(p.target, [0, 0, 0]) < 1e-9, `target at frame ${i}`);
    }
    const mid = poseAtTime(orbit, 1);
    const c = R / Math.SQRT2;
    assert.ok(dist(mid.position, [c, c, 0]) < 1e-9);
  });

  it('moves the target smoothly with Catmull-Rom between keys', () => {
    const keys = [key([10, 0, 0], 1, [0, 0, 0]), key([20, 0, 0], 1, [10, 0, 0]), key([30, 0, 0], 1, [20, 0, 0])];
    // Collinear, evenly spaced targets: uniform Catmull-Rom reproduces the straight line at constant speed.
    assert.ok(dist(poseAtTime(keys, 1.5).target, [15, 0, 0]) < 1e-12);
  });

  it('takes the shortest arc and stays a unit vector', () => {
    const a: Vec3 = [1, 0, 0];
    const b: Vec3 = [0, 1, 0];
    const m = slerpUnit(a, b, 0.5);
    assert.ok(dist(m, [Math.SQRT1_2, Math.SQRT1_2, 0]) < 1e-12);
    const anti = slerpUnit(a, [-1, 0, 0], 0.5, [0, 0, 1]);
    assert.ok(Math.abs(Math.hypot(...anti) - 1) < 1e-12);
    assert.ok(dist(anti, [0, 0, 1]) < 1e-12);
  });

  it('keeps up orthogonal to the view between keys and interpolates fov linearly', () => {
    const keys = [key([R, 0, 0], 2, [0, 0, 0], [0, 0, 1], 30), key([0, R, 0], 2, [0, 0, 0], [0, 0.6, 0.8], 60)];
    const p = poseAtTime(keys, 0.5);
    const view: Vec3 = [p.position[0] - p.target[0], p.position[1] - p.target[1], p.position[2] - p.target[2]];
    assert.ok(Math.abs(view[0] * p.up[0] + view[1] * p.up[1] + view[2] * p.up[2]) < 1e-9);
    assert.ok(Math.abs(p.fov - 37.5) < 1e-12);
  });

  it('samples the same path identically twice', () => {
    const a = Array.from({ length: frameCount(orbit, 60) }, (_, i) => poseAtFrame(orbit, 60, i));
    const b = Array.from({ length: frameCount(orbit, 60) }, (_, i) => poseAtFrame(orbit, 60, i));
    assert.deepEqual(a, b);
  });

  it('two keys and one key are valid paths; the clamp holds past the end', () => {
    const two = orbit.slice(0, 2);
    assert.ok(dist(poseAtTime(two, 99).position, two[1].position) < 1e-12);
    assert.deepEqual(poseAtTime([orbit[0]], 5).position, orbit[0].position);
    assert.throws(() => poseAtTime([], 0));
  });

  it('rejects malformed poses from the viewer', () => {
    assert.equal(parseCameraPose(null), null);
    assert.equal(parseCameraPose({ position: [1, 2], target: [0, 0, 0], up: [0, 0, 1], fov: 40 }), null);
    assert.equal(parseCameraPose({ position: [0, 0, 0], target: [0, 0, 0], up: [0, 0, 1], fov: 40 }), null);
    assert.equal(parseCameraPose({ position: [1, 0, 0], target: [0, 0, 0], up: [0, 0, 1], fov: Number.NaN }), null);
    assert.deepEqual(parseCameraPose({ position: [1, 0, 0], target: [0, 0, 0], up: [0, 0, 1], fov: 40, extra: 1 }), {
      position: [1, 0, 0],
      target: [0, 0, 0],
      up: [0, 0, 1],
      fov: 40,
    });
  });

  it('constructs a unit orthogonal up vector when interpolated up becomes collinear with view', () => {
    // k1 looks along -X with up=+Z; k2 looks along -Z with up=+X -> at u=0.5, view=[1,0,1]/sqrt(2) and upRaw=[1,0,1]/sqrt(2) are collinear!
    const keys = [
      key([100, 0, 0], 2, [0, 0, 0], [0, 0, 1], 40),
      key([0, 0, 100], 2, [0, 0, 0], [1, 0, 0], 40),
    ];
    const p = poseAtTime(keys, 1);
    const viewRaw: Vec3 = [p.position[0] - p.target[0], p.position[1] - p.target[1], p.position[2] - p.target[2]];
    const vNorm = Math.hypot(...viewRaw);
    const view: Vec3 = [viewRaw[0] / vNorm, viewRaw[1] / vNorm, viewRaw[2] / vNorm];
    const upNorm = Math.hypot(...p.up);
    assert.ok(Math.abs(upNorm - 1) < 1e-9, `expected unit up, got ${upNorm}`);
    const parallel = Math.abs(view[0] * p.up[0] + view[1] * p.up[1] + view[2] * p.up[2]);
    assert.ok(parallel < 1e-9, `up must remain orthogonal to view, got dot=${parallel}`);
  });
});

describe('camera path wiring', () => {
  const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

  it('connects the Render Studio, the 3D iframe and the movie server routes', () => {
    const viewer = read('../portals/cgm/js/viewer3d.js');
    assert.match(viewer, /getCameraPose, renderMovieFrame, endMovie/);
    // fixed dither seed and full accumulation per movie frame
    assert.match(viewer, /frameNo = 0;\s*draw\(true\);\s*if \(!isSoftGL\) for \(let k = 1; k < ACC_N; k\+\+\) draw\(true, true\);/);
    // each frame waits for the LOD levels its pose plans at the movie buffer height, and refuses ortho (zoom is not in a pose)
    assert.match(viewer, /const bufH = movieH \|\| /);
    assert.match(viewer, /await ensure\(\); const keys = lodQ\.plan\.slice\(\);/);
    assert.match(viewer, /if \(projMode === "ortho"\) throw new Error/);
    const bridge = read('../portals/unified3d/index.html');
    assert.match(bridge, /await viewer\.renderMovieFrame\(/);
    for (const t of ['cgs:camera-pose', 'cgs:movie-frame', 'cgs:movie-end']) {
      assert.ok(bridge.includes(`msg.type === "${t}"`), t);
      assert.ok(bridge.includes(`type: "${t}-result"`), `${t}-result`);
    }
    assert.match(read('src/components/Viewport3D.ts'), /requestViewer\(type: string/);
    const panel = read('src/components/RenderStudioPanel.ts');
    for (const a of ['data-rs-campath-add', 'data-rs-campath-list', 'data-rs-movie-render', 'data-rs-movie-size', 'data-rs-movie-fps']) {
      assert.ok(panel.includes(a), a);
    }
    for (const r of ['/api/movie/frame', '/api/movie/finish', '/api/movie/mp4']) {
      assert.ok(panel.includes(r), r);
      assert.ok(read('../crates/cgs-server/src/routes_labs.rs').includes(`"${r}"`), r);
    }
  });
});
