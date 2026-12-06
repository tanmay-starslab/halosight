import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  buildTransferFunction2DLut,
  getTransferFunction2DPreset,
} from '../lib/transferFunction2d';
import {
  applyWorkspaceSession,
  captureWorkspaceSession,
  parseWorkspaceSessionJson,
  serializeWorkspaceSession,
} from '../lib/workspaceSession';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = (() => {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'portals', 'shared', 'js', 'raymarch.js'))) return dir;
    dir = path.dirname(dir);
  }
  return path.resolve(process.cwd(), '..');
})();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function makeStubThree() {
  class Vector2 {
    constructor(public x = 0, public y = 0) {}
    set(x: number, y: number) {
      this.x = x;
      this.y = y;
      return this;
    }
  }
  class Vector3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
    set(x: number, y: number, z: number) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    copy(v: Vector3) {
      this.x = v.x;
      this.y = v.y;
      this.z = v.z;
      return this;
    }
    distanceTo(v: Vector3) {
      return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
    }
  }
  class DataTexture {
    image: { data: Uint8Array; width: number; height: number };
    minFilter = 0;
    magFilter = 0;
    wrapS = 0;
    wrapT = 0;
    needsUpdate = false;
    disposed = false;
    constructor(data: Uint8Array, width: number, height: number) {
      this.image = { data, width, height };
    }
    dispose() {
      this.disposed = true;
    }
  }
  class Data3DTexture {
    image: { data: Uint8Array; width: number; height: number; depth: number };
    format = 0;
    needsUpdate = false;
    constructor(data: Uint8Array, width: number, height: number, depth: number) {
      this.image = { data, width, height, depth };
    }
  }
  class ShaderMaterial {
    vertexShader: string;
    fragmentShader: string;
    uniforms: Record<string, { value: unknown }>;
    constructor(opts: { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }> }) {
      this.vertexShader = opts.vertexShader;
      this.fragmentShader = opts.fragmentShader;
      this.uniforms = opts.uniforms;
    }
    dispose() {}
  }
  return {
    Vector2,
    Vector3,
    DataTexture,
    Data3DTexture,
    ShaderMaterial,
    RGBAFormat: 1023,
    RedFormat: 1022,
    UnsignedByteType: 1009,
    LinearFilter: 1006,
    ClampToEdgeWrapping: 1001,
    GLSL3: '300 es',
    BackSide: 1,
    CustomBlending: 5,
    AddEquation: 100,
    SrcAlphaFactor: 204,
    OneMinusSrcAlphaFactor: 205,
    OneFactor: 201,
    ZeroFactor: 200,
  };
}

test('Finding 1: raymarch.js gradAt uses uL1Half instead of hl(1) across lodWindow(0..2, false) in shared and learn', async () => {
  const sharedRaymarch = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/raymarch.js')).href);
  const learnRaymarch = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/learn/shared/js/raymarch.js')).href);

  const T = makeStubThree();
  const sharedMat = sharedRaymarch.makeMaterial(T, { n: 128 });
  const learnMat = learnRaymarch.makeMaterial(T, { n: 128 });

  assert.equal(sharedMat.uniforms.uL1Half.value, 100);
  assert.equal(learnMat.uniforms.uL1Half.value, 100);

  for (const [label, src] of [
    ['shared FRAG', sharedRaymarch.FRAG],
    ['shared FRAG_STORY', sharedRaymarch.FRAG_STORY],
    ['learn FRAG', learnRaymarch.FRAG],
    ['learn FRAG_STORY', learnRaymarch.FRAG_STORY],
  ] as const) {
    assert.match(src, /uniform float uL1Half;/, `${label} must declare uL1Half`);
    assert.match(src, /s \*= uL1Half \/ hl\(l\);/, `${label} gradAt must scale by uL1Half / hl(l)`);
    assert.doesNotMatch(src, /s \*= hl\(1\) \/ hl\(l\);/, `${label} must not scale gradAt by hl(1) / hl(l)`);
  }

  // Verify lodWindow slides slot 1 from L1 -> L2 -> L3 on zoom-in (confirming why hl(1) collapsed gradients 4x-16x)
  assert.deepEqual(sharedRaymarch.lodWindow(0, false), ['L0', 'L1', 'L2']);
  assert.deepEqual(sharedRaymarch.lodWindow(1, false), ['L1', 'L2', 'L3']);
  assert.deepEqual(sharedRaymarch.lodWindow(2, false), ['L2', 'L3', 'L4']);

  // All 4 portal viewers must update uL1Half and not redeclare uL1Half in fragmentShader patches
  for (const rel of [
    'portals/cgm/js/viewer3d.js',
    'portals/icm/js/viewer3d.js',
    'portals/igm/js/viewer3d.js',
    'portals/ism/js/viewer3d.js',
  ]) {
    const src = readRepoFile(rel);
    assert.match(src, /s \*= uL1Half \/ hl\(l\);/, `${rel} must use uL1Half / hl(l) in gradAt`);
    assert.doesNotMatch(src, /s \*= hl\(1\) \/ hl\(l\);/, `${rel} must not match stale hl(1) / hl(l)`);
    assert.doesNotMatch(src, /uniform float uDust[^;]*uL1Half/, `${rel} must not duplicate uL1Half uniform declaration`);
  }
});

