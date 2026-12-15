// Shared adaptive quality governor, moving-frame rung ladder, and studio quality clamping
// for CGM, ICM, IGM, and ISM 3D portals. Pure JS so Node unit tests can import directly.

export const MOVING_LADDER = Object.freeze([
  {name: "24fps-lite",   fps: 24, scale: 0.50, spv: 0.50, exact: 0, shade: 0},
  {name: "30fps-fast",   fps: 30, scale: 0.65, spv: 0.65, exact: 0, shade: 0},
  {name: "30fps-balanced", fps: 30, scale: 0.75, spv: 0.80, exact: 0, shade: 0.5},
  {name: "60fps-fast",   fps: 60, scale: 0.85, spv: 1.00, exact: 0, shade: 1},
  {name: "60fps-crisp",  fps: 60, scale: 1.00, spv: 1.00, exact: 1, shade: 1},
]);

export function pickMovingRung(ms, {lowTier = false, fs = false} = {}) {
  if (lowTier) return 0;
  const k = fs ? 1.35 : 1, t = Number.isFinite(ms) && ms > 0 ? ms * k : 18;
  return t <= 7 ? 4 : t <= 14 ? 3 : t <= 22 ? 2 : t <= 33 ? 1 : 0;
}

export function createMovingGovernor({
  ladder = MOVING_LADDER,
  start = 3,
  targetMs = 16.7,
  slowN = 4,
  fastN = 40,
  slowF = 1.15,
  fastF = 0.72,
  min = 0,
  max = ladder.length - 1,
} = {}) {
  let minIdx = Math.max(0, Math.min(ladder.length - 1, min));
  let maxIdx = Math.max(minIdx, Math.min(ladder.length - 1, max));
  let curTargetMs = Number.isFinite(targetMs) && targetMs > 0 ? targetMs : 16.7;
  let i = Math.max(minIdx, Math.min(maxIdx, start));
  let slow = 0, fast = 0, drops = 0, raises = 0, ema = curTargetMs;

  function configure({targetMs: nextTargetMs, min: nextMin, max: nextMax} = {}) {
    if (Number.isFinite(nextTargetMs) && nextTargetMs > 0) {
      curTargetMs = nextTargetMs;
      slow = 0;
      fast = 0;
    }
    if (Number.isInteger(nextMin)) {
      minIdx = Math.max(0, Math.min(ladder.length - 1, nextMin));
    }
    if (Number.isInteger(nextMax)) {
      maxIdx = Math.max(minIdx, Math.min(ladder.length - 1, nextMax));
    }
    if (i < minIdx) i = minIdx;
    if (i > maxIdx) i = maxIdx;
  }

  return {
    push(dtMs) {
      if (!(dtMs > 0) || dtMs > 250) return ladder[i];
      ema = ema ? 0.85 * ema + 0.15 * dtMs : dtMs;
      const goal = Math.max(curTargetMs, 1000 / (ladder[i].fps || 60));
      if (dtMs > goal * slowF) { slow++; fast = 0; }
      else if (dtMs < curTargetMs * fastF) { fast++; slow = 0; }
      else { slow = 0; fast = 0; }
      if (slow >= slowN && i > minIdx) { i--; slow = fast = 0; drops++; }
      else if (fast >= fastN && i < maxIdx) { i++; slow = fast = 0; raises++; }
      return ladder[i];
    },
    get rung() { return ladder[i]; },
    get index() { return i; },
    get targetMs() { return curTargetMs; },
    setTargetMs(nextTargetMs) { configure({targetMs: nextTargetMs}); },
    setMax(nextMax) { configure({max: nextMax}); },
    configure,
    reset(k = start) { i = Math.max(minIdx, Math.min(maxIdx, k)); slow = fast = 0; },
    state: () => ({
      ...ladder[i],
      index: i,
      maxIndex: maxIdx,
      targetMs: +curTargetMs.toFixed(2),
      drops,
      raises,
      emaMs: +ema.toFixed(1),
      estFps: Math.min(60, Math.round(1000 / Math.max(8, ema))),
    }),
  };
}

export function normalizeAdaptiveDirective(directive) {
  if (!directive || typeof directive !== "object") return null;
  let dprCap = null;
  let interactiveDprCap = null;
  let spvCap = null;
  let interactiveSpvCap = null;
  let targetFps = 60;

  const rawDpr = Number(directive.dprScale);
  if (Number.isFinite(rawDpr) && rawDpr > 0) {
    dprCap = Math.max(0.5, Math.min(2.0, rawDpr));
  }
  const rawInteractiveDpr = Number(directive.interactiveDprScale);
  if (Number.isFinite(rawInteractiveDpr) && rawInteractiveDpr > 0) {
    const hi = dprCap !== null ? dprCap : 2.0;
    interactiveDprCap = Math.max(0.5, Math.min(hi, rawInteractiveDpr));
  }
  const rawSteps = Number(directive.raymarchSteps);
  if (Number.isFinite(rawSteps) && rawSteps > 0) {
    const clampedSteps = Math.max(24, Math.min(160, Math.round(rawSteps)));
    spvCap = Math.max(0.25, Math.min(2.0, clampedSteps / 96));
  }
  const rawInteractiveSteps = Number(directive.interactiveRaymarchSteps);
  if (Number.isFinite(rawInteractiveSteps) && rawInteractiveSteps > 0) {
    const clampedISteps = Math.max(24, Math.min(160, Math.round(rawInteractiveSteps)));
    const hiSpv = spvCap !== null ? spvCap : 2.0;
    interactiveSpvCap = Math.max(0.25, Math.min(hiSpv, clampedISteps / 96));
  }
  const rawFps = Number(directive.targetFps);
  if (rawFps === 24 || rawFps === 30 || rawFps === 60) {
    targetFps = rawFps;
  }
  const deviceTier = typeof directive.deviceTier === "string" && directive.deviceTier ? directive.deviceTier : null;
  const backend = typeof directive.backend === "string" && directive.backend ? directive.backend : "webgl2";
  return {
    deviceTier,
    backend,
    targetFps,
    frameBudgetMs: Math.round((1000 / targetFps) * 100) / 100,
    dprCap,
    interactiveDprCap,
    spvCap,
    interactiveSpvCap,
    preserveViewState: true,
  };
}

