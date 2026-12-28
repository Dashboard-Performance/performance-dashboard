/* v1.18.47 - Light-mode readability guard for the whole dashboard.
   Many panels hard-code dark-theme colours (pale blue #7dd3fc, mint #34d399, slate #94a3b8 ...). On the light background those
   become unreadable. Instead of patching every panel, this file fixes text contrast everywhere while the light theme is on:
     1) Canvas (every Chart.js chart + custom chart plugins): text drawn with a colour that is too pale for the panel behind it is drawn
        darker (same hue). Pale chart lines/points get a darker stroke too. Grid lines (transparent) are left alone.
     2) HTML: any text whose colour does not stand out from the background it sits on (WCAG ratio < 4.5) gets a darker shade of the same
        hue. Text on dark chips/buttons is checked against that dark background, so it is not touched. Runs on load, on theme change and
        whenever a panel renders new content. Switching back to dark restores the original colours.
   Nothing changes in dark mode. */
(function () {
  "use strict";
  var REF_BG = [222, 227, 232];               // the light glass backdrop, used when no opaque background is found
  function light() { return document.documentElement.getAttribute("data-theme") === "light"; }

  // ---------------------------------------------------------------- colour maths
  var parseCache = {};
  var probe = null;
  function parse(c) {
    if (typeof c !== "string") return null;
    if (parseCache[c] !== undefined) return parseCache[c];
    var m, r = null, s = c.trim().toLowerCase();
    if ((m = /^#([0-9a-f]{3,8})$/.exec(s))) {
      var h = m[1];
      if (h.length === 3 || h.length === 4) r = [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1];
      else if (h.length === 6 || h.length === 8) r = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    } else if ((m = /^rgba?\(([^)]+)\)$/.exec(s))) {
      var p = m[1].split(/[\s,\/]+/).filter(Boolean).map(function (x) { return x.indexOf("%") > 0 ? parseFloat(x) / 100 * 255 : parseFloat(x); });
      if (p.length >= 3) r = [p[0], p[1], p[2], p.length > 3 ? (m[1].indexOf("%") > 0 && p[3] > 1 ? p[3] / 255 : p[3]) : 1];
    } else if (/^[a-z]+$/.test(s) && s !== "transparent" && s !== "currentcolor" && s !== "inherit") {
      try { probe = probe || document.createElement("canvas").getContext("2d"); probe.fillStyle = "#000"; probe.fillStyle = s; r = parse(probe.fillStyle); } catch (e) {}
    } else if (s === "transparent") r = [0, 0, 0, 0];
    parseCache[c] = r;
    return r;
  }
  function lum(c) {
    var a = [c[0], c[1], c[2]].map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
  }
  function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function blend(top, under) { var a = top[3] == null ? 1 : top[3]; return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]; }
  function toHsl(c) {
    var r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), h = 0, s = 0, l = (mx + mn) / 2;
    if (mx !== mn) { var d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; }
    return [h, s, l];
  }
  function fromHsl(h, s, l) {
    function f(p, q, t) { if (t < 0) t += 1; if (t > 1) t -= 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; }
    if (s === 0) return [l * 255, l * 255, l * 255];
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    return [f(p, q, h + 1 / 3) * 255, f(p, q, h) * 255, f(p, q, h - 1 / 3) * 255];
  }
  // the same hue, made darker (on a light background) or lighter (on a dark one) until it reaches the target ratio
  var fixCache = {};
  function fix(col, bg, target) {
    var key = col.join(",") + "|" + bg.map(Math.round).join(",") + "|" + target;
    if (fixCache[key] !== undefined) return fixCache[key];
    var solid = blend(col, bg), out = null;
    if (ratio(solid, bg) < target) {
      // light theme only ever makes text DARKER. On a dark chip/button the text is left as it is.
      if (lum(bg) > 0.3 && lum(solid) > 0.02) {   // v1.18.50: mid-tone text (orange, mint, sky) on the brighter glass is darkened too
        var hsl = toHsl(solid), l = hsl[2], s = Math.min(1, hsl[1] * 1.1), c = solid;
        for (var i = 0; i < 40 && ratio(c, bg) < target; i++) { l -= 0.025; if (l < 0.05) break; c = fromHsl(hsl[0], s, l); }
        out = "rgb(" + Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) + ")";
      }
    }
    fixCache[key] = out;
    return out;
  }

  // effective background behind an element: the first ancestor with a visible background colour, blended over what is under it
  var gradCache = {};
  function gradOf(img) {
    if (!img || img === "none" || img.indexOf("gradient") < 0) return null;
    if (gradCache[img] !== undefined) return gradCache[img];
    var m = img.match(/rgba?\([^)]+\)/g) || [], r = 0, g = 0, b = 0, a = 0, n = 0;
    m.forEach(function (x) { var c = parse(x); if (!c) return; r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3]; n++; });
    return (gradCache[img] = n && a / n >= 0.5 ? [r / a, g / a, b / a, Math.min(1, a / n)] : null);
  }
  function bgOf(el) {
    var stack = [];
    for (var n = el; n && n.nodeType === 1 && n !== document.body && n !== document.documentElement; n = n.parentElement) {   // the page itself shows the light backdrop image, not its CSS colour
      var cs = getComputedStyle(n), c = parse(cs.backgroundColor);
      var g = gradOf(cs.backgroundImage);                                     // v1.18.50: a gradient counts as a background too (logo, pills, coloured buttons)
      if (g) { stack.push(g); if (g[3] >= 0.95) break; }
      if (c && c[3] > 0.02) { stack.push(c); if (c[3] >= 0.95) break; }
    }
    var base = REF_BG.concat(1);
    for (var i = stack.length - 1; i >= 0; i--) base = blend(stack[i], base);
    return base;
  }

  // ---------------------------------------------------------------- 1) canvas text + pale strokes
  var P = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
  var canvasBg = new WeakMap();
  function cvBg(ctx) {
    var cv = ctx.canvas; if (!cv || !cv.parentElement) return REF_BG.concat(1);
    var b = canvasBg.get(cv); if (!b) { b = bgOf(cv); canvasBg.set(cv, b); }
    return b;
  }
  // Chart.js tooltips paint their own dark box, so text inside a tooltip is left exactly as the chart set it.
  var inTip = 0;
  function hookChart() {
    if (!window.Chart || window.Chart.$twcTip) return !!window.Chart;
    try {
      window.Chart.register({ id: "twcTip",
        beforeTooltipDraw: function () { inTip++; },
        afterTooltipDraw: function () { inTip = Math.max(0, inTip - 1); } });
      window.Chart.$twcTip = true;
    } catch (e) {}
    return true;
  }
  (function poll(i) { if (!hookChart() && i < 120) setTimeout(function () { poll(i + 1); }, 250); })(0);
  if (P && !P.$twc) {
    P.$twc = true;
    ["fillText", "strokeText"].forEach(function (fn) {
      var orig = P[fn];
      P[fn] = function () {
        if (!light() || inTip) return orig.apply(this, arguments);
        var prop = fn === "fillText" ? "fillStyle" : "strokeStyle", cur = this[prop], c = parse(cur), nf = null;
        if (c && c[3] >= 0.5) nf = fix(c, cvBg(this), 4.5);
        if (!nf) return orig.apply(this, arguments);
        this[prop] = nf; try { return orig.apply(this, arguments); } finally { this[prop] = cur; }
      };
    });
    var oStroke = P.stroke;
    P.stroke = function () {
      if (!light() || inTip) return oStroke.apply(this, arguments);
      var cur = this.strokeStyle, c = parse(cur), nf = null;
      if (c && c[3] >= 0.6) nf = fix(c, cvBg(this), 2.6);
      if (!nf) return oStroke.apply(this, arguments);
      this.strokeStyle = nf; try { return oStroke.apply(this, arguments); } finally { this.strokeStyle = cur; }
    };
  }

  // ---------------------------------------------------------------- 2) HTML text
  var SKIP = { SCRIPT: 1, STYLE: 1, CANVAS: 1, svg: 1, SVG: 1, IMG: 1, VIDEO: 1, NOSCRIPT: 1, TEMPLATE: 1, OPTION: 1 };
  function ownText(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && /\S/.test(n.nodeValue)) return true;
    return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
  }
  function fixEl(el) {
    if (SKIP[el.tagName] || !ownText(el)) return;
    if (el.closest("#twTabs .tw-tab.on, .auth-tab.active")) { if (el.hasAttribute("data-twc")) restoreEl(el); return; }   // v1.18.50: the dark sliding pill is a separate element behind this text
    if (el.hasAttribute("data-twc")) { restoreEl(el); }
    var cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return;
    var tf = cs.webkitTextFillColor; if (tf && parse(tf) && parse(tf)[3] === 0) return;   // gradient text (background-clip:text)
    var c = parse(cs.color); if (!c || c[3] < 0.35) return;
    var nf = fix(c, bgOf(el), 4.5); if (!nf) return;
    el.setAttribute("data-twc", el.style.getPropertyValue("color") + "|" + el.style.getPropertyPriority("color"));
    el.style.setProperty("color", nf, "important");
  }
  function restoreEl(el) {
    var v = el.getAttribute("data-twc") || "|", i = v.lastIndexOf("|"), val = v.slice(0, i), pr = v.slice(i + 1);
    el.removeAttribute("data-twc");
    if (val) el.style.setProperty("color", val, pr); else el.style.removeProperty("color");
  }
  function restoreAll() { Array.prototype.forEach.call(document.querySelectorAll("[data-twc]"), restoreEl); }

  // work in small chunks so a big table never freezes the page
  var queue = [], qi = 0, seen = new Set(), busy = false;
  var later = window.requestIdleCallback || function (f) { return setTimeout(f, 30); };
  function enqueue(root) {
    if (!root || root.nodeType !== 1) return;
    var list = [root].concat(Array.prototype.slice.call(root.getElementsByTagName("*")));
    for (var i = 0; i < list.length; i++) if (!seen.has(list[i])) { seen.add(list[i]); queue.push(list[i]); }
    if (!busy) { busy = true; later(run); }
  }
  function run() {
    var t0 = Date.now();
    while (qi < queue.length && (Date.now() - t0) < 14) {
      var el = queue[qi++]; seen.delete(el);
      if (light() && el.isConnected) { try { fixEl(el); } catch (e) {} }
    }
    if (qi < queue.length) later(run);
    else { queue = []; qi = 0; busy = false; }
  }
  function fullPass() { canvasBg = new WeakMap(); if (light()) enqueue(document.body); else { queue = []; qi = 0; seen.clear(); restoreAll(); } }

  var mo = new MutationObserver(function (list) {
    if (!light()) return;
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m.type === "childList") { for (var j = 0; j < m.addedNodes.length; j++) { var n = m.addedNodes[j]; enqueue(n.nodeType === 3 ? n.parentElement : n); } }
      else if (m.type === "attributes" && m.target.nodeType === 1 && m.attributeName !== "data-twc") {
        if (m.attributeName === "style" && m.target.hasAttribute("data-twc")) continue;   // our own write
        enqueue(m.target);
      }
    }
  });
  function start() {
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
    fullPass();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  window.addEventListener("tw-theme", function () { setTimeout(fullPass, 30); });
  new MutationObserver(function () { setTimeout(fullPass, 30); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  window.TwContrast = { fix: fix, parse: parse, ratio: ratio, pass: fullPass };
})();
