// IGM-to-galaxy zoom ladder client (Wave 88C UI side of POST /api/volume/svo-zoom-plan, PR #1415).
// Pure helpers: build the plan request, check the plan against the loaded domain, map each rung to the
// adaptive-LOD brick overlay, and walk the rungs coarse to fine with a stale-sequence guard.
// No physics here: every number shown or used comes from the server plan.

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (obj, key) => (obj !== null && typeof obj === "object" && Object.hasOwn(obj, key) ? obj[key] : undefined);

function finiteValue(v) {
  if (typeof v !== "number" && typeof v !== "string") return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function positiveFinite(v) {
  const n = finiteValue(v);
  return n !== null && n > 0 ? n : null;
}

function nonNegInt(v) {
  const n = finiteValue(v);
  return n !== null && n >= 0 ? Math.round(n) : 0;
}

function finiteVec3(v) {
  if (!Array.isArray(v) || v.length < 3) return null;
  const x = v[0], y = v[1], z = v[2];
  if (typeof x !== "number" || typeof y !== "number" || typeof z !== "number") return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

/** Normalize a 3-vector; returns null when degenerate. */
function unit3(v) {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const vec = finiteVec3(v);
  if (!vec) return null;
  const len = Math.hypot(vec[0], vec[1], vec[2]);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return [vec[0] / len, vec[1] / len, vec[2] / len];
}

/** Loaded-snapshot frame [kpc] -> scene, through the viewer's xhat/yhat/Lhat basis (identity when absent). */
export function loadedToScene(a, frame) {
  const vec = finiteVec3(a);
  if (!vec) return [0, 0, 0];
  const f = isRecord(frame) ? frame : null;
  const x = f ? unit3(own(f, "xhat")) : null;
  const y = f ? unit3(own(f, "yhat")) : null;
  const l = f ? unit3(own(f, "Lhat")) : null;
  if (!x || !y || !l) return vec;
  return [0, 1, 2].map((i) => vec[0] * x[i] + vec[1] * y[i] + vec[2] * l[i]);
}

/** Scene frame [kpc] -> loaded-snapshot (disk) frame, inverse of loadedToScene (identity when absent). */
export function sceneToLoaded(s, frame) {
  const vec = finiteVec3(s);
  if (!vec) return [0, 0, 0];
  const f = isRecord(frame) ? frame : null;
  const x = f ? unit3(own(f, "xhat")) : null;
  const y = f ? unit3(own(f, "yhat")) : null;
  const l = f ? unit3(own(f, "Lhat")) : null;
  if (!x || !y || !l) return vec;
  return [
    vec[0] * x[0] + vec[1] * x[1] + vec[2] * x[2],
    vec[0] * y[0] + vec[1] * y[1] + vec[2] * y[2],
    vec[0] * l[0] + vec[1] * l[1] + vec[2] * l[2],
  ];
}

/** Request body: the overlay's SVO settings, the iframe's object selection, and an optional target. */
export function buildSvoZoomPlanRequest(opts = {}) {
  const safeOpts = isRecord(opts) ? opts : {};
  const rawLod = own(safeOpts, "lod");
  const lod = isRecord(rawLod) ? rawLod : {};
  const params = own(safeOpts, "params");
  const targetKpc = own(safeOpts, "targetKpc");

  const rawField = own(lod, "field");
  const maxDepth = positiveFinite(own(lod, "maxDepth"));
  const brickSize = positiveFinite(own(lod, "brickSize"));
  const vramBudgetMb = positiveFinite(own(lod, "vramBudgetMb"));

  const body = {
    field: typeof rawField === "string" && rawField.trim().length > 0 ? rawField.trim() : "nH",
    refinement_mode: own(lod, "refinementMode") === "origin_pinned" ? "origin_pinned" : "simulation_driven",
    max_depth: maxDepth !== null ? Math.max(1, Math.round(maxDepth)) : 4,
    brick_size: brickSize !== null ? Math.max(1, Math.round(brickSize)) : 16,
    vram_budget_mb: vramBudgetMb !== null ? vramBudgetMb : 256,
  };
  if (Array.isArray(targetKpc) && targetKpc.length === 3 && targetKpc.every(Number.isFinite)) {
    body.target_kpc = [targetKpc[0], targetKpc[1], targetKpc[2]];
  }
  const get = (k) => (params && typeof params.get === "function" ? params.get(k) : null);
  for (const [q, k] of [["object_id", "object_id"], ["scale", "scale"], ["suite", "suite"]]) {
    const v = get(q);
    if (typeof v === "string" && v.trim().length > 0) body[k] = v.trim();
  }
  const box = positiveFinite(get("box_size"));
  if (box !== null) body.box_size_kpc = box;
  return body;
}

/** Null when the plan can drive the view, else the reason it cannot. */
export function zoomPlanProblem(plan) {
  if (!isRecord(plan)) return "no plan";
  const steps = own(plan, "steps");
  if (!Array.isArray(steps) || steps.length === 0) return "plan has no steps";
  const c = own(plan, "domain_center_kpc");
  const h = finiteValue(own(plan, "domain_half_size_kpc"));
  const t = own(plan, "target_kpc");
  if (!Array.isArray(c) || c.length < 3 || !Array.isArray(t) || t.length < 3 || h === null || h <= 0) {
    return "plan has no domain";
  }
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(c[i]) || !Number.isFinite(t[i]) || Math.abs(t[i] - c[i]) > h) {
      return "target outside the loaded domain";
    }
  }
  for (const s of steps) {
    const scale = isRecord(s) ? positiveFinite(own(s, "zoom_scale_kpc")) : null;
    if (scale === null) return "step without a zoom scale";
  }
  return null;
}