test('Findings 2 & 3: renderStudioCompat syncs Drishti 2D TF vs 1D tf.js, switches integral->volume mode, and supports plasma LUT', async () => {
  const { attachRenderStudioParity, EXTRA_STUDIO_LUTS } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'portals/cgm/js/renderStudioCompat.js')).href
  );
  const { lut } = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/colormaps.js')).href);

  const T = makeStubThree();
  const lutTex = new T.DataTexture(new Uint8Array(256 * 4), 256, 1);
  const tfTex = new T.DataTexture(new Uint8Array(256 * 64 * 4), 256, 64);
  const U = {
    uWin: { value: new T.Vector2(18.0, 22.0) },
    uTFWin: { value: new T.Vector2(0, 1) },
    uTFOn: { value: 0 },
    uTF2D: { value: 0 },
    uTF: { value: tfTex },
    uGradMax: { value: 0.5 },
    uShade: { value: 0 },
    uTFW: { value: 0 },
    uGamma: { value: 0 },
    uSpv: { value: 1.0 },
    uHalf: { value: new T.Vector3(400, 100, 25) },
  };
  let mode = 'integral';
  let lastCmap = 'tng_dusk';
  let tfBakedInvalidated = 0;
  let applyTfModeCalls = 0;
  let setModeCalls: string[] = [];

  const parity = attachRenderStudioParity({
    T,
    RM: { material: { fragmentShader: '' }, lutTex, tfTex },
    U,
    layer: {},
    CMAPS: ['tng_dusk', 'inferno', 'viridis'],
    lut,
    getLastCmap: () => lastCmap,
    setLastCmap: (c: string) => { lastCmap = c; },
    setTransfer: () => {
      // Simulate viewer applyTfMode() being called inside setTransfer
      if (parity.isStudioTf2dActive()) {
        parity.applyStudioTf2dUniforms();
      } else {
        U.uTFOn.value = 0;
      }
    },
    getMode: () => mode,
    setMode: (next: string) => {
      setModeCalls.push(next);
      mode = next;
      if (next === 'volume') U.uWin.value.set(-5.0, 0.0);
    },
    fieldTf: (_k: string, m: string) => (m === 'volume' ? { lo: -5.0, hi: 0.0, cmap: 'inferno', opacity: 0.5 } : { lo: 18, hi: 22, cmap: 'tng_dusk', opacity: 0.5 }),
    getSpecies: () => 'nH',
    invalidateTfBaked: () => { tfBakedInvalidated++; },
    applyTfMode: () => {
      applyTfModeCalls++;
      // Simulate an active tf.js 1D preset being restored when 2D TF is disabled
      U.uTFOn.value = 1;
      U.uTF2D.value = 0;
    },
    render: () => {},
  });

  // Finding 3(2): plasma colormap must be in EXTRA_STUDIO_LUTS and distinct from tng_dusk
  assert.ok(Array.isArray(EXTRA_STUDIO_LUTS.plasma), 'EXTRA_STUDIO_LUTS must define plasma');
  const plasmaBytes = parity.buildStudioLutBytes('plasma', 1.0, 'log', false, 0.45);
  const duskBytes = lut('tng_dusk', 256);
  assert.equal(plasmaBytes[0], 13);
  assert.equal(plasmaBytes[1], 8);
  assert.equal(plasmaBytes[2], 135);
  assert.equal(plasmaBytes[255 * 4], 240);
  assert.equal(plasmaBytes[255 * 4 + 1], 249);
  assert.equal(plasmaBytes[255 * 4 + 2], 33);
  assert.notEqual(plasmaBytes[2], duskBytes[2], 'plasma must not fall back to tng_dusk');

  // Finding 3(1): enabling 2D TF from integral mode must switch to volume mode and bind volume uTFWin
  const preset = getTransferFunction2DPreset('filament-shock-boundaries');
  const built = buildTransferFunction2DLut(preset);
  const res = parity.setTransferFunction2D({
    enabled: true,
    presetId: preset.presetId,
    config: preset,
    lut: { valueBins: built.valueBins, gradientBins: built.gradientBins, rgba: built.rgba },
  });
  assert.equal(res.enabled, true);
  assert.equal(mode, 'volume', 'setTransferFunction2D must switch out of integral mode to volume');
  assert.deepEqual(setModeCalls, ['volume']);
  assert.equal(U.uTFOn.value, 1);
  assert.equal(U.uTF2D.value, 1);
  assert.equal(U.uTFWin.value.x, -5.0, 'uTFWin must use volume domain, not integral bounds');
  assert.equal(U.uTFWin.value.y, 0.0);

  // Finding 2: applyRenderStudio while 2D TF is active must not clobber uTFOn/uTF2D
  parity.applyRenderStudio({ volume: { opacity: 0.75, colormap: 'plasma', gamma: 1.4 } });
  assert.equal(U.uTFOn.value, 1);
  assert.equal(U.uTF2D.value, 1);
  assert.equal(lastCmap, '__studio_custom__');

  // Finding 2: disabling 2D TF must invalidate tfBaked and invoke applyTfMode() to restore prior tf.js preset
  parity.setTransferFunction2D({ enabled: false });
  assert.equal(parity.isStudioTf2dActive(), false);
  assert.equal(tfBakedInvalidated, 1);
  assert.equal(applyTfModeCalls, 1);
  assert.equal(U.uTFOn.value, 1, 'prior tf.js preset restored via applyTfMode');
  assert.equal(U.uTF2D.value, 0);

  // Verify ICM/IGM/ISM viewers wire studioParity.isStudioTf2dActive() into applyTfMode()
  for (const rel of [
    'portals/icm/js/viewer3d.js',
    'portals/igm/js/viewer3d.js',
    'portals/ism/js/viewer3d.js',
  ]) {
    const src = readRepoFile(rel);
    assert.match(src, /if \(studioParity\?\.isStudioTf2dActive\?\.\(\)\) \{ studioParity\.applyStudioTf2dUniforms\(\); return; \}/, `${rel} applyTfMode must guard studioTf2d`);
    assert.match(src, /invalidateTfBaked:\s*\(\)\s*=>\s*\{\s*tfBaked = "";\s*\}/, `${rel} must pass invalidateTfBaked to attachRenderStudioParity`);
  }
});

