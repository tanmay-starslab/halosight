// IGM-to-galaxy zoom ladder client (Wave 88C UI side of POST /api/volume/svo-zoom-plan, PR #1415).
// Pure helpers: build the plan request, check the plan against the loaded domain, map each rung to the
// adaptive-LOD brick overlay, and walk the rungs coarse to fine with a stale-sequence guard.
// No physics here: every number shown or used comes from the server plan.

/** Loaded-snapshot frame [kpc] -> scene, through the viewer's xhat/yhat/Lhat basis (identity when absent). */
export function loadedToScene(a, frame) {
  const x = frame?.xhat, y = frame?.yhat, l = frame?.Lhat;
  if (!x || !y || !l) return [a[0], a[1], a[2]];
  return [0, 1, 2].map((i) => a[0] * x[i] + a[1] * y[i] + a[2] * l[i]);
}

/** Scene -> loaded-snapshot frame [kpc] (inverse of loadedToScene for an orthonormal basis). */
export function sceneToLoaded(p, frame) {
  const x = frame?.xhat, y = frame?.yhat, l = frame?.Lhat;
  if (!x || !y || !l) return [p[0], p[1], p[2]];
  const dot = (u) => p[0] * u[0] + p[1] * u[1] + p[2] * u[2];
  return [dot(x), dot(y), dot(l)];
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
