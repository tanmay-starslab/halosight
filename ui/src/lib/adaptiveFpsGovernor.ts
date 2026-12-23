/**
 * Wave 88D — Deterministic WebGPU Volume Rendering Capability &
 * Adaptive 60 / 30 / 24 FPS Device-Tier Quality Governor.
 *
 * Responsibilities:
 * 1. Classify device/GPU capability into four deterministic tiers:
 *      - `webgpu-high`
 *      - `webgl2-desktop`
 *      - `webgl2-integrated`
 *      - `low-power`
 *    with automatic, non-throwing WebGPU -> WebGL2 fallback detection.
 * 2. Dynamically adapt target FPS tier (`60` / `30` / `24` FPS), raymarch step
 *    count, and DPR scale from a rolling frame-time EMA with asymmetric
 *    hysteresis, consecutive-sample dwell counters, and transition cooldown to
 *    eliminate oscillation/thrashing under transient frame spikes.
 * 3. Enforce strict per-tier and global clamping bounds on raymarch steps and
 *    DPR scale, while NEVER resetting camera pose, orbit state, or user
 *    overlay toggles.
 */

export type DeviceTier =
  | 'webgpu-high'
  | 'webgl2-desktop'
  | 'webgl2-integrated'
  | 'low-power';

export type VolumeRenderBackend = 'webgpu' | 'webgl2';

export type TargetFpsTier = 60 | 30 | 24;

export type GovernorRendererPreference = 'auto' | 'webgpu' | 'webgl2' | 'cpu';

export interface DeviceCapabilityProbe {
  /** Whether `navigator.gpu` and `requestAdapter` exist. */
  hasWebGpu?: boolean;
  /** Whether a hardware adapter was found (`false` triggers WebGL2 fallback; a software adapter counts as none). */
  webGpuAdapterAvailable?: boolean;
  /** Runtime WebGPU device-lost signal (`true` forces WebGL2 fallback). */
  webGpuDeviceLost?: boolean;
  /** Whether WebGL2 context creation is available (defaults to `true`). */
  hasWebGl2?: boolean;
  /** GPU renderer or adapter description string (e.g. UNMASKED_RENDERER_WEBGL). */
  rendererString?: string;
  /** True when `failIfMajorPerformanceCaveat: true` failed. */
  majorPerformanceCaveat?: boolean;
  /** Logical CPU cores (`navigator.hardwareConcurrency`). */
  hardwareConcurrency?: number;
  /** Device memory in GiB (`navigator.deviceMemory`). */
  deviceMemoryGb?: number;
  /** Native display DPR (`window.devicePixelRatio`). */
  devicePixelRatio?: number;
  /** Whether the client is a mobile / constrained handheld device. */
  isMobile?: boolean;
  /** User power-save preference. */
  powerSaveMode?: boolean;
  /** User renderer preference (`auto` | `webgpu` | `webgl2` | `cpu`). */
  rendererPreference?: GovernorRendererPreference;
  /** Optional user FPS cap (e.g. 0 = uncapped, 24, 30, 60, 120). */
  fpsCap?: number;
}

export interface DeviceTierProfile {
  tier: DeviceTier;
  preferredBackend: VolumeRenderBackend;
  initialFpsTier: TargetFpsTier;
  maxFpsTier: TargetFpsTier;
  baseSteps: number;
  minSteps: number;
  maxSteps: number;
  baseDpr: number;
  minDpr: number;
  maxDpr: number;
  interactiveStepRatio: number;
  interactiveDprRatio: number;
}

export interface DeviceClassification {
  deviceTier: DeviceTier;
  backend: VolumeRenderBackend;
  fallbackFromWebGpu: boolean;
  fallbackReason: string | null;
  profile: DeviceTierProfile;
  effectiveMaxFpsTier: TargetFpsTier;
  nativeDpr: number;
}

export interface GovernorConfig {
  /** EMA smoothing factor in (0, 1]. Default: 0.15. */
  emaAlpha?: number;
  /** Single-frame sample lower clamp in ms. Default: 1.0. */
  minSampleMs?: number;
  /** Single-frame sample upper clamp in ms (prevents tab-switch spike blowup). Default: 250.0. */
  maxSampleMs?: number;
  /** Downgrade when `emaFrameMs > currentBudgetMs * downgradeBudgetRatio`. Default: 1.18. */
  downgradeBudgetRatio?: number;
  /** Upgrade when `emaFrameMs < nextHigherBudgetMs * upgradeBudgetRatio`. Default: 0.75. */
  upgradeBudgetRatio?: number;
  /** Consecutive over-budget samples required before downgrading. Default: 8. */
  downgradeConsecutiveSamples?: number;
  /** Consecutive under-budget samples required before upgrading. Default: 24. */
  upgradeConsecutiveSamples?: number;
  /** Minimum frames after any transition before another transition can fire. Default: 12. */
  cooldownSamples?: number;
}

