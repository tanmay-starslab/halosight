import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { fetchMultiLevelVolume } from '../api/client';
import {
  COLORMAP_GRADIENTS,
  COLORMAP_OPTIONS,
  DUST_LAW_MAP,
  DUST_LAWS,
  EMISSION_LINE_MAP,
  EMISSION_LINES_12,
  FIELD_MAP,
  FIELDS,
  TRANSFER_PRESETS,
} from '../data/catalog';
import { lut as buildColormapLut } from '../engine/colormaps';
import { HandsFreeController } from '../engine/handsFree';
import { buildTF, preset as buildTFPreset, TF_H, TF_W, tfPresetNote } from '../engine/tf';
import { store } from '../state/store';
import type {
  CameraPresetId,
  ColormapId,
  CosmicObject,
  DustLawId,
  EmissionBand,
  EmissionLineId,
  FieldGroup,
  FieldId,
  MultiLevelVolume,
  RenderMode,
  StudioState,
  TransferPresetId,
  VolumeCube,
} from '../types';

const VERTEX_SHADER = /* glsl */ `
out vec3 vLocalPos;
out vec3 vRayOrigin;

void main() {
  vLocalPos = position;
  vec4 invCam = inverse(modelMatrix) * vec4(cameraPosition, 1.0);
  vRayOrigin = invCam.xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// Multi-Level Nested (L0/L1/L2) WebGL2 Ray-Marching Shader with:
// - 3 nested concentric 3D textures (uVol0 ±0.5, uVol1 ±0.125, uVol2 ±0.03125)
// - Seamless fine-into-coarse blending along ray segments (matching portals/cgm/js/raymarch.js)
// - Real 256×1 RGBA8 colormap LUT (uLut) from colormaps.ts
// - Real 256×64 RGBA8 2D Transfer Function texture (uTF) from tf.ts (Default ramp, THOR, Nelson+16, Iso, Clouds 2D)
// - 3D central-difference gradient magnitude |∇v| + Blinn-Phong headlight shading (uShade)
const FRAGMENT_SHADER = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler3D;

uniform sampler3D uVol0;
uniform sampler3D uVol1;
uniform sampler3D uVol2;
uniform vec3 uVolHave;         // (1/0, 1/0, 1/0) resident flags for L0, L1, L2
uniform vec3 uHalf;            // (0.5, 0.125, 0.03125) half-extents in local box space
uniform float uN;              // cube voxel resolution (e.g. 64.0)

uniform sampler2D uLut;        // 256 x 1 RGBA8 colormap from colormaps.ts
uniform sampler2D uTF;         // 256 x 64 RGBA8 2D Transfer Function from tf.ts
uniform int uTF2D;             // 1 when 2D gradient-magnitude TF (Clouds 2D) is active
uniform vec2 uTFWin;           // [lo, hi] TF window in physical log units
uniform vec2 uFieldRange;      // [logMin, logMax] physical log range of normalized volume
uniform float uShade;          // 0..1 Blinn-Phong headlight shading mix
uniform float uGradMax;        // dex per L1 voxel gradient normalizer

uniform int uRenderMode;       // 0 = Column Density (N), 1 = Emission (SB), 2 = 3D Volume (TF), 3 = 2D Slice
uniform float uDensityGain;    // 0.2..4.0
uniform float uFloor;          // 0.0..0.6
uniform float uGamma;          // 0.4..2.5
uniform float uSliceEnabled;   // 0.0 or 1.0
uniform float uSlicePos;       // -0.5..0.5
uniform float uLightTheme;
uniform float uPhysicalEmission;
uniform float uBoxWidthCm;
uniform float uRedshift;
uniform float uSbMin;
uniform float uSbMax;

in vec3 vLocalPos;
in vec3 vRayOrigin;
out vec4 fragColor;

float hl(int l) { return l == 0 ? uHalf.x : (l == 1 ? uHalf.y : uHalf.z); }
float hv(vec3 v, int l) { return l == 0 ? v.x : (l == 1 ? v.y : v.z); }
float linf(vec3 p) { vec3 a = abs(p); return max(a.x, max(a.y, a.z)); }

vec2 slab(vec3 o, vec3 d, float h) {
  vec3 inv = 1.0 / d;
  vec3 a = (vec3(-h) - o) * inv;
  vec3 b = (vec3(h) - o) * inv;
  vec3 lo = min(a, b);
  vec3 hi = max(a, b);
  return vec2(max(max(lo.x, lo.y), lo.z), min(min(hi.x, hi.y), hi.z));
}

float sampleLevel(vec3 p, int l) {
  float h = hl(l);
  vec3 uvw = p / (2.0 * h) + 0.5;
  if (l == 0) return texture(uVol0, uvw).r;
  if (l == 1) return texture(uVol1, uvw).r;
  return texture(uVol2, uvw).r;
}

int pickLevel(vec3 p) {
  float m = linf(p);
  if (uVolHave.z > 0.5 && m < uHalf.z) return 2;
  if (uVolHave.y > 0.5 && m < uHalf.y) return 1;
  if (uVolHave.x > 0.5 && m < uHalf.x) return 0;
  return -1;
}

// Seamless fine-into-coarse sample blending near inner box boundaries (eliminates L0/L1/L2 seams)
float sampleNested(vec3 p, out int activeLevel) {
  int l = pickLevel(p);
  activeLevel = l;
  if (l < 0) return 0.0;
  float v = sampleLevel(p, l);
  if (l > 0) {
    float h = hl(l);
    float edge = linf(p) / h;
    float blend = smoothstep(0.84, 0.99, edge);
    if (blend > 0.001) {
      int coarse = (l == 2 && uVolHave.y > 0.5) ? 1 : 0;
      if (hv(uVolHave, coarse) > 0.5) {
        v = mix(v, sampleLevel(p, coarse), blend);
      }
    }
  }
  return v;
}

// 3D central-difference gradient in dex per L1 voxel (matching raymarch.js gradAt)
vec3 gradAt(vec3 p, int l) {
  float h = hl(l);
  vec3 t = p / (2.0 * h) + 0.5;
  float e = 1.0 / max(uN, 16.0);
  float fieldSpan = max(uFieldRange.y - uFieldRange.x, 1e-4);
  float scale = 0.5 * fieldSpan * (uHalf.y / h);
  float gx, gy, gz;
  if (l == 2) {
    gx = texture(uVol2, t + vec3(e, 0.0, 0.0)).r - texture(uVol2, t - vec3(e, 0.0, 0.0)).r;
    gy = texture(uVol2, t + vec3(0.0, e, 0.0)).r - texture(uVol2, t - vec3(0.0, e, 0.0)).r;
    gz = texture(uVol2, t + vec3(0.0, 0.0, e)).r - texture(uVol2, t - vec3(0.0, 0.0, e)).r;
  } else if (l == 1) {
    gx = texture(uVol1, t + vec3(e, 0.0, 0.0)).r - texture(uVol1, t - vec3(e, 0.0, 0.0)).r;
    gy = texture(uVol1, t + vec3(0.0, e, 0.0)).r - texture(uVol1, t - vec3(0.0, e, 0.0)).r;
    gz = texture(uVol1, t + vec3(0.0, 0.0, e)).r - texture(uVol1, t - vec3(0.0, 0.0, e)).r;
  } else {
    gx = texture(uVol0, t + vec3(e, 0.0, 0.0)).r - texture(uVol0, t - vec3(e, 0.0, 0.0)).r;
    gy = texture(uVol0, t + vec3(0.0, e, 0.0)).r - texture(uVol0, t - vec3(0.0, e, 0.0)).r;
    gz = texture(uVol0, t + vec3(0.0, 0.0, e)).r - texture(uVol0, t - vec3(0.0, 0.0, e)).r;
  }
  return scale * vec3(gx, gy, gz);
}

vec3 sampleLut(float x) {
  return texture(uLut, vec2((clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0, 0.5)).rgb;
}

vec4 sampleTF(float x, float gn) {
  return texture(uTF, vec2((clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0, (clamp(gn, 0.0, 1.0) * 63.0 + 0.5) / 64.0));
}

// Two-sided Lambert + Blinn-Phong headlight shading (ported from portals/cgm/js/raymarch.js)
vec3 shadeTF(vec3 c, vec3 g, float gn, vec3 rd) {
  float gl = length(g);
  if (gl <= 1e-6 || uShade <= 0.0) return c;
  float nd = abs(dot(g / gl, rd));
  vec3 lit = c * (0.35 + 0.65 * nd) + vec3(0.25 * pow(nd, 24.0));
  return mix(c, lit, uShade * smoothstep(0.02, 0.12, gn));
}

void main() {
  vec3 rd = normalize(vLocalPos - vRayOrigin);
  rd = mix(rd, vec3(1e-7), vec3(lessThan(abs(rd), vec3(1e-7))));
  vec2 hit = slab(vRayOrigin, rd, uHalf.x);
  float t0 = max(hit.x, 0.0);
  float t1 = hit.y;
  if (t1 <= t0) discard;

  // Mode 3: 2D Slice Plane at z = uSlicePos (uses finest nested level L0/L1/L2)
  if (uRenderMode == 3) {
    if (abs(rd.z) < 1e-4) discard;
    float tSlice = (uSlicePos - vRayOrigin.z) / rd.z;
    if (tSlice < t0 || tSlice > t1) discard;
    vec3 pos = vRayOrigin + rd * tSlice;
    int lvl = 0;
    float raw = sampleNested(pos, lvl);
    float shaped = clamp((raw - uFloor) / max(0.05, 1.0 - uFloor), 0.0, 1.0);
    shaped = pow(shaped, uGamma);
    vec3 col = sampleLut(shaped);
    float a = smoothstep(0.01, 0.14, shaped) * clamp(0.85 * uDensityGain, 0.35, 0.98);
    if (a < 0.02) discard;
    fragColor = vec4(col, a);
    return;
  }

  // Segment breakpoints at L1 (±0.125) and L2 (±0.03125) nested boxes
  vec2 s1 = slab(vRayOrigin, rd, uHalf.y);
  vec2 s2 = slab(vRayOrigin, rd, uHalf.z);
  if (s1.x >= s1.y) s1 = vec2(t1);
  if (s2.x >= s2.y) s2 = vec2(clamp(s1.x, t0, t1));

  float bp[6];
  bp[0] = t0;
  bp[1] = clamp(s1.x, t0, t1);
  bp[2] = clamp(s2.x, bp[1], t1);
  bp[3] = clamp(s2.y, bp[2], t1);
  bp[4] = clamp(s1.y, bp[3], t1);
  bp[5] = t1;

  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float tfSpan = max(uTFWin.y - uTFWin.x, 1e-5);
  float gdiv = 1.0 / max(uGradMax, 1e-4);

  vec3 accumColor = vec3(0.0);
  float accumAlpha = 0.0;
  float columnIntegral = 0.0;
  float emissionIntegral = 0.0;

  for (int seg = 0; seg < 5; seg++) {
    float ta = bp[seg];
    float tl = bp[seg + 1] - ta;
    if (tl <= 1e-5) continue;
    if (uRenderMode == 2 && accumAlpha > 0.98) break;

    vec3 pm = vRayOrigin + rd * (ta + 0.5 * tl);
    int segLvl = pickLevel(pm);
    if (segLvl < 0) continue;

    // Finer stepping inside L1 and L2 so central galaxy disk & filaments are razor-sharp
    float stepSize = (2.0 * hl(segLvl)) / max(uN, 32.0) * (segLvl == 0 ? 1.15 : 0.85);
    int steps = clamp(int(ceil(tl / stepSize)), 1, 96);
    float dt = tl / float(steps);

    for (int i = 0; i < 96; i++) {
      if (i >= steps) break;
      float tk = ta + (float(i) + jitter) * dt;
      vec3 pos = vRayOrigin + rd * tk;
      if (uSliceEnabled > 0.5 && pos.z > uSlicePos) continue;

      int lvl = segLvl;
      float raw = sampleNested(pos, lvl);

      if (uRenderMode == 0) {
        float shaped = clamp((raw - uFloor) / max(0.05, 1.0 - uFloor), 0.0, 1.0);
        columnIntegral += shaped * dt * 2.35 * uDensityGain;
      } else if (uRenderMode == 1) {
        if (uPhysicalEmission > 0.5) {
          emissionIntegral += raw * (dt * uBoxWidthCm);
        } else {
          float shaped = clamp((raw - uFloor) / max(0.05, 1.0 - uFloor), 0.0, 1.0);
          emissionIntegral += (shaped * shaped) * dt * 4.4 * uDensityGain;
        }
      } else {
        // 3D Volume mode: exact 256x64 2D Transfer Function (uTF) + gradient shading
        float shaped = clamp((raw - uFloor) / max(0.05, 1.0 - uFloor), 0.0, 1.0);
        if (shaped > 0.002) {
          float vNorm = pow(shaped, uGamma);
          float vLog = mix(uFieldRange.x, uFieldRange.y, vNorm);
          float x = (vLog - uTFWin.x) / tfSpan;
          if (x >= 0.0) {
            vec3 g = vec3(0.0);
            float gn = 0.0;
            if (uTF2D == 1 || uShade > 0.001) {
              g = gradAt(pos, lvl);
              gn = clamp(length(g) * gdiv, 0.0, 1.0);
            }
            vec4 tf = sampleTF(x, uTF2D == 1 ? gn : 0.0);
            if (tf.a > 0.002) {
              float alpha = 1.0 - exp(-tf.a * uDensityGain * dt * 5.2);
              vec3 col = shadeTF(tf.rgb, g, gn, rd);
              accumColor += (1.0 - accumAlpha) * col * alpha * 1.38;
              accumAlpha += (1.0 - accumAlpha) * alpha;
              if (accumAlpha > 0.98) break;
            }
          }
        }
      }
    }
  }

  if (uRenderMode == 0) {
    float normN = clamp(pow(columnIntegral, 0.72 * uGamma), 0.0, 1.0);
    vec3 col = sampleLut(normN);
    float a = smoothstep(0.03, 0.25, normN) * 0.94;
    fragColor = vec4(col, a);
  } else if (uRenderMode == 1) {
    float normSB = 0.0;
    if (uPhysicalEmission > 0.5) {
      float log10_sb = log(max(emissionIntegral, 1e-35)) / 2.302585093
        - 25.0
        - 11.7280614585
        - 4.0 * log(1.0 + max(uRedshift, 0.0)) / 2.302585093;
      normSB = clamp((log10_sb - uSbMin) / max(0.5, uSbMax - uSbMin), 0.0, 1.0);
      normSB = pow(clamp((normSB - uFloor * 0.5) / max(0.2, 1.0 - uFloor * 0.5), 0.0, 1.0), uGamma);
    } else {
      normSB = clamp(pow(emissionIntegral, 0.58 * uGamma), 0.0, 1.0);
    }
    vec3 col = sampleLut(normSB) * (1.0 + 0.32 * normSB);
    float a = smoothstep(0.02, 0.22, normSB) * 0.96;
    fragColor = vec4(col, a);
  } else {
    float boost = mix(1.0, 0.92, uLightTheme);
    // Hue-preserving soft knee so dense filaments stay colorful instead of clipping to white
    vec3 e = accumColor * boost;
    float m = max(e.r, max(e.g, e.b));
    if (m > 0.75) {
      e *= (0.75 + 0.25 * (1.0 - exp(-(m - 0.75) / 0.25))) / m;
    }
    fragColor = vec4(min(e, vec3(1.0)), clamp(accumAlpha, 0.0, 1.0));
  }

  if (fragColor.a < 0.008) discard;
}
`;