test('Finding 4: getExportCube exports custom Studio LUT, encodeTF/decodeTF handle empty & cross-portal bounds, workspaceSession persists TF, and unified3d wires WebGPU TF', async () => {
  const { createViewerParityMethods } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'portals/cgm/js/renderStudioCompat.js')).href
  );
  const { lut } = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/colormaps.js')).href);
  const { encodeTF, decodeTF } = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/tf.js')).href);

  // 4.1: getExportCube exports RM.lutTex.image.data when lastCmap === "__studio_custom__"
  const T = makeStubThree();
  const customLut = new Uint8Array(1024);
  for (let i = 0; i < 256; i++) {
    customLut[i * 4] = i;
    customLut[i * 4 + 1] = 255 - i;
    customLut[i * 4 + 2] = 128;
    customLut[i * 4 + 3] = 255;
  }
  const lutTex = new T.DataTexture(customLut, 256, 1);
  const sub = new Uint8Array(8 * 8 * 8).fill(42);
  const TEX = new Map([['gas:nH:L1', { sub, n: 16 }]]);
  const parityMethods = createViewerParityMethods({
    RM: { lutTex },
    TEX,
    keyOf: (a: string, b: string, c: string) => `${a}:${b}:${c}`,
    half: () => 100,
    mask0: () => 0,
    half2: (d: Uint8Array) => d,
    toDisk: () => [0, 0, 100],
    lab: () => 'nH',
    fld: () => ({ vmin: -6, vmax: 1, units: 'cm^-3' }),
    isVel: () => false,
    fieldTf: () => ({ lo: -5, hi: 0, opacity: 0.5, cmap: 'tng_dusk' }),
    VOL: { k: 0.25, gain: 1.0 },
    lut,
    getManifest: () => ({ levels: { L1: { n: 16 } } }),
    getSpecies: () => 'nH',
    getMode: () => 'volume',
    getLastCmap: () => '__studio_custom__',
    getBoxScale: () => 1,
    camera: { position: new T.Vector3(0, 0, 100), up: new T.Vector3(0, 1, 0) },
    controls: { target: new T.Vector3(0, 0, 0) },
    perspCam: { fov: 45 },
  });
  const cube = parityMethods.getExportCube(8);
  assert.equal(cube.lut.length, 1024);
  assert.deepEqual(Array.from(cube.lut.slice(0, 8)), Array.from(customLut.slice(0, 8)));
  assert.notEqual(cube.lut, customLut, 'getExportCube must return a slice copy of RM.lutTex.image.data');

  // 4.2: encodeTF / decodeTF explicit empty token and cross-portal bounds + g0 <= g1
  const emptyEnc = encodeTF({ bands: [], ramp: null, twoD: false, shade: 0, emis: '', gamma: 1, win: null });
  assert.equal(emptyEnc, 'X');
  const emptyDec = decodeTF(emptyEnc, { vmin: -6, vmax: 0 });
  assert.ok(emptyDec);
  assert.equal(emptyDec.ramp, null);
  assert.deepEqual(emptyDec.bands, []);

  const crossDec = decodeTF('B-2_0.2_0.8_ff0000_0.9_0.1~W3_7~R2_9_0.8', { vmin: 5, vmax: 8.5 });
  assert.ok(crossDec);
  assert.deepEqual(crossDec.bands[0].g, [0.1, 0.9], 'decodeTF must enforce g0 <= g1');
  assert.deepEqual(crossDec.win, [5, 7], 'decodeTF must clamp win to target portal [ctx.vmin, ctx.vmax]');
  assert.equal(crossDec.ramp.lo, 5);
  assert.equal(crossDec.ramp.hi, 8.5);

  const outOfRangeDec = decodeTF('W1_2', { vmin: 5, vmax: 8.5 });
  assert.ok(outOfRangeDec);
  assert.deepEqual(outOfRangeDec.win, [5, 8.5], 'fully out-of-range win falls back to portal [vmin, vmax]');

  // 4.3: workspaceSession persists transferFunction2dPreset and tfs
  const captured = captureWorkspaceSession({
    appVersion: '0.8.2',
    capturedUtc: '2026-12-06T00:00:00.000Z',
    activeObject: { id: 'tng50-halo-1', scale: 'CGM', name: 'Halo 1', suite: 'IllustrisTNG-50', redshift: 0 },
    workspaceTab: 'cgm',
    layoutMode: 'split',
    theme: 'dark',
    iconStyle: 'obsidian-titanium',
    brandLogo: 'liquid_crystal',
    sightlineEnabled: true,
    ray: { impactB: 0.25, azimuthDeg: 45, inclinationDeg: 60 },
    colormap: 'inferno',
    activeField: 'nH',
    transferFunction2dPreset: 'filament-shock-boundaries',
    tfs: { nH: 'Piso', T: 'Pthor' },
    backendModeByToolkit: {},
  });
  const json = serializeWorkspaceSession(captured);
  const parsed = parseWorkspaceSessionJson(json);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.session.transferFunction2dPreset, 'filament-shock-boundaries');
    assert.deepEqual(parsed.session.tfs, { nH: 'Piso', T: 'Pthor' });

    let restored2d: string | null | undefined;
    let restoredTfs: Record<string, string> | undefined;
    applyWorkspaceSession(parsed.session, {
      resolveObject: () => ({ id: 'tng50-halo-1', scale: 'CGM', name: 'Halo 1', suite: 'TNG50', redshift: 0, boxSize: 800, unit: 'kpc' } as never),
      selectObject: () => {},
      setScale: () => {},
      setWorkspaceTab: () => {},
      setLayoutMode: () => {},
      setTheme: () => {},
      setIconAndLogoStyle: () => {},
      setSightline: () => {},
      setColormap: () => {},
      setTransferFunction2dPreset: (p) => { restored2d = p; },
      setTfs: (m) => { restoredTfs = m; },
      setBackendModeOverrides: () => {},
    });
    assert.equal(restored2d, 'filament-shock-boundaries');
    assert.deepEqual(restoredTfs, { nH: 'Piso', T: 'Pthor' });
  }

  // Invalid 2D TF preset rejected cleanly
  const badParsed = parseWorkspaceSessionJson(json.replace('filament-shock-boundaries', 'bogus-preset'));
  assert.equal(badParsed.ok, false);

  // 4.4: unified3d wires WebGPU engine.setTransferFunction
  const unifiedSrc = readRepoFile('portals/unified3d/index.html');
  assert.match(unifiedSrc, /engine\.setTransferFunction\(rgbaLut256, params\)/);
  assert.match(unifiedSrc, /syncWebGpuTransferFunctionHook\?\.\(\{ studio: studioState \}\)/);
  assert.match(unifiedSrc, /syncWebGpuTransferFunctionHook\?\.\(\{ tf2d: msg \}\)/);
});

