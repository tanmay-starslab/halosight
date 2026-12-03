import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CGS_SPLAT_MAGIC,
  CGS_SPLAT_HEADER_BYTES,
  ASTRO_SPLAT_MODE_OPTICALLY_THIN,
  ASTRO_SPLAT_MODE_BEER_LAMBERT,
  ASTRO_SPLAT_VERTEX_SHADER,
  ASTRO_SPLAT_FRAGMENT_SHADER,
  computeSplatCov3D,
  projectSplatCov2D,
  sortSplatsByDepth,
  packCgsSplats,
  parseCgsSplatHeader,
  decodeProgressiveSplatPrefix,
  createAstroSplatWebGL2Renderer,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/gaussianSplatRenderer.js';

function quatFromAxisAngle(axis: [number, number, number], angleRad: number): [number, number, number, number] {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  const s = Math.sin(angleRad * 0.5) / len;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angleRad * 0.5)];
}

function viewMatrixFromQuatAndTranslation(
  q: [number, number, number, number],
  t: [number, number, number] = [0, 0, -25],
): Float32Array {
  const cov = computeSplatCov3D([1, 1, 1], q);
  const r = cov.rotation; // row-major 3x3
  // Column-major 4x4 WebGL view matrix
  return new Float32Array([
    r[0], r[3], r[6], 0,
    r[1], r[4], r[7], 0,
    r[2], r[5], r[8], 0,
    t[0], t[1], t[2], 1,
  ]);
}

function createMockWebGL2Context() {
  let nextId = 1;
  const allocated = {
    shaders: new Set<number>(),
    programs: new Set<number>(),
    vaos: new Set<number>(),
    buffers: new Set<number>(),
  };
  const deleted = {
    shaders: new Set<number>(),
    programs: new Set<number>(),
    vaos: new Set<number>(),
    buffers: new Set<number>(),
  };
  const blendCalls: Array<[number, number]> = [];
  const drawCalls: Array<{ mode: number; first: number; count: number; instances: number }> = [];
  const viewportCalls: Array<[number, number, number, number]> = [];
  const clearColorCalls: Array<[number, number, number, number]> = [];
  const clearCalls: number[] = [];
  const uniformInts = new Map<string, number>();

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    BLEND: 0x0be2,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TRIANGLE_STRIP: 0x0005,
    COLOR_BUFFER_BIT: 0x4000,

    viewport: (x: number, y: number, w: number, h: number) => {
      viewportCalls.push([x, y, w, h]);
    },
    clearColor: (r: number, g: number, b: number, a: number) => {
      clearColorCalls.push([r, g, b, a]);
    },
    clear: (mask: number) => {
      clearCalls.push(mask);
    },

    createShader: () => {
      const id = nextId++;
      allocated.shaders.add(id);
      return id;
    },
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: (id: number) => {
      deleted.shaders.add(id);
    },

    createProgram: () => {
      const id = nextId++;
      allocated.programs.add(id);
      return id;
    },
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: (id: number) => {
      deleted.programs.add(id);
    },
    useProgram: () => {},
    getUniformLocation: (_prog: number, name: string) => name,

    createVertexArray: () => {
      const id = nextId++;
      allocated.vaos.add(id);
      return id;
    },
    bindVertexArray: () => {},
    deleteVertexArray: (id: number) => {
      deleted.vaos.add(id);
    },

    createBuffer: () => {
      const id = nextId++;
      allocated.buffers.add(id);
      return id;
    },
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: (id: number) => {
      deleted.buffers.add(id);
    },

    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},

    enable: () => {},
    depthMask: () => {},
    blendFunc: (src: number, dst: number) => {
      blendCalls.push([src, dst]);
    },

    uniformMatrix4fv: () => {},
    uniform2f: () => {},
    uniform1f: () => {},
    uniform1i: (loc: string, val: number) => {
      uniformInts.set(loc, val);
    },

    drawArraysInstanced: (mode: number, first: number, count: number, instances: number) => {
      drawCalls.push({ mode, first, count, instances });
    },
  };

  return { gl, allocated, deleted, blendCalls, drawCalls, viewportCalls, clearColorCalls, clearCalls, uniformInts };
}