// Real Lupton asinh Starlight Stretch + Dust Radiative Transfer Law Reddening
const STAR_VERT_SHADER = /* glsl */ `
attribute float aSize;
attribute vec3 aColor;
attribute float aFlux;
attribute float aDustColumn;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vFlux;
varying float vDustColumn;

void main() {
  vColor = aColor;
  vFlux = aFlux;
  vDustColumn = aDustColumn;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  float dist = max(0.5, -mvPos.z);
  gl_PointSize = clamp(aSize * uPixelRatio * (2.2 / dist), 1.5, 22.0);
  gl_Position = projectionMatrix * mvPos;
}
`;

const STAR_FRAG_SHADER = /* glsl */ `
precision highp float;
uniform float uStarMix;     // 0..1
uniform float uStarMu0;     // 17..26 mag/arcsec^2
uniform float uDustOn;      // 0 or 1
uniform float uDustOpacity; // 0..1.5
uniform vec3 uDustVec;      // (A_i, A_r, A_g) extinction vector of active dust law
uniform float uDustScat;    // Henyey-Greenstein forward scattering factor
varying vec3 vColor;
varying float vFlux;
varying float vDustColumn;

float asinhf(float x) {
  return log(x + sqrt(x * x + 1.0));
}

vec3 luptonStretch(vec3 S, float mu0) {
  // Higher mu0 = deeper surface brightness stretch (fainter stars & tidal streams visible)
  float s0 = pow(10.0, 0.4 * (21.5 - mu0));
  vec3 c = S / max(s0, 1e-5);
  float I = (c.r + c.g + c.b) / 3.0;
  if (!(I > 0.0)) return vec3(0.0);
  float Q = 8.0;
  c *= asinhf(Q * I) / (Q * I);
  float m = max(c.r, max(c.g, c.b));
  float knee = 0.75;
  if (m > knee) {
    float r = 1.0 - knee;
    c *= (knee + r * (1.0 - exp(-(m - knee) / r))) / m;
  }
  return c;
}

void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float psf = exp(-r2 * 28.0) + exp(-r2 * 8.5) * 0.42;
  vec3 flux = vColor * vFlux * psf;

  // Apply active Dust Radiative Transfer Law (extinction + forward scattering)
  if (uDustOn > 0.5 && uDustOpacity > 0.01) {
    float tau = vDustColumn * uDustOpacity * 1.15;
    vec3 atten = exp(-tau * uDustVec);
    vec3 scat = vec3(uDustScat * 0.22 * (1.0 - exp(-tau))) * vec3(0.95, 0.88, 0.78);
    flux = flux * atten + flux * scat;
  }

  vec3 col = luptonStretch(flux, uStarMu0) * uStarMix;
  float a = clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0);
  if (a < 0.01) discard;
  gl_FragColor = vec4(col, a);
}
`;

const DUST_VERT_SHADER = /* glsl */ `
attribute float aSize;
attribute float aDensity;
uniform float uPixelRatio;
uniform float uOpacity;
varying float vAlpha;

void main() {
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  float dist = max(0.5, -mvPos.z);
  gl_PointSize = clamp(aSize * uPixelRatio * (2.6 / dist), 3.0, 36.0);
  vAlpha = aDensity * uOpacity;
  gl_Position = projectionMatrix * mvPos;
}
`;

