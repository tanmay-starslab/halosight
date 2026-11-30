/**
 * Optional WebGPU Compute-Shader 3D Volume Raymarcher & Transfer-Function Histogram Engine.
 *
 * Progressive enhancement for browsers exposing `navigator.gpu`:
 * - WGSL compute shader (`@compute @workgroup_size(8, 8)`) raymarching a 3D `r8unorm` volume
 *   texture into an `rgba16float` HDR accumulation storage texture with a 256-entry transfer-function
 *   LUT and full-screen ACES-filmic tone-mapped display blit.
 * - Live 64-bin transfer-function histogram compute pass (`@compute @workgroup_size(64)`)
 *   using workgroup/global atomics for interactive opacity-window sculpting.
 * - Zero console errors and transparent WebGL2 fallback when `navigator.gpu` is unavailable.
 */

import { macroMax } from "./raymarch.js";

export const WEBGPU_HISTOGRAM_BINS = 64;

/**
 * Non-throwing feature probe for WebGPU availability.
 */
export function isWebGpuAvailable() {
  try {
    return typeof navigator !== "undefined" && Boolean(navigator.gpu && typeof navigator.gpu.requestAdapter === "function");
  } catch {
    return false;
  }
}

const RAYMARCH_COMPUTE_WGSL = /* wgsl */ `
struct RayUniforms {
  camPos      : vec4<f32>,   // xyz = camera position in [-1, 1]^3 box coords, w = fovRad
  camForward  : vec4<f32>,   // xyz = forward unit vector, w = aspect
  camRight    : vec4<f32>,   // xyz = right unit vector, w = densityGain
  camUp       : vec4<f32>,   // xyz = up unit vector, w = floorVal
  tfParams    : vec4<f32>,   // x = gamma, y = steps, z = exposure, w = bgLuma
  outSize     : vec4<u32>,   // x = width, y = height, z = volN, w = 1 when macroTex holds macroMax cells (empty-space skipping)
};

@group(0) @binding(0) var<uniform> u : RayUniforms;
@group(0) @binding(1) var volTex : texture_3d<f32>;
@group(0) @binding(2) var volSampler : sampler;
@group(0) @binding(3) var<storage, read> lutBuf : array<vec4<f32>, 256>;
@group(0) @binding(4) var hdrOut : texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var macroTex : texture_3d<f32>;

fn intersectBox(ro : vec3<f32>, rd : vec3<f32>) -> vec2<f32> {
  let invD = 1.0 / select(rd, vec3<f32>(1e-6), abs(rd) < vec3<f32>(1e-6));
  let t0 = (-vec3<f32>(1.0) - ro) * invD;
  let t1 = ( vec3<f32>(1.0) - ro) * invD;
  let tmin = min(t0, t1);
  let tmax = max(t0, t1);
  let tNear = max(max(tmin.x, tmin.y), tmin.z);
  let tFar  = min(min(tmax.x, tmax.y), tmax.z);
  return vec2<f32>(max(tNear, 0.0), tFar);
}

fn sampleLut(v : f32) -> vec4<f32> {
  let f = clamp(v, 0.0, 1.0) * 255.0;
  let i0 = u32(floor(f));
  let i1 = min(i0 + 1u, 255u);
  let t = fract(f);
  return mix(lutBuf[i0], lutBuf[i1], t);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= u.outSize.x || gid.y >= u.outSize.y) {
    return;
  }

  let uv = (vec2<f32>(f32(gid.x) + 0.5, f32(gid.y) + 0.5) / vec2<f32>(f32(u.outSize.x), f32(u.outSize.y))) * 2.0 - 1.0;
  let tanHalfFov = tan(0.5 * u.camPos.w);
  let rd = normalize(
    u.camForward.xyz +
    u.camRight.xyz * (uv.x * u.camForward.w * tanHalfFov) -
    u.camUp.xyz * (uv.y * tanHalfFov)
  );
  let ro = u.camPos.xyz;

  let hit = intersectBox(ro, rd);
  var accum = vec3<f32>(0.0);
  var trans = 1.0;

  if (hit.y > hit.x) {
    let steps = max(16.0, u.tfParams.y);
    let dt = (hit.y - hit.x) / steps;
    let densityGain = u.camRight.w;
    let floorVal = u.camUp.w;
    let gammaVal = max(0.15, u.tfParams.x);

    // a sample adds light only above this raw value (raw > 0.002 and normV > 0.001 below)
    let rawMin = max(0.002, floorVal + 0.001 * max(0.02, 1.0 - floorVal));
    let volDims = vec3<f32>(textureDimensions(volTex));
    let macDims = vec3<i32>(textureDimensions(macroTex));
    let maxSteps = u32(steps);
    for (var s : u32 = 0u; s < maxSteps; s = s + 1u) {
      if (trans < 0.008) {
        break;
      }
      let t = hit.x + (f32(s) + 0.5) * dt;
      let p = ro + rd * t;
      let uvw = p * 0.5 + 0.5;
      if (u.outSize.w == 1u) {
        // empty-space skipping: the 8^3-texel macrocell around p holds the dilated max (macroMax); if even that, rounded up
        // one code, adds no light, jump to the last sample before the ray leaves the cell (same sample grid)
        let c = clamp(vec3<i32>(floor(uvw * volDims / 8.0)), vec3<i32>(0), macDims - vec3<i32>(1));
        let mMax = textureLoad(macroTex, c, 0).r;
        if (mMax == 0.0 || mMax + 1.0 / 255.0 <= rawMin) {   // a max of 0 never passes raw > 0.002
          let lo = vec3<f32>(c) * 16.0 / volDims - 1.0;
          let hi = lo + 16.0 / volDims;
          let invD = 1.0 / select(rd, vec3<f32>(1e-6), abs(rd) < vec3<f32>(1e-6));
          let ta = (lo - ro) * invD;
          let tb = (hi - ro) * invD;
          let tExit = min(min(max(ta.x, tb.x), max(ta.y, tb.y)), max(ta.z, tb.z));
          s = max(s, u32(max(floor((tExit - hit.x) / dt - 0.5), 0.0)));
          continue;
        }
      }
      let raw = textureSampleLevel(volTex, volSampler, uvw, 0.0).r;
      if (raw > 0.002) {
        let normV = clamp((raw - floorVal) / max(0.02, 1.0 - floorVal), 0.0, 1.0);
        if (normV > 0.001) {
          let shaped = pow(normV, gammaVal);
          let c = sampleLut(shaped);
          let alpha = 1.0 - exp(-shaped * densityGain * dt * 3.2);
          accum = accum + trans * c.rgb * (alpha * (0.65 + 1.35 * shaped));
          trans = trans * (1.0 - alpha);
        }
      }
    }
  }

  let bg = vec3<f32>(u.tfParams.w);
  let hdrRgb = accum * u.tfParams.z + bg * trans;
  textureStore(hdrOut, vec2<i32>(gid.xy), vec4<f32>(hdrRgb, 1.0));
}
`;