/** One rung's planner bricks in the AdaptiveLodBrick3D shape the 3D overlay draws and streams. */
export function stepToLodBricks(step) {
  const safeStep = isRecord(step) ? step : null;
  const rawSel = safeStep ? own(safeStep, "selected") : null;
  const sel = Array.isArray(rawSel) ? rawSel : [];
  const out = [];
  for (const b of sel) {
    if (!isRecord(b)) continue;
    const center = own(b, "center_kpc");
    if (!Array.isArray(center) || center.length !== 3 || !center.every(Number.isFinite)) continue;
    const halfSize = positiveFinite(own(b, "half_size_kpc"));
    if (halfSize === null) continue;
    const rawScore = finiteValue(own(b, "priority_score"));
    const rawDepth = finiteValue(own(b, "depth"));
    out.push({
      node_id: own(b, "node_id"),
      depth: rawDepth !== null && rawDepth >= 0 ? Math.trunc(rawDepth) : 0,
      center_kpc: [center[0], center[1], center[2]],
      half_size_kpc: halfSize,
      gradient_score: rawScore !== null ? rawScore : 0,
      peak_val: 0,
      is_hotspot: own(b, "tier") === "fine_target",
    });
  }
  return out;
}

/** Overlay focus box for a rung: the planner target, sized by the finest brick covering it. */
export function stepFocus(plan, step, index) {
  const safePlan = isRecord(plan) ? plan : {};
  const safeStep = isRecord(step) ? step : {};
  const idx = typeof index === "number" && Number.isFinite(index) ? Math.max(0, Math.trunc(index)) : 0;
  const scale = positiveFinite(own(safeStep, "zoom_scale_kpc")) ?? 0;
  const voxel = positiveFinite(own(safeStep, "target_voxel_size_kpc"));
  const rawTarget = own(safePlan, "target_kpc");
  const center = Array.isArray(rawTarget) && rawTarget.length === 3 && rawTarget.every(Number.isFinite)
    ? [rawTarget[0], rawTarget[1], rawTarget[2]]
    : [0, 0, 0];
  return {
    node_id: -1 - idx,
    center_kpc: center,
    half_size_kpc: voxel !== null ? voxel : scale,
    label: `${Math.round(scale)} kpc`,
  };
}

/** Perspective camera distance at which the visible half-height equals the rung's zoom half-extent. */
export function cameraDistanceForScale(zoomScaleKpc, fovYDeg) {
  const scale = positiveFinite(zoomScaleKpc);
  if (scale === null) return 0;
  const rawFov = finiteValue(fovYDeg);
  const fov = rawFov !== null && rawFov > 0 && rawFov < 180 ? rawFov : 38;
  const dist = scale / Math.tan((fov * Math.PI) / 360);
  return Number.isFinite(dist) && dist > 0 ? dist : 0;
}

/**
 * Build a client-side geometric zoom ladder for hosted IGM/cosmic-web cubes when clicking a
 * catalogued halo marker. Uses the same plan shape as `POST /api/volume/svo-zoom-plan` without
 * reading an unrelated server snapshot.
 */
