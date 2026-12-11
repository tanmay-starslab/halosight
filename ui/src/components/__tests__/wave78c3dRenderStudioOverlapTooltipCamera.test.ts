// Source-level on purpose: asserts CSS offsets, media queries and portal shader text; real behaviour covered by e2e_hud_layout.py and e2e_smoke_qa.py.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

function readRepoFile(relFromUi: string): string {
  return readFileSync(resolve(process.cwd(), relFromUi), 'utf8');
}

describe('Wave-78C: 3D Render Studio overlap, tooltip, camera, and Post-FX regressions (Audit 55B)', () => {
  it('A55B-01: .cgs-cam-preset-pill clears #v3d-left-rail (top >= 374px) and hides below 564px height', () => {
    const vpSrc = readRepoFile('src/components/Viewport3D.ts');
    const pillRule = vpSrc.match(/\.cgs-cam-preset-pill\s*\{([^}]*)\}/)?.[1] ?? '';
    const topMatch = pillRule.match(/top:\s*(\d+)px/);
    assert.ok(topMatch, 'Expected top in px on .cgs-cam-preset-pill');
    assert.ok(Number(topMatch[1]) >= 374, `Expected .cgs-cam-preset-pill top >= 374px, got ${topMatch[1]}px`);
    assert.doesNotMatch(pillRule, /top:\s*246px/, 'Stale top: 246px must be removed');
    assert.ok(
      vpSrc.includes('height < 564'),
      'updatePresetPillVisibility() must hide pill when viewport height < 564px',
    );
  });

  it('A55B-02: hosted ICM, IGM, and ISM viewer3d.js wire shared Render Studio & star/dust parity', () => {
    const compatSrc = readRepoFile('../portals/cgm/js/renderStudioCompat.js');
    for (const sym of [
      'attachRenderStudioParity',
      'applyRenderStudio',
      'setCameraControls',
      'setPostFx',
      'setClipPlanes',
      'setStudioOverlays',
      'compositePostFxToCanvas',
      'uClipMin',
      'uClipMax',
      'uStarCrisp',
      'uStarBloom',
      'hasShaderPostFx',
      'renderWithPostFx',
      'buildStudioLutBytes',
      'effectiveStarLodC',
      'applyTurntableSweep',
    ]) {
      assert.ok(compatSrc.includes(sym), `renderStudioCompat.js must implement ${sym}`);
    }
    for (const scale of ['icm', 'igm', 'ism']) {
      const src = readRepoFile(`../portals/${scale}/js/viewer3d.js`);
      assert.ok(
        src.includes('attachRenderStudioParity'),
        `portals/${scale}/js/viewer3d.js must wire attachRenderStudioParity`,
      );
      assert.ok(
        src.includes('studioParity?.hasShaderPostFx()') && src.includes('studioParity.renderWithPostFx('),
        `portals/${scale}/js/viewer3d.js must route moving/softGL frames through Post-FX pass`,
      );
      assert.ok(
        src.includes('layer.dust ? (layer.dustStrength ?? 1.0) : 0.0'),
        `portals/${scale}/js/viewer3d.js must preserve layer.dustStrength during draw()`,
      );
      assert.ok(
        src.includes('studioParity.effectiveStarLodC(LOD_C.stars)'),
        `portals/${scale}/js/viewer3d.js must wire layer.starPointSize into uLodC`,
      );
      assert.ok(
        src.includes('studioParity?.applyTurntableSweep(_spinOff, ax, dt, th)'),
        `portals/${scale}/js/viewer3d.js must apply turntableSweep in spinTick()`,
      );
      assert.ok(
        src.includes('studioParity?.getQualitySpv?.()'),
        `portals/${scale}/js/viewer3d.js must apply Render Studio quality sampling`,
      );
    }
  });

  it('A55B-03: enrichMounted3dTooltips() targets exact #v3-pivot, #v3-save-stage, #v3-fs-stage, and [data-v3d-proj]', () => {
    const unifiedSrc = readRepoFile('../portals/unified3d/index.html');
    const fnMatch = unifiedSrc.match(/function enrichMounted3dTooltips\(\)\s*\{[\s\S]*?\n\}/);
    assert.ok(fnMatch, 'Expected enrichMounted3dTooltips() in portals/unified3d/index.html');
    const body = fnMatch[0];
    assert.ok(body.includes('setTip("#v3-pivot", "Re-centre on Galaxy"'), 'Must enrich #v3-pivot as Re-centre');
    assert.ok(body.includes('setTip("#v3-save-stage", "Save 3D View (PNG)"'), 'Must enrich #v3-save-stage as Save');
    assert.ok(body.includes('setTip("#v3-fs-stage", "Toggle 3D Fullscreen"'), 'Must enrich #v3-fs-stage as Fullscreen');
    assert.ok(body.includes('setTip(\'[data-v3d-proj="ortho"]\''), 'Must target [data-v3d-proj="ortho"]');
    assert.ok(body.includes('setTip(\'[data-v3d-proj="persp"]\''), 'Must target [data-v3d-proj="persp"]');
    assert.ok(!body.includes('setTip(".v3d-pv"'), 'Must not target .v3d-pv for Save');
    assert.ok(!body.includes('setTip(".v3d-fsb"'), 'Must not target ambiguous .v3d-fsb');
    assert.ok(!body.includes('[data-proj='), 'Must not use wrong [data-proj=...] attribute');
  });

  it('A55B-04: Viewport3D clears active Render Studio camera bookmark on manual camera motion', () => {
    const vpSrc = readRepoFile('src/components/Viewport3D.ts');
    assert.ok(
      vpSrc.includes('this.renderStudioPanel?.clearActiveCameraBookmark()'),
      'Viewport3D must clear active Render Studio bookmark on manual camera motion',
    );
  });

  it('A55B-05: viewer3d.js implements Post-FX tone mapping & bloom in blitMat shader without CSS drop-shadow or double star saturation', () => {
    const viewerSrc = readRepoFile('../portals/cgm/js/viewer3d.js');
    assert.ok(viewerSrc.includes('vec3 acesFilm(vec3 x)'), 'blitMat must implement ACES filmic tone mapping');
    assert.ok(viewerSrc.includes('uniform int uToneMode;'), 'blitMat must expose uToneMode uniform');
    assert.ok(viewerSrc.includes('uniform float uExposure, uContrast, uSaturation, uBloomStr, uBloomThr;'), 'blitMat must expose Post-FX uniforms');
    assert.ok(!viewerSrc.includes('drop-shadow(0 0'), 'Must remove ineffective CSS drop-shadow bloom hack');
    assert.ok(
      !viewerSrc.includes('U.uStarSat.value = layer.sat * saturation'),
      'Must not double-apply saturation to U.uStarSat in setPostFx()',
    );
    assert.ok(
      viewerSrc.includes('U.uStarQ.value = layer.Q; U.uStarSat.value = layer.sat;'),
      'draw() must pass layer.sat directly without multiplying by studioPostFx.saturation',
    );
  });

  it('A55B-06 & A55B-07: #v3d-compare-badge clears Render Studio toggle, narrow drawer mutual exclusion, and contiguous 559px/560px media queries', () => {
    const unifiedSrc = readRepoFile('../portals/unified3d/index.html');
    const vpSrc = readRepoFile('src/components/Viewport3D.ts');

    const cmpRule = unifiedSrc.match(/#v3d-compare-badge\s*\{([^}]*)\}/)?.[1] ?? '';
    const cmpTop = cmpRule.match(/top:\s*(\d+)px/);
    assert.ok(cmpTop && Number(cmpTop[1]) >= 86, `#v3d-compare-badge top must be >= 86px, got ${cmpTop?.[1]}`);

    assert.ok(unifiedSrc.includes('@media (max-width: 559px)'), 'Expected contiguous @media (max-width: 559px)');
    assert.ok(!unifiedSrc.includes('@media (max-width: 519px)'), 'Stale 519px breakpoint gap must be removed');

    assert.ok(vpSrc.includes('onRenderStudioOpenChange('), 'Viewport3D must coordinate Render Studio open state with left drawer');
    assert.ok(vpSrc.includes("type: 'cgs-toggle-controls', open: false"), 'Opening Render Studio on <720px viewport must close left drawer');
  });

  it('A55B-08 & A55B-11: aligned star/dust clamps, syncLiveStateAfterReady layer replay, and pre-ready setRenderMode queueing', () => {
    const vpSrc = readRepoFile('src/components/Viewport3D.ts');
    const viewerSrc = readRepoFile('../portals/cgm/js/viewer3d.js');

    assert.ok(vpSrc.includes('Math.min(2.0, params.dustStrength)'), 'Viewport3D dustStrength clamp must be 2.0');
    assert.ok(vpSrc.includes('Math.max(0.2, Math.min(2.5, params.crispness))'), 'Viewport3D crispness clamp must be [0.2, 2.5]');
    assert.ok(vpSrc.includes('Math.max(0.5, Math.min(3.0, params.pointSize))'), 'Viewport3D pointSize clamp must be [0.5, 3.0]');
    assert.ok(vpSrc.includes('Math.min(1.5, params.bloomStrength)'), 'Viewport3D bloomStrength clamp must be 1.5');
    assert.ok(viewerSrc.includes('Math.min(2.5, Math.max(0.2, +crispVal))'), 'viewer3d.js crispness clamp must be [0.2, 2.5]');
    assert.ok(viewerSrc.includes('Math.min(3.0, Math.max(0.5, +ptVal))'), 'viewer3d.js pointSize clamp must be [0.5, 3.0]');
    assert.ok(viewerSrc.includes('Math.min(1.5, Math.max(0, +bloomVal))'), 'viewer3d.js bloomStrength clamp must be [0, 1.5]');

    const syncFn = vpSrc.match(/private syncLiveStateAfterReady\(\): void \{[\s\S]*?\n  \}/)?.[0] ?? '';
    assert.ok(syncFn.includes("layer: 'gas'"), 'syncLiveStateAfterReady must replay gas layer');
    assert.ok(syncFn.includes("layer: 'virialShell'"), 'syncLiveStateAfterReady must replay virialShell layer');
    assert.ok(syncFn.includes("layer: 'sightline'"), 'syncLiveStateAfterReady must replay sightline layer');

    const setRmFn = vpSrc.match(/setRenderMode\(mode: RenderMode\): void \{[\s\S]*?\n  \}/)?.[0] ?? '';
    const readyIdx = setRmFn.indexOf('if (!this.iframeReady)');
    const vorIdx = setRmFn.indexOf('!this.voronoiCapable');
    assert.ok(readyIdx >= 0 && vorIdx > readyIdx, 'setRenderMode() must check !this.iframeReady before voronoiCapable');
  });

  it('A55B-09, A55B-12, A55B-13: dt-scaled turntableSweep, ortho reset, complete snapshot restore, responsive panel height, and right-placed tooltip clamping', () => {
    const viewerSrc = readRepoFile('../portals/cgm/js/viewer3d.js');
    const rsSrc = readRepoFile('src/components/RenderStudioPanel.ts');
    const tooltipCssSrc = readRepoFile('src/styles/unified-tooltip.css');
    const tooltipTsSrc = readRepoFile('src/lib/unifiedTooltip.ts');

    assert.ok(viewerSrc.includes('Math.cos(turntablePhase * 0.9) * 0.27 * dtSec'), 'turntableSweep must scale by dtSec');
    assert.ok(viewerSrc.includes('orthoCam.zoom = 1; orthoCam.updateProjectionMatrix();'), 'setPreset(reset) must reset orthoCam.zoom');
    const snapFn = viewerSrc.match(/async function applySceneSnapshot\(snap = \{\}\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
    assert.ok(snapFn.includes('setProjectionMode(snap.camera.projection)'), 'applySceneSnapshot must restore projection');
    assert.ok(snapFn.includes('setFov(+snap.camera.fov)'), 'applySceneSnapshot must restore fov');
    assert.ok(snapFn.includes('setDepthBounds(+snap.depthBounds[0], +snap.depthBounds[1])'), 'applySceneSnapshot must restore depthBounds');
    assert.ok(snapFn.includes('crispness: snap.layers.starCrispness'), 'applySceneSnapshot must restore starCrispness');

    assert.ok(rsSrc.includes('@media (max-height: 560px)'), 'RenderStudioPanel must include responsive short-viewport bottom clamp');
    assert.ok(rsSrc.includes('.cgs-rs-pane[aria-hidden="true"]'), 'Inactive tab panes must collapse height to prevent blank scroll tail');

    assert.ok(
      tooltipCssSrc.includes('max-width: min(300px, calc(100vw - 76px));'),
      'Tooltip max-width must clamp on narrow viewports to clear left rail',
    );
    assert.ok(
      tooltipTsSrc.includes('clampedLeft = Math.max(rect.right + 6,'),
      'Right-placed tooltips must stay clear of left-rail anchors',
    );
  });
});
