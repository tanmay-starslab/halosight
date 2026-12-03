// Shared Render Studio, Post-FX shader, clip-plane, and star/dust parity helper
// for hosted ICM, IGM, and ISM viewer3d.js modules (A55B-02).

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

export function attachRenderStudioParity(ctx) {
  const {
    T,
    RM,
    U,
    blitMat,
    renderer,
    canvas,
    el,
    layer,
    STAR_DEFAULT,
    CMAPS,
    setTransfer,
    baseSetStars,
    setGuides,
    setLines,
    setProjectionMode,
    setFov,
    setOrbit,
    getOrbitDeg,
    setOrbitDeg,
    getMode,
    render,
  } = ctx;

  // 1. Add uClipMin/uClipMax and uStarCrisp/uStarBloom uniforms & shader patches
  if (U && RM?.material) {
    if (!U.uClipMin) U.uClipMin = {value: new T.Vector3(-1, -1, -1)};
    if (!U.uClipMax) U.uClipMax = {value: new T.Vector3(1, 1, 1)};
    if (!U.uStarCrisp) U.uStarCrisp = {value: 1.0};
    if (!U.uStarBloom) U.uStarBloom = {value: 0.0};
    let fs = RM.material.fragmentShader || "";
    if (!fs.includes("uClipMin") && fs.includes("uniform vec2 uDepthBounds;")) {
      fs = fs.replace(
        "uniform vec2 uDepthBounds;",
        "uniform vec2 uDepthBounds; uniform vec3 uClipMin, uClipMax; uniform float uStarCrisp, uStarBloom;",
      );
      if (fs.includes("float t0 = max(tb.x, 0.0), t1 = tb.y;")) {
        fs = fs.replace(
          "float t0 = max(tb.x, 0.0), t1 = tb.y;",
          `vec3 cDir = mix(d, vec3(1e-12), lessThan(abs(d), vec3(1e-12)));
  vec3 cInv = 1.0 / cDir, cA = (uClipMin * uHalf.x - o) * cInv, cB = (uClipMax * uHalf.x - o) * cInv;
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
    const exposure = Number.isFinite(+studioPostFx.exposure) ? Math.max(0.3, Math.min(2.5, +studioPostFx.exposure)) : 1.0;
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

  function compositePostFxToCanvas(sourceCanvas) {
    if (!sourceCanvas || sourceCanvas.width <= 0 || sourceCanvas.height <= 0) return sourceCanvas;
    const vignette = Number.isFinite(+studioPostFx.vignette) ? Math.max(0.0, Math.min(1.0, +studioPostFx.vignette)) : 0;
    if (vignette <= 0.005) return sourceCanvas;
    const out = document.createElement("canvas");
    out.width = sourceCanvas.width;
    out.height = sourceCanvas.height;
    const c2d = out.getContext("2d");
    if (!c2d) return sourceCanvas;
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

  function setCameraControls(cam = {}) {
    if (Number.isFinite(+cam.orbitSpeed)) {
      const spd = Math.max(0, Math.min(60, +cam.orbitSpeed));
      setOrbitDeg(cam.orbitReverse ? -spd : spd);
    } else if (typeof cam.orbitReverse === "boolean") {
      setOrbitDeg(Math.abs(getOrbitDeg()) * (cam.orbitReverse ? -1 : 1));
    }
    if (typeof cam.autoOrbit === "boolean") setOrbit(cam.autoOrbit);
    if (typeof cam.projection === "string") setProjectionMode(cam.projection === "ortho" ? "ortho" : "persp");
    if (Number.isFinite(+cam.fov)) setFov(+cam.fov);
    render();
  }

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
      if (typeof v.colormap === "string" && CMAPS.includes(v.colormap)) tfPatch.cmap = v.colormap;
      if (Object.keys(tfPatch).length > 0) setTransfer(tfPatch);
      if (U?.uShade) U.uShade.value = v.isoEnabled ? 0.55 : 0.0;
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

  return {
    applyRenderStudio,
    setCameraControls,
    setPostFx,
    setClipPlanes,
    setStudioOverlays,
    compositePostFxToCanvas,
    setStars: setStarsCompat,
  };
}
