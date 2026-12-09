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
  var authToken = "";
  try {
    var searchStr = (root.location && root.location.search) || "";
    var params = new URLSearchParams(searchStr);
    var urlToken = params.get("token") || "";
    authToken = String(root.__CGS_PORTAL_TOKEN__ || urlToken || "").trim();
    if (authToken) {
      root.__CGS_PORTAL_TOKEN__ = authToken;
      root.__CGS_API_AUTH_HOOKED__ = true;
    }
    if (
      urlToken &&
      typeof window !== "undefined" &&
      window.history &&
      typeof window.history.replaceState === "function" &&
      window.location &&
      typeof window.location.href === "string"
    ) {
      var cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("token");
      window.history.replaceState(
        window.history.state,
        "",
        cleanUrl.pathname + cleanUrl.search + cleanUrl.hash
      );
    }
  } catch (_e) {
    authToken = "";
  }

  function preferLocalParam() {
    try {
      if (typeof localStorage !== "undefined") {
        var raw = localStorage.getItem(PREFER_LOCAL_KEY);
        if (raw !== null && raw !== "") {
          var norm = String(raw).trim().toLowerCase();
          if (norm === "false" || norm === "0" || norm === "off") return "0";
          if (norm === "true" || norm === "1" || norm === "on") return "1";
        }
      }
    } catch (_e) {
      // Fall back to offline-first default when storage is restricted (e.g., worker or private mode)
    }
    return "1";
  }

  function isSameOriginApiUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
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
    } catch (_e) {
      return false;
    }
  }

  function rewriteHfUrl(rawUrl) {
    if (
      rawUrl &&
      typeof rawUrl === "string" &&
      rawUrl.indexOf(HF_PREFIX) === 0 &&
      root.location &&
      root.location.origin &&
      root.location.origin.indexOf("http") === 0
    ) {
      return (
        root.location.origin +
        "/api/hf-cache?url=" +
        encodeURIComponent(rawUrl) +
        "&prefer_local=" +
        preferLocalParam()
      );
    }
    return null;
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

  if (typeof root.fetch === "function") {
    var origFetch = root.fetch.bind(root);
    root.fetch = function (input, init) {
      try {
        var url =
          typeof input === "string"
            ? input
            : typeof URL !== "undefined" && input instanceof URL
              ? input.toString()
              : (input && input.url) || "";
        var proxied = rewriteHfUrl(url);
        if (proxied) {
          var nextInit = withBearerIfApi(proxied, input, init);
          if (typeof input === "string" || (typeof URL !== "undefined" && input instanceof URL)) {
            return origFetch(proxied, nextInit);
          }
          var nextReq = new Request(proxied, input);
          return origFetch(nextReq, nextInit);
        }
        if (authToken && isSameOriginApiUrl(url)) {
          return origFetch(input, withBearerIfApi(url, input, init));
        }
      } catch (_err) {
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
    XHR.prototype.open = function (method, url) {
      var rawUrl = typeof url === "string" ? url : typeof URL !== "undefined" && url instanceof URL ? url.toString() : String(url || "");
      var proxied = rewriteHfUrl(rawUrl);
      var effectiveUrl = proxied || rawUrl;
      this.__cgsHfAuthApiUrl = Boolean(authToken && isSameOriginApiUrl(effectiveUrl));
      this.__cgsHfHasAuthHeader = false;
      if (proxied) {
        var args = Array.prototype.slice.call(arguments);
        args[1] = proxied;
        return origOpen.apply(this, args);
      }
      return origOpen.apply(this, arguments);
    };
    XHR.prototype.setRequestHeader = function (name, value) {
      if (typeof name === "string" && name.toLowerCase() === "authorization") {
        this.__cgsHfHasAuthHeader = true;
      }
      return origSetHeader.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      if (this.__cgsHfAuthApiUrl && !this.__cgsHasAuthHeader && !this.__cgsHfHasAuthHeader) {
        try {
          origSetHeader.call(this, "Authorization", "Bearer " + authToken);
          this.__cgsHfHasAuthHeader = true;
        } catch (_e) {}
      }
      return origSend.apply(this, arguments);
    };
  }
})();
