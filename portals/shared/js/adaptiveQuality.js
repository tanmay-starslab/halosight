// Shared adaptive quality governor, moving-frame rung ladder, and studio quality clamping
// for CGM, ICM, IGM, and ISM 3D portals. Pure JS so Node unit tests can import directly.

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (obj, key) => (obj !== null && typeof obj === "object" && Object.hasOwn(obj, key) ? obj[key] : undefined);

function positiveFinite(v) {
  if (typeof v !== "number" && typeof v !== "string") return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function clampInt(val, lo, hi, fallback) {
  if (typeof val !== "number" || !Number.isFinite(val)) return Math.max(lo, Math.min(hi, fallback));
  return Math.max(lo, Math.min(hi, Math.trunc(val)));
}

export const MOVING_LADDER = Object.freeze([
  Object.freeze({name: "24fps-lite",     fps: 24, scale: 0.50, spv: 0.50, exact: 0, shade: 0}),
  Object.freeze({name: "30fps-fast",     fps: 30, scale: 0.65, spv: 0.65, exact: 0, shade: 0}),
  Object.freeze({name: "30fps-balanced", fps: 30, scale: 0.75, spv: 0.80, exact: 0, shade: 0.5}),
  Object.freeze({name: "60fps-fast",     fps: 60, scale: 0.85, spv: 1.00, exact: 0, shade: 1}),
  Object.freeze({name: "60fps-crisp",    fps: 60, scale: 1.00, spv: 1.00, exact: 1, shade: 1}),
]);

export function pickMovingRung(ms, opts = {}) {
  const safeOpts = isRecord(opts) ? opts : {};
  if (own(safeOpts, "lowTier")) return 0;
  const k = own(safeOpts, "fs") ? 1.35 : 1;
  const t = typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms * k : 18;
  return t <= 7 ? 4 : t <= 14 ? 3 : t <= 22 ? 2 : t <= 33 ? 1 : 0;
}

export function createMovingGovernor(opts = {}) {
  const safeOpts = isRecord(opts) ? opts : {};
  const rawLadder = own(safeOpts, "ladder");
  const ladder = Array.isArray(rawLadder) && rawLadder.length > 0 && rawLadder.every(isRecord)
    ? rawLadder
    : MOVING_LADDER;
  const lastIdx = ladder.length - 1;
  const rawStart = own(safeOpts, "start");
  const rawTargetMs = own(safeOpts, "targetMs");
  const rawSlowN = own(safeOpts, "slowN");
  const rawFastN = own(safeOpts, "fastN");
  const rawSlowF = own(safeOpts, "slowF");
  const rawFastF = own(safeOpts, "fastF");
  const rawMin = own(safeOpts, "min");
  const rawMax = own(safeOpts, "max");

  const slowN = typeof rawSlowN === "number" && Number.isFinite(rawSlowN) && rawSlowN >= 1 ? Math.round(rawSlowN) : 4;
  const fastN = typeof rawFastN === "number" && Number.isFinite(rawFastN) && rawFastN >= 1 ? Math.round(rawFastN) : 40;
  const slowF = typeof rawSlowF === "number" && Number.isFinite(rawSlowF) && rawSlowF > 0 ? rawSlowF : 1.15;
  const fastF = typeof rawFastF === "number" && Number.isFinite(rawFastF) && rawFastF > 0 ? rawFastF : 0.72;

  let minIdx = clampInt(rawMin, 0, lastIdx, 0);
  let maxIdx = clampInt(rawMax, minIdx, lastIdx, lastIdx);
  if (maxIdx < minIdx) maxIdx = minIdx;
  let curTargetMs = typeof rawTargetMs === "number" && Number.isFinite(rawTargetMs) && rawTargetMs > 0 ? rawTargetMs : 16.7;
  const defaultStart = clampInt(rawStart, minIdx, maxIdx, Math.min(3, maxIdx));
  let i = defaultStart;
  let slow = 0, fast = 0, drops = 0, raises = 0, ema = curTargetMs;

  function configure(nextCfg = {}) {
    const cfg = isRecord(nextCfg) ? nextCfg : {};
    const nextTargetMs = own(cfg, "targetMs");
    const nextMin = own(cfg, "min");
    const nextMax = own(cfg, "max");
    if (typeof nextTargetMs === "number" && Number.isFinite(nextTargetMs) && nextTargetMs > 0) {
      curTargetMs = nextTargetMs;
      slow = 0;
      fast = 0;
    }
    if (Number.isInteger(nextMin)) {
      minIdx = Math.max(0, Math.min(lastIdx, nextMin));
    }
    if (Number.isInteger(nextMax)) {
      maxIdx = Math.max(minIdx, Math.min(lastIdx, nextMax));
    }
    if (maxIdx < minIdx) maxIdx = minIdx;
    if (i < minIdx) i = minIdx;
    if (i > maxIdx) i = maxIdx;
  }

  return {
    push(dtMs) {
      if (typeof dtMs !== "number" || !Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 250) return ladder[i];
      ema = Number.isFinite(ema) && ema > 0 ? 0.85 * ema + 0.15 * dtMs : dtMs;
      const rungFps = typeof ladder[i].fps === "number" && Number.isFinite(ladder[i].fps) && ladder[i].fps > 0
        ? ladder[i].fps
        : 60;
      const goal = Math.max(curTargetMs, 1000 / rungFps);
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
    reset(k = defaultStart) {
      i = clampInt(k, minIdx, maxIdx, defaultStart);
      slow = fast = 0;
    },
    state: () => {
      const safeEma = Number.isFinite(ema) && ema > 0 ? ema : curTargetMs;
      return {
        ...ladder[i],
        index: i,
        maxIndex: maxIdx,
        targetMs: +curTargetMs.toFixed(2),
        drops,
        raises,
        emaMs: +safeEma.toFixed(1),
        estFps: Math.min(60, Math.round(1000 / Math.max(8, safeEma))),
      };
    },
  };
}

export function normalizeAdaptiveDirective(directive) {
  if (!isRecord(directive)) return null;
  let dprCap = null;
  let interactiveDprCap = null;
  let spvCap = null;
  let interactiveSpvCap = null;
  let targetFps = 60;

  const rawDpr = positiveFinite(own(directive, "dprScale"));
  if (rawDpr !== null) {
    dprCap = Math.max(0.5, Math.min(2.0, rawDpr));
  }
  const rawInteractiveDpr = positiveFinite(own(directive, "interactiveDprScale"));
  if (rawInteractiveDpr !== null) {
    const hi = dprCap !== null ? dprCap : 2.0;
    interactiveDprCap = Math.max(0.5, Math.min(hi, rawInteractiveDpr));
  }
  const rawSteps = positiveFinite(own(directive, "raymarchSteps"));
  if (rawSteps !== null) {
    const clampedSteps = Math.max(24, Math.min(160, Math.round(rawSteps)));
    spvCap = Math.max(0.25, Math.min(2.0, clampedSteps / 96));
  }
  const rawInteractiveSteps = positiveFinite(own(directive, "interactiveRaymarchSteps"));
  if (rawInteractiveSteps !== null) {
    const clampedISteps = Math.max(24, Math.min(160, Math.round(rawInteractiveSteps)));
    const hiSpv = spvCap !== null ? spvCap : 2.0;
    interactiveSpvCap = Math.max(0.25, Math.min(hiSpv, clampedISteps / 96));
  }
  const rawFps = positiveFinite(own(directive, "targetFps"));
  if (rawFps === 24 || rawFps === 30 || rawFps === 60) {
    targetFps = rawFps;
  }
  const rawTier = own(directive, "deviceTier");
  const deviceTier = typeof rawTier === "string" && rawTier.trim().length > 0 ? rawTier : null;
  const rawBackend = own(directive, "backend");
  const backend = typeof rawBackend === "string" && rawBackend.trim().length > 0 ? rawBackend : "webgl2";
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

export function createAdaptiveQualityController(opts = {}) {
  const safeOpts = isRecord(opts) ? opts : {};
  const lastRung = MOVING_LADDER.length - 1;
  const safeBaseMaxRung = clampInt(own(safeOpts, "baseMaxRung"), 0, lastRung, lastRung);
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
      calibratedExactPR = positiveFinite(pr);
    },
    clearCalibrationExactPR() {
      calibratedExactPR = null;
    },
    resolveExactPR(basePR) {
      const validBase = typeof basePR === "number" && Number.isFinite(basePR) && basePR > 0 ? basePR : null;
      if (validBase === null) return calibratedExactPR !== null ? calibratedExactPR : 1;
      if (calibratedExactPR !== null) return Math.min(validBase, calibratedExactPR);
      return validBase;
    },
    getDprCap: () => (snapshot?.deviceTier === "low-power" ? dprCap : null),   /* settled frames: Atlas pixel ratio unless low-power */
    getInteractiveDprCap: () => interactiveDprCap,
    getSpvCap: () => (movieActive ? null : spvCap),
    getInteractiveSpvCap: () => (movieActive ? null : interactiveSpvCap),
    getTargetFps: () => targetFps,
    getTargetMs: () => 1000 / targetFps,
    getMaxMovingRung(limit = safeBaseMaxRung) {
      const safeLimit = clampInt(limit, 0, lastRung, safeBaseMaxRung);
      const tierCap = targetFps <= 24 ? 0 : targetFps <= 30 ? 2 : safeLimit;
      return Math.min(safeLimit, tierCap);
    },
    computeSpinMinDt(isThumb, thumbFps = 12) {
      const safeThumbFps = typeof thumbFps === "number" && Number.isFinite(thumbFps) && thumbFps > 0 ? thumbFps : 12;
      if (isThumb) return Math.max(0, 1000 / safeThumbFps - 2);
      return targetFps < 60 ? Math.max(0, 1000 / targetFps - 2) : 0;
    },
    clampExactSpv(spv) {
      const safeSpv = typeof spv === "number" && Number.isFinite(spv) && spv > 0 ? spv : null;
      if (safeSpv === null) return !movieActive && spvCap !== null ? spvCap : 1;
      if (movieActive || spvCap === null) return safeSpv;
      const constrained =
        snapshot?.deviceTier === "low-power" ||
        targetFps < 60 ||
        spvCap < 1.0;
      return constrained ? Math.min(safeSpv, spvCap) : safeSpv;
    },
    computeEffectiveSpv(spvOpts = {}) {
      const safeSpvOpts = isRecord(spvOpts) ? spvOpts : {};
      const rawBase = own(safeSpvOpts, "baseExactSpv");
      const rawMove = own(safeSpvOpts, "movingSpv");
      const rawStudio = own(safeSpvOpts, "studioQualitySpv");
      const baseExactSpv = typeof rawBase === "number" && Number.isFinite(rawBase) && rawBase > 0 ? rawBase : 1;
      const movingSpv = typeof rawMove === "number" && Number.isFinite(rawMove) && rawMove > 0 ? rawMove : 1;
      const studioQualitySpv = typeof rawStudio === "number" && Number.isFinite(rawStudio) && rawStudio > 0 ? rawStudio : null;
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