export interface AdaptiveQualityDirective {
  deviceTier: DeviceTier;
  backend: VolumeRenderBackend;
  fallbackFromWebGpu: boolean;
  fallbackReason: string | null;
  targetFps: TargetFpsTier;
  frameBudgetMs: number;
  raymarchSteps: number;
  interactiveRaymarchSteps: number;
  dprScale: number;
  interactiveDprScale: number;
  emaFrameMs: number;
  sampleCount: number;
  transitionCount: number;
  /** Explicit view-state preservation invariants: quality scaling never resets user view state. */
  readonly preserveViewState: true;
  readonly resetCamera: false;
  readonly resetOrbit: false;
  readonly resetOverlays: false;
}

export interface FrameStepResult {
  changed: boolean;
  direction: 'none' | 'downgrade' | 'upgrade' | 'fallback' | 'reconfigure';
  previousTargetFps: TargetFpsTier;
  directive: AdaptiveQualityDirective;
}

export const GLOBAL_MIN_RAYMARCH_STEPS = 24;
export const GLOBAL_MAX_RAYMARCH_STEPS = 160;
export const GLOBAL_MIN_DPR = 0.5;
export const GLOBAL_MAX_DPR = 2.0;

export const FPS_TIER_LADDER: readonly TargetFpsTier[] = [60, 30, 24] as const;

export const DEVICE_TIER_PROFILES: Readonly<Record<DeviceTier, DeviceTierProfile>> = {
  'webgpu-high': {
    tier: 'webgpu-high',
    preferredBackend: 'webgpu',
    initialFpsTier: 60,
    maxFpsTier: 60,
    baseSteps: 128,
    minSteps: 48,
    maxSteps: 160,
    baseDpr: 2.0,
    minDpr: 0.75,
    maxDpr: 2.0,
    interactiveStepRatio: 0.6,
    interactiveDprRatio: 0.75,
  },
  'webgl2-desktop': {
    tier: 'webgl2-desktop',
    preferredBackend: 'webgl2',
    initialFpsTier: 60,
    maxFpsTier: 60,
    baseSteps: 96,
    minSteps: 40,
    maxSteps: 128,
    baseDpr: 1.5,
    minDpr: 0.75,
    maxDpr: 1.75,
    interactiveStepRatio: 0.55,
    interactiveDprRatio: 0.7,
  },
  'webgl2-integrated': {
    tier: 'webgl2-integrated',
    preferredBackend: 'webgl2',
    initialFpsTier: 30,
    maxFpsTier: 60,
    baseSteps: 64,
    minSteps: 32,
    maxSteps: 96,
    baseDpr: 1.25,
    minDpr: 0.65,
    maxDpr: 1.5,
    interactiveStepRatio: 0.5,
    interactiveDprRatio: 0.65,
  },
  'low-power': {
    tier: 'low-power',
    preferredBackend: 'webgl2',
    initialFpsTier: 24,
    maxFpsTier: 30,
    baseSteps: 40,
    minSteps: 24,
    maxSteps: 64,
    baseDpr: 1.0,
    minDpr: 0.5,
    maxDpr: 1.0,
    interactiveStepRatio: 0.5,
    interactiveDprRatio: 0.6,
  },
};

const SOFTWARE_OR_LOW_POWER_GPU_RE =
  /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render|warp|mesa offscreen|mali-4|adreno\s*\(tm\)\s*[23]\d\d|powervr\s*sgx/i;

const INTEGRATED_GPU_RE =
  /intel.*(?:uhd|hd\s*graphics|iris|arc\s*graphics)|amd\s*radeon(?:\(tm\))?\s*(?:graphics|vega\s*[36789]|7[468]0m|6[68]0m)|adreno|mali/i;

const DISCRETE_GPU_RE =
  /nvidia|geforce|rtx|gtx|quadro|tesla|radeon\s*(?:rx|pro|vii|vega\s*(?:56|64))|apple\s*m[1-4]\s*(?:pro|max|ultra)|intel\s*arc\s*a\d{3}/i;

// Apple silicon is deliberately not in the integrated list: M1-M4 and the bare 'Apple GPU' of Safari are desktop-class on a Mac.
// Phones and tablets still land in the integrated tier through the isMobile user-agent check.
// shortcut: an iPad that reports a Mac user agent is read as a desktop, same as docs/GPU_TIER.md.

// A 60 Hz display never delivers frames faster than 16.7 ms, so the upgrade rule needs 5% of slack to be reachable there.
const DISPLAY_RATE_SLACK = 1.05;

