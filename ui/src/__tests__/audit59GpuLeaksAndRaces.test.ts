// Source-level on purpose: the four portal viewer3d.js files are 3000 to 4300 line WebGL closures (three.js WebGLRenderer, GL queries) whose dispose, query-handle and race guards have no DOM output and cannot run in happy-dom, which has no WebGL; scripts/e2e_portal_pages.py loads the four portals in a real browser and fails on page or console errors, but no job asserts a clean dispose.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const REPO_ROOT = resolve(process.cwd(), '..');
const PORTALS = ['cgm', 'icm', 'igm', 'ism'] as const;
const NON_CGM_PORTALS = ['icm', 'igm', 'ism'] as const;

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

describe('Audit 59A — 3D Viewer & Render Studio GPU Resource Leaks & Async Races (Wave 86C)', () => {
  it('A59A-01: ICM, IGM, and ISM viewer3d.js track/cancel rqId, guard render/refineLater/motion/draw with disposed, and clear endT on dispose()', () => {
    for (const portal of NON_CGM_PORTALS) {
      const src = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      assert.match(src, /let\s+rq\s*=\s*false,\s*rqId\s*=\s*0,/, `${portal}: rqId must be declared`);
      assert.match(
        src,
        /function\s+render\(\)\s*\{\s*if\s*\(disposed\)\s*return;[\s\S]*?rqId\s*=\s*requestAnimationFrame\(now\s*=>\s*\{\s*rq\s*=\s*false;\s*rqId\s*=\s*0;\s*if\s*\(disposed\)\s*return;/,
        `${portal}: render() must guard disposed and store rqId`,
      );
      assert.match(
        src,
        /function\s+refineLater\(\)\s*\{\s*if\s*\(disposed\s*\|\|\s*accT\)\s*return;\s*accT\s*=\s*requestAnimationFrame\(\(\)\s*=>\s*\{\s*accT\s*=\s*0;\s*\n\s*if\s*\(disposed\s*\|\|\s*moving/,
        `${portal}: refineLater() must guard disposed`,
      );
      assert.match(
        src,
        /function\s+motion\(\)\s*\{\s*if\s*\(disposed\)\s*return;[\s\S]*?quietT\s*=\s*setTimeout\(\(\)\s*=>\s*\{\s*if\s*\(disposed\)\s*return;/,
        `${portal}: motion() must guard disposed`,
      );
      assert.match(
        src,
        /function\s+draw\(exact\s*=\s*true,\s*acc\s*=\s*false\)\s*\{\s*\n\s*if\s*\(disposed\)\s*return;/,
        `${portal}: draw() must guard disposed`,
      );
      assert.match(
        src,
        /endT\s*=\s*setTimeout\(\(\)\s*=>\s*\{\s*if\s*\(!disposed\s*&&\s*manifest\s*&&\s*species\)/,
        `${portal}: endT callback must guard !disposed`,
      );
      assert.match(
        src,
        /dispose\(\)\s*\{[\s\S]*?if\s*\(rqId\)\s*cancelAnimationFrame\(rqId\);\s*rqId\s*=\s*0;\s*rq\s*=\s*false;\s*clearTimeout\(endT\);\s*endT\s*=\s*0;/,
        `${portal}: dispose() must cancel rqId and clear endT`,
      );
    }
  });

  it('A59A-02: all 4 portals track pending WebGLQuery handles and delete them on re-calibration, context loss, poll completion, and dispose()', () => {
    for (const portal of PORTALS) {
      const src = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      assert.match(
        src,
        /let\s+calPoll\s*=\s*0,\s*calQueries\s*=\s*\[\];\s*\n\s*function\s+clearCalQueries\(\)\s*\{\s*\n\s*const\s+g\s*=\s*renderer\.getContext\?\.\(\);\s*\n\s*if\s*\(g\s*&&\s*calQueries\.length\)\s*\{\s*for\s*\(const\s+qy\s+of\s+calQueries\)\s*g\.deleteQuery\(qy\);\s*\}\s*\n\s*calQueries\s*=\s*\[\];\s*\n\s*\}/,
        `${portal}: clearCalQueries() helper must be defined`,
      );
      assert.match(
        src,
        /const\s+onCtxLost\s*=\s*ev\s*=>\s*\{[\s\S]*?if\s*\(calPoll\)\s*\{\s*cancelAnimationFrame\(calPoll\);\s*calPoll\s*=\s*0;\s*\}\s*\n\s*clearCalQueries\(\);/,
        `${portal}: onCtxLost must cancel calPoll and clearCalQueries()`,
      );
      assert.match(
        src,
        /function\s+calibrate\(\)\s*\{[\s\S]*?if\s*\(calPoll\)\s*\{\s*cancelAnimationFrame\(calPoll\);\s*calPoll\s*=\s*0;\s*\}\s*\n\s*clearCalQueries\(\);/,
        `${portal}: calibrate() must clearCalQueries() before re-calibrating`,
      );
      assert.match(
        src,
        /calQueries\s*=\s*allQ;[\s\S]*?if\s*\(disposed\s*\|\|\s*ctxLost\s*\|\|\s*calibrated\s*!==\s*sig\)\s*\{\s*clearCalQueries\(\);\s*return;\s*\}/,
        `${portal}: poll() must store calQueries and clearCalQueries() on abort`,
      );
      assert.match(
        src,
        /dispose\(\)\s*\{[\s\S]*?if\s*\(calPoll\)\s*cancelAnimationFrame\(calPoll\);\s*calPoll\s*=\s*0;\s*clearCalQueries\(\);/,
        `${portal}: dispose() must call clearCalQueries()`,
      );
    }
  });

  it('A59A-03: unified3d cgs:set-explorer-layer uses monotonic explorerLayerSeq to cancel stale fallback loops', () => {
    const src = readRepoFile('portals/unified3d/index.html');
    assert.match(src, /let\s+explorerLayerSeq\s*=\s*0;/);
    assert.match(
      src,
      /msg\.type\s*===\s*"cgs:set-explorer-layer"[\s\S]*?const\s+seq\s*=\s*\+\+explorerLayerSeq;[\s\S]*?for\s*\(const\s+cand\s+of\s+EXPLORER_LAYERS\[layerId\]\.fields\)\s*\{\s*\n\s*if\s*\(seq\s*!==\s*explorerLayerSeq\s*\|\|\s*cancelled\)\s*return;[\s\S]*?await\s+viewer\.setSpecies\(cand\)/,
    );
  });

  it('A59A-04: projection switch cancels camera preset animations, guards stale camera ref in applyFrame, and increments anim++ in all 4 viewers', () => {
    const unified = readRepoFile('portals/unified3d/index.html');
    assert.match(
      unified,
      /const\s+applyFrame\s*=\s*\(ease,\s*done\)\s*=>\s*\{\s*\n\s*if\s*\(!viewer\s*\|\|\s*viewer\.camera\s*!==\s*camera\)\s*\{\s*\n\s*cancelCameraPresetAnimation\(\{\s*clearActive:\s*false\s*\}\);\s*\n\s*return;\s*\n\s*\}/,
    );
    assert.match(
      unified,
      /msg\.type\s*===\s*"cgs:camera"[\s\S]*?if\s*\(typeof\s+msg\.projection\s*===\s*"string"\)\s*\{\s*\n\s*cancelCameraPresetAnimation\(\{\s*clearActive:\s*false\s*\}\);\s*\n\s*\}/,
    );
    assert.match(
      unified,
      /msg\.type\s*===\s*"cgs:set-projection"[\s\S]*?cancelCameraPresetAnimation\(\{\s*clearActive:\s*false\s*\}\);\s*\n\s*viewer\?\.setProjectionMode\?\.\(msg\.mode\);/,
    );

    for (const portal of PORTALS) {
      const src = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      assert.match(
        src,
        /function\s+setProjectionMode\(m\)\s*\{[\s\S]*?if\s*\(next\s*!==\s*projMode\)\s*\{\s*\n\s*anim\+\+;/,
        `${portal}: setProjectionMode() must increment anim++ on mode change`,
      );
    }
  });

  it('A59A-05: renderStudioCompat uses constant uBoxHalf for clip planes without redeclaring existing uBoxHalf', async () => {
    const src = readRepoFile('portals/cgm/js/renderStudioCompat.js');
    assert.match(src, /uClipMin\s*\*\s*uBoxHalf/);
    assert.match(src, /uClipMax\s*\*\s*uBoxHalf/);
    assert.doesNotMatch(src, /uClipMin\s*\*\s*uHalf\.x/);
    assert.doesNotMatch(src, /uClipMax\s*\*\s*uHalf\.x/);

    for (const portal of PORTALS) {
      const vSrc = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      assert.match(vSrc, /U\.uBoxHalf\.value\s*=\s*half\("L0"\)/, `${portal}: must sync U.uBoxHalf.value = half("L0")`);
    }

    // Behavioral check: import attachRenderStudioParity and verify both real raymarch.js shaders
    // (which already declare uniform float uBoxHalf) and shaders without uBoxHalf.
    const mod = await import(resolve(REPO_ROOT, 'portals/cgm/js/renderStudioCompat.js'));
    class FakeVec2 {
      constructor(public x = 0, public y = 0) {}
      set(x: number, y: number) { this.x = x; this.y = y; return this; }
    }
    class FakeVec3 {
      constructor(public x = 0, public y = 0, public z = 0) {}
      set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; return this; }
    }
    const baseCtx = {
      T: { Vector2: FakeVec2, Vector3: FakeVec3, HalfFloatType: 0, UnsignedByteType: 0, LinearFilter: 0, RGBAFormat: 0 },
      accRT: null,
      accType: 0,
      blitScene: null,
      blitCam: null,
      blitMat: null,
      renderer: null,
      canvas: null,
      el: null,
      layer: {},
      STAR_DEFAULT: { mu0: 25, Q: 4, sat: 1, gasMix: 0.8, mix: 0.9, dust: true },
      CMAPS: {},
      lut: () => null,
      getLastCmap: () => null,
      setLastCmap: () => {},
      setTransfer: () => {},
      baseSetStars: () => {},
      setGuides: () => {},
      setLines: () => {},
      setProjectionMode: () => {},
      setFov: () => {},
      setOrbit: () => {},
      getFullOrbit: () => false,
      getOrbitDeg: () => 20,
      setOrbitDeg: () => {},
      getMode: () => 'integral',
      render: () => {},
    };

    // Case 1: raymarch.js shader already declares `uniform float uBoxHalf, uN;` and `U.uBoxHalf = { value: 400 }`
    const U1: Record<string, { value: any }> = {
      uHalf: { value: new FakeVec3(1200, 300, 75) },
      uBoxHalf: { value: 400 },
    };
    const RM1 = {
      material: {
        fragmentShader: 'uniform vec3 uHalf; uniform float uBoxHalf, uN;\nuniform vec2 uDepthBounds;\nvoid main() {\n  float t0 = max(tb.x, 0.0), t1 = tb.y;\n}',
        needsUpdate: false,
      },
    };
    mod.attachRenderStudioParity({ ...baseCtx, RM: RM1, U: U1 });
    assert.equal(U1.uBoxHalf.value, 1200, 'existing U.uBoxHalf must sync to U.uHalf.value.x');
    const decls1 = RM1.material.fragmentShader.match(/uniform\s+float\s+[^;]*\buBoxHalf\b/g) || [];
    assert.equal(decls1.length, 1, 'must NOT redeclare uBoxHalf when shader already declares it');
    assert.match(RM1.material.fragmentShader, /uClipMin \* uBoxHalf/);
    assert.match(RM1.material.fragmentShader, /uClipMax \* uBoxHalf/);
    U1.uHalf.value.set(300, 75, 18.75);
    assert.equal(U1.uBoxHalf.value, 1200, 'uBoxHalf must remain constant when uHalf.x slides');

    // Case 2: shader without pre-existing uBoxHalf declaration
    const U2: Record<string, { value: any }> = {
      uHalf: { value: new FakeVec3(800, 200, 50) },
    };
    const RM2 = {
      material: {
        fragmentShader: 'uniform vec2 uDepthBounds;\nvoid main() {\n  float t0 = max(tb.x, 0.0), t1 = tb.y;\n}',
        needsUpdate: false,
      },
    };
    mod.attachRenderStudioParity({ ...baseCtx, RM: RM2, U: U2 });
    assert.equal(U2.uBoxHalf.value, 800);
    const decls2 = RM2.material.fragmentShader.match(/uniform\s+float\s+[^;]*\buBoxHalf\b/g) || [];
    assert.equal(decls2.length, 1, 'must declare uBoxHalf once when absent');
    U2.uHalf.value.set(200, 50, 12.5);
    assert.equal(U2.uBoxHalf.value, 800, 'uBoxHalf must remain constant when uHalf.x slides');
  });

  it('A59A-06: _attachThumb() unconditionally detaches prior thumbClick listener before attaching a new one in all 4 portals', () => {
    for (const portal of PORTALS) {
      const src = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      assert.match(
        src,
        /function\s+_attachThumb\(host,\s*o\s*=\s*\{\}\)\s*\{\s*\n\s*if\s*\(!host\)\s*throw\s+new\s+Error\("mountThumb: no host element"\);\s*\n\s*if\s*\(thumbHost\s*&&\s*thumbClick\)\s*\{\s*thumbHost\.removeEventListener\("click",\s*thumbClick\);\s*thumbClick\s*=\s*null;\s*\}/,
        `${portal}: _attachThumb() must detach prior thumbClick unconditionally`,
      );
    }
  });

  it('A59A-07: Viewport3D preserves persistent studio camera settings across scheduleReload() and flushes pendingStudioCamera before pendingProjection/pendingFov', () => {
    const src = readRepoFile('ui/src/components/Viewport3D.ts');

    // scheduleReload must strip reset and null bookmark instead of nulling pendingStudioCamera
    assert.match(
      src,
      /private\s+scheduleReload\(\):\s*void\s*\{[\s\S]*?if\s*\(this\.pendingStudioCamera\)\s*\{\s*\n\s*const\s*\{\s*reset:\s*_dropReset,\s*\.\.\.persistentCamera\s*\}\s*=\s*this\.pendingStudioCamera;\s*\n\s*this\.pendingStudioCamera\s*=\s*\{\s*\.\.\.persistentCamera,\s*bookmark:\s*null\s*\};\s*\n\s*\}/,
    );

    // syncLiveStateAfterReady must flush pendingStudioCamera BEFORE pendingProjection & pendingFov and strip one-shot flags
    const syncStart = src.indexOf('private syncLiveStateAfterReady(');
    assert.ok(syncStart >= 0, 'syncLiveStateAfterReady must exist');
    const syncSlice = src.slice(syncStart, syncStart + 4500);
    const studioCamIdx = syncSlice.indexOf("this.post({ type: 'cgs:camera', ...syncedCam })");
    const projIdx = syncSlice.indexOf("this.post({ type: 'cgs:set-projection'");
    const fovIdx = syncSlice.indexOf("this.post({ type: 'cgs:set-fov'");
    assert.ok(studioCamIdx >= 0, 'syncLiveStateAfterReady must post cgs:camera');
    assert.ok(projIdx >= 0, 'syncLiveStateAfterReady must post cgs:set-projection');
    assert.ok(fovIdx >= 0, 'syncLiveStateAfterReady must post cgs:set-fov');
    assert.ok(
      studioCamIdx < projIdx && studioCamIdx < fovIdx,
      'pendingStudioCamera must be flushed before pendingProjection and pendingFov',
    );
    assert.match(
      syncSlice,
      /if\s*\(this\.pendingStudioCamera\)\s*\{\s*\n\s*const\s+syncedCam\s*=\s*\{\s*\n\s*\.\.\.this\.pendingStudioCamera,\s*\n\s*autoOrbit:\s*state\.autoOrbit,\s*\n\s*explicitOrbit:\s*false,\s*\n\s*\};\s*\n\s*const\s*\{\s*reset:\s*_dropReset,\s*\.\.\.persistentCamera\s*\}\s*=\s*syncedCam;\s*\n\s*this\.pendingStudioCamera\s*=\s*\{\s*\.\.\.persistentCamera,\s*bookmark:\s*null\s*\};\s*\n\s*this\.post\(\{\s*type:\s*'cgs:camera',\s*\.\.\.syncedCam\s*\}\);/,
    );
  });

  it('A59A-08: applySceneSnapshot() guards disposed after await setSpecies() and increments anim++ before setting camera pose', () => {
    for (const portal of PORTALS) {
      const src = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      assert.match(
        src,
        /async\s+function\s+applySceneSnapshot\(snap\s*=\s*\{\}\)\s*\{[\s\S]*?if\s*\(snap\.species\s*&&\s*canShow\(snap\.species\)\)\s*await\s+setSpecies\(snap\.species\);\s*\n\s*if\s*\(disposed\)\s*return\s+false;[\s\S]*?anim\+\+;\s*\n\s*if\s*\(Array\.isArray\(snap\.pivot\)/,
        `${portal}: applySceneSnapshot() must guard disposed and increment anim++`,
      );
    }
  });

  it('A59A-09: ICM, IGM, and ISM bindAll() supports skipRender=true and draw() calls bindAll(false, true)', () => {
    for (const portal of NON_CGM_PORTALS) {
      const src = readRepoFile(`portals/${portal}/js/viewer3d.js`);
      assert.match(
        src,
        /function\s+bindAll\(wInstant\s*=\s*false,\s*skipRender\s*=\s*false\)\s*\{[\s\S]*?applyTfMode\(\);\s*syncTfCard\(true\);\s*lodStatus\(\);\s*aria\(\);\s*if\s*\(!skipRender\)\s*render\(\);/,
        `${portal}: bindAll() must support skipRender parameter`,
      );
      assert.match(
        src,
        /if\s*\(manifest\s*&&\s*species\s*&&\s*calcWinIdx\(\)\s*!==\s*curWinIdx\)\s*bindAll\(false,\s*true\);/,
        `${portal}: draw() must call bindAll(false, true)`,
      );
    }
  });
});
