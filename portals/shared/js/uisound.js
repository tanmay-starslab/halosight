// Subtle UI sound effects for the explorer and the explainer (uisfx, vendored in ../vendor/uisfx/; MIT code, CC0 sounds).
// Off by default; the choice is remembered in localStorage KEY and shared by both pages. ?sfx=off disables it for the page
// (switches hide, nothing plays). The runtime is imported only once sounds are on and unlocked on a trusted pointer or key
// event. Nothing plays while the tab is hidden; while the explainer music plays the effects play quieter (duck).
// Cues are semantic and sparse, never on hover, scroll or drags, and only echo something already visible.
//
// Pure-ish: createUISound({win, load}) -> {on(), set(v), toggle(), play(cue), bind(button), setDuck(boolOrFn), ducked(),
// level(), disabled}; uiSound() is the page singleton and sfx(cue) plays through it (a no-op outside a browser).
export const PACK = "glass";                  // one-line pack switch (any uisfx pack: minimal, soft, glass, ...)
export const KEY = "tng.sfx";
export const VOLUME = 0.3, DUCK = 0.45;       // master level, and its factor while the music plays
export const GAP_MS = 140;                    // global rate limit between cues

const DEFAULT_LOAD = () => import("../vendor/uisfx/uisfx.js");
function hasWebAudio(win) {
  return !!(win && (typeof win.AudioContext === "function" || typeof win.webkitAudioContext === "function"));
}