const DEFAULT_CONFIG: Required<GovernorConfig> = {
  emaAlpha: 0.15,
  minSampleMs: 1.0,
  maxSampleMs: 250.0,
  downgradeBudgetRatio: 1.18,
  upgradeBudgetRatio: 0.75,
  downgradeConsecutiveSamples: 8,
  upgradeConsecutiveSamples: 24,
  cooldownSamples: 12,
};

export function clampNumber(value: number, min: number, max: number): number {
  if (Number.isNaN(value) || min > max) return min;
  return Math.max(min, Math.min(max, value));
}

function safeConfigNumber(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return clampNumber(value, min, max);
}

function safeConfigInt(value: number | undefined, fallback: number, min: number, max = 10_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function fpsToBudgetMs(fps: TargetFpsTier): number {
  return 1000 / fps;
}

export function clampFpsCapToTier(maxTier: TargetFpsTier, fpsCap?: number): TargetFpsTier {
  if (typeof fpsCap !== 'number' || !Number.isFinite(fpsCap) || fpsCap <= 0) {
    return maxTier;
  }
  if (fpsCap <= 24) return 24;
  if (fpsCap <= 30) return maxTier === 24 ? 24 : 30;
  return maxTier;
}

export function clampRaymarchSteps(steps: number, profile: DeviceTierProfile): number {
  const lo = Math.max(GLOBAL_MIN_RAYMARCH_STEPS, profile.minSteps);
  const hi = Math.min(GLOBAL_MAX_RAYMARCH_STEPS, profile.maxSteps);
  return Math.round(clampNumber(steps, lo, hi));
}

export function clampDprScale(dpr: number, profile: DeviceTierProfile, nativeDpr: number): number {
  const safeNative = clampNumber(nativeDpr, GLOBAL_MIN_DPR, GLOBAL_MAX_DPR);
  const lo = Math.max(GLOBAL_MIN_DPR, Math.min(profile.minDpr, safeNative));
  const hi = Math.min(GLOBAL_MAX_DPR, profile.maxDpr, Math.max(lo, safeNative));
  const clamped = clampNumber(dpr, lo, hi);
  return Math.round(clamped * 100) / 100;
}

/**
 * Deterministic device-tier classification with automatic WebGPU -> WebGL2 fallback detection.
 */
export function classifyDeviceTier(probe: DeviceCapabilityProbe = {}): DeviceClassification {
  const renderer = String(probe.rendererString ?? '').trim();
  const hasWebGpuApi = Boolean(probe.hasWebGpu);
  const adapterOk = probe.webGpuAdapterAvailable !== false;
  const deviceLost = Boolean(probe.webGpuDeviceLost);
  const pref: GovernorRendererPreference = probe.rendererPreference ?? 'auto';
  const powerSave = Boolean(probe.powerSaveMode);
  const isMobile = Boolean(probe.isMobile);
  const caveat = Boolean(probe.majorPerformanceCaveat);
  const cores =
    typeof probe.hardwareConcurrency === 'number' && Number.isFinite(probe.hardwareConcurrency)
      ? probe.hardwareConcurrency
      : 8;
  const memGb =
    typeof probe.deviceMemoryGb === 'number' && Number.isFinite(probe.deviceMemoryGb)
      ? probe.deviceMemoryGb
      : 8;
  const nativeDpr = clampNumber(
    typeof probe.devicePixelRatio === 'number' && Number.isFinite(probe.devicePixelRatio) && probe.devicePixelRatio > 0
      ? probe.devicePixelRatio
      : 1,
    GLOBAL_MIN_DPR,
    GLOBAL_MAX_DPR,
  );

  const isSoftwareGpu = renderer.length > 0 && SOFTWARE_OR_LOW_POWER_GPU_RE.test(renderer);
  const isDiscreteGpu = renderer.length > 0 && DISCRETE_GPU_RE.test(renderer);
  const isIntegratedGpu =
    renderer.length > 0 && !isDiscreteGpu && INTEGRATED_GPU_RE.test(renderer);
  const hasWebGl2 = probe.hasWebGl2 !== false;
  const isConstrainedHardware =
    !hasWebGl2 ||
    powerSave ||
    caveat ||
    isSoftwareGpu ||
    (isMobile && (cores <= 4 || memGb <= 4)) ||
    cores <= 2 ||
    memGb <= 2;

  let backend: VolumeRenderBackend = 'webgl2';
  let fallbackFromWebGpu = false;
  let fallbackReason: string | null = null;

  if (pref === 'webgl2' || pref === 'cpu') {
    backend = 'webgl2';
    if (hasWebGpuApi) {
      fallbackFromWebGpu = true;
      fallbackReason = `user renderer preference (${pref})`;
    }
  } else if (deviceLost) {
    backend = 'webgl2';
    fallbackFromWebGpu = true;
    fallbackReason = 'WebGPU device lost; fell back to WebGL2';
  } else if (!hasWebGpuApi) {
    backend = 'webgl2';
    fallbackFromWebGpu = pref === 'webgpu';
    fallbackReason = pref === 'webgpu' ? 'navigator.gpu unavailable; fell back to WebGL2' : null;
  } else if (!adapterOk) {
    backend = 'webgl2';
    fallbackFromWebGpu = true;
    fallbackReason = 'WebGPU adapter unavailable; fell back to WebGL2';
  } else if (powerSave || isSoftwareGpu || caveat) {
    backend = 'webgl2';
    fallbackFromWebGpu = true;
    fallbackReason = powerSave
      ? 'power-save mode active; fell back to WebGL2'
      : 'software/caveat GPU detected; fell back to WebGL2';
  } else {
    backend = 'webgpu';
  }

  let deviceTier: DeviceTier;
  if (isConstrainedHardware) {
    deviceTier = 'low-power';
    if (backend === 'webgpu') {
      backend = 'webgl2';
      fallbackFromWebGpu = true;
      fallbackReason = !hasWebGl2
        ? 'WebGL2 unavailable; clamped to low-power tier'
        : 'low-power device tier; fell back to WebGL2';
    } else if (!hasWebGl2 && !fallbackReason) {
      fallbackReason = 'WebGL2 unavailable; clamped to low-power tier';
    }
  } else if (backend === 'webgpu' && isDiscreteGpu) {
    deviceTier = 'webgpu-high';
  } else if (backend === 'webgpu' && !isIntegratedGpu && !isMobile && cores >= 6 && memGb >= 8) {
    deviceTier = 'webgpu-high';
  } else if (isDiscreteGpu) {
    deviceTier = 'webgl2-desktop';
  } else if (isIntegratedGpu || isMobile || cores <= 4 || memGb <= 4) {
    deviceTier = 'webgl2-integrated';
  } else {
    deviceTier = 'webgl2-desktop';
  }

  const profile = DEVICE_TIER_PROFILES[deviceTier];
  const effectiveMaxFpsTier = clampFpsCapToTier(profile.maxFpsTier, probe.fpsCap);

  return {
    deviceTier,
    backend,
    fallbackFromWebGpu,
    fallbackReason,
    profile,
    effectiveMaxFpsTier,
    nativeDpr,
  };
}

/**
 * Non-throwing synchronous capability probe for browser and Node environments.
 */
export function probeBrowserDeviceCapabilities(
  overrides: DeviceCapabilityProbe = {},
): DeviceCapabilityProbe {
  let hasWebGpu = false;
  let hardwareConcurrency: number | undefined;
  let deviceMemoryGb: number | undefined;
  let devicePixelRatio = 1;
  let isMobile = false;

  try {
    if (typeof navigator !== 'undefined') {
      const nav = navigator as Navigator & {
        gpu?: { requestAdapter?: unknown };
        deviceMemory?: number;
      };
      hasWebGpu = Boolean(nav.gpu && typeof nav.gpu.requestAdapter === 'function');
      if (typeof nav.hardwareConcurrency === 'number' && Number.isFinite(nav.hardwareConcurrency)) {
        hardwareConcurrency = nav.hardwareConcurrency;
      }
      if (typeof nav.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)) {
        deviceMemoryGb = nav.deviceMemory;
      }
      if (typeof nav.userAgent === 'string') {
        isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(nav.userAgent);
      }
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.devicePixelRatio === 'number' &&
      Number.isFinite(window.devicePixelRatio) &&
      window.devicePixelRatio > 0
    ) {
      devicePixelRatio = window.devicePixelRatio;
    }
  } catch {
    // Non-throwing probe
  }

  return {
    hasWebGpu,
    hardwareConcurrency,
    deviceMemoryGb,
    devicePixelRatio,
    isMobile,
    ...overrides,
  };
}

