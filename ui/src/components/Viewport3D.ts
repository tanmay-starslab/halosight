import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { fetchVolumeCube } from '../api/client';
import {
  COLORMAP_GRADIENTS,
  COLORMAP_INDEX,
  COLORMAP_OPTIONS,
  EMISSION_LINE_MAP,
  EMISSION_LINES_12,
  FIELD_MAP,
  FIELDS,
  TRANSFER_PRESETS,
} from '../data/catalog';
import { store } from '../state/store';
import type {
  CameraPresetId,
  ColormapId,
  CosmicObject,
  EmissionBand,
  EmissionLineId,
  FieldGroup,
  FieldId,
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

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;
precision highp sampler3D;

uniform sampler3D uVolume;
uniform int uRenderMode;       // 0 = Column Density (N), 1 = Emission (SB), 2 = 3D Volume, 3 = 2D Slice
uniform int uColormap;         // 0=inferno, 1=viridis, 2=plasma, 3=magma, 4=cividis, 5=grayscale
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

vec2 intersectBox(vec3 ro, vec3 rd) {
  vec3 boxMin = vec3(-0.5);
  vec3 boxMax = vec3(0.5);
  vec3 invRd = 1.0 / rd;
  vec3 t0 = (boxMin - ro) * invRd;
  vec3 t1 = (boxMax - ro) * invRd;
  vec3 tmin = min(t0, t1);
  vec3 tmax = max(t0, t1);
  float tNear = max(max(tmin.x, tmin.y), tmin.z);
  float tFar = min(min(tmax.x, tmax.y), tmax.z);
  return vec2(max(tNear, 0.0), tFar);
}

vec3 sampleColormap(float t, int cmap) {
  t = clamp(t, 0.0, 1.0);
  if (cmap == 1) {
    // Viridis
    vec3 c0 = vec3(0.11, 0.05, 0.24);
    vec3 c1 = vec3(0.15, 0.38, 0.56);
    vec3 c2 = vec3(0.14, 0.68, 0.52);
    vec3 c3 = vec3(0.95, 0.90, 0.22);
    return t < 0.33 ? mix(c0, c1, t / 0.33) : t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34);
  } else if (cmap == 2) {
    // Plasma
    vec3 c0 = vec3(0.06, 0.03, 0.36);
    vec3 c1 = vec3(0.55, 0.12, 0.62);
    vec3 c2 = vec3(0.92, 0.42, 0.28);
    vec3 c3 = vec3(0.98, 0.92, 0.28);
    return t < 0.33 ? mix(c0, c1, t / 0.33) : t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34);
  } else if (cmap == 3) {
    // Magma
    vec3 c0 = vec3(0.03, 0.02, 0.10);
    vec3 c1 = vec3(0.42, 0.10, 0.45);
    vec3 c2 = vec3(0.88, 0.33, 0.38);
    vec3 c3 = vec3(0.99, 0.91, 0.72);
    return t < 0.33 ? mix(c0, c1, t / 0.33) : t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34);
  } else if (cmap == 4) {
    // Cividis
    vec3 c0 = vec3(0.00, 0.13, 0.30);
    vec3 c1 = vec3(0.26, 0.30, 0.42);
    vec3 c2 = vec3(0.55, 0.54, 0.47);
    vec3 c3 = vec3(0.99, 0.92, 0.27);
    return t < 0.33 ? mix(c0, c1, t / 0.33) : t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34);
  } else if (cmap == 5) {
    // Grayscale
    float g = mix(0.06, 0.96, t);
    return vec3(g);
  }
  // Inferno (default)
  vec3 c0 = vec3(0.05, 0.03, 0.14);
  vec3 c1 = vec3(0.45, 0.11, 0.44);
  vec3 c2 = vec3(0.89, 0.35, 0.18);
  vec3 c3 = vec3(0.99, 0.87, 0.26);
  return t < 0.33 ? mix(c0, c1, t / 0.33) : t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34);
}

