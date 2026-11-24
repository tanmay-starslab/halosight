/* Cosmic Gas Studio: Transparent Local SSD Hugging Face Cache Proxy Hook */
(function () {
  if (typeof window === "undefined" || window.__CGS_HF_CACHE_HOOKED__) return;
  window.__CGS_HF_CACHE_HOOKED__ = true;

  var HF_PREFIX = "https://huggingface.co/datasets/tanmay-starslab/";
  var origFetch = window.fetch.bind(window);

  window.fetch = function (input, init) {
    try {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      if (url.indexOf(HF_PREFIX) === 0 && window.location.origin && window.location.origin.indexOf("http") === 0) {
        var proxied = window.location.origin + "/api/hf-cache?url=" + encodeURIComponent(url);
        if (typeof input === "string") {
          return origFetch(proxied, init);
        }
        var nextReq = new Request(proxied, input);
        return origFetch(nextReq, init);
      }
    } catch (_err) {
      // Fall through to native fetch on any unexpected input
    }
    return origFetch(input, init);
  };
})();