export interface WebGpuAdapterProbeResult {
  hasWebGpu: boolean;
  webGpuAdapterAvailable: boolean;
  rendererString: string;
}

/**
 * Non-throwing async WebGPU adapter & identity probe.
 * Resolves `{ hasWebGpu, webGpuAdapterAvailable, rendererString }` and never rejects.
 */
export async function probeWebGpuAdapter(
  overrides: DeviceCapabilityProbe = {},
): Promise<WebGpuAdapterProbeResult> {
  const base = probeBrowserDeviceCapabilities(overrides);
  if (!base.hasWebGpu) {
    return {
      hasWebGpu: false,
      webGpuAdapterAvailable: false,
      rendererString: base.rendererString ?? '',
    };
  }
  if (overrides.webGpuAdapterAvailable !== undefined) {
    return {
      hasWebGpu: true,
      webGpuAdapterAvailable: overrides.webGpuAdapterAvailable,
      rendererString: base.rendererString ?? '',
    };
  }

  try {
    const nav = navigator as Navigator & {
      gpu?: {
        requestAdapter?: (opts?: { powerPreference?: string }) => Promise<{
          info?: { description?: string; device?: string; vendor?: string; isFallbackAdapter?: boolean };
          isFallbackAdapter?: boolean;
          requestAdapterInfo?: () => Promise<{ description?: string; device?: string; vendor?: string }>;
        } | null>;
      };
    };
    const adapter = await nav.gpu?.requestAdapter?.({
      powerPreference: base.powerSaveMode ? 'low-power' : 'high-performance',
    });
    if (!adapter) {
      return {
        hasWebGpu: true,
        webGpuAdapterAvailable: false,
        rendererString: base.rendererString ?? '',
      };
    }
    // Legacy Chrome exposed requestAdapterInfo(); it is gone from the TS 7 DOM types.
    const legacy = adapter as { requestAdapterInfo?: () => Promise<GPUAdapterInfo>; isFallbackAdapter?: boolean };
    const info =
      typeof legacy.requestAdapterInfo === 'function'
        ? await legacy.requestAdapterInfo().catch(() => null)
        : adapter.info ?? null;
    const rendererString =
      base.rendererString ||
      info?.description ||
      info?.device ||
      info?.vendor ||
      '';
    return {
      hasWebGpu: true,
      // The overlay refuses a software adapter (portals/cgm/js/webgpu_engine.js), so it counts as none here too.
      webGpuAdapterAvailable: !(adapter.info?.isFallbackAdapter || legacy.isFallbackAdapter),
      rendererString,
    };
  } catch {
    return {
      hasWebGpu: true,
      webGpuAdapterAvailable: false,
      rendererString: base.rendererString ?? '',
    };
  }
}

