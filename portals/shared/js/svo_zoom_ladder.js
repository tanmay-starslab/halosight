// IGM-to-galaxy zoom ladder client (Wave 88C UI side of POST /api/volume/svo-zoom-plan, PR #1415).
// Pure helpers: build the plan request, check the plan against the loaded domain, map each rung to the
// adaptive-LOD brick overlay, and walk the rungs coarse to fine with a stale-sequence guard.
// No physics here: every number shown or used comes from the server plan.

/** Normalize a 3-vector; returns null when degenerate. */
function unit3(v) {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const x = Number(v[0]), y = Number(v[1]), z = Number(v[2]);
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return [x / len, y / len, z / len];
}

/** Loaded-snapshot frame [kpc] -> scene, through the viewer's xhat/yhat/Lhat basis (identity when absent). */
export function loadedToScene(a, frame) {
  const x = unit3(frame?.xhat), y = unit3(frame?.yhat), l = unit3(frame?.Lhat);
  if (!x || !y || !l) return [a[0], a[1], a[2]];
  return [0, 1, 2].map((i) => a[0] * x[i] + a[1] * y[i] + a[2] * l[i]);
}

/** Scene frame [kpc] -> loaded-snapshot (disk) frame, inverse of loadedToScene (identity when absent). */
export function sceneToLoaded(s, frame) {
  const x = unit3(frame?.xhat), y = unit3(frame?.yhat), l = unit3(frame?.Lhat);
  if (!x || !y || !l) return [s[0], s[1], s[2]];
  return [
    s[0] * x[0] + s[1] * x[1] + s[2] * x[2],
    s[0] * y[0] + s[1] * y[1] + s[2] * y[2],
    s[0] * l[0] + s[1] * l[1] + s[2] * l[2],
  ];
}

/** Request body: the overlay's SVO settings, the iframe's object selection, and an optional target. */
export function buildSvoZoomPlanRequest({ lod = {}, params, targetKpc } = {}) {
  const body = {
    field: lod.field || "nH",
    refinement_mode: lod.refinementMode === "origin_pinned" ? "origin_pinned" : "simulation_driven",
    max_depth: Number(lod.maxDepth) || 4,
    brick_size: Number(lod.brickSize) || 16,
    vram_budget_mb: Number(lod.vramBudgetMb) || 256,
  };
  if (Array.isArray(targetKpc) && targetKpc.length === 3 && targetKpc.every(Number.isFinite)) {
    body.target_kpc = [targetKpc[0], targetKpc[1], targetKpc[2]];
  }
  const get = (k) => (params && typeof params.get === "function" ? params.get(k) : null);
  for (const [q, k] of [["object_id", "object_id"], ["scale", "scale"], ["suite", "suite"]]) {
    const v = get(q);
    if (v) body[k] = v;
  }
  const box = Number(get("box_size"));
  if (Number.isFinite(box) && box > 0) body.box_size_kpc = box;
  return body;
}

/** Null when the plan can drive the view, else the reason it cannot. */
export function zoomPlanProblem(plan) {
  if (!plan || typeof plan !== "object") return "no plan";
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) return "plan has no steps";
  const c = plan.domain_center_kpc, h = Number(plan.domain_half_size_kpc), t = plan.target_kpc;
  if (!Array.isArray(c) || !Array.isArray(t) || !(h > 0)) return "plan has no domain";
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(t[i]) || Math.abs(t[i] - c[i]) > h) return "target outside the loaded domain";
  }
  for (const s of plan.steps) {
    if (!(Number(s?.zoom_scale_kpc) > 0)) return "step without a zoom scale";
  }
  return null;
}

/** One rung's planner bricks in the AdaptiveLodBrick3D shape the 3D overlay draws and streams. */
export function stepToLodBricks(step) {
  const sel = Array.isArray(step?.selected) ? step.selected : [];
  return sel
    .filter((b) => b && Array.isArray(b.center_kpc) && b.center_kpc.length === 3)
    .map((b) => ({
      node_id: b.node_id,
      depth: b.depth,
      center_kpc: b.center_kpc,
      half_size_kpc: b.half_size_kpc,
      gradient_score: Number(b.priority_score) || 0,
      peak_val: 0,
      is_hotspot: b.tier === "fine_target",
    }));
}

/** Overlay focus box for a rung: the planner target, sized by the finest brick covering it. */
export function stepFocus(plan, step, index) {
  return {
    node_id: -1 - index,
    center_kpc: plan.target_kpc,
    half_size_kpc: Number(step.target_voxel_size_kpc) > 0 ? step.target_voxel_size_kpc : step.zoom_scale_kpc,
    label: `${Math.round(step.zoom_scale_kpc)} kpc`,
  };
}

/** Perspective camera distance at which the visible half-height equals the rung's zoom half-extent. */
export function cameraDistanceForScale(zoomScaleKpc, fovYDeg) {
  const fov = Number(fovYDeg) > 0 && Number(fovYDeg) < 180 ? Number(fovYDeg) : 38;
  return zoomScaleKpc / Math.tan((fov * Math.PI) / 360);
}

/**
 * Build a client-side geometric zoom ladder for hosted IGM/cosmic-web cubes when clicking a
 * catalogued halo marker. Uses the same plan shape as `POST /api/volume/svo-zoom-plan` without
 * reading an unrelated server snapshot.
 */
