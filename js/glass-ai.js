/* v1.18.50 - AI Glass (look only, no data logic). Pairs with css/glass-ai.css. Loaded after glass.js.
   Living backdrop, light running on the edges, dock effect on the rail, card tilt, click glow, sweep when a page opens. */
(function () {
  "use strict";
  var root = document.documentElement;
  if (window.__aig) return; window.__aig = true;
  root.classList.add("gl-ai");
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  function calm() { return reduce; }
  function el(cls, html) { var d = document.createElement("div"); d.className = cls; d.setAttribute("aria-hidden", "true"); if (html) d.innerHTML = html; return d; }

  function dress() {
    if (!document.querySelector(".aig-bg")) document.body.insertBefore(el("aig-bg", "<i></i><i></i><i></i><i></i>"), document.body.firstChild);
    [".sidebar", ".topbar"].forEach(function (s) {
      var n = document.querySelector(s);
      if (n && !n.querySelector(":scope > .aig-ring")) n.appendChild(el("aig-ring", "<i></i>"));
    });
    dock();
  }

  // ---- rail: icons near the mouse grow, like a dock
  function dock() {
    var nav = document.querySelector(".sidebar-nav"); if (!nav || nav.__aig) return; nav.__aig = true;
    var raf = 0, y = 0;
    function bottom() { return root.classList.contains("gl-dock"); }
    function items() { return Array.prototype.filter.call(nav.querySelectorAll(".nav-item"), function (a) { return a.offsetParent && !a.closest(".nav-submenu"); }); }
    function paint() {
      raf = 0;
      var list = items().map(function (a) { var r = a.getBoundingClientRect(); return [a, bottom() ? r.left + r.width / 2 : r.top + r.height / 2]; });
      list.forEach(function (p) {
        var d = (p[1] - y) / 58, s = 1 + (bottom() ? 0.30 : 0.24) * Math.exp(-d * d);
        // v1.18.55: the open section keeps its size. Its dark circle is a separate element placed with transform: translate(),
        // and scaling that element also stretched the distance, so the circle slid down onto the next icon.
        p[0].style.scale = p[0].classList.contains("gl-on") ? "" : s.toFixed(3);
      });
    }
    nav.addEventListener("pointermove", function (e) { if (calm() || innerWidth <= 860) return; y = bottom() ? e.clientX : e.clientY; if (!raf) raf = requestAnimationFrame(paint); });
    nav.addEventListener("pointerleave", function () {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      items().forEach(function (a) { a.style.scale = ""; });
    });
    nav.addEventListener("click", function () { setTimeout(function () { items().forEach(function (a) { if (a.classList.contains("gl-on")) a.style.scale = ""; }); }, 60); });
  }

  // ---- KPI cards lean towards the mouse (small cards only; big panels and tables stay still)
  var TILT = ".metric-card, .cx-kpi, .cx-mini, .cx-cat", cur = null, traf = 0, px = 0, py = 0;
  function untilt() { if (cur) { cur.style.transform = ""; cur = null; } }
  document.addEventListener("pointermove", function (e) {
    if (calm() || e.pointerType === "touch") return;
    var c = e.target.closest ? e.target.closest(TILT) : null;
    if (c && (c.offsetWidth > 460 || c.offsetHeight > 260 || c.querySelector("canvas, table, input, select"))) c = null;
    if (c !== cur) { untilt(); cur = c; }
    if (!c) return; px = e.clientX; py = e.clientY;
    if (!traf) traf = requestAnimationFrame(function () {
      traf = 0; if (!cur) return; var r = cur.getBoundingClientRect();
      var x = (px - r.left) / r.width - 0.5, y = (py - r.top) / r.height - 0.5;
      cur.style.transform = "perspective(700px) rotateX(" + (-y * 5).toFixed(2) + "deg) rotateY(" + (x * 6).toFixed(2) + "deg)";
    });
  }, { passive: true });
  document.addEventListener("pointerleave", untilt);

  // ---- click glow + sweep on page change
  function scan() {
    var c = document.querySelector(".content"); if (!c || calm()) return;
    var r = c.getBoundingClientRect(), s = el("aig-scan", "<i></i>"), top = Math.max(0, r.top);
    s.style.cssText = "left:" + r.left + "px;top:" + top + "px;width:" + r.width + "px;height:" + (innerHeight - top) + "px";
    document.body.appendChild(s);
    s.firstChild.animate([{ transform: "translateX(-100%)" }, { transform: "translateX(300%)" }], { duration: 950, easing: "cubic-bezier(.3,.1,.2,1)", fill: "both" }).onfinish = function () { s.remove(); };
  }
  document.addEventListener("click", function (e) {
    var t = e.target.closest && e.target.closest("button, .btn, .nav-item, .tw-tab, .tw-ut"); if (!t || calm()) return;
    if (e.clientX || e.clientY) {
      var d = el("aig-tap"); d.style.left = e.clientX + "px"; d.style.top = e.clientY + "px"; document.body.appendChild(d);
      d.animate([{ transform: "scale(.2)", opacity: 1 }, { transform: "scale(1.5)", opacity: 0 }], { duration: 520, easing: "ease-out", fill: "both" }).onfinish = function () { d.remove(); };
    }
    if (t.matches(".nav-item:not(.ai-rail), .tw-tab, .gl-fly button")) setTimeout(scan, 120);
  }, true);

  // ---- safety: if this device cannot keep up, the background and the edges stop moving (the look stays)
  setTimeout(function () {
    if (reduce) return; var f = [], last = 0;
    requestAnimationFrame(function step(t) {
      if (last && t - last < 400 && !document.hidden) f.push(t - last);
      last = t;
      if (f.length < 90) return requestAnimationFrame(step);
      f.sort(function (x, y) { return x - y; });
      if (f[45] > 34) root.classList.add("aig-slow");
    });
  }, 9000);

  document.addEventListener("visibilitychange", function () { root.classList.toggle("aig-off", document.hidden); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", dress); else dress();
  setTimeout(dress, 1500);
})();
