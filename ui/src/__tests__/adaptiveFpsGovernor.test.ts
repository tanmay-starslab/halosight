import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error -- plain JS portal module without type declarations
import { createStudioHostBridge, createTelemetryTracker } from '../../../portals/shared/js/studioHostBridge.js';
import { Viewport3D } from '../components/Viewport3D.ts';
import { settingsStore } from '../state/settingsStore.ts';
import { store } from '../state/store.ts';
import { withDom } from '../test/domHarness.ts';
import {
  AdaptiveFpsGovernor,
  DEVICE_TIER_PROFILES,
  GLOBAL_MAX_DPR,
  GLOBAL_MAX_RAYMARCH_STEPS,
  GLOBAL_MIN_DPR,
  GLOBAL_MIN_RAYMARCH_STEPS,
  clampDprScale,
  clampNumber,
  clampRaymarchSteps,
  classifyDeviceTier,
  probeBrowserDeviceCapabilities,
  probeWebGpuAdapter,
  probeWebGpuWithFallback,
  type AdaptiveQualityDirective,
} from '../lib/adaptiveFpsGovernor.ts';
import { webGpuText } from '../lib/gpuTierInfo.ts';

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

      const lavapipe = classifyDeviceTier({
        hasWebGpu: true,
        webGpuAdapterAvailable: true,
        rendererString: 'llvmpipe / lavapipe (LLVM 17.0.6)',
        hardwareConcurrency: 16,
        deviceMemoryGb: 32,
      });
      assert.equal(lavapipe.deviceTier, 'low-power');
      assert.equal(lavapipe.backend, 'webgl2');
      assert.equal(lavapipe.fallbackFromWebGpu, true);

      const lavapipeOnly = classifyDeviceTier({
        hasWebGpu: true,
        webGpuAdapterAvailable: true,
        rendererString: 'Vulkan lavapipe',
        hardwareConcurrency: 16,
        deviceMemoryGb: 32,
      });
      assert.equal(lavapipeOnly.deviceTier, 'low-power');
      assert.equal(lavapipeOnly.backend, 'webgl2');
      assert.equal(lavapipeOnly.fallbackFromWebGpu, true);

      const noWebGl2 = classifyDeviceTier({
        hasWebGpu: false,
        hasWebGl2: false,
        rendererString: 'NVIDIA GeForce RTX 4080',
        hardwareConcurrency: 16,
        deviceMemoryGb: 32,
      });
      assert.equal(noWebGl2.deviceTier, 'low-power');
      assert.equal(noWebGl2.backend, 'webgl2');
      assert.equal(noWebGl2.effectiveMaxFpsTier, 30);
      assert.match(noWebGl2.fallbackReason ?? '', /WebGL2 unavailable/i);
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

    test('recovers from notifyWebGpuDeviceLost via resetWebGpuDeviceLoss and explicit preference changes', () => {
      const gov = new AdaptiveFpsGovernor({
        hasWebGpu: true,
        webGpuAdapterAvailable: true,
        rendererPreference: 'auto',
        rendererString: 'NVIDIA GeForce RTX 4090',
        hardwareConcurrency: 16,
        deviceMemoryGb: 32,
        devicePixelRatio: 2,
      });

      assert.equal(gov.getDirective().backend, 'webgpu');
      const lost = gov.notifyWebGpuDeviceLost('transient TDR reset');
      assert.equal(lost.changed, true);
      assert.equal(lost.directive.backend, 'webgl2');
      assert.equal(lost.directive.deviceTier, 'webgl2-desktop');

      // Unrelated cap change should not clear the device-lost latch
      const capChange = gov.updatePreferences({ fpsCap: 30 });
      assert.equal(capChange.directive.backend, 'webgl2');

      // Explicit rendererPreference: 'webgpu' clears device-lost latch and restores WebGPU
      const prefWebGpu = gov.updatePreferences({ rendererPreference: 'webgpu', fpsCap: 60 });
      assert.equal(prefWebGpu.changed, true);
      assert.equal(prefWebGpu.directive.backend, 'webgpu');
      assert.equal(prefWebGpu.directive.deviceTier, 'webgpu-high');
      assert.equal(prefWebGpu.directive.fallbackFromWebGpu, false);

      // Re-lose, switch to webgl2 then back to auto -> recovers WebGPU
      gov.notifyWebGpuDeviceLost('transient loss 2');
      assert.equal(gov.getDirective().backend, 'webgl2');
      gov.updatePreferences({ rendererPreference: 'webgl2' });
      const backToAuto = gov.updatePreferences({ rendererPreference: 'auto' });
      assert.equal(backToAuto.changed, true);
      assert.equal(backToAuto.directive.backend, 'webgpu');

      // Explicit resetWebGpuDeviceLoss() (used on iframe reload) also clears latch
      gov.notifyWebGpuDeviceLost('transient loss 3');
      assert.equal(gov.getDirective().backend, 'webgl2');
      const resetRes = gov.resetWebGpuDeviceLoss();
      assert.equal(resetRes.changed, true);
      assert.equal(resetRes.directive.backend, 'webgpu');
      assert.equal(resetRes.directive.deviceTier, 'webgpu-high');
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
      for (const bad of [NaN, Infinity, -Infinity, 0, -0, -5]) {
        const step = gov.recordFrame(bad);
        assert.equal(step.changed, false);
      }
      assert.equal(gov.getDirective().sampleCount, before.sampleCount);
      assert.equal(gov.getDirective().emaFrameMs, before.emaFrameMs);
    });

    test('clamps huge tab-switch spikes and survives non-finite GovernorConfig values', () => {
      const gov = new AdaptiveFpsGovernor(
        {
          hasWebGpu: true,
          webGpuAdapterAvailable: true,
          rendererString: 'NVIDIA GeForce RTX 4080',
        },
        {
          emaAlpha: Number.NaN,
          minSampleMs: Number.NaN,
          maxSampleMs: Number.POSITIVE_INFINITY,
          downgradeBudgetRatio: Number.NaN,
          upgradeBudgetRatio: Number.NaN,
          downgradeConsecutiveSamples: Number.NaN,
          upgradeConsecutiveSamples: Number.POSITIVE_INFINITY,
          cooldownSamples: Number.POSITIVE_INFINITY,
        },
      );
      for (let i = 0; i < 10; i++) {
        assert.equal(gov.recordFrame(12).changed, false);
      }
      // Single huge tab-switch spike clamps to maxSampleMs (250 ms) and does not downgrade
      const spike = gov.recordFrame(60_000);
      assert.equal(spike.changed, false);
      assert.ok(spike.directive.emaFrameMs <= 250);
      assert.equal(gov.recordFrame(12).changed, false);

      // Sustained slow frames still downgrade (proves NaN/Infinity config did not freeze governor)
      let downgraded = false;
      for (let i = 0; i < 40; i++) {
        if (gov.recordFrame(40).changed) {
          downgraded = true;
          break;
        }
      }
      assert.equal(downgraded, true);
      assert.equal(gov.getDirective().targetFps, 30);
    });

    test('resetWebGpuDeviceLoss restores WebGPU even when webGpuAdapterAvailable was initially omitted', () => {
      const gov = new AdaptiveFpsGovernor({
        hasWebGpu: true,
        rendererString: 'NVIDIA GeForce RTX 4090',
        hardwareConcurrency: 16,
        deviceMemoryGb: 32,
      });
      assert.equal(gov.getDirective().backend, 'webgpu');
      gov.notifyWebGpuDeviceLost('driver reset');
      assert.equal(gov.getDirective().backend, 'webgl2');
      const recovered = gov.resetWebGpuDeviceLoss();
      assert.equal(recovered.changed, true);
      assert.equal(recovered.directive.backend, 'webgpu');
      assert.equal(recovered.directive.deviceTier, 'webgpu-high');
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
      assert.equal(clampNumber(Number.NaN, 1, 5), 1);
      assert.equal(clampNumber(Number.NEGATIVE_INFINITY, 1, 5), 1);
      assert.equal(clampNumber(Number.POSITIVE_INFINITY, 1, 5), 5);
      assert.equal(clampNumber(3, 5, 1), 5);

      const origWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
      try {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: { devicePixelRatio: Number.POSITIVE_INFINITY },
        });
        assert.equal(probeBrowserDeviceCapabilities().devicePixelRatio, 1);
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: { devicePixelRatio: -2 },
        });
        assert.equal(probeBrowserDeviceCapabilities().devicePixelRatio, 1);
      } finally {
        if (origWin) {
          Object.defineProperty(globalThis, 'window', origWin);
        } else {
          delete (globalThis as Record<string, unknown>).window;
        }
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

        // A software adapter counts as none, whichever object carries the flag.
        for (const adapter of [
          { info: { vendor: 'google', isFallbackAdapter: true } },
          { info: { vendor: 'google' }, isFallbackAdapter: true },
        ]) {
          (navigator as unknown as { gpu: object }).gpu = { requestAdapter: async () => adapter };
          const res = await probeWebGpuAdapter();
          assert.equal(res.hasWebGpu, true);
          assert.equal(res.webGpuAdapterAvailable, false);
        }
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

    test('createTelemetryTracker reports true frame interval (avgDt), resets across idle gaps, and downgrades Viewport3D under GPU-bound 50ms intervals with 1ms JS draw()', async () => {
      const prevSettings = { ...settingsStore.get() };
      const originalNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

      await withDom(
        async ({ window, document }) => {
          Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: {
              hardwareConcurrency: 16,
              deviceMemory: 32,
              userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
              gpu: {
                requestAdapter: async () => ({
                  info: { description: 'NVIDIA GeForce RTX 4080' },
                }),
              },
            },
          });

          settingsStore.update({
            rendererPreference: 'auto',
            fpsCap: 60,
            powerSaveMode: false,
          });

          const vp = new Viewport3D();
          document.body.appendChild(vp.el);
          const iframe = vp.el.querySelector('iframe') as HTMLIFrameElement;
          iframe.setAttribute('src', 'http://localhost:5173/portals/unified3d/index.html');

          const posted: Array<Record<string, unknown>> = [];
          const trustedWin = {
            postMessage: (payload: Record<string, unknown>) => posted.push(payload),
          } as unknown as any;
          Object.defineProperty(iframe, 'contentWindow', { value: trustedWin, configurable: true });

          try {
            // Wait for initial async probeWebGpuAdapter microtask
            await new Promise((r) => setTimeout(r, 10));

            // Bring iframe ready -> emits initial cgs:set-adaptive-quality at 60 FPS
            window.dispatchEvent(
              new window.MessageEvent('message', {
                origin: 'http://localhost:5173',
                source: trustedWin,
                data: { type: 'cgs-unified3d-ready' },
              }),
            );

            const initialDirective = posted.filter((m) => m.type === 'cgs:set-adaptive-quality').at(-1);
            assert.ok(initialDirective);
            assert.equal(initialDirective.targetFps, 60);
            assert.equal(initialDirective.backend, 'webgpu');

            // Wire studioHostBridge with deterministic 50ms frame clock while draw() takes only 1ms JS CPU time
            let simNowMs = 1000;
            const bridge = createStudioHostBridge({
              getViewer: () => ({
                renderer: {
                  getContext: () => ({
                    getExtension: () => null,
                    getParameter: () => 'NVIDIA GeForce RTX 4080',
                    RENDERER: 1,
                  }),
                },
              }),
              now: () => simNowMs,
              postToParent: (msg: Record<string, unknown>) => {
                window.dispatchEvent(
                  new window.MessageEvent('message', {
                    origin: 'http://localhost:5173',
                    source: trustedWin,
                    data: msg,
                  }),
                );
              },
              isCancelled: () => false,
            });

            bridge.handleStudioMessage({ type: 'cgs:telemetry-subscribe', enabled: true });

            // Single isolated static frame (1ms JS submit) must NOT downgrade or falsely drive governor
            simNowMs += 50;
            bridge.recordTelemetryFrame(1.0);

            // Simulate 1.5s of GPU-bound rendering: 50ms frame intervals (20 FPS) with 1ms JS draw duration
            for (let i = 0; i < 30; i++) {
              simNowMs += 50;
              bridge.recordTelemetryFrame(1.0);
            }

            const directives = posted.filter((m) => m.type === 'cgs:set-adaptive-quality');
            const downgraded = directives.find((d) => d.targetFps === 30);
            assert.ok(
              downgraded,
              `expected Viewport3D fpsGovernor to downgrade 60 -> 30 FPS under 50ms GPU intervals; directives=${JSON.stringify(directives)}`,
            );

            // Verify idle gap (>= 500ms) flushes stale fast samples cleanly
            const emittedSamples: Array<{ fps: number; frameMs: number; continuous: boolean }> = [];
            let trackerClock = 0;
            const tracker = createTelemetryTracker({
              emitIntervalMs: 250,
              idleGapMs: 500,
              windowSize: 16,
              now: () => trackerClock,
              onEmit: (s: { fps: number; frameMs: number; continuous: boolean }) => emittedSamples.push(s),
            });
            tracker.setSubscribed(true);
            for (let i = 0; i < 16; i++) {
              trackerClock += 16;
              tracker.recordFrame(1.0);
            }
            // Idle pause for 1200ms, then two 50ms frames and emit window
            trackerClock += 1200;
            tracker.recordFrame(1.0);
            for (let i = 0; i < 6; i++) {
              trackerClock += 50;
              tracker.recordFrame(1.0);
            }
            const lastSample = emittedSamples.at(-1);
            assert.ok(lastSample);
            assert.equal(lastSample.continuous, true);
            assert.equal(lastSample.frameMs, 50, 'idle gap must reset stale 16ms samples so new burst reports 50ms');
            assert.equal(lastSample.fps, 20);
          } finally {
            vp.dispose();
            settingsStore.update(prevSettings);
            if (originalNav) {
              Object.defineProperty(globalThis, 'navigator', originalNav);
            } else {
              delete (globalThis as Record<string, unknown>).navigator;
            }
          }
        },
        { url: 'http://localhost:5173/' },
      );
    });

    test('Viewport3D handles cgs:webgpu-device-lost, settingsStore updates, and reload recovery behaviorally', async () => {
      const prevSettings = { ...settingsStore.get() };
      const prevObj = store.get().activeObject;
      const originalNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

      await withDom(
        async ({ window, document }) => {
          Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: {
              hardwareConcurrency: 16,
              deviceMemory: 32,
              userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
              gpu: {
                requestAdapter: async () => ({
                  info: { description: 'NVIDIA GeForce RTX 4090' },
                }),
              },
            },
          });

          settingsStore.update({
            rendererPreference: 'auto',
            fpsCap: 60,
            powerSaveMode: false,
          });

          const vp = new Viewport3D();
          document.body.appendChild(vp.el);
          const iframe = vp.el.querySelector('iframe') as HTMLIFrameElement;
          iframe.setAttribute('src', 'http://localhost:5173/portals/unified3d/index.html');

          const posted: Array<Record<string, unknown>> = [];
          const trustedWin = {
            postMessage: (payload: Record<string, unknown>) => posted.push(payload),
          } as unknown as any;
          Object.defineProperty(iframe, 'contentWindow', { value: trustedWin, configurable: true });

          try {
            await new Promise((r) => setTimeout(r, 10));

            window.dispatchEvent(
              new window.MessageEvent('message', {
                origin: 'http://localhost:5173',
                source: trustedWin,
                data: { type: 'cgs-unified3d-ready' },
              }),
            );

            assert.equal(posted.filter((m) => m.type === 'cgs:set-adaptive-quality').at(-1)?.backend, 'webgpu');

            // 1. Runtime cgs:webgpu-device-lost -> falls back to WebGL2 and posts directive
            window.dispatchEvent(
              new window.MessageEvent('message', {
                origin: 'http://localhost:5173',
                source: trustedWin,
                data: { type: 'cgs:webgpu-device-lost', reason: 'GPU process crashed' },
              }),
            );
            const afterLoss = posted.filter((m) => m.type === 'cgs:set-adaptive-quality').at(-1);
            assert.equal(afterLoss?.backend, 'webgl2');
            assert.equal(afterLoss?.fallbackFromWebGpu, true);

            // The frame's own report reaches Copy Diagnostics, with the governor's choice of this moment.
            window.dispatchEvent(
              new window.MessageEvent('message', {
                origin: 'http://localhost:5173',
                source: trustedWin,
                data: { type: 'cgs:webgpu-state', api: true, secureContext: true, adapter: 'apple metal-3', fallback: false, overlay: 'lost' },
              }),
            );
            assert.match(webGpuText() ?? '', /^api yes; adapter apple metal-3; fallback adapter no; overlay lost; governor [\w-]+\/webgl2$/);

            // 2. Explicit rendererPreference: 'webgpu' clears latch and re-probes WebGPU
            settingsStore.update({ rendererPreference: 'webgpu' });
            await new Promise((r) => setTimeout(r, 10));
            const afterPref = posted.filter((m) => m.type === 'cgs:set-adaptive-quality').at(-1);
            assert.equal(afterPref?.backend, 'webgpu');

            // 3. powerSaveMode: true caps to low-power WebGL2 <= 30 FPS
            settingsStore.update({ powerSaveMode: true });
            const afterPowerSave = posted.filter((m) => m.type === 'cgs:set-adaptive-quality').at(-1);
            assert.equal(afterPowerSave?.deviceTier, 'low-power');
            assert.equal(afterPowerSave?.backend, 'webgl2');
            assert.ok(Number(afterPowerSave?.targetFps) <= 30);

            // Restore powerSaveMode and re-trigger device lost, then simulate reload
            settingsStore.update({ powerSaveMode: false, rendererPreference: 'auto' });
            await new Promise((r) => setTimeout(r, 10));
            window.dispatchEvent(
              new window.MessageEvent('message', {
                origin: 'http://localhost:5173',
                source: trustedWin,
                data: { type: 'cgs:webgpu-device-lost', reason: 'transient loss' },
              }),
            );
            assert.equal(posted.filter((m) => m.type === 'cgs:set-adaptive-quality').at(-1)?.backend, 'webgl2');

            // Trigger scheduleReload by switching activeObject cells/boxSize and mark new iframe ready
            store.patch({
              activeObject: { ...prevObj, id: `${prevObj.id}-reload-test` },
            });
            await new Promise((r) => setTimeout(r, 10));
            window.dispatchEvent(
              new window.MessageEvent('message', {
                origin: 'http://localhost:5173',
                source: trustedWin,
                data: { type: 'cgs-unified3d-ready' },
              }),
            );
            const afterReloadReady = posted.filter((m) => m.type === 'cgs:set-adaptive-quality').at(-1);
            assert.equal(
              afterReloadReady?.backend,
              'webgpu',
              'reload must clear transient webGpuDeviceLost latch and restore WebGPU',
            );
          } finally {
            vp.dispose();
            store.patch({ activeObject: prevObj });
            settingsStore.update(prevSettings);
            if (originalNav) {
              Object.defineProperty(globalThis, 'navigator', originalNav);
            } else {
              delete (globalThis as Record<string, unknown>).navigator;
            }
          }
        },
        { url: 'http://localhost:5173/' },
      );
    });
  });
});