export function buildHostedZoomPlan({
  domainHalfSizeKpc,
  domainCenterKpc = [0, 0, 0],
  targetKpc,
  targetRadiusKpc = 25,
  startScaleKpc = null,
  steps = 6,
} = {}) {
  const domHalf = Number(domainHalfSizeKpc);
  if (!Number.isFinite(domHalf) || domHalf <= 0) return null;
  if (!Array.isArray(targetKpc) || targetKpc.length !== 3 || !targetKpc.every(Number.isFinite)) return null;
  const center =
    Array.isArray(domainCenterKpc) && domainCenterKpc.length === 3 && domainCenterKpc.every(Number.isFinite)
      ? [Number(domainCenterKpc[0]), Number(domainCenterKpc[1]), Number(domainCenterKpc[2])]
      : [0, 0, 0];
  const n = Math.max(2, Math.min(16, Math.round(Number(steps) || 6)));
  const start = Number.isFinite(Number(startScaleKpc)) && Number(startScaleKpc) > 0
    ? Math.min(domHalf, Number(startScaleKpc))
    : domHalf;
  const rawEnd = Number.isFinite(Number(targetRadiusKpc)) && Number(targetRadiusKpc) > 0
    ? Math.max(25, Number(targetRadiusKpc) * 1.5)
    : 25;
  const end = Math.max(0.25, Math.min(rawEnd, start * 0.5));
  const ladderSteps = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const scale = start * Math.pow(end / start, t);
    ladderSteps.push({
      zoom_scale_kpc: scale,
      target_voxel_size_kpc: Math.max(0.25, scale * 0.12),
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
    target_kpc: [Number(targetKpc[0]), Number(targetKpc[1]), Number(targetKpc[2])],
    target_source: "hosted_halo",
    source_shard_count: 0,
    steps: ladderSteps,
  };
}

/** Validate and normalize a step's `crop_request` into a `POST /api/simulation/open` body, or null. */
export function buildCropOpenPayload(crop) {
  if (!crop || typeof crop !== "object") return null;
  const path = typeof crop.path === "string" ? crop.path.trim() : "";
  if (!path) return null;
  const c = crop.center_kpc;
  if (!Array.isArray(c) || c.length !== 3 || !c.every((v) => Number.isFinite(Number(v)))) return null;
  const radius = Number(crop.radius_kpc);
  if (!Number.isFinite(radius) || radius <= 0) return null;
  const maxCells = Math.max(1, Math.round(Number(crop.max_cells) || 0));
  if (!Number.isFinite(maxCells) || maxCells < 1) return null;
  return {
    path,
    center_kpc: [Number(c[0]), Number(c[1]), Number(c[2])],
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
  const sh = step?.shards;
  if (!sh || typeof sh !== "object") return null;
  const totalShards = Math.max(0, Math.round(Number(sh.total_shards) || 0));
  const selectedShards = Array.isArray(sh.selected_shards) ? sh.selected_shards.map((n) => Number(n)).filter(Number.isFinite) : [];
  const skippedShards = Math.max(0, Math.round(Number(sh.skipped_shards) || 0));
  const matchingBricks = Math.max(0, Math.round(Number(sh.matching_bricks) || 0));
  return { totalShards, selectedShards, skippedShards, matchingBricks };
}

/**
 * Position the 3D camera for a zoom rung, widening `controls.minDistance`, `controls.maxDistance`,
 * and `camera.far` so IGM-sized domains (up to 100+ Mpc) are never clamped or clipped.
 * Returns the actual achieved `zoomScaleKpc` measured after `controls.update()`.
 */
export function applyZoomStepCamera({
  cam,
  ctl,
  tgt,
  dir,
  zoomScaleKpc,
  domainHalfSizeKpc = 0,
  syncNearPlane = null,
}) {
  ctl.target.set(tgt[0], tgt[1], tgt[2]);
  const domHalf = Number.isFinite(Number(domainHalfSizeKpc)) && Number(domainHalfSizeKpc) > 0
    ? Number(domainHalfSizeKpc)
    : zoomScaleKpc;

  if (cam.isOrthographicCamera) {
    const halfH = Math.abs((cam.top - cam.bottom) * 0.5) || 100;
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
    const achieved = halfH / Math.max(1e-9, Number(cam.zoom) || nextZoom);
    return {
      achievedZoomScaleKpc: achieved,
      clamped: Math.abs(achieved - zoomScaleKpc) > Math.max(1e-3, zoomScaleKpc * 0.01),
    };
  }

  const d = cameraDistanceForScale(zoomScaleKpc, cam.fov);
  if (Number.isFinite(d) && d > 0) {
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
    cam.position.set(tgt[0] + dir.x * d, tgt[1] + dir.y * d, tgt[2] + dir.z * d);
    if (typeof syncNearPlane === "function") {
      syncNearPlane(cam, ctl.target);
    }
  }
  ctl.update?.();
  const actualDist = Math.hypot(
    cam.position.x - ctl.target.x,
    cam.position.y - ctl.target.y,
    cam.position.z - ctl.target.z,
  );
  const fov = Number(cam.fov) > 0 && Number(cam.fov) < 180 ? Number(cam.fov) : 38;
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
export async function runSvoZoomLadder({ plan, applyStep, isCurrent = () => true }) {
  const steps = plan.steps;
  for (let i = 0; i < steps.length; i++) {
    if (!isCurrent()) return { applied: i, aborted: true };
    await applyStep(steps[i], i);
  }
  return { applied: steps.length, aborted: !isCurrent() };
}
