import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- plain JS portal module without type declarations
import * as engineModule from '../../../../portals/cgm/js/webgpu_engine.js';
import {
  WebGpuRaymarchEngine,
  buildSvoBrickAtlas,
  probeWebGpu,
  // @ts-expect-error -- plain JS portal module without type declarations
} from '../../../../portals/cgm/js/webgpu_engine.js';

/**
 * WGSL reserved words, copied verbatim from the W3C WGSL Candidate Recommendation Draft of
 * 28 November 2026, section 16.2 "Reserved Words" (https://www.w3.org/TR/WGSL/#reserved-words), 146 words.
 * A module that contains any of them is a shader-creation error. All 146 were checked against
 * headless Chromium 1228 (Tint, SwiftShader): each one is rejected as `let <word> = 1;`.
 */
const WGSL_RESERVED_WORDS = new Set(
  (
    'NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become cast catch ' +
    'class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast ' +
    'consteval constexpr constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum ' +
    'explicit export extends extern external fallthrough filter final finally friend from fxgroup get goto ' +
    'groupshared highp impl implements import inline instanceof interface layout lowp macro macro_rules match ' +
    'mediump meta mod module move mut mutable namespace new nil noexcept noinline nointerpolation non_coherent ' +
    'noncoherent noperspective null nullptr of operator package packoffset partition pass patch pixelfragment ' +
    'precise precision premerge priv protected pub public readonly ref regardless register reinterpret_cast ' +
    'require resource restrict self set shared sizeof smooth snorm static static_assert static_cast std ' +
    'subroutine super target template this thread_local throw trait try type typedef typeid typename typeof ' +
    'union unless unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly yield'
  ).split(' '),
);

function wgslIdentifiers(code: string): string[] {
  const noComments = code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  return noComments.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
}

test('WGSL reserved list matches WGSL section 16.2 (146 words)', () => {
  assert.equal(WGSL_RESERVED_WORDS.size, 146);
  assert.ok(WGSL_RESERVED_WORDS.has('meta'));
});

test('no exported WGSL shader uses a WGSL reserved word as a token', () => {
  const shaders = Object.entries(engineModule as Record<string, unknown>).filter(
    ([name, v]) => name.endsWith('_WGSL') && typeof v === 'string',
  ) as Array<[string, string]>;
  assert.ok(shaders.length >= 3, 'raymarch, histogram and blit shaders are exported');
  for (const [name, code] of shaders) {
    const hits = [...new Set(wgslIdentifiers(code).filter((id) => WGSL_RESERVED_WORDS.has(id)))];
    assert.deepEqual(hits, [], `${name} uses reserved word(s): ${hits.join(', ')}`);
  }
  // The tokenizer sees whole identifiers only: svoBrickMeta is legal, a bare `meta` is not
  assert.deepEqual(wgslIdentifiers('let x = svoBrickMeta[0]; // meta').filter((id) => WGSL_RESERVED_WORDS.has(id)), []);
  assert.deepEqual(wgslIdentifiers('let meta = 1;').filter((id) => WGSL_RESERVED_WORDS.has(id)), ['meta']);
});

// ---------------------------------------------------------------- shared value range

const B = 4;
const P = B + 2;
// Decode of volume.rs quantize_log10_raymarch: 0 = empty, q in 1..255 -> lo + (q - 1) (hi - lo) / 254
const decode = (q: number, lo: number, hi: number) => lo + ((q - 1) * (hi - lo)) / 254;

function brick(center: number[], half: number, depth: number, code: number, range?: [number, number]) {
  const vox = new Uint8Array(P * P * P).fill(code);
  vox[0] = 0; // one empty apron voxel
  return {
    depth,
    center_kpc: center,
    half_size_kpc: half,
    logical_dim: B,
    padded_dim: P,
    quantized_u8: vox,
    ...(range ? { min_val: range[0], max_val: range[1] } : {}),
  };
}

function atlasCode(atlas: { atlasData: Uint8Array; atlasDim: number[]; brickMetaF32: Float32Array }, slot: number, x: number, y: number, z: number) {
  const [aw, ah] = atlas.atlasDim;
  const m = slot * 8;
  const ox = atlas.brickMetaF32[m + 4], oy = atlas.brickMetaF32[m + 5], oz = atlas.brickMetaF32[m + 6];
  return atlas.atlasData[((oz + z) * ah + oy + y) * aw + ox + x];
}

