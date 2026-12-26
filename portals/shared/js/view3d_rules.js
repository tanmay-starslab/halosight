// One rule table for which 3D View controls apply in which state. The unified3d page computes it from the live viewer
// state and applies it to the drawer, then posts it to the host (Render Studio, camera rail, Explorer bar), so every
// surface disables the same control for the same reason. Pure: no DOM, runs in node for the unit tests.

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (obj, key) => (obj !== null && typeof obj === "object" && Object.hasOwn(obj, key) ? obj[key] : undefined);

function positiveFinite(v) {
  if (typeof v !== "number" && typeof v !== "string") return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export const VELOCITY_VIEWS = Object.freeze(["vlos", "vr", "vphi", "vmag", "sigmalos"]);

// Explorer layers show one physical quantity each; a layer whose fields are all missing is disabled, never swapped for
// another quantity under the same label.
export const EXPLORER_LAYERS = Object.freeze({
  density: Object.freeze({fields: Object.freeze(["nH", "HI"]), missing: "No gas density data for this simulation"}),
  temperature: Object.freeze({fields: Object.freeze(["T"]), missing: "No temperature data for this simulation"}),
  starlight: Object.freeze({fields: Object.freeze(["nH", "HI"]), missing: "No gas density data for this simulation"}),
  metals: Object.freeze({fields: Object.freeze(["Z"]), missing: "No metallicity data for this simulation"}),
  velocity: Object.freeze({fields: Object.freeze(["vmag", "vlos"]), missing: "No velocity data for this simulation"}),
  magnetic: Object.freeze({fields: Object.freeze(["Bmag"]), missing: "No magnetic-field data for this simulation"}),
});

// Fields the exact Voronoi inspector and slice can render (activeSuperresField maps everything else to nH).
export const VORONOI_FIELDS = Object.freeze({
  voronoi: Object.freeze(["nH", "T", "Z"]),
  slice: Object.freeze(["nH", "T"]),
});

export const DEFAULT_BACKDROP = "deep-space";

export function firstExplorerField(layer, fields) {
  if (typeof layer !== "string" || !Object.hasOwn(EXPLORER_LAYERS, layer)) return null;
  const spec = EXPLORER_LAYERS[layer];
  const have = new Set();
  if (Array.isArray(fields) || fields instanceof Set) {
    for (const item of fields) {
      if (typeof item === "string") have.add(item);
    }
  }
  return spec.fields.find(k => have.has(k)) || null;
}

// Gas layer toggle: off parks the viewer's current gas mix, on puts it back (the drawer slider or an Explorer layer may
// have set it), so the toggle never overwrites a chosen mix with a fixed value. Returns the mix to set and the new park.
export function gasLayerMix(on, current, parked) {
  const curPos = positiveFinite(current);
  const safeParked = positiveFinite(parked) ?? 0;
  if (!on) return {gasMix: 0, parked: curPos !== null ? curPos : safeParked};
  return {gasMix: curPos !== null ? curPos : safeParked, parked: safeParked};
}

// Only halo-centred objects (CGM galaxies, ICM clusters) have a host halo (R200c, disk normal) and a central black
// hole. IGM boxes are cosmic web; ISM objects are sub-galactic patches whose catalogue "r200c" is half the box.
const HALO_SCALES = Object.freeze(["CGM", "ICM"]);

export function hasHostHalo(f) {
  if (!isRecord(f)) return false;
  const scale = own(f, "scale");
  return typeof scale === "string" && HALO_SCALES.includes(scale) && positiveFinite(own(f, "hostR200cKpc")) !== null;
}

export function isVelocityView(f) {
  if (!isRecord(f)) return false;
  const mode = own(f, "mode");
  const species = own(f, "species");
  return mode !== "emission" && typeof species === "string" && VELOCITY_VIEWS.includes(species);
}

export const COLORBLIND_CMAP_REASON = "Colorblind-Safe Palette is on (Settings)";

/**
 * @param {object} f live state: scale, hostR200cKpc, blackHole, mode ("integral"|"volume"|"emission"), species,
 *   projection ("persp"|"ortho"), starsAvailable (manifest has stars; null while loading), starsOn, dustOn,
 *   colorblindSafe, rangeAuto, rangeSigmaClip, orbitOn, engineMode, splatPack
 *   (true | false | null while unknown), compareUnitsMatch, backdrop, webgpuSupported, webgpuBricks, fields (keys with cubes)
 * @returns {Record<string, string|null>} control key -> reason it does not apply (shown as its tooltip), or null
 */
export function view3dControlRules(f) {
  const state = isRecord(f) ? f : {};
  const scale = own(state, "scale");
  const blackHole = own(state, "blackHole");
  const mode = own(state, "mode");
  const species = own(state, "species");
  const projection = own(state, "projection");
  const colorblindSafe = own(state, "colorblindSafe");
  const starsAvailable = own(state, "starsAvailable");
  const starsOn = own(state, "starsOn");
  const dustOn = own(state, "dustOn");
  const rangeAuto = own(state, "rangeAuto");
  const rangeSigmaClip = own(state, "rangeSigmaClip");
  const orbitOn = own(state, "orbitOn");
  const engineMode = own(state, "engineMode");
  const splatPack = own(state, "splatPack");
  const compareUnitsMatch = own(state, "compareUnitsMatch");
  const rawBackdrop = own(state, "backdrop");
  const backdrop = typeof rawBackdrop === "string" && rawBackdrop ? rawBackdrop : DEFAULT_BACKDROP;
  const webgpuSupported = own(state, "webgpuSupported");
  const webgpuFallback = own(state, "webgpuFallback");
  const webgpuBricks = own(state, "webgpuBricks");
  const fields = own(state, "fields");

  const vel = isVelocityView(state);
  const splat = engineMode === "astro-3dgs" || engineMode === "hybrid-volume-3dgs";
  const noHalo = typeof scale === "string" && HALO_SCALES.includes(scale) ? null
    : scale === "IGM" ? "No host halo in a cosmic-web box" : "No host halo in this box";
  const rules = {
    halo: noHalo,
    r200c: hasHostHalo(state) ? null : noHalo || "No R200c for this object",
    smbh: typeof scale === "string" && HALO_SCALES.includes(scale) && blackHole ? null : "No black hole data for this object",
    fov: projection === "ortho" ? "Perspective only" : null,
    colorblindSafe: colorblindSafe ? COLORBLIND_CMAP_REASON : null,
    starsToggle: starsAvailable === false ? "No star particles in this object" : null,
    starDependents: starsOn ? null : "Turn on stars first",
    dustDependents: !starsOn ? "Turn on stars first" : !dustOn ? "Turn on dust first" : null,
    rangeSmooth: vel ? "Velocity views use a fixed window" : rangeAuto || rangeSigmaClip ? null : "Needs Auto or 3σ Clip",
    volumeOnly: mode === "volume" ? null : "Volume mode only",
    turntable: orbitOn ? null : "Needs Auto-Orbit",
    splatEngines: splatPack === true ? null : splatPack === false ? "No splat pack for this dataset" : "Checking for a splat pack",
    radiativeTransfer: splat ? null : "Applies to splat engines only",
    voronoi: mode !== "emission" && typeof species === "string" && VORONOI_FIELDS.voronoi.includes(species) ? null : "Exact Voronoi supports nH, T and Z",
    slice: mode !== "emission" && typeof species === "string" && VORONOI_FIELDS.slice.includes(species) ? null : "Voronoi slice supports nH and T",
    compareDiff: !compareUnitsMatch ? "Fields A and B have different units"
      : backdrop !== DEFAULT_BACKDROP ? "Needs the default backdrop" : null,
    compareWait: orbitOn ? "Pause orbit to compare" : null,
    webgpu: !webgpuSupported ? "WebGPU is not available here"
      : webgpuFallback ? "WebGPU needs a hardware GPU"
      : mode !== "integral" ? "Switch to integral mode first"
      : vel ? "Not available for velocity fields"
      : projection === "ortho" ? "Switch to the perspective camera first"
      : !webgpuBricks ? "Turn on 3D Brick Wireframe in Adaptive Spatial LOD first" : null,
  };
  for (const [layer, spec] of Object.entries(EXPLORER_LAYERS)) {
    rules[`explorer:${layer}`] = firstExplorerField(layer, fields) ? null : spec.missing;
  }
  return rules;
}

// Disable `el` with `reason` as its tooltip, or restore what it had before. Remembers the element's own disabled state
// and tooltip so a control the viewer disabled for its own reason (no stars in the manifest) stays disabled.
export function gateControl(el, reason) {
  if (
    !el ||
    !el.dataset ||
    typeof el.hasAttribute !== "function" ||
    typeof el.getAttribute !== "function" ||
    typeof el.setAttribute !== "function" ||
    typeof el.removeAttribute !== "function"
  ) {
    return;
  }
  const attr = el.hasAttribute("data-tooltip") ? "data-tooltip" : "data-tip";
  const gated = el.dataset.ruleOff !== undefined;
  const safeReason = typeof reason === "string" && reason.trim().length > 0 ? reason : null;
  if (safeReason) {
    if (!gated) {
      el.dataset.ruleOff = el.disabled ? "1" : "0";
      el.dataset.ruleTip = el.getAttribute(attr) ?? "";
      el.dataset.ruleTipAttr = attr;
    }
    const targetAttr = el.dataset.ruleTipAttr || attr;
    if (!el.disabled) el.disabled = true;
    if (el.getAttribute(targetAttr) !== safeReason) el.setAttribute(targetAttr, safeReason);
  } else if (gated) {
    const restoreAttr = el.dataset.ruleTipAttr || attr;
    el.disabled = el.dataset.ruleOff === "1";
    if (el.dataset.ruleTip) el.setAttribute(restoreAttr, el.dataset.ruleTip);
    else el.removeAttribute(restoreAttr);
    delete el.dataset.ruleOff;
    delete el.dataset.ruleTip;
    delete el.dataset.ruleTipAttr;
  }
}