/**
 * Async WebGPU adapter probe with automatic WebGL2 fallback classification.
 * Never throws even if `navigator.gpu.requestAdapter()` rejects.
 */
export async function probeWebGpuWithFallback(
  overrides: DeviceCapabilityProbe = {},
): Promise<DeviceClassification> {
  const base = probeBrowserDeviceCapabilities(overrides);
  const probed = await probeWebGpuAdapter(overrides);
  if (!base.hasWebGpu || overrides.webGpuAdapterAvailable !== undefined) {
    return classifyDeviceTier(base);
  }
  return classifyDeviceTier({
    ...base,
    webGpuAdapterAvailable: probed.webGpuAdapterAvailable,
    rendererString: probed.rendererString,
  });
}

function tierIndex(fps: TargetFpsTier): number {
  const idx = FPS_TIER_LADDER.indexOf(fps);
  return idx >= 0 ? idx : 1;
}

function clampTierToMax(fps: TargetFpsTier, maxFps: TargetFpsTier): TargetFpsTier {
  const maxIdx = tierIndex(maxFps);
  const curIdx = tierIndex(fps);
  return curIdx < maxIdx ? maxFps : fps;
}

function computeScaledQualityForTier(
  targetFps: TargetFpsTier,
  profile: DeviceTierProfile,
  nativeDpr: number,
): {
  raymarchSteps: number;
  interactiveRaymarchSteps: number;
  dprScale: number;
  interactiveDprScale: number;
} {
  // Scale factor relative to the profile's nominal quality:
  //   60 FPS -> 1.00x (full tier budget)
  //   30 FPS -> 0.75x steps / 0.85x DPR (unless tier starts at 30 FPS -> 1.00x)
  //   24 FPS -> 0.55x steps / 0.70x DPR (unless tier starts at 24 FPS -> 1.00x)
  const initialIdx = tierIndex(profile.initialFpsTier);
  const currentIdx = tierIndex(targetFps);
  const deltaSteps = currentIdx - initialIdx; // >0 means downgraded below initial, <0 means upgraded above initial

  let stepMultiplier = 1.0;
  let dprMultiplier = 1.0;
  if (deltaSteps === 1) {
    stepMultiplier = 0.75;
    dprMultiplier = 0.85;
  } else if (deltaSteps >= 2) {
    stepMultiplier = 0.55;
    dprMultiplier = 0.7;
  } else if (deltaSteps <= -1) {
    stepMultiplier = 1.25;
    dprMultiplier = 1.1;
  }

  const raymarchSteps = clampRaymarchSteps(profile.baseSteps * stepMultiplier, profile);
  const interactiveRaymarchSteps = clampRaymarchSteps(
    Math.min(raymarchSteps, Math.round(raymarchSteps * profile.interactiveStepRatio)),
    profile,
  );
  const dprScale = clampDprScale(profile.baseDpr * dprMultiplier, profile, nativeDpr);
  const interactiveDprScale = clampDprScale(
    Math.min(dprScale, dprScale * profile.interactiveDprRatio),
    profile,
    nativeDpr,
  );

  return {
    raymarchSteps,
    interactiveRaymarchSteps,
    dprScale,
    interactiveDprScale,
  };
}