test('bricks with different per-brick ranges are re-encoded on one shared range', () => {
  // Same code 200 in both bricks, but brick A spans [-18.4, -4.43] and brick B [-12.66, -2.46] (log10 nH)
  const a = brick([-50, -50, -50], 50, 1, 200, [-18.4, -4.43]);
  const b = brick([50, 50, 50], 50, 1, 200, [-12.66, -2.46]);
  const atlas = buildSvoBrickAtlas([a, b], { domainHalfSizeKpc: 100 });
  assert.ok(atlas);
  assert.deepEqual(atlas.valueRange, [-18.4, -2.46]);
  const [lo, hi] = atlas.valueRange;
  const halfCode = (hi - lo) / 254 / 2;
  for (const [slot, src] of [[0, a], [1, b]] as const) {
    const want = decode(200, src.min_val as number, src.max_val as number);
    const got = decode(atlasCode(atlas, slot, 2, 2, 2), lo, hi);
    assert.ok(Math.abs(got - want) <= halfCode + 1e-9, `slot ${slot}: ${got} vs ${want}`);
    assert.ok(Math.abs(decode(atlasCode(atlas, slot, P - 1, P - 1, P - 1), lo, hi) - want) <= halfCode + 1e-9, 'apron re-encoded');
    assert.equal(atlasCode(atlas, slot, 0, 0, 0), 0, 'empty stays empty');
  }
  // The two bricks no longer share a code for different densities
  assert.notEqual(atlasCode(atlas, 0, 2, 2, 2), atlasCode(atlas, 1, 2, 2, 2));
  // Code 1 (lowest non-empty) never collapses to empty
  const c1 = buildSvoBrickAtlas([brick([0, 0, 0], 100, 0, 1, [-3, -2]), brick([50, 50, 50], 50, 1, 9, [-20, -19])], { domainHalfSizeKpc: 100 });
  assert.ok(atlasCode(c1, 0, 2, 2, 2) >= 1);
});

test('a brick without min_val/max_val keeps every code as received (no mixed scales)', () => {
  const atlas = buildSvoBrickAtlas(
    [brick([-50, -50, -50], 50, 1, 200, [-18.4, -4.43]), brick([50, 50, 50], 50, 1, 200)],
    { domainHalfSizeKpc: 100 },
  );
  assert.equal(atlas.valueRange, null);
  assert.equal(atlasCode(atlas, 0, 2, 2, 2), 200);
  assert.equal(atlasCode(atlas, 1, 2, 2, 2), 200);
});

test('histogram counts each cell from the finest brick only, weighted by voxel volume', () => {
  // Root brick (depth 0) covers the domain; one depth-1 child covers the + octant
  const root = brick([0, 0, 0], 100, 0, 40);
  const child = brick([50, 50, 50], 50, 1, 160);
  const atlas = buildSvoBrickAtlas([root, child], { domainHalfSizeKpc: 100 });
  assert.equal(atlas.pageTableDim, 2);
  // Root: 7 of 8 octants, (B/2)^3 voxels each, weight 2^3 = 8; child: B^3 voxels, weight 1
  assert.equal(atlas.histogram[40 >> 2], 7 * (B / 2) ** 3 * 8);
  assert.equal(atlas.histogram[160 >> 2], B ** 3);
  let total = 0;
  for (const v of atlas.histogram) total += v;
  assert.equal(total, (2 * B) ** 3, 'total weight is the domain volume in finest voxels, not 2x');
});

// ---------------------------------------------------------------- create() and runtime errors

function mockDevice(scopeError: unknown) {
  const listeners: Record<string, Array<(ev: unknown) => void>> = {};
  let resolveLost: (v: unknown) => void = () => {};
  const g = globalThis as Record<string, unknown>;
  g.GPUBufferUsage = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 0x40, STORAGE: 0x80 };
  g.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8 };
  g.GPUMapMode = { READ: 1 };
  const scopes: string[] = [];
  const device = {
    limits: { maxTextureDimension3D: 256 },
    lost: new Promise((r) => { resolveLost = r; }),
    destroyed: false,
    scopes,
    createBuffer: (d: { size: number }) => ({ size: d.size, destroy() {}, mapAsync: async () => {}, getMappedRange: () => new ArrayBuffer(d.size), unmap() {} }),
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createSampler: () => ({}),
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
    pushErrorScope: (f: string) => { scopes.push(f); },
    popErrorScope: async () => { scopes.pop(); return scopeError; },
    addEventListener: (type: string, fn: (ev: unknown) => void) => { (listeners[type] ||= []).push(fn); },
    emit: (type: string, ev: unknown) => (listeners[type] || []).forEach((fn) => fn(ev)),
    destroy() { this.destroyed = true; resolveLost({ reason: 'destroyed' }); },
  };
  return device;
}