const DUST_FRAG_SHADER = /* glsl */ `
precision highp float;
uniform float uLightTheme;
uniform vec3 uDustVec;
uniform float uDustScat;
varying float vAlpha;

void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float cloud = exp(-r2 * 10.0);
  // Dust tint reflects reddening slope (uDustVec) and HG scattering albedo (uDustScat)
  vec3 warmTint = vec3(0.09, 0.055, 0.032) * (1.0 + uDustScat * 0.85) * (1.15 / max(uDustVec, vec3(0.4)));
  vec3 dustCol = mix(warmTint, vec3(0.22, 0.17, 0.13), uLightTheme);
  float a = clamp(cloud * vAlpha * 0.52, 0.0, 0.78);
  if (a < 0.01) discard;
  gl_FragColor = vec4(dustCol, a);
}
`;

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type PopoverName = 'field' | 'layers' | 'transfer' | 'camera' | null;

export class Viewport3D {
  readonly el: HTMLElement;
  private canvasHost!: HTMLElement;
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private controls!: OrbitControls;
  private handsFreeCtrl!: HandsFreeController;
  private resizeObserver: ResizeObserver | null = null;

  private volumeMesh!: THREE.Mesh;
  private volumeMat!: THREE.ShaderMaterial;
  private volTex0: THREE.Data3DTexture | null = null;
  private volTex1: THREE.Data3DTexture | null = null;
  private volTex2: THREE.Data3DTexture | null = null;
  private dummyVolTex!: THREE.Data3DTexture;
  private lutTex!: THREE.DataTexture;
  private tfTex!: THREE.DataTexture;

  private boxFrame!: THREE.LineSegments;
  private virialShell!: THREE.LineSegments;
  private starsPoints: THREE.Points | null = null;
  private starsMat!: THREE.ShaderMaterial;
  private dustPoints: THREE.Points | null = null;
  private dustMat!: THREE.ShaderMaterial;
  private sightlineGroup!: THREE.Group;
  private rayTube!: THREE.Mesh;
  private impactLine!: THREE.Line;
  private entryDot!: THREE.Mesh;
  private exitDot!: THREE.Mesh;

  private dockEl!: HTMLElement;
  private popovers = new Map<Exclude<PopoverName, null>, HTMLElement>();
  private openPopover: PopoverName = null;

  private dockFieldLabel!: HTMLElement;
  private dockOrbitBtn!: HTMLButtonElement;
  private dockHandsFreeBtn!: HTMLButtonElement;
  private tfPresetNoteEl!: HTMLElement;
  private scaleBarText!: HTMLElement;
  private colorbarGrad!: HTMLElement;
  private colorbarMin!: HTMLElement;
  private colorbarMax!: HTMLElement;
  private colorbarUnit!: HTMLElement;
  private colorbarMeta!: HTMLElement;

  private abortCtrl: AbortController | null = null;
  private animId = 0;
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private reducedMotion = false;
  private renderPending = false;
  private isUserDragging = false;
  private lastObjectKey = '';

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'viewport-root';
    this.renderChrome();
    this.initThree();
    this.bindInteractions();
    this.rebuildAstrophysicalLayers(store.get().activeObject);
    this.rebuildTransferTextures(store.get());
    this.syncHud(store.get());
    this.updateSightlineGeometry(store.get());
    void this.loadVolume();

