/* HaloSight: Transparent Local SSD Hugging Face Cache Proxy & Cookie-Free API Auth Hook */
(function () {
  var root =
    typeof window !== "undefined"
      ? window
      : typeof self !== "undefined"
        ? self
        : null;
  if (!root || root.__CGS_HF_CACHE_HOOKED__) return;
  root.__CGS_HF_CACHE_HOOKED__ = true;

  var HF_PREFIX = "https://huggingface.co/datasets/tanmay-starslab/";
  var PREFER_LOCAL_KEY = "cgs.offline.preferLocalPacks";
  var MAX_HF_CACHE_URL_LEN = 2048;
  var HTTP_ORIGIN_RE = /^https?:\/\/[^/?#\\\s]+$/i;
  function hasControlChar(str) {
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
  }
  var authToken = "";
  var urlToken = "";
  var hasPresetProp = typeof root.__CGS_PORTAL_TOKEN__ !== "undefined";
  var rawPreset = typeof root.__CGS_PORTAL_TOKEN__ === "string" ? root.__CGS_PORTAL_TOKEN__ : "";
  try {
    var searchStr = (root.location && typeof root.location.search === "string" && root.location.search) || "";
    if (searchStr && typeof URLSearchParams === "function") {
      var params = new URLSearchParams(searchStr);
      urlToken = params.get("token") || "";
    }
  } catch {
    urlToken = "";
  }
  var presetValid = Boolean(rawPreset && !hasControlChar(rawPreset) && rawPreset.trim());
  var urlValid = Boolean(urlToken && !hasControlChar(urlToken) && urlToken.trim());
  if (presetValid) {
    authToken = rawPreset.trim();
    root.__CGS_PORTAL_TOKEN__ = authToken;
    root.__CGS_API_AUTH_HOOKED__ = true;
  } else if (urlValid) {
    authToken = urlToken.trim();
    root.__CGS_PORTAL_TOKEN__ = authToken;
    root.__CGS_API_AUTH_HOOKED__ = true;
  } else {
    authToken = "";
    if (hasPresetProp) {
      root.__CGS_PORTAL_TOKEN__ = "";
    }
  }
  if (
    urlToken &&
    typeof window !== "undefined" &&
    window.history &&
    typeof window.history.replaceState === "function" &&
    window.location &&
    typeof window.location.href === "string" &&
    typeof URL === "function"
  ) {
    try {
      var cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("token");
      window.history.replaceState(
        window.history.state,
        "",
        cleanUrl.pathname + cleanUrl.search + cleanUrl.hash
      );
    } catch {
      // Preserve extracted authToken even if history.replaceState throws SecurityError/QuotaExceededError
    }
  }

  function preferLocalParam() {
    try {
      var store =
        typeof localStorage !== "undefined"
          ? localStorage
          : root.localStorage;
      if (store && typeof store.getItem === "function") {
        var raw = store.getItem(PREFER_LOCAL_KEY);
        if (typeof raw === "string" && raw !== "") {
          var norm = raw.trim().toLowerCase();
          if (norm === "false" || norm === "0" || norm === "off") return "0";
          if (norm === "true" || norm === "1" || norm === "on") return "1";
        }
      }
    } catch {
      // Fall back to offline-first default when storage is restricted (e.g., worker or private mode)
    }
    return "1";
  }

  function isReservedCacheSegment(seg) {
    return (
      seg.slice(-4) === ".tmp" ||
      seg.slice(-8) === ".cgs-tmp" ||
      seg.slice(-5) === ".part" ||
      seg.slice(-10) === ".part.meta" ||
      (seg.charAt(0) === "." && seg.slice(-14) === ".cgs-meta.json")
    );
  }

  function hasValidHttpOrigin() {
    var origin = root.location && root.location.origin;
    if (typeof origin !== "string" || !HTTP_ORIGIN_RE.test(origin)) return false;
    if (typeof URL === "function") {
      try {
        var parsed = new URL(origin);
        return (
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          parsed.origin === origin
        );
      } catch {
        return false;
      }
    }
    return true;
  }

  function isSameOriginApiUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string" || hasControlChar(rawUrl)) return false;
    try {
      var baseHref = (root.location && root.location.href) || "";
      var origin = (root.location && root.location.origin) || "";
      if (!baseHref || !origin) return false;
      var resolved = new URL(rawUrl, baseHref);
      return (
        (resolved.protocol === "http:" || resolved.protocol === "https:") &&
        resolved.origin === origin &&
        (resolved.pathname === "/api" ||
          resolved.pathname.indexOf("/api/") === 0 ||
          (resolved.pathname.indexOf("/portals/") === 0 &&
            resolved.pathname.indexOf("/vendor/mediapipe/") !== -1))
      );
    } catch {
      return false;
    }
  }

  function classifyHfUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string" || rawUrl.indexOf(HF_PREFIX) !== 0) {
      return { kind: "not-hf" };
    }
    if (hasControlChar(rawUrl)) {
      return { kind: "invalid", reason: "control characters are not permitted" };
    }
    if (rawUrl.length > MAX_HF_CACHE_URL_LEN) {
      return { kind: "invalid", reason: "exceeds maximum allowed length" };
    }
    var suffix = rawUrl.slice(HF_PREFIX.length);
    if (!suffix || suffix.charAt(suffix.length - 1) === "/") {
      return { kind: "invalid", reason: "directory or empty dataset path" };
    }
    if (/[?#%\\]/.test(suffix)) {
      return { kind: "invalid", reason: "disallowed query, fragment, encoding, or backslash" };
    }
    var segments = suffix.split("/");
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i];
      if (!seg || seg === "." || seg === "..") {
        return { kind: "invalid", reason: "invalid path segment" };
      }
      if (isReservedCacheSegment(seg)) {
        return { kind: "invalid", reason: "reserved cache metadata or temp filename" };
      }
    }
    if (typeof URL === "function") {
      try {
        if (new URL(rawUrl).href !== rawUrl) {
          return { kind: "invalid", reason: "non-canonical URL" };
        }
      } catch {
        return { kind: "invalid", reason: "malformed URL" };
      }
    }
    if (!hasValidHttpOrigin()) {
      return { kind: "unproxied" };
    }
    return {
      kind: "proxied",
      url:
        root.location.origin +
        "/api/hf-cache?url=" +
        encodeURIComponent(rawUrl) +
        "&prefer_local=" +
        preferLocalParam(),
    };
  }

  function withBearerIfApi(targetUrl, input, init) {
    if (!authToken || !isSameOriginApiUrl(targetUrl)) {
      return init;
    }
    var headers = new Headers(
      (init && init.headers) ||
        (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined)
    );
    if (!headers.has("Authorization")) {
      headers.set("Authorization", "Bearer " + authToken);
    }
    return init ? Object.assign({}, init, { headers: headers }) : { headers: headers };
  }

  function getTimeoutMs() {
    var ms = root.__CGS_HF_CACHE_TIMEOUT_MS__;
    return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0;
  }

  var bodyCleanupRegistry =
    typeof FinalizationRegistry === "function"
      ? new FinalizationRegistry(function (fn) {
          try {
            fn();
          } catch {
            // ignore cleanup errors during GC
          }
        })
      : null;

  function fetchWithOptionalTimeout(doFetch, input, init) {
    var timeoutMs = getTimeoutMs();
    if (!timeoutMs || typeof AbortController !== "function" || typeof setTimeout !== "function") {
      return doFetch(init);
    }
    var callerSignal =
      (init && init.signal) ||
      (typeof Request !== "undefined" && input instanceof Request ? input.signal : null) ||
      null;
    // Timeout bounds waiting for response headers (TTFB/connect) so large cube streams are not aborted
    // mid-download; callerSignal cancellation remains connected through response body consumption.
    var ac = new AbortController();
    var timedOut = false;
    var timer = null;
    var onCallerAbort = null;
    var detached = false;
    var clearTimer = function () {
      if (timer !== null) {
        if (typeof clearTimeout === "function") clearTimeout(timer);
        timer = null;
      }
    };
    var detachCallerSignal = function () {
      if (detached) return;
      detached = true;
      if (callerSignal && onCallerAbort && typeof callerSignal.removeEventListener === "function") {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
    };
    var requestSignal = ac.signal;
    var usedSignalAny = false;
    if (callerSignal) {
      if (typeof AbortSignal === "function" && typeof AbortSignal.any === "function") {
        try {
          requestSignal = AbortSignal.any([callerSignal, ac.signal]);
          usedSignalAny = true;
        } catch {
          requestSignal = ac.signal;
          usedSignalAny = false;
        }
      }
      if (!usedSignalAny) {
        if (callerSignal.aborted) {
          ac.abort(callerSignal.reason);
        } else if (typeof callerSignal.addEventListener === "function") {
          onCallerAbort = function () {
            clearTimer();
            detachCallerSignal();
            ac.abort(callerSignal.reason);
          };
          callerSignal.addEventListener("abort", onCallerAbort, { once: true });
        }
      }
    }
    if (!requestSignal.aborted) {
      timer = setTimeout(function () {
        timedOut = true;
        clearTimer();
        detachCallerSignal();
        ac.abort(new Error("HF cache proxy request timed out after " + timeoutMs + " ms"));
      }, timeoutMs);
    }
    var mergedInit = init ? Object.assign({}, init, { signal: requestSignal }) : { signal: requestSignal };
    var p;
    try {
      p = doFetch(mergedInit);
    } catch (syncErr) {
      clearTimer();
      detachCallerSignal();
      throw syncErr;
    }
    return Promise.resolve(p).then(
      function (res) {
        clearTimer();
        if (!usedSignalAny && callerSignal && onCallerAbort && !detached) {
          if (!res || !res.body) {
            detachCallerSignal();
          } else if (bodyCleanupRegistry && typeof res === "object") {
            try {
              var regTarget = typeof res.body === "object" && res.body !== null ? res.body : res;
              bodyCleanupRegistry.register(regTarget, detachCallerSignal);
            } catch {
              // ignore non-registerable response objects
            }
          }
        }
        return res;
      },
      function (err) {
        clearTimer();
        detachCallerSignal();
        if (timedOut) {
          var te = new Error("HF cache proxy request timed out after " + timeoutMs + " ms");
          te.name = "TimeoutError";
          throw te;
        }
        throw err;
      }
    );
  }

  function extractInputUrl(input) {
    try {
      return typeof input === "string"
        ? input
        : typeof URL !== "undefined" && input instanceof URL
          ? input.toString()
          : input && typeof input.url === "string"
            ? input.url
            : "";
    } catch {
      return "";
    }
  }

  if (typeof root.fetch === "function") {
    var origFetch = root.fetch.bind(root);
    root.fetch = function (input, init) {
      var url = extractInputUrl(input);
      var hfCheck = classifyHfUrl(url);
      if (hfCheck.kind === "invalid") {
        return Promise.reject(new TypeError("Invalid Hugging Face cache URL: " + hfCheck.reason));
      }
      try {
        if (hfCheck.kind === "proxied") {
          var proxied = hfCheck.url;
          var nextInit = withBearerIfApi(proxied, input, init);
          if (typeof input === "string" || (typeof URL !== "undefined" && input instanceof URL)) {
            return fetchWithOptionalTimeout(
              function (finalInit) {
                return origFetch(proxied, finalInit);
              },
              input,
              nextInit
            );
          }
          var nextReq = new Request(proxied, input);
          return fetchWithOptionalTimeout(
            function (finalInit) {
              return origFetch(nextReq, finalInit);
            },
            input,
            nextInit
          );
        }
        if (authToken && isSameOriginApiUrl(url)) {
          return origFetch(input, withBearerIfApi(url, input, init));
        }
      } catch {
        // Fall through to native fetch on any unexpected input
      }
      return origFetch(input, init);
    };
  }

  var XHR =
    (root.XMLHttpRequest && root.XMLHttpRequest.prototype
      ? root.XMLHttpRequest
      : typeof XMLHttpRequest !== "undefined"
        ? XMLHttpRequest
        : null);
  if (XHR && XHR.prototype && !XHR.prototype.__cgsHfCacheXhrHooked) {
    Object.defineProperty(XHR.prototype, "__cgsHfCacheXhrHooked", {
      value: true,
      configurable: true,
    });
    var origOpen = XHR.prototype.open;
    var origSend = XHR.prototype.send;
    var origSetHeader = XHR.prototype.setRequestHeader;
    var origAbort = typeof XHR.prototype.abort === "function" ? XHR.prototype.abort : null;
    var bindXhrCleanup = function (xhr) {
      if (xhr.__cgsHfCleanupBound || typeof xhr.addEventListener !== "function") return;
      xhr.__cgsHfCleanupBound = true;
      var clearState = function () {
        xhr.__cgsHfAuthApiUrl = false;
        xhr.__cgsHfHasAuthHeader = false;
      };
      xhr.addEventListener("abort", clearState);
      xhr.addEventListener("error", clearState);
      xhr.addEventListener("timeout", clearState);
      xhr.addEventListener("loadend", clearState);
    };
    XHR.prototype.open = function (method, url) {
      var rawUrl = "";
      try {
        rawUrl =
          typeof url === "string"
            ? url
            : typeof URL !== "undefined" && url instanceof URL
              ? url.toString()
              : url == null
                ? ""
                : String(url);
      } catch {
        rawUrl = "";
      }
      var hfCheck = classifyHfUrl(rawUrl);
      if (hfCheck.kind === "invalid") {
        this.__cgsHfAuthApiUrl = false;
        this.__cgsHfHasAuthHeader = false;
        throw new TypeError("Invalid Hugging Face cache URL: " + hfCheck.reason);
      }
      var proxied = hfCheck.kind === "proxied" ? hfCheck.url : null;
      var effectiveUrl = proxied || rawUrl;
      this.__cgsHfAuthApiUrl = Boolean(authToken && isSameOriginApiUrl(effectiveUrl));
      this.__cgsHfHasAuthHeader = false;
      bindXhrCleanup(this);
      try {
        if (proxied) {
          var args = Array.prototype.slice.call(arguments);
          args[1] = proxied;
          return origOpen.apply(this, args);
        }
        return origOpen.apply(this, arguments);
      } catch (openErr) {
        this.__cgsHfAuthApiUrl = false;
        this.__cgsHfHasAuthHeader = false;
        throw openErr;
      }
    };
    XHR.prototype.setRequestHeader = function (name, value) {
      if (typeof name === "string" && name.toLowerCase() === "authorization") {
        this.__cgsHfHasAuthHeader = true;
      }
      return origSetHeader.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      try {
        if (this.__cgsHfAuthApiUrl && !this.__cgsHasAuthHeader && !this.__cgsHfHasAuthHeader) {
          try {
            origSetHeader.call(this, "Authorization", "Bearer " + authToken);
            this.__cgsHfHasAuthHeader = true;
          } catch {}
        }
        return origSend.apply(this, arguments);
      } finally {
        this.__cgsHfAuthApiUrl = false;
        this.__cgsHfHasAuthHeader = false;
      }
    };
    if (origAbort) {
      XHR.prototype.abort = function () {
        this.__cgsHfAuthApiUrl = false;
        this.__cgsHfHasAuthHeader = false;
        return origAbort.apply(this, arguments);
      };
    }
  }
})();
