import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  viewPlan,
  // @ts-expect-error -- plain JS portal module without type declarations
} from '../../../../portals/cgm/js/vizdata.js';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

test('viewPlan eagerly loads S2 on desktop landscape viewports while keeping mobile threshold conservative', () => {
  // Typical HaloSight landscape viewport at default zoom: r(S2) lands in [0.55, 1.0)
  const desktopLandscape = viewPlan({
    ratio: { L1: 2.0, L2: 0.72, S1: 2.6, S2: 0.65 },
    hVisKpc: 101,
    mobile: false,
    stars: true,
    hasL3: true,
    hasL4: true,
    halfL0: 400,
    halfL2: 25,
    halfL3: 6.25,
  });
  assert.ok(
    desktopLandscape.stars.includes('S2'),
    `Desktop landscape view should include S2 for razor-sharp FIRE-2 spiral arms, got ${JSON.stringify(desktopLandscape.stars)}`,
  );

  // Mobile stays conservative at r(S2) < 1.0
  const mobileView = viewPlan({
    ratio: { L1: 2.0, L2: 0.72, S1: 2.6, S2: 0.65 },
    hVisKpc: 50,
    mobile: true,
    stars: true,
  });
  assert.ok(
    !mobileView.stars.includes('S2'),
    `Mobile view should keep conservative S2 threshold, got ${JSON.stringify(mobileView.stars)}`,
  );

  // Deep FIRE-2 inner-disk zoom loads S2, S3, S4
  const deepZoom = viewPlan({
    ratio: { L1: 12, L2: 4, L3: 2, L4: 1.1, S1: 15, S2: 5, S3: 2.5, S4: 1.2 },
    hVisKpc: 4.0,
    mobile: false,
    stars: true,
    hasL3: true,
    hasL4: true,
    halfL0: 400,
    halfL2: 25,
    halfL3: 6.25,
  });
  assert.ok(deepZoom.stars.includes('S2'), 'Deep zoom must include S2');
  assert.ok(deepZoom.stars.includes('S3'), 'Deep zoom must include S3');
  assert.ok(deepZoom.stars.includes('S4'), 'Deep zoom must include S4');
});