    store.subscribe((state, changed) => {
      this.syncHud(state);

      if (changed.has('theme')) {
        this.applyTheme(state.theme);
      }
      if (changed.has('renderMode')) {
        this.volumeMat.uniforms.uRenderMode.value =
          state.renderMode === 'absorption'
            ? 0
            : state.renderMode === 'emission'
              ? 1
              : state.renderMode === 'slice'
                ? 3
                : 2;
      }
      if (changed.has('activeField') || changed.has('activeEmissionLine') || changed.has('renderMode')) {
        const defaultCmap: ColormapId =
          state.renderMode === 'emission'
            ? (EMISSION_LINE_MAP[state.activeEmissionLine]?.colormap ?? 'inferno')
            : (FIELD_MAP[state.activeField]?.colormap ?? 'inferno');
        if (state.transfer.colormap !== defaultCmap) {
          store.updateTransfer({ colormap: defaultCmap });
        }
        this.rebuildTransferTextures(state);
      }
      if (changed.has('transfer')) {
        this.applyTransferUniforms(state);
        this.rebuildTransferTextures(state);
      }
      if (changed.has('layers')) {
        this.applyLayerState(state);
      }
      if (changed.has('autoOrbit')) {
        this.controls.autoRotate = state.autoOrbit && !this.isUserDragging;
        this.requestRender();
      }
      if (changed.has('activeWorkspace') && state.activeWorkspace !== 'local-hdf5' && this.handsFreeCtrl.isActive()) {
        this.handsFreeCtrl.stop();
      }
      if (changed.has('activeObject')) {
        this.rebuildAstrophysicalLayers(state.activeObject);
      }
      if (changed.has('ray') || changed.has('activeObject') || changed.has('zoomHalfExtent')) {
        this.updateSightlineGeometry(state);
      }
      if (
        changed.has('activeObject') ||
        changed.has('activeField') ||
        changed.has('activeEmissionLine') ||
        changed.has('renderMode') ||
        changed.has('engineMode') ||
        changed.has('zoomCenter') ||
        changed.has('zoomHalfExtent') ||
        changed.has('lodLevel')
      ) {
        void this.loadVolume();
      }
    });
  }

  toggleHandsFree(): void {
    void this.handsFreeCtrl.toggle();
  }

  private renderChrome(): void {
    const groups: FieldGroup[] = ['Base', 'TEMET Thermodynamics', 'Ions'];
    const fieldGroupsHtml = groups
      .map((g) => {
        const chips = FIELDS.filter((f) => f.group === g)
          .map(
            (f) =>
              `<button class="field-chip" data-field="${f.id}" title="${f.label} (${f.unit})">${f.shortLabel}</button>`,
          )
          .join('');
        return `<div class="popover-section"><div class="field-group-label">${g}</div><div class="field-chip-grid">${chips}</div></div>`;
      })
      .join('');

    const emissionBands: EmissionBand[] = ['Optical', 'NUV', 'FUV', 'X-ray'];
    const emissionGroupsHtml = emissionBands
      .map((band) => {
        const chips = EMISSION_LINES_12.filter((l) => l.band === band)
          .map(
            (l) =>
              `<button class="field-chip" data-emission-line="${l.id}" title="${l.label} (${l.band}, SB [${l.sb_min}, ${l.sb_max}])">${l.label}</button>`,
          )
          .join('');
        return `<div class="popover-section"><div class="field-group-label">${band}</div><div class="field-chip-grid">${chips}</div></div>`;
      })
      .join('');

    const presetChipsHtml = (Object.keys(TRANSFER_PRESETS) as TransferPresetId[])
      .map(
        (id) =>
          `<button class="field-chip" data-tf-preset="${id}" title="${tfPresetNote(id) ?? TRANSFER_PRESETS[id].label}">${TRANSFER_PRESETS[id].label}</button>`,
      )
      .join('');

    const colormapChipsHtml = COLORMAP_OPTIONS.map(
      (c) =>
        `<button class="field-chip cmap-chip" data-colormap="${c.id}"><span class="cmap-dot" style="background:${c.gradient};"></span>${c.label}</button>`,
    ).join('');

    const dustLawOptionsHtml = DUST_LAWS.map(
      (d) => `<option value="${d.id}">${d.label}</option>`,
    ).join('');

    this.el.innerHTML = `
      <div class="viewport-canvas-host" data-slot="canvas-host"></div>

      <!-- Minimal non-intrusive bottom corner readouts + single centered control dock -->
      <div class="viewport-corner-left">
        <div class="scale-bar-minimal">
          <div class="scale-bar-line"></div>
          <span class="mono" data-slot="scale-bar-text">100 kpc</span>
        </div>
      </div>

      <div class="viewport-corner-right">
        <div class="colorbar-minimal">
          <div class="colorbar-grad" data-slot="colorbar-grad"></div>
          <div class="colorbar-ticks mono">
            <span data-slot="cb-min">-11.0</span>
            <span data-slot="cb-unit">log cm⁻³</span>
            <span data-slot="cb-max">-6.2</span>
          </div>
          <div class="colorbar-provenance mono" data-slot="cb-meta">L0–L2 · 64³</div>
        </div>
      </div>

      <div class="viewport-dock-wrap" data-slot="dock-wrap">
        <!-- Popover: Field / Render Mode / CLOUDY Emission -->
        <div class="dock-popover dock-popover-wide" data-popover="field">
          <div class="popover-header">
            <span>Render Mode &amp; Physical Field</span>
            <span class="mono popover-sub">15 Fields · 12 CLOUDY Lines</span>
          </div>
          <div class="popover-seg" role="group" aria-label="Render mode">
            <button class="popover-seg-btn" data-render="volume">3D Volume</button>
            <button class="popover-seg-btn" data-render="absorption">Column (N)</button>
            <button class="popover-seg-btn" data-render="emission">Emission (SB)</button>
            <button class="popover-seg-btn" data-render="slice">2D Slice</button>
          </div>
          <div data-slot="fields-panel">${fieldGroupsHtml}</div>
          <div data-slot="emission-panel" style="display:none;">
            <div class="popover-note mono">CLOUDY c17.03 (FG11) · log₁₀ SB [erg s⁻¹ cm⁻² arcsec⁻²]</div>
            ${emissionGroupsHtml}
          </div>
        </div>

        <!-- Popover: 3D Layers (Gas, Lupton Stars, 5 Dust Laws, R200c, Sightline, Box) -->
        <div class="dock-popover dock-popover-wide" data-popover="layers">
          <div class="popover-header">
            <span>3D Layers &amp; Radiative Transfer</span>
            <span class="mono popover-sub">Lupton Stars · 5 Dust Laws</span>
          </div>
          <div class="layer-list">
            <label class="layer-toggle-row">
              <span>Gas Volume (Nested L0/L1/L2)</span>
              <input type="checkbox" data-layer="gas" />
            </label>
            <div class="layer-slider-group">
              <label class="layer-toggle-row">
                <span>Stars / Lupton asinh Stretch</span>
                <input type="checkbox" data-layer="stars" />
              </label>
              <div class="dock-slider-row">
                <span>μ₀ (mag/″²)</span>
                <input type="range" class="studio-range" min="17.0" max="26.0" step="0.1" data-layer-slider="starMu0" />
                <span class="mono" data-layer-val="starMu0">21.5</span>
              </div>
              <div class="dock-slider-row">
                <span>Star Mix</span>
                <input type="range" class="studio-range" min="0.0" max="1.0" step="0.02" data-layer-slider="starMix" />
                <span class="mono" data-layer-val="starMix">0.85</span>
              </div>
            </div>
            <div class="layer-slider-group">
              <label class="layer-toggle-row">
                <span>Dust Extinction &amp; Scattering</span>
                <input type="checkbox" data-layer="dust" />
              </label>
              <div class="layer-select-row">
                <span>Dust Law</span>
                <select class="layer-select" data-layer-select="dustLaw" aria-label="Dust radiative transfer law">
                  ${dustLawOptionsHtml}
                </select>
              </div>
              <div class="dock-slider-row">
                <span>Opacity</span>
                <input type="range" class="studio-range" min="0.0" max="1.5" step="0.05" data-layer-slider="dustOpacity" />
                <span class="mono" data-layer-val="dustOpacity">0.72</span>
              </div>
            </div>
            <label class="layer-toggle-row">
              <span>Virial R₂₀₀c Shell</span>
              <input type="checkbox" data-layer="virialShell" />
            </label>
            <label class="layer-toggle-row">
              <span>3D Sightline Ray</span>
              <input type="checkbox" data-layer="sightline" />
            </label>
            <label class="layer-toggle-row">
              <span>Bounding Box</span>
              <input type="checkbox" data-layer="boundingBox" />
            </label>
          </div>
        </div>

        <!-- Popover: Exact tf.js 2D Transfer Function (256x64) + colormaps.js -->
        <div class="dock-popover dock-popover-wide" data-popover="transfer">
          <div class="popover-header">
            <span>Transfer Function (tf.js)</span>
            <span class="mono popover-sub">256×64 2D · |∇v| + Shade</span>
          </div>
          <div class="popover-section">
            <div class="field-group-label">Web Portal Modes</div>
            <div class="field-chip-grid">${presetChipsHtml}</div>
            <div class="tf-preset-note" data-slot="tf-preset-note" style="display:none;"></div>
          </div>
          <div class="tf-sliders">
            <div class="dock-slider-row">
              <span>Opacity / Gain</span>
              <input type="range" class="studio-range" min="0.2" max="4.0" step="0.05" data-tf-slider="densityGain" />
              <span class="mono" data-tf-val="densityGain">1.55</span>
            </div>
            <div class="dock-slider-row">
              <span>Floor Cut</span>
              <input type="range" class="studio-range" min="0.0" max="0.6" step="0.01" data-tf-slider="floor" />
              <span class="mono" data-tf-val="floor">0.04</span>
            </div>
            <div class="dock-slider-row">
              <span>Gamma</span>
              <input type="range" class="studio-range" min="0.4" max="2.5" step="0.05" data-tf-slider="gamma" />
              <span class="mono" data-tf-val="gamma">1.00</span>
            </div>
            <div class="dock-slider-row">
              <span>Headlight Shade</span>
              <input type="range" class="studio-range" min="0.0" max="1.0" step="0.05" data-tf-slider="shade" />
              <span class="mono" data-tf-val="shade">0.00</span>
            </div>
            <div class="dock-slider-row">
              <span>2D Grad |∇v|</span>
              <input type="range" class="studio-range" min="0.1" max="1.5" step="0.05" data-tf-slider="gmax" />
              <span class="mono" data-tf-val="gmax">0.50</span>
            </div>
          </div>
          <div class="popover-section">
            <div class="field-group-label">Colormaps (colormaps.js)</div>
            <div class="field-chip-grid">${colormapChipsHtml}</div>
          </div>
          <div class="layer-slider-group" style="margin-top:2px;">
            <label class="layer-toggle-row">
              <span>Z-Slice / Clipping Plane</span>
              <input type="checkbox" data-tf-check="sliceEnabled" />
            </label>
            <div class="dock-slider-row">
              <span>Z Position</span>
              <input type="range" class="studio-range" min="-0.5" max="0.5" step="0.01" data-tf-slider="slicePos" />
              <span class="mono" data-tf-val="slicePos">0.00</span>
            </div>
          </div>
        </div>

        <!-- Popover: Camera View Presets -->
        <div class="dock-popover dock-popover-compact" data-popover="camera">
          <div class="popover-header">
            <span>Camera Views</span>
          </div>
          <div class="camera-preset-grid">
            <button class="field-chip" data-cam-preset="iso">Iso</button>
            <button class="field-chip" data-cam-preset="face">Face</button>
            <button class="field-chip" data-cam-preset="edge">Edge</button>
            <button class="field-chip" data-cam-preset="top">Top</button>
          </div>
        </div>

        <!-- Single Compact Floating Bottom Control Dock -->
        <div class="viewport-dock" role="toolbar" aria-label="3D Viewport Controls">
          <button class="dock-btn" data-dock-toggle="field" title="Render Mode & Field / CLOUDY Emission Line">
            <span class="dock-dot"></span>
            <span data-slot="dock-field-label">3D · OVI</span>
          </button>
          <span class="dock-sep"></span>
          <button class="dock-btn" data-dock-toggle="layers" title="Gas, Lupton Stars, 5 Dust Laws, Virial R200c, Sightline">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path d="M12 2L2 7l10 5 10-5-10-5z"/>
              <path d="M2 12l10 5 10-5"/>
              <path d="M2 17l10 5 10-5"/>
            </svg>
            <span>Layers</span>
          </button>
          <button class="dock-btn" data-dock-toggle="transfer" title="tf.js 2D Transfer Functions (THOR, Nelson+16, Iso, Clouds 2D) & Colormaps">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path d="M4 20L10 12l4 4 6-12"/>
            </svg>
            <span>Transfer</span>
          </button>
          <button class="dock-btn" data-dock-toggle="camera" title="Camera View Presets (Iso, Face, Edge, Top)">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path d="M23 7l-7 5 7 5V7z"/>
              <rect x="1" y="5" width="15" height="14" rx="2"/>
            </svg>
            <span>View</span>
          </button>
          <span class="dock-sep"></span>
          <button class="dock-btn" data-action="toggle-handsfree" title="Hands-Free Head-Parallax & Hand-Gesture Tracking (H)">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M18 11V6a2 2 0 0 0-4 0v5"/>
              <path d="M14 10V4a2 2 0 0 0-4 0v6"/>
              <path d="M10 10.5V6a2 2 0 0 0-4 0v8"/>
              <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2a8 8 0 0 1-6.5-3.4L3 14.5a2 2 0 0 1 3-2.6L8 14"/>
            </svg>
            <span>Hands-Free</span>
          </button>
          <button class="dock-btn" data-action="toggle-orbit" title="Auto-Orbit (O)">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
              <path d="M21 3v6h-6"/>
            </svg>
            <span>Orbit</span>
          </button>
          <button class="dock-btn" data-action="recenter" title="Re-center 3D Camera & Zoom (R)">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <circle cx="12" cy="12" r="3"/>
              <path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>
            </svg>
            <span>Re-center</span>
          </button>
        </div>
      </div>
    `;

    this.canvasHost = this.el.querySelector('[data-slot="canvas-host"]')!;
    this.dockEl = this.el.querySelector('[data-slot="dock-wrap"]')!;
    this.dockFieldLabel = this.el.querySelector('[data-slot="dock-field-label"]')!;
    this.dockOrbitBtn = this.el.querySelector('[data-action="toggle-orbit"]')!;
    this.dockHandsFreeBtn = this.el.querySelector('[data-action="toggle-handsfree"]')!;
    this.tfPresetNoteEl = this.el.querySelector('[data-slot="tf-preset-note"]')!;
    this.scaleBarText = this.el.querySelector('[data-slot="scale-bar-text"]')!;
    this.colorbarGrad = this.el.querySelector('[data-slot="colorbar-grad"]')!;
    this.colorbarMin = this.el.querySelector('[data-slot="cb-min"]')!;
    this.colorbarMax = this.el.querySelector('[data-slot="cb-max"]')!;
    this.colorbarUnit = this.el.querySelector('[data-slot="cb-unit"]')!;
    this.colorbarMeta = this.el.querySelector('[data-slot="cb-meta"]')!;

    (['field', 'layers', 'transfer', 'camera'] as const).forEach((name) => {
      const pop = this.el.querySelector<HTMLElement>(`[data-popover="${name}"]`);
      if (pop) this.popovers.set(name, pop);
    });

    this.bindDockEvents();
  }

  private bindDockEvents(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-dock-toggle]').forEach((btn) => {
      const name = btn.dataset.dockToggle as Exclude<PopoverName, null>;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.togglePopover(name);
      });
    });

    this.dockHandsFreeBtn.addEventListener('click', () => {
      this.toggleHandsFree();
    });

    this.dockOrbitBtn.addEventListener('click', () => {
      store.patch({ autoOrbit: !store.get().autoOrbit });
    });

    this.el.querySelector('[data-action="recenter"]')?.addEventListener('click', () => {
      this.recenterCamera();
    });

    // Render mode buttons
    this.el.querySelectorAll<HTMLButtonElement>('[data-render]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.render as RenderMode;
        store.patch({ renderMode: mode });
      });
    });

    // Field chips
    this.el.querySelectorAll<HTMLButtonElement>('[data-field]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const field = btn.dataset.field as FieldId;
        const nextMode = store.get().renderMode === 'emission' ? 'volume' : store.get().renderMode;
        store.patch({ activeField: field, renderMode: nextMode });
        this.closePopovers();
      });
    });

    // CLOUDY emission chips
    this.el.querySelectorAll<HTMLButtonElement>('[data-emission-line]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.patch({
          renderMode: 'emission',
          activeEmissionLine: btn.dataset.emissionLine as EmissionLineId,
        });
        this.closePopovers();
      });
    });

    // Layer checkboxes
    this.el.querySelectorAll<HTMLInputElement>('[data-layer]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const key = chk.dataset.layer as 'gas' | 'stars' | 'dust' | 'virialShell' | 'sightline' | 'boundingBox';
        store.updateLayers({ [key]: chk.checked });
      });
    });

    // Layer sliders (Lupton mu0, starMix, dustOpacity)
    this.el.querySelectorAll<HTMLInputElement>('[data-layer-slider]').forEach((rng) => {
      rng.addEventListener('input', () => {
        const key = rng.dataset.layerSlider as 'starMu0' | 'starMix' | 'dustOpacity';
        store.updateLayers({ [key]: Number(rng.value) });
      });
    });

    // Dust Law selector
    this.el.querySelector<HTMLSelectElement>('[data-layer-select="dustLaw"]')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value as DustLawId;
      store.updateLayers({ dustLaw: val });
    });

    // Transfer presets (all 5 exact tf.js presets)
    this.el.querySelectorAll<HTMLButtonElement>('[data-tf-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.applyTransferPreset(btn.dataset.tfPreset as TransferPresetId);
      });
    });

    // Transfer sliders
    this.el.querySelectorAll<HTMLInputElement>('[data-tf-slider]').forEach((rng) => {
      rng.addEventListener('input', () => {
        const key = rng.dataset.tfSlider as 'densityGain' | 'floor' | 'gamma' | 'shade' | 'gmax' | 'slicePos';
        store.updateTransfer({ [key]: Number(rng.value) });
      });
    });

    // Transfer slice checkbox
    this.el.querySelector<HTMLInputElement>('[data-tf-check="sliceEnabled"]')?.addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      store.updateTransfer({ sliceEnabled: checked });
    });

    // Colormap chips
    this.el.querySelectorAll<HTMLButtonElement>('[data-colormap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.updateTransfer({ colormap: btn.dataset.colormap as ColormapId });
      });
    });

    // Camera presets
    this.el.querySelectorAll<HTMLButtonElement>('[data-cam-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setCameraPreset(btn.dataset.camPreset as CameraPresetId);
        this.closePopovers();
      });
    });

    // Close popovers on outside click
    window.addEventListener('click', (e) => {
      if (!this.dockEl.contains(e.target as Node)) {
        this.closePopovers();
      }
    });
  }

  private togglePopover(name: Exclude<PopoverName, null>): void {
    this.openPopover = this.openPopover === name ? null : name;
    for (const [k, el] of this.popovers) {
      el.classList.toggle('open', k === this.openPopover);
    }
    this.el.querySelectorAll<HTMLButtonElement>('[data-dock-toggle]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.dockToggle === this.openPopover);
    });
  }

  private closePopovers(): void {
    this.openPopover = null;
    for (const el of this.popovers.values()) {
      el.classList.remove('open');
    }
    this.el.querySelectorAll<HTMLButtonElement>('[data-dock-toggle]').forEach((btn) => {
      btn.classList.remove('active');
    });
  }

  private initThree(): void {
    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 40);
    this.camera.position.set(1.38, 0.92, 1.48);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    this.canvasHost.appendChild(canvas);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.enablePan = true;
    this.controls.screenSpacePanning = true;
    this.controls.panSpeed = 0.85;
    this.controls.minDistance = 0.42;
    this.controls.maxDistance = 6.0;
    this.controls.autoRotateSpeed = 1.15;

    this.controls.addEventListener('start', () => {
      this.isUserDragging = true;
      if (store.get().autoOrbit) {
        this.controls.autoRotate = false;
      }
    });
    this.controls.addEventListener('end', () => {
      this.isUserDragging = false;
      if (store.get().autoOrbit) {
        this.controls.autoRotate = true;
      }
    });
    this.controls.addEventListener('change', () => {
      this.updateScaleBar();
      this.requestRender();
    });

    // Hands-Free Head-Parallax + Hand-Gesture Tracking Controller
    this.handsFreeCtrl = new HandsFreeController({
      container: this.el,
      camera: this.camera,
      controls: this.controls,
      onStateChange: (active) => {
        store.patch({ handsFree: active });
        if (active && store.get().autoOrbit) {
          store.patch({ autoOrbit: false });
        }
      },
      onRequestRender: () => {
        this.updateScaleBar();
        this.requestRender();
      },
    });

    // Subtle bounding wireframe cube
    const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.12,
    });
    this.boxFrame = new THREE.LineSegments(edgesGeo, edgesMat);
    this.scene.add(this.boxFrame);

    // Virial R200c Reference Shell
    const virialGeo = new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(0.44, 2));
    const virialMat = new THREE.LineBasicMaterial({
      color: 0xd9a441,
      transparent: true,
      opacity: 0.16,
    });
    this.virialShell = new THREE.LineSegments(virialGeo, virialMat);
    this.scene.add(this.virialShell);

    const initLayers = store.get().layers;
    const initDust = DUST_LAW_MAP[initLayers.dustLaw] ?? DUST_LAWS[0];

    // Lupton asinh Stars shader material with Dust Law reddening
    this.starsMat = new THREE.ShaderMaterial({
      vertexShader: STAR_VERT_SHADER,
      fragmentShader: STAR_FRAG_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uStarMix: { value: initLayers.starMix },
        uStarMu0: { value: initLayers.starMu0 },
        uDustOn: { value: initLayers.dust ? 1.0 : 0.0 },
        uDustOpacity: { value: initLayers.dustOpacity },
        uDustVec: { value: new THREE.Vector3(...initDust.vec) },
        uDustScat: { value: initDust.scat },
      },
    });

    // Dust shader material with active Dust Law extinction/scattering
    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: DUST_VERT_SHADER,
      fragmentShader: DUST_FRAG_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uOpacity: { value: initLayers.dustOpacity },
        uLightTheme: { value: 0.0 },
        uDustVec: { value: new THREE.Vector3(...initDust.vec) },
        uDustScat: { value: initDust.scat },
      },
    });

    // Dummy 2^3 texture for unbound nested levels
    this.dummyVolTex = new THREE.Data3DTexture(new Float32Array(8), 2, 2, 2);
    this.dummyVolTex.format = THREE.RedFormat;
    this.dummyVolTex.type = THREE.FloatType;
    this.dummyVolTex.needsUpdate = true;

    // 256×1 RGBA8 Colormap LUT texture (colormaps.ts)
    this.lutTex = new THREE.DataTexture(new Uint8Array(256 * 4), 256, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.lutTex.minFilter = THREE.LinearFilter;
    this.lutTex.magFilter = THREE.LinearFilter;
    this.lutTex.needsUpdate = true;

    // 256×64 RGBA8 2D Transfer Function texture (tf.ts)
    this.tfTex = new THREE.DataTexture(
      new Uint8Array(TF_W * TF_H * 4),
      TF_W,
      TF_H,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    this.tfTex.minFilter = THREE.LinearFilter;
    this.tfTex.magFilter = THREE.LinearFilter;
    this.tfTex.needsUpdate = true;

    const tf = store.get().transfer;
    const fieldMeta = FIELD_MAP[store.get().activeField];
    this.volumeMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uVol0: { value: this.dummyVolTex },
        uVol1: { value: this.dummyVolTex },
        uVol2: { value: this.dummyVolTex },
        uVolHave: { value: new THREE.Vector3(0, 0, 0) },
        uHalf: { value: new THREE.Vector3(0.5, 0.125, 0.03125) },
        uN: { value: 64.0 },
        uLut: { value: this.lutTex },
        uTF: { value: this.tfTex },
        uTF2D: { value: tf.preset === 'clouds' ? 1 : 0 },
        uTFWin: { value: new THREE.Vector2(fieldMeta?.logMin ?? -6, fieldMeta?.logMax ?? 0) },
        uFieldRange: { value: new THREE.Vector2(fieldMeta?.logMin ?? -6, fieldMeta?.logMax ?? 0) },
        uShade: { value: tf.shade },
        uGradMax: { value: tf.gmax },
        uRenderMode: { value: 2 },
        uDensityGain: { value: tf.densityGain },
        uFloor: { value: tf.floor },
        uGamma: { value: tf.gamma },
        uSliceEnabled: { value: tf.sliceEnabled ? 1.0 : 0.0 },
        uSlicePos: { value: tf.slicePos },
        uLightTheme: { value: 0.0 },
        uPhysicalEmission: { value: 0.0 },
        uBoxWidthCm: { value: 320.0 * 3.08567758e21 },
        uRedshift: { value: 0.0 },
        uSbMin: { value: -21.5 },
        uSbMax: { value: -14.5 },
      },
    });
    this.volumeMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.volumeMat);
    this.scene.add(this.volumeMesh);

    // 3D Sightline Beam + Impact Parameter Vector
    this.sightlineGroup = new THREE.Group();
    const tubeGeo = new THREE.CylinderGeometry(0.0048, 0.0048, 1.38, 12);
    const tubeMat = new THREE.MeshBasicMaterial({
      color: 0xd9a441,
      transparent: true,
      opacity: 0.9,
    });
    this.rayTube = new THREE.Mesh(tubeGeo, tubeMat);
    this.sightlineGroup.add(this.rayTube);

    const dotGeo = new THREE.SphereGeometry(0.015, 14, 14);
    this.entryDot = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: 0xe4e4e7 }));
    this.exitDot = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: 0xd9a441 }));
    this.sightlineGroup.add(this.entryDot, this.exitDot);

    const impactGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.2, 0, 0),
    ]);
    this.impactLine = new THREE.Line(
      impactGeo,
      new THREE.LineDashedMaterial({
        color: 0xa1a1aa,
        dashSize: 0.03,
        gapSize: 0.02,
        transparent: true,
        opacity: 0.65,
      }),
    );
    this.impactLine.computeLineDistances();
    this.sightlineGroup.add(this.impactLine);
    this.scene.add(this.sightlineGroup);

    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(this.canvasHost);

    this.applyTheme(store.get().theme);
    this.applyLayerState(store.get());
    this.resize();
    this.startLoop();
  }

  private rebuildTransferTextures(state: StudioState): void {
    // 1. Update 256×1 colormap LUT from exact colormaps.ts
    const lutBytes = buildColormapLut(state.transfer.colormap, 256);
    (this.lutTex.image.data as Uint8Array).set(lutBytes);
    this.lutTex.needsUpdate = true;

    // 2. Build exact 256×64 2D Transfer Function texture from tf.ts
    const meta = FIELD_MAP[state.activeField];
    const vmin = meta?.logMin ?? -6.0;
    const vmax = meta?.logMax ?? 0.0;
    const tfState = buildTFPreset(state.transfer.preset, {
      field: state.activeField,
      vmin,
      vmax,
      volWin: [vmin, vmax],
    });
    tfState.shade = state.transfer.shade;
    tfState.gmax = state.transfer.gmax;

    const tfBytes = buildTF(tfState, lutBytes, tfState.win);
    (this.tfTex.image.data as Uint8Array).set(tfBytes);
    this.tfTex.needsUpdate = true;

    this.volumeMat.uniforms.uTF2D.value = tfState.twoD ? 1 : 0;
    this.volumeMat.uniforms.uTFWin.value.set(tfState.win[0], tfState.win[1]);
    this.volumeMat.uniforms.uFieldRange.value.set(vmin, vmax);
    this.volumeMat.uniforms.uShade.value = state.transfer.shade;
    this.volumeMat.uniforms.uGradMax.value = state.transfer.gmax;
    this.requestRender();
  }

  private rebuildAstrophysicalLayers(obj: CosmicObject): void {
    const key = `${obj.id}:${obj.scale}`;
    if (key === this.lastObjectKey) return;
    this.lastObjectKey = key;

    if (this.starsPoints) {
      this.scene.remove(this.starsPoints);
      this.starsPoints.geometry.dispose();
      this.starsPoints = null;
    }
    if (this.dustPoints) {
      this.scene.remove(this.dustPoints);
      this.dustPoints.geometry.dispose();
      this.dustPoints = null;
    }

    const rng = seededRng(hashString(obj.id));
    const isCluster = obj.scale === 'ICM';
    const isIgm = obj.scale === 'IGM';
    const isIsm = obj.scale === 'ISM';

    // 1. Catalog-scaled 3D Stars field with physical flux & dust column attributes for Lupton asinh stretch
    const starCount = isIgm ? 1000 : isCluster ? 1800 : 2400;
    const starPos = new Float32Array(starCount * 3);
    const starCol = new Float32Array(starCount * 3);
    const starSize = new Float32Array(starCount);
    const starFlux = new Float32Array(starCount);
    const starDust = new Float32Array(starCount);

    for (let i = 0; i < starCount; i++) {
      let x = 0;
      let y = 0;
      let z = 0;
      let tempClass = rng();
      let flux = 0.4 + Math.pow(rng(), 2.0) * 2.4;
      let dustCol = 0.05;

      if (isCluster) {
        const u = Math.pow(rng(), 1.8) * 0.34;
        const theta = rng() * Math.PI * 2;
        const phi = Math.acos(2 * rng() - 1);
        x = u * Math.sin(phi) * Math.cos(theta);
        y = u * Math.cos(phi) * 0.78;
        z = u * Math.sin(phi) * Math.sin(theta);
        tempClass *= 0.45;
        flux = (1.6 / (0.2 + u * 8.0)) * (0.5 + rng());
        dustCol = Math.exp(-u * 12.0) * 0.35;
      } else if (isIgm) {
        const t = rng() * Math.PI * 4;
        const arm = i % 3;
        const spread = 0.08 + rng() * 0.14;
        x = Math.cos(t + arm * 2.1) * 0.34 + (rng() - 0.5) * spread;
        y = Math.sin(t * 0.7 + arm) * 0.32 + (rng() - 0.5) * spread;
        z = Math.sin(t * 1.1 - arm * 1.5) * 0.34 + (rng() - 0.5) * spread;
        flux = 0.5 + rng() * 1.5;
        dustCol = 0.12;
      } else {
        const pop = rng();
        if (pop < 0.28) {
          const r = Math.pow(rng(), 1.9) * (isIsm ? 0.18 : 0.075);
          const theta = rng() * Math.PI * 2;
          const phi = Math.acos(2 * rng() - 1);
          x = r * Math.sin(phi) * Math.cos(theta);
          y = r * Math.cos(phi) * 0.65;
          z = r * Math.sin(phi) * Math.sin(theta);
          tempClass *= 0.42;
          flux = 1.8 + rng() * 2.5;
          dustCol = 0.45 * Math.exp(-Math.abs(y) * 28.0);
        } else if (pop < 0.86) {
          const r = 0.02 + Math.pow(rng(), 1.35) * (isIsm ? 0.42 : 0.21);
          const arm = (i % 2) * Math.PI;
          const spiralAngle = arm + r * 14.5 + (rng() - 0.5) * (0.65 + r * 1.6);
          const thickness = (0.012 + r * 0.045) * (rng() - 0.5);
          x = Math.cos(spiralAngle) * r;
          y = thickness;
          z = Math.sin(spiralAngle) * r;
          tempClass = 0.35 + rng() * 0.65;
          flux = (0.65 + rng() * 1.6) * Math.exp(-r * 3.2);
          dustCol = (0.55 + 0.45 * rng()) * Math.exp(-Math.abs(y) * 45.0) * Math.exp(-r * 4.0);
        } else {
          const r = 0.08 + Math.pow(rng(), 1.2) * 0.36;
          const theta = rng() * Math.PI * 2;
          const phi = Math.acos(2 * rng() - 1);
          x = r * Math.sin(phi) * Math.cos(theta);
          y = r * Math.cos(phi);
          z = r * Math.sin(phi) * Math.sin(theta);
          tempClass *= 0.55;
          flux = 0.15 + rng() * 0.45;
          dustCol = 0.04;
        }
      }

      starPos[i * 3] = x;
      starPos[i * 3 + 1] = y;
      starPos[i * 3 + 2] = z;

      if (tempClass < 0.38) {
        starCol[i * 3] = 1.0;
        starCol[i * 3 + 1] = 0.82;
        starCol[i * 3 + 2] = 0.58;
      } else if (tempClass < 0.78) {
        starCol[i * 3] = 0.98;
        starCol[i * 3 + 1] = 0.95;
        starCol[i * 3 + 2] = 0.88;
      } else {
        starCol[i * 3] = 0.78;
        starCol[i * 3 + 1] = 0.89;
        starCol[i * 3 + 2] = 1.0;
      }

      starSize[i] = 1.8 + Math.pow(rng(), 2.2) * 5.2;
      starFlux[i] = flux;
      starDust[i] = dustCol;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(starCol, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSize, 1));
    starGeo.setAttribute('aFlux', new THREE.BufferAttribute(starFlux, 1));
    starGeo.setAttribute('aDustColumn', new THREE.BufferAttribute(starDust, 1));
    this.starsPoints = new THREE.Points(starGeo, this.starsMat);
    this.starsPoints.visible = store.get().layers.stars;
    this.scene.add(this.starsPoints);

    // 2. 3D Filamentary Dust Lanes / Cold Disk Dust Extinction
    const dustCount = isIgm ? 180 : isCluster ? 260 : 720;
    const dustPos = new Float32Array(dustCount * 3);
    const dustSize = new Float32Array(dustCount);
    const dustDensity = new Float32Array(dustCount);

    for (let i = 0; i < dustCount; i++) {
      let x = 0;
      let y = 0;
      let z = 0;
      if (isCluster || isIgm) {
        const r = 0.03 + Math.pow(rng(), 1.5) * 0.24;
        const theta = rng() * Math.PI * 2;
        const phi = Math.acos(2 * rng() - 1);
        x = r * Math.sin(phi) * Math.cos(theta);
        y = r * Math.cos(phi) * 0.6;
        z = r * Math.sin(phi) * Math.sin(theta);
      } else {
        const r = 0.025 + Math.pow(rng(), 1.2) * (isIsm ? 0.38 : 0.19);
        const arm = (i % 2) * Math.PI + 0.24;
        const spiralAngle = arm + r * 14.5 + (rng() - 0.5) * 0.42;
        x = Math.cos(spiralAngle) * r;
        y = (rng() - 0.5) * (isIsm ? 0.045 : 0.016);
        z = Math.sin(spiralAngle) * r;
      }
      dustPos[i * 3] = x;
      dustPos[i * 3 + 1] = y;
      dustPos[i * 3 + 2] = z;
      dustSize[i] = 7.0 + rng() * 14.0;
      dustDensity[i] = 0.35 + rng() * 0.65;
    }

    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    dustGeo.setAttribute('aSize', new THREE.BufferAttribute(dustSize, 1));
    dustGeo.setAttribute('aDensity', new THREE.BufferAttribute(dustDensity, 1));
    this.dustPoints = new THREE.Points(dustGeo, this.dustMat);
    this.dustPoints.visible = store.get().layers.dust;
    this.scene.add(this.dustPoints);

    const rScale = isIgm ? 0.46 : isIsm ? 0.42 : 0.44;
    this.virialShell.scale.setScalar(rScale / 0.44);
    this.requestRender();
  }

  private applyLayerState(state: StudioState): void {
    const l = state.layers;
    const dustSpec = DUST_LAW_MAP[l.dustLaw] ?? DUST_LAWS[0];

    this.volumeMesh.visible = l.gas;
    if (this.starsPoints) this.starsPoints.visible = l.stars;
    if (this.dustPoints) this.dustPoints.visible = l.dust;
    this.virialShell.visible = l.virialShell;
    this.sightlineGroup.visible = l.sightline;
    this.boxFrame.visible = l.boundingBox;

    this.starsMat.uniforms.uStarMix.value = l.starMix;
    this.starsMat.uniforms.uStarMu0.value = l.starMu0;
    this.starsMat.uniforms.uDustOn.value = l.dust ? 1.0 : 0.0;
    this.starsMat.uniforms.uDustOpacity.value = l.dustOpacity;
    this.starsMat.uniforms.uDustVec.value.set(...dustSpec.vec);
    this.starsMat.uniforms.uDustScat.value = dustSpec.scat;

    this.dustMat.uniforms.uOpacity.value = l.dustOpacity;
    this.dustMat.uniforms.uDustVec.value.set(...dustSpec.vec);
    this.dustMat.uniforms.uDustScat.value = dustSpec.scat;
    this.requestRender();
  }

  private applyTransferUniforms(state: StudioState): void {
    const tf = state.transfer;
    this.volumeMat.uniforms.uDensityGain.value = tf.densityGain;
    this.volumeMat.uniforms.uFloor.value = tf.floor;
    this.volumeMat.uniforms.uGamma.value = tf.gamma;
    this.volumeMat.uniforms.uShade.value = tf.shade;
    this.volumeMat.uniforms.uGradMax.value = tf.gmax;
    this.volumeMat.uniforms.uSliceEnabled.value = tf.sliceEnabled ? 1.0 : 0.0;
    this.volumeMat.uniforms.uSlicePos.value = tf.slicePos;
    this.requestRender();
  }

  recenterCamera(): void {
    const obj = store.get().activeObject;
    this.controls.target.set(0, 0, 0);
    this.camera.position.set(1.38, 0.92, 1.48);
    this.controls.update();
    store.patch({
      zoomCenter: [0, 0, 0],
      zoomHalfExtent: obj.boxSize / 2,
      lodLevel: 3,
    });
    this.updateScaleBar();
    this.requestRender();
  }

  setCameraPreset(preset: CameraPresetId): void {
    this.controls.target.set(0, 0, 0);
    if (preset === 'face') {
      this.camera.position.set(0, 2.25, 0.01);
    } else if (preset === 'edge') {
      this.camera.position.set(0, 0.02, 2.25);
    } else if (preset === 'top') {
      this.camera.position.set(2.25, 0.02, 0.01);
    } else {
      this.camera.position.set(1.38, 0.92, 1.48);
    }
    this.controls.update();
    this.updateScaleBar();
    this.requestRender();
  }

  exportSnapshotPng(): void {
    this.renderer.render(this.scene, this.camera);
    const dataUrl = this.renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    const obj = store.get().activeObject;
    const safeName = obj.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    a.href = dataUrl;
    a.download = `cosmic-gas-studio_${safeName}.png`;
    a.click();
  }

  private bindInteractions(): void {
    const dom = this.renderer.domElement;
    let pointerDownPos = { x: 0, y: 0 };

    dom.addEventListener('pointerdown', (e) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    });

    dom.addEventListener('click', (e) => {
      const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (dist > 5) return;

      const hitPt = this.raycastVolumePoint(e);
      if (!hitPt) return;

      const r = Math.min(0.92, Math.hypot(hitPt.x, hitPt.y, hitPt.z) * 1.9);
      const az = ((Math.atan2(hitPt.z, hitPt.x) * 180) / Math.PI + 360) % 360;
      const inc = Math.max(
        8,
        Math.min(
          172,
          (Math.acos(Math.max(-1, Math.min(1, hitPt.y / Math.max(0.001, hitPt.length())))) * 180) /
            Math.PI,
        ),
      );

      store.updateRay({
        impactB: Number(r.toFixed(3)),
        azimuthDeg: Math.round(az),
        inclinationDeg: Math.round(inc),
      });
    });

    dom.addEventListener('dblclick', (e) => {
      const hitPt = this.raycastVolumePoint(e);
      if (!hitPt) return;

      const st = store.get();
      const newCenter: [number, number, number] = [
        st.zoomCenter[0] + hitPt.x * st.zoomHalfExtent * 1.6,
        st.zoomCenter[1] + hitPt.y * st.zoomHalfExtent * 1.6,
        st.zoomCenter[2] + hitPt.z * st.zoomHalfExtent * 1.6,
      ];
      const nextHalf = Math.max(st.activeObject.boxSize * 0.04, st.zoomHalfExtent * 0.52);
      const nextLod = Math.min(4, st.lodLevel + 1);

      store.patch({
        zoomCenter: newCenter,
        zoomHalfExtent: nextHalf,
        lodLevel: nextLod,
      });
    });
  }

  private raycastVolumePoint(e: MouseEvent): THREE.Vector3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const viewDir = new THREE.Vector3();
    this.camera.getWorldDirection(viewDir);
    const plane = new THREE.Plane(viewDir, 0);
    const target = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, target)) return null;
    if (Math.abs(target.x) > 0.55 || Math.abs(target.y) > 0.55 || Math.abs(target.z) > 0.55) {
      return null;
    }
    return target;
  }

  private updateSightlineGeometry(state: StudioState): void {
    const { impactB, azimuthDeg, inclinationDeg } = state.ray;
    const phi = (azimuthDeg * Math.PI) / 180;
    const theta = (inclinationDeg * Math.PI) / 180;

    const dir = new THREE.Vector3(
      Math.sin(theta) * Math.cos(phi),
      Math.cos(theta),
      Math.sin(theta) * Math.sin(phi),
    ).normalize();

    const refUp = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const perp = new THREE.Vector3().crossVectors(dir, refUp).normalize();
    const offset = perp.multiplyScalar(impactB * 0.46);

    const halfLen = 0.66;
    const pStart = offset.clone().addScaledVector(dir, -halfLen);
    const pEnd = offset.clone().addScaledVector(dir, halfLen);

    this.rayTube.position.copy(offset);
    this.rayTube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);

    this.entryDot.position.copy(pStart);
    this.exitDot.position.copy(pEnd);

    const posAttr = this.impactLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    posAttr.setXYZ(0, 0, 0, 0);
    posAttr.setXYZ(1, offset.x, offset.y, offset.z);
    posAttr.needsUpdate = true;
    this.impactLine.computeLineDistances();
  }

  private makeData3DTexture(cube: VolumeCube): THREE.Data3DTexture {
    const tex = new THREE.Data3DTexture(cube.data, cube.dim, cube.dim, cube.dim);
    tex.format = THREE.RedFormat;
    tex.type = THREE.FloatType;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    return tex;
  }

  private async loadVolume(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    const st = store.get();
    try {
      const ml = await fetchMultiLevelVolume({
        engineMode: st.engineMode,
        object: st.activeObject,
        field: st.activeField,
        renderMode: st.renderMode,
        emissionLine: st.activeEmissionLine,
        center: st.zoomCenter,
        halfExtent: st.zoomHalfExtent,
        lodLevel: st.lodLevel,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      this.applyMultiLevelVolume(ml);
      store.updateTelemetry({
        voxelizeLatencyMs: ml.totalLatencyMs,
      });
    } catch {
      // aborted
    }
  }

  private applyMultiLevelVolume(ml: MultiLevelVolume): void {
    this.volTex0?.dispose();
    this.volTex1?.dispose();
    this.volTex2?.dispose();

    this.volTex0 = this.makeData3DTexture(ml.l0);
    this.volTex1 = ml.l1 ? this.makeData3DTexture(ml.l1) : null;
    this.volTex2 = ml.l2 ? this.makeData3DTexture(ml.l2) : null;

    this.volumeMat.uniforms.uVol0.value = this.volTex0;
    this.volumeMat.uniforms.uVol1.value = this.volTex1 ?? this.dummyVolTex;
    this.volumeMat.uniforms.uVol2.value = this.volTex2 ?? this.dummyVolTex;
    this.volumeMat.uniforms.uVolHave.value.set(1, this.volTex1 ? 1 : 0, this.volTex2 ? 1 : 0);
    this.volumeMat.uniforms.uN.value = ml.l0.dim;

    const st = store.get();
    const cube = ml.l0;
    const cmPerUnit =
      cube.unit === 'Mpc'
        ? 3.08567758e24
        : cube.unit === 'pc'
          ? 3.08567758e18
          : cube.unit === 'AU'
            ? 1.495978707e13
            : 3.08567758e21;
    this.volumeMat.uniforms.uPhysicalEmission.value = cube.isPhysicalEmission ? 1.0 : 0.0;
    this.volumeMat.uniforms.uBoxWidthCm.value = cube.halfExtent * 2.0 * cmPerUnit;
    this.volumeMat.uniforms.uRedshift.value = st.activeObject.redshift ?? 0.0;
    this.volumeMat.uniforms.uSbMin.value = cube.sbMin ?? -21.5;
    this.volumeMat.uniforms.uSbMax.value = cube.sbMax ?? -14.5;

    const levelsLabel = this.volTex2 ? 'L0–L2' : this.volTex1 ? 'L0–L1' : 'L0';
    const provenance = st.renderMode === 'emission' ? 'CLOUDY c17.03 · ' : '';
    this.colorbarMeta.textContent = `${provenance}${levelsLabel} · ${cube.dim}³ · ${ml.totalLatencyMs.toFixed(1)} ms`;

    this.updateScaleBar();
    this.requestRender();
  }

  private syncHud(state: StudioState): void {
    const isEmission = state.renderMode === 'emission';
    const fieldsPanel = this.el.querySelector<HTMLElement>('[data-slot="fields-panel"]');
    const emissionPanel = this.el.querySelector<HTMLElement>('[data-slot="emission-panel"]');
    if (fieldsPanel) fieldsPanel.style.display = isEmission ? 'none' : '';
    if (emissionPanel) emissionPanel.style.display = isEmission ? '' : 'none';

    const modeShort =
      state.renderMode === 'absorption'
        ? 'Col N'
        : state.renderMode === 'emission'
          ? 'SB'
          : state.renderMode === 'slice'
            ? 'Slice'
            : '3D';

    if (isEmission) {
      const line = EMISSION_LINE_MAP[state.activeEmissionLine];
      this.dockFieldLabel.textContent = `${modeShort} · ${line?.short ?? state.activeEmissionLine}`;
      this.colorbarMin.textContent = (line?.sb_min ?? -22).toFixed(1);
      this.colorbarMax.textContent = (line?.sb_max ?? -15).toFixed(1);
      this.colorbarUnit.textContent = 'log₁₀ SB';
    } else {
      const meta = FIELD_MAP[state.activeField];
      this.dockFieldLabel.textContent = `${modeShort} · ${meta?.shortLabel ?? state.activeField}`;
      this.colorbarMin.textContent = (meta?.logMin ?? -6).toFixed(1);
      this.colorbarMax.textContent = (meta?.logMax ?? 0).toFixed(1);
      this.colorbarUnit.textContent = `log ${meta?.unit ?? ''}`;
    }

    this.colorbarGrad.style.background =
      COLORMAP_GRADIENTS[state.transfer.colormap] ?? COLORMAP_GRADIENTS.inferno;

    // Active render mode / field / emission / preset / colormap chips
    this.el.querySelectorAll<HTMLButtonElement>('[data-render]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.render === state.renderMode);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-field]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.field === state.activeField);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-emission-line]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.emissionLine === state.activeEmissionLine);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-tf-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tfPreset === state.transfer.preset);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-colormap]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.colormap === state.transfer.colormap);
    });

    // TF preset note (THOR, Nelson+16, Clouds 2D, Iso)
    const note = tfPresetNote(state.transfer.preset);
    if (note) {
      this.tfPresetNoteEl.textContent = note;
      this.tfPresetNoteEl.style.display = '';
    } else {
      this.tfPresetNoteEl.style.display = 'none';
    }

    // Layers checkboxes, sliders & dust law select
    const l = state.layers;
    (['gas', 'stars', 'dust', 'virialShell', 'sightline', 'boundingBox'] as const).forEach((k) => {
      const chk = this.el.querySelector<HTMLInputElement>(`[data-layer="${k}"]`);
      if (chk) chk.checked = l[k];
    });
    const muInput = this.el.querySelector<HTMLInputElement>('[data-layer-slider="starMu0"]');
    if (muInput) muInput.value = String(l.starMu0);
    const muVal = this.el.querySelector('[data-layer-val="starMu0"]');
    if (muVal) muVal.textContent = l.starMu0.toFixed(1);

    const smInput = this.el.querySelector<HTMLInputElement>('[data-layer-slider="starMix"]');
    if (smInput) smInput.value = String(l.starMix);
    const smVal = this.el.querySelector('[data-layer-val="starMix"]');
    if (smVal) smVal.textContent = l.starMix.toFixed(2);

    const dlSelect = this.el.querySelector<HTMLSelectElement>('[data-layer-select="dustLaw"]');
    if (dlSelect) dlSelect.value = l.dustLaw;

    const doInput = this.el.querySelector<HTMLInputElement>('[data-layer-slider="dustOpacity"]');
    if (doInput) doInput.value = String(l.dustOpacity);
    const doVal = this.el.querySelector('[data-layer-val="dustOpacity"]');
    if (doVal) doVal.textContent = l.dustOpacity.toFixed(2);

    // Transfer sliders
    const tf = state.transfer;
    const setTf = (k: 'densityGain' | 'floor' | 'gamma' | 'shade' | 'gmax' | 'slicePos') => {
      const inp = this.el.querySelector<HTMLInputElement>(`[data-tf-slider="${k}"]`);
      if (inp) inp.value = String(tf[k]);
      const val = this.el.querySelector(`[data-tf-val="${k}"]`);
      if (val) val.textContent = tf[k].toFixed(2);
    };
    setTf('densityGain');
    setTf('floor');
    setTf('gamma');
    setTf('shade');
    setTf('gmax');
    setTf('slicePos');
    const sliceChk = this.el.querySelector<HTMLInputElement>('[data-tf-check="sliceEnabled"]');
    if (sliceChk) sliceChk.checked = tf.sliceEnabled;

    // Dock action buttons
    this.dockOrbitBtn.classList.toggle('active', state.autoOrbit);
    this.dockHandsFreeBtn.classList.toggle('active', state.handsFree);
    this.dockHandsFreeBtn.setAttribute('aria-pressed', String(state.handsFree));

    this.updateScaleBar();
    this.requestRender();
  }

  private updateScaleBar(): void {
    const st = store.get();
    const dist = this.camera ? this.camera.position.length() : 2.1;
    const boxWidthPhys = st.zoomHalfExtent * 2;
    const barPhys = (boxWidthPhys * 0.28 * dist) / 2.15;
    const formatted =
      barPhys >= 100
        ? `${Math.round(barPhys)} ${st.activeObject.unit}`
        : barPhys >= 10
          ? `${barPhys.toFixed(1)} ${st.activeObject.unit}`
          : `${barPhys.toFixed(2)} ${st.activeObject.unit}`;
    this.scaleBarText.textContent = formatted;
  }

  private applyTheme(theme: StudioState['theme']): void {
    const isLight = theme === 'light';
    this.scene.background = new THREE.Color(isLight ? 0xefefec : 0x080809);
    (this.boxFrame.material as THREE.LineBasicMaterial).color.setHex(isLight ? 0x18181b : 0xffffff);
    (this.boxFrame.material as THREE.LineBasicMaterial).opacity = isLight ? 0.16 : 0.11;
    (this.virialShell.material as THREE.LineBasicMaterial).color.setHex(isLight ? 0xb88420 : 0xd9a441);
    (this.virialShell.material as THREE.LineBasicMaterial).opacity = isLight ? 0.22 : 0.16;
    this.volumeMat.uniforms.uLightTheme.value = isLight ? 1.0 : 0.0;
    this.dustMat.uniforms.uLightTheme.value = isLight ? 1.0 : 0.0;
    this.requestRender();
  }

  resize(): void {
    const w = this.canvasHost.clientWidth;
    const h = this.canvasHost.clientHeight;
    if (w <= 0 || h <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.starsMat.uniforms.uPixelRatio.value = dpr;
    this.dustMat.uniforms.uPixelRatio.value = dpr;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, true);
    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    this.requestRender();
  }

  private requestRender(): void {
    if (!this.reducedMotion || this.renderPending || !this.renderer) return;
    this.renderPending = true;
    requestAnimationFrame(() => {
      this.renderPending = false;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  private startLoop(): void {
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (this.reducedMotion) {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      return;
    }

    const tick = () => {
      this.animId = requestAnimationFrame(tick);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }

  dispose(): void {
    cancelAnimationFrame(this.animId);
    this.handsFreeCtrl.dispose();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.volTex0?.dispose();
    this.volTex1?.dispose();
    this.volTex2?.dispose();
    this.dummyVolTex.dispose();
    this.lutTex.dispose();
    this.tfTex.dispose();
    if (this.starsPoints) this.starsPoints.geometry.dispose();
    if (this.dustPoints) this.dustPoints.geometry.dispose();
    this.renderer.dispose();
  }
}
