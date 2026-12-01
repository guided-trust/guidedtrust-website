/* Guided Trust tracking — paste your IDs between the quotes, save, redeploy.
   Leave blank to keep tracking off. */
var GA_ID = "";        // Google Analytics 4, looks like "G-XXXXXXXXXX"
var META_PIXEL_ID = "1015465361636848"; // Meta (Facebook) Pixel, a 15-16 digit number

(function () {
  /* Any thank-you page (/thanks, /trust-thanks) counts as a lead. */
  var isThanks = /thanks/.test(location.pathname);

  if (GA_ID) {
    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + GA_ID;
    document.head.appendChild(s);
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { dataLayer.push(arguments); };
    gtag("js", new Date());
    gtag("config", GA_ID);
    if (isThanks) gtag("event", "generate_lead");
  }

  if (META_PIXEL_ID) {
    !function (f, b, e, v, n, t, s) {
      if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
      if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = "2.0"; n.queue = [];
      t = b.createElement(e); t.async = !0; t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
    }(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");
    fbq("init", META_PIXEL_ID);
    fbq("track", "PageView");
    if (isThanks) fbq("track", "Lead");
  }

  /* Carry the traffic source (e.g. the gun-show QR code, or which Meta ad)
     into the lead form. utm_content holds the ad name for Meta ads. */
  try {
    var p = new URLSearchParams(location.search);
    var src = [p.get("utm_source"), p.get("utm_medium"), p.get("utm_campaign"), p.get("utm_content")].filter(Boolean).join(" / ");
    if (src) sessionStorage.setItem("gt_source", src);
    var saved = sessionStorage.getItem("gt_source");
    if (saved) {
      document.querySelectorAll('input[name="source"]').forEach(function (el) { el.value = saved; });
    }
  } catch (e) {}
})();
