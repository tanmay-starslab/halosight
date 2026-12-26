// Shared Render Studio, Post-FX shader, clip-plane, and star/dust parity helper
// for hosted ICM, IGM, and ISM viewer3d.js modules (A55B-02).
import {ionCubeModel, ionModelNote} from "../../shared/js/ion_cube_model.js";

export const POSTFX_BLIT_FRAGMENT = `uniform sampler2D uTex;
uniform float uExposure, uContrast, uSaturation, uBloomStr, uBloomThr;
uniform int uToneMode;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 o;
vec3 acesFilm(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
vec3 bloomTap(vec2 uv) {
  vec3 c = texture(uTex, clamp(uv, vec2(0.0), vec2(1.0))).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return c * smoothstep(uBloomThr, uBloomThr + 0.25, l);
}
void main() {
  vec3 col = texture(uTex, vUv).rgb;
  if (uBloomStr > 0.005) {
    vec2 t1 = uTexel * 2.5, t2 = uTexel * 5.5;
    vec3 glow = (
      bloomTap(vUv + vec2( t1.x,  0.0)) + bloomTap(vUv + vec2(-t1.x,  0.0)) +
      bloomTap(vUv + vec2( 0.0,  t1.y)) + bloomTap(vUv + vec2( 0.0, -t1.y)) +
      bloomTap(vUv + vec2( t2.x,  t2.y)) + bloomTap(vUv + vec2(-t2.x,  t2.y)) +
      bloomTap(vUv + vec2( t2.x, -t2.y)) + bloomTap(vUv + vec2(-t2.x, -t2.y))
    ) * 0.125;
    col += glow * (uBloomStr * 0.65);
  }
  col *= uExposure;
  if (uToneMode == 2) col = acesFilm(col);
  else if (uToneMode == 1) col = col / (vec3(1.0) + col);
  col = (col - 0.5) * uContrast + 0.5;
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, uSaturation);
  o = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

export const EXTRA_STUDIO_LUTS = {
  plasma: [[13, 8, 135], [126, 3, 168], [204, 71, 120], [248, 149, 64], [240, 249, 33]],
  turbo: [[48, 18, 59], [40, 187, 236], [162, 252, 60], [251, 128, 34], [122, 4, 3]],
  "ice-fire": [[6, 24, 56], [29, 120, 200], [229, 238, 245], [235, 122, 40], [110, 16, 8]],
};

export function attachRenderStudioParity(ctx) {
  const {
    T,
    RM,
    U,
    accRT,
    accType,
    blitScene,
    blitCam,
    blitMat,
    renderer,
    canvas,
    el,
    layer,
    STAR_DEFAULT,
    CMAPS,
    lut,
    getLastCmap,
    setLastCmap,
    setTransfer,
    baseSetStars,
    setGuides,
    setLines,
    setProjectionMode,
    setFov,
    setOrbit,
    getFullOrbit,
    getOrbitDeg,
    setOrbitDeg,
    getMode,
    setMode,
    applyTfMode,
    invalidateTfBaked,
    fieldTf,
    getSpecies,
    render,
    getCamera,
    getControls,
    getPerspCam,
    getOrthoCam,
    getDiskBasis,
    getStageEl,
    syncNearPlane,
    adaptiveCtl = null,
  } = ctx;

  // 1. Add uClipMin/uClipMax and uStarCrisp/uStarBloom uniforms & shader patches
  if (U && RM?.material) {
    if (!U.uClipMin) U.uClipMin = {value: new T.Vector3(-1, -1, -1)};
    if (!U.uClipMax) U.uClipMax = {value: new T.Vector3(1, 1, 1)};
    const boxHalf0 = Number.isFinite(U.uHalf?.value?.x) && U.uHalf.value.x > 0 ? U.uHalf.value.x : 200.0;
    if (!U.uBoxHalf) U.uBoxHalf = {value: boxHalf0};
    else U.uBoxHalf.value = boxHalf0;
    if (!U.uStarCrisp) U.uStarCrisp = {value: 1.0};
    if (!U.uStarBloom) U.uStarBloom = {value: 0.0};
    let fs = RM.material.fragmentShader || "";
    if (!fs.includes("uClipMin") && fs.includes("uniform vec2 uDepthBounds;")) {
      const boxHalfDecl = /\buBoxHalf\b/.test(fs) ? "" : " uniform float uBoxHalf;";
      fs = fs.replace(
        "uniform vec2 uDepthBounds;",
        `uniform vec2 uDepthBounds; uniform vec3 uClipMin, uClipMax;${boxHalfDecl} uniform float uStarCrisp, uStarBloom;`,
      );
      if (fs.includes("float t0 = max(tb.x, 0.0), t1 = tb.y;")) {
        fs = fs.replace(
          "float t0 = max(tb.x, 0.0), t1 = tb.y;",
          `vec3 cDir = mix(d, vec3(1e-12), lessThan(abs(d), vec3(1e-12)));
  vec3 cInv = 1.0 / cDir, cA = (uClipMin * uBoxHalf - o) * cInv, cB = (uClipMax * uBoxHalf - o) * cInv;
  vec3 cLo = min(cA, cB), cHi = max(cA, cB);
  float t0 = max(max(tb.x, max(max(cLo.x, cLo.y), cLo.z)), 0.0), t1 = min(tb.y, min(min(cHi.x, cHi.y), cHi.z));`,
        );
      }
      if (fs.includes("if (starOn && uStarFloor > 0.0) { float s0 = max(star.r, max(star.g, star.b)); star *= smoothstep(uStarFloor, 3.0 * uStarFloor, s0); }")) {
        fs = fs.replace(
          "if (starOn && uStarFloor > 0.0) { float s0 = max(star.r, max(star.g, star.b)); star *= smoothstep(uStarFloor, 3.0 * uStarFloor, s0); }",
          `if (starOn && uStarFloor > 0.0) { float s0 = max(star.r, max(star.g, star.b)); star *= smoothstep(uStarFloor, 3.0 * uStarFloor, s0); }
  if (starOn && uStarCrisp != 1.0) {
    float sMax = max(star.r, max(star.g, star.b));
    float crispGain = clamp(uStarCrisp, 0.2, 2.5);
    if (sMax > 1e-4) {
      float lift = pow(clamp(sMax, 0.0, 1.0), mix(1.0, 0.82, clamp(crispGain - 1.0, -0.5, 1.0)));
      star = clamp(star * (lift / sMax), 0.0, 1.0);
    }
  }
  if (starOn && uStarBloom > 0.0) {
    vec3 hi = max(star - vec3(0.52), vec3(0.0));
    star = min(vec3(1.0), star + pow(hi, vec3(1.5)) * (0.45 * uStarBloom));
  }`,
        );
      }
      RM.material.fragmentShader = fs;
      RM.material.needsUpdate = true;
    }
  }

  // 2. Upgrade blitMat with Post-FX uniforms & shader
  if (blitMat && blitMat.uniforms) {
    blitMat.uniforms.uExposure = {value: 1.0};
    blitMat.uniforms.uContrast = {value: 1.0};
    blitMat.uniforms.uSaturation = {value: 1.0};
    blitMat.uniforms.uToneMode = {value: 0};
    blitMat.uniforms.uBloomStr = {value: 0.0};
    blitMat.uniforms.uBloomThr = {value: 0.72};
    blitMat.uniforms.uTexel = {value: new T.Vector2(1 / 512, 1 / 512)};
    blitMat.fragmentShader = POSTFX_BLIT_FRAGMENT;
    blitMat.needsUpdate = true;
  }

  // 3. Vignette overlay
  let vignetteOv = null;
  if (typeof document !== "undefined" && el) {
    vignetteOv = document.createElement("div");
    vignetteOv.className = "v3d-vignette-ov";
    vignetteOv.style.cssText =
      "position:absolute;inset:0;pointer-events:none;z-index:2;opacity:0;transition:opacity 120ms ease;";
    el.appendChild(vignetteOv);
  }

  let studioPostFx = {
    exposure: 1.0,
    contrast: 1.0,
    saturation: 1.0,
    toneMapping: "linear",
    bloomStrength: 0.0,
    bloomThreshold: 0.72,
    vignette: 0.0,
    backdrop: "deep-space",
  };
  layer.starCrispness = layer.starCrispness ?? 1.0;
  layer.starPointSize = layer.starPointSize ?? 1.0;
  layer.starBloom = layer.starBloom ?? 0.0;
  layer.dustStrength = layer.dustStrength ?? 1.0;
  /* No analytic dust disk in any fork: uDustObj = 1 makes dustDiskKv draw only deposited dust, as the CGM viewer does.
     shortcut: the synced ICM viewer3d.js still carries the fixed 22 kpc sheet; drop this once icm-atlas removes it */
  if (U?.uDustObj) U.uDustObj.value = 1;

  function setStarsCompat(o = {}) {
    const dustStr = o.dustStrength ?? o.dustOpacity;
    if (Number.isFinite(+dustStr) && dustStr !== null && dustStr !== undefined) {
      layer.dustStrength = Math.min(2.0, Math.max(0, +dustStr));
    }
    const crispVal = o.crispness ?? o.starCrispness;
    if (Number.isFinite(+crispVal) && crispVal !== null && crispVal !== undefined) {
      layer.starCrispness = Math.min(2.5, Math.max(0.2, +crispVal));
    }
    const ptVal = o.pointSize ?? o.starPointSize;
    if (Number.isFinite(+ptVal) && ptVal !== null && ptVal !== undefined) {
      layer.starPointSize = Math.min(3.0, Math.max(0.5, +ptVal));
    }
    const bloomVal = o.bloomStrength ?? o.starBloom;
    if (Number.isFinite(+bloomVal) && bloomVal !== null && bloomVal !== undefined) {
      layer.starBloom = Math.min(1.5, Math.max(0, +bloomVal));
    }
    const res = baseSetStars(o);
    if (U?.uDust) U.uDust.value = layer.dust ? layer.dustStrength : 0.0;
    if (U?.uStarCrisp) U.uStarCrisp.value = layer.starCrispness;
    if (U?.uStarBloom) U.uStarBloom.value = Math.max(layer.starBloom, studioPostFx.bloomStrength || 0);
    render();
    return {...res, ...layer};
  }

  function setClipPlanes(clip = {}) {
    const xMin = Number.isFinite(+clip.xMin) ? Math.max(-1, Math.min(0.96, +clip.xMin)) : -1;
    const xMax = Number.isFinite(+clip.xMax) ? Math.max(xMin + 0.04, Math.min(1, +clip.xMax)) : 1;
    const yMin = Number.isFinite(+clip.yMin) ? Math.max(-1, Math.min(0.96, +clip.yMin)) : -1;
    const yMax = Number.isFinite(+clip.yMax) ? Math.max(yMin + 0.04, Math.min(1, +clip.yMax)) : 1;
    const zMin = Number.isFinite(+clip.zMin) ? Math.max(-1, Math.min(0.96, +clip.zMin)) : -1;
    const zMax = Number.isFinite(+clip.zMax) ? Math.max(zMin + 0.04, Math.min(1, +clip.zMax)) : 1;
    if (U?.uClipMin) U.uClipMin.value.set(xMin, yMin, zMin);
    if (U?.uClipMax) U.uClipMax.value.set(xMax, yMax, zMax);
    render();
  }

  function setPostFx(fx = {}) {
    studioPostFx = {...studioPostFx, ...fx};
    const exposure = Number.isFinite(+studioPostFx.exposure) ? Math.max(0.3, Math.min(4.0, +studioPostFx.exposure)) : 1.0;
    const contrast = Number.isFinite(+studioPostFx.contrast) ? Math.max(0.5, Math.min(2.0, +studioPostFx.contrast)) : 1.0;
    const saturation = Number.isFinite(+studioPostFx.saturation) ? Math.max(0.0, Math.min(2.0, +studioPostFx.saturation)) : 1.0;
    const bloomStr = Number.isFinite(+studioPostFx.bloomStrength) ? Math.max(0.0, Math.min(1.5, +studioPostFx.bloomStrength)) : 0.0;
    const bloomThr = Number.isFinite(+studioPostFx.bloomThreshold) ? Math.max(0.2, Math.min(1.0, +studioPostFx.bloomThreshold)) : 0.72;
    const vignette = Number.isFinite(+studioPostFx.vignette) ? Math.max(0.0, Math.min(1.0, +studioPostFx.vignette)) : 0.0;
    const toneMode = studioPostFx.toneMapping === "aces" ? 2 : studioPostFx.toneMapping === "reinhard" ? 1 : 0;

    if (renderer) {
      if (toneMode === 1 && T.ReinhardToneMapping !== undefined) renderer.toneMapping = T.ReinhardToneMapping;
      else if (toneMode === 2 && T.ACESFilmicToneMapping !== undefined) renderer.toneMapping = T.ACESFilmicToneMapping;
      else if (T.NoToneMapping !== undefined) renderer.toneMapping = T.NoToneMapping;
      renderer.toneMappingExposure = exposure;
    }
    if (blitMat?.uniforms) {
      blitMat.uniforms.uExposure.value = exposure;
      blitMat.uniforms.uContrast.value = contrast;
      blitMat.uniforms.uSaturation.value = saturation;
      blitMat.uniforms.uToneMode.value = toneMode;
      blitMat.uniforms.uBloomStr.value = bloomStr;
      blitMat.uniforms.uBloomThr.value = bloomThr;
    }
    if (U?.uStarBloom) U.uStarBloom.value = Math.max(layer.starBloom, bloomStr);

    if (U?.uBg && renderer && el) {
      if (studioPostFx.backdrop === "pure-black") {
        U.uBg.value.set(0, 0, 0);
        renderer.setClearColor(0x000000, 1);
        el.style.background = "#000000";
      } else if (studioPostFx.backdrop === "paper-light") {
        U.uBg.value.set(244 / 255, 243 / 255, 238 / 255);
        renderer.setClearColor(0xf4f3ee, 1);
        el.style.background = "#f4f3ee";
      } else {
        U.uBg.value.set(5 / 255, 7 / 255, 11 / 255);
        renderer.setClearColor(0x05070b, 1);
        el.style.background = "#05070b";
      }
    }
    if (canvas) canvas.style.filter = "";
    if (vignetteOv) {
      if (vignette > 0.005) {
        const edgeAlpha = Math.min(0.88, vignette * 0.78).toFixed(3);
        vignetteOv.style.background = `radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 44%, rgba(0,0,0,${edgeAlpha}) 100%)`;
        vignetteOv.style.opacity = "1";
      } else {
        vignetteOv.style.opacity = "0";
      }
    }
    render();
  }

  let postFxCanvas = null;
  function compositePostFxToCanvas(sourceCanvas) {
    if (!sourceCanvas || sourceCanvas.width <= 0 || sourceCanvas.height <= 0) return sourceCanvas;
    const vignette = Number.isFinite(+studioPostFx.vignette) ? Math.max(0.0, Math.min(1.0, +studioPostFx.vignette)) : 0;
    if (vignette <= 0.005) return sourceCanvas;
    if (!postFxCanvas) postFxCanvas = document.createElement("canvas");
    const out = postFxCanvas;
    if (out.width !== sourceCanvas.width) out.width = sourceCanvas.width;
    if (out.height !== sourceCanvas.height) out.height = sourceCanvas.height;
    const c2d = out.getContext("2d");
    if (!c2d) return sourceCanvas;
    c2d.clearRect(0, 0, out.width, out.height);
    c2d.drawImage(sourceCanvas, 0, 0, out.width, out.height);
    const cx = out.width * 0.5, cy = out.height * 0.5;
    const rOuter = Math.hypot(cx, cy);
    const grad = c2d.createRadialGradient(cx, cy, rOuter * 0.44, cx, cy, rOuter);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, `rgba(0,0,0,${Math.min(0.88, vignette * 0.78).toFixed(3)})`);
    c2d.fillStyle = grad;
    c2d.fillRect(0, 0, out.width, out.height);
    return out;
  }

  function setStudioOverlays(ov = {}) {
    if (ov.showVirialSphere !== undefined) setGuides({ring: !!ov.showVirialSphere});
    if (ov.showScaleBar !== undefined) setGuides({scale: !!ov.showScaleBar});
    if (ov.showSightlines !== undefined) setLines(ov.showSightlines ? "all" : "none");
    render();
  }

  let studioQualitySpv = null;
  let movieQualitySuspend = false;
  let studioTf2d = null;
  let studioTf2dTex = null;
  let studioTf2dPrevTex = null;
  let turntableSweepOn = false;
  let turntablePhase = 0;
  const _spinElevAxis = new T.Vector3();
  let moveRT = null;

  function applyStudioTf2dUniforms() {
    if (!studioTf2d?.enabled || !U) return false;
    if (U.uTFOn) U.uTFOn.value = 1;
    if (U.uTF2D) U.uTF2D.value = 1;
    const sp = getSpecies?.();
    const volS = sp && typeof fieldTf === "function" ? fieldTf(sp, "volume") : null;
    if (U.uTFWin) {
      if (volS && Number.isFinite(+volS.lo) && Number.isFinite(+volS.hi)) {
        U.uTFWin.value.set(+volS.lo, +volS.hi);
      } else if (U.uWin?.value) {
        U.uTFWin.value.set(U.uWin.value.x, U.uWin.value.y);
      }
    }
    if (U.uGradMax) U.uGradMax.value = studioTf2d.gradMax;
    if (U.uShade) U.uShade.value = studioTf2d.shade;
    if (U.uTFW) U.uTFW.value = 0;
    if (U.uGamma) U.uGamma.value = 0;
    return true;
  }

  function setTransferFunction2D(msg = {}) {
    const enabled = Boolean(msg && msg.enabled && msg.lut && msg.lut.rgba);
    if (!enabled) {
      studioTf2d = null;
      if (studioTf2dTex) {
        if (U?.uTF && U.uTF.value === studioTf2dTex && studioTf2dPrevTex) {
          U.uTF.value = studioTf2dPrevTex;
        }
        studioTf2dTex.dispose?.();
        studioTf2dTex = null;
        studioTf2dPrevTex = null;
      }
      invalidateTfBaked?.();
      if (typeof applyTfMode === "function") {
        applyTfMode();
      } else {
        if (U?.uTFOn) U.uTFOn.value = 0;
        if (U?.uTF2D) U.uTF2D.value = 0;
        if (U?.uShade) U.uShade.value = 0;
      }
      render();
      return { enabled: false, presetId: null };
    }
    const w = Math.max(2, Math.round(Number(msg.lut.valueBins) || 256));
    const h = Math.max(2, Math.round(Number(msg.lut.gradientBins) || 64));
    const raw = msg.lut.rgba instanceof Uint8Array ? msg.lut.rgba : new Uint8Array(msg.lut.rgba);
    const expected = w * h * 4;
    if (raw.length < expected) return { enabled: false, presetId: null };
    const existingTex = (U?.uTF?.value && U.uTF.value !== studioTf2dTex ? U.uTF.value : null) || RM?.tfTex || null;
    if (existingTex?.image?.data?.length === expected) {
      if (studioTf2dTex) {
        studioTf2dTex.dispose?.();
        studioTf2dTex = null;
        studioTf2dPrevTex = null;
      }
      existingTex.image.data.set(raw.subarray(0, expected));
      existingTex.needsUpdate = true;
      if (U?.uTF && U.uTF.value !== existingTex) U.uTF.value = existingTex;
    } else if (T?.DataTexture) {
      if (!studioTf2dPrevTex && U?.uTF?.value && U.uTF.value !== studioTf2dTex) {
        studioTf2dPrevTex = U.uTF.value;
      }
      if (studioTf2dTex) studioTf2dTex.dispose?.();
      studioTf2dTex = new T.DataTexture(new Uint8Array(raw.subarray(0, expected)), w, h, T.RGBAFormat, T.UnsignedByteType);
      studioTf2dTex.minFilter = studioTf2dTex.magFilter = T.LinearFilter;
      studioTf2dTex.wrapS = studioTf2dTex.wrapT = T.ClampToEdgeWrapping;
      studioTf2dTex.needsUpdate = true;
      if (U?.uTF) U.uTF.value = studioTf2dTex;
    }
    const shading = msg.config?.shading || {};
    const gradEmph = Number.isFinite(+shading.gradientEmphasis) ? Math.max(0.25, Math.min(4.0, +shading.gradientEmphasis)) : 1.0;
    const gradMax = Math.max(0.08, Math.min(2.0, 0.5 / gradEmph));
    const diff = Number.isFinite(+shading.diffuse) ? Math.max(0, Math.min(1, +shading.diffuse)) : 0.62;
    const spec = Number.isFinite(+shading.specular) ? Math.max(0, Math.min(1, +shading.specular)) : 0.25;
    const shade = Math.max(0, Math.min(1, diff * 0.7 + spec * 0.5));
    studioTf2d = {
      enabled: true,
      presetId: typeof msg.presetId === "string" ? msg.presetId : "custom",
      gradMax,
      shade,
      width: w,
      height: h,
    };
    if (getMode?.() !== "volume" && typeof setMode === "function") {
      setMode("volume");
    }
    applyStudioTf2dUniforms();
    render();
    return { enabled: true, presetId: studioTf2d.presetId, width: w, height: h };
  }

  function buildStudioLutBytes(cmapId, gammaVal, scaleMode, isoEnabled, isoThreshold) {
    const out = new Uint8Array(256 * 4);
    const base = typeof lut === "function" ? lut(cmapId, 256) : null;
    if (!base || base.length < 256 * 4) return out;
    const rawGamma = gammaVal === null || gammaVal === undefined || gammaVal === "" ? NaN : Number(gammaVal);
    const g = Number.isFinite(rawGamma) && rawGamma !== 0 ? Math.max(0.25, Math.min(3.5, rawGamma)) : 1.0;
    const isLin = scaleMode === "linear";
    const isoOn = Boolean(isoEnabled);
    const rawIso = isoThreshold === null || isoThreshold === undefined || isoThreshold === "" ? NaN : Number(isoThreshold);
    const isoT = Number.isFinite(rawIso) ? Math.max(0.02, Math.min(0.98, rawIso)) : 0.45;
    for (let i = 0; i < 256; i++) {
      let t = i / 255;
      if (isLin) t = Math.pow(t, 0.72);
      t = Math.max(0, Math.min(1, Math.pow(t, 1 / g)));
      const src = Math.min(255, Math.round(t * 255)) * 4;
      let r = base[src], gr = base[src + 1], b = base[src + 2];
      if (isoOn) {
        const dist = (i / 255) - isoT;
        const band = Math.exp(-(dist * dist) / (2 * 0.032 * 0.032));
        const scale = 0.22 + 0.78 * band;
        r = Math.min(255, r * scale + band * 75);
        gr = Math.min(255, gr * scale + band * 75);
        b = Math.min(255, b * scale + band * 75);
      }
      out[i * 4] = Math.round(Math.max(0, Math.min(255, r)));
      out[i * 4 + 1] = Math.round(Math.max(0, Math.min(255, gr)));
      out[i * 4 + 2] = Math.round(Math.max(0, Math.min(255, b)));
      out[i * 4 + 3] = 255;
    }
    return out;
  }

  function hasShaderPostFx() {
    if (!blitMat?.uniforms) return false;
    return (
      Math.abs(blitMat.uniforms.uExposure.value - 1) > 1e-3 ||
      Math.abs(blitMat.uniforms.uContrast.value - 1) > 1e-3 ||
      Math.abs(blitMat.uniforms.uSaturation.value - 1) > 1e-3 ||
      blitMat.uniforms.uToneMode.value !== 0 ||
      blitMat.uniforms.uBloomStr.value > 0.005
    );
  }

  function renderWithPostFx(volScene, camera, accSize) {
    if (!renderer || !blitScene || !blitCam || !blitMat?.uniforms) return false;
    if (!moveRT) {
      moveRT = new T.WebGLRenderTarget(1, 1, {
        type: accType ?? T.UnsignedByteType,
        format: T.RGBAFormat,
        depthBuffer: false,
        stencilBuffer: false,
        minFilter: T.LinearFilter,
        magFilter: T.LinearFilter,
        generateMipmaps: false,
      });
    }
    const mw = Math.max(1, accSize.x), mh = Math.max(1, accSize.y);
    if (moveRT.width !== mw || moveRT.height !== mh) moveRT.setSize(mw, mh);
    renderer.setRenderTarget(moveRT);
    renderer.autoClear = true;
    renderer.render(volScene, camera);
    renderer.setRenderTarget(null);
    blitMat.uniforms.uTex.value = moveRT.texture;
    if (blitMat.uniforms.uTexel) blitMat.uniforms.uTexel.value.set(1 / mw, 1 / mh);
    renderer.autoClear = true;
    renderer.render(blitScene, blitCam);
    if (accRT) blitMat.uniforms.uTex.value = accRT.texture;
    return true;
  }

  function effectiveStarLodC(baseStarLodC) {
    const crisp = Number.isFinite(+layer.starCrispness) ? +layer.starCrispness : 1.0;
    const pt = Number.isFinite(+layer.starPointSize) ? +layer.starPointSize : 1.0;
    return Math.max(0.25, baseStarLodC / Math.max(0.5, Math.min(2.0, crisp / Math.max(0.5, pt))));
  }

  function applyTurntableSweep(spinOff, ax, dt, th) {
    if (!turntableSweepOn || th) return;
    const dtSec = Math.min(dt, 250) / 1000;
    turntablePhase += dtSec;
    _spinElevAxis.crossVectors(spinOff, ax);
    if (_spinElevAxis.lengthSq() > 1e-6) {
      _spinElevAxis.normalize();
      const curPolar = Math.acos(Math.max(-1, Math.min(1, spinOff.dot(ax) / Math.max(spinOff.length(), 1e-6))));
      const rawDelta = Math.cos(turntablePhase * 0.9) * 0.27 * dtSec;
      const nextPolar = Math.max(0.15, Math.min(Math.PI - 0.15, curPolar + rawDelta));
      const elevDelta = nextPolar - curPolar;
      if (Math.abs(elevDelta) > 1e-6) {
        spinOff.applyAxisAngle(_spinElevAxis, elevDelta);
      }
    }
  }

  function setCameraControls(cam = {}) {
    if (Number.isFinite(+cam.orbitSpeed)) {
      const spd = Math.max(0, Math.min(45, +cam.orbitSpeed));
      setOrbitDeg(cam.orbitReverse ? -spd : spd);
      const rounded = Math.round(spd);
      const spdIn = typeof document !== "undefined" ? document.getElementById("v3-orbit-speed") : null;
      const spdOut = typeof document !== "undefined" ? document.getElementById("v3-orbit-speed-o") : null;
      if (spdIn) spdIn.value = String(rounded);
      if (spdOut) spdOut.textContent = rounded + "°/s";
    } else if (typeof cam.orbitReverse === "boolean") {
      setOrbitDeg(Math.abs(getOrbitDeg()) * (cam.orbitReverse ? -1 : 1));
    }
    if (typeof cam.turntableSweep === "boolean") {
      turntableSweepOn = cam.turntableSweep;
    }
    /* The turntable sweep modulates a running orbit; it never starts or holds the orbit itself. */
    if (typeof cam.autoOrbit === "boolean") {
      const wantOrbit = cam.autoOrbit;
      if (wantOrbit || cam.explicitOrbit !== false) {
        if (wantOrbit !== !!getFullOrbit?.()) setOrbit(wantOrbit);
      }
    }
    if (typeof cam.projection === "string") setProjectionMode(cam.projection === "ortho" ? "ortho" : "persp");
    if (Number.isFinite(+cam.fov)) setFov(+cam.fov);
    const activeCam = typeof getCamera === "function" ? getCamera() : null;
    const ctrl = typeof getControls === "function" ? getControls() : null;
    const oCam = typeof getOrthoCam === "function" ? getOrthoCam() : null;
    if (activeCam && ctrl && T) {
      let moved = false;
      if (Array.isArray(cam.target) && cam.target.length === 3 && cam.target.every(x => Number.isFinite(+x))) {
        ctrl.target.set(+cam.target[0], +cam.target[1], +cam.target[2]);
        moved = true;
      }
      if (Array.isArray(cam.position) && cam.position.length === 3 && cam.position.every(x => Number.isFinite(+x))) {
        activeCam.position.set(+cam.position[0], +cam.position[1], +cam.position[2]);
        moved = true;
      } else if (
        Number.isFinite(+cam.azimuthDeg) ||
        Number.isFinite(+cam.elevationDeg) ||
        Number.isFinite(+cam.zoomKpc) ||
        Number.isFinite(+cam.distance)
      ) {
        const basis = typeof getDiskBasis === "function" ? getDiskBasis() : null;
        const Lv = basis?.Lv || new T.Vector3(0, 0, 1);
        const Xv = basis?.Xv || new T.Vector3(1, 0, 0);
        const Yv = basis?.Yv || new T.Vector3(0, 1, 0);
        const curOff = activeCam.position.clone().sub(ctrl.target);
        const curDist = Math.max(1e-3, curOff.length());
        const az = Number.isFinite(+cam.azimuthDeg) ? (+cam.azimuthDeg * Math.PI) / 180 : Math.atan2(curOff.dot(Yv), curOff.dot(Xv));
        const el = Number.isFinite(+cam.elevationDeg)
          ? (Math.max(-89, Math.min(89, +cam.elevationDeg)) * Math.PI) / 180
          : Math.asin(Math.max(-1, Math.min(1, curOff.dot(Lv) / curDist)));
        const cosE = Math.cos(el);
        const dir = Lv.clone().multiplyScalar(Math.sin(el))
          .addScaledVector(Xv, cosE * Math.cos(az))
          .addScaledVector(Yv, cosE * Math.sin(az)).normalize();
        const fovRad = ((Number.isFinite(+cam.fov) ? +cam.fov : (activeCam.fov || 22)) * Math.PI) / 360;
        const targetDist = Number.isFinite(+cam.distance) && +cam.distance > 0
          ? +cam.distance
          : Number.isFinite(+cam.zoomKpc) && +cam.zoomKpc > 0 && !activeCam.isOrthographicCamera
            ? +cam.zoomKpc / Math.max(1e-4, Math.tan(fovRad))
            : curDist;
        activeCam.position.copy(ctrl.target).addScaledVector(dir, targetDist);
        const u = Lv.clone().addScaledVector(dir, -Lv.dot(dir));
        activeCam.up.copy(u.lengthSq() > 1e-8 ? u.normalize() : Yv.clone());
        if (activeCam.isOrthographicCamera && Number.isFinite(+cam.zoomKpc) && +cam.zoomKpc > 0 && Number.isFinite(activeCam.top)) {
          const minZ = Number.isFinite(ctrl.minZoom) && ctrl.minZoom > 0 ? ctrl.minZoom : 0.05;
          const maxZ = Number.isFinite(ctrl.maxZoom) && ctrl.maxZoom > 0 ? ctrl.maxZoom : 200;
          activeCam.zoom = Math.max(minZ, Math.min(maxZ, Math.abs(activeCam.top) / +cam.zoomKpc));
        }
        moved = true;
      }
      if (Array.isArray(cam.up) && cam.up.length === 3 && cam.up.every(x => Number.isFinite(+x))) {
        const upVec = new T.Vector3(+cam.up[0], +cam.up[1], +cam.up[2]);
        if (upVec.lengthSq() > 1e-8) {
          activeCam.up.copy(upVec.normalize());
          moved = true;
        }
      }
      if (oCam && Number.isFinite(+cam.orthoTop) && +cam.orthoTop > 0) {
        const stEl = typeof getStageEl === "function" ? getStageEl() : null;
        const aspect = (stEl?.clientWidth || 600) / Math.max(stEl?.clientHeight || 400, 1);
        const hv = +cam.orthoTop;
        oCam.top = hv; oCam.bottom = -hv; oCam.left = -hv * aspect; oCam.right = hv * aspect;
        moved = true;
      }
      if (oCam && Number.isFinite(+cam.orthoZoom) && +cam.orthoZoom > 0) {
        const minZ = Number.isFinite(ctrl.minZoom) && ctrl.minZoom > 0 ? ctrl.minZoom : 0.05;
        const maxZ = Number.isFinite(ctrl.maxZoom) && ctrl.maxZoom > 0 ? ctrl.maxZoom : 200;
        oCam.zoom = Math.max(minZ, Math.min(maxZ, +cam.orthoZoom));
        moved = true;
      }
      if (moved) {
        oCam?.updateProjectionMatrix?.();
        if (typeof syncNearPlane === "function") syncNearPlane();
        activeCam.lookAt(ctrl.target);
        ctrl.update();
      }
    }
    render();
  }

  let customLutSpecies = null;
  function applyRenderStudio(state = {}) {
    if (!state || typeof state !== "object") return;
    if (state.volume && typeof state.volume === "object") {
      const v = state.volume;
      const tfPatch = {};
      if (Number.isFinite(+v.opacity)) tfPatch.opacity = Math.max(0.05, Math.min(1, +v.opacity));
      if (getMode() === "volume") {
        if (Number.isFinite(+v.densityFloor)) tfPatch.lo = +v.densityFloor;
        if (Number.isFinite(+v.densityCeiling)) tfPatch.hi = +v.densityCeiling;
      }
      const resolvedCmap = typeof v.colormap === "string" ? v.colormap : "inferno";
      if (typeof v.colormap === "string" && Array.isArray(CMAPS) && CMAPS.includes(v.colormap)) tfPatch.cmap = v.colormap;
      if (Object.keys(tfPatch).length > 0) setTransfer(tfPatch);
      if (v.quality === "draft") studioQualitySpv = 0.65;
      else if (v.quality === "ultra") studioQualitySpv = 2.2;
      else if (v.quality === "balanced") studioQualitySpv = null;
      if (studioQualitySpv !== null && U?.uSpv) {
        U.uSpv.value = adaptiveCtl ? adaptiveCtl.clampExactSpv(studioQualitySpv) : studioQualitySpv;
      }
      if (RM?.lutTex?.image?.data && typeof lut === "function") {
        const curLast = getLastCmap ? getLastCmap() : null;
        const hasCustomTransform =
          Math.abs((v.gamma ?? 1.0) - 1.0) > 1e-3 ||
          (v.scaleMode ?? "log") !== "log" ||
          Boolean(v.isoEnabled) ||
          !(Array.isArray(CMAPS) && CMAPS.includes(resolvedCmap));
        const needsCustomLut =
          hasCustomTransform ||
          resolvedCmap !== "inferno" ||
          curLast === "__studio_custom__";
        if (needsCustomLut) {
          const lutBytes = buildStudioLutBytes(
            resolvedCmap,
            v.gamma ?? 1.0,
            v.scaleMode ?? "log",
            v.isoEnabled ?? false,
            v.isoThreshold ?? 0.45,
          );
          RM.lutTex.image.data.set(lutBytes);
          RM.lutTex.needsUpdate = true;
          setLastCmap?.(hasCustomTransform ? "__studio_custom__" : resolvedCmap);
          customLutSpecies = hasCustomTransform ? (ctx.getSpecies?.() ?? null) : null;
        }
      }
      if (studioTf2d?.enabled) applyStudioTf2dUniforms();
      else if (U?.uShade) U.uShade.value = v.isoEnabled ? 0.55 : 0.0;
    }
    if (state.stars && typeof state.stars === "object") {
      const s = state.stars;
      const blend = Number.isFinite(+s.gasStarsBlend) ? Math.max(0, Math.min(1, +s.gasStarsBlend)) : 0.5;
      const bright = Number.isFinite(+s.brightness) ? Math.max(0.2, Math.min(3.0, +s.brightness)) : 1.0;
      const crisp = Number.isFinite(+s.crispness) ? Math.max(0.2, Math.min(2.5, +s.crispness)) : 1.0;
      setStarsCompat({
        on: s.starsVisible,
        dust: s.dustVisible,
        ...(typeof s.dustLaw === "string" ? {dustLaw: s.dustLaw} : {}),
        gasMix: Math.min(1, Math.max(0, (1 - blend) * 1.7)),
        mix: Math.min(1, Math.max(0, blend * 1.8)),
        mu0: Math.max(14, Math.min(28, STAR_DEFAULT.mu0 + 2.5 * Math.log10(bright))),
        Q: Math.max(0.5, Math.min(40, 8 * crisp)),
        crispness: crisp,
        ...(Number.isFinite(+s.dustStrength) ? {dustStrength: +s.dustStrength} : {}),
        ...(Number.isFinite(+s.pointSize) ? {pointSize: +s.pointSize} : {}),
      });
    }
    if (state.overlays && typeof state.overlays === "object") setStudioOverlays(state.overlays);
    if (state.postfx && typeof state.postfx === "object") setPostFx(state.postfx);
    if (state.clip && typeof state.clip === "object") setClipPlanes(state.clip);
    render();
  }

  function disposeParity() {
    if (moveRT) {
      moveRT.dispose();
      moveRT = null;
    }
    if (studioTf2dTex) {
      studioTf2dTex.dispose?.();
      studioTf2dTex = null;
      studioTf2dPrevTex = null;
    }
    vignetteOv?.remove();
    vignetteOv = null;
  }

  return {
    applyRenderStudio,
    setCameraControls,
    setPostFx,
    setClipPlanes,
    setTransferFunction2D,
    isStudioTf2dActive: () => Boolean(studioTf2d?.enabled),
    applyStudioTf2dUniforms,
    getStudioTf2dPresetId: () => (studioTf2d?.enabled ? studioTf2d.presetId : null),
    buildStudioLutBytes,
    setStudioOverlays,
    compositePostFxToCanvas,
    blitMat,
    getPostFxState: () => ({ ...studioPostFx }),
    setStars: setStarsCompat,
    hasShaderPostFx,
    renderWithPostFx,
    effectiveStarLodC,
    getQualitySpv: () => (movieQualitySuspend ? null : studioQualitySpv),
    setMovieQualitySuspend: on => { movieQualitySuspend = !!on; },
    applyTurntableSweep,
    disposeParity,
    getCustomLutSpecies: () => (getLastCmap?.() === "__studio_custom__" ? customLutSpecies : null),
  };
}

/**
 * Shared viewer3d parity methods (getExportCube, getCameraPose, renderMovieFrame, endMovie,
 * availableCompareFields, captureCompareFrames) for hosted ICM, IGM, and ISM viewers.
 */
export function buildExportCube({
  maxN = 128,
  manifest,
  species,
  mode,
  isVel,
  fld,
  TEX,
  keyOf,
  half,
  half2,
  mask0,
  fieldTf,
  lab,
  VOL,
  boxScale = 1,
  lut,
  RM,
  lastCmap,
  customLutSpecies = null,
  projMode = "persp",
  hVis,
  camera,
  controls,
  perspCam,
  orthoCam,
  curFov,
  toDisk,
  galaxy,
}) {
  const k = species;
  if (!manifest || !k || mode === "emission" || isVel(k) || !fld(k)) {
    return { error: "No gas cube for this view" };
  }
  const fovDeg = Number.isFinite(+perspCam?.fov) && +perspCam.fov > 0
    ? +perspCam.fov
    : (Number.isFinite(+curFov) && +curFov > 0 ? +curFov : 45);
  const tanHalf = Math.max(Math.tan(fovDeg * Math.PI / 360), 1e-4);
  const hv = projMode === "ortho"
    ? (typeof hVis === "function"
        ? Math.max(1e-4, hVis())
        : Math.max(1e-4, (orthoCam?.top || 100) / Math.max(orthoCam?.zoom || 1, 1e-4)))
    : camera.position.distanceTo(controls.target) * tanHalf;
  const orthoAspect = orthoCam && orthoCam.top > 0 && Number.isFinite(orthoCam.right)
    ? orthoCam.right / orthoCam.top
    : 1;
  const aspect = Math.max(1, perspCam?.aspect || orthoAspect || 1);
  const seen = hv * aspect;
  const L = (seen <= half("L1") ? ["L1", "L0"] : ["L0", "L1"]).find(l => {
    const it = TEX.get(keyOf("gas", k, l));
    const m = (manifest?.levels?.[l]?.n || 256) >> 1;
    return it?.sub && it.sub.length === m * m * m;
  });
  if (!L) return { error: "The cube is still loading" };
  const it = TEX.get(keyOf("gas", k, L));
  const src = it.sub;
  let data = src;
  let n = Math.round(Math.cbrt(src.length));
  while (n > maxN) {
    data = half2(data, n);
    n >>= 1;
  }
  if (data === src) data = src.slice();
  const f = fld(k);
  const s = fieldTf(k, "volume");
  const fullN = it.n || manifest?.levels?.[L]?.n || 2 * n;
  const rawMask = L === "L0" ? (typeof mask0 === "function" ? mask0() : 0) : 0;
  const mask = Number.isFinite(rawMask) && rawMask > 0 && rawMask < 1e8 ? rawMask : 0;
  const isCustomLut =
    lastCmap === "__studio_custom__" &&
    RM?.lutTex?.image?.data?.length === 1024 &&
    (!customLutSpecies || customLutSpecies === k);
  let exportPos = toDisk(camera.position);
  const exportTarget = toDisk(controls.target);
  if (projMode === "ortho") {
    const dx = exportPos[0] - exportTarget[0];
    const dy = exportPos[1] - exportTarget[1];
    const dz = exportPos[2] - exportTarget[2];
    const len = Math.hypot(dx, dy, dz);
    const dMatch = hv / tanHalf;
    if (len > 1e-8) {
      const scaleDist = dMatch / len;
      exportPos = [
        exportTarget[0] + dx * scaleDist,
        exportTarget[1] + dy * scaleDist,
        exportTarget[2] + dz * scaleDist,
      ];
    } else {
      exportPos = [exportTarget[0], exportTarget[1], exportTarget[2] + dMatch];
    }
  }
  return {
    n,
    half: half(L),
    level: L,
    data,
    stride: Math.max(1, Math.round(fullN / n)),
    mask,
    field: k,
    label: lab(k),
    units: f.units || "",
    vmin: f.vmin,
    vmax: f.vmax,
    lo: +s.lo,
    hi: +s.hi,
    opacity: +s.opacity,
    volK: VOL.k / (boxScale || 1),
    volGain: VOL.gain,
    cmap: isCustomLut ? `${s.cmap} (custom)` : s.cmap,
    lut: isCustomLut ? RM.lutTex.image.data.slice() : lut(s.cmap),
    camera: {
      pos: exportPos,
      target: exportTarget,
      up: toDisk(camera.up),
      fov: fovDeg,
    },
    note: ionModelNote(ionCubeModel(manifest, species)),
    galaxy: {
      sim: galaxy?.sim || "",
      id: galaxy?.id ?? "",
      z: galaxy?.z ?? null,
    },
  };
}

export function createViewerParityMethods(ctx) {
  const {
    RM,
    U,
    camera,
    controls,
    perspCam,
    orthoCam,
    renderer,
    canvas,
    TEX,
    PEND,
    FADE,
    SLOT,
    haveOf,
    lodWindow,
    half,
    mask0,
    calcWinIdx,
    keyOf,
    half2,
    toDisk,
    lab,
    fld,
    isVel,
    weighted,
    velView,
    canShow,
    modeOk,
    wKey,
    emisKey,
    fieldTf,
    specOf,
    getWinDefault,
    fadeDex,
    VOL,
    lut,
    viewPlan,
    STAR_L,
    GAS_L,
    VEL_COMP_KEYS,
    getManifest,
    getSpecList,
    getSpecies,
    setSpeciesLocal,
    getMode,
    setModeLocal,
    getEmisLine,
    setEmisLineLocal,
    setCurWinIdx,
    setCurWin,
    getCurFov,
    getProjMode,
    setCurPR,
    getPR,
    getExactPR,
    getDocked,
    getFrameNo,
    setFrameNo,
    setAccK,
    getDisposed,
    getCtxLost,
    getGaveUp,
    getIsSoftGL,
    getACC_N,
    getMobile,
    getH0,
    getBoxScale,
    getBoundW,
    getVELI,
    getLayerStars,
    getLastCmap,
    setLastCmap,
    setMovieH,
    getSpinRaf,
    clearSpinRaf,
    resize,
    spinKick,
    draw,
    stepFades,
    lodStatus,
    applyTfMode,
    hVis,
    ratios,
    getLoader,
    ensure,
    getPlan,
    waitKey,
    getTex,
    getBudgetDropped,
    getGalaxyMeta,
    setCmpPreloadingVel,
    setCmpCapturing,
    emission,
    studioParity,
    getCamera,
    onMovieActiveChange,
  } = ctx;

  function compareUnitFamily(key, isEmis) {
    if (isEmis) return "sb";
    if (isVel(key)) return "velocity";
    const f = fld(key);
    if (!f) return key;
    if (key === "nH" || String(f.units || "").includes("cm^-3") || String(f.proj?.units || "").includes("cm^-2")) return "density";
    if (key === "T" || f.units === "K") return "temperature";
    if (key === "Z" || f.units === "Zsun") return "metallicity";
    return key;
  }

  function parseCompareSpec(raw) {
    if (!raw || !getManifest()) return null;
    const str = String(raw);
    const curMode = getMode();
    if (str.startsWith("SB_")) {
      const id = str.slice(3);
      const ln = emission?.lines?.().find(x => x.id === id);
      if (!ln || !emission?.available?.()) return null;
      return {
        key: `SB_${ln.id}`,
        isEmis: true,
        lineId: ln.id,
        speciesKey: getSpecies() || "nH",
        mode: "emission",
        label: `SB ${ln.short || ln.label}`,
        units: "erg s^-1 cm^-2 arcsec^-2",
        unitFamily: "sb",
      };
    }
    if (!canShow(str)) return null;
    const sp = specOf(str);
    const f = fld(str);
    const m = curMode === "emission" ? "integral" : (modeOk(str, curMode) ? curMode : "integral");
    const u = isVel(str) ? "km/s" : (m === "integral" && !weighted(str) ? (f?.proj?.units || "cm^-2") : (f?.units || ""));
    return {
      key: str,
      isEmis: false,
      lineId: null,
      speciesKey: str,
      mode: m,
      label: sp?.label || lab(str),
      units: u,
      unitFamily: compareUnitFamily(str, false),
    };
  }

  function availableCompareFields() {
    if (!getManifest()) return [];
    const curMode = getMode();
    const out = [];
    for (const x of getSpecList()) {
      if (!x.available || !canShow(x.key)) continue;
      const f = fld(x.key);
      const m = curMode === "emission" ? "integral" : (modeOk(x.key, curMode) ? curMode : "integral");
      const u = isVel(x.key) ? "km/s" : (m === "integral" && !weighted(x.key) ? (f?.proj?.units || "cm^-2") : (f?.units || ""));
      out.push({
        key: x.key,
        label: x.label || lab(x.key),
        spoken: x.spoken || x.label || x.key,
        group: x.group,
        units: u,
        unitFamily: compareUnitFamily(x.key, false),
        isEmission: false,
      });
    }
    if (emission?.available?.()) {
      for (const ln of emission.lines()) {
        out.push({
          key: `SB_${ln.id}`,
          label: `SB ${ln.short || ln.label}`,
          spoken: `${ln.label} surface brightness`,
          group: "emission",
          units: "erg s^-1 cm^-2 arcsec^-2",
          unitFamily: "sb",
          isEmission: true,
          lineId: ln.id,
        });
      }
    }
    return out;
  }

  function compareKeysFor(specObj) {
    const manifest = getManifest();
    const boxScale = getBoxScale?.() || 1;
    const H0 = getH0?.() ?? (manifest?.levels?.L0?.half_kpc ?? 400);
    const vp = viewPlan({
      ratio: ratios(specObj.speciesKey),
      hVisKpc: hVis() / boxScale,
      hVisPhysKpc: hVis(),
      mobile: !!getMobile?.(),
      stars: false,
      hasL3: !!manifest?.levels?.L3,
      hasL4: !!manifest?.levels?.L4,
      l0HalfKpc: H0,
      halfL0: half("L0"),
      halfL2: half("L2"),
      halfL3: half("L3"),
      halfL4: half("L4"),
    });
    const lvls = [];
    for (const [kind, L] of vp.order) if (kind === "gas" && !lvls.includes(L)) lvls.push(L);
    if (!lvls.includes("L0") && GAS_L.includes("L0")) lvls.unshift("L0");
    if (!lvls.includes("L1") && GAS_L.includes("L1") && hVis() <= 0.6 * half("L0")) lvls.push("L1");
    const keys = [];
    const bw = getBoundW();
    for (const L of lvls) {
      if (specObj.isEmis) {
        if (fld("nH")?.cubes?.[L] && fld("T")?.cubes?.[L]) {
          const ek = emission.compareKeys(specObj.lineId, L);
          if (Array.isArray(ek)) keys.push(...ek);
          else if (ek) keys.push(ek);
        }
      } else if (isVel(specObj.speciesKey)) {
        if (VEL_COMP_KEYS.every(c => fld(c)?.cubes?.[L]) && fld(bw)?.cubes?.[L]) {
          keys.push(keyOf("vel", "", L), keyOf("gas", bw, L));
        }
      } else {
        if (fld(specObj.speciesKey)?.cubes?.[L]) keys.push(keyOf("gas", specObj.speciesKey, L));
        if (weighted(specObj.speciesKey) && specObj.mode === "integral" && fld("nH")?.cubes?.[L]) keys.push(keyOf("gas", "nH", L));
        const ek = specObj.mode === "volume" ? emisKey(specObj.speciesKey) : null;
        if (ek && ek !== specObj.speciesKey && fld(ek)?.cubes?.[L]) keys.push(keyOf("gas", ek, L));
      }
    }
    return [...new Set(keys)];
  }

  function bindCompareInstant(specObj, winLo, winHi, cmapName) {
    const manifest = getManifest();
    const prevMode = getMode();
    const prevSpecies = getSpecies();
    const prevEmis = getEmisLine();
    setModeLocal(specObj.mode);
    setSpeciesLocal(specObj.isEmis ? prevSpecies : specObj.speciesKey);
    if (specObj.isEmis) setEmisLineLocal(specObj.lineId);

    const winIdx = calcWinIdx();
    setCurWinIdx(winIdx);
    const gWin = lodWindow(winIdx, specObj.mode !== "volume");
    const sWin = lodWindow(winIdx, specObj.mode !== "volume", "S");
    setCurWin(gWin.join());
    U.uHalf.value.set(half(gWin[0]), half(gWin[1]), half(gWin[2]));
    U.uMask0.value = gWin[0] === "L0" ? mask0() : 1e9;

    const setSlot = (slot, i, tex, ok) => {
      const haveVec = haveOf(slot);
      const comp = ["x", "y", "z"][i];
      FADE.delete(slot[i]);
      if (!ok || !tex) {
        U[slot[i]].value = slot === SLOT.stars || slot === SLOT.vel ? RM.empty4 : RM.empty1;
        haveVec[comp] = 0;
      } else {
        U[slot[i]].value = tex;
        haveVec[comp] = 1;
      }
    };

    const emis = specObj.isEmis;
    const vel = !emis && isVel(specObj.speciesKey);
    const wk = wKey(specObj.speciesKey);
    const bw = getBoundW();
    const winDef = getWinDefault?.() || {};
    const boundLevels = emission.bindCompareSlots({
      specObj,
      gWin,
      sWin,
      vel,
      wk,
      setSlot,
    });

    if (fld(wk || "nH")) U.uWRange.value.set(fld(wk || "nH").vmin, fld(wk || "nH").vmax);
    if (vel && getVELI?.()) U.uVelV.value = getVELI().V;
    sWin.forEach((S, i) => {
      const c = manifest?.stars?.cubes?.[S];
      if (c && U["uStarRange" + i]) U["uStarRange" + i].value.set(c.vmin, c.vmax);
    });

    const sTf = fieldTf(specObj.speciesKey, specObj.mode);
    U.uWin.value.set(winLo, winHi);
    U.uOpacity.value = +sTf.opacity;
    U.uMode.value = specObj.mode === "volume" ? 1 : emis ? 2 : 0;
    U.uKind.value = emis ? 0 : weighted(specObj.speciesKey) ? 1 : 0;
    U.uFadeDex.value = emis ? 1.0 : fadeDex(specObj.speciesKey);
    const volK = VOL.k / (getBoxScale?.() || 1);
    U.uVolK.value = volK;
    U.uVolGain.value = VOL.gain;
    const vv = emis ? null : velView(specObj.speciesKey);
    U.uVq.value = vv ? vv.q : 0;
    if (vv) {
      const fw = fld(bw);
      U.uKind.value = 0;
      U.uFadeDex.value = fadeDex(bw);
      U.uVolGain.value = 1;
      if (specObj.mode === "volume") U.uWWin.value.set(...fw.vol_window);
      else {
        const wlo = winDef[bw]?.lo ?? fw.proj.vmin;
        U.uWWin.value.set(wlo, Math.max(wlo + 1, winDef[bw]?.hi ?? fw.proj.vmax));
      }
    }
    const useCmap = cmapName || sTf.cmap;
    if (useCmap !== getLastCmap()) {
      RM.lutTex.image.data.set(lut(useCmap));
      RM.lutTex.needsUpdate = true;
      setLastCmap(useCmap);
    }
    applyTfMode();
    return { boundLevels, prevMode, prevSpecies, prevEmis };
  }

  async function captureCompareFrames(fieldBKey, opts = {}) {
    const manifest = getManifest();
    const curSpecies = getSpecies();
    const curMode = getMode();
    const curEmis = getEmisLine();
    if (!manifest || getCtxLost() || (!curSpecies && curMode !== "emission")) return null;
    const specA = parseCompareSpec(curMode === "emission" ? `SB_${curEmis}` : curSpecies);
    const specB = parseCompareSpec(fieldBKey);
    if (!specA || !specB) return null;

    const keysA = compareKeysFor(specA);
    const keysB = compareKeysFor(specB);
    const starKeys = [];
    if (getLayerStars() && manifest?.stars) {
      for (const L of STAR_L) {
        const sk = keyOf("stars", "", L);
        if (PEND.has(sk)) starKeys.push(sk);
      }
    }
    const loadList = [...new Set([...keysA, ...keysB, ...starKeys])];
    const needVel = (!specA.isEmis && isVel(specA.speciesKey)) || (!specB.isEmis && isVel(specB.speciesKey));
    if (needVel) setCmpPreloadingVel?.(true);
    try {
      await Promise.all([
        ...loadList.map(k => getTex(k, 0).catch(() => null)),
        emission?.prepare?.(specA)?.catch?.(() => null),
        emission?.prepare?.(specB)?.catch?.(() => null),
      ]);
    } finally {
      if (needVel) setCmpPreloadingVel?.(false);
    }
    if (opts.isCancelled?.() || getCtxLost()) return null;

    const tfA = fieldTf(specA.speciesKey, specA.mode);
    const tfB = fieldTf(specB.speciesKey, specB.mode);
    const loA = +tfA.lo, hiA = +tfA.hi, loB = +tfB.lo, hiB = +tfB.hi;
    const sameUnits = specA.unitFamily === specB.unitFamily && specA.mode === specB.mode;
    const unionLo = Math.min(loA, loB), unionHi = Math.max(hiA, hiB);
    const signedA = isVel(specA.speciesKey) ? !!velView(specA.speciesKey)?.signed : false;
    const signedB = isVel(specB.speciesKey) ? !!velView(specB.speciesKey)?.signed : false;
    const lockedShared = sameUnits && (
      specA.unitFamily === "velocity" ? signedA === signedB
        : (specA.unitFamily === "density" || specA.unitFamily === "sb") ? (unionHi - unionLo <= 5.5)
          : true
    );
    const useLoA = lockedShared ? unionLo : loA, useHiA = lockedShared ? unionHi : hiA;
    const useLoB = lockedShared ? unionLo : loB, useHiB = lockedShared ? unionHi : hiB;
    const cvd = Boolean(opts.colorblindSafe);
    const pickCmap = (sp, tfObj) => {
      if (cvd) {
        if (!sp.isEmis && isVel(sp.speciesKey)) return velView(sp.speciesKey)?.signed ? "tng_vel_po" : "cividis";
        return "cividis";
      }
      return tfObj.cmap;
    };
    const cmapA = pickCmap(specA, tfA);
    const cmapB = lockedShared ? cmapA : pickCmap(specB, tfB);

    const savedMode = getMode(), savedSpecies = getSpecies(), savedEmis = getEmisLine(), savedFrameNo = getFrameNo();
    const soft = getIsSoftGL();
    const passes = soft ? 1 : Math.max(1, Math.min(3, Number(opts.accPasses) || 2));
    const snapCanvas = () => {
      setFrameNo(savedFrameNo);
      setAccK(0);
      draw(true, false);
      for (let p = 1; p < passes; p++) draw(true, true);
      const out = document.createElement("canvas");
      out.width = Math.max(1, canvas.width);
      out.height = Math.max(1, canvas.height);
      const octx = out.getContext("2d");
      if (octx) octx.drawImage(canvas, 0, 0);
      return out;
    };

    let frameA = null, frameB = null, levelsA = [], levelsB = [];
    setCmpCapturing?.(true);
    try {
      const stA = bindCompareInstant(specA, useLoA, useHiA, cmapA);
      levelsA = stA.boundLevels;
      frameA = snapCanvas();

      const stB = bindCompareInstant(specB, useLoB, useHiB, cmapB);
      levelsB = stB.boundLevels;
      frameB = snapCanvas();
    } finally {
      setCmpCapturing?.(false);
      setModeLocal(savedMode);
      setSpeciesLocal(savedSpecies);
      setEmisLineLocal(savedEmis);
      setLastCmap(null);
      bindCompareInstant(specA, loA, hiA, tfA.cmap);
      setAccK(0);
      if (!soft) draw(true, false);
      lodStatus();
    }
    if (!frameA || !frameB) return null;
    return {
      frameA, frameB,
      width: frameA.width, height: frameA.height,
      fieldA: specA.key, fieldB: specB.key,
      labelA: specA.label, labelB: specB.label,
      unitsA: specA.units, unitsB: specB.units,
      sameUnits, lockedShared,
      lo: lockedShared ? unionLo : loA, hi: lockedShared ? unionHi : hiA,
      loA: useLoA, hiA: useHiA, loB: useLoB, hiB: useHiB,
      cmapA, cmapB,
      levelsA, levelsB,
    };
  }

  function getCameraPose() {
    const proj = getProjMode();
    const activeCam = typeof getCamera === "function"
      ? getCamera()
      : (proj === "ortho" && orthoCam ? orthoCam : camera);
    return {
      position: activeCam.position.toArray(),
      target: controls.target.toArray(),
      up: activeCam.up.toArray(),
      fov: getCurFov(),
      projection: proj,
      ...(proj === "ortho"
        ? {
            orthoZoom: Number(orthoCam?.zoom) || 1,
            ...(Number.isFinite(orthoCam?.top) ? { orthoTop: orthoCam.top } : {}),
          }
        : {}),
    };
  }

  const MOVIE_LOAD_MS = 90000;
  let movieSaved = null, movieGen = 0;

  async function renderMovieFrame(pose, w, h) {
    if (getDisposed()) throw new Error("The 3D view is closed");
    if (getCtxLost() || getGaveUp()) throw new Error("The 3D view lost its GPU context");
    if (getProjMode() === "ortho") throw new Error("Switch the 3D view to perspective for a movie");
    if (!movieSaved) {
      movieSaved = {
        fov: getCurFov(),
        pos: camera.position.clone(),
        tgt: controls.target.clone(),
        up: camera.up.clone(),
      };
      setCurWinIdx(0);
    }
    const gen = movieGen;
    const apply = () => {
      if (getSpinRaf()) { cancelAnimationFrame(getSpinRaf()); clearSpinRaf(); }
      studioParity?.setMovieQualitySuspend?.(true);
      onMovieActiveChange?.(true);
      setMovieH(h);
      renderer.setPixelRatio(1);
      renderer.setSize(w, h, false);
      setCurPR(getDocked() === "thumb" ? getPR() : getExactPR());
      const aspect = w / h;
      if (Number.isFinite(+pose?.fov)) perspCam.fov = Math.max(15, Math.min(90, +pose.fov));
      perspCam.aspect = aspect;
      perspCam.updateProjectionMatrix();
      const oTop = orthoCam.top || 100;
      orthoCam.left = -oTop * aspect;
      orthoCam.right = oTop * aspect;
      orthoCam.updateProjectionMatrix();
      controls.target.set(+pose.target[0], +pose.target[1], +pose.target[2]);
      camera.position.set(+pose.position[0], +pose.position[1], +pose.position[2]);
      camera.up.set(+pose.up[0], +pose.up[1], +pose.up[2]).normalize();
      camera.lookAt(controls.target);
    };
    apply();
    const manifest = getManifest();
    const curSpecies = getSpecies();
    const curMode = getMode();
    if (manifest && (curSpecies || curMode === "emission")) {
      if (getLoader()) {
        let to = 0;
        const timedOut = new Promise(res => { to = setTimeout(() => res(true), MOVIE_LOAD_MS); });
        const loaded = (async () => {
          await ensure();
          const keys = getPlan().slice();
          await Promise.all(keys.map(k => waitKey(k).catch(() => {})));
          return false;
        })();
        const late = await Promise.race([loaded, timedOut]).finally(() => clearTimeout(to));
        if (gen !== movieGen || getDisposed()) throw new Error("cancelled");
        const missing = [...new Set(getPlan().filter(k => !TEX.has(k)).map(k => k.split("|")[2]))];
        if (missing.length) throw new Error(`${late ? "Timed out loading" : "Could not load"} ${missing.join(", ")} for this frame`);
        apply();
      }
      ctx.bindAll(true, true);
    }
    stepFades(Infinity);
    setFrameNo(0);
    draw(true);
    const accN = getACC_N();
    if (!getIsSoftGL()) for (let k = 1; k < accN; k++) draw(true, true);
    const gl = renderer.getContext();
    if (canvas.width !== w || canvas.height !== h || gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) {
      throw new Error(`The GPU gave a ${gl.drawingBufferWidth}x${gl.drawingBufferHeight} buffer, not ${w}x${h}`);
    }
    return {
      canvas: studioParity ? studioParity.compositePostFxToCanvas(canvas) : canvas,
      dropped: [...(getBudgetDropped?.() || [])],
    };
  }

  function endMovie() {
    movieGen++;
    setMovieH(0);
    studioParity?.setMovieQualitySuspend?.(false);
    onMovieActiveChange?.(false);
    if (!movieSaved || getDisposed()) {
      movieSaved = null;
      return;
    }
    const s = movieSaved;
    movieSaved = null;
    controls.target.copy(s.tgt);
    camera.position.copy(s.pos);
    camera.up.copy(s.up);
    camera.lookAt(controls.target);
    perspCam.fov = s.fov;
    controls.update();
    resize();
    spinKick();
    if (getManifest() && (getSpecies() || ctx.getWanted?.())) ensure().catch(() => {});
  }

  function getExportCube(maxN = 128) {
    const projMode = typeof getProjMode === "function" ? getProjMode() : "persp";
    const activeCam = typeof getCamera === "function"
      ? getCamera()
      : (projMode === "ortho" && orthoCam ? orthoCam : camera);
    const gm = getGalaxyMeta ? getGalaxyMeta() : {};
    return buildExportCube({
      maxN,
      manifest: getManifest(),
      species: getSpecies(),
      mode: getMode(),
      isVel,
      fld,
      TEX,
      keyOf,
      half,
      half2,
      mask0,
      fieldTf,
      lab,
      VOL,
      boxScale: getBoxScale?.() || 1,
      lut,
      RM,
      lastCmap: getLastCmap?.() ?? null,
      customLutSpecies: studioParity?.getCustomLutSpecies?.() ?? null,
      projMode,
      hVis,
      camera: activeCam,
      controls,
      perspCam,
      orthoCam,
      curFov: getCurFov?.(),
      toDisk,
      galaxy: { sim: gm.sim || "", id: gm.id ?? "", z: gm.z ?? null },
    });
  }

  return {
    availableCompareFields,
    captureCompareFrames,
    getCameraPose,
    renderMovieFrame,
    endMovie,
    getExportCube,
  };
}
