// Head and hand tracking (classic, for importScripts): the vendored MediaPipe Face Landmarker and Gesture Recognizer off
// the main thread, so the 3D render loop never waits for them. In: {type: "init", base, face, hands} (base: the vendor
// directory's absolute URL; face, hands: which trackers to build, so Hands only never loads the face model), then
// {type: "frame", bmp, t, face, hands} (an ImageBitmap, transferred and closed here; face/hands: which tracker reads it).
// Out: {type: "ready", delegate} | {type: "res", t, ms, m (16 numbers | null, face frames), hand ({g, score, lm: 63
// numbers} | null, hand frames)} | {type: "error", message}. Frames are never kept, stored or sent anywhere.
// Without OffscreenCanvas (older iOS) headctl.js loads this file as a page script and calls self.HeadTrack directly.
(() => {
  const MAX_ERROR_LEN = 240;
  const MAX_TOKEN_LEN = 4096;
  const MAX_LABEL_LEN = 64;
  const LANDMARK_COUNT = 21;
  const MATRIX_LEN = 16;

  let face = null, hands = null, handsP = null;
  let authToken = "", authBase = "", authInstalled = false;
  const origImportScripts = typeof importScripts === "function" ? importScripts.bind(self) : null;

  function hasControlChars(str) {
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) return true;
    }
    return false;
  }

  function stripControlChars(str) {
    let out = "";
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      out += (code < 0x20 || code === 0x7f) ? " " : str[i];
    }
    return out;
  }

  function safeMessage(err) {
    let raw = "Unknown error";
    try {
      if (err && typeof err === "object" && typeof err.message === "string") {
        raw = err.message;
      } else if (typeof err === "string") {
        raw = err;
      } else if (err !== null && err !== undefined) {
        raw = String(err);
      }
    } catch {
      raw = "Unknown error";
    }
    let cleaned = stripControlChars(raw);
    if (authToken) cleaned = cleaned.split(authToken).join("[redacted]");
    cleaned = cleaned
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
      .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
      .replace(/\b(token|api[_-]?key|secret|password|authorization)=[^\s&;]+/gi, "$1=[redacted]")
      .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[redacted]@")
      .trim();
    if (!cleaned) return "Unknown error";
    return cleaned.length > MAX_ERROR_LEN ? cleaned.slice(0, MAX_ERROR_LEN) + "..." : cleaned;
  }

  function cleanAuthToken(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_TOKEN_LEN) return "";
    for (let i = 0; i < trimmed.length; i++) {
      const code = trimmed.charCodeAt(i);
      if (code <= 0x20 || code === 0x7f) return "";
    }
    return trimmed;
  }

  function cleanLabel(raw) {
    if (typeof raw !== "string") return "None";
    const cleaned = stripControlChars(raw).trim();
    if (!cleaned) return "None";
    return cleaned.length > MAX_LABEL_LEN ? cleaned.slice(0, MAX_LABEL_LEN) : cleaned;
  }

  function nowMs() {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      const v = performance.now();
      return typeof v === "number" && Number.isFinite(v) ? v : 0;
    }
    return 0;
  }

  function getOrigin() {
    const o = self.location && typeof self.location.origin === "string" ? self.location.origin : "";
    return o && o !== "null" ? o : "";
  }

  function resolveUrl(rawUrl, base) {
    try {
      const ref = (self.location && self.location.href) || base || "";
      return ref ? new URL(String(rawUrl), ref) : new URL(String(rawUrl));
    } catch {
      return null;
    }
  }

  function normalizeBase(rawBase) {
    if (typeof rawBase !== "string") return null;
    const trimmed = rawBase.trim();
    if (!trimmed || hasControlChars(trimmed)) return null;
    const resolved = resolveUrl(trimmed, "");
    if (!resolved) return null;
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    if (resolved.username || resolved.password || resolved.search || resolved.hash) return null;
    if (!resolved.pathname.endsWith("/")) resolved.pathname += "/";
    return resolved.href;
  }

  function isScopedAuthUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    const resolved = resolveUrl(rawUrl, authBase);
    if (!resolved) return false;
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return false;
    if (resolved.username || resolved.password) return false;
    const origin = getOrigin();
    if (authBase) {
      const baseUrl = resolveUrl(authBase, "");
      if (baseUrl && (!origin || baseUrl.origin === origin)) {
        const basePath = baseUrl.pathname.endsWith("/") ? baseUrl.pathname : baseUrl.pathname + "/";
        if (resolved.origin === baseUrl.origin && resolved.pathname.startsWith(basePath)) {
          return true;
        }
      }
    }
    return Boolean(
      origin &&
        resolved.origin === origin &&
        (resolved.pathname === "/api" ||
          resolved.pathname.startsWith("/api/") ||
          resolved.pathname.startsWith("/portals/"))
    );
  }

  function installAuth(base, token) {
    const clean = cleanAuthToken(token);
    if (!clean) return;
    authToken = clean;
    const normBase = normalizeBase(base);
    if (normBase) {
      const origin = getOrigin();
      const baseUrl = resolveUrl(normBase, "");
      if (baseUrl && (!origin || baseUrl.origin === origin)) {
        authBase = normBase;
      }
    }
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
        let rawUrl = "";
        try {
          rawUrl = typeof url === "string" ? url : String(url || "");
        } catch {
          rawUrl = "";
        }
        this.__cgsHeadAuthUrl = Boolean(authToken && isScopedAuthUrl(rawUrl));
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
          if (typeof raw !== "string" || !raw) {
            throw new Error("Invalid script URL");
          }
          if (authToken && isScopedAuthUrl(raw) && typeof Blob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
            const resolved = resolveUrl(raw, authBase);
            const xhr = new XMLHttpRequest();
            xhr.open("GET", resolved ? resolved.href : raw, false);
            xhr.setRequestHeader("Authorization", "Bearer " + authToken);
            xhr.send();
            if (!Number.isFinite(xhr.status) || xhr.status < 200 || xhr.status >= 300) {
              throw new Error("HTTP " + xhr.status + " loading script");
            }
            const blobUrl = URL.createObjectURL(new Blob([xhr.responseText], { type: "text/javascript" }));
            try {
              origImportScripts(blobUrl);
            } finally {
              URL.revokeObjectURL(blobUrl);
            }
          } else {
            origImportScripts(raw);
          }
        }
      };
    }
  }

  async function loadVisionBundle(base) {
    if (self.Vision) return;
    const bundleUrl = base + "vision_bundle.js";
    if (authToken && isScopedAuthUrl(bundleUrl) && typeof self.fetch === "function" && origImportScripts && typeof Blob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      const resp = await self.fetch(bundleUrl, { headers: { Authorization: "Bearer " + authToken } });
      if (!resp || !resp.ok) throw new Error("HTTP " + (resp ? resp.status : 0) + " loading vision_bundle.js");
      const code = await resp.text();
      const blobUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      try {
        origImportScripts(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
      return;
    }
    if (typeof self.importScripts !== "function") {
      throw new Error("importScripts is unavailable");
    }
    self.importScripts(bundleUrl);
  }

  async function make(T, fs, opts) {   // XNNPACK on the CPU; the GPU delegate only as a fallback
    if (!T || typeof T.createFromOptions !== "function") {
      throw new Error("MediaPipe tracker is unavailable");
    }
    try { return [await T.createFromOptions(fs, opts("CPU")), "CPU"]; } catch { return [await T.createFromOptions(fs, opts("GPU")), "GPU"]; }
  }

  function sanitizeMatrix(data) {
    if (!data || typeof data.length !== "number" || data.length !== MATRIX_LEN) return null;
    const out = [];
    for (let i = 0; i < MATRIX_LEN; i++) {
      const v = data[i];
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      out.push(v === 0 ? 0 : v);
    }
    return out;
  }

  function sanitizeHand(landmarks, gesture) {
    if (!Array.isArray(landmarks) || landmarks.length !== LANDMARK_COUNT) return null;
    const lm = [];
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      const p = landmarks[i];
      if (!p || typeof p !== "object") return null;
      const x = p.x, y = p.y, z = p.z;
      if (
        typeof x !== "number" || !Number.isFinite(x) ||
        typeof y !== "number" || !Number.isFinite(y) ||
        typeof z !== "number" || !Number.isFinite(z)
      ) {
        return null;
      }
      lm.push(x === 0 ? 0 : x, y === 0 ? 0 : y, z === 0 ? 0 : z);
    }
    const rawScore = gesture && typeof gesture === "object" ? gesture.score : undefined;
    const clampedScore = typeof rawScore === "number" && Number.isFinite(rawScore)
      ? Math.min(1, Math.max(0, rawScore))
      : 0;
    return {
      g: cleanLabel(gesture && typeof gesture === "object" ? gesture.categoryName : undefined),
      score: clampedScore === 0 ? 0 : clampedScore,
      lm,
    };
  }

  function closeBitmap(bmp) {
    try {
      if (bmp && typeof bmp.close === "function") bmp.close();
    } catch {}
  }

  async function handle(d) {
    if (!d || typeof d !== "object" || Array.isArray(d)) return null;
    if (d.type === "init") {
      try {
        const base = normalizeBase(d.base);
        if (!base) return {type: "error", message: "Invalid model base URL"};
        installAuth(base, d.token);
        await loadVisionBundle(base);
        const vision = self.Vision;
        if (!vision || !vision.FilesetResolver || typeof vision.FilesetResolver.forVisionTasks !== "function") {
          throw new Error("MediaPipe Vision runtime is unavailable");
        }
        const {FilesetResolver, FaceLandmarker, GestureRecognizer} = vision;
        const fs = await FilesetResolver.forVisionTasks(base + "wasm");
        let used = "CPU";
        if (d.face) [face, used] = await make(FaceLandmarker, fs, delegate => ({baseOptions: {modelAssetPath: base + "face_landmarker.task", delegate}, runningMode: "VIDEO",
          numFaces: 1, outputFacialTransformationMatrixes: true, outputFaceBlendshapes: false}));
        if (d.hands) [hands, used] = await make(GestureRecognizer, fs, delegate => ({baseOptions: {modelAssetPath: base + "gesture_recognizer.task", delegate},
          runningMode: "VIDEO", numHands: 1}));
        return {type: "ready", delegate: used};
      } catch (x) { return {type: "error", message: safeMessage(x)}; }
    }
    if (d.type === "hands") {
      try {
        if (hands) {
          installAuth(normalizeBase(d.base) || "", d.token);
          return {type: "hands-ready"};
        }
        const base = normalizeBase(d.base);
        if (!base) return {type: "hands-error", message: d.base ? "Invalid model base URL" : "Missing model base URL"};
        installAuth(base, d.token);
        if (!hands) {
          handsP ||= (async () => {
            await loadVisionBundle(base);
            const vision = self.Vision;
            if (!vision || !vision.FilesetResolver || typeof vision.FilesetResolver.forVisionTasks !== "function") {
              throw new Error("MediaPipe Vision runtime is unavailable");
            }
            const {FilesetResolver, GestureRecognizer} = vision;
            const fs = await FilesetResolver.forVisionTasks(base + "wasm");
            [hands] = await make(GestureRecognizer, fs, delegate => ({baseOptions: {modelAssetPath: base + "gesture_recognizer.task", delegate},
              runningMode: "VIDEO", numHands: 1}));
          })().finally(() => { handsP = null; });
          await handsP;
        }
        return {type: "hands-ready"};
      } catch (x) { return {type: "hands-error", message: safeMessage(x)}; }
    }
    if (d.type === "frame") {
      const bmp = d.bmp;
      try {
        if (!bmp || typeof bmp !== "object") {
          return {type: "error", message: "Invalid frame bitmap"};
        }
        if (typeof d.t !== "number" || !Number.isFinite(d.t) || d.t < 0) {
          return {type: "error", message: "Invalid frame timestamp"};
        }
        const t = d.t === 0 ? 0 : d.t;
        const r = {type: "res", t}, t0 = nowMs();
        if (d.face && face) {
          if (typeof face.detectForVideo !== "function") throw new Error("Face tracker is unavailable");
          const out = face.detectForVideo(bmp, t);
          const f = out && out.facialTransformationMatrixes ? out.facialTransformationMatrixes[0] : null;
          r.m = f && f.data ? sanitizeMatrix(f.data) : null;
        }
        if (d.hands && hands) {
          if (typeof hands.recognizeForVideo !== "function") throw new Error("Hand tracker is unavailable");
          const g = hands.recognizeForVideo(bmp, t);
          const lm = g && g.landmarks ? g.landmarks[0] : null;
          const c = g && g.gestures && g.gestures[0] ? g.gestures[0][0] : null;
          r.hand = lm ? sanitizeHand(lm, c) : null;
        }
        const elapsed = nowMs() - t0;
        r.ms = Number.isFinite(elapsed) && elapsed >= 0 ? (elapsed === 0 ? 0 : elapsed) : 0;
        return r;
      } catch (x) {
        return {type: "error", message: safeMessage(x)};
      } finally {
        closeBitmap(bmp);
      }
    }
    return null;
  }

  if (typeof importScripts === "function" && typeof window === "undefined") {
    self.onmessage = async ev => {
      try {
        if (!ev || typeof ev !== "object") return;
        const r = await handle(ev.data);
        if (r) self.postMessage(r);
      } catch (x) {
        try { self.postMessage({type: "error", message: safeMessage(x)}); } catch {}
      }
    };
  } else {
    self.HeadTrack = handle;
  }
})();
