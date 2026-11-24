import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { fetchVolumeCube } from '../api/client';
import { EMISSION_LINE_MAP, EMISSION_LINES_12, FIELD_MAP, FIELDS } from '../data/catalog';
import { store } from '../state/store';
import type {
  EmissionBand,
  EmissionLineId,
  FieldGroup,
  FieldId,
  RenderMode,
  StudioState,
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
uniform int uRenderMode;   // 0 = Absorption (N), 1 = Emission (SB), 2 = 3D Volume
uniform int uColormap;     // 0 = inferno, 1 = viridis, 2 = plasma, 3 = cyan-gold, 4 = magma
uniform float uDensityGain;
uniform float uLightTheme;
uniform float uPhysicalEmission; // 1.0 when uVolume holds CLOUDY epsilon * 1e25 [erg s^-1 cm^-3]
uniform float uBoxWidthCm;       // physical cube width in cm (2 * half_width_kpc * 3.08567758e21)
uniform float uRedshift;         // cosmological redshift z for (1+z)^-4 dimming
uniform float uSbMin;            // log10 SB min [erg s^-1 cm^-2 arcsec^-2]
uniform float uSbMax;            // log10 SB max [erg s^-1 cm^-2 arcsec^-2]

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
    // Cyan-Gold
    vec3 c0 = vec3(0.04, 0.09, 0.18);
    vec3 c1 = vec3(0.09, 0.48, 0.72);
    vec3 c2 = vec3(0.28, 0.84, 0.88);
    vec3 c3 = vec3(0.99, 0.86, 0.42);
    return t < 0.35 ? mix(c0, c1, t / 0.35) : t < 0.7 ? mix(c1, c2, (t - 0.35) / 0.35) : mix(c2, c3, (t - 0.7) / 0.3);
  } else if (cmap == 4) {
    // Magma
    vec3 c0 = vec3(0.03, 0.02, 0.10);
    vec3 c1 = vec3(0.42, 0.10, 0.45);
    vec3 c2 = vec3(0.88, 0.33, 0.38);
    vec3 c3 = vec3(0.99, 0.91, 0.72);
    return t < 0.33 ? mix(c0, c1, t / 0.33) : t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34);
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

  const int STEPS = 96;
  float dt = (hit.y - hit.x) / float(STEPS);
  // Subtle hash jitter to eliminate slice banding
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float t = hit.x + dt * jitter;

  vec3 accumColor = vec3(0.0);
  float accumAlpha = 0.0;
  float columnIntegral = 0.0;
  float emissionIntegral = 0.0;

  for (int i = 0; i < STEPS; i++) {
    vec3 pos = vRayOrigin + rd * t;
    vec3 uvw = pos + 0.5;
    float val = texture(uVolume, uvw).r;

    if (uRenderMode == 0) {
      // Absorption (Column Density N projection)
      columnIntegral += val * dt * 2.2;
    } else if (uRenderMode == 1) {
      // Emission (Surface Brightness)
      if (uPhysicalEmission > 0.5) {
        // Exact CLOUDY c17.03 line integral: sum((epsilon * 1e25) * ds_cm)
        emissionIntegral += val * (dt * uBoxWidthCm);
      } else {
        emissionIntegral += (val * val) * dt * 4.4;
      }
    } else {
      // 3D Volumetric Front-to-Back Compositing
      float density = pow(val, 1.35) * uDensityGain;
      float alpha = 1.0 - exp(-density * dt * 4.6);
      vec3 col = sampleColormap(pow(val, 0.82), uColormap);
      accumColor += (1.0 - accumAlpha) * col * alpha * 1.35;
      accumAlpha += (1.0 - accumAlpha) * alpha;
      if (accumAlpha > 0.97) break;
    }
    t += dt;
  }

  if (uRenderMode == 0) {
    float normN = clamp(pow(columnIntegral, 0.72), 0.0, 1.0);
    vec3 col = sampleColormap(normN, uColormap);
    float a = smoothstep(0.03, 0.25, normN) * 0.94;
    fragColor = vec4(col, a);
  } else if (uRenderMode == 1) {
    float normSB = 0.0;
    if (uPhysicalEmission > 0.5) {
      // log10(SB [erg s^-1 cm^-2 arcsec^-2]) = log10(integral(eps*ds_cm)) - 11.7280614585 - 4*log10(1+z)
      float log10_sb = log(max(emissionIntegral, 1e-35)) / 2.302585093
        - 25.0
        - 11.7280614585
        - 4.0 * log(1.0 + max(uRedshift, 0.0)) / 2.302585093;
      normSB = clamp((log10_sb - uSbMin) / max(0.5, uSbMax - uSbMin), 0.0, 1.0);
    } else {
      normSB = clamp(pow(emissionIntegral, 0.58), 0.0, 1.0);
    }
    vec3 col = sampleColormap(normSB, uColormap) * (1.0 + 0.35 * normSB);
    float a = smoothstep(0.02, 0.22, normSB) * 0.96;
    fragColor = vec4(col, a);
  } else {
    float boost = mix(1.0, 0.92, uLightTheme);
    fragColor = vec4(accumColor * boost, clamp(accumAlpha, 0.0, 1.0));
  }

  if (fragColor.a < 0.008) discard;
}
`;

const COLORMAP_GRADIENTS: Record<string, string> = {
  inferno: 'linear-gradient(90deg, #0d0824, #731c70, #e3592e, #fcde42)',
  viridis: 'linear-gradient(90deg, #1c0d3d, #26618f, #24ad85, #f2e638)',
  plasma: 'linear-gradient(90deg, #0f085c, #8c1f9e, #eb6b47, #faeb47)',
  'cyan-gold': 'linear-gradient(90deg, #0a172e, #177ab8, #47d6e0, #fcdb6b)',
  magma: 'linear-gradient(90deg, #08051a, #6b1a73, #e05461, #fce8b8)',
};

const COLORMAP_INDEX: Record<string, number> = {
  inferno: 0,
  viridis: 1,
  plasma: 2,
  'cyan-gold': 3,
  magma: 4,
};

export class Viewport3D {
  readonly el: HTMLElement;
  private canvasHost!: HTMLElement;
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private controls!: OrbitControls;
  private volumeMesh!: THREE.Mesh;
  private volumeMat!: THREE.ShaderMaterial;
  private volumeTex: THREE.Data3DTexture | null = null;
  private boxFrame!: THREE.LineSegments;
  private sightlineGroup!: THREE.Group;
  private rayTube!: THREE.Mesh;
  private impactLine!: THREE.Line;
  private entryDot!: THREE.Mesh;
  private exitDot!: THREE.Mesh;

  private fieldSelectorWrap!: HTMLElement;
  private fieldPopover!: HTMLElement;
  private fieldTriggerLabel!: HTMLElement;
  private fieldGroupTag!: HTMLElement;
  private emissionSelectorWrap!: HTMLElement;
  private emissionPopover!: HTMLElement;
  private emissionTriggerLabel!: HTMLElement;
  private emissionBandTag!: HTMLElement;
  private scaleBarText!: HTMLElement;
  private lodChipEl!: HTMLElement;
  private colorbarGrad!: HTMLElement;
  private colorbarMin!: HTMLElement;
  private colorbarMax!: HTMLElement;
  private colorbarUnit!: HTMLElement;
  private colorbarProvenance!: HTMLElement;

  private abortCtrl: AbortController | null = null;
  private animId = 0;
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'viewport-root';
    this.renderChrome();
    this.initThree();
    this.bindInteractions();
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
          state.renderMode === 'absorption' ? 0 : state.renderMode === 'emission' ? 1 : 2;
      }
      if (changed.has('activeField') || changed.has('activeEmissionLine') || changed.has('renderMode')) {
        if (state.renderMode === 'emission') {
          const line = EMISSION_LINE_MAP[state.activeEmissionLine];
          this.volumeMat.uniforms.uColormap.value = COLORMAP_INDEX[line?.colormap ?? 'inferno'] ?? 0;
        } else {
          const meta = FIELD_MAP[state.activeField];
          this.volumeMat.uniforms.uColormap.value = COLORMAP_INDEX[meta?.colormap ?? 'inferno'] ?? 0;
        }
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
    const popoverHtml = groups
      .map((g) => {
        const chips = FIELDS.filter((f) => f.group === g)
          .map(
            (f) =>
              `<button class="field-chip" data-field="${f.id}" title="${f.label} (${f.unit})">${f.shortLabel}</button>`,
          )
          .join('');
        return `<div><div class="field-group-label">${g}</div><div class="field-chip-grid">${chips}</div></div>`;
      })
      .join('');

    const emissionBands: EmissionBand[] = ['Optical', 'NUV', 'FUV', 'X-ray'];
    const emissionPopoverHtml = emissionBands
      .map((band) => {
        const chips = EMISSION_LINES_12.filter((l) => l.band === band)
          .map(
            (l) =>
              `<button class="field-chip" data-emission-line="${l.id}" title="${l.label} (${l.band}, SB [${l.sb_min}, ${l.sb_max}])">${l.label}</button>`,
          )
          .join('');
        return `<div><div class="field-group-label">${band}</div><div class="field-chip-grid">${chips}</div></div>`;
      })
      .join('');

    this.el.innerHTML = `
      <div class="viewport-canvas-host" data-slot="canvas-host"></div>

      <div class="viewport-hud-top">
        <div class="viewport-controls-row">
          <div class="glass-pill render-mode-pill" role="group" aria-label="Render mode">
            <button class="pill-seg-btn" data-render="absorption">Absorption (N)</button>
            <button class="pill-seg-btn" data-render="emission">Emission (SB)</button>
            <button class="pill-seg-btn" data-render="volume">3D Volume</button>
          </div>

          <div class="field-selector-wrap" data-slot="field-selector-wrap">
            <button class="glass-pill field-trigger" data-action="toggle-fields">
              <span class="field-group-tag" data-slot="field-group">Ions</span>
              <span data-slot="field-label">OVI</span>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <path d="M6 9l6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
            <div class="field-popover" data-slot="field-popover">${popoverHtml}</div>
          </div>

          <div class="field-selector-wrap emission-selector-wrap" data-slot="emission-selector-wrap" style="display:none;">
            <button class="glass-pill field-trigger emission-trigger" data-action="toggle-emission-lines" title="Select CLOUDY c17.03 Emission Line">
              <span class="field-group-tag emission-band-tag" data-slot="emission-band">Optical</span>
              <span data-slot="emission-label">Hα 6563 Å</span>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <path d="M6 9l6 6 6-6" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
            <div class="field-popover emission-popover" data-slot="emission-popover">
              <div class="emission-popover-header">CLOUDY c17.03 (FG11) · 12 Lines</div>
              ${emissionPopoverHtml}
            </div>
          </div>
        </div>

        <div class="glass-pill zoom-chip mono" data-slot="lod-chip">
          <span>L3 · 64³</span>
        </div>
      </div>

      <div class="viewport-hud-bottom">
        <div class="glass-pill scale-bar-card">
          <div class="scale-bar-line"></div>
          <div class="scale-bar-label mono">
            <span data-slot="scale-bar-text">100 kpc</span>
            <span style="color:var(--text-muted);font-size:9.5px;">Click ray · Dbl-click zoom</span>
          </div>
        </div>

        <div class="glass-pill colorbar-card">
          <div class="colorbar-grad" data-slot="colorbar-grad"></div>
          <div class="colorbar-ticks mono">
            <span data-slot="cb-min">-11.0</span>
            <span data-slot="cb-unit">log cm⁻³</span>
            <span data-slot="cb-max">-6.2</span>
          </div>
          <div class="colorbar-provenance mono" data-slot="cb-provenance" style="display:none;">CLOUDY c17.03 (FG11)</div>
        </div>
      </div>
    `;

    this.canvasHost = this.el.querySelector('[data-slot="canvas-host"]')!;
    this.fieldSelectorWrap = this.el.querySelector('[data-slot="field-selector-wrap"]')!;
    this.fieldPopover = this.el.querySelector('[data-slot="field-popover"]')!;
    this.fieldTriggerLabel = this.el.querySelector('[data-slot="field-label"]')!;
    this.fieldGroupTag = this.el.querySelector('[data-slot="field-group"]')!;
    this.emissionSelectorWrap = this.el.querySelector('[data-slot="emission-selector-wrap"]')!;
    this.emissionPopover = this.el.querySelector('[data-slot="emission-popover"]')!;
    this.emissionTriggerLabel = this.el.querySelector('[data-slot="emission-label"]')!;
    this.emissionBandTag = this.el.querySelector('[data-slot="emission-band"]')!;
    this.scaleBarText = this.el.querySelector('[data-slot="scale-bar-text"]')!;
    this.lodChipEl = this.el.querySelector('[data-slot="lod-chip"]')!;
    this.colorbarGrad = this.el.querySelector('[data-slot="colorbar-grad"]')!;
    this.colorbarMin = this.el.querySelector('[data-slot="cb-min"]')!;
    this.colorbarMax = this.el.querySelector('[data-slot="cb-max"]')!;
    this.colorbarUnit = this.el.querySelector('[data-slot="cb-unit"]')!;
    this.colorbarProvenance = this.el.querySelector('[data-slot="cb-provenance"]')!;

    this.el.querySelectorAll<HTMLButtonElement>('[data-render]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.patch({ renderMode: btn.dataset.render as RenderMode });
      });
    });

    this.el.querySelector('[data-action="toggle-fields"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.emissionPopover.classList.remove('open');
      this.fieldPopover.classList.toggle('open');
    });

    this.el.querySelector('[data-action="toggle-emission-lines"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.fieldPopover.classList.remove('open');
      this.emissionPopover.classList.toggle('open');
    });

    this.fieldPopover.querySelectorAll<HTMLButtonElement>('[data-field]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.patch({ activeField: btn.dataset.field as FieldId });
        this.fieldPopover.classList.remove('open');
      });
    });

    this.emissionPopover.querySelectorAll<HTMLButtonElement>('[data-emission-line]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.patch({ activeEmissionLine: btn.dataset.emissionLine as EmissionLineId });
        this.emissionPopover.classList.remove('open');
      });
    });

    window.addEventListener('click', (e) => {
      if (!this.fieldSelectorWrap.contains(e.target as Node)) {
        this.fieldPopover.classList.remove('open');
      }
      if (!this.emissionSelectorWrap.contains(e.target as Node)) {
        this.emissionPopover.classList.remove('open');
      }
    });
  }

  private initThree(): void {
    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 40);
    this.camera.position.set(1.38, 0.92, 1.48);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.canvasHost.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.minDistance = 0.72;
    this.controls.maxDistance = 5.5;
    this.controls.addEventListener('change', () => {
      this.updateScaleBar();
      this.requestRender();
    });

    // Subtle bounding wireframe cube
    const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.14,
    });
    this.boxFrame = new THREE.LineSegments(edgesGeo, edgesMat);
    this.scene.add(this.boxFrame);

    // 3D Volume Cube Mesh (rendered on BackSide so camera can enter cube safely)
    const dummyData = new Float32Array(8);
    const dummyTex = new THREE.Data3DTexture(dummyData, 2, 2, 2);
    dummyTex.format = THREE.RedFormat;
    dummyTex.type = THREE.FloatType;
    dummyTex.needsUpdate = true;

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
        uColormap: { value: 0 },
        uDensityGain: { value: 1.55 },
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
    const tubeGeo = new THREE.CylinderGeometry(0.0055, 0.0055, 1.38, 12);
    const tubeMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
    });
    this.rayTube = new THREE.Mesh(tubeGeo, tubeMat);
    this.sightlineGroup.add(this.rayTube);

    const dotGeo = new THREE.SphereGeometry(0.018, 14, 14);
    this.entryDot = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: 0x34d399 }));
    this.exitDot = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: 0xf59e0b }));
    this.sightlineGroup.add(this.entryDot, this.exitDot);

    const impactGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.2, 0, 0),
    ]);
    this.impactLine = new THREE.Line(
      impactGeo,
      new THREE.LineDashedMaterial({
        color: 0xa5b4fc,
        dashSize: 0.03,
        gapSize: 0.02,
        transparent: true,
        opacity: 0.78,
      }),
    );
    this.impactLine.computeLineDistances();
    this.sightlineGroup.add(this.impactLine);
    this.scene.add(this.sightlineGroup);

    this.applyTheme(store.get().theme);
    this.resize();
    this.startLoop();
  }

  private bindInteractions(): void {
    const dom = this.renderer.domElement;
    let pointerDownPos = { x: 0, y: 0 };

    dom.addEventListener('pointerdown', (e) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    });

    // Single click: re-aim sightline beam to clicked 3D impact point
    dom.addEventListener('click', (e) => {
      const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (dist > 5) return; // ignore orbit drags

      const hitPt = this.raycastVolumePoint(e);
      if (!hitPt) return;

      const r = Math.min(0.92, Math.hypot(hitPt.x, hitPt.y, hitPt.z) * 1.9);
      const az = ((Math.atan2(hitPt.z, hitPt.x) * 180) / Math.PI + 360) % 360;
      const inc = Math.max(8, Math.min(172, (Math.acos(Math.max(-1, Math.min(1, hitPt.y / Math.max(0.001, hitPt.length())))) * 180) / Math.PI));

      store.updateRay({
        impactB: Number(r.toFixed(3)),
        azimuthDeg: Math.round(az),
        inclinationDeg: Math.round(inc),
      });
    });

    // Double click: Dynamic Re-Center Zoom -> calls /api/volume/voxelize at higher L3/L4 resolution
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

    // Intersect plane through origin perpendicular to camera view direction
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

    // Direction of sightline beam
    const dir = new THREE.Vector3(
      Math.sin(theta) * Math.cos(phi),
      Math.cos(theta),
      Math.sin(theta) * Math.sin(phi),
    ).normalize();

    // Orthogonal impact vector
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
            : 3.08567758e21; // kpc
    this.volumeMat.uniforms.uPhysicalEmission.value = cube.isPhysicalEmission ? 1.0 : 0.0;
    this.volumeMat.uniforms.uBoxWidthCm.value = cube.halfExtent * 2.0 * cmPerUnit;
    this.volumeMat.uniforms.uRedshift.value = st.activeObject.redshift ?? 0.0;
    this.volumeMat.uniforms.uSbMin.value = cube.sbMin ?? -21.5;
    this.volumeMat.uniforms.uSbMax.value = cube.sbMax ?? -14.5;

    const isZoomed = cube.halfExtent < store.get().activeObject.boxSize * 0.49;
    this.lodChipEl.innerHTML = `
      <span>L${cube.lodLevel} · ${cube.dim}³</span>
      <span style="color:var(--text-muted);">·</span>
      <span>${cube.latencyMs.toFixed(1)} ms</span>
      ${isZoomed ? `<button class="zoom-reset-btn" data-action="reset-zoom">Reset</button>` : ''}
    `;

    this.lodChipEl.querySelector('[data-action="reset-zoom"]')?.addEventListener('click', () => {
      const obj = store.get().activeObject;
      store.patch({
        zoomCenter: [0, 0, 0],
        zoomHalfExtent: obj.boxSize / 2,
        lodLevel: 3,
      });
    });

    this.updateScaleBar();
    this.requestRender();
  }

  private syncHud(state: StudioState): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-render]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.render === state.renderMode);
    });

    const isEmission = state.renderMode === 'emission';
    this.fieldSelectorWrap.style.display = isEmission ? 'none' : '';
    this.emissionSelectorWrap.style.display = isEmission ? '' : 'none';
    this.colorbarProvenance.style.display = isEmission ? '' : 'none';

    if (isEmission) {
      const line = EMISSION_LINE_MAP[state.activeEmissionLine];
      if (line) {
        this.emissionTriggerLabel.textContent = line.label;
        this.emissionBandTag.textContent = line.band;
        this.colorbarGrad.style.background = COLORMAP_GRADIENTS[line.colormap] ?? COLORMAP_GRADIENTS.inferno;
        this.colorbarMin.textContent = line.sb_min.toFixed(1);
        this.colorbarMax.textContent = line.sb_max.toFixed(1);
        this.colorbarUnit.textContent = 'log₁₀ SB [erg s⁻¹ cm⁻² arcsec⁻²]';
      }
      this.emissionPopover.querySelectorAll<HTMLButtonElement>('[data-emission-line]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.emissionLine === state.activeEmissionLine);
      });
    } else {
      const meta = FIELD_MAP[state.activeField];
      if (meta) {
        this.fieldTriggerLabel.textContent = meta.shortLabel;
        this.fieldGroupTag.textContent = meta.group === 'TEMET Thermodynamics' ? 'TEMET' : meta.group;
        this.colorbarGrad.style.background = COLORMAP_GRADIENTS[meta.colormap] ?? COLORMAP_GRADIENTS.inferno;
        this.colorbarMin.textContent = meta.logMin.toFixed(1);
        this.colorbarMax.textContent = meta.logMax.toFixed(1);
        this.colorbarUnit.textContent = `log ${meta.unit}`;
      }
    }

    this.fieldPopover.querySelectorAll<HTMLButtonElement>('[data-field]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.field === state.activeField);
    });

    this.updateScaleBar();
    this.requestRender();
  }

  private updateScaleBar(): void {
    const st = store.get();
    const dist = this.camera ? this.camera.position.length() : 2.1;
    // Physical width corresponding to ~92px scale bar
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
    this.scene.background = new THREE.Color(isLight ? 0xf0f3f8 : 0x07090e);
    (this.boxFrame.material as THREE.LineBasicMaterial).color.setHex(isLight ? 0x0f172a : 0xffffff);
    (this.boxFrame.material as THREE.LineBasicMaterial).opacity = isLight ? 0.18 : 0.13;
    this.volumeMat.uniforms.uLightTheme.value = isLight ? 1.0 : 0.0;
    this.requestRender();
  }

  resize(): void {
    const w = this.canvasHost.clientWidth;
    const h = this.canvasHost.clientHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.requestRender();
  }

  private reducedMotion = false;
  private renderPending = false;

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
    this.volumeTex?.dispose();
    this.renderer.dispose();
  }
}
