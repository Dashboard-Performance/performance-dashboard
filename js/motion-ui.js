/* v1.18.53 - Motion UI (look only, no data logic). Pairs with the "motion" part of css/glass-ai.css. Loaded after glass-ai.js.
   1) Charts: columns grow one after the other when a page opens, black rounded tooltip, the hovered column stays clear and the rest fades.
   2) Quick search: Ctrl+K (or the box in the top bar) opens any page the person is allowed to see.
   3) Progress bars fill when a page opens. */
(function () {
  "use strict";
  if (window.__motionUi) return; window.__motionUi = true;
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  function light() { return document.documentElement.getAttribute("data-theme") === "light"; }

  // ---------------------------------------------------------------- 1) charts
  var seen = {};          // canvas id -> already animated since the page was opened (an automatic refresh does not replay it)
  function isColumns(ch) {
    return (ch.config.options || {}).indexAxis !== "y" && (ch.data.datasets || []).some(function (d) { return (d.type || ch.config.type) === "bar"; });
  }
  function hovered(ch) {
    var a = ch.tooltip && ch.tooltip.opacity !== 0 && ch.getActiveElements ? ch.getActiveElements() : [];
    if (!a.length || !isColumns(ch)) return null;
    var i = a[0].index, x0 = Infinity, x1 = -Infinity;
    ch.getSortedVisibleDatasetMetas().forEach(function (m) {
      var e = m.type === "bar" && m.data[i]; if (!e || !isFinite(e.x)) return;
      var w = e.width || 10; x0 = Math.min(x0, e.x - w / 2); x1 = Math.max(x1, e.x + w / 2);
    });
    if (x0 === Infinity) return null;
    var pad = Math.min(8, (x1 - x0) * 0.22);
    return [Math.max(ch.chartArea.left, x0 - pad), Math.min(ch.chartArea.right, x1 + pad)];
  }
  var plugin = {
    id: "motionUi",
    beforeInit: function (ch) {
      var o = ch.config.options = ch.config.options || {}, id = ch.canvas && ch.canvas.id;
      var p = o.plugins = o.plugins || {};
      if (p.tooltip !== false) {
        var t = p.tooltip = p.tooltip || {};
        t.backgroundColor = "#0b1116"; t.titleColor = "#b4c0ca"; if (!t.bodyColor || typeof t.bodyColor === "string") t.bodyColor = "#ffffff";
        t.borderColor = "rgba(255,255,255,.16)"; t.borderWidth = 1; t.cornerRadius = 12; t.padding = 12; t.caretSize = 0; t.caretPadding = 12; t.boxPadding = 5;
      }
      if (reduce || o.animation === false || (id && seen[id])) return;
      if (id) seen[id] = 1;
      o.animation = { duration: 750, easing: "easeOutQuart", delay: function (c) {
        if (ch.$mDone || c.type !== "data" || c.mode !== "default") return 0;
        var n = Math.max(1, (ch.data.labels || []).length || 20);
        return c.dataIndex * Math.min(38, 620 / n) + c.datasetIndex * 80;
      }, onComplete: (function (prev) { return function () { ch.$mDone = true; if (typeof prev === "function") prev.apply(this, arguments); }; })(o.animation && o.animation.onComplete) };
    },
    beforeDatasetsDraw: function (ch) {
      var b = hovered(ch); if (!b) return; var c = ch.ctx, a = ch.chartArea;
      c.save(); c.fillStyle = light() ? "rgba(17,33,45,.08)" : "rgba(255,255,255,.08)"; c.beginPath();
      if (c.roundRect) c.roundRect(b[0], a.top, b[1] - b[0], a.bottom - a.top, [10, 10, 0, 0]); else c.rect(b[0], a.top, b[1] - b[0], a.bottom - a.top);
      c.fill(); c.restore();
    },
    afterDatasetsDraw: function (ch) {
      var b = hovered(ch); if (!b) return; var c = ch.ctx, a = ch.chartArea;
      c.save(); c.fillStyle = light() ? "rgba(220,225,224,.50)" : "rgba(18,26,38,.50)";
      c.fillRect(a.left, a.top, b[0] - a.left, a.bottom - a.top); c.fillRect(b[1], a.top, a.right - b[1], a.bottom - a.top); c.restore();
    }
  };
  (function reg(i) {
    if (window.Chart && Chart.register) { try { Chart.register(plugin); } catch (e) {} return; }
    if (i < 160) setTimeout(function () { reg(i + 1); }, 100);
  })(0);

  // ---------------------------------------------------------------- 3) page opened: replay charts, fill the bars
  var filled = new WeakSet();
  function fillBars(sec) {
    if (reduce || !sec) return; var n = 0;
    Array.prototype.forEach.call(sec.querySelectorAll('[style*="width"]'), function (e) {
      if (n > 60 || filled.has(e) || !/%\s*$/.test(e.style.width) || e.childElementCount) return;
      var h = e.offsetHeight; if (h < 3 || h > 14 || !e.offsetParent) return;
      filled.add(e); e.style.transformOrigin = "left center";
      e.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 750, delay: Math.min(500, n++ * 45), easing: "cubic-bezier(.22,1,.36,1)", fill: "backwards" });
    });
  }
  function opened(sec) {
    seen = {}; filled = new WeakSet();
    setTimeout(function () {
      if (window.Chart && Chart.getChart && !reduce) Array.prototype.forEach.call(sec.querySelectorAll("canvas"), function (cv) {
        var ch = Chart.getChart(cv), o = ch && ch.config.options; if (!ch || !cv.offsetWidth || !o || o.animation === false) return;
        if (cv.id) seen[cv.id] = 1; ch.$mDone = false; try { ch.reset(); ch.update(); } catch (e) {}
      });
      fillBars(sec);
    }, 90);
    setTimeout(function () { fillBars(sec); }, 1100);
  }
  function current() { return Array.prototype.filter.call(document.querySelectorAll(".view-section"), function (s) { return s.offsetParent && !s.classList.contains("hidden"); })[0]; }
  var last = null, tick = 0;
  function check() { tick = 0; var s = current(); if (s && s !== last) { last = s; opened(s); } }
  function watch() {
    var mo = new MutationObserver(function () { if (!tick) tick = requestAnimationFrame(check); });
    Array.prototype.forEach.call(document.querySelectorAll(".view-section"), function (s) { mo.observe(s, { attributes: true, attributeFilter: ["class", "style"] }); });
    check();
  }

  // ---------------------------------------------------------------- 4) the main bar: on the left, or at the bottom like a phone dock (remembered on this browser)
  var KEY = "glDock", root = document.documentElement;
  var IC_LEFT = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3.5"/><rect x="5.8" y="7" width="3" height="10" rx="1.5" fill="currentColor" stroke="none"/></svg>';
  var IC_BOTTOM = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3.5"/><rect x="7" y="14.2" width="10" height="3" rx="1.5" fill="currentColor" stroke="none"/></svg>';
  function isDock() { return root.classList.contains("gl-dock"); }
  function dockLabel() { return isDock() ? "Move the bar to the left" : "Move the bar to the bottom"; }
  function paintDockBtn() { var b = document.getElementById("glDockBtn"); if (b) { b.innerHTML = isDock() ? IC_LEFT : IC_BOTTOM; b.title = dockLabel(); b.setAttribute("aria-label", dockLabel()); } }
  function setDock(v) {
    var sb = document.querySelector(".sidebar"), slide = function (inn) {
      if (!sb || reduce) return Promise.resolve();
      var off = isDock() ? "translateY(120%)" : "translateX(-130%)", k = [{ transform: off, opacity: 0 }, { transform: "none", opacity: 1 }];
      return sb.animate(inn ? k : k.reverse(), { duration: inn ? 460 : 180, easing: inn ? "cubic-bezier(.2,1.1,.3,1)" : "ease-in" }).finished.catch(function () {});
    };
    slide(false).then(function () {
      root.classList.toggle("gl-dock", v); try { localStorage.setItem(KEY, v ? "1" : "0"); } catch (e) {}
      paintDockBtn(); window.dispatchEvent(new Event("resize")); slide(true);
      setTimeout(function () { window.dispatchEvent(new Event("resize")); }, 80);
    });
  }
  function dockButton() {
    var a = document.querySelector(".topbar-actions"); if (!a || document.getElementById("glDockBtn")) return;
    var b = document.createElement("button"); b.id = "glDockBtn"; b.type = "button"; b.className = "btn btn-outline tw-iconbtn"; b.addEventListener("click", function () { setDock(!isDock()); });
    a.insertBefore(b, document.getElementById("twThemeBtn") || document.getElementById("refreshBtn")); paintDockBtn();
  }

  // ---------------------------------------------------------------- 2) quick search
  var box = null, input, list, rows = [], at = 0;
  var ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>';
  function build() {
    box = document.createElement("div"); box.className = "mk-scrim";
    box.innerHTML = '<div class="mk-box" role="dialog" aria-modal="true" aria-label="Search pages"><div class="mk-in">' + ICON + '<input type="text" placeholder="Search pages…" autocomplete="off" spellcheck="false" aria-label="Search pages"><kbd>Esc</kbd></div><div class="mk-list" role="listbox"></div><div class="mk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> Move</span><span><kbd>Enter</kbd> Open</span><span class="mk-n"></span></div></div>';
    document.body.appendChild(box); input = box.querySelector("input"); list = box.querySelector(".mk-list");
    box.addEventListener("mousedown", function (e) { if (e.target === box) close(); });
    input.addEventListener("input", function () { at = 0; draw(); });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (rows.length) { at = (at + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length; mark(); } }
      else if (e.key === "Enter") { e.preventDefault(); pick(at); }
      else if (e.key === "Escape") { e.stopPropagation(); close(); }
      else if (e.key === "Tab") e.preventDefault();
    });
    list.addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) pick(+b.dataset.i); });
    list.addEventListener("mousemove", function (e) { var b = e.target.closest("button"); if (b && +b.dataset.i !== at) { at = +b.dataset.i; mark(); } });
  }
  function mark() { Array.prototype.forEach.call(list.querySelectorAll("button"), function (b) { var on = +b.dataset.i === at; b.classList.toggle("on", on); if (on) b.scrollIntoView({ block: "nearest" }); }); }
  function draw(first) {
    var q = input.value.trim().toLowerCase(), g = "", shown = "";
    rows = ((window.GlNav && GlNav.list()) || []).concat(innerWidth > 860 ? [{ group: "View", label: dockLabel(), go: function () { setDock(!isDock()); } }] : []).filter(function (r) { return !q || q.split(/\s+/).every(function (w) { return (r.label + " " + r.group).toLowerCase().indexOf(w) >= 0; }); });
    list.textContent = "";
    rows.forEach(function (r, i) {
      if (r.group !== g) { g = r.group; if (r.label === r.group) g = ""; }
      if (g && g !== shown) { shown = g; var h = document.createElement("h5"); h.textContent = g; list.appendChild(h); }
      var b = document.createElement("button"); b.type = "button"; b.dataset.i = i; b.setAttribute("role", "option"); b.textContent = r.label; list.appendChild(b);
      if (!reduce && i < 14) b.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 260, delay: (first ? 90 : 0) + i * 22, easing: "cubic-bezier(.22,1,.36,1)", fill: "backwards" });
    });
    if (!rows.length) { var p = document.createElement("p"); p.textContent = "No page matches this search"; list.appendChild(p); }
    box.querySelector(".mk-n").textContent = rows.length + (rows.length === 1 ? " result" : " results"); mark();
  }
  function open() { if (document.getElementById("authOverlay") || !window.GlNav) return; if (!box) build(); input.value = ""; at = 0; box.classList.add("show"); draw(true); setTimeout(function () { input.focus(); }, 30); }
  function close() { if (box) { box.classList.remove("show"); input.blur(); } }
  function pick(i) { var r = rows[i]; if (!r) return; close(); r.go(); }
  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "k" || e.key === "K")) { e.preventDefault(); if (box && box.classList.contains("show")) close(); else open(); }
  });
  function button() {
    var a = document.querySelector(".topbar-actions"); if (!a || a.querySelector(".mk-open")) return;
    var b = document.createElement("button"); b.type = "button"; b.className = "mk-open"; b.setAttribute("aria-label", "Search pages (Ctrl+K)");
    b.innerHTML = ICON + "<span>Search pages…</span><kbd>Ctrl K</kbd>"; b.addEventListener("click", open); a.insertBefore(b, a.firstChild);
  }
  function start() { button(); dockButton(); setTimeout(dockButton, 1200); watch(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
