import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

// @ts-expect-error -- plain JS portal modules without type declarations
import { attachRenderStudioParity, createViewerParityMethods } from '../../../../portals/cgm/js/renderStudioCompat.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG, applyEmissionMode, makeMaterial } from '../../../../portals/shared/js/raymarch.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { histogram, histogram2D, preset as tfPreset } from '../../../../portals/shared/js/tf.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { validate as validateRay } from '../../../../portals/shared/js/picker.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { getFieldTexInfo, getScaleInfo } from '../../../../portals/shared/js/export3d.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { createStudioHostBridge } from '../../../../portals/shared/js/studioHostBridge.js';

const REPO_ROOT = resolve(process.cwd(), '..');
const readRepo = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

function makeStubThree() {
  class Vector2 {
    x: number;
    y: number;
    constructor(x = 0, y = 0) {
      this.x = x;
      this.y = y;
    }
    set(x: number, y: number) {
      this.x = x;
      this.y = y;
      return this;
    }
  }
  class Vector3 {
    x: number;
    y: number;
    z: number;
    constructor(x = 0, y = 0, z = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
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
    clone() {
      return new Vector3(this.x, this.y, this.z);
    }
    sub(v: Vector3) {
      return new Vector3(this.x - v.x, this.y - v.y, this.z - v.z);
    }
    addScaledVector(v: Vector3, s: number) {
      this.x += v.x * s;
      this.y += v.y * s;
      this.z += v.z * s;
      return this;
    }
    multiplyScalar(s: number) {
      this.x *= s;
      this.y *= s;
      this.z *= s;
      return this;
    }
    dot(v: Vector3) {
      return this.x * v.x + this.y * v.y + this.z * v.z;
    }
    crossVectors(a: Vector3, b: Vector3) {
      const x = a.y * b.z - a.z * b.y;
      const y = a.z * b.x - a.x * b.z;
      const z = a.x * b.y - a.y * b.x;
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    length() {
      return Math.hypot(this.x, this.y, this.z);
    }
    lengthSq() {
      return this.x * this.x + this.y * this.y + this.z * this.z;
    }
    normalize() {
      const l = this.length() || 1;
      this.x /= l;
      this.y /= l;
      this.z /= l;
      return this;
    }
    distanceTo(v: Vector3) {
      return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
    }
    toArray() {
      return [this.x, this.y, this.z];
    }
    applyAxisAngle() {
      return this;
    }
  }
  class Vector4 {
    x: number;
    y: number;
    z: number;
    w: number;
    constructor(x = 0, y = 0, z = 0, w = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
      this.w = w;
    }
  }
  class DataTexture {
    image: { data: Uint8Array };
    minFilter = 0;
    magFilter = 0;
    wrapS = 0;
    wrapT = 0;
    needsUpdate = false;
    constructor(data: Uint8Array) {
      this.image = { data };
    }
    dispose() {}
  }
  class Data3DTexture extends DataTexture {
    format = 0;
  }
  class ShaderMaterial {
    vertexShader: string;
    fragmentShader: string;
    uniforms: Record<string, { value: unknown }>;
    blendAlpha = 1;
    needsUpdate = false;
    constructor(opts: { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }> }) {
      this.vertexShader = opts.vertexShader;
      this.fragmentShader = opts.fragmentShader;
      this.uniforms = opts.uniforms;
    }
    dispose() {}
  }
  class WebGLRenderTarget {
    width = 1;
    height = 1;
    texture = {};
    setSize(w: number, h: number) {
      this.width = w;
      this.height = h;
    }
    dispose() {}
  }
  return {
    Vector2,
    Vector3,
    Vector4,
    DataTexture,
    Data3DTexture,
    ShaderMaterial,
    WebGLRenderTarget,
    RedFormat: 1,
    RGBAFormat: 2,
    UnsignedByteType: 3,
    LinearFilter: 4,
    ClampToEdgeWrapping: 5,
    BackSide: 6,
    GLSL3: '300 es',
    CustomBlending: 7,
    AddEquation: 8,
    SrcAlphaFactor: 9,
    OneMinusSrcAlphaFactor: 10,
    OneFactor: 11,
    ZeroFactor: 12,
    ConstantAlphaFactor: 13,
    OneMinusConstantAlphaFactor: 14,
  };
}

describe('Issue #1748 — Portal dedup, ICM/IGM/ISM viewer3d parity & local3d Studio bridges', () => {
  it('consolidates all 7 drifted shared JS modules in portals/shared/js and tracks them in HALOSIGHT_KEEP', () => {
    const consolidated = [
      'volcore.js',
      'tf.js',
      'raymarch.js',
      'export3d.js',
      'vizload.js',
      'decode_worker.js',
      'picker.js',
    ];
    const keepBody = readRepo('scripts/sync_portals.sh');
    for (const file of consolidated) {
      assert.equal(existsSync(resolve(REPO_ROOT, 'portals/shared/js', file)), true, `shared/js/${file} must exist`);
      assert.ok(keepBody.includes(`"shared/js/${file}"`), `HALOSIGHT_KEEP must include shared/js/${file}`);
      for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
        assert.equal(
          existsSync(resolve(REPO_ROOT, 'portals', portal, 'js', file)),
          false,
          `duplicate portals/${portal}/js/${file} must be removed`,
        );
      }
    }
    assert.ok(keepBody.includes('"shared/js/studioHostBridge.js"'), 'HALOSIGHT_KEEP must protect studioHostBridge.js');
    assert.equal(
      readRepo('portals/cgm/js/headctl.js'),
      readRepo('portals/shared/js/headctl.js').replace(/\?v=20261124c/g, ''),
      'cgm/js/headctl.js and shared/js/headctl.js must only differ by cache-buster query strings',
    );
  });

  it('preserves high-T presets, zero-span histogram guards, cluster picker limits, and multi-portal emission shaders', () => {
    const hiTThor = tfPreset('thor', { vmin: 6.0, vmax: 8.5, volWin: [6.2, 8.2] });
    assert.equal(hiTThor.bands.length > 0, true);
    assert.ok(hiTThor.bands[0].c >= 6.0, 'high-T THOR preset should activate for vmin > 5.5');

    const emptyHist = histogram(new Uint8Array([0, 1, 2, 255]), 1.0, 5.0, [2.0, 2.0], 16, 1);
    assert.ok(emptyHist.counts.every((v: number) => Number.isFinite(v)), 'zero-span histogram must not emit NaN');
    assert.ok(emptyHist.logc.every((v: number) => Number.isFinite(v)), 'zero-span histogram logc must not emit NaN');

    const emptyH2 = histogram2D(new Uint8Array(64), 4, 1.0, 5.0, [2.0, 2.0], 0, 8, 4, 1);
    assert.ok(emptyH2.counts.every((v: number) => Number.isFinite(v)), 'zero gmax histogram2D must not emit NaN');
    assert.ok(emptyH2.logc.every((v: number) => Number.isFinite(v)), 'zero gmax histogram2D logc must not emit NaN');

    assert.equal(
      validateRay([0, 0, -1200], [0, 0, 1200], [0, 0, 1], { rMax: 1500, lMin: 1, lMax: 3000 }).ok,
      true,
      'picker validate() should accept object limits { rMax, lMin, lMax } for ICM/IGM/ISM',
    );
    assert.equal(
      validateRay([0, 0, -1200], [0, 0, 1200], [0, 0, 1], 1500, 3000).ok,
      true,
      'picker validate() should remain compatible with positional (rmax, lmax)',
    );

    const T = makeStubThree();
    const mat = makeMaterial(T, { n: 64 });
    assert.ok('uRedshift' in mat.uniforms && 'uEmisLut' in mat.uniforms && 'uMacro' in mat.uniforms);
    assert.ok(applyEmissionMode(FRAG, 'offset').includes('uEmisOffset'));
    assert.ok(applyEmissionMode(FRAG, 'shift').includes('uRedshift'));
    assert.ok(applyEmissionMode(FRAG, 'cloudy').includes('cloudyLogEps'));

    const emisTex = getFieldTexInfo('nH', 'emission', 'nH', 'OVIII_18.97');
    assert.ok(emisTex.math.includes('O\\,VIII') && emisTex.desc.includes('CLOUDY'));
  });

  it('implements getExportCube, getCameraPose, renderMovieFrame, endMovie, availableCompareFields, and captureCompareFrames for ICM/IGM/ISM', async () => {
    const compatSrc = readRepo('portals/cgm/js/renderStudioCompat.js');
    for (const api of [
      'getExportCube',
      'getCameraPose',
      'renderMovieFrame',
      'endMovie',
      'availableCompareFields',
      'captureCompareFrames',
    ]) {
      assert.ok(compatSrc.includes(api), `renderStudioCompat.js createViewerParityMethods must implement ${api}`);
    }
    for (const portal of ['icm', 'igm', 'ism'] as const) {
      const src = readRepo(`portals/${portal}/js/viewer3d.js`);
      assert.ok(src.includes('createViewerParityMethods'), `portals/${portal}/js/viewer3d.js must wire createViewerParityMethods`);
      assert.ok(src.includes('...extraParity'), `portals/${portal}/js/viewer3d.js must spread extraParity onto viewer`);
      assert.ok(src.includes('emissionLine'), `portals/${portal}/js/viewer3d.js must expose emissionLine`);
    }

    const T = makeStubThree();
    const rm = makeMaterial(T, { n: 64 });
    const U = rm.uniforms;
    const cameraPos = new T.Vector3(0, 0, 30);
    const target = new T.Vector3(0, 0, 0);
    const up = new T.Vector3(0, 1, 0);
    const perspCam = { fov: 45, aspect: 1, updateProjectionMatrix() {} };
    const orthoCam = { top: 100, left: -100, right: 100, updateProjectionMatrix() {} };
    let bufW = 320;
    let bufH = 240;
    let movieH = 0;
    let curPR = 1;
    let curMode = 'integral';
    let curSpecies: string | null = 'nH';
    let curEmisLine = 'Ha_6563';
    let curFrameNo = 3;
    let curAccK = 0;
    let lastCmap: string | null = 'viridis';
    let drawCalls = 0;
    let resizeCalls = 0;
    let spinCalls = 0;
    let cloudyPrepared = false;

    const subCube = new Uint8Array(16 * 16 * 16).fill(42);
    const TEX = new Map<string, any>([
      ['gas|nH|L0', { tex: new T.Data3DTexture(new Uint8Array(1)), sub: subCube }],
      ['gas|T|L0', { tex: new T.Data3DTexture(new Uint8Array(1)), sub: subCube }],
      ['gas|Z|L0', { tex: new T.Data3DTexture(new Uint8Array(1)), sub: subCube }],
    ]);
    const fakeCanvas = { width: 320, height: 240 };
    const fakeRenderer = {
      setPixelRatio() {},
      setSize(w: number, h: number) {
        bufW = w;
        bufH = h;
        fakeCanvas.width = w;
        fakeCanvas.height = h;
      },
      getContext: () => ({ drawingBufferWidth: bufW, drawingBufferHeight: bufH }),
    };
    const manifest = {
      levels: { L0: { n: 32, half_kpc: 20, r_mask_kpc: null }, L1: { n: 32, half_kpc: 5 } },
      gas: {
        fields: {
          nH: { vmin: -4, vmax: 2, vol_window: [-3, 1], proj: { vmin: 18, vmax: 22, units: 'cm^-2' }, units: 'cm^-3', kind: 'density', cmap: 'viridis', cubes: { L0: {} } },
          T: { vmin: 2, vmax: 7, vol_window: [3, 6], proj: { vmin: 3, vmax: 6, units: 'K' }, units: 'K', kind: 'mass_weighted', cmap: 'plasma', cubes: { L0: {} } },
          Z: { vmin: -3, vmax: 1, vol_window: [-2, 0.5], proj: { vmin: -2, vmax: 0.5, units: 'Zsun' }, units: 'Zsun', kind: 'mass_weighted', cmap: 'cividis', cubes: { L0: {} } },
        },
      },
      galaxy: { sim: 'STARFORGE', subhalo_id: 'm12_ism', redshift: 0.0 },
    };
    const specList = [
      { key: 'nH', label: 'n_H', spoken: 'hydrogen number density', group: 'gas', available: true },
      { key: 'T', label: 'T', spoken: 'gas temperature', group: 'gas', available: true },
    ];
    const SLOT = { gas: ['uGas0', 'uGas1', 'uGas2'], w: ['uW0', 'uW1', 'uW2'], stars: ['uStar0', 'uStar1', 'uStar2'], vel: ['uVel0', 'uVel1', 'uVel2'] };
    const haveOf = (slot: string[]) => (slot === SLOT.gas ? U.uGasHave.value : slot === SLOT.w ? U.uWHave.value : slot === SLOT.vel ? U.uVelHave.value : U.uStarHave.value) as any;

    const studioParity = attachRenderStudioParity({
      T, RM: rm, U, accRT: null, accType: 0, blitScene: null, blitCam: null, blitMat: null,
      renderer: fakeRenderer, canvas: fakeCanvas, el: null,
      layer: { stars: false, dust: true, gasMix: 0.85, starMix: 0.9, Q: 8, mu0: 21.5, sat: 1, balance: [1, 1, 1] },
      STAR_DEFAULT: { mu0: 21.5, sat: 1 }, CMAPS: ['viridis', 'plasma', 'cividis', 'inferno'],
      lut: () => new Uint8Array(1024).fill(200),
      getLastCmap: () => lastCmap, setLastCmap: (v: string | null) => { lastCmap = v; },
      setTransfer() {}, baseSetStars: (o: any) => o, setGuides() {}, setLines() {}, setProjectionMode() {}, setFov() {},
      setOrbit() {}, getFullOrbit: () => false, getOrbitDeg: () => 0, setOrbitDeg() {},
      getMode: () => curMode, render() {},
    });

    const origDocument = (globalThis as any).document;
    (globalThis as any).document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
      }),
    };
    try {
      const parity = createViewerParityMethods({
        RM: rm, U,
        camera: {
          position: cameraPos,
          up,
          lookAt() {},
        },
        controls: { target, update() {} },
        perspCam,
        orthoCam,
        renderer: fakeRenderer,
        canvas: fakeCanvas,
        TEX,
        PEND: new Map(),
        FADE: new Map(),
        SLOT,
        haveOf,
        lodWindow: () => ['L0', 'L1', 'L2'],
        half: (L: string) => (L === 'L0' ? 20 : 5),
        mask0: () => 1e9,
        calcWinIdx: () => 0,
        keyOf: (k: string, s: string, L: string) => `${k}|${s || ''}|${L}`,
        half2: (a: Uint8Array, n: number) => a.subarray(0, (n >> 1) ** 3),
        toDisk: (v: any) => [v.x, v.y, v.z],
        lab: (k: string) => k,
        fld: (k: string) => (manifest.gas.fields as any)[k] || null,
        isVel: () => false,
        weighted: (k: string) => k === 'T',
        velView: () => null,
        canShow: (k: string) => k in manifest.gas.fields,
        modeOk: () => true,
        wKey: (k: string) => (k === 'T' ? 'nH' : null),
        emisKey: () => null,
        fieldTf: (k: string) => ({ lo: -3, hi: 1, opacity: 0.6, cmap: k === 'T' ? 'plasma' : 'viridis' }),
        specOf: (k: string) => specList.find((x) => x.key === k) || null,
        getWinDefault: () => ({ nH: { lo: 18, hi: 22 } }),
        fadeDex: () => 1.0,
        VOL: { k: 1.6, gain: 1.8 },
        lut: () => new Uint8Array(1024).fill(180),
        viewPlan: () => ({ order: [['gas', 'L0']] }),
        STAR_L: ['S0'],
        GAS_L: ['L0', 'L1'],
        VEL_COMP_KEYS: ['vx', 'vy', 'vz'],
        getManifest: () => manifest,
        getSpecList: () => specList,
        getSpecies: () => curSpecies,
        setSpeciesLocal: (v: string | null) => { curSpecies = v; },
        getWanted: () => curSpecies,
        getMode: () => curMode,
        setModeLocal: (v: string) => { curMode = v; },
        getEmisLine: () => curEmisLine,
        setEmisLineLocal: (v: string) => { curEmisLine = v; },
        setCurWinIdx() {},
        setCurWin() {},
        getCurFov: () => 45,
        getProjMode: () => 'persp',
        setCurPR: (v: number) => { curPR = v; },
        getPR: () => 1,
        getExactPR: () => 1,
        getDocked: () => 'full',
        getFrameNo: () => curFrameNo,
        setFrameNo: (v: number) => { curFrameNo = v; },
        setAccK: (v: number) => { curAccK = v; },
        getDisposed: () => false,
        getCtxLost: () => false,
        getGaveUp: () => false,
        getIsSoftGL: () => false,
        getACC_N: () => 2,
        getMobile: () => false,
        getH0: () => 20,
        getBoxScale: () => 0.05,
        getBoundW: () => 'nH',
        getVELI: () => null,
        getLayerStars: () => false,
        getLastCmap: () => lastCmap,
        setLastCmap: (v: string | null) => { lastCmap = v; },
        setMovieH: (v: number) => { movieH = v; },
        getSpinRaf: () => 0,
        clearSpinRaf() {},
        resize: () => { resizeCalls++; },
        spinKick: () => { spinCalls++; },
        draw: () => { drawCalls++; },
        stepFades() { return false; },
        lodStatus() {},
        applyTfMode() {},
        hVis: () => 10,
        ratios: () => ({ L1: 1 }),
        getLoader: () => null,
        ensure: async () => true,
        getPlan: () => ['gas|nH|L0'],
        waitKey: async () => {},
        getTex: async () => null,
        bindAll() {},
        getBudgetDropped: () => ['L2'],
        getGalaxyMeta: () => ({ sim: 'STARFORGE', id: 'm12_ism', z: 0 }),
        studioParity,
        emission: {
          lines: () => [{ id: 'Ha_6563', label: 'Halpha 6563 A', short: 'Halpha' }],
          available: () => true,
          compareKeys: (_id: string, L: string) => [`gas|nH|${L}`, `gas|T|${L}`],
          prepare: async () => { cloudyPrepared = true; },
          bindCompareSlots: ({ specObj, gWin, wk, setSlot }: any) => {
            const bound: string[] = [];
            for (let i = 0; i < 3; i++) {
              const L = gWin[i];
              const g = TEX.get(specObj.isEmis ? `gas|nH|${L}` : `gas|${specObj.speciesKey}|${L}`);
              setSlot(SLOT.gas, i, g?.tex, !!g);
              if (g) bound.push(L);
              const w = wk ? TEX.get(`gas|${wk}|${L}`) : null;
              setSlot(SLOT.w, i, w?.tex, !!w);
            }
            return bound;
          },
        },
      });

      const pose = parity.getCameraPose();
      assert.deepEqual(pose, { position: [0, 0, 30], target: [0, 0, 0], up: [0, 1, 0], fov: 45, projection: 'persp' });

      const cube = parity.getExportCube(16);
      assert.equal(cube.n, 16);
      assert.equal(cube.mask, 0, 'null r_mask_kpc (1e9 sentinel) must export mask=0');
      assert.equal(cube.stride, 2);
      assert.ok(Math.abs(cube.volK - 1.6 / 0.05) < 1e-6, 'volK must scale by 1 / boxScale');
      assert.notEqual(cube.data, subCube, 'exported data buffer must be copied');

      const fields = parity.availableCompareFields();
      assert.ok(fields.some((f: any) => f.key === 'nH'));
      assert.ok(fields.some((f: any) => f.key === 'SB_Ha_6563'));

      const cmp = await parity.captureCompareFrames('SB_Ha_6563');
      assert.ok(cmp);
      assert.equal(cloudyPrepared, true);
      assert.equal(cmp.fieldA, 'nH');
      assert.equal(cmp.fieldB, 'SB_Ha_6563');
      assert.equal(curSpecies, 'nH');
      assert.equal(curMode, 'integral');

      const movie = await parity.renderMovieFrame({ position: [10, 0, 20], target: [0, 0, 0], up: [0, 1, 0], fov: 50 }, 640, 480);
      assert.equal(movie.canvas, fakeCanvas);
      assert.deepEqual(movie.dropped, ['L2']);
      assert.equal(movieH, 480);
      assert.equal(curPR, 1);
      assert.ok(drawCalls >= 2);
      assert.equal(curAccK >= 0, true);

      parity.endMovie();
      assert.equal(movieH, 0);
      assert.equal(resizeCalls, 1);
      assert.equal(spinCalls, 1);
      assert.deepEqual(cameraPos.toArray(), [0, 0, 30]);
    } finally {
      (globalThis as any).document = origDocument;
    }

    assert.ok(readRepo('portals/shared/js/export3d.js').includes('CAMELS'));
    const sg = getScaleInfo({ camera: { position: new T.Vector3(0, 0, 0.0001), fov: 22 }, controls: { target: new T.Vector3(0, 0, 0) } }, 800, 600);
    assert.ok(sg.label.includes('AU'), `sub-parsec scale bar should format in AU, got ${sg.label}`);
  });

  it('wires local3d/index.html to studioHostBridge without wildcard postMessage and handles all Studio/movie/capture messages', async () => {
    const unifiedHtml = readRepo('portals/unified3d/index.html');
    const gpuDeclIdx = unifiedHtml.indexOf('let activeGpuMode = "webgl2";');
    const gpuSyncIdx = unifiedHtml.indexOf('activeGpuMode === "webgpu"');
    assert.ok(gpuDeclIdx >= 0 && gpuDeclIdx < gpuSyncIdx, 'unified3d must declare activeGpuMode before cgs-settings-sync uses it');

    const localHtml = readRepo('portals/local3d/index.html');
    assert.ok(localHtml.includes('studioHostBridge.js'), 'local3d/index.html must import studioHostBridge.js');
    assert.ok(localHtml.includes('studioBridge.handleStudioMessage(msg)'), 'local3d must delegate Studio messages to bridge');
    assert.ok(localHtml.includes('studioBridge.recordTelemetryFrame(renderMs)'), 'local3d must hook viewer.hooks.onDraw telemetry');
    assert.equal(/postMessage\([^)]*["']\*["']\s*\)/.test(localHtml), false, 'must never use wildcard targetOrigin');

    const sent: any[] = [];
    const calls: any[] = [];
    const fakeCanvas = {
      width: 400,
      height: 300,
      toDataURL: () => 'data:image/png;base64,' + 'A'.repeat(4200),
      toBlob(cb: (b: Blob) => void) {
        cb(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }));
      },
    };
    const fakeViewer = {
      THREE: makeStubThree(),
      canvas: fakeCanvas,
      uniforms: { uWin: { value: { x: 18.5, y: 21.5 } } },
      renderer: { getContext: () => ({ getExtension: () => null, getParameter: () => 'MockGL', RENDERER: 1 }) },
      applyRenderStudio: (s: unknown) => calls.push(['applyRenderStudio', s]),
      setTransferFunction2D: (m: unknown) => calls.push(['tf2d', m]),
      setPostFx: (m: unknown) => calls.push(['postfx', m]),
      setClipPlanes: (m: unknown) => calls.push(['clip', m]),
      setCameraControls: (m: unknown) => calls.push(['camera', m]),
      setPreset: (p: string) => calls.push(['preset', p]),
      setSpecies: async (sp: string) => calls.push(['species', sp]),
      setStars: (p: unknown) => calls.push(['stars', p]),
      setDepthBounds: (s: number, e: number) => calls.push(['depth', s, e]),
      setProjectionMode: (m: string) => calls.push(['proj', m]),
      setFov: (f: number) => calls.push(['fov', f]),
      setColorbarAutoRange: (o: unknown) => calls.push(['autorange', o]),
      setOrbit: (v: boolean) => calls.push(['orbit', v]),
      setGuides: (g: unknown) => calls.push(['guides', g]),
      setLines: (l: string) => calls.push(['lines', l]),
      getSceneSnapshot: () => ({ layers: { gasMix: 0.72 } }),
      getExportCube: () => ({ n: 32, data: new Uint8Array(32 ** 3) }),
      getCameraPose: () => ({ position: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 45, projection: 'persp' }),
      compositePostFxToCanvas: (c: unknown) => c,
      drawNow: () => calls.push(['drawNow']),
      renderMovieFrame: async (_pose: unknown, w: number, h: number) => ({ canvas: { ...fakeCanvas, width: w, height: h }, dropped: [] }),
      endMovie: () => calls.push(['endMovie']),
      setAdaptiveQuality: (d: unknown) => calls.push(['adaptiveQuality', d]),
    };

    const bridge = createStudioHostBridge({
      getViewer: () => fakeViewer,
      getStageEl: () => null,
      postToParent: (p: any) => sent.push(p),
      isCancelled: () => false,
    });

    assert.equal(bridge.handleStudioMessage({ type: 'cgs:renderStudio', state: { volume: { opacity: 0.8 } } }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:render-studio', state: { volume: { opacity: 0.7 } } }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:set-transfer-function-2d', enabled: true }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:tf2d', enabled: false }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:postfx', bloomStrength: 0.4 }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:clip', xMin: -0.5 }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera', fov: 50 }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-preset', preset: 'face-on' }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:set-species', species: 'OVI' }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:set-star-render', on: false, dustStrength: 0.9 }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:set-depth-bounds', startFrac: 0.1, endFrac: 0.9 }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:set-projection', mode: 'ortho', fov: 35 }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:set-fov', fov: 60 }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:colorbar-autorange', auto: true, sigmaClip: true }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs-set-orbit', value: true }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs-toggle-layer', layer: 'gas', value: false }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs-toggle-layer', layer: 'gas', value: true }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs-toggle-layer', layer: 'virialShell', value: true }), true);

    assert.equal(bridge.handleStudioMessage({ type: 'cgs:export-cube', requestId: 'req-cube' }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-pose', requestId: 'req-pose' }), true);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:telemetry-subscribe', enabled: true }), true);
    bridge.recordTelemetryFrame(12.5);
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:capture-frame', requestId: 'req-cap' }), true);
    await bridge.renderMovieFrameToParent({ requestId: 'req-mov', pose: {}, width: 64, height: 64 });
    await bridge.renderMovieFrameToParent({ requestId: 'req-bad', pose: {}, width: 4, height: 64 });
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:movie-end', requestId: 'req-end' }), true);
    assert.equal(
      bridge.handleStudioMessage({
        type: 'cgs:set-adaptive-quality',
        deviceTier: 'webgl2-integrated',
        backend: 'webgl2',
        targetFps: 30,
        raymarchSteps: 64,
        interactiveRaymarchSteps: 32,
        dprScale: 1.25,
        interactiveDprScale: 0.85,
      }),
      true,
    );
    assert.ok(
      calls.some((c) => c[0] === 'adaptiveQuality' && (c[1] as any).targetFps === 30 && (c[1] as any).raymarchSteps === 64),
      'studioHostBridge must forward cgs:set-adaptive-quality directives to viewer.setAdaptiveQuality',
    );
    for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
      const vSrc = readRepo(`portals/${portal}/js/viewer3d.js`);
      assert.match(vSrc, /function setAdaptiveQuality\(directive\)/, `${portal}/viewer3d.js must implement setAdaptiveQuality`);
      assert.match(vSrc, /setAdaptiveQuality,\s*getAdaptiveQuality:/, `${portal}/viewer3d.js must expose setAdaptiveQuality and getAdaptiveQuality`);
    }

    await new Promise((r) => setTimeout(r, 20));

    assert.equal(sent.find((m) => m.type === 'cgs:export-cube-result')?.cube?.n, 32);
    assert.equal(sent.find((m) => m.type === 'cgs:camera-pose-result')?.pose?.fov, 45);
    assert.equal(sent.find((m) => m.type === 'cgs:telemetry')?.renderer, 'MockGL');
    const capRes = sent.find((m) => m.type === 'cgs:capture-frame-result');
    assert.ok(capRes && capRes.dataUrl.startsWith('data:image/png;base64,'));
    assert.deepEqual(capRes.view, { heightKpc: null, flat: false, field: '', bar: null });
    const movRes = sent.find((m) => m.type === 'cgs:movie-frame-result' && m.requestId === 'req-mov');
    assert.ok(movRes && movRes.png instanceof ArrayBuffer && movRes.width === 64 && movRes.height === 64);
    const badMov = sent.find((m) => m.type === 'cgs:movie-frame-result' && m.requestId === 'req-bad');
    assert.ok(badMov && /within 3840x2160/.test(badMov.error));
    assert.ok(sent.some((m) => m.type === 'cgs:movie-end-result' && m.requestId === 'req-end'));
    assert.ok(calls.some((c) => c[0] === 'stars' && (c[1] as any).gasMix === 0.72), 'toggling gas off/on restores parked gasMix');
    assert.equal(bridge.handleStudioMessage({ type: 'cgs-unknown-message' }), false);

    // Verify transfer list [buf] and temporary out canvas cleanup
    const transferSent: Array<{ msg: any; transfer?: unknown[] }> = [];
    const tempCanvas = {
      width: 64,
      height: 64,
      toBlob: (cb: (b: Blob) => void) => cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })),
    };
    const tBridge = createStudioHostBridge({
      getViewer: () => ({
        ...fakeViewer,
        canvas: { width: 32, height: 32 },
        renderMovieFrame: async (_pose: unknown, w: number, h: number) => ({
          canvas: Object.assign(tempCanvas, { width: w, height: h }),
          dropped: [],
        }),
      }),
      getStageEl: () => null,
      postToParent: (p: any, transfer?: unknown[]) => transferSent.push({ msg: p, transfer }),
      isCancelled: () => false,
    });
    await tBridge.renderMovieFrameToParent({ requestId: 'req-xfer', pose: {}, width: 128, height: 72 });
    const xferEntry = transferSent.find((e) => e.msg.requestId === 'req-xfer');
    assert.ok(xferEntry, 'must post movie frame result');
    assert.equal(xferEntry!.transfer?.length, 1);
    assert.equal(xferEntry!.transfer![0], xferEntry!.msg.png, 'must transfer PNG ArrayBuffer');
    assert.equal(tempCanvas.width, 0, 'temporary movie canvas width must be cleared after toBlob');
    assert.equal(tempCanvas.height, 0, 'temporary movie canvas height must be cleared after toBlob');
  });
});
