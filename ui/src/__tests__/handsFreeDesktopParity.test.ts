import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  HANDS_FREE_SENS_DEFAULT,
  HANDS_FREE_SENS_MAX,
  HANDS_FREE_SENS_MIN,
  HandsFreeBridgeController,
  clampSensitivity,
  createEmaDamper,
  createOneEuroFilter,
  mapHandsFreeError,
  sensitivityToPercent,
} from '../lib/handsFreeBridge';

const UI_ROOT = process.cwd();
const REPO_ROOT = resolve(UI_ROOT, '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

const EMOJI_RE =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]/u;

describe('Wave 88A Desktop Hands-Free Head & Hand Tracking Parity', () => {
  describe('Smooth One-Euro & EMA camera damping (zero jitter / zero resume snap)', () => {
    it('attenuates high-frequency jitter while converging cleanly on steady signal', () => {
      const filt = createOneEuroFilter({ minCutoff: 0.9, beta: 0.012 });
      const base = 15;
      const outputs: number[] = [];
      for (let i = 0; i < 40; i += 1) {
        const noise = i % 2 === 0 ? 1.8 : -1.8;
        outputs.push(filt.filter(base + noise, i * (1 / 30)));
      }
      const tail = outputs.slice(-10);
      const spread = Math.max(...tail) - Math.min(...tail);
      assert.ok(spread < 1.2, `expected jitter spread < 1.2 deg, got ${spread.toFixed(3)}`);
      assert.ok(Math.abs(tail[tail.length - 1] - base) < 1.0);
    });

    it('clamps large dt gaps so camera orbit/zoom never snaps after a pause', () => {
      const damper = createEmaDamper({ tauSec: 0.05, snapThreshold: 0.02, maxDtSec: 0.05 });
      damper.step({ yaw: 0, pitch: 0, zoom: 1.0 }, 0);

      // Simulate a 2-second pause followed by a sudden target jump
      const first = damper.step({ yaw: 40, pitch: -20, zoom: 1.5 }, 2.0);
      assert.equal(first.moved, true);
      assert.ok(first.value.yaw > 10 && first.value.yaw < 30, `expected damped yaw, got ${first.value.yaw}`);
      assert.ok(first.value.pitch < -5 && first.value.pitch > -15, `expected damped pitch, got ${first.value.pitch}`);
      assert.ok(first.value.zoom > 1.1 && first.value.zoom < 1.4, `expected damped zoom, got ${first.value.zoom}`);

      // Converges smoothly over subsequent 60fps frames
      let cur = first;
      for (let i = 0; i < 30; i += 1) {
        cur = damper.step({ yaw: 40, pitch: -20, zoom: 1.5 }, 1 / 60);
      }
      assert.ok(Math.abs(cur.value.yaw - 40) < 0.05);
      assert.ok(Math.abs(cur.value.pitch - -20) < 0.05);
      assert.ok(Math.abs(cur.value.zoom - 1.5) < 0.01);
    });

    it('resets One-Euro filter and EMA damper cleanly', () => {
      const filt = createOneEuroFilter();
      assert.equal(filt.filter(25, 1.0), 25);
      filt.reset();
      assert.equal(filt.filter(-10, 0.5), -10);

      const damper = createEmaDamper();
      damper.step({ yaw: 30, pitch: 10, zoom: 1.2 }, 0);
      damper.reset();
      const after = damper.step({ yaw: 0, pitch: 0, zoom: 1.0 }, 0);
      assert.deepEqual(after.value, { yaw: 0, pitch: 0, zoom: 1.0 });
    });
  });

  describe('Sensitivity slider clamping & track percentage calculation', () => {
    it('clamps values to [0.25, 3.0] and computes exact --pc fill percentages', () => {
      assert.equal(clampSensitivity(0.05), HANDS_FREE_SENS_MIN);
      assert.equal(clampSensitivity(9.5), HANDS_FREE_SENS_MAX);
      assert.equal(clampSensitivity(Number.NaN), HANDS_FREE_SENS_DEFAULT);
      assert.equal(clampSensitivity(1.35), 1.35);

      assert.equal(sensitivityToPercent(HANDS_FREE_SENS_MIN), '0.00%');
      assert.equal(sensitivityToPercent(HANDS_FREE_SENS_MAX), '100.00%');
      assert.equal(sensitivityToPercent(1.0), '27.27%');
    });
  });

  describe('Graceful permission and no-webcam fallback messages', () => {
    it('maps camera errors to clear user-facing fallback guidance without emojis', () => {
      const denied = mapHandsFreeError('NotAllowedError');
      assert.match(denied, /permission denied/i);
      assert.equal(EMOJI_RE.test(denied), false);

      const nocam = mapHandsFreeError('NotFoundError');
      assert.match(nocam, /no webcam detected/i);
      assert.equal(EMOJI_RE.test(nocam), false);

      const unsupported = mapHandsFreeError('Hands-Free unavailable in this browser context');
      assert.match(unsupported, /unavailable/i);
      assert.equal(EMOJI_RE.test(unsupported), false);
    });
  });

  describe('HandsFreeBridgeController postMessage bridge & state transitions', () => {
    it('bridges toggle, config, recenter, stop, and incoming iframe state cleanly', () => {
      const posted: Array<Record<string, unknown>> = [];
      const activeChanges: boolean[] = [];

      const ctrl = new HandsFreeBridgeController({
        postMessage: (msg) => posted.push(msg),
        onActiveChange: (active) => activeChanges.push(active),
      });

      ctrl.toggle();
      assert.deepEqual(posted[0], { type: 'cgs-toggle-handsfree' });

      ctrl.handleIncomingState({
        active: true,
        starting: false,
        ctrl: 'Head',
        status: 'Look at the centre',
        sensitivity: 1.0,
        mode: 'orbit',
        invert: false,
        hands: true,
        preview: true,
      });
      assert.equal(ctrl.getState().active, true);
      assert.deepEqual(activeChanges, [true]);

      ctrl.updateConfig({ sensitivity: 2.25, invert: true, mode: 'window' });
      assert.deepEqual(posted[1], {
        type: 'cgs-handsfree-config',
        config: { sensitivity: 2.25, invert: true, mode: 'window' },
      });
      assert.equal(ctrl.getState().sensitivity, 2.25);
      assert.equal(ctrl.getState().mode, 'window');
      assert.equal(ctrl.getState().invert, true);

      ctrl.recenter();
      assert.deepEqual(posted[2], { type: 'cgs-handsfree-recenter' });

      ctrl.stop();
      assert.deepEqual(posted[3], { type: 'cgs-handsfree-stop' });
      assert.equal(ctrl.getState().active, false);
      assert.deepEqual(activeChanges, [true, false]);

      ctrl.handleIncomingState({ active: false, error: 'NotFoundError' });
      assert.equal(ctrl.getState().active, false);
      assert.match(ctrl.getState().error ?? '', /no webcam detected/i);

      ctrl.dismissError();
      assert.equal(ctrl.getState().error, null);
    });
  });

  describe('Desktop parity, Calm Graphite slider CSS, and strict UI invariants', () => {
    it('keeps orphaned ui/src/engine/handsFree.ts deleted while bridging cleanly via handsFreeBridge.ts', () => {
      assert.equal(
        existsSync(resolve(UI_ROOT, 'src/engine/handsFree.ts')),
        false,
        'legacy orphaned ui/src/engine/handsFree.ts must remain deleted',
      );
      const vp = readRepoFile('ui/src/components/Viewport3D.ts');
      assert.match(vp, /HandsFreeBridgeController/);
      assert.match(vp, /cgs-handsfree-state/);
      assert.match(vp, /iframe\.allow\s*=\s*'[^']*camera/);
    });

    it('enforces single tooltip engine (data-tooltip only, zero raw title=), zero dot separators, and zero emojis', () => {
      const files = [
        'ui/src/lib/handsFreeBridge.ts',
        'portals/shared/js/headctl.js',
        'portals/cgm/js/headctl.js',
      ];
      for (const rel of files) {
        const src = readRepoFile(rel);
        assert.equal(
          /\btitle\s*=\s*["']/.test(src),
          false,
          `${rel} must not contain raw HTML title= attributes`,
        );
        assert.equal(
          src.includes('\u00b7') || src.includes('\u2022'),
          false,
          `${rel} must not contain middle-dot or bullet separators`,
        );
        assert.equal(
          EMOJI_RE.test(src),
          false,
          `${rel} must not contain emojis`,
        );
        assert.match(src, /data-tooltip=/, `${rel} must use data-tooltip for tooltips`);
      }

      const headerSrc = readRepoFile('ui/src/components/TopHeader.ts');
      assert.match(headerSrc, /data-cmd="toggle-handsfree"[^>]*data-tooltip=/);
    });

    it('fixes the sensitivity slider blue-fill bug across hands-free-card.css, unified3d/index.html, and headctl.js', () => {
      const handsFreeCardCss = readRepoFile('ui/src/styles/hands-free-card.css');
      assert.match(handsFreeCardCss, /\.cgs-hf-card\s*\{/);
      assert.match(handsFreeCardCss, /\.cgs-hf-slider::-webkit-slider-runnable-track/);
      assert.match(handsFreeCardCss, /\.cgs-hf-slider::-webkit-slider-thumb/);
      assert.match(handsFreeCardCss, /\.cgs-hf-slider::-moz-range-progress/);

      for (const rel of ['portals/shared/js/headctl.js', 'portals/cgm/js/headctl.js']) {
        const src = readRepoFile(rel);
        assert.equal(src.includes('#7db2f0'), false, `${rel} must not use legacy blue #7db2f0`);
        assert.match(src, /\.v3d-ho input\[type=range\]::-webkit-slider-runnable-track/);
        assert.match(src, /Math\.min\(0\.05,\s*Math\.max\(0,\s*rawDt\)\)/);
        assert.match(src, /window\.__cgsHeadCtl/);
        const stateDeclIdx = src.indexOf('export const state =');
        const publishIdx = src.indexOf('window.__cgsHeadCtl =');
        assert.ok(stateDeclIdx >= 0 && publishIdx > stateDeclIdx, `${rel} must declare state before publishing window.__cgsHeadCtl (no TDZ)`);
        assert.match(src, /pendingGen\+\+/, `${rel} stop() must cancel pending startup generation`);
      }

      const unifiedHtml = readRepoFile('portals/unified3d/index.html');
      assert.match(unifiedHtml, /#v3d-stage \.v3d-ho input\[type="range"\]::-webkit-slider-runnable-track/);
      assert.match(unifiedHtml, /cgs-handsfree-config/);
      assert.match(unifiedHtml, /cgs-handsfree-recenter/);
      assert.match(unifiedHtml, /cgs-handsfree-stop/);
      assert.match(unifiedHtml, /cgs:headctl-state/);
      assert.match(unifiedHtml, /cgs:headctl-action/);
      assert.match(unifiedHtml, /cgs-step-sightline/);
      assert.equal(
        /postMessage\([^;]*,\s*["']\*["']\s*\)/.test(unifiedHtml),
        false,
        'unified3d/index.html must not use wildcard "*" postMessage targetOrigin',
      );

      const localHtml = readRepoFile('portals/local3d/index.html');
      assert.match(localHtml, /disposeHandsFree/);
      assert.match(localHtml, /\/vendor\/mediapipe\//);

      const hfCacheJs = readRepoFile('portals/shared/js/cgs-hf-cache.js');
      assert.match(hfCacheJs, /\/vendor\/mediapipe\//);
    });
  });

  describe('Wave 94C Audit 60A hardening regressions', () => {
    it('clears starting when active transitions to true without explicit starting: false', () => {
      const posted: Record<string, unknown>[] = [];
      const ctrl = new HandsFreeBridgeController({
        postMessage: (m) => posted.push(m),
      });
      ctrl.handleIncomingState({ starting: true, active: false });
      assert.equal(ctrl.getState().starting, true);
      assert.equal(ctrl.getState().active, false);

      ctrl.handleIncomingState({ active: true, ctrl: 'Head' });
      assert.equal(ctrl.getState().active, true);
      assert.equal(ctrl.getState().starting, false, 'explicit active: true must clear starting');
      assert.equal(ctrl.getState().ctrl, 'Head');
    });

    it('stops active tracking and nulls all cached child DOM refs on dispose()', () => {
      const posted: Record<string, unknown>[] = [];
      const ctrl = new HandsFreeBridgeController({
        postMessage: (m) => posted.push(m),
      });
      ctrl.handleIncomingState({ active: true, starting: false });

      // Simulate mounted child DOM references without requiring a full DOM environment
      const fakeEl = {
        remove: () => {},
        classList: { toggle: () => {} },
        style: { setProperty: () => {} },
        hidden: false,
        textContent: '',
        value: '1',
      };
      const internal = ctrl as unknown as Record<string, unknown>;
      for (const field of [
        'cardEl',
        'statusDotEl',
        'ctrlLabelEl',
        'statusLineEl',
        'sliderEl',
        'readoutEl',
        'controlsBodyEl',
        'fallbackBoxEl',
        'fallbackMsgEl',
      ]) {
        internal[field] = fakeEl;
      }

      ctrl.dispose();

      assert.ok(
        posted.some((m) => m.type === 'cgs-handsfree-stop'),
        'dispose() while active must post cgs-handsfree-stop',
      );
      assert.equal(ctrl.getState().active, false);
      for (const field of [
        'cardEl',
        'statusDotEl',
        'ctrlLabelEl',
        'statusLineEl',
        'sliderEl',
        'readoutEl',
        'controlsBodyEl',
        'fallbackBoxEl',
        'fallbackMsgEl',
      ]) {
        assert.equal(internal[field], null, `${field} must be nulled on dispose()`);
      }
    });

    it('guards createOneEuroFilter and createEmaDamper against non-finite inputs and non-positive tauSec', () => {
      const f = createOneEuroFilter();
      // Initial NaN timestamp must not freeze the filter
      assert.equal(f.filter(5, Number.NaN), 0);
      const first = f.filter(1.0, 0.1);
      assert.equal(first, 1.0);
      const second = f.filter(2.0, 0.15);
      assert.ok(Number.isFinite(second) && second > 1.0 && second <= 2.0);

      const damper = createEmaDamper({ tauSec: 0 });
      const init = damper.step({ yaw: 10, pitch: 5, zoom: 1 }, 0.016);
      assert.deepEqual(init.value, { yaw: 10, pitch: 5, zoom: 1 });
      // Non-finite target must not poison current state
      const poisoned = damper.step({ yaw: Number.NaN, pitch: Number.POSITIVE_INFINITY, zoom: 1 }, 0.016);
      assert.equal(poisoned.moved, false);
      assert.deepEqual(poisoned.value, { yaw: 10, pitch: 5, zoom: 1 });
      // Subsequent finite step must continue smoothly
      const next = damper.step({ yaw: 20, pitch: 5, zoom: 1 }, 0.016);
      assert.equal(next.moved, true);
      assert.ok(Number.isFinite(next.value.yaw) && next.value.yaw > 10);
    });
  });
});