export function createUISound({win = globalThis.window, load = DEFAULT_LOAD} = {}) {
  const useDefaultLoad = load === DEFAULT_LOAD;
  const store = {
    get: () => { try { return win?.localStorage?.getItem?.(KEY) ?? null; } catch { return null; } },
    set: v => { try { win?.localStorage?.setItem?.(KEY, v); } catch { /* private mode */ } },
  };
  let disabled = false;
  try { disabled = new URLSearchParams(win?.location?.search || "").get("sfx") === "off"; } catch { /* no location */ }
  let on = !disabled && store.get() === "on", duck = false, player = null, loading = null, unlocked = false, last = -1e9;
  let disposed = false, gestureBound = false, visBound = false;
  const buttons = new Set();
  const buttonHandlers = new Map();
  const now = () => (typeof win?.performance?.now === "function" ? win.performance.now() : Date.now());
  const ducked = () => {
    try { return !!(typeof duck === "function" ? duck() : duck); } catch { return false; }
  };
  const level = () => VOLUME * (ducked() ? DUCK : 1);
  const isHidden = () => !!(win?.document && win.document.hidden);

  function removeGestureListeners() {
    if (!gestureBound) return;
    gestureBound = false;
    if (typeof win?.removeEventListener === "function") {
      win.removeEventListener("pointerdown", onGesture, true);
      win.removeEventListener("keydown", onGesture, true);
    }
  }

  function unlockPlayer(p) {
    if (!p || typeof p.unlock !== "function") return;
    try {
      Promise.resolve(p.unlock())
        .then(ok => { if (ok && !disposed) removeGestureListeners(); })
        .catch(() => {});
    } catch { /* ignore unavailable or suspended AudioContext */ }
  }

  function ensure() {
    if (disposed || disabled || !on) return Promise.resolve(null);
    if (player || loading) return loading || Promise.resolve(player);
    if (useDefaultLoad && !hasWebAudio(win)) return Promise.resolve(null);
    let loadPromise;
    try {
      loadPromise = Promise.resolve(load());
    } catch (e) {
      loadPromise = Promise.reject(e);
    }
    loading = loadPromise
      .then(m => {
        if (disposed || !m || typeof m.createUISFX !== "function") return null;
        const p = m.createUISFX({pack: PACK, volume: level()});
        if (!p) return null;
        if (disposed) {
          try { Promise.resolve(p.destroy?.()).catch(() => {}); } catch { /* ignore */ }
          return null;
        }
        player = p;
        if (!on) {
          try { p.stopAll?.(); } catch { /* ignore */ }
        } else if (unlocked) {
          unlockPlayer(p);
        }
        return player;
      })
      .catch(e => {
        if (!disposed) console.warn("sound effects unavailable:", e?.message || e);
        return null;
      })
      .finally(() => { loading = null; });
    return loading;
  }

  // unlock once, on the first trusted gesture after the player exists (Safari wants it inside the gesture)
  const onGesture = e => {
    if (disposed || !e?.isTrusted) return;
    unlocked = true;
    if (player) unlockPlayer(player);
  };
  const onVisibility = () => {
    if (disposed || !isHidden() || !player) return;
    try { player.stopAll?.(); } catch { /* ignore */ }
  };
  if (!disabled && typeof win?.addEventListener === "function") {
    win.addEventListener("pointerdown", onGesture, true);
    win.addEventListener("keydown", onGesture, true);
    gestureBound = true;
  }
  if (!disabled && typeof win?.document?.addEventListener === "function") {
    win.document.addEventListener("visibilitychange", onVisibility);
    visBound = true;
  }

  function play(cue) {
    if (disposed || !on || disabled || isHidden()) return false;
    if (useDefaultLoad && !hasWebAudio(win)) return false;
    const t = now(); if (t - last < GAP_MS) return false; last = t;
    const go = p => {
      if (disposed || !p || !on || disabled || isHidden()) return false;
      try {
        p.setVolume?.(level());
        const res = p.play?.(cue);
        return res !== null && res !== false;
      } catch { /* ignore unknown cue or unavailable AudioContext */ return false; }
    };
    if (player) return go(player);
    ensure().then(go);
    return true;
  }
  function paint() {
    for (const b of buttons) {
      b.setAttribute?.("aria-checked", String(on));
      if (b.dataset) b.dataset.on = on ? "1" : "0";
    }
  }
  function set(v, opts = {}) {
    if (disposed) return;
    const cue = opts?.cue !== false;
    v = !!v && !disabled; if (v === on) { paint(); return; }
    if (!v && cue) { play("toggle-off"); last = -1e9; }
    on = v; store.set(on ? "on" : "off"); paint();
    if (on) { ensure(); if (cue) { last = -1e9; play("toggle-on"); } }
    else if (player) { try { player.stopAll?.(); } catch { /* ignore */ } }
  }
  function bind(button) {
    if (!button || disposed) return;
    if (disabled) { button.hidden = true; return; }
    if (buttons.has(button)) { paint(); return; }
    buttons.add(button); paint();
    if (typeof button.addEventListener === "function") {
      const onClick = e => { e?.preventDefault?.(); e?.stopPropagation?.(); set(!on); };
      buttonHandlers.set(button, onClick);
      button.addEventListener("click", onClick);
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    removeGestureListeners();
    if (visBound && typeof win?.document?.removeEventListener === "function") {
      win.document.removeEventListener("visibilitychange", onVisibility);
      visBound = false;
    }
    for (const [btn, handler] of buttonHandlers) {
      if (typeof btn.removeEventListener === "function") btn.removeEventListener("click", handler);
    }
    buttonHandlers.clear();
    buttons.clear();
    if (player) {
      const p = player;
      player = null;
      try { p.stopAll?.(); } catch { /* ignore */ }
      try { Promise.resolve(p.destroy?.()).catch(() => {}); } catch { /* ignore */ }
    }
    loading = null;
  }
  return {on: () => on, set, toggle: () => set(!on), play, bind, paint, setDuck: v => { duck = v; }, ducked, level, disabled,
    loaded: () => !!player, dispose};
}

let single = null;
export const uiSound = () => (single || (single = createUISound()));
export const sfx = cue => {
  try { return typeof window !== "undefined" && window.localStorage ? uiSound().play(cue) : false; } catch { return false; }
};
