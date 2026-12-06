// One rule table for which 3D View controls apply in which state. The unified3d page computes it from the live viewer
// state and applies it to the drawer, then posts it to the host (Render Studio, camera rail, Explorer bar), so every
// surface disables the same control for the same reason. Pure: no DOM, runs in node for the unit tests.

export const VELOCITY_VIEWS = ["vlos", "vr", "vphi", "vmag", "sigmalos"];

// Explorer layers show one physical quantity each; a layer whose fields are all missing is disabled, never swapped for
// another quantity under the same label.
export const EXPLORER_LAYERS = {
  density: {fields: ["nH", "HI"], missing: "No gas density data for this simulation"},
  temperature: {fields: ["T"], missing: "No temperature data for this simulation"},
  starlight: {fields: ["nH", "HI"], missing: "No gas density data for this simulation"},
  metals: {fields: ["Z"], missing: "No metallicity data for this simulation"},
  velocity: {fields: ["vmag", "vlos"], missing: "No velocity data for this simulation"},
  magnetic: {fields: ["Bmag"], missing: "No magnetic-field data for this simulation"},
};

// Fields the exact Voronoi inspector and slice can render (activeSuperresField maps everything else to nH).
export const VORONOI_FIELDS = {voronoi: ["nH", "T", "Z"], slice: ["nH", "T"]};

export const DEFAULT_BACKDROP = "deep-space";

export function firstExplorerField(layer, fields) {
  const spec = EXPLORER_LAYERS[layer];
  if (!spec) return null;
  const have = new Set(fields || []);
  return spec.fields.find(k => have.has(k)) || null;
}

// Gas layer toggle: off parks the viewer's current gas mix, on puts it back (the drawer slider or an Explorer layer may
// have set it), so the toggle never overwrites a chosen mix with a fixed value. Returns the mix to set and the new park.
export function gasLayerMix(on, current, parked) {
  const cur = Number(current);
  if (!on) return {gasMix: 0, parked: cur > 0 ? cur : parked};
  return {gasMix: cur > 0 ? cur : parked, parked};
}

// Only halo-centred objects (CGM galaxies, ICM clusters) have a host halo (R200c, disk normal) and a central black
// hole. IGM boxes are cosmic web; ISM objects are sub-galactic patches whose catalogue "r200c" is half the box.
const HALO_SCALES = ["CGM", "ICM"];

export function hasHostHalo(f) {
  return HALO_SCALES.includes(f.scale) && Number(f.hostR200cKpc) > 0;
}

export function isVelocityView(f) {
  return f.mode !== "emission" && VELOCITY_VIEWS.includes(f.species);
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
  const vel = isVelocityView(f);
  const splat = f.engineMode === "astro-3dgs" || f.engineMode === "hybrid-volume-3dgs";
  const rules = {
    halo: hasHostHalo(f) ? null : f.scale === "IGM" ? "No host halo in a cosmic-web box" : "No host halo in this box",
    smbh: HALO_SCALES.includes(f.scale) && f.blackHole ? null : "No black hole data for this object",
    fov: f.projection === "ortho" ? "Perspective only" : null,
    colorblindSafe: f.colorblindSafe ? COLORBLIND_CMAP_REASON : null,
    starsToggle: f.starsAvailable === false ? "No star particles in this object" : null,
    starDependents: f.starsOn ? null : "Turn on stars first",
    dustDependents: !f.starsOn ? "Turn on stars first" : !f.dustOn ? "Turn on dust first" : null,
    rangeSmooth: vel ? "Velocity views use a fixed window" : f.rangeAuto || f.rangeSigmaClip ? null : "Needs Auto or 3σ Clip",
    volumeOnly: f.mode === "volume" ? null : "Volume mode only",
    turntable: f.orbitOn ? null : "Needs Auto-Orbit",
    splatEngines: f.splatPack === true ? null : f.splatPack === false ? "No splat pack for this dataset" : "Checking for a splat pack",
    radiativeTransfer: splat ? null : "Applies to splat engines only",
    voronoi: f.mode !== "emission" && VORONOI_FIELDS.voronoi.includes(f.species) ? null : "Exact Voronoi supports nH, T and Z",
    slice: f.mode !== "emission" && VORONOI_FIELDS.slice.includes(f.species) ? null : "Voronoi slice supports nH and T",
    compareDiff: !f.compareUnitsMatch ? "Fields A and B have different units"
      : (f.backdrop || DEFAULT_BACKDROP) !== DEFAULT_BACKDROP ? "Needs the default backdrop" : null,
    compareWait: f.orbitOn ? "Pause orbit to compare" : null,
    webgpu: !f.webgpuSupported ? "WebGPU unavailable on this GPU"
      : f.mode !== "integral" || vel ? "WebGPU renders integral scalar maps only"
      : f.projection === "ortho" ? "WebGPU needs the perspective camera"
      : f.webgpuFrameRotated ? "WebGPU cannot draw the disk frame yet"
      : !f.webgpuBricks ? "Turn on adaptive LOD bricks first" : null,
  };
  for (const [layer, spec] of Object.entries(EXPLORER_LAYERS)) {
    rules[`explorer:${layer}`] = firstExplorerField(layer, f.fields) ? null : spec.missing;
  }
  return rules;
}

// Disable `el` with `reason` as its tooltip, or restore what it had before. Remembers the element's own disabled state
// and tooltip so a control the viewer disabled for its own reason (no stars in the manifest) stays disabled.
export function gateControl(el, reason) {
  if (!el) return;
  const attr = el.hasAttribute("data-tooltip") ? "data-tooltip" : "data-tip";
  const gated = el.dataset.ruleOff !== undefined;
  if (reason) {
    if (!gated) {
      el.dataset.ruleOff = el.disabled ? "1" : "0";
      el.dataset.ruleTip = el.getAttribute(attr) ?? "";
    }
    if (!el.disabled) el.disabled = true;
    if (el.getAttribute(attr) !== reason) el.setAttribute(attr, reason);
  } else if (gated) {
    el.disabled = el.dataset.ruleOff === "1";
    if (el.dataset.ruleTip) el.setAttribute(attr, el.dataset.ruleTip);
    else el.removeAttribute(attr);
    delete el.dataset.ruleOff;
    delete el.dataset.ruleTip;
  }
}
