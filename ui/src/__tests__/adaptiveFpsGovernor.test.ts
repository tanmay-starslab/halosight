import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AdaptiveFpsGovernor,
  DEVICE_TIER_PROFILES,
  GLOBAL_MAX_DPR,
  GLOBAL_MAX_RAYMARCH_STEPS,
  GLOBAL_MIN_DPR,
  GLOBAL_MIN_RAYMARCH_STEPS,
  clampDprScale,
  clampRaymarchSteps,
  classifyDeviceTier,
  probeWebGpuAdapter,
  probeWebGpuWithFallback,
  type AdaptiveQualityDirective,
} from '../lib/adaptiveFpsGovernor.ts';

const REPO_ROOT = resolve(process.cwd(), '..');

describe('Wave 88D Adaptive Device-Tier & 60/30/24 FPS Governor', () => {
  describe('device-tier classification', () => {
    test('classifies discrete WebGPU hardware as webgpu-high', () => {
      const c = classifyDeviceTier({
        hasWebGpu: true,
        webGpuAdapterAvailable: true,
        rendererString: 'NVIDIA GeForce RTX 4080',
        hardwareConcurrency: 16,
        deviceMemoryGb: 32,
        devicePixelRatio: 2,
      });

      assert.equal(c.deviceTier, 'webgpu-high');
      assert.equal(c.backend, 'webgpu');
      assert.equal(c.fallbackFromWebGpu, false);
      assert.equal(c.fallbackReason, null);
      assert.equal(c.effectiveMaxFpsTier, 60);
    });

    test('classifies discrete GPU without WebGPU as webgl2-desktop', () => {
      const c = classifyDeviceTier({
        hasWebGpu: false,
        rendererString: 'AMD Radeon RX 7800 XT',
        hardwareConcurrency: 12,
        deviceMemoryGb: 16,
        devicePixelRatio: 1.5,
      });

      assert.equal(c.deviceTier, 'webgl2-desktop');
      assert.equal(c.backend, 'webgl2');
      assert.equal(c.effectiveMaxFpsTier, 60);
    });

    test('classifies integrated laptop GPU as webgl2-integrated', () => {
      const c = classifyDeviceTier({
        hasWebGpu: false,
        rendererString: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)',
        hardwareConcurrency: 8,
        deviceMemoryGb: 8,
        devicePixelRatio: 2,
      });

      assert.equal(c.deviceTier, 'webgl2-integrated');
      assert.equal(c.backend, 'webgl2');
      assert.equal(c.profile.initialFpsTier, 30);
      assert.equal(c.effectiveMaxFpsTier, 60);
    });

    test('classifies integrated laptop GPU with WebGPU enabled as webgl2-integrated, not webgpu-high', () => {
      const c = classifyDeviceTier({
        hasWebGpu: true,
        webGpuAdapterAvailable: true,
        rendererString: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)',
        hardwareConcurrency: 8,
        deviceMemoryGb: 16,
        devicePixelRatio: 2,
      });

      assert.equal(c.deviceTier, 'webgl2-integrated');
      assert.equal(c.profile.initialFpsTier, 30);
    });

    test('classifies software renderer, performance caveat, or low-core/power-save device as low-power', () => {
      const sw = classifyDeviceTier({
        hasWebGpu: true,
        webGpuAdapterAvailable: true,
        rendererString: 'Google SwiftShader',
        hardwareConcurrency: 8,
        deviceMemoryGb: 8,
      });
      assert.equal(sw.deviceTier, 'low-power');
      assert.equal(sw.backend, 'webgl2');
      assert.equal(sw.fallbackFromWebGpu, true);
      assert.ok(sw.fallbackReason);

      const caveat = classifyDeviceTier({
        hasWebGpu: false,
        majorPerformanceCaveat: true,
        rendererString: 'llvmpipe (LLVM 15.0.7)',
      });
      assert.equal(caveat.deviceTier, 'low-power');
      assert.equal(caveat.profile.initialFpsTier, 24);
      assert.equal(caveat.effectiveMaxFpsTier, 30);

      const constrained = classifyDeviceTier({
        hasWebGpu: false,
        hardwareConcurrency: 2,
        deviceMemoryGb: 2,
        isMobile: true,
      });
      assert.equal(constrained.deviceTier, 'low-power');
      assert.equal(constrained.backend, 'webgl2');
    });
  });

  describe('WebGPU -> WebGL2 automatic fallback detection', () => {
    test('falls back cleanly to WebGL2 when WebGPU adapter is unavailable', () => {
      const c = classifyDeviceTier({
        hasWebGpu: true,
        webGpuAdapterAvailable: false,
        rendererString: 'NVIDIA GeForce RTX 3070',
        hardwareConcurrency: 8,
        deviceMemoryGb: 16,
      });

      assert.equal(c.backend, 'webgl2');
      assert.equal(c.deviceTier, 'webgl2-desktop');
      assert.equal(c.fallbackFromWebGpu, true);
      assert.match(c.fallbackReason ?? '', /adapter unavailable/i);
    });

    test('falls back cleanly when user prefers webgpu but navigator.gpu is absent', () => {
      const c = classifyDeviceTier({
        hasWebGpu: false,
        rendererPreference: 'webgpu',
        rendererString: 'Apple M3 Pro',
        hardwareConcurrency: 12,
        deviceMemoryGb: 18,
      });

      assert.equal(c.backend, 'webgl2');
      assert.equal(c.deviceTier, 'webgl2-desktop');
      assert.equal(c.fallbackFromWebGpu, true);
      assert.match(c.fallbackReason ?? '', /navigator\.gpu unavailable/i);
    });

    test('falls back cleanly on runtime WebGPU device.lost without resetting view state', () => {
      const gov = new AdaptiveFpsGovernor({
        hasWebGpu: true,
        webGpuAdapterAvailable: true,
        rendererString: 'NVIDIA GeForce RTX 4090',
        hardwareConcurrency: 16,
        deviceMemoryGb: 32,
        devicePixelRatio: 2,
      });

      const before = gov.getDirective();
      assert.equal(before.backend, 'webgpu');
      assert.equal(before.deviceTier, 'webgpu-high');
      assert.equal(before.raymarchSteps, 128);

      const res = gov.notifyWebGpuDeviceLost('GPUDevice lost: driver reset');
      assert.equal(res.changed, true);
      assert.equal(res.direction, 'fallback');
      assert.equal(res.directive.backend, 'webgl2');
      assert.equal(res.directive.deviceTier, 'webgl2-desktop');
      assert.equal(res.directive.fallbackFromWebGpu, true);
      assert.equal(res.directive.fallbackReason, 'GPUDevice lost: driver reset');
      assert.ok(res.directive.raymarchSteps <= DEVICE_TIER_PROFILES['webgl2-desktop'].maxSteps);
      assert.equal(res.directive.preserveViewState, true);
      assert.equal(res.directive.resetCamera, false);
      assert.equal(res.directive.resetOrbit, false);
      assert.equal(res.directive.resetOverlays, false);
    });

    test('probeWebGpuWithFallback never throws when navigator.gpu.requestAdapter rejects or returns null', async () => {
      const originalNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      try {
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            hardwareConcurrency: 8,
            userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
            gpu: {
              requestAdapter: async () => {
                throw new Error('blocked in sandbox');
              },
            },
          },
        });
        const resRejected = await probeWebGpuWithFallback({ rendererString: 'NVIDIA GeForce RTX 3060' });
        assert.equal(resRejected.backend, 'webgl2');
        assert.equal(resRejected.fallbackFromWebGpu, true);

        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            hardwareConcurrency: 8,
            userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
            gpu: {
              requestAdapter: async () => null,
            },
          },
        });
        const resNull = await probeWebGpuWithFallback({ rendererString: 'NVIDIA GeForce RTX 3060' });
        assert.equal(resNull.backend, 'webgl2');
        assert.equal(resNull.fallbackFromWebGpu, true);
      } finally {
        if (originalNav) {
          Object.defineProperty(globalThis, 'navigator', originalNav);
        } else {
          delete (globalThis as Record<string, unknown>).navigator;
        }
      }
    });
  });

  describe('EMA + hysteresis stability under frame spikes and sustained load', () => {
    test('transient frame spikes do NOT trigger downgrade or thrashing', () => {
      const gov = new AdaptiveFpsGovernor(
        {
          hasWebGpu: true,
          webGpuAdapterAvailable: true,
          rendererString: 'NVIDIA GeForce RTX 4080',
          devicePixelRatio: 2,
        },
        {
          emaAlpha: 0.15,
          downgradeConsecutiveSamples: 8,
          cooldownSamples: 12,
        },
      );

      // Warm up with smooth 12ms frames (60 FPS budget = 16.67ms)
      for (let i = 0; i < 20; i++) {
        const step = gov.recordFrame(12);
        assert.equal(step.changed, false);
      }
      assert.equal(gov.getDirective().targetFps, 60);

      // Inject isolated 150ms GC spike followed by smooth 12ms frames
      gov.recordFrame(150);
      for (let i = 0; i < 20; i++) {
        const step = gov.recordFrame(12);
        assert.equal(step.changed, false, `unexpected transition on recovery frame ${i}`);
      }
      assert.equal(gov.getDirective().targetFps, 60);
      assert.equal(gov.getDirective().transitionCount, 0);

      // Inject 2 consecutive 200ms spikes followed by smooth 12ms frames
      gov.recordFrame(200);
      gov.recordFrame(200);
      for (let i = 0; i < 25; i++) {
        const step = gov.recordFrame(12);
        assert.equal(step.changed, false, `unexpected transition after double spike on frame ${i}`);
      }
      assert.equal(gov.getDirective().targetFps, 60);
      assert.equal(gov.getDirective().transitionCount, 0);
    });

    test('sustained slow frames downgrade cleanly 60 -> 30 -> 24 FPS and recover 24 -> 30 -> 60 FPS with hysteresis', () => {
      const gov = new AdaptiveFpsGovernor(
        {
          hasWebGpu: true,
          webGpuAdapterAvailable: true,
          rendererString: 'NVIDIA GeForce RTX 4070',
          devicePixelRatio: 2,
        },
        {
          emaAlpha: 0.25,
          downgradeConsecutiveSamples: 6,
          upgradeConsecutiveSamples: 12,
          cooldownSamples: 6,
        },
      );

      const initial = gov.getDirective();
      assert.equal(initial.targetFps, 60);

      // Drive sustained 28ms frames -> should downgrade 60 -> 30 FPS
      let downgradedTo30 = false;
      for (let i = 0; i < 25; i++) {
        const step = gov.recordFrame(28);
        if (step.changed && step.directive.targetFps === 30) {
          downgradedTo30 = true;
          assert.equal(step.direction, 'downgrade');
          assert.equal(step.previousTargetFps, 60);
        }
      }
      assert.equal(downgradedTo30, true, 'expected downgrade to 30 FPS under 28ms load');
      const at30 = gov.getDirective();
      assert.equal(at30.targetFps, 30);
      assert.ok(at30.raymarchSteps < initial.raymarchSteps, 'steps should scale down at 30 FPS');
      assert.ok(at30.dprScale < initial.dprScale, 'DPR should scale down at 30 FPS');

      // Drive sustained 52ms frames -> should downgrade 30 -> 24 FPS
      let downgradedTo24 = false;
      for (let i = 0; i < 30; i++) {
        const step = gov.recordFrame(52);
        if (step.changed && step.directive.targetFps === 24) {
          downgradedTo24 = true;
          assert.equal(step.direction, 'downgrade');
          assert.equal(step.previousTargetFps, 30);
        }
      }
      assert.equal(downgradedTo24, true, 'expected downgrade to 24 FPS under 52ms load');
      const at24 = gov.getDirective();
      assert.equal(at24.targetFps, 24);
      assert.ok(at24.raymarchSteps < at30.raymarchSteps, 'steps should scale down further at 24 FPS');
      assert.ok(at24.dprScale < at30.dprScale, 'DPR should scale down further at 24 FPS');

      // Drive sustained 20ms frames -> below 30 FPS upgrade threshold (25ms), should upgrade 24 -> 30 FPS
      let upgradedTo30 = false;
      for (let i = 0; i < 40; i++) {
        const step = gov.recordFrame(20);
        if (step.changed && step.directive.targetFps === 30) {
          upgradedTo30 = true;
          assert.equal(step.direction, 'upgrade');
          assert.equal(step.previousTargetFps, 24);
        }
      }
      assert.equal(upgradedTo30, true, 'expected upgrade from 24 -> 30 FPS under 20ms load');
      assert.equal(gov.getDirective().targetFps, 30);

      // Stay at 20ms -> MUST NOT oscillate up to 60 FPS (upgrade threshold for 60 FPS is 12.5ms)
      const transitionsAt30 = gov.getDirective().transitionCount;
      for (let i = 0; i < 40; i++) {
        const step = gov.recordFrame(20);
        assert.equal(step.changed, false);
      }
      assert.equal(gov.getDirective().transitionCount, transitionsAt30);

      // Drive sustained 9ms frames -> should upgrade 30 -> 60 FPS
      let upgradedTo60 = false;
      for (let i = 0; i < 40; i++) {
        const step = gov.recordFrame(9);
        if (step.changed && step.directive.targetFps === 60) {
          upgradedTo60 = true;
          assert.equal(step.direction, 'upgrade');
          assert.equal(step.previousTargetFps, 30);
        }
      }
      assert.equal(upgradedTo60, true, 'expected upgrade from 30 -> 60 FPS under 9ms load');
      assert.equal(gov.getDirective().targetFps, 60);
    });

    test('borderline jitter around 18-21ms does not oscillate after settling at 30 FPS', () => {
      const gov = new AdaptiveFpsGovernor({
        hasWebGpu: false,
        rendererString: 'NVIDIA GeForce GTX 1660',
        devicePixelRatio: 1.5,
      });

      // Alternate 18ms and 22ms frames for 120 frames
      let transitions = 0;
      for (let i = 0; i < 120; i++) {
        const ms = i % 2 === 0 ? 18 : 22;
        const step = gov.recordFrame(ms);
        if (step.changed) transitions++;
      }

      // Should at most downgrade once (60 -> 30) and never bounce back and forth
      assert.ok(transitions <= 1, `expected <= 1 transition under borderline jitter, got ${transitions}`);
      assert.equal(gov.getDirective().targetFps, 30);
    });

    test('ignores NaN, Infinity, and non-positive frame durations', () => {
      const gov = new AdaptiveFpsGovernor({
        hasWebGpu: false,
        rendererString: 'NVIDIA GeForce RTX 3060',
      });
      const before = gov.getDirective();
      for (const bad of [NaN, Infinity, -Infinity, 0, -5]) {
        const step = gov.recordFrame(bad);
        assert.equal(step.changed, false);
      }
      assert.equal(gov.getDirective().sampleCount, before.sampleCount);
      assert.equal(gov.getDirective().emaFrameMs, before.emaFrameMs);
    });
  });

  describe('DPR and raymarch step clamping bounds & preferences', () => {
    test('clampRaymarchSteps and clampDprScale enforce tier and global bounds', () => {
      for (const profile of Object.values(DEVICE_TIER_PROFILES)) {
        assert.equal(clampRaymarchSteps(-100, profile), Math.max(GLOBAL_MIN_RAYMARCH_STEPS, profile.minSteps));
        assert.equal(clampRaymarchSteps(9999, profile), Math.min(GLOBAL_MAX_RAYMARCH_STEPS, profile.maxSteps));
        assert.equal(clampRaymarchSteps(NaN, profile), Math.max(GLOBAL_MIN_RAYMARCH_STEPS, profile.minSteps));

        const loDpr = clampDprScale(0.01, profile, 2.0);
        const hiDpr = clampDprScale(8.0, profile, 3.0);
        assert.ok(loDpr >= GLOBAL_MIN_DPR && loDpr >= profile.minDpr);
        assert.ok(hiDpr <= GLOBAL_MAX_DPR && hiDpr <= profile.maxDpr);

        // Never upscale above native DPR (e.g. 1.0x display)
        const native1Dpr = clampDprScale(2.0, profile, 1.0);
        assert.ok(native1Dpr <= 1.0, `DPR ${native1Dpr} exceeded nativeDpr 1.0 for tier ${profile.tier}`);
      }
    });

    test('respects fpsCap and powerSaveMode without exceeding bounds', () => {
      const gov = new AdaptiveFpsGovernor({
        hasWebGpu: true,
        webGpuAdapterAvailable: true,
        rendererString: 'NVIDIA GeForce RTX 4080',
        devicePixelRatio: 2,
        fpsCap: 30,
      });

      assert.equal(gov.getDirective().targetFps, 30);

      // Even with super-fast 5ms frames, governor must never exceed fpsCap = 30
      for (let i = 0; i < 60; i++) {
        gov.recordFrame(5);
      }
      assert.equal(gov.getDirective().targetFps, 30);

      // Toggling powerSaveMode shifts to low-power / WebGL2 and caps quality cleanly
      const ps = gov.updatePreferences({ powerSaveMode: true });
      assert.equal(ps.changed, true);
      assert.equal(ps.directive.deviceTier, 'low-power');
      assert.equal(ps.directive.backend, 'webgl2');
      assert.ok(ps.directive.raymarchSteps >= GLOBAL_MIN_RAYMARCH_STEPS);
      assert.ok(ps.directive.dprScale >= GLOBAL_MIN_DPR && ps.directive.dprScale <= 1.0);
      assert.ok(ps.directive.interactiveRaymarchSteps <= ps.directive.raymarchSteps);
      assert.ok(ps.directive.interactiveDprScale <= ps.directive.dprScale);
    });
  });

  describe('view-state preservation invariants', () => {
    test('quality transitions and WebGPU fallback never mutate camera, orbit, or user overlays', () => {
      const viewState = {
        cameraPos: [42.5, -18.2, 110.0],
        cameraTarget: [1.0, 2.0, -0.5],
        autoOrbit: true,
        overlays: {
          virialShell: true,
          sightlines: true,
          starParticles: true,
          dustLanes: false,
        },
      };
      const snapshot = structuredClone(viewState);

      const gov = new AdaptiveFpsGovernor(
        {
          hasWebGpu: true,
          webGpuAdapterAvailable: true,
          rendererString: 'NVIDIA GeForce RTX 4080',
          devicePixelRatio: 2,
        },
        {
          emaAlpha: 0.3,
          downgradeConsecutiveSamples: 4,
          upgradeConsecutiveSamples: 8,
          cooldownSamples: 2,
        },
      );

      const assertPreserved = (d: AdaptiveQualityDirective) => {
        assert.equal(d.preserveViewState, true);
        assert.equal(d.resetCamera, false);
        assert.equal(d.resetOrbit, false);
        assert.equal(d.resetOverlays, false);
        assert.deepEqual(viewState, snapshot);
      };

      assertPreserved(gov.getDirective());
      for (let i = 0; i < 20; i++) assertPreserved(gov.recordFrame(48).directive);
      assertPreserved(gov.notifyWebGpuDeviceLost('device lost').directive);
      assertPreserved(gov.updatePreferences({ powerSaveMode: true }).directive);
      assertPreserved(gov.updatePreferences({ powerSaveMode: false, fpsCap: 60 }).directive);
      for (let i = 0; i < 25; i++) assertPreserved(gov.recordFrame(8).directive);
    });
  });

  describe('runtime GPU identity discovery & unified3d wiring parity', () => {
    test('updateProbe reclassifies unknown initial GPU to integrated/low-power and adopts initialFpsTier', () => {
      const gov = new AdaptiveFpsGovernor({
        hasWebGpu: true,
        hardwareConcurrency: 8,
        deviceMemoryGb: 16,
        devicePixelRatio: 2,
      });
      assert.equal(gov.getDirective().deviceTier, 'webgpu-high');
      assert.equal(gov.getDirective().targetFps, 60);

      const integratedRes = gov.updateProbe({
        webGpuAdapterAvailable: true,
        rendererString: 'Intel(R) UHD Graphics 630',
      });
      assert.equal(integratedRes.changed, true);
      assert.equal(integratedRes.directive.deviceTier, 'webgl2-integrated');
      assert.equal(integratedRes.directive.targetFps, 30);
      assert.equal(integratedRes.directive.preserveViewState, true);
      assert.equal(integratedRes.directive.resetCamera, false);
      assert.equal(integratedRes.directive.resetOrbit, false);
      assert.equal(integratedRes.directive.resetOverlays, false);

      const swRes = gov.updateProbe({
        rendererString: 'Google SwiftShader',
      });
      assert.equal(swRes.changed, true);
      assert.equal(swRes.directive.deviceTier, 'low-power');
      assert.equal(swRes.directive.backend, 'webgl2');
      assert.equal(swRes.directive.targetFps, 24);
    });

    test('probeWebGpuAdapter extracts adapter description and never throws', async () => {
      const originalNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      try {
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            hardwareConcurrency: 8,
            userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
            gpu: {
              requestAdapter: async () => ({
                info: { description: 'Intel(R) Iris(R) Xe Graphics' },
              }),
            },
          },
        });
        const probed = await probeWebGpuAdapter();
        assert.equal(probed.hasWebGpu, true);
        assert.equal(probed.webGpuAdapterAvailable, true);
        assert.equal(probed.rendererString, 'Intel(R) Iris(R) Xe Graphics');
      } finally {
        if (originalNav) {
          Object.defineProperty(globalThis, 'navigator', originalNav);
        } else {
          delete (globalThis as Record<string, unknown>).navigator;
        }
      }
    });

    test('Viewport3D, unified3d iframe, and viewer3d wire initial directive, telemetry identity, and adaptive handler', () => {
      const viewportSrc = readFileSync(
        resolve(REPO_ROOT, 'ui/src/components/Viewport3D.ts'),
        'utf8',
      );
      const unifiedSrc = readFileSync(
        resolve(REPO_ROOT, 'portals/unified3d/index.html'),
        'utf8',
      );
      const viewerSrc = readFileSync(
        resolve(REPO_ROOT, 'portals/cgm/js/viewer3d.js'),
        'utf8',
      );

      assert.match(viewportSrc, /probeWebGpuAdapter\(/);
      assert.match(viewportSrc, /this\.fpsGovernor\.updateProbe\(\{\s*rendererString:\s*trimmedRenderer\s*\}\)/);
      assert.match(viewportSrc, /type:\s*'cgs:set-adaptive-quality',\s*\.\.\.this\.fpsGovernor\.getDirective\(\)/);
      assert.match(viewportSrc, /msg\.type === 'cgs:webgpu-device-lost'/);

      assert.match(unifiedSrc, /msg\.type === "cgs:set-adaptive-quality"/);
      assert.match(unifiedSrc, /applyAdaptiveQuality3D\(msg\)/);
      assert.match(unifiedSrc, /viewer\?\.setAdaptiveQuality\?\.\(adaptiveQualityState\)/);
      assert.match(unifiedSrc, /type:\s*"cgs:webgpu-device-lost"/);

      assert.match(viewerSrc, /function setAdaptiveQuality\(directive\)/);
      assert.match(viewerSrc, /setAdaptiveQuality,\s*getAdaptiveQuality:/);
    });
  });
});
