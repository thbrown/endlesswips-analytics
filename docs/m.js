// Sends page views and actions to the collect function. Add it to a site with:
//   <script async src=".../m.js" data-site="the-name-in-sites.json" data-mode="EU_REDUCED"></script>
//
// data-mode is one of:
//   FULL         recognize returning visitors and follow visits, for everyone
//   EU_REDUCED   the same, except for people in Europe, who get reduced mode
//   ALL_REDUCED  reduced mode for everyone (also used if data-mode is missing or misspelled)
// Reduced mode stores nothing in the browser and sends no visitor or visit ID.
//
// Add data-no-clicks where buttons are pressed constantly, as in a game: only buttons with data-m are recorded then.
//
// Record your own actions with: metrics("Export video", "mp4")
// Visitors can opt out with any <button data-metrics-toggle></button>. Opening a page with #metrics-off does the same.
(function () {
  var ENDPOINT = "https://site-metrics-collect-b2yc5zhtxa-uc.a.run.app";
  var VISIT_GAP_MS = 30 * 60 * 1000;
  var MAX_ERRORS = 5;

  // Scripts added by a framework have no currentScript
  var tag = document.currentScript || document.querySelector("script[data-site]");
  var site = tag && tag.getAttribute("data-site");
  var noClicks = tag && tag.hasAttribute("data-no-clicks");
  var testing = tag && tag.hasAttribute("data-local");
  var queued = (window.metrics && window.metrics.q) || [];
  window.metrics = function () {};
  if (!site || window.__metricsLoaded) return;
  window.__metricsLoaded = true;
  if (!testing && (/^(localhost|127\.|192\.168\.|10\.|\[|$)/.test(location.hostname) || navigator.webdriver)) return;

  // Browsers can refuse storage, so every access is guarded
  function load(store, key) {
    try { return window[store].getItem(key); } catch (e) { return null; }
  }
  function save(store, key, value) {
    try { window[store].setItem(key, value); } catch (e) {}
  }
  function newId() {
    var a = crypto.getRandomValues(new Uint8Array(9));
    return Array.prototype.map.call(a, function (b) { return b.toString(36).padStart(2, "0"); }).join("");
  }

  // --- Opting out. The choice itself is the only thing ever stored in reduced mode. ---
  function isOut() { return Boolean(load("localStorage", "metrics-off")); }
  function setOut(out) {
    try {
      if (!out) return localStorage.removeItem("metrics-off");
      Object.keys(localStorage).filter(function (k) { return k.indexOf("metrics-") === 0; }).forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) {}
    save("localStorage", "metrics-off", "1");
  }
  if (location.hash === "#metrics-off") setOut(true);
  if (location.hash === "#metrics-on") setOut(false);
  function label(button) { button.textContent = isOut() ? "Turn metrics back on" : "Turn metrics off for me"; }
  function setUpToggles() {
    document.querySelectorAll("[data-metrics-toggle]").forEach(function (button) {
      label(button);
      button.addEventListener("click", function () {
        setOut(!isOut());
        label(button);
        stopped = isOut();
      });
    });
  }
  var stopped = isOut();
  if (document.readyState !== "loading") setUpToggles();
  else document.addEventListener("DOMContentLoaded", setUpToggles);
  if (stopped) return;

  // --- Mode ---
  // The time zone is a guess made here so that nothing needs to be stored or asked first. The collect
  // function checks the visitor's country too, and drops the IDs if this guess was wrong.
  function maybeInEurope() {
    var zone = "";
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) {}
    return !zone || /^(Europe\/|Atlantic\/(Canary|Madeira|Azores|Reykjavik|Faroe|Faeroe)|Arctic\/|Africa\/Ceuta|Asia\/(Nicosia|Famagusta)|Indian\/(Reunion|Mayotte)|America\/(Martinique|Guadeloupe|Cayenne|Marigot)|(Etc\/)?(UTC|GMT)|CET|MET|EET|WET|GB|Eire|Poland|Portugal|Iceland)/.test(zone);
  }
  var mode = tag.getAttribute("data-mode");
  var askedNotTo = navigator.globalPrivacyControl || navigator.doNotTrack === "1";
  var reduced = Boolean(askedNotTo || !(mode === "FULL" || (mode === "EU_REDUCED" && !maybeInEurope())));

  var visitor = reduced ? "" : load("localStorage", "metrics-visitor");
  var isNew = !visitor;
  if (isNew && !reduced) save("localStorage", "metrics-visitor", (visitor = newId()));

  // Where this page load came from. Read now, because in-app navigation can change the URL.
  var query = new URLSearchParams(location.search);
  var fromSameSite = document.referrer.split("/")[2] === location.host;
  var origin = {
    ref: fromSameSite ? "" : document.referrer,
    utm: { source: query.get("utm_source") || query.get("ref") || query.get("source") || "", medium: query.get("utm_medium") || "", campaign: query.get("utm_campaign") || "" },
  };

  // Named per site because every app on thbrown.github.io shares one storage area
  var VISIT_KEY = "metrics-visit-" + site;
  var visit;
  function currentVisit() {
    if (reduced) return origin;
    var now = Date.now();
    if (!visit) {
      try { visit = JSON.parse(load("localStorage", VISIT_KEY)); } catch (e) {}
    }
    if (!visit || !visit.id || now - visit.last > VISIT_GAP_MS) {
      visit = { id: newId(), ref: origin.ref, utm: origin.utm, n: isNew ? 1 : 0 };
      isNew = false;
    }
    visit.last = now;
    save("localStorage", VISIT_KEY, JSON.stringify(visit));
    return visit;
  }

  var queue = [];
  var timer;
  var sentOnce = false;

  function add(event) {
    if (stopped) return;
    event.at = Date.now();
    queue.push(event);
    if (queue.length >= 50) flush();
    else if (!timer) timer = setTimeout(flush, sentOnce ? 20000 : 3000);
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (stopped) queue = [];
    if (!queue.length) return;
    sentOnce = true;
    var now = Date.now();
    var v = currentVisit();
    var body = JSON.stringify({
      s: site, m: mode, v: visitor, n: v.n, sid: v.id, r: v.ref, u: v.utm,
      l: navigator.language, w: screen.width, tp: navigator.maxTouchPoints || 0, em: window.top !== window ? 1 : 0,
      e: queue.map(function (e) {
        var copy = Object.assign({ a: now - e.at }, e);
        delete copy.at;
        return copy;
      }),
    });
    queue = [];
    // Sent as text so the browser needs no extra permission request first
    if (!navigator.sendBeacon || !navigator.sendBeacon(ENDPOINT, body)) {
      fetch(ENDPOINT, { method: "POST", body: body, mode: "no-cors", keepalive: true }).catch(function () {});
    }
  }

  // --- Pages: views, visible time and scroll depth ---
  var page;
  function visible() { return document.visibilityState === "visible"; }

  function startPage(loadMs, arrived) {
    page = { id: newId(), path: location.pathname, ms: 0, since: visible() ? Date.now() : 0, scroll: 0, sent: -1 };
    add({ t: "view", id: page.id, p: page.path, load: loadMs || 0, n: arrived ? 1 : 0 });
    measureScroll();
  }
  function pausePage() {
    if (page.since) page.ms += Date.now() - page.since;
    page.since = 0;
    if (page.ms !== page.sent) add({ t: "leave", id: page.id, p: page.path, ms: page.ms, sc: page.scroll });
    page.sent = page.ms;
  }
  function measureScroll() {
    var d = document.documentElement;
    if (page && d.scrollHeight) page.scroll = Math.max(page.scroll, Math.min(100, Math.round((100 * (window.scrollY + window.innerHeight)) / d.scrollHeight)));
  }
  function pathChanged() {
    if (!page || location.pathname === page.path) return;
    pausePage();
    startPage();
  }

  addEventListener("scroll", measureScroll, { passive: true });
  document.addEventListener("visibilitychange", function () {
    if (!page) return;
    if (visible()) page.since = Date.now();
    else {
      pausePage();
      flush();
    }
  });
  addEventListener("pagehide", function () {
    if (!page) return;
    pausePage();
    flush();
  });
  addEventListener("pageshow", function (e) {
    if (e.persisted) startPage(); // came back with the back button
  });
  ["pushState", "replaceState"].forEach(function (name) {
    var original = history[name];
    history[name] = function () {
      var result = original.apply(this, arguments);
      pathChanged();
      return result;
    };
  });
  addEventListener("popstate", pathChanged);

  // --- Actions ---
  function record(name, detail) {
    if (page) add({ t: "event", id: page.id, p: page.path, n: String(name), d: detail == null ? "" : String(detail).slice(0, 300) });
  }

  document.addEventListener("click", function (e) {
    var el = e.target.closest && e.target.closest("[data-m], a[href], button, summary, [role=button], input[type=button], input[type=submit]");
    if (!el) return;
    var label = (el.getAttribute("data-m") || el.getAttribute("aria-label") || el.innerText || el.value || el.title || el.id || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (el.tagName === "A" && !el.hasAttribute("data-m")) {
      if (el.hasAttribute("download")) record("download", el.getAttribute("download") || label);
      else if (/^https?:$/.test(el.protocol) && el.host !== location.host) record("outbound link", el.host + el.pathname);
      return; // links within the site show up as page views
    }
    if (noClicks && !el.hasAttribute("data-m")) return;
    record("click", label);
  }, true);

  var errors = 0;
  function recordError(message) {
    message = String(message || "");
    if (!message || /^Script error|ResizeObserver loop/.test(message) || errors++ >= MAX_ERRORS) return;
    record("error", message.slice(0, 200));
  }
  addEventListener("error", function (e) { if (e.message) recordError(e.message); });
  addEventListener("unhandledrejection", function (e) { recordError(e.reason && (e.reason.message || e.reason)); });

  window.metrics = record;

  function begin() {
    var nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
    var loaded = nav && (nav.domContentLoadedEventEnd || nav.domInteractive);
    // "Arrived" means coming from somewhere else, not from another page here or by reloading
    var arrived = !fromSameSite && (!nav || nav.type === "navigate" || nav.type === "prerender");
    startPage(loaded ? loaded - (nav.activationStart || 0) : 0, arrived);
    for (var i = 0; i < queued.length; i++) record(queued[i][0], queued[i][1]);
  }
  function whenReady() {
    if (document.readyState !== "loading") begin();
    else document.addEventListener("DOMContentLoaded", function () { setTimeout(begin); }, { once: true });
  }
  if (document.prerendering) document.addEventListener("prerenderingchange", whenReady, { once: true });
  else whenReady();
})();