/**
 * Deterministic Adaptive 60 / 30 / 24 FPS Device-Tier Quality Governor.
 *
 * Uses rolling frame-time EMA + asymmetric hysteresis + consecutive dwell
 * counters + post-transition cooldown so transient frame spikes never cause
 * oscillation or thrashing, and never resets camera, orbit, or user overlays.
 */
export class AdaptiveFpsGovernor {
  private probe: DeviceCapabilityProbe;
  private classification: DeviceClassification;
  private readonly config: Required<GovernorConfig>;

  private targetFps: TargetFpsTier;
  private emaFrameMs: number;
  private sampleCount = 0;
  private transitionCount = 0;
  private overBudgetStreak = 0;
  private underBudgetStreak = 0;
  private cooldownRemaining = 0;
  private preLossWebGpuAdapterAvailable: boolean | undefined;

  constructor(probe: DeviceCapabilityProbe = {}, config: GovernorConfig = {}) {
    this.probe = { ...probe };
    this.config = {
      emaAlpha: safeConfigNumber(config.emaAlpha, DEFAULT_CONFIG.emaAlpha, 0.01, 1.0),
      minSampleMs: safeConfigNumber(config.minSampleMs, DEFAULT_CONFIG.minSampleMs, 0.5, 16),
      maxSampleMs: safeConfigNumber(config.maxSampleMs, DEFAULT_CONFIG.maxSampleMs, 50, 1000),
      downgradeBudgetRatio: safeConfigNumber(
        config.downgradeBudgetRatio,
        DEFAULT_CONFIG.downgradeBudgetRatio,
        1.02,
        2.5,
      ),
      upgradeBudgetRatio: safeConfigNumber(
        config.upgradeBudgetRatio,
        DEFAULT_CONFIG.upgradeBudgetRatio,
        0.3,
        0.95,
      ),
      downgradeConsecutiveSamples: safeConfigInt(
        config.downgradeConsecutiveSamples,
        DEFAULT_CONFIG.downgradeConsecutiveSamples,
        1,
      ),
      upgradeConsecutiveSamples: safeConfigInt(
        config.upgradeConsecutiveSamples,
        DEFAULT_CONFIG.upgradeConsecutiveSamples,
        1,
      ),
      cooldownSamples: safeConfigInt(config.cooldownSamples, DEFAULT_CONFIG.cooldownSamples, 0),
    };

    this.classification = classifyDeviceTier(this.probe);
    this.targetFps = clampTierToMax(
      this.classification.profile.initialFpsTier,
      this.classification.effectiveMaxFpsTier,
    );
    this.emaFrameMs = fpsToBudgetMs(this.targetFps);
  }

  /** Return the current immutable quality directive without mutating state. */
  getDirective(): AdaptiveQualityDirective {
    const quality = computeScaledQualityForTier(
      this.targetFps,
      this.classification.profile,
      this.classification.nativeDpr,
    );
    return {
      deviceTier: this.classification.deviceTier,
      backend: this.classification.backend,
      fallbackFromWebGpu: this.classification.fallbackFromWebGpu,
      fallbackReason: this.classification.fallbackReason,
      targetFps: this.targetFps,
      frameBudgetMs: Math.round(fpsToBudgetMs(this.targetFps) * 100) / 100,
      raymarchSteps: quality.raymarchSteps,
      interactiveRaymarchSteps: quality.interactiveRaymarchSteps,
      dprScale: quality.dprScale,
      interactiveDprScale: quality.interactiveDprScale,
      emaFrameMs: Math.round(this.emaFrameMs * 100) / 100,
      sampleCount: this.sampleCount,
      transitionCount: this.transitionCount,
      preserveViewState: true,
      resetCamera: false,
      resetOrbit: false,
      resetOverlays: false,
    };
  }