describe('Wave 91B Astro-3DGS WebGL2 Renderer & Mathematical Core', () => {
  test('computeSplatCov3D preserves symmetry, trace, and determinant under arbitrary rotations for 10:1:1 filaments', () => {
    const scale: [number, number, number] = [10.0, 1.0, 1.0];
    const expectedTrace = 10.0 * 10.0 + 1.0 + 1.0;
    const expectedDet = 10.0 * 10.0 * 1.0 * 1.0 * 1.0 * 1.0;

    const testQuats: Array<[number, number, number, number]> = [
      [0, 0, 0, 1],
      quatFromAxisAngle([0, 0, 1], Math.PI / 3),
      quatFromAxisAngle([1, 2, -1.5], 1.2345),
      quatFromAxisAngle([-0.4, 0.9, 0.25], 2.71828),
    ];

    for (const q of testQuats) {
      const cov = computeSplatCov3D(scale, q);
      const trace = cov.xx + cov.yy + cov.zz;
      assert.ok(Math.abs(trace - expectedTrace) < 1e-11, `trace invariant violated: ${trace} vs ${expectedTrace}`);
      assert.ok(Math.abs(cov.det - expectedDet) < 1e-10, `det invariant violated: ${cov.det} vs ${expectedDet}`);
      // Symmetry of full 3x3 matrix
      assert.equal(cov.matrix3x3[1], cov.matrix3x3[3]);
      assert.equal(cov.matrix3x3[2], cov.matrix3x3[6]);
      assert.equal(cov.matrix3x3[5], cov.matrix3x3[7]);
    }
  });

  test('projectSplatCov2D conserves analytic 2D flux (integral == 1) and eigen-quad geometry under arbitrary rotations and 10:1:1 anisotropy', () => {
    const filamentScale: [number, number, number] = [10.0, 1.0, 1.0];
    const splatQuat = quatFromAxisAngle([0.6, -0.5, 0.62], 0.95);
    const cov3d = computeSplatCov3D(filamentScale, splatQuat);

    const cameraRotations: Array<[number, number, number, number]> = [
      [0, 0, 0, 1],
      quatFromAxisAngle([0, 1, 0], Math.PI / 2), // edge-on along filament axis
      quatFromAxisAngle([1, 1, 1], 1.1),
      quatFromAxisAngle([-0.3, 0.8, -0.5], 2.2),
    ];

    for (const camQ of cameraRotations) {
      const viewMat = viewMatrixFromQuatAndTranslation(camQ, [0, 0, -40]);
      const proj = projectSplatCov2D(cov3d, viewMat, 2.5, 2.5);

      // Eigenvalue algebraic invariants
      assert.ok(proj.lambda1 >= proj.lambda2 && proj.lambda2 > 0);
      assert.ok(Math.abs(proj.lambda1 + proj.lambda2 - (proj.cxx + proj.cyy)) < 1e-10);
      assert.ok(Math.abs(proj.lambda1 * proj.lambda2 - proj.det) / proj.det < 1e-10);

      // Exact normalization 1 / (2*pi*sqrt(det))
      const expectedNorm = 1.0 / (2.0 * Math.PI * Math.sqrt(proj.det));
      assert.ok(Math.abs(proj.norm2D - expectedNorm) < 1e-14);

      // Orthonormal eigenvectors & 3-sigma bounding quad half-axes
      const dotE = proj.eigenvector1[0] * proj.eigenvector2[0] + proj.eigenvector1[1] * proj.eigenvector2[1];
      assert.ok(Math.abs(dotE) < 1e-12, `eigenvectors not orthogonal: dot=${dotE}`);
      const majorLen = Math.hypot(proj.majorAxis[0], proj.majorAxis[1]);
      const minorLen = Math.hypot(proj.minorAxis[0], proj.minorAxis[1]);
      assert.ok(Math.abs(majorLen - 3.0 * Math.sqrt(proj.lambda1)) < 1e-11);
      assert.ok(Math.abs(minorLen - 3.0 * Math.sqrt(proj.lambda2)) < 1e-11);

      // Numerical 2D integral in eigen-aligned coordinates over [-6sigma, +6sigma]^2
      // verifies exact mass/flux conservation for arbitrary rotated 10:1:1 splats.
      const N = 80;
      const halfSpan = 6.0;
      const du = (2 * halfSpan) / N;
      const s1 = Math.sqrt(proj.lambda1);
      const s2 = Math.sqrt(proj.lambda2);
      const [e1x, e1y] = proj.eigenvector1;
      const [e2x, e2y] = proj.eigenvector2;
      const [c00, c01, c11] = proj.conic;

      let integral = 0;
      for (let i = 0; i < N; i++) {
        const u = -halfSpan + (i + 0.5) * du;
        for (let j = 0; j < N; j++) {
          const v = -halfSpan + (j + 0.5) * du;
          const dx = u * s1 * e1x + v * s2 * e2x;
          const dy = u * s1 * e1y + v * s2 * e2y;
          const quad = dx * (c00 * dx + c01 * dy) + dy * (c01 * dx + c11 * dy);
          integral += proj.norm2D * Math.exp(-0.5 * quad) * (du * s1) * (du * s2);
        }
      }
      assert.ok(
        Math.abs(integral - 1.0) < 1e-4,
        `2D projected Gaussian integral must equal 1.0 (got ${integral})`,
      );
    }
  });

  test('projectSplatCov2D truncatedNorm2D conserves exact unit flux inside uSigmaRadius disk across cutoffs', () => {
    const cov3d = computeSplatCov3D([10.0, 1.0, 1.0], quatFromAxisAngle([0.3, 0.7, -0.5], 1.3));
    const viewMat = viewMatrixFromQuatAndTranslation(quatFromAxisAngle([1, -0.4, 0.2], 0.8), [0, 0, -30]);

    for (const sigmaRadius of [2.0, 3.0, 4.0]) {
      const proj = projectSplatCov2D(cov3d, viewMat, 2.0, 2.0, { sigmaRadius });
      const expectedRetained = 1.0 - Math.exp(-0.5 * sigmaRadius * sigmaRadius);
      assert.ok(Math.abs(proj.retainedMass - expectedRetained) < 1e-14);
      assert.ok(Math.abs(proj.truncatedNorm2D - proj.norm2D / expectedRetained) < 1e-14);

      // Numerical 2D integral strictly inside quad <= sigmaRadius^2
      const N = 160;
      const du = (2 * sigmaRadius) / N;
      const s1 = Math.sqrt(proj.lambda1);
      const s2 = Math.sqrt(proj.lambda2);
      const [e1x, e1y] = proj.eigenvector1;
      const [e2x, e2y] = proj.eigenvector2;
      const [c00, c01, c11] = proj.conic;
      const r2 = sigmaRadius * sigmaRadius;

      let integral = 0;
      for (let i = 0; i < N; i++) {
        const u = -sigmaRadius + (i + 0.5) * du;
        for (let j = 0; j < N; j++) {
          const v = -sigmaRadius + (j + 0.5) * du;
          const dx = u * s1 * e1x + v * s2 * e2x;
          const dy = u * s1 * e1y + v * s2 * e2y;
          const quad = dx * (c00 * dx + c01 * dy) + dy * (c01 * dx + c11 * dy);
          if (quad <= r2) {
            integral += proj.truncatedNorm2D * Math.exp(-0.5 * quad) * (du * s1) * (du * s2);
          }
        }
      }
      assert.ok(
        Math.abs(integral - 1.0) < 2e-3,
        `Truncated 2D Gaussian integral at sigmaRadius=${sigmaRadius} must equal 1.0 (got ${integral})`,
      );
    }
  });

  test('projectSplatCov2D supports perspective EWA Jacobian projection', () => {
    const cov3d = computeSplatCov3D([2.0, 1.0, 0.5], [0, 0, 0, 1]);
    const viewMat = viewMatrixFromQuatAndTranslation([0, 0, 0, 1], [0, 0, -10]);
    const proj = projectSplatCov2D(cov3d, viewMat, 500, 500, {
      meanWorld: [0, 0, 0],
      perspective: true,
    });
    // At z = 10, fx/z = 50, so cxx = (50 * 2)^2 = 10000, cyy = (50 * 1)^2 = 2500
    assert.ok(Math.abs(proj.cxx - 10000) < 1e-8);
    assert.ok(Math.abs(proj.cyy - 2500) < 1e-8);
    assert.ok(Math.abs(proj.cxy) < 1e-10);
  });

  test('sortSplatsByDepth orders back-to-front and front-to-back for Beer-Lambert and bypasses in optically-thin mode', () => {
    const positions = new Float32Array([
      0, 0, -5,    // idx 0: zCam = -15
      0, 0, -40,   // idx 1: zCam = -50 (farthest)
      0, 0, 8,     // idx 2: zCam = -2  (closest)
      0, 0, 12,    // idx 3: zCam = +2  (behind camera, positive float)
      0, 0, -18,   // idx 4: zCam = -28
    ]);
    const viewMat = viewMatrixFromQuatAndTranslation([0, 0, 0, 1], [0, 0, -10]);

    const b2f = sortSplatsByDepth(positions, viewMat, {
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
      order: 'back-to-front',
    });
    assert.equal(b2f.bypassed, false);
    assert.deepEqual(Array.from(b2f.indices), [1, 4, 0, 2, 3]);
    for (let i = 1; i < b2f.indices.length; i++) {
      assert.ok(
        b2f.depths![b2f.indices[i - 1]] <= b2f.depths![b2f.indices[i]],
        'back-to-front must have non-decreasing camera-space z',
      );
    }

    const f2b = sortSplatsByDepth(positions, viewMat, {
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
      order: 'front-to-back',
    });
    assert.equal(f2b.bypassed, false);
    assert.deepEqual(Array.from(f2b.indices), [3, 2, 0, 4, 1]);

    // Optically-thin mode bypasses sorting completely
    const thin = sortSplatsByDepth(positions, viewMat, {
      mode: ASTRO_SPLAT_MODE_OPTICALLY_THIN,
    });
    assert.equal(thin.bypassed, true);
    assert.equal(thin.depths, null);
    assert.deepEqual(Array.from(thin.indices), [0, 1, 2, 3, 4]);
  });

  test('CGSSPLT1 progressive prefix decoding (10%, 50%, 100%) preserves importance ordering and rejects malformed headers', () => {
    const N = 40;
    const rawSplats = Array.from({ length: N }, (_, i) => ({
      position: [i * 0.5 - 10, Math.sin(i), Math.cos(i)],
      scale: [1.0 + (i % 5) * 0.2, 0.5, 0.5],
      quaternion: [0, 0, 0, 1],
      color: [0.8, 0.5, 0.2, 0.9],
      weight: (i + 1) * 0.25,
      // Intentionally unsorted input to verify packCgsSplats enforces descending importance
      importance: ((i * 17) % N) + 1.0,
    }));

    const packed = packCgsSplats(rawSplats, { boundingRadiusKpc: 300 });
    const header = parseCgsSplatHeader(packed);
    assert.equal(header.magic, CGS_SPLAT_MAGIC);
    assert.equal(header.flags, 0);
    assert.equal(header.splatCount, N);
    assert.equal(header.headerBytes, CGS_SPLAT_HEADER_BYTES);
    assert.equal(header.importanceSorted, true);
    assert.ok(Math.abs(header.boundingRadiusKpc - 300) < 1e-5);
    assert.ok(Math.abs(header.boxHalfKpc - 300) < 1e-5);
    assert.ok(header.totalWeight > 0);

    // Verify canonical 40-byte header offsets (payload_crc32 @ 20, total_weight:f64 @ 24, bounding_radius:f32 @ 32)
    const hdrView = new DataView(packed.buffer, packed.byteOffset, CGS_SPLAT_HEADER_BYTES);
    assert.equal(hdrView.getUint32(20, true), header.payloadCrc32);
    assert.ok(Math.abs(hdrView.getFloat64(24, true) - header.totalWeight) < 1e-9);
    assert.ok(Math.abs(hdrView.getFloat32(32, true) - 300) < 1e-5);

    const p10 = decodeProgressiveSplatPrefix(packed, 0.1);
    const p50 = decodeProgressiveSplatPrefix(packed, 0.5);
    const p100 = decodeProgressiveSplatPrefix(packed, 1.0);

    assert.equal(p10.count, 4);
    assert.equal(p10.isComplete, false);
    assert.equal(p10.preserveViewState, true);

    assert.equal(p50.count, 20);
    assert.equal(p50.isComplete, false);
    assert.equal(p50.preserveViewState, true);

    assert.equal(p100.count, 40);
    assert.equal(p100.isComplete, true);

    // Importance strictly non-increasing across prefixes and identical prefix entries
    for (let i = 1; i < p100.count; i++) {
      assert.ok(
        p100.importances[i - 1] >= p100.importances[i],
        `importance order violated at ${i}: ${p100.importances[i - 1]} < ${p100.importances[i]}`,
      );
    }
    for (let i = 0; i < p10.count; i++) {
      assert.equal(p10.importances[i], p50.importances[i]);
      assert.equal(p50.importances[i], p100.importances[i]);
    }

    // Streaming partial HTTP buffer (header + first 10% bytes only)
    const partialByteLen = CGS_SPLAT_HEADER_BYTES + 4 * header.recordStride;
    const partialBuf = packed.slice(0, partialByteLen);
    const partialDecoded = decodeProgressiveSplatPrefix(partialBuf, 1.0);
    assert.equal(partialDecoded.count, 4);
    assert.equal(partialDecoded.isComplete, false);

    // Malformed header rejection checks
    assert.throws(() => parseCgsSplatHeader(new Uint8Array(12)), /too short/i);

    const badMagic = packed.slice();
    badMagic[0] = 0x58; // 'X'
    assert.throws(() => parseCgsSplatHeader(badMagic), /magic/i);

    const badVersion = packed.slice();
    new DataView(badVersion.buffer).setUint16(8, 99, true);
    assert.throws(() => parseCgsSplatHeader(badVersion), /version/i);

    const badHeaderCrc = packed.slice();
    badHeaderCrc[39] ^= 0xff;
    assert.throws(() => parseCgsSplatHeader(badHeaderCrc), /CRC32/i);

    const badPayloadCrc = packed.slice();
    badPayloadCrc[CGS_SPLAT_HEADER_BYTES + 5] ^= 0xff;
    assert.throws(() => decodeProgressiveSplatPrefix(badPayloadCrc, 1.0), /payload CRC32/i);

    assert.throws(() => decodeProgressiveSplatPrefix(packed, -0.2), /Invalid progressive decode fraction/i);
  });

  test('GLSL ES 3.00 shaders pass syntax hygiene and WebGL2 renderer enforces blend modes and zero-leak disposal', () => {
    // GLSL ES 3.00 hygiene checks
    for (const [name, src] of [
      ['vertex', ASTRO_SPLAT_VERTEX_SHADER],
      ['fragment', ASTRO_SPLAT_FRAGMENT_SHADER],
    ]) {
      assert.ok(src.startsWith('#version 300 es\n'), `${name} shader must begin with #version 300 es`);
      assert.ok(src.includes('precision highp float;'), `${name} shader must declare highp float precision`);
      assert.ok(!/\bgl_FragColor\b/.test(src), `${name} shader must not use legacy GLSL 1.00 gl_FragColor`);
      assert.ok(!/\bvarying\b/.test(src), `${name} shader must not use legacy varying qualifier`);
      const opens = (src.match(/\{/g) || []).length;
      const closes = (src.match(/\}/g) || []).length;
      assert.equal(opens, closes, `${name} shader has unbalanced braces`);
    }
    assert.ok(ASTRO_SPLAT_FRAGMENT_SHADER.includes('exp(-0.5 * quad)'));
    assert.ok(ASTRO_SPLAT_FRAGMENT_SHADER.includes('1.0 - exp(-0.5 * r2)'));
    assert.ok(ASTRO_SPLAT_FRAGMENT_SHADER.includes('1.0 - exp(-tau)'));

    // F-05: GLSL shaders must explicitly reject NaN/Inf inputs and fragments
    assert.ok(ASTRO_SPLAT_VERTEX_SHADER.includes('isnan('));
    assert.ok(ASTRO_SPLAT_VERTEX_SHADER.includes('isinf('));
    assert.ok(ASTRO_SPLAT_VERTEX_SHADER.includes('!(camPos.z < -1e-4)'));
    assert.ok(ASTRO_SPLAT_FRAGMENT_SHADER.includes('!(quad <= r2)'));

    // Mock WebGL2 lifecycle test
    const mock = createMockWebGL2Context();
    const renderer = createAstroSplatWebGL2Renderer(mock.gl as unknown as WebGL2RenderingContext);

    const packed = packCgsSplats([
      { position: [0, 0, -5], scale: [2, 1, 1], weight: 10 },
      { position: [1, 2, -20], scale: [1, 1, 1], weight: 5 },
      { position: [-1, 0, -10], scale: [3, 0.5, 0.5], weight: 8 },
      { position: [0, -1, -3], scale: [0.5, 0.5, 0.5], weight: 2 },
    ]);

    const cameraState = { pos: [0, 0, 25], autoOrbit: true, fov: 45 };
    const cameraSnapshot = structuredClone(cameraState);

    // Progressive 50% -> 100% upload does not touch external camera state
    const stage1 = renderer.uploadProgressivePrefix(packed, 0.5);
    assert.equal(stage1.count, 2);
    assert.equal(renderer.getSplatCount(), 2);
    assert.deepEqual(cameraState, cameraSnapshot);

    const stage2 = renderer.uploadProgressivePrefix(packed, 1.0);
    assert.equal(stage2.count, 4);
    assert.equal(renderer.getSplatCount(), 4);

    const viewMat = viewMatrixFromQuatAndTranslation([0, 0, 0, 1], [0, 0, -25]);
    const projMat = new Float32Array(16);
    projMat[0] = projMat[5] = projMat[10] = projMat[15] = 1;

    // Optically-thin additive mode: ONE, ONE, no depth sort, sets viewport & clears
    const thinRes = renderer.render({
      viewMatrix: viewMat,
      projMatrix: projMat,
      viewport: [1280, 720],
      focal: [640, 640],
      mode: ASTRO_SPLAT_MODE_OPTICALLY_THIN,
      clearValue: { r: 0.02, g: 0.03, b: 0.05, a: 1.0 },
    });
    assert.equal(thinRes.sorted, false);
    assert.equal(thinRes.splatCount, 4);
    assert.deepEqual(mock.blendCalls[0], [mock.gl.ONE, mock.gl.ONE]);
    assert.deepEqual(mock.viewportCalls[0], [0, 0, 1280, 720]);
    assert.deepEqual(mock.clearColorCalls[0], [0.02, 0.03, 0.05, 1.0]);
    assert.equal(mock.clearCalls[0], mock.gl.COLOR_BUFFER_BIT);
    assert.equal(mock.uniformInts.get('uMode'), 0);

    // Resize viewport + loadOp='load' skips clear while updating gl.viewport()
    const dustRes = renderer.render({
      viewMatrix: viewMat,
      projMatrix: projMat,
      viewport: [1920, 1080],
      focal: [960, 960],
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
      loadOp: 'load',
    });
    assert.equal(dustRes.sorted, true);
    assert.equal(dustRes.splatCount, 4);
    assert.deepEqual(mock.viewportCalls[1], [0, 0, 1920, 1080]);
    assert.equal(mock.clearCalls.length, 1, 'loadOp=load must not clear framebuffer');
    assert.deepEqual(mock.blendCalls[1], [mock.gl.ONE, mock.gl.ONE_MINUS_SRC_ALPHA]);
    assert.equal(mock.uniformInts.get('uMode'), 1);
    assert.equal(mock.drawCalls.length, 2);
    assert.equal(mock.drawCalls[1].instances, 4);

    // Clean GPU disposal releases every single allocated object (zero leaks!)
    renderer.dispose();
    assert.equal(renderer.isDisposed(), true);
    assert.deepEqual(mock.deleted.vaos, mock.allocated.vaos);
    assert.deepEqual(mock.deleted.buffers, mock.allocated.buffers);
    assert.deepEqual(mock.deleted.shaders, mock.allocated.shaders);
    assert.deepEqual(mock.deleted.programs, mock.allocated.programs);

    // Idempotent second dispose + post-dispose guard
    renderer.dispose();
    assert.throws(() => renderer.render({
      viewMatrix: viewMat,
      projMatrix: projMat,
      viewport: [1280, 720],
      focal: [640, 640],
    }), /disposed/i);
  });

  test('Beer-Lambert WebGL2 shaders carry opacity_kappa into optical depth tau = kappa * w * G', () => {
    assert.ok(ASTRO_SPLAT_VERTEX_SHADER.includes('layout(location = 6) in float aSplatOpacity;'));
    assert.ok(ASTRO_SPLAT_VERTEX_SHADER.includes('isnan(aSplatOpacity) || isinf(aSplatOpacity)'));
    assert.ok(ASTRO_SPLAT_VERTEX_SHADER.includes('vOpacity = aSplatOpacity;'));
    assert.ok(ASTRO_SPLAT_FRAGMENT_SHADER.includes('in float vOpacity;'));
    assert.ok(
      ASTRO_SPLAT_FRAGMENT_SHADER.includes(
        'float tau = max(0.0, vWeight) * max(0.0, vOpacity) * truncNorm * g;',
      ),
    );
  });
});