async function withNavigatorGpu<T>(device: ReturnType<typeof mockDevice>, fn: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => device, info: { description: 'Mock' } }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    },
  });
  try {
    return await fn();
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete (globalThis as Record<string, unknown>).navigator;
  }
}

const mockCanvas = () => ({ width: 64, height: 48, getContext: () => ({ configure() {}, unconfigure() {}, getCurrentTexture: () => ({ createView: () => ({}) }) }) });

test('create() returns null when shader or pipeline creation fails validation, without a false device-lost', async () => {
  const device = mockDevice({ message: "117:13 'meta' is a reserved keyword" });
  let lostCalls = 0;
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (msg: string) => { warned.push(String(msg)); };
  try {
    const engine = await withNavigatorGpu(device, () =>
      WebGpuRaymarchEngine.create(mockCanvas(), { onDeviceLost: () => { lostCalls++; } }),
    );
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(engine, null);
    assert.equal(device.destroyed, true, 'device released');
    assert.equal(device.scopes.length, 0, 'error scope popped');
    assert.equal(lostCalls, 0, 'a validation failure is not reported as a device loss');
    assert.match(warned.join('\n'), /reserved keyword/);
  } finally {
    console.warn = warn;
  }
});

test('create() returns an engine when the error scope is clean; an uncaptured error then stops it', async () => {
  const device = mockDevice(null);
  const infos: Array<{ reason: string; message: string }> = [];
  type Engine = { tfParams: { bgLuma: number }; destroyed: boolean; render: (c: object) => boolean };
  const engine = await withNavigatorGpu<Engine | null>(device, () =>
    WebGpuRaymarchEngine.create(mockCanvas(), { onDeviceLost: (i: { reason: string; message: string }) => infos.push(i) }),
  );
  if (!engine) throw new Error('engine expected');
  assert.equal(device.scopes.length, 0);
  assert.equal(engine.tfParams.bgLuma, 0, 'screen-blended overlay adds no background light');
  device.emit('uncapturederror', { error: { message: 'Invalid ComputePipeline' } });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(engine.destroyed, true);
  assert.deepEqual(infos, [{ reason: 'error', message: 'Invalid ComputePipeline' }], 'reported once, as an error');
  assert.equal(engine.render({}), false);
});

test('a fallback (software) adapter is refused before any device is requested, and hardware is reported by name', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let deviceRequests = 0;
  const useAdapter = (adapter: object | null) =>
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        gpu: {
          requestAdapter: async () => adapter && { requestDevice: async () => { deviceRequests++; return null; }, ...adapter },
          getPreferredCanvasFormat: () => 'bgra8unorm',
        },
      },
    });
  try {
    const software = { vendor: 'google', architecture: 'swiftshader' };
    for (const adapter of [{ info: { ...software, isFallbackAdapter: true } }, { info: software, isFallbackAdapter: true }]) {
      useAdapter(adapter);
      let lost = 0;
      assert.equal(await WebGpuRaymarchEngine.create(mockCanvas(), { onDeviceLost: () => { lost++; } }), null);
      assert.equal(deviceRequests, 0, 'no device to lose');
      assert.equal(lost, 0);
      const facts = await probeWebGpu();
      assert.equal(facts.adapter, 'google swiftshader');
      assert.equal(facts.fallback, true);
    }
    useAdapter({ info: { vendor: 'apple', architecture: 'metal-3', isFallbackAdapter: false } });
    assert.deepEqual(await probeWebGpu(), { api: true, secureContext: false, adapter: 'apple metal-3', fallback: false });
    await WebGpuRaymarchEngine.create(mockCanvas());
    assert.equal(deviceRequests, 1, 'hardware still gets a device');
    useAdapter(null);
    assert.equal((await probeWebGpu()).adapter, null);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    assert.deepEqual(await probeWebGpu(), { api: false, secureContext: false, adapter: null, fallback: false });
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete (globalThis as Record<string, unknown>).navigator;
  }
});