  /** Record a measured frame duration in milliseconds and adapt quality with hysteresis. */
  recordFrame(rawFrameMs: number): FrameStepResult {
    const previousTargetFps = this.targetFps;
    if (!Number.isFinite(rawFrameMs) || rawFrameMs <= 0) {
      return {
        changed: false,
        direction: 'none',
        previousTargetFps,
        directive: this.getDirective(),
      };
    }

    const clampedMs = clampNumber(rawFrameMs, this.config.minSampleMs, this.config.maxSampleMs);
    if (this.sampleCount === 0) {
      this.emaFrameMs = clampedMs;
    } else {
      const a = this.config.emaAlpha;
      this.emaFrameMs = a * clampedMs + (1 - a) * this.emaFrameMs;
    }
    this.sampleCount++;

    if (this.cooldownRemaining > 0) {
      this.cooldownRemaining--;
      this.overBudgetStreak = 0;
      this.underBudgetStreak = 0;
      return {
        changed: false,
        direction: 'none',
        previousTargetFps,
        directive: this.getDirective(),
      };
    }

    const curIdx = tierIndex(this.targetFps);
    const maxAllowedIdx = tierIndex(this.classification.effectiveMaxFpsTier);
    const curBudgetMs = fpsToBudgetMs(this.targetFps);
    const downgradeThresholdMs = curBudgetMs * this.config.downgradeBudgetRatio;

    // Check downgrade condition (moving toward lower FPS tier: 60 -> 30 -> 24).
    // Require both EMA over hysteresis threshold AND current frame over budget so
    // transient GC/tab spikes never trigger a downgrade during healthy recovery frames.
    if (
      curIdx < FPS_TIER_LADDER.length - 1 &&
      this.emaFrameMs > downgradeThresholdMs &&
      clampedMs > curBudgetMs
    ) {
      this.overBudgetStreak++;
      this.underBudgetStreak = 0;
      if (this.overBudgetStreak >= this.config.downgradeConsecutiveSamples) {
        this.targetFps = FPS_TIER_LADDER[curIdx + 1];
        this.overBudgetStreak = 0;
        this.underBudgetStreak = 0;
        this.cooldownRemaining = this.config.cooldownSamples;
        this.transitionCount++;
        return {
          changed: true,
          direction: 'downgrade',
          previousTargetFps,
          directive: this.getDirective(),
        };
      }
      return {
        changed: false,
        direction: 'none',
        previousTargetFps,
        directive: this.getDirective(),
      };
    }

    // Not over budget -> reset downgrade streak
    this.overBudgetStreak = 0;

    // Check upgrade condition (moving toward higher FPS tier: 24 -> 30 -> 60).
    // Require both EMA below hysteresis threshold AND current frame within the higher tier's budget.
    if (curIdx > maxAllowedIdx) {
      const nextHigherFps = FPS_TIER_LADDER[curIdx - 1];
      const nextHigherBudgetMs = fpsToBudgetMs(nextHigherFps);
      const upgradeThresholdMs = nextHigherBudgetMs * Math.max(this.config.upgradeBudgetRatio, DISPLAY_RATE_SLACK);
      if (this.emaFrameMs < upgradeThresholdMs && clampedMs <= nextHigherBudgetMs * DISPLAY_RATE_SLACK) {
        this.underBudgetStreak++;
        if (this.underBudgetStreak >= this.config.upgradeConsecutiveSamples) {
          this.targetFps = nextHigherFps;
          this.underBudgetStreak = 0;
          this.cooldownRemaining = this.config.cooldownSamples;
          this.transitionCount++;
          return {
            changed: true,
            direction: 'upgrade',
            previousTargetFps,
            directive: this.getDirective(),
          };
        }
      } else {
        this.underBudgetStreak = 0;
      }
    } else {
      this.underBudgetStreak = 0;
    }

    return {
      changed: false,
      direction: 'none',
      previousTargetFps,
      directive: this.getDirective(),
    };
  }

  /**
   * Handle runtime WebGPU `device.lost` by seamlessly falling back to WebGL2
   * and re-clamping quality bounds without resetting camera, orbit, or overlays.
   */
  notifyWebGpuDeviceLost(reason?: string): FrameStepResult {
    const previousTargetFps = this.targetFps;
    const prevBackend = this.classification.backend;
    const prevTier = this.classification.deviceTier;

    if (!this.probe.webGpuDeviceLost) {
      this.preLossWebGpuAdapterAvailable = this.probe.webGpuAdapterAvailable;
    }
    this.probe = {
      ...this.probe,
      webGpuDeviceLost: true,
      webGpuAdapterAvailable: false,
    };
    this.classification = classifyDeviceTier(this.probe);
    if (reason && reason.trim()) {
      this.classification = {
        ...this.classification,
        fallbackFromWebGpu: true,
        fallbackReason: reason.trim(),
      };
    }
    this.targetFps = clampTierToMax(
      this.targetFps,
      this.classification.effectiveMaxFpsTier,
    );
    this.overBudgetStreak = 0;
    this.underBudgetStreak = 0;
    this.cooldownRemaining = this.config.cooldownSamples;

    const changed =
      prevBackend !== this.classification.backend ||
      prevTier !== this.classification.deviceTier ||
      previousTargetFps !== this.targetFps;
    if (changed) {
      this.transitionCount++;
    }

    return {
      changed,
      direction: changed ? 'fallback' : 'none',
      previousTargetFps,
      directive: this.getDirective(),
    };
  }