test('CGM viewer3d preserves native 2.0 HiDPI DPR, high full-bleed calibration floor, and FIRE-2 texture budget', () => {
  const src = readRepoFile('portals/cgm/js/viewer3d.js');

  // Native 2.0 desktop DPR cap (not 1.5)
  assert.match(
    src,
    /isSoftGL \? 0\.5 : lowTier \? 0\.75 : mobile \? 1\.0 : 2\.0/,
    'Desktop DPR cap must allow native 2.0 HiDPI rendering',
  );

  // Full-bleed calibration threshold & settled exactPR floor >= 1.25
  assert.match(src, /const EXACT_MS = 140;/, 'EXACT_MS should allow 140 ms for crisp settled exact frames');
  assert.match(src, /const CAL_EXACT_PX = 3\.2e6;/, 'CAL_EXACT_PX should not throttle normal full-bleed viewports');
  assert.match(
    src,
    /exactPR = Math\.max\(Math\.min\(PR, 1\.25\)/,
    'Settled exactPR floor must stay >= 1.25 on desktop',
  );

  // Desktop GPU texture budget >= 512 MB (768 MB on >= 8 GB systems) so FIRE-2 S2/S3/S4 cubes are not evicted
  assert.match(
    src,
    /deviceMemory >= 8 \? 768 : 512/,
    'Desktop texture BUDGET must accommodate 5-level FIRE-2 star cubes + full-bleed render targets',
  );

  // Live star rendering uniforms & continuous dust attenuation hooks
  assert.match(src, /RM\.uniforms\.uStarCrisp = \{value: 1\.0\};/, 'Missing uStarCrisp uniform');
  assert.match(src, /RM\.uniforms\.uStarBloom = \{value: 0\.0\};/, 'Missing uStarBloom uniform');
  assert.match(src, /U\.uDust\.value = layer\.dust \? layer\.dustStrength : 0\.0;/, 'uDust must use continuous dustStrength');
  assert.match(src, /effectiveStarLodC\(\)/, 'Star LOD must respect effectiveStarLodC()');
  assert.match(src, /layer\.starCrispness/, 'setStars must expose starCrispness');
  assert.match(src, /layer\.starPointSize/, 'setStars must expose starPointSize');
  assert.match(src, /layer\.starBloom/, 'setStars must expose starBloom');
});

test('Unified 3D portal preserves crisp CGM Atlas star mix and exposes cgs:set-star-render postMessage hook', () => {
  const html = readRepoFile('portals/unified3d/index.html');

  // Explorer layer presets must not dim stars below 0.88
  assert.match(
    html,
    /density:\s*\{[^}]*mix: 0\.90/,
    'Density explorer preset must preserve CGM Atlas 0.90 starMix',
  );
  assert.doesNotMatch(
    html,
    /viewer\?\.setStars\?\.\(\{[^}]*mix:\s*0\.7[0-9]/,
    'Explorer presets must not dim stars into the 0.7x range',
  );

  // Live postMessage hook for 3D Render Studio
  assert.match(html, /msg\.type === "cgs:set-star-render"/, 'Missing cgs:set-star-render message handler');
  assert.match(html, /patch\.crispness/, 'cgs:set-star-render must forward crispness');
  assert.match(html, /patch\.pointSize/, 'cgs:set-star-render must forward pointSize');
  assert.match(html, /patch\.dustStrength/, 'cgs:set-star-render must forward dustStrength');
  assert.match(html, /patch\.bloomStrength/, 'cgs:set-star-render must forward bloomStrength');
});

test('HaloSight store defaults and Viewport3D bridge match CGM Atlas stellar parity', () => {
  const storeSrc = readRepoFile('ui/src/state/store.ts');
  assert.match(storeSrc, /starMix:\s*0\.90/, 'Store default starMix must match CGM Atlas (0.90)');
  assert.match(storeSrc, /starMu0:\s*22\.3/, 'Store default starMu0 must match CGM Atlas STAR_DEFAULT.mu0 (22.3)');
  assert.match(storeSrc, /dustOpacity:\s*1\.0/, 'Store default dustOpacity must match CGM Atlas uDust (1.0)');

  const vpSrc = readRepoFile('ui/src/components/Viewport3D.ts');
  assert.match(vpSrc, /export interface StarRenderConfig/, 'Viewport3D must export StarRenderConfig');
  assert.match(vpSrc, /setStarRender\(params: StarRenderConfig\): void/, 'Viewport3D must expose setStarRender()');
  assert.match(vpSrc, /type:\s*'cgs:set-star-render'/, 'Viewport3D must emit cgs:set-star-render postMessage');
  assert.match(
    vpSrc,
    /changed\.has\('layers'\)[\s\S]{0,800}this\.setStarRender\(plan\.starRender\)/,
    'Layer updates must route star render settings through setStarRender() so they queue before iframe readiness',
  );
  assert.match(
    vpSrc,
    /syncLiveStateAfterReady\(\)[\s\S]{0,650}dustStrength:\s*state\.layers\.dustOpacity/,
    'syncLiveStateAfterReady() must replay store layer star render settings on iframe ready',
  );

  const html = readRepoFile('portals/unified3d/index.html');
  assert.match(
    html,
    /const finiteStarNum\s*=\s*\(v\)\s*=>/,
    'cgs:set-star-render must reject null/empty/boolean coercion when parsing numeric star controls',
  );
  assert.match(
    vpSrc,
    /scheduleReload\(\)[\s\S]{0,900}this\.pendingStudioCamera\s*=\s*\{\s*\.\.\.persistentCamera,\s*bookmark:\s*null\s*\};/,
    'scheduleReload() must clear bookmark/reset on pendingStudioCamera so camera bookmarks do not leak across galaxy switches',
  );
  assert.match(
    vpSrc,
    /syncLiveStateAfterReady\(\)[\s\S]{0,600}on:\s*state\.layers\.stars[\s\S]{0,120}dust:\s*state\.layers\.dust[\s\S]{0,120}dustLaw:\s*state\.layers\.dustLaw/,
    'syncLiveStateAfterReady() must replay full star/dust layer state on iframe ready',
  );
});

test('Render Studio defaults and viewer3d bridge preserve exact CGM Atlas FIRE-2 stellar parity', () => {
  const viewerSrc = readRepoFile('portals/cgm/js/viewer3d.js');
  const rsSrc = readRepoFile('ui/src/components/RenderStudioPanel.ts');

  // No RGB coordinate triad obscuring the central FIRE-2 disk on initial load
  assert.match(
    viewerSrc,
    /triadGroup\.visible = false;/,
    'viewer3d.js must keep triadGroup hidden by default to match standalone CGM Atlas',
  );
  assert.match(
    rsSrc,
    /showTriad:\s*false/,
    'RenderStudioPanel default showTriad must be false to match standalone CGM Atlas',
  );

  // Neutral Post-FX defaults: zero CSS drop-shadow blur, zero vignette, identity tone mapping for Lupton sRGB
  assert.match(rsSrc, /toneMapping:\s*'linear'/, 'Default toneMapping must be linear (NoToneMapping pass-through)');
  assert.match(rsSrc, /bloomStrength:\s*0(?:\.0)?,/, 'Default bloomStrength must be 0 to avoid CSS drop-shadow blur');
  assert.match(rsSrc, /vignette:\s*0(?:\.0)?,/, 'Default vignette must be 0 to match standalone CGM Atlas');
  assert.match(
    viewerSrc,
    /else if \(T\.NoToneMapping !== undefined\)\s*\{\s*renderer\.toneMapping = T\.NoToneMapping;/,
    'setPostFx must map linear toneMapping to THREE.NoToneMapping so Lupton sRGB stars are not double tone-mapped',
  );
  assert.match(
    viewerSrc,
    /U\.uStarQ\.value = layer\.Q; U\.uStarSat\.value = layer\.sat;/,
    'draw() must preserve STAR_DEFAULT.sat (1.3) in uStarSat without double-multiplying Post-FX saturation',
  );
  assert.match(
    viewerSrc,
    /blitMat\.uniforms\.uSaturation\.value = saturation;/,
    'setPostFx must apply Post-FX saturation once in blitMat shader',
  );

  // applyRenderStudio must not clobber integral column-density window, close-up spv, crispness, or dust/pointSize
  assert.match(
    viewerSrc,
    /if \(mode === "volume"\)\s*\{\s*if \(volLo !== undefined\) tfPatch\.lo = volLo;/,
    'applyRenderStudio must only apply volume densityFloor/densityCeiling in volume mode',
  );
  assert.match(
    viewerSrc,
    /studioVolumeBounds = \{\s*lo: volLo !== undefined \? volLo : studioVolumeBounds\?\.lo,\s*hi: volHi !== undefined \? volHi : studioVolumeBounds\?\.hi,\s*\};/,
    'applyRenderStudio must retain studioVolumeBounds when edited in integral mode',
  );
  assert.match(
    viewerSrc,
    /if \(m === "volume" && studioVolumeBounds && species && !isVel\(species\)\)/,
    'setMode("volume") must apply retained studioVolumeBounds when switching from integral to volume mode',
  );
  assert.match(
    viewerSrc,
    /else if \(v\.quality === "balanced"\) studioQualitySpv = null;/,
    'Balanced quality must defer to CGM Atlas native zoom-adaptive spv (2.0 in close-up FIRE-2 views)',
  );
  const applyStudioIdx = viewerSrc.indexOf('function applyRenderStudio');
  assert.ok(applyStudioIdx > 0, 'viewer3d.js must define function applyRenderStudio');
  const applyStudioBody = viewerSrc.slice(applyStudioIdx, applyStudioIdx + 4000);
  assert.match(
    applyStudioBody,
    /crispness:\s*crisp,/,
    'applyRenderStudio must forward crispness to setStars so uStarCrisp updates live',
  );
  assert.doesNotMatch(
    viewerSrc,
    /layer\.dustStrength \* studioDustStrength/,
    'draw() must not double-multiply layer.dustStrength and studioDustStrength',
  );
  assert.doesNotMatch(
    viewerSrc,
    /effectiveStarLodC\(\) \/ studioStarPointSize/,
    'draw() must not double-scale effectiveStarLodC() by studioStarPointSize',
  );

  // Every hosted FIRE-2 galaxy in catalog_901.json routes through CGM scale -> /portals/cgm/js/viewer3d.js
  // (the FIRE-2 disc patches of the ISM picker are gas-only boxes of the same suite name: a different scale and repo)
  const catalog = JSON.parse(readRepoFile('ui/src/data/catalog_901.json')) as Array<{
    id: string;
    rawId?: string;
    scale: string;
    suite: string;
    baseUrl?: string | null;
  }>;
  const fire2 = catalog.filter(
    (entry) => entry.scale !== 'ISM' && (entry.suite === 'FIRE-2' || /^(?:m11|m12)/i.test(entry.rawId ?? '')),
  );
  const fire2Ism = catalog.filter((entry) => entry.scale === 'ISM' && entry.suite === 'FIRE-2');
  assert.equal(fire2Ism.length, 7);
  for (const entry of fire2Ism) {
    assert.match(String(entry.baseUrl ?? ''), /\/tanmay-starslab\/ism-fire2-web-0\/resolve\/main\//, entry.id);
  }
  assert.ok(fire2.length >= 20, `Expected >= 20 FIRE-2 galaxies in catalog_901.json, found ${fire2.length}`);
  for (const entry of fire2) {
    assert.equal(entry.scale, 'CGM', `${entry.id} must use CGM scale so unified3d loads /portals/cgm/js/viewer3d.js`);
    assert.match(
      String(entry.baseUrl ?? ''),
      /^https:\/\/huggingface\.co\/datasets\/tanmay-starslab\/fire2-core-web-\d+\/resolve\/main\//,
      `${entry.id} must point to hosted FIRE-2 HF dataset matching standalone CGM Atlas`,
    );
  }
});

test('both viewers still refresh the star legend in legendTail (not lost behind a line comment)', () => {
  for (const file of ['portals/cgm/js/viewer3d.js', 'portals/ism/js/viewer3d.js']) {
    const tail = readRepoFile(file).split('function legendTail(L) {')[1]?.split('\n  function ')[0] ?? '';
    const code = tail.replace(/\s\/\/.*$/gm, '');
    assert.match(code, /lastMuTxt = ""; starLegend\(\);/, file);
  }
});
