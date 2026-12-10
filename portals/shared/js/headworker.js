// Head and hand tracking (classic, for importScripts): the vendored MediaPipe Face Landmarker and Gesture Recognizer off
// the main thread, so the 3D render loop never waits for them. In: {type: "init", base, face, hands} (base: the vendor
// directory's absolute URL; face, hands: which trackers to build, so Hands only never loads the face model), then
// {type: "frame", bmp, t, face, hands} (an ImageBitmap, transferred and closed here; face/hands: which tracker reads it).
// Out: {type: "ready", delegate} | {type: "res", t, ms, m (16 numbers | null, face frames), hand ({g, score, lm: 63
// numbers} | null, hand frames)} | {type: "error", message}. Frames are never kept, stored or sent anywhere.
// Without OffscreenCanvas (older iOS) headctl.js loads this file as a page script and calls self.HeadTrack directly.
(() => {
  let face = null, hands = null, handsP = null;
  let authToken = "", authBase = "", authInstalled = false;
  const origImportScripts = typeof importScripts === "function" ? importScripts.bind(self) : null;

  function resolveUrl(rawUrl, base) {
    try {
      const ref = (self.location && self.location.href) || base || "";
      return ref ? new URL(String(rawUrl), ref) : new URL(String(rawUrl));
    } catch {
      return null;
    }
  }

  function isScopedAuthUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    const resolved = resolveUrl(rawUrl, authBase);
    if (!resolved) return false;
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return false;
    if (authBase && resolved.href.indexOf(authBase) === 0) return true;
    const origin = (self.location && self.location.origin) || "";
    return Boolean(
      origin &&
        origin !== "null" &&
        resolved.origin === origin &&
        (resolved.pathname === "/api" ||
          resolved.pathname.indexOf("/api/") === 0 ||
          resolved.pathname.indexOf("/portals/") === 0)
    );
  }

  function installAuth(base, token) {
    const clean = typeof token === "string" ? token.trim() : "";
    if (!clean) return;
    authToken = clean;
    if (base && typeof base === "string") authBase = base;
    if (authInstalled || typeof window !== "undefined") return;
    authInstalled = true;

    if (typeof self.fetch === "function") {
      const origFetch = self.fetch.bind(self);
      self.fetch = function (input, init) {
        try {
          const url =
            typeof input === "string"
              ? input
              : typeof URL !== "undefined" && input instanceof URL
                ? input.toString()
                : (input && input.url) || "";
          if (authToken && isScopedAuthUrl(url)) {
            const headers = new Headers(
              (init && init.headers) ||
                (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined)
            );
            if (!headers.has("Authorization")) {
              headers.set("Authorization", "Bearer " + authToken);
            }
            const nextInit = init ? Object.assign({}, init, { headers }) : { headers };
            return origFetch(input, nextInit);
          }
        } catch {}
        return origFetch(input, init);
      };
    }

    const XHR = self.XMLHttpRequest;
    if (XHR && XHR.prototype && !XHR.prototype.__cgsHeadAuthHooked) {
      Object.defineProperty(XHR.prototype, "__cgsHeadAuthHooked", { value: true, configurable: true });
      const origOpen = XHR.prototype.open;
      const origSend = XHR.prototype.send;
      const origSetHeader = XHR.prototype.setRequestHeader;
      XHR.prototype.open = function (_method, url) {
        this.__cgsHeadAuthUrl = Boolean(authToken && isScopedAuthUrl(typeof url === "string" ? url : String(url || "")));
        this.__cgsHeadHasAuth = false;
        return origOpen.apply(this, arguments);
      };
      XHR.prototype.setRequestHeader = function (name) {
        if (typeof name === "string" && name.toLowerCase() === "authorization") {
          this.__cgsHeadHasAuth = true;
        }
        return origSetHeader.apply(this, arguments);
      };
      XHR.prototype.send = function () {
        if (this.__cgsHeadAuthUrl && !this.__cgsHeadHasAuth && authToken) {
          try {
            origSetHeader.call(this, "Authorization", "Bearer " + authToken);
            this.__cgsHeadHasAuth = true;
          } catch {}
        }
        return origSend.apply(this, arguments);
      };
    }

    if (origImportScripts && typeof XMLHttpRequest === "function") {
      self.importScripts = function (...urls) {
        for (const raw of urls) {
          const src = String(raw || "");
          if (authToken && isScopedAuthUrl(src) && typeof Blob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
            const resolved = resolveUrl(src, authBase);
            const xhr = new XMLHttpRequest();
            xhr.open("GET", resolved ? resolved.href : src, false);
            xhr.setRequestHeader("Authorization", "Bearer " + authToken);
            xhr.send();
            if (xhr.status < 200 || xhr.status >= 300) {
              throw new Error("HTTP " + xhr.status + " loading " + src);
            }
            const blobUrl = URL.createObjectURL(new Blob([xhr.responseText], { type: "text/javascript" }));
            try {
              origImportScripts(blobUrl);
            } finally {
              URL.revokeObjectURL(blobUrl);
            }
          } else {
            origImportScripts(src);
          }
        }
      };
    }
  }

  async function loadVisionBundle(base) {
    if (self.Vision) return;
    const bundleUrl = base + "vision_bundle.js";
    if (authToken && typeof self.fetch === "function" && origImportScripts && typeof Blob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      const resp = await self.fetch(bundleUrl, { headers: { Authorization: "Bearer " + authToken } });
      if (!resp.ok) throw new Error("HTTP " + resp.status + " loading vision_bundle.js");
      const code = await resp.text();
      const blobUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      try {
        origImportScripts(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
      return;
    }
    importScripts(bundleUrl);
  }

  async function make(T, fs, opts) {   // XNNPACK on the CPU; the GPU delegate only as a fallback
    try { return [await T.createFromOptions(fs, opts("CPU")), "CPU"]; } catch { return [await T.createFromOptions(fs, opts("GPU")), "GPU"]; }
  }
  async function handle(d) {
    if (d.type === "init") {
      try {
        installAuth(d.base, d.token);
        await loadVisionBundle(d.base);
        const {FilesetResolver, FaceLandmarker, GestureRecognizer} = self.Vision, fs = await FilesetResolver.forVisionTasks(d.base + "wasm");
        let used = "CPU";
        if (d.face) [face, used] = await make(FaceLandmarker, fs, delegate => ({baseOptions: {modelAssetPath: d.base + "face_landmarker.task", delegate}, runningMode: "VIDEO",
          numFaces: 1, outputFacialTransformationMatrixes: true, outputFaceBlendshapes: false}));
        if (d.hands) [hands, used] = await make(GestureRecognizer, fs, delegate => ({baseOptions: {modelAssetPath: d.base + "gesture_recognizer.task", delegate},
          runningMode: "VIDEO", numHands: 1}));
        return {type: "ready", delegate: used};
      } catch (x) { return {type: "error", message: String(x && x.message || x)}; }
    }
    if (d.type === "hands") {
      try {
        installAuth(d.base, d.token);
        if (!hands && d.base) {
          handsP ||= (async () => {
            const {FilesetResolver, GestureRecognizer} = self.Vision, fs = await FilesetResolver.forVisionTasks(d.base + "wasm");
            [hands] = await make(GestureRecognizer, fs, delegate => ({baseOptions: {modelAssetPath: d.base + "gesture_recognizer.task", delegate},
              runningMode: "VIDEO", numHands: 1}));
          })().finally(() => { handsP = null; });
          await handsP;
        }
        return {type: "hands-ready"};
      } catch (x) { return {type: "hands-error", message: String(x && x.message || x)}; }
    }
    if (d.type === "frame") {
      const r = {type: "res", t: d.t}, t0 = performance.now();
      try {
        if (d.face && face) { const f = face.detectForVideo(d.bmp, d.t).facialTransformationMatrixes?.[0]; r.m = f?.data ? Array.from(f.data) : null; }
        if (d.hands && hands) { const g = hands.recognizeForVideo(d.bmp, d.t), lm = g.landmarks?.[0], c = g.gestures?.[0]?.[0];
          r.hand = lm ? {g: c?.categoryName || "None", score: c?.score ?? 0, lm: lm.flatMap(p => [p.x, p.y, p.z])} : null; }
      } catch (x) { return {type: "error", message: String(x && x.message || x)}; }
      finally { d.bmp.close?.(); }
      r.ms = performance.now() - t0;
      return r;
    }
    return null;
  }
  if (typeof importScripts === "function" && typeof window === "undefined") self.onmessage = async ({data}) => { const r = await handle(data); if (r) self.postMessage(r); };
  else self.HeadTrack = handle;
})();