void main() {
  vec3 rd = normalize(vLocalPos - vRayOrigin);
  vec2 hit = intersectBox(vRayOrigin, rd);
  if (hit.x >= hit.y) discard;

  // Mode 3: 2D Slice Plane at z = uSlicePos
  if (uRenderMode == 3) {
    if (abs(rd.z) < 1e-4) discard;
    float tSlice = (uSlicePos - vRayOrigin.z) / rd.z;
    if (tSlice < hit.x || tSlice > hit.y) discard;
    vec3 pos = vRayOrigin + rd * tSlice;
    vec3 uvw = pos + 0.5;
    float raw = texture(uVolume, uvw).r;
    float shaped = clamp((raw - uFloor) / max(0.05, 1.0 - uFloor), 0.0, 1.0);
    shaped = pow(shaped, uGamma);
    vec3 col = sampleColormap(shaped, uColormap);
    float a = smoothstep(0.01, 0.14, shaped) * clamp(0.85 * uDensityGain, 0.35, 0.98);
    if (a < 0.02) discard;
    fragColor = vec4(col, a);
    return;
  }

  const int STEPS = 96;
  float dt = (hit.y - hit.x) / float(STEPS);
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float t = hit.x + dt * jitter;

  vec3 accumColor = vec3(0.0);
  float accumAlpha = 0.0;
  float columnIntegral = 0.0;
  float emissionIntegral = 0.0;

  for (int i = 0; i < STEPS; i++) {
    vec3 pos = vRayOrigin + rd * t;
    if (uSliceEnabled > 0.5 && pos.z > uSlicePos) {
      t += dt;
      continue;
    }
    vec3 uvw = pos + 0.5;
    float raw = texture(uVolume, uvw).r;

    if (uRenderMode == 0) {
      float shaped = clamp((raw - uFloor) / max(0.05, 1.0 - uFloor), 0.0, 1.0);
      columnIntegral += shaped * dt * 2.2 * uDensityGain;
    } else if (uRenderMode == 1) {
      if (uPhysicalEmission > 0.5) {
        emissionIntegral += raw * (dt * uBoxWidthCm);
      } else {
        float shaped = clamp((raw - uFloor) / max(0.05, 1.0 - uFloor), 0.0, 1.0);
        emissionIntegral += (shaped * shaped) * dt * 4.4 * uDensityGain;
      }
    } else {
      float shaped = clamp((raw - uFloor) / max(0.05, 1.0 - uFloor), 0.0, 1.0);
      if (shaped > 0.002) {
        float val = pow(shaped, uGamma);
        float density = pow(val, 1.3) * uDensityGain;
        float alpha = 1.0 - exp(-density * dt * 4.6);
        vec3 col = sampleColormap(pow(val, 0.85), uColormap);
        accumColor += (1.0 - accumAlpha) * col * alpha * 1.32;
        accumAlpha += (1.0 - accumAlpha) * alpha;
        if (accumAlpha > 0.97) break;
      }
    }
    t += dt;
  }

  if (uRenderMode == 0) {
    float normN = clamp(pow(columnIntegral, 0.72 * uGamma), 0.0, 1.0);
    vec3 col = sampleColormap(normN, uColormap);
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
    vec3 col = sampleColormap(normSB, uColormap) * (1.0 + 0.32 * normSB);
    float a = smoothstep(0.02, 0.22, normSB) * 0.96;
    fragColor = vec4(col, a);
  } else {
    float boost = mix(1.0, 0.92, uLightTheme);
    fragColor = vec4(accumColor * boost, clamp(accumAlpha, 0.0, 1.0));
  }

  if (fragColor.a < 0.008) discard;
}
`;

const STAR_VERT_SHADER = /* glsl */ `
attribute float aSize;
attribute vec3 aColor;
uniform float uPixelRatio;
uniform float uBrightness;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vColor = aColor;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  float dist = max(0.5, -mvPos.z);
  gl_PointSize = clamp(aSize * uPixelRatio * (2.2 / dist), 1.5, 22.0);
  vAlpha = clamp(uBrightness, 0.05, 2.5);
  gl_Position = projectionMatrix * mvPos;
}
`;

const STAR_FRAG_SHADER = /* glsl */ `
precision highp float;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float core = exp(-r2 * 28.0);
  float halo = exp(-r2 * 8.5) * 0.42;
  float intensity = (core + halo) * vAlpha;
  gl_FragColor = vec4(vColor * intensity, clamp(intensity, 0.0, 1.0));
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
varying float vAlpha;

