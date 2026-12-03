/* Cosmic Gas Studio: Transparent Local SSD Hugging Face Cache Proxy & Cookie-Free API Auth Hook */
(function () {
  if (typeof window === "undefined" || window.__CGS_HF_CACHE_HOOKED__) return;
  window.__CGS_HF_CACHE_HOOKED__ = true;

  var HF_PREFIX = "https://huggingface.co/datasets/tanmay-starslab/";
  var authToken = "";
  try {
    authToken = String(
      window.__CGS_PORTAL_TOKEN__ ||
        new URLSearchParams(window.location.search).get("token") ||
        ""
    ).trim();
    if (authToken) {
      window.__CGS_PORTAL_TOKEN__ = authToken;
      window.__CGS_API_AUTH_HOOKED__ = true;
    }
  } catch (_e) {
    authToken = "";
  }

  function isSameOriginApiUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    try {
      var resolved = new URL(rawUrl, window.location.href);
      return (
        (resolved.protocol === "http:" || resolved.protocol === "https:") &&
        resolved.origin === window.location.origin &&
        (resolved.pathname === "/api" || resolved.pathname.indexOf("/api/") === 0)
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
      window.location &&
      window.location.origin &&
      window.location.origin.indexOf("http") === 0
    ) {
      return window.location.origin + "/api/hf-cache?url=" + encodeURIComponent(rawUrl);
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

  if (typeof window.fetch === "function") {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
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
    (window.XMLHttpRequest && window.XMLHttpRequest.prototype
      ? window.XMLHttpRequest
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