const HISTOGRAM_COMPUTE_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> volumePacked : array<u32>;
@group(0) @binding(1) var<storage, read_write> histBins : array<atomic<u32>, 64>;

@compute @workgroup_size(64, 1, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let nWords = arrayLength(&volumePacked);
  if (idx >= nWords) {
    return;
  }
  let word = volumePacked[idx];
  let b0 =  word         & 0xffu;
  let b1 = (word >>  8u) & 0xffu;
  let b2 = (word >> 16u) & 0xffu;
  let b3 = (word >> 24u) & 0xffu;

  if (b0 > 0u) { atomicAdd(&histBins[b0 >> 2u], 1u); }
  if (b1 > 0u) { atomicAdd(&histBins[b1 >> 2u], 1u); }
  if (b2 > 0u) { atomicAdd(&histBins[b2 >> 2u], 1u); }
  if (b3 > 0u) { atomicAdd(&histBins[b3 >> 2u], 1u); }
}
`;

const BLIT_RENDER_WGSL = /* wgsl */ `
@group(0) @binding(0) var hdrTex : texture_2d<f32>;
@group(0) @binding(1) var hdrSampler : sampler;

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid : u32) -> VSOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  var out : VSOut;
  let p = positions[vid];
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn acesFilm(x : vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fsMain(in : VSOut) -> @location(0) vec4<f32> {
  let hdr = textureSample(hdrTex, hdrSampler, in.uv).rgb;
  let ldr = pow(acesFilm(max(hdr, vec3<f32>(0.0))), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(ldr, 1.0);
}
`;

function buildDefaultInfernoLut() {
  const lut = new Float32Array(256 * 4);
  const stops = [
    [0.0, 0.01, 0.01, 0.04],
    [0.25, 0.28, 0.05, 0.38],
    [0.52, 0.72, 0.21, 0.28],
    [0.78, 0.96, 0.56, 0.08],
    [1.0, 0.99, 0.98, 0.68],
  ];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const f = s1[0] > s0[0] ? (t - s0[0]) / (s1[0] - s0[0]) : 0;
    lut[i * 4 + 0] = s0[1] + (s1[1] - s0[1]) * f;
    lut[i * 4 + 1] = s0[2] + (s1[2] - s0[2]) * f;
    lut[i * 4 + 2] = s0[3] + (s1[3] - s0[3]) * f;
    lut[i * 4 + 3] = t;
  }
  return lut;
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export class WebGpuRaymarchEngine {
  /**
   * Attempt to initialize WebGPU on `canvas`. Returns `null` cleanly if unsupported or
   * adapter/device initialization fails (never logs errors on WebGL2-only environments).
   */
  static async create(canvas, opts = {}) {
    if (!isWebGpuAvailable() || !canvas) return null;
    try {
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: opts.powerPreference || "high-performance",
      });
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      if (!device) return null;
      const context = canvas.getContext("webgpu");
      if (!context) {
        device.destroy();
        return null;
      }
      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({
        device,
        format,
        alphaMode: "premultiplied",
      });
      const adapterInfo =
        typeof adapter.requestAdapterInfo === "function"
          ? await adapter.requestAdapterInfo().catch(() => null)
          : adapter.info || null;
      const adapterName =
        (adapterInfo && (adapterInfo.description || adapterInfo.device || adapterInfo.vendor)) ||
        "WebGPU Compute Device";
      return new WebGpuRaymarchEngine(canvas, device, context, format, adapterName);
    } catch {
      return null;
    }
  }

  constructor(canvas, device, context, canvasFormat, adapterName) {
    this.canvas = canvas;
    this.device = device;
    this.context = context;
    this.canvasFormat = canvasFormat;
    this.adapterName = adapterName;
    this.destroyed = false;

    this.width = Math.max(1, canvas.width || 640);
    this.height = Math.max(1, canvas.height || 480);
    this.volDim = [4, 4, 4];
    this.histogram = new Uint32Array(WEBGPU_HISTOGRAM_BINS);

    this.tfParams = {
      densityGain: 1.55,
      floor: 0.04,
      gamma: 1.0,
      steps: 112,
      exposure: 1.15,
      bgLuma: 0.02,
    };

    this.uniformBuffer = device.createBuffer({
      size: 6 * 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.lutBuffer = device.createBuffer({
      size: 256 * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.lutBuffer, 0, buildDefaultInfernoLut());

    this.histBuffer = device.createBuffer({
      size: WEBGPU_HISTOGRAM_BINS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    this.histReadbackBuffer = device.createBuffer({
      size: WEBGPU_HISTOGRAM_BINS * 4,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    this.volSampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
      addressModeW: "clamp-to-edge",
    });

    this.hdrSampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
    });

    this.rayPipeline = device.createComputePipeline({
      layout: "auto",
      compute: {
        module: device.createShaderModule({ code: RAYMARCH_COMPUTE_WGSL }),
        entryPoint: "main",
      },
    });

    this.histPipeline = device.createComputePipeline({
      layout: "auto",
      compute: {
        module: device.createShaderModule({ code: HISTOGRAM_COMPUTE_WGSL }),
        entryPoint: "main",
      },
    });

    const blitModule = device.createShaderModule({ code: BLIT_RENDER_WGSL });
    this.blitPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: blitModule, entryPoint: "vsMain" },
      fragment: {
        module: blitModule,
        entryPoint: "fsMain",
        targets: [{ format: canvasFormat }],
      },
      primitive: { topology: "triangle-list" },
    });

    this.volTexture = null;
    this.macroTexture = null;
    this.macroOn = false;
    this.hdrTexture = null;
    this.rayBindGroup = null;
    this.blitBindGroup = null;

    this._ensureHdrTexture(this.width, this.height);
    this._createVolumeTexture(new Uint8Array(4 * 4 * 4), 4, 4, 4);
  }

  _ensureHdrTexture(w, h) {
    const nextW = Math.max(1, Math.floor(w));
    const nextH = Math.max(1, Math.floor(h));
    if (this.hdrTexture && this.width === nextW && this.height === nextH) return;
    this.width = nextW;
    this.height = nextH;
    if (this.hdrTexture) this.hdrTexture.destroy();
    this.hdrTexture = this.device.createTexture({
      size: [nextW, nextH, 1],
      format: "rgba16float",
      usage:
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    this.blitBindGroup = this.device.createBindGroup({
      layout: this.blitPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.hdrTexture.createView() },
        { binding: 1, resource: this.hdrSampler },
      ],
    });
    this._rebuildRayBindGroup();
  }

  _createVolumeTexture(u8Data, nx, ny, nz) {
    if (this.volTexture) this.volTexture.destroy();
    if (this.macroTexture) this.macroTexture.destroy();
    // shortcut: macrocells only for cubic volumes (the only caller's case); others march every sample
    this.macroOn = nx === ny && ny === nz;
    const m = this.macroOn ? Math.ceil(nx / 8) : 1;
    this.macroTexture = this.device.createTexture({
      size: [m, m, m],
      dimension: "3d",
      format: "r8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture: this.macroTexture },
      this.macroOn ? macroMax(u8Data, nx, 1) : new Uint8Array([255]),
      { bytesPerRow: m, rowsPerImage: m },
      { width: m, height: m, depthOrArrayLayers: m },
    );
    this.volDim = [nx, ny, nz];
    this.volTexture = this.device.createTexture({
      size: [nx, ny, nz],
      dimension: "3d",
      format: "r8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture: this.volTexture },
      u8Data,
      { bytesPerRow: nx, rowsPerImage: ny },
      { width: nx, height: ny, depthOrArrayLayers: nz },
    );
    this._rebuildRayBindGroup();
  }

  _rebuildRayBindGroup() {
    if (!this.volTexture || !this.hdrTexture) return;
    this.rayBindGroup = this.device.createBindGroup({
      layout: this.rayPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.volTexture.createView() },
        { binding: 2, resource: this.volSampler },
        { binding: 3, resource: { buffer: this.lutBuffer } },
        { binding: 4, resource: this.hdrTexture.createView() },
        { binding: 5, resource: this.macroTexture.createView() },
      ],
    });
  }

  /**
   * Upload a flat x-fastest uint8 3D volume and execute the 64-bin GPU histogram compute pass.
   */
  async uploadVolume(u8Data, nx, ny, nz) {
    if (this.destroyed || !u8Data || u8Data.length < nx * ny * nz) return this.histogram;
    this._createVolumeTexture(u8Data, nx, ny, nz);
    return this.computeHistogram(u8Data);
  }

  /**
   * Compute a 64-bin non-empty voxel transfer-function histogram via WGSL compute shader.
   */
  async computeHistogram(u8Data) {
    if (this.destroyed || !u8Data || u8Data.length === 0) return this.histogram;
    const paddedLen = Math.ceil(u8Data.length / 4) * 4;
    let packed = u8Data;
    if (paddedLen !== u8Data.length) {
      packed = new Uint8Array(paddedLen);
      packed.set(u8Data);
    }
    const wordCount = paddedLen / 4;
    const volBuf = this.device.createBuffer({
      size: paddedLen,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(volBuf, 0, packed);
    this.device.queue.writeBuffer(this.histBuffer, 0, new Uint32Array(WEBGPU_HISTOGRAM_BINS));

    const bindGroup = this.device.createBindGroup({
      layout: this.histPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: volBuf } },
        { binding: 1, resource: { buffer: this.histBuffer } },
      ],
    });

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.histPipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(wordCount / 64));
    pass.end();
    encoder.copyBufferToBuffer(this.histBuffer, 0, this.histReadbackBuffer, 0, WEBGPU_HISTOGRAM_BINS * 4);
    this.device.queue.submit([encoder.finish()]);

    try {
      await this.histReadbackBuffer.mapAsync(GPUMapMode.READ);
      const copy = new Uint32Array(this.histReadbackBuffer.getMappedRange().slice(0));
      this.histReadbackBuffer.unmap();
      this.histogram = copy;
    } catch {
      // Fall back to CPU histogram if device lost during readback
      const bins = new Uint32Array(WEBGPU_HISTOGRAM_BINS);
      for (let i = 0; i < u8Data.length; i++) {
        const v = u8Data[i];
        if (v > 0) bins[v >> 2] += 1;
      }
      this.histogram = bins;
    } finally {
      volBuf.destroy();
    }
    return this.histogram;
  }

  /**
   * Update 256-entry RGBA float transfer function LUT and optical shaping parameters.
   */
  setTransferFunction(rgbaLut256, params = {}) {
    if (this.destroyed) return;
    if (rgbaLut256 && rgbaLut256.length >= 256 * 4) {
      const f32 = rgbaLut256 instanceof Float32Array ? rgbaLut256 : new Float32Array(rgbaLut256);
      this.device.queue.writeBuffer(this.lutBuffer, 0, f32.subarray(0, 256 * 4));
    }
    if (Number.isFinite(params.densityGain)) this.tfParams.densityGain = params.densityGain;
    if (Number.isFinite(params.floor)) this.tfParams.floor = params.floor;
    if (Number.isFinite(params.gamma)) this.tfParams.gamma = params.gamma;
    if (Number.isFinite(params.steps)) this.tfParams.steps = params.steps;
    if (Number.isFinite(params.exposure)) this.tfParams.exposure = params.exposure;
    if (Number.isFinite(params.bgLuma)) this.tfParams.bgLuma = params.bgLuma;
  }

  /**
   * Dispatch WGSL compute raymarch into `rgba16float` HDR buffer and tone-map blit to canvas.
   */
  render(camera = {}) {
    if (this.destroyed || !this.rayBindGroup || !this.blitBindGroup) return false;
    const w = Math.max(1, this.canvas.width || this.width);
    const h = Math.max(1, this.canvas.height || this.height);
    this._ensureHdrTexture(w, h);

    const camPos = camera.cameraPos || [0, 0, 2.8];
    const camTarget = camera.cameraTarget || [0, 0, 0];
    const camUpHint = camera.cameraUp || [0, 1, 0];
    const fovRad = ((camera.fovDeg || 38) * Math.PI) / 180;
    const aspect = w / h;

    const fwd = normalize3([
      camTarget[0] - camPos[0],
      camTarget[1] - camPos[1],
      camTarget[2] - camPos[2],
    ]);
    const right = normalize3(cross3(fwd, camUpHint));
    const up = normalize3(cross3(right, fwd));

    const uBuf = new ArrayBuffer(6 * 16);
    const f32 = new Float32Array(uBuf);
    const u32 = new Uint32Array(uBuf);

    f32[0] = camPos[0]; f32[1] = camPos[1]; f32[2] = camPos[2]; f32[3] = fovRad;
    f32[4] = fwd[0];    f32[5] = fwd[1];    f32[6] = fwd[2];    f32[7] = aspect;
    f32[8] = right[0];  f32[9] = right[1];  f32[10] = right[2]; f32[11] = this.tfParams.densityGain;
    f32[12] = up[0];    f32[13] = up[1];    f32[14] = up[2];    f32[15] = this.tfParams.floor;
    f32[16] = this.tfParams.gamma;
    f32[17] = this.tfParams.steps;
    f32[18] = this.tfParams.exposure;
    f32[19] = this.tfParams.bgLuma;
    u32[20] = w;
    u32[21] = h;
    u32[22] = this.volDim[0];
    u32[23] = this.macroOn ? 1 : 0;

    this.device.queue.writeBuffer(this.uniformBuffer, 0, uBuf);

    const encoder = this.device.createCommandEncoder();
    const cPass = encoder.beginComputePass();
    cPass.setPipeline(this.rayPipeline);
    cPass.setBindGroup(0, this.rayBindGroup);
    cPass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    cPass.end();

    const rPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          loadOp: "clear",
          clearValue: { r: 0.02, g: 0.03, b: 0.04, a: 1 },
          storeOp: "store",
        },
      ],
    });
    rPass.setPipeline(this.blitPipeline);
    rPass.setBindGroup(0, this.blitBindGroup);
    rPass.draw(3);
    rPass.end();

    this.device.queue.submit([encoder.finish()]);
    return true;
  }

  getHistogram() {
    return this.histogram;
  }

  getStatus() {
    return {
      backend: "webgpu",
      adapterName: this.adapterName,
      hdrFormat: "rgba16float",
      histogramBins: WEBGPU_HISTOGRAM_BINS,
      dimensions: [...this.volDim],
    };
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    try { this.volTexture?.destroy(); } catch {}
    try { this.macroTexture?.destroy(); } catch {}
    try { this.hdrTexture?.destroy(); } catch {}
    try { this.uniformBuffer?.destroy(); } catch {}
    try { this.lutBuffer?.destroy(); } catch {}
    try { this.histBuffer?.destroy(); } catch {}
    try { this.histReadbackBuffer?.destroy(); } catch {}
    try { this.device?.destroy(); } catch {}
  }
}