void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float cloud = exp(-r2 * 10.0);
  vec3 dustCol = mix(vec3(0.05, 0.035, 0.025), vec3(0.20, 0.16, 0.13), uLightTheme);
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
  private resizeObserver: ResizeObserver | null = null;

  private volumeMesh!: THREE.Mesh;
  private volumeMat!: THREE.ShaderMaterial;
  private volumeTex: THREE.Data3DTexture | null = null;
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
      }
      if (changed.has('transfer')) {
        this.applyTransferUniforms(state);
      }
      if (changed.has('layers')) {
        this.applyLayerState(state);
      }
      if (changed.has('autoOrbit')) {
        this.controls.autoRotate = state.autoOrbit && !this.isUserDragging;
        this.requestRender();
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
          `<button class="field-chip" data-tf-preset="${id}">${TRANSFER_PRESETS[id].label}</button>`,
      )
      .join('');

    const colormapChipsHtml = COLORMAP_OPTIONS.map(
      (c) =>
        `<button class="field-chip cmap-chip" data-colormap="${c.id}"><span class="cmap-dot" style="background:${c.gradient};"></span>${c.label}</button>`,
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
          <div class="colorbar-provenance mono" data-slot="cb-meta">L3 · 64³</div>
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

        <!-- Popover: 3D Layers (Gas, Stars, Dust, R200c, Sightline, Box) -->
        <div class="dock-popover" data-popover="layers">
          <div class="popover-header">
            <span>3D Layers</span>
            <span class="mono popover-sub">Web-Parity Scene</span>
          </div>
          <div class="layer-list">
            <label class="layer-toggle-row">
              <span>Gas Volume</span>
              <input type="checkbox" data-layer="gas" />
            </label>
            <div class="layer-slider-group">
              <label class="layer-toggle-row">
                <span>Stars / Stellar Light</span>
                <input type="checkbox" data-layer="stars" />
              </label>
              <div class="dock-slider-row">
                <span>Brightness</span>
                <input type="range" class="studio-range" min="0.1" max="2.5" step="0.05" data-layer-slider="starsBrightness" />
                <span class="mono" data-layer-val="starsBrightness">1.0</span>
              </div>
            </div>
            <div class="layer-slider-group">
              <label class="layer-toggle-row">
                <span>Dust Lanes / Extinction</span>
                <input type="checkbox" data-layer="dust" />
              </label>
              <div class="dock-slider-row">
                <span>Opacity</span>
                <input type="range" class="studio-range" min="0.1" max="1.5" step="0.05" data-layer-slider="dustOpacity" />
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

        <!-- Popover: Transfer Function -->
        <div class="dock-popover dock-popover-wide" data-popover="transfer">
          <div class="popover-header">
            <span>Transfer Function</span>
            <span class="mono popover-sub">Ray-Marching Shader</span>
          </div>
          <div class="popover-section">
            <div class="field-group-label">Presets</div>
            <div class="field-chip-grid">${presetChipsHtml}</div>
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
              <span>Gamma / Contrast</span>
              <input type="range" class="studio-range" min="0.4" max="2.5" step="0.05" data-tf-slider="gamma" />
              <span class="mono" data-tf-val="gamma">1.00</span>
            </div>
          </div>
          <div class="popover-section">
            <div class="field-group-label">Colormap</div>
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
          <button class="dock-btn" data-dock-toggle="layers" title="Toggle Gas, Stars, Dust, Virial R200c Shell, Sightline">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path d="M12 2L2 7l10 5 10-5-10-5z"/>
              <path d="M2 12l10 5 10-5"/>
              <path d="M2 17l10 5 10-5"/>
            </svg>
            <span>Layers</span>
          </button>
          <button class="dock-btn" data-dock-toggle="transfer" title="Transfer Function, Colormap & Z-Slice">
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
          <button class="dock-btn" data-action="toggle-orbit" title="Hands-Free Auto-Orbit (O)">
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

    this.el.querySelector('[data-action="toggle-orbit"]')?.addEventListener('click', () => {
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
        const key = chk.dataset.layer as keyof StudioState['layers'];
        store.updateLayers({ [key]: chk.checked });
      });
    });

    // Layer sliders
    this.el.querySelectorAll<HTMLInputElement>('[data-layer-slider]').forEach((rng) => {
      rng.addEventListener('input', () => {
        const key = rng.dataset.layerSlider as 'starsBrightness' | 'dustOpacity';
        store.updateLayers({ [key]: Number(rng.value) });
      });
    });

    // Transfer presets
    this.el.querySelectorAll<HTMLButtonElement>('[data-tf-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.applyTransferPreset(btn.dataset.tfPreset as TransferPresetId);
      });
    });

    // Transfer sliders
    this.el.querySelectorAll<HTMLInputElement>('[data-tf-slider]').forEach((rng) => {
      rng.addEventListener('input', () => {
        const key = rng.dataset.tfSlider as 'densityGain' | 'floor' | 'gamma' | 'slicePos';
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
    this.controls.minDistance = 0.58;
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

    // Subtle bounding wireframe cube
    const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.12,
    });
    this.boxFrame = new THREE.LineSegments(edgesGeo, edgesMat);
    this.scene.add(this.boxFrame);

    // Virial R200c Reference Shell (crisp subtle geodesic sphere at r = 0.44)
    const virialGeo = new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(0.44, 2));
    const virialMat = new THREE.LineBasicMaterial({
      color: 0xd9a441,
      transparent: true,
      opacity: 0.16,
    });
    this.virialShell = new THREE.LineSegments(virialGeo, virialMat);
    this.scene.add(this.virialShell);

    // Stars shader material
    this.starsMat = new THREE.ShaderMaterial({
      vertexShader: STAR_VERT_SHADER,
      fragmentShader: STAR_FRAG_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uBrightness: { value: store.get().layers.starsBrightness },
      },
    });

    // Dust shader material
    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: DUST_VERT_SHADER,
      fragmentShader: DUST_FRAG_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uOpacity: { value: store.get().layers.dustOpacity },
        uLightTheme: { value: 0.0 },
      },
    });

    // 3D Volume Cube Mesh
    const dummyData = new Float32Array(8);
    const dummyTex = new THREE.Data3DTexture(dummyData, 2, 2, 2);
    dummyTex.format = THREE.RedFormat;
    dummyTex.type = THREE.FloatType;
    dummyTex.needsUpdate = true;

    const tf = store.get().transfer;
    this.volumeMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uVolume: { value: dummyTex },
        uRenderMode: { value: 2 },
        uColormap: { value: COLORMAP_INDEX[tf.colormap] ?? 0 },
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

    // 3D Sightline Beam + Impact Parameter Vector (restrained warm gold / neutral)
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

    // Dedicated ResizeObserver on canvasHost for 2x Retina M3 MacBook centering
    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(this.canvasHost);

    this.applyTheme(store.get().theme);
    this.applyLayerState(store.get());
    this.resize();
    this.startLoop();
  }

  private rebuildAstrophysicalLayers(obj: CosmicObject): void {
    const key = `${obj.id}:${obj.scale}`;
    if (key === this.lastObjectKey) return;
    this.lastObjectKey = key;

    // Dispose previous star & dust geometries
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

    // 1. Procedural / catalog-scaled 3D Stars field
    const starCount = isIgm ? 900 : isCluster ? 1600 : 2000;
    const starPos = new Float32Array(starCount * 3);
    const starCol = new Float32Array(starCount * 3);
    const starSize = new Float32Array(starCount);

    for (let i = 0; i < starCount; i++) {
      let x = 0;
      let y = 0;
      let z = 0;
      let tempClass = rng(); // 0=K warm, 0.5=G solar, 1=B blue-white

      if (isCluster) {
        // Elliptical BCG core + intracluster light + satellite galaxies
        const u = Math.pow(rng(), 1.8) * 0.34;
        const theta = rng() * Math.PI * 2;
        const phi = Math.acos(2 * rng() - 1);
        x = u * Math.sin(phi) * Math.cos(theta);
        y = u * Math.cos(phi) * 0.78;
        z = u * Math.sin(phi) * Math.sin(theta);
        tempClass *= 0.45; // older K/G BCG population
      } else if (isIgm) {
        // Galaxy nodes distributed along cosmic web filaments
        const t = rng() * Math.PI * 4;
        const arm = i % 3;
        const spread = 0.08 + rng() * 0.14;
        x = Math.cos(t + arm * 2.1) * 0.34 + (rng() - 0.5) * spread;
        y = Math.sin(t * 0.7 + arm) * 0.32 + (rng() - 0.5) * spread;
        z = Math.sin(t * 1.1 - arm * 1.5) * 0.34 + (rng() - 0.5) * spread;
      } else {
        // CGM / ISM: Stellar bulge (28%) + logarithmic spiral disk (58%) + halo stars (14%)
        const pop = rng();
        if (pop < 0.28) {
          const r = Math.pow(rng(), 1.9) * (isIsm ? 0.18 : 0.075);
          const theta = rng() * Math.PI * 2;
          const phi = Math.acos(2 * rng() - 1);
          x = r * Math.sin(phi) * Math.cos(theta);
          y = r * Math.cos(phi) * 0.65;
          z = r * Math.sin(phi) * Math.sin(theta);
          tempClass *= 0.42; // warm K/G bulge
        } else if (pop < 0.86) {
          const r = 0.02 + Math.pow(rng(), 1.35) * (isIsm ? 0.42 : 0.21);
          const arm = (i % 2) * Math.PI;
          const spiralAngle = arm + r * 14.5 + (rng() - 0.5) * (0.65 + r * 1.6);
          const thickness = (0.012 + r * 0.045) * (rng() - 0.5);
          x = Math.cos(spiralAngle) * r;
          y = thickness;
          z = Math.sin(spiralAngle) * r;
          tempClass = 0.35 + rng() * 0.65; // younger disk stars
        } else {
          const r = 0.08 + Math.pow(rng(), 1.2) * 0.36;
          const theta = rng() * Math.PI * 2;
          const phi = Math.acos(2 * rng() - 1);
          x = r * Math.sin(phi) * Math.cos(theta);
          y = r * Math.cos(phi);
          z = r * Math.sin(phi) * Math.sin(theta);
          tempClass *= 0.55;
        }
      }

      starPos[i * 3] = x;
      starPos[i * 3 + 1] = y;
      starPos[i * 3 + 2] = z;

      // Realistic K (warm amber), G (soft ivory), B (cool white) star colors
      if (tempClass < 0.38) {
        starCol[i * 3] = 1.0;
        starCol[i * 3 + 1] = 0.82;
        starCol[i * 3 + 2] = 0.58;
      } else if (tempClass < 0.78) {
        starCol[i * 3] = 0.98;
        starCol[i * 3 + 1] = 0.95;
        starCol[i * 3 + 2] = 0.88;
      } else {
        starCol[i * 3] = 0.84;
        starCol[i * 3 + 1] = 0.91;
        starCol[i * 3 + 2] = 1.0;
      }

      starSize[i] = 1.8 + Math.pow(rng(), 2.2) * 5.2;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(starCol, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSize, 1));
    this.starsPoints = new THREE.Points(starGeo, this.starsMat);
    this.starsPoints.visible = store.get().layers.stars;
    this.scene.add(this.starsPoints);

    // 2. 3D Filamentary Dust Lanes / Cold Disk Dust Extinction
    const dustCount = isIgm ? 180 : isCluster ? 260 : 650;
    const dustPos = new Float32Array(dustCount * 3);
    const dustSize = new Float32Array(dustCount);
    const dustDensity = new Float32Array(dustCount);

    for (let i = 0; i < dustCount; i++) {
      let x = 0;
      let y = 0;
      let z = 0;
      if (isCluster || isIgm) {
        // Cold filamentary dust knots near core / filaments
        const r = 0.03 + Math.pow(rng(), 1.5) * 0.24;
        const theta = rng() * Math.PI * 2;
        const phi = Math.acos(2 * rng() - 1);
        x = r * Math.sin(phi) * Math.cos(theta);
        y = r * Math.cos(phi) * 0.6;
        z = r * Math.sin(phi) * Math.sin(theta);
      } else {
        // Midplane dark spiral dust lanes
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

    // Scale Virial R200c shell slightly by object properties
    const rScale = isIgm ? 0.46 : isIsm ? 0.42 : 0.44;
    this.virialShell.scale.setScalar(rScale / 0.44);
    this.requestRender();
  }

  private applyLayerState(state: StudioState): void {
    const l = state.layers;
    this.volumeMesh.visible = l.gas;
    if (this.starsPoints) this.starsPoints.visible = l.stars;
    if (this.dustPoints) this.dustPoints.visible = l.dust;
    this.virialShell.visible = l.virialShell;
    this.sightlineGroup.visible = l.sightline;
    this.boxFrame.visible = l.boundingBox;
    this.starsMat.uniforms.uBrightness.value = l.starsBrightness;
    this.dustMat.uniforms.uOpacity.value = l.dustOpacity;
    this.requestRender();
  }

  private applyTransferUniforms(state: StudioState): void {
    const tf = state.transfer;
    this.volumeMat.uniforms.uDensityGain.value = tf.densityGain;
    this.volumeMat.uniforms.uFloor.value = tf.floor;
    this.volumeMat.uniforms.uGamma.value = tf.gamma;
    this.volumeMat.uniforms.uColormap.value = COLORMAP_INDEX[tf.colormap] ?? 0;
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

  private async loadVolume(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    const st = store.get();
    try {
      const cube = await fetchVolumeCube({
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
      this.applyVolumeCube(cube);
      store.updateTelemetry({
        voxelizeLatencyMs: cube.latencyMs,
      });
    } catch {
      // aborted
    }
  }

  private applyVolumeCube(cube: VolumeCube): void {
    this.volumeTex?.dispose();
    const tex = new THREE.Data3DTexture(cube.data, cube.dim, cube.dim, cube.dim);
    tex.format = THREE.RedFormat;
    tex.type = THREE.FloatType;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    this.volumeTex = tex;
    this.volumeMat.uniforms.uVolume.value = tex;

    const st = store.get();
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

    const provenance = st.renderMode === 'emission' ? 'CLOUDY c17.03 · ' : '';
    this.colorbarMeta.textContent = `${provenance}L${cube.lodLevel} · ${cube.dim}³ · ${cube.latencyMs.toFixed(1)} ms`;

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

    // Layers checkboxes & sliders
    const l = state.layers;
    (['gas', 'stars', 'dust', 'virialShell', 'sightline', 'boundingBox'] as const).forEach((k) => {
      const chk = this.el.querySelector<HTMLInputElement>(`[data-layer="${k}"]`);
      if (chk) chk.checked = l[k];
    });
    const sbInput = this.el.querySelector<HTMLInputElement>('[data-layer-slider="starsBrightness"]');
    if (sbInput) sbInput.value = String(l.starsBrightness);
    const sbVal = this.el.querySelector('[data-layer-val="starsBrightness"]');
    if (sbVal) sbVal.textContent = l.starsBrightness.toFixed(2);

    const doInput = this.el.querySelector<HTMLInputElement>('[data-layer-slider="dustOpacity"]');
    if (doInput) doInput.value = String(l.dustOpacity);
    const doVal = this.el.querySelector('[data-layer-val="dustOpacity"]');
    if (doVal) doVal.textContent = l.dustOpacity.toFixed(2);

    // Transfer sliders
    const tf = state.transfer;
    const setTf = (k: 'densityGain' | 'floor' | 'gamma' | 'slicePos') => {
      const inp = this.el.querySelector<HTMLInputElement>(`[data-tf-slider="${k}"]`);
      if (inp) inp.value = String(tf[k]);
      const val = this.el.querySelector(`[data-tf-val="${k}"]`);
      if (val) val.textContent = tf[k].toFixed(2);
    };
    setTf('densityGain');
    setTf('floor');
    setTf('gamma');
    setTf('slicePos');
    const sliceChk = this.el.querySelector<HTMLInputElement>('[data-tf-check="sliceEnabled"]');
    if (sliceChk) sliceChk.checked = tf.sliceEnabled;

    // Orbit button state
    this.dockOrbitBtn.classList.toggle('active', state.autoOrbit);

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
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.volumeTex?.dispose();
    if (this.starsPoints) this.starsPoints.geometry.dispose();
    if (this.dustPoints) this.dustPoints.geometry.dispose();
    this.renderer.dispose();
  }
}
