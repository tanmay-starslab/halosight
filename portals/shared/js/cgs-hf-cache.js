/* Cosmic Gas Studio: Transparent Local SSD Hugging Face Cache Proxy & Cookie-Free API Auth Hook */
(function () {
  if (typeof window === "undefined" || window.__CGS_HF_CACHE_HOOKED__) return;
  window.__CGS_HF_CACHE_HOOKED__ = true;

  var HF_PREFIX = "https://huggingface.co/datasets/tanmay-starslab/";
  var origFetch = window.fetch.bind(window);
  var authToken = "";
  try {
    authToken = (new URLSearchParams(window.location.search).get("token") || "").trim();
  } catch (_e) {
    authToken = "";
  }

  function isSameOriginApiUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    try {
      var resolved = new URL(rawUrl, window.location.href);
      return (
        resolved.origin === window.location.origin &&
        (resolved.pathname === "/api" || resolved.pathname.indexOf("/api/") === 0)
      );
    } catch (_e) {
      return false;
    }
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

  window.fetch = function (input, init) {
    try {
      var url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : (input && input.url) || "";
      if (url.indexOf(HF_PREFIX) === 0 && window.location.origin && window.location.origin.indexOf("http") === 0) {
        var proxied = window.location.origin + "/api/hf-cache?url=" + encodeURIComponent(url);
        var nextInit = withBearerIfApi(proxied, input, init);
        if (typeof input === "string" || input instanceof URL) {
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
})();