export function createAdaptiveQualityController({baseMaxRung = MOVING_LADDER.length - 1} = {}) {
  let dprCap = null;
  let interactiveDprCap = null;
  let spvCap = null;
  let interactiveSpvCap = null;
  let targetFps = 60;
  let snapshot = null;
  let calibratedExactPR = null;
  let movieActive = false;
  let pendingSnapshot = null;

  function commitNormalized(norm) {
    dprCap = norm.dprCap !== null ? norm.dprCap : dprCap;
    interactiveDprCap = norm.interactiveDprCap !== null ? norm.interactiveDprCap : interactiveDprCap;
    spvCap = norm.spvCap !== null ? norm.spvCap : spvCap;
    interactiveSpvCap = norm.interactiveSpvCap !== null ? norm.interactiveSpvCap : interactiveSpvCap;
    targetFps = norm.targetFps;
    snapshot = {
      deviceTier: norm.deviceTier,
      backend: norm.backend,
      targetFps,
      dprCap,
      interactiveDprCap,
      spvCap,
      interactiveSpvCap,
      preserveViewState: true,
    };
  }

  return {
    applyDirective(directive) {
      const norm = normalizeAdaptiveDirective(directive);
      if (!norm) return null;
      if (movieActive) {
        pendingSnapshot = norm;
        return snapshot ? {...snapshot} : {...norm};
      }
      commitNormalized(norm);
      return {...snapshot};
    },
    setMovieActive(active) {
      const next = Boolean(active);
      if (next === movieActive) return false;
      movieActive = next;
      if (!movieActive && pendingSnapshot) {
        const norm = pendingSnapshot;
        pendingSnapshot = null;
        commitNormalized(norm);
        return true;
      }
      return false;
    },
    isMovieActive: () => movieActive,
    recordCalibrationExactPR(pr) {
      calibratedExactPR = Number.isFinite(pr) && pr > 0 ? pr : null;
    },
    clearCalibrationExactPR() {
      calibratedExactPR = null;
    },
    resolveExactPR(basePR) {
      if (calibratedExactPR !== null) return Math.min(basePR, calibratedExactPR);
      return basePR;
    },
    getDprCap: () => (snapshot?.deviceTier === "low-power" ? dprCap : null),   /* settled frames: Atlas pixel ratio unless low-power */
    getInteractiveDprCap: () => interactiveDprCap,
    getSpvCap: () => (movieActive ? null : spvCap),
    getInteractiveSpvCap: () => (movieActive ? null : interactiveSpvCap),
    getTargetFps: () => targetFps,
    getTargetMs: () => 1000 / targetFps,
    getMaxMovingRung(limit = baseMaxRung) {
      const tierCap = targetFps <= 24 ? 0 : targetFps <= 30 ? 2 : limit;
      return Math.min(limit, tierCap);
    },
    computeSpinMinDt(isThumb, thumbFps = 12) {
      if (isThumb) return 1000 / thumbFps - 2;
      return targetFps < 60 ? 1000 / targetFps - 2 : 0;
    },
    clampExactSpv(spv) {
      if (movieActive || spvCap === null) return spv;
      const constrained =
        snapshot?.deviceTier === "low-power" ||
        targetFps < 60 ||
        spvCap < 1.0;
      return constrained ? Math.min(spv, spvCap) : spv;
    },
    computeEffectiveSpv({baseExactSpv, movingSpv, studioQualitySpv = null}) {
      if (movieActive) {
        const exactSpv = studioQualitySpv !== null ? studioQualitySpv : baseExactSpv;
        const moveSpv = studioQualitySpv !== null ? Math.min(movingSpv, studioQualitySpv) : movingSpv;
        return {exactSpv, moveSpv};
      }
      const constrained =
        snapshot?.deviceTier === "low-power" ||
        targetFps < 60 ||
        (spvCap !== null && spvCap < 1.0);
      const exactSpv = studioQualitySpv !== null
        ? (constrained && spvCap !== null ? Math.min(studioQualitySpv, spvCap) : studioQualitySpv)
        : (spvCap !== null && snapshot?.deviceTier === "low-power" ? Math.min(baseExactSpv, spvCap) : baseExactSpv);
      /* settled frames keep the Atlas sampling on every device but low-power: the shell's stepped-down directive only governs moving frames */
      const rawMoveSpv = studioQualitySpv !== null ? Math.min(movingSpv, studioQualitySpv) : movingSpv;
      const moveSpv = interactiveSpvCap !== null ? Math.min(rawMoveSpv, interactiveSpvCap) : rawMoveSpv;
      return {exactSpv, moveSpv};
    },
    getSnapshot: () => (snapshot ? {...snapshot} : null),
  };
}