  /**
   * Clear a transient WebGPU device-lost latch (e.g. on iframe reload or explicit user
   * preference reset) and re-evaluate tier/backend classification.
   */
  resetWebGpuDeviceLoss(adapterAvailable?: boolean): FrameStepResult {
    const resolvedAdapter =
      adapterAvailable !== undefined
        ? adapterAvailable
        : this.probe.webGpuDeviceLost
          ? this.preLossWebGpuAdapterAvailable
          : this.probe.webGpuAdapterAvailable;
    this.preLossWebGpuAdapterAvailable = undefined;
    return this.updateProbe({
      webGpuDeviceLost: false,
      webGpuAdapterAvailable: resolvedAdapter,
    });
  }

  /**
   * Update runtime hardware/capability probe details (e.g. async WebGPU adapter
   * discovery or WebGL2 telemetry `UNMASKED_RENDERER_WEBGL`) without resetting
   * camera, orbit, or overlays.
   */
  updateProbe(patch: Partial<DeviceCapabilityProbe>): FrameStepResult {
    const previousTargetFps = this.targetFps;
    const prevDirective = this.getDirective();

    const nextPatch: Partial<DeviceCapabilityProbe> = { ...patch };
    if (nextPatch.webGpuDeviceLost === false) {
      if (nextPatch.webGpuAdapterAvailable === undefined && this.probe.webGpuDeviceLost) {
        nextPatch.webGpuAdapterAvailable = this.preLossWebGpuAdapterAvailable;
      }
      this.preLossWebGpuAdapterAvailable = undefined;
      this.cooldownRemaining = 0;
    }

    this.probe = { ...this.probe, ...nextPatch };
    this.classification = classifyDeviceTier(this.probe);

    const tierChanged = prevDirective.deviceTier !== this.classification.deviceTier;
    const initialForTier = clampTierToMax(
      this.classification.profile.initialFpsTier,
      this.classification.effectiveMaxFpsTier,
    );
    if (tierChanged && this.sampleCount === 0) {
      this.targetFps = initialForTier;
      this.emaFrameMs = fpsToBudgetMs(this.targetFps);
    } else if (
      tierChanged &&
      this.sampleCount <= 1 &&
      tierIndex(this.targetFps) < tierIndex(initialForTier)
    ) {
      this.targetFps = initialForTier;
    } else {
      this.targetFps = clampTierToMax(
        this.targetFps,
        this.classification.effectiveMaxFpsTier,
      );
    }
    this.overBudgetStreak = 0;
    this.underBudgetStreak = 0;

    const nextDirective = this.getDirective();
    const changed =
      prevDirective.deviceTier !== nextDirective.deviceTier ||
      prevDirective.backend !== nextDirective.backend ||
      prevDirective.fallbackFromWebGpu !== nextDirective.fallbackFromWebGpu ||
      prevDirective.targetFps !== nextDirective.targetFps ||
      prevDirective.raymarchSteps !== nextDirective.raymarchSteps ||
      prevDirective.dprScale !== nextDirective.dprScale;
    if (changed) {
      this.transitionCount++;
    }

    return {
      changed,
      direction: changed ? 'reconfigure' : 'none',
      previousTargetFps,
      directive: nextDirective,
    };
  }

  /**
   * Update runtime user preferences (`rendererPreference`, `fpsCap`, `powerSaveMode`,
   * `devicePixelRatio`) without resetting camera, orbit, or overlays.
   */
  updatePreferences(
    patch: Pick<
      DeviceCapabilityProbe,
      'rendererPreference' | 'fpsCap' | 'powerSaveMode' | 'devicePixelRatio' | 'rendererString'
    >,
  ): FrameStepResult {
    const shouldClearLoss =
      Boolean(this.probe.webGpuDeviceLost) &&
      (patch.rendererPreference === 'webgpu' ||
        (patch.rendererPreference === 'auto' && this.probe.rendererPreference !== 'auto'));
    if (shouldClearLoss) {
      return this.updateProbe({
        ...patch,
        webGpuDeviceLost: false,
      });
    }
    return this.updateProbe(patch);
  }
}