test('Finding 5: portals/learn/shared/js/tf.js guards zero/negative window and gmax denominators without NaN', async () => {
  const { histogram, histogram2D } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'portals/learn/shared/js/tf.js')).href
  );
  const cube = new Uint8Array(64);
  for (let i = 0; i < cube.length; i++) cube[i] = (i % 250) + 1;

  const hZero = histogram(cube, -6, 0, [-3, -3], 32, 1);
  const hNeg = histogram(cube, -6, 0, [-1, -4], 32, 1);
  for (const h of [hZero, hNeg]) {
    assert.ok(h.counts.every((v: number) => Number.isFinite(v)));
    assert.ok(h.logc.every((v: number) => Number.isFinite(v)));
  }

  const h2Zero = histogram2D(cube, 4, -6, 0, [-3, -3], 0, 16, 8, 1);
  const h2Neg = histogram2D(cube, 4, -6, 0, [-1, -4], -0.5, 16, 8, 1);
  for (const h2 of [h2Zero, h2Neg]) {
    assert.ok(h2.counts.every((v: number) => Number.isFinite(v)));
    assert.ok(h2.logc.every((v: number) => Number.isFinite(v)));
    assert.ok(Number.isFinite(h2.p99));
  }
});

test('Finding 6: sanitizeTF, setTransfer min-width, and tfeditor.js clamping prevent degenerate/out-of-range edits', async () => {
  const { sanitizeTF, W_MIN } = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/tf.js')).href);

  const clean = sanitizeTF(
    {
      bands: [{ c: -2, w: 0, a: 1.8, g: [1.4, -0.3] }],
      ramp: { lo: -2, hi: -2, a: -0.5, g: [0.9, 0.2] },
      win: [-2, -2],
    },
    { vmin: -6, vmax: 0 },
  );
  assert.ok(clean.bands[0].w >= W_MIN, 'band width must be clamped >= W_MIN');
  assert.equal(clean.bands[0].a, 1);
  assert.deepEqual(clean.bands[0].g, [0, 1]);
  assert.ok(clean.ramp.hi - clean.ramp.lo >= 0.05 - 1e-9, 'zero-width ramp must be widened to minSpan');
  assert.equal(clean.ramp.a, 0);
  assert.deepEqual(clean.ramp.g, [0.2, 0.9]);
  assert.ok(clean.win[1] > clean.win[0], 'zero-width win must be widened');

  // Verify setTransfer minSpan guard and setTf sanitizeTF wiring across all 4 portals
  for (const rel of [
    'portals/cgm/js/viewer3d.js',
    'portals/icm/js/viewer3d.js',
    'portals/igm/js/viewer3d.js',
    'portals/ism/js/viewer3d.js',
  ]) {
    const src = readRepoFile(rel);
    assert.match(src, /const minSpan = Math\.min\(0\.05, Math\.max\(0, b - a\)\);/, `${rel} setTransfer must reject zero-width lo === hi`);
    assert.match(src, /sanitizeTF\(\{\.\.\.tfState\(species\), \.\.\.x/, `${rel} setTf must sanitize inputs`);
  }

  // Verify tfeditor.js clamps #v3-tf-g0/#v3-tf-g1 to [0,1] and clamps +/- ramp keys to [fullMin, fullMax] + syncs st.win
  for (const rel of ['portals/shared/js/tfeditor.js', 'portals/cgm/js/tfeditor.js']) {
    const src = readRepoFile(rel);
    assert.match(src, /itemIn\("#v3-tf-g0",[\s\S]*?clamp\(Math\.min\(\+v, g1 - 0\.02\), 0, g1\)/);
    assert.match(src, /itemIn\("#v3-tf-g1",[\s\S]*?clamp\(Math\.max\(\+v, g0 \+ 0\.02\), g0, 1\)/);
    assert.match(src, /const fmin = fullMin\(\), fmax = fullMax\(\), m = \(B\.lo \+ B\.hi\) \/ 2/);
  }
});

test('Finding 7: transferFunction2d.ts zero-alpha texels use nearest enabled widget color (no black bilinear fringe)', () => {
  const preset = getTransferFunction2DPreset('filament-shock-boundaries');
  assert.equal(preset.baseOpacityFloor, 0.0);
  const lut = buildTransferFunction2DLut(preset);

  let zeroAlphaCount = 0;
  let blackZeroAlphaCount = 0;
  for (let i = 0; i < lut.valueBins * lut.gradientBins; i++) {
    const off = i * 4;
    if (lut.rgba[off + 3] === 0) {
      zeroAlphaCount++;
      if (lut.rgba[off] === 0 && lut.rgba[off + 1] === 0 && lut.rgba[off + 2] === 0) {
        blackZeroAlphaCount++;
      }
    }
  }
  assert.ok(zeroAlphaCount > 0, 'filament-shock-boundaries should contain zero-alpha texels');
  assert.equal(
    blackZeroAlphaCount,
    0,
    'zero-alpha texels bordering enabled widgets must use nearest widget RGB instead of black',
  );
});

test('Finding 8: portals/cgm/js/tfeditor.js and portals/shared/js/tfeditor.js stay in exact parity modulo cache-busting query strings', () => {
  const normalize = (s: string) => s.replace(/\?v=[0-9a-zA-Z_-]+/g, '');
  const shared = normalize(readRepoFile('portals/shared/js/tfeditor.js'));
  const cgm = normalize(readRepoFile('portals/cgm/js/tfeditor.js'));
  assert.equal(cgm, shared, 'portals/cgm/js/tfeditor.js must match portals/shared/js/tfeditor.js');
});