export function buildHostedZoomPlan(opts = {}) {
  const safeOpts = isRecord(opts) ? opts : {};
  const domHalf = positiveFinite(own(safeOpts, "domainHalfSizeKpc"));
  if (domHalf === null) return null;
  const targetKpc = own(safeOpts, "targetKpc");
  if (!Array.isArray(targetKpc) || targetKpc.length !== 3 || !targetKpc.every(Number.isFinite)) return null;
  const domainCenterKpc = own(safeOpts, "domainCenterKpc");
  const center =
    Array.isArray(domainCenterKpc) && domainCenterKpc.length === 3 && domainCenterKpc.every(Number.isFinite)
      ? [domainCenterKpc[0], domainCenterKpc[1], domainCenterKpc[2]]
      : [0, 0, 0];
  const rawSteps = finiteValue(own(safeOpts, "steps"));
  const n = Math.max(2, Math.min(16, Math.round(rawSteps !== null && rawSteps > 0 ? rawSteps : 6)));
  const rawStart = positiveFinite(own(safeOpts, "startScaleKpc"));
  const start = rawStart !== null ? Math.min(domHalf, rawStart) : domHalf;
  const safeRadius = positiveFinite(own(safeOpts, "targetRadiusKpc"));
  const rawEnd = safeRadius !== null ? Math.max(25, safeRadius * 1.5) : 25;
  const minEnd = Math.min(0.25, start * 0.5);
  const end = Math.max(minEnd, Math.min(rawEnd, start * 0.5));
  const ladderSteps = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const scale = start * Math.pow(end / start, t);
    const minVoxel = Math.min(0.25, scale);
    ladderSteps.push({
      zoom_scale_kpc: scale,
      target_voxel_size_kpc: Math.max(minVoxel, scale * 0.12),
      target_lod_depth: i,
      selected: [],
      selected_count: 0,
      sample_too_sparse: false,
      shards: null,
      crop_request: null,
    });
  }
  return {
    hosted: true,
    domain_center_kpc: center,
    domain_half_size_kpc: domHalf,
    target_kpc: [targetKpc[0], targetKpc[1], targetKpc[2]],
    target_source: "hosted_halo",
    source_shard_count: 0,
    steps: ladderSteps,
  };
}

/** Validate and normalize a step's `crop_request` into a `POST /api/simulation/open` body, or null. */
export function buildCropOpenPayload(crop) {
  if (!isRecord(crop)) return null;
  const rawPath = own(crop, "path");
  const path = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!path) return null;
  const c = own(crop, "center_kpc");
  if (!Array.isArray(c) || c.length !== 3) return null;
  const parsedCenter = c.map(finiteValue);
  if (parsedCenter.some((v) => v === null)) return null;
  const radius = positiveFinite(own(crop, "radius_kpc"));
  if (radius === null) return null;
  const rawMax = own(crop, "max_cells");
  let maxCells = 1;
  if (rawMax !== undefined && rawMax !== null) {
    const parsedMax = finiteValue(rawMax);
    if (parsedMax === null || parsedMax < 0) return null;
    maxCells = Math.max(1, Math.round(parsedMax));
  }
  return {
    path,
    center_kpc: [parsedCenter[0], parsedCenter[1], parsedCenter[2]],
    radius_kpc: radius,
    max_cells: maxCells,
  };
}

/** Stable deduplication key for a `crop_request` so identical crops are not re-opened twice. */
export function cropRequestKey(crop) {
  const payload = buildCropOpenPayload(crop);
  if (!payload) return null;
  return [
    payload.path,
    ...payload.center_kpc.map((v) => Math.round(v * 1000) / 1000),
    Math.round(payload.radius_kpc * 1000) / 1000,
    payload.max_cells,
  ].join("|");
}

/** Compact shard-culling summary for `cgs:svo-zoom-status` when a step carries `.cgs-idx` shard hints. */
export function formatShardSummary(step) {
  const safeStep = isRecord(step) ? step : null;
  const sh = safeStep ? own(safeStep, "shards") : null;
  if (!isRecord(sh)) return null;
  const totalShards = nonNegInt(own(sh, "total_shards"));
  const rawSelected = own(sh, "selected_shards");
  const selectedShards = [];
  if (Array.isArray(rawSelected)) {
    for (const entry of rawSelected) {
      const n = finiteValue(entry);
      if (n !== null) selectedShards.push(n);
    }
  }
  const skippedShards = nonNegInt(own(sh, "skipped_shards"));
  const matchingBricks = nonNegInt(own(sh, "matching_bricks"));
  return { totalShards, selectedShards, skippedShards, matchingBricks };
}

/**
 * Position the 3D camera for a zoom rung, widening `controls.minDistance`, `controls.maxDistance`,
 * and `camera.far` so IGM-sized domains (up to 100+ Mpc) are never clamped or clipped.
 * Returns the actual achieved `zoomScaleKpc` measured after `controls.update()`.
 */
export function applyZoomStepCamera(opts) {
  if (!isRecord(opts)) return { achievedZoomScaleKpc: 0, clamped: false };
  const cam = own(opts, "cam");
  const ctl = own(opts, "ctl");
  const tgt = own(opts, "tgt");
  const dir = own(opts, "dir");
  const zoomScaleKpc = positiveFinite(own(opts, "zoomScaleKpc"));
  if (zoomScaleKpc === null) return { achievedZoomScaleKpc: 0, clamped: false };
  const safeTarget = Array.isArray(tgt) && tgt.length >= 3 && tgt.slice(0, 3).every(Number.isFinite) ? tgt : null;
  if (!cam || !ctl || !ctl.target || typeof ctl.target.set !== "function" || !safeTarget) {
    return { achievedZoomScaleKpc: zoomScaleKpc, clamped: false };
  }
  const syncNearPlane = own(opts, "syncNearPlane");
  ctl.target.set(safeTarget[0], safeTarget[1], safeTarget[2]);
  const domHalf = positiveFinite(own(opts, "domainHalfSizeKpc")) ?? zoomScaleKpc;

  if (cam.isOrthographicCamera) {
    const rawHalfH = Math.abs((Number(cam.top) - Number(cam.bottom)) * 0.5);
    const halfH = Number.isFinite(rawHalfH) && rawHalfH > 0 ? rawHalfH : 100;
    const nextZoom = Math.max(1e-5, halfH / zoomScaleKpc);
    if (Number.isFinite(ctl.maxZoom) && nextZoom > ctl.maxZoom) ctl.maxZoom = nextZoom * 1.25;
    if (Number.isFinite(ctl.minZoom) && nextZoom < ctl.minZoom) ctl.minZoom = Math.max(1e-6, nextZoom * 0.8);
    const neededFar = Math.max(domHalf * 6, zoomScaleKpc * 6, 20000);
    if (Number.isFinite(cam.far) && neededFar > cam.far) {
      cam.far = neededFar;
      cam.near = -neededFar;
    }
    cam.zoom = nextZoom;
    cam.updateProjectionMatrix?.();
    ctl.update?.();
    const curZoom = positiveFinite(cam.zoom) ?? nextZoom;
    const achieved = halfH / Math.max(1e-9, curZoom);
    return {
      achievedZoomScaleKpc: achieved,
      clamped: Math.abs(achieved - zoomScaleKpc) > Math.max(1e-3, zoomScaleKpc * 0.01),
    };
  }

  const d = cameraDistanceForScale(zoomScaleKpc, cam.fov);
  const dx = dir && typeof dir === "object" ? finiteValue(dir.x) : null;
  const dy = dir && typeof dir === "object" ? finiteValue(dir.y) : null;
  const dz = dir && typeof dir === "object" ? finiteValue(dir.z) : null;
  if (Number.isFinite(d) && d > 0 && cam.position && typeof cam.position.set === "function" && dx !== null && dy !== null && dz !== null) {
    if (Number.isFinite(ctl.minDistance) && d < ctl.minDistance) {
      ctl.minDistance = Math.max(1e-4, d * 0.8);
    }
    if (Number.isFinite(ctl.maxDistance) && d > ctl.maxDistance) {
      ctl.maxDistance = d * 1.25;
    }
    const neededFar = Math.max(d + domHalf * 4, d * 2.5, 20000);
    if (Number.isFinite(cam.far) && neededFar > cam.far) {
      cam.far = neededFar;
      cam.updateProjectionMatrix?.();
    }
    cam.position.set(safeTarget[0] + dx * d, safeTarget[1] + dy * d, safeTarget[2] + dz * d);
    if (typeof syncNearPlane === "function") {
      syncNearPlane(cam, ctl.target);
    }
  }
  ctl.update?.();
  const actualDist = cam.position
    ? Math.hypot(
      Number(cam.position.x) - Number(ctl.target.x),
      Number(cam.position.y) - Number(ctl.target.y),
      Number(cam.position.z) - Number(ctl.target.z),
    )
    : NaN;
  const rawFov = finiteValue(cam.fov);
  const fov = rawFov !== null && rawFov > 0 && rawFov < 180 ? rawFov : 38;
  const achieved = Number.isFinite(actualDist) && actualDist > 0
    ? actualDist * Math.tan((fov * Math.PI) / 360)
    : zoomScaleKpc;
  return {
    achievedZoomScaleKpc: achieved,
    clamped: Math.abs(achieved - zoomScaleKpc) > Math.max(1e-3, zoomScaleKpc * 0.01),
  };
}

/**
 * Walk the rungs coarse to fine. `applyStep(step, i)` may return a promise (brick upload);
 * the walk stops as soon as `isCurrent()` turns false (a newer zoom or a reload took over).
 */
export async function runSvoZoomLadder(opts) {
  if (!isRecord(opts)) return { applied: 0, aborted: true };
  const plan = own(opts, "plan");
  const applyStep = own(opts, "applyStep");
  const rawIsCurrent = own(opts, "isCurrent");
  const steps = isRecord(plan) && Array.isArray(own(plan, "steps")) ? own(plan, "steps") : null;
  if (!steps || typeof applyStep !== "function") return { applied: 0, aborted: true };
  const isCurrent = typeof rawIsCurrent === "function" ? rawIsCurrent : () => true;
  for (let i = 0; i < steps.length; i++) {
    if (!isCurrent()) return { applied: i, aborted: true };
    await applyStep(steps[i], i);
  }
  return { applied: steps.length, aborted: !isCurrent() };
}
