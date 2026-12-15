/* Center Control AI — phase 1 (v1.18.14; v1.18.15: free engine = Cloudflare Workers AI)
   - A ✦ button at the top of the rail (and Ctrl+J) opens a glass side panel.
   - Questions go to the Worker (?action=aiChat), which talks to Claude. Claude asks for "tools"; the tools run HERE, on the data this
     dashboard already loaded (state.allParsedRows = Main, state.inventoryMap …), so nobody gets numbers their role can't open
     (CM3 is hidden unless the role can open a CM3 page). The Worker counts questions + cost and stops at the limits.
   - Admins get a ⚙ view: limits per day / per person, on/off, model, usage per person and the last questions.
   Staff only: hidden for Merchant accounts. Loaded after app.js + tower.js, before glass.js. */
(function () {
  "use strict";
  var LS_SESSION = "taagerDashboardSession";
  var KEEP_QUESTIONS = 6;          // history sent with each question (older turns are dropped)
  var RESULT_MAX = 12000;          // chars per tool result sent back to Claude

  function $(s, r) { return (r || document).querySelector(s); }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function TC() { return window.TowerCore || null; }
  function session() { try { var s = JSON.parse(localStorage.getItem(LS_SESSION) || "null"); return s && s.email ? s : null; } catch (e) { return null; } }
  function workerUrl() { try { return typeof SYNC_CDN_URL !== "undefined" ? SYNC_CDN_URL : ""; } catch (e) { return ""; } }
  function S() { try { return typeof state !== "undefined" ? state : null; } catch (e) { return null; } }
  function allowed(id) { var t = TC(); try { return !t || !t.allowed || t.allowed(id); } catch (e) { return false; } }
  function isAdmin() { var t = TC(); try { return !!(t && t.isRealAdmin && t.isRealAdmin()); } catch (e) { return false; } }
  function merchantScoped() { var t = TC(); try { return !!(t && t.merchantScope && t.merchantScope()); } catch (e) { return false; } }
  function canCm3() { return allowed("navCm3Analyst") || allowed("navCm3AnalystProducts"); }
  function rid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  // ======================================================================== data helpers
  var DAY = 86400000;
  function rows() { var s = S(); return (s && s.allParsedRows) || []; }
  var latestCache = { rows: null, ts: 0 };
  function latestTs() {
    var r = rows(); if (latestCache.rows === r) return latestCache.ts;
    var m = 0; for (var i = 0; i < r.length; i++) if (r[i].timestamp > m) m = r[i].timestamp;
    latestCache = { rows: r, ts: m }; return m;
  }
  function day0(ts) { var d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function ymd(ts) { var d = new Date(ts); return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
  function niceDay(ts) { return new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); }
  function parseYmd(s) { var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(s || "")); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : NaN; }
  function monthStart(ts) { var d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); }
  function addMonths(ts, n) { var d = new Date(ts); return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), 28)).getTime(); }

  // period → { from, to (inclusive, day starts), label, prev: {from,to} }
  function resolvePeriod(p) {
    p = p || {}; var L = latestTs(); if (!L) throw new Error("The data has not loaded yet.");
    var today = day0(L), from, to, label, k = p.kind || "mtd";
    if (k === "today") { from = to = today; label = niceDay(today); }
    else if (k === "yesterday") { from = to = today - DAY; label = niceDay(from); }
    else if (k === "last_7_days") { to = today; from = today - 6 * DAY; }
    else if (k === "last_30_days") { to = today; from = today - 29 * DAY; }
    else if (k === "last_month") { var lm = addMonths(monthStart(today), -1); from = lm; to = monthStart(today) - DAY; }
    else if (k === "month") {
      var t = Date.parse("1 " + String(p.month || "")); if (isNaN(t)) throw new Error("Unknown month \"" + p.month + "\" — use e.g. \"November 2026\".");
      from = monthStart(t); var fd = new Date(from); to = Math.min(today, new Date(fd.getFullYear(), fd.getMonth() + 1, 0).getTime());
      if (from > today) throw new Error("No data for " + p.month + " yet.");
    }
    else if (k === "range" || k === "since") {
      from = pastDay(parseYmd(p.from), today); to = k === "since" || !p.to ? today : pastDay(parseYmd(p.to), today);
      if (isNaN(from) || isNaN(to)) throw new Error("range needs from / to as YYYY-MM-DD.");
      if (from > to) { var x = from; from = to; to = x; }
      k = "range";
    }
    else { from = monthStart(today); to = today; k = "mtd"; }
    var len = Math.round((to - from) / DAY) + 1, prev;
    if (k === "mtd" || k === "month" || k === "last_month") { var pf = addMonths(from, -1); prev = { from: pf, to: Math.min(pf + (len - 1) * DAY, monthStart(from) - DAY) }; }
    else prev = { from: from - len * DAY, to: from - DAY };
    if (!label) label = from === to ? niceDay(from) : niceDay(from) + " – " + niceDay(to);
    return { from: from, to: to, days: len, label: label, prev: prev, kind: k };
  }
  // a date the model put in the future (usually "يوم 29" read as this month) → the same day in the month before, until it is not in the future
  function pastDay(ts, today) {
    if (isNaN(ts)) return ts;
    var guard = 0; while (ts > today && guard++ < 13) { var d = new Date(ts); ts = new Date(d.getFullYear(), d.getMonth() - 1, d.getDate()).getTime(); }
    return Math.min(ts, today);
  }
  function cm3Cutoff() { var lag = 5; try { if (typeof CM3_LAG_DAYS !== "undefined") lag = CM3_LAG_DAYS; } catch (e) {} return day0(latestTs()) - lag * DAY; }

  function norm(s) { return String(s == null ? "" : s).toLowerCase().replace(/\s+/g, " ").trim(); }
  function matchFilter(r, f) {
    if (!f) return true;
    if (f.category && norm(r.category).indexOf(norm(f.category)) < 0) return false;
    if (f.acm && norm(r.acmName).indexOf(norm(f.acm)) < 0) return false;
    if (f.merchant && String(r.merchantId) !== String(f.merchant).trim() && norm(r.merchantName).indexOf(norm(f.merchant)) < 0) return false;
    if (f.sku && String(r.sku) !== String(f.sku).trim()) return false;
    return true;
  }
  function inRange(from, to, f) {
    var end = to + DAY - 1, out = [], r = rows();
    for (var i = 0; i < r.length; i++) { var x = r[i]; if (x.timestamp >= from && x.timestamp <= end && matchFilter(x, f)) out.push(x); }
    return out;
  }
  var SUMS = ["placedOrders", "placedPieces", "placedGmv", "confirmedOrders", "confirmedPieces", "deliveredOrders", "deliveredPieces", "deliveredGmv"];
  function blank() { var o = { cm3: 0, cm3Gmv: 0, _m: {}, _s: {} }; SUMS.forEach(function (k) { o[k] = 0; }); return o; }
  function add(o, r, cut) {
    for (var i = 0; i < SUMS.length; i++) o[SUMS[i]] += +r[SUMS[i]] || 0;
    if (r.timestamp < cut + DAY) { o.cm3 += +r.cm3 || 0; o.cm3Gmv += +r.deliveredGmv || 0; }
    if (r.merchantId && (+r.placedPieces || 0) > 0) o._m[r.merchantId] = 1;
    if (r.sku && (+r.placedPieces || 0) > 0) o._s[r.sku] = 1;
  }
  function pct(a, b) { return b ? Math.round(a / b * 1000) / 10 : null; }
  function finish(o, keepCounts) {
    var out = {}; SUMS.forEach(function (k) { out[k] = Math.round(o[k]); });
    out.crPct = pct(o.confirmedPieces, o.placedPieces); out.drPct = pct(o.deliveredPieces, o.confirmedPieces);
    if (canCm3()) { out.cm3 = Math.round(o.cm3); out.cm3Pct = pct(o.cm3, o.cm3Gmv); }
    if (keepCounts) { out.activeMerchants = Object.keys(o._m).length; out.activeSkus = Object.keys(o._s).length; }
    return out;
  }
  function metricOk(m) { if ((m === "cm3" || m === "cm3Pct") && !canCm3()) throw new Error("CM3 is hidden for this role."); return m; }
  function invOf(sku) { var s = S(); return (s && s.inventoryMap && s.inventoryMap[sku]) || null; }
  var nameCache = { rows: null, p: {}, m: {} };
  function names() {
    var r = rows(); if (nameCache.rows === r) return nameCache;
    var p = {}, m = {}, s = S(), pa = (s && s.productApiRows) || [];
    for (var i = 0; i < pa.length; i++) if (pa[i].sku && pa[i].productName && !p[pa[i].sku]) p[pa[i].sku] = pa[i].productName;
    for (var j = 0; j < r.length; j++) { var x = r[j]; if (x.merchantId && x.merchantName) m[x.merchantId] = { name: x.merchantName, acm: x.acmName }; if (x.sku && !p[x.sku] && x.skuName) p[x.sku] = x.skuName; }
    nameCache = { rows: r, p: p, m: m }; return nameCache;
  }
  function productName(sku) { var inv = invOf(sku); return (inv && inv.skuName) || names().p[sku] || ""; }
  function keyOf(by) {
    return by === "product" ? function (r) { return r.sku; } : by === "merchant" ? function (r) { return r.merchantId; } :
      by === "category" ? function (r) { return r.category || "Uncategorized"; } : by === "acm" ? function (r) { return r.acmName || "Unassigned"; } : function () { return "Total"; };
  }
  function labelFor(by, k) {
    if (by === "product") { var inv = invOf(k); return { sku: k, name: productName(k), category: inv ? inv.category : undefined }; }
    if (by === "merchant") { var m = names().m[k] || {}; return { merchantId: k, name: m.name || "", acm: m.acm || "" }; }
    if (by === "category") return { category: k };
    if (by === "acm") return { acm: k };
    return { group: "Total" };
  }
  function group(list, by) {
    var f = keyOf(by), cut = cm3Cutoff(), map = new Map();
    for (var i = 0; i < list.length; i++) { var k = f(list[i]); if (!k) continue; var o = map.get(k); if (!o) { o = blank(); map.set(k, o); } add(o, list[i], cut); }
    return map;
  }
  function src(p) { return "Match API · " + p.label; }
  // ---- v1.18.28 single SKU overall (debundled), same split as the dashboard's "Single overall" pages
  var dbCache = { key: null, map: null };
  function debundleMap() {
    var s = S(); if (!s || typeof buildDebundleProductMap !== "function") return null;
    if (dbCache.key === s.debundleMap && dbCache.map) return dbCache.map;
    try { dbCache = { key: s.debundleMap, map: buildDebundleProductMap(s.debundleMap, s.cogsMap).productMap }; } catch (e) { dbCache = { key: null, map: null }; }
    return dbCache.map;
  }
  function isBundleSku(sku) { var m = debundleMap(), x = m && m.get(sku); return !!(x && (x.length > 1 || (x[0] && x[0].singleId !== sku))); }
  function singleOverall(sku, p, cut) {
    var m = debundleMap(); if (!m || isBundleSku(sku)) return null;
    var parts = {}; m.forEach(function (maps, raw) { if (raw === sku) return; (maps || []).forEach(function (mp) { if (mp.singleId === sku) parts[raw] = { q: mp.quantity || 1, w: mp.cogsWeight != null ? mp.cogsWeight : 1 }; }); });
    if (!Object.keys(parts).length) return null;
    var tot = blank(), per = {}, end = p.to + DAY - 1, r = rows();
    for (var i = 0; i < r.length; i++) {
      var x = r[i]; if (x.timestamp < p.from || x.timestamp > end) continue;
      var k = x.sku === sku ? { q: 1, w: 1 } : parts[x.sku]; if (!k) continue;
      var y = {}; SUMS.forEach(function (f) { var v = +x[f] || 0; y[f] = /Orders$/.test(f) ? v : /Gmv$/.test(f) ? v * k.w : v * k.q; });
      y.cm3 = (+x.cm3 || 0) * k.w; y.timestamp = x.timestamp; y.merchantId = x.merchantId; y.sku = sku;
      add(tot, y, cut);
      if (x.sku !== sku) { var b = per[x.sku] || (per[x.sku] = blank()); add(b, y, cut); }
    }
    var bundles = Object.keys(parts).map(function (raw) { var b = per[raw]; var f = b ? finish(b) : null; return { sku: raw, name: productName(raw), quantityInBundle: parts[raw].q, cogsWeight: Math.round(parts[raw].w * 1000) / 1000, placedPieces: f ? f.placedPieces : 0, deliveredGmv: f ? f.deliveredGmv : 0, cm3: f ? f.cm3 : undefined }; })
      .filter(function (b) { return b.placedPieces > 0 || b.deliveredGmv > 0; }).sort(function (a, b) { return b.placedPieces - a.placedPieces; }).slice(0, 10);
    return { totals: finish(tot, true), bundles: bundles };
  }
  function cm3Note() { return canCm3() ? "CM3 counted up to " + niceDay(cm3Cutoff()) + " (it is final ~5 days after the order)." : "CM3 hidden for this role."; }

  // ======================================================================== tools
  var TOOLS = {
    get_overview: function (a) {
      var p = resolvePeriod(a.period), cut = cm3Cutoff();
      var cur = blank(); inRange(p.from, p.to).forEach(function (r) { add(cur, r, cut); });
      var prv = blank(); inRange(p.prev.from, p.prev.to).forEach(function (r) { add(prv, r, cut); });
      return { period: p.label, previous_period: niceDay(p.prev.from) + " – " + niceDay(p.prev.to), dataUntil: niceDay(latestTs()), current: finish(cur, true), previous: finish(prv, true), note: cm3Note(), source: src(p) };
    },
    rank: function (a) {
      var p = resolvePeriod(a.period), metric = metricOk(a.metric || "placedGmv"), by = a.by || "product";
      var minP = a.min_placed_pieces != null ? +a.min_placed_pieces : (/Pct$/.test(metric) ? 10 : 0);
      var g = group(inRange(p.from, p.to, a.filter), by), list = [];
      g.forEach(function (o, k) { if (o.placedPieces < minP) return; var f = finish(o); if (f[metric] == null) return; list.push(Object.assign(labelFor(by, k), f)); });
      var dir = a.order === "asc" ? 1 : -1;
      list.sort(function (x, y) { return dir * ((x[metric] || 0) - (y[metric] || 0)); });
      var lim = Math.min(50, a.limit || 10);
      return { period: p.label, by: by, metric: metric, order: a.order || "desc", groups_found: list.length, rows: list.slice(0, lim), note: cm3Note(), source: src(p) };
    },
    compare_periods: function (a) {
      var pa = resolvePeriod(a.period_a), pb = resolvePeriod(a.period_b), metric = metricOk(a.metric || "placedGmv"), by = a.by || "total";
      var ga = group(inRange(pa.from, pa.to, a.filter), by), gb = group(inRange(pb.from, pb.to, a.filter), by);
      var keys = new Set(); ga.forEach(function (v, k) { keys.add(k); }); gb.forEach(function (v, k) { keys.add(k); });
      var list = [];
      keys.forEach(function (k) {
        var A = ga.get(k) ? finish(ga.get(k)) : {}, B = gb.get(k) ? finish(gb.get(k)) : {};
        var va = A[metric] || 0, vb = B[metric] || 0;
        list.push(Object.assign(labelFor(by, k), { a: va, b: vb, change: Math.round((vb - va) * 10) / 10, changePct: va ? Math.round((vb - va) / Math.abs(va) * 1000) / 10 : null }));
      });
      list.sort(function (x, y) { return x.change - y.change; });
      var lim = Math.min(30, a.limit || 8);
      var res = { metric: metric, by: by, period_a: pa.label + " (" + pa.days + " days)", period_b: pb.label + " (" + pb.days + " days)", note: "a = period_a, b = period_b, change = b − a. " + cm3Note(), source: "Main query · " + pa.label + " vs " + pb.label };
      if (by === "total") res.total = list[0] || null;
      else { res.biggest_drops = list.slice(0, lim).filter(function (x) { return x.change < 0; }); res.biggest_increases = list.slice(-lim).reverse().filter(function (x) { return x.change > 0; }); res.groups = list.length; }
      return res;
    },
    search: function (a) {
      var q = norm(a.query), type = a.type || "any", lim = Math.min(20, a.limit || 8), out = { products: [], merchants: [] };
      if (!q) throw new Error("Empty query.");
      if (type !== "merchant") {
        var s = S(), inv = (s && s.inventoryMap) || {}, seen = {}, n = names();
        var consider = function (sku, name, cat) { if (seen[sku] || out.products.length >= lim) return; if (norm(sku) === q || norm(sku).indexOf(q) === 0 || norm(name).indexOf(q) >= 0) { seen[sku] = 1; out.products.push({ sku: sku, name: name, category: cat || "" }); } };
        Object.keys(inv).forEach(function (k) { consider(k, inv[k].skuName, inv[k].category); });
        Object.keys(n.p).forEach(function (k) { consider(k, n.p[k], ""); });
      }
      if (type !== "product") {
        var m = names().m;
        Object.keys(m).some(function (id) { if (norm(id) === q || norm(m[id].name).indexOf(q) >= 0) out.merchants.push({ merchantId: id, name: m[id].name, acm: m[id].acm }); return out.merchants.length >= lim; });
      }
      return out;
    },
    get_product: function (a) {
      var sku = String(a.sku || "").trim(), p = resolvePeriod(a.period), cut = cm3Cutoff();
      var list = inRange(p.from, p.to, { sku: sku });
      var tot = blank(); list.forEach(function (r) { add(tot, r, cut); });
      var days = {}; list.forEach(function (r) { var d = ymd(r.timestamp); var o = days[d] || (days[d] = { placedPieces: 0, placedGmv: 0, deliveredPieces: 0 }); o.placedPieces += +r.placedPieces || 0; o.placedGmv += +r.placedGmv || 0; o.deliveredPieces += +r.deliveredPieces || 0; });
      var trend = Object.keys(days).sort().slice(-14).map(function (d) { return { day: d, placedPieces: Math.round(days[d].placedPieces), placedGmv: Math.round(days[d].placedGmv), deliveredPieces: Math.round(days[d].deliveredPieces) }; });
      var gm = group(list, "merchant"), tm = [];
      gm.forEach(function (o, k) { tm.push(Object.assign(labelFor("merchant", k), { placedPieces: Math.round(o.placedPieces), placedGmv: Math.round(o.placedGmv), deliveredPieces: Math.round(o.deliveredPieces) })); });
      tm.sort(function (x, y) { return y.placedPieces - x.placedPieces; });
      var inv = invOf(sku), stock = null;
      if (inv) { var doh = inv.doh; try { if (typeof getStockDoh === "function") { var sd = getStockDoh(sku); if (sd && sd.avg > 0) doh = sd.doh; } } catch (e) {} stock = { stock: inv.stock, doh: doh != null ? Math.round(doh * 10) / 10 : null, availability: inv.availability, locked: inv.isLocked }; }
      // v1.18.28 — SINGLE SKU OVERALL = this single sold on its own + its share inside EVERY bundle that contains it, the dashboard's
      // usual split: pieces × the quantity in the bundle, money (GMV / CM3) × the COGS weight (cogsWeight). Orders are counted as they are.
      var so = singleOverall(sku, p, cut);
      return { sku: sku, name: productName(sku), category: inv ? inv.category : (list[0] && list[0].category) || "", period: p.label, found: list.length > 0 || !!(so && so.bundles.length),
        totals: finish(tot, true), single_overall: so ? so.totals : null, bundles_containing_it: so ? so.bundles : [], is_bundle: so ? false : isBundleSku(sku),
        stock: stock, daily: trend, top_merchants: tm.slice(0, 8),
        note: "totals = this SKU code exactly as sold (its own rows only). single_overall = the single SKU overall: on its own + its share in every bundle that contains it (pieces × quantity, GMV / CM3 × COGS weight)" + (so ? "" : " — not given: this SKU is a bundle or is not inside any bundle") + ". " + cm3Note(), source: src(p) };
    },
    get_merchant: function (a) {
      // v1.18.21 — accepts the merchant ID or its name (Arabic / English); several name matches → the candidates come back instead
      var id = String(a.merchant_id || a.merchant || "").trim(), p = resolvePeriod(a.period), cut = cm3Cutoff();
      var mm = names().m;
      if (id && !/^\d+$/.test(id)) {
        var q = norm(id), hits = Object.keys(mm).filter(function (k) { return norm(mm[k].name) === q; });
        if (!hits.length) hits = Object.keys(mm).filter(function (k) { return norm(mm[k].name).indexOf(q) >= 0; });
        if (hits.length === 1) id = hits[0];
        else if (!hits.length) return { found: false, note: "No merchant whose name contains \"" + id + "\". Ask for the merchant ID." };
        else return { found: false, note: "Several merchants match \"" + id + "\" — ask which one (or use the ID).", candidates: hits.slice(0, 10).map(function (k) { return { merchantId: k, name: mm[k].name, acm: mm[k].acm }; }) };
      }
      var list = inRange(p.from, p.to, null).filter(function (r) { return String(r.merchantId) === id; });
      var tot = blank(); list.forEach(function (r) { add(tot, r, cut); });
      var prv = blank(); inRange(p.prev.from, p.prev.to, null).forEach(function (r) { if (String(r.merchantId) === id) add(prv, r, cut); });
      var gp = group(list, "product"), tp = [];
      gp.forEach(function (o, k) { tp.push(Object.assign(labelFor("product", k), { placedPieces: Math.round(o.placedPieces), placedGmv: Math.round(o.placedGmv), deliveredGmv: Math.round(o.deliveredGmv) })); });
      tp.sort(function (x, y) { return y.placedGmv - x.placedGmv; });
      var days = {}; list.forEach(function (r) { var d = ymd(r.timestamp); var o = days[d] || (days[d] = { placedOrders: 0, placedGmv: 0 }); o.placedOrders += +r.placedOrders || 0; o.placedGmv += +r.placedGmv || 0; });
      var trend = Object.keys(days).sort().slice(-14).map(function (d) { return { day: d, placedOrders: Math.round(days[d].placedOrders), placedGmv: Math.round(days[d].placedGmv) }; });
      var s = S(), t = (s && s.merchantTargets && s.merchantTargets[id]) || null, info = names().m[id] || {};
      var target = null;
      if (t && (t.gmv || t.placed)) {
        var ms = monthStart(day0(latestTs())), mt = blank(); inRange(ms, day0(latestTs())).forEach(function (r) { if (String(r.merchantId) === id) add(mt, r, cut); });
        target = { month: new Date(ms).toLocaleDateString("en-GB", { month: "long", year: "numeric" }), targetGmv: Math.round(t.gmv || 0), targetPlaced: Math.round(t.placed || 0), mtdDeliveredGmv: Math.round(mt.deliveredGmv), mtdPlacedOrders: Math.round(mt.placedOrders), note: "Targets as uploaded on the Merchant Targets page." };
      }
      return { merchantId: id, name: info.name || "", acm: info.acm || "", period: p.label, dataUntil: niceDay(latestTs()), found: list.length > 0, totals: finish(tot, false),
        previous_period: niceDay(p.prev.from) + " – " + niceDay(p.prev.to), previous_totals: finish(prv, false),
        target: target, top_products: tp.slice(0, 10), daily: trend,
        note: cm3Note() + " Both periods are THIS merchant only (never company totals). Orders = the merchant's orders (Merchant Only), pieces / GMV / CM3 = Match API.", source: src(p) };
    },
    stock_status: function (a) {
      var s = S(), inv = (s && s.inventoryMap) || {}, mode = a.mode || "low_doh", lim = Math.min(50, a.limit || 15), maxDoh = a.max_doh != null ? +a.max_doh : 7;
      var L = day0(latestTs()), last7 = group(L ? inRange(L - 6 * DAY, L) : [], "product");
      var want = mode === "skus" ? new Set((a.skus || []).map(String)) : null, out = [];
      Object.keys(inv).forEach(function (sku) {
        var v = inv[sku]; if (want && !want.has(sku)) return;
        if (a.category && norm(v.category).indexOf(norm(a.category)) < 0) return;
        var doh = v.doh; try { if (typeof getStockDoh === "function") { var sd = getStockDoh(sku); if (sd && sd.avg > 0) doh = sd.doh; } } catch (e) {}
        var sold = last7.get(sku) ? Math.round(last7.get(sku).placedPieces) : 0;
        if (mode === "out_of_stock" && !((+v.stock || 0) <= 0 && sold > 0)) return;
        if (mode === "low_doh" && !(doh != null && doh <= maxDoh && sold > 0)) return;
        out.push({ sku: sku, name: v.skuName, category: v.category, stock: Math.round(+v.stock || 0), doh: doh != null ? Math.round(doh * 10) / 10 : null, placedPieces7d: sold, availability: v.availability, locked: v.isLocked });
      });
      out.sort(function (x, y) { return mode === "skus" ? 0 : (y.placedPieces7d - x.placedPieces7d); });
      return { mode: mode, max_doh: mode === "low_doh" ? maxDoh : undefined, found: out.length, rows: out.slice(0, lim), source: "Inventory (stock / DOH) + Main last 7 days" };
    },
    describe_data: function (a) {
      var list = dsList();
      if (!a.dataset) return { datasets: list.map(function (d) { var r = dsRows(d.name), df = dateFieldOf(r), mn = Infinity, mx = 0; if (df) for (var i = 0; i < r.length; i += Math.max(1, Math.floor(r.length / 4000))) { var t = tsOf(r[i], df); if (t < mn) mn = t; if (t > mx) mx = t; } return { name: d.name, rows: d.rows, about: d.info || undefined, dates: df && mx ? ymd(mn) + " → " + ymd(mx) : undefined }; }), next: "Call describe_data with a dataset name to see its fields." };
      var r = dsRows(a.dataset); if (!r) throw new Error("Unknown dataset. Call describe_data without a name.");
      var df = dateFieldOf(r);
      return { dataset: a.dataset, about: DS_INFO[a.dataset] || "", rows: r.length, date_field: df ? df.f : null, fields: fieldsOf(r) };
    },
    query_data: function (a) { return runQuery(a); },
    read_page: function (a, ctx) {
      if (!a.page) return readView();
      var pg = findPage(a.page); if (!pg) return { ok: false, error: "No page like \"" + a.page + "\". Pages: " + pages().map(function (x) { return x.label; }).join(" | ") };
      openPage(pg.id); ctx.opened = pg;
      return new Promise(function (res) { setTimeout(function () { res(readView()); }, 2500); });
    },
    inbound_vs_sold: function (a) {
      var s = S(), inb = (s && s.inboundRows) || []; if (!inb.length) throw new Error("The Inbound sheet has not loaded.");
      var p = resolvePeriod(a.period || { kind: "last_30_days" }), end = p.to + DAY - 1, L = day0(latestTs());
      var by = new Map();
      inb.forEach(function (r) {
        if (!r.sku || !r.rcvTs || r.rcvTs < p.from || r.rcvTs > end) return;
        if (a.sku && String(r.sku) !== String(a.sku).trim()) return;
        if (a.category && norm(r.cat).indexOf(norm(a.category)) < 0) return;
        var o = by.get(r.sku); if (!o) { o = { sku: r.sku, name: r.name || "", category: r.cat || "", inboundQty: 0, firstArrival: r.rcvTs, lastArrival: r.rcvTs, pos: {} }; by.set(r.sku, o); }
        o.inboundQty += +r.rcvQty || 0; if (r.rcvTs < o.firstArrival) o.firstArrival = r.rcvTs; if (r.rcvTs > o.lastArrival) o.lastArrival = r.rcvTs; if (r.po) o.pos[r.po] = 1;
      });
      // what each SKU sold since its first arrival in the period (single SKUs — bundles are split in Product Only)
      var sold = new Map(), src = (typeof productLevelRows === "function" ? productLevelRows() : rows()) || [];
      for (var i = 0; i < src.length; i++) {
        var r = src[i], o = by.get(r.sku); if (!o || r.timestamp < day0(o.firstArrival)) continue;
        var t = sold.get(r.sku) || { placed: 0, confirmed: 0, delivered: 0 }; t.placed += +r.placedPieces || 0; t.confirmed += +r.confirmedPieces || 0; t.delivered += +r.deliveredPieces || 0; sold.set(r.sku, t);
      }
      var out = [];
      by.forEach(function (o) {
        var t = sold.get(o.sku) || { placed: 0, confirmed: 0, delivered: 0 }, inv = invOf(o.sku);
        var row = { sku: o.sku, name: o.name || productName(o.sku), category: o.category, inboundQty: Math.round(o.inboundQty), firstArrival: ymd(o.firstArrival), lastArrival: ymd(o.lastArrival), pos: Object.keys(o.pos).length,
          placedSince: Math.round(t.placed), confirmedSince: Math.round(t.confirmed), deliveredSince: Math.round(t.delivered),
          soldPct: o.inboundQty ? Math.round(t.placed / o.inboundQty * 1000) / 10 : null, stockNow: inv ? Math.round(+inv.stock || 0) : null };
        if (a.max_placed_pieces != null && row.placedSince > +a.max_placed_pieces) return;
        if (a.max_sold_pct != null && row.soldPct != null && row.soldPct > +a.max_sold_pct) return;
        out.push(row);
      });
      var sorts = { inbound_desc: function (x, y) { return y.inboundQty - x.inboundQty; }, sold_pct_asc: function (x, y) { return (x.soldPct || 0) - (y.soldPct || 0) || y.inboundQty - x.inboundQty; },
        stock_desc: function (x, y) { return (y.stockNow || 0) - (x.stockNow || 0); }, date_desc: function (x, y) { return x.lastArrival < y.lastArrival ? 1 : -1; } };
      out.sort(sorts[a.sort] || sorts.inbound_desc);
      var lim = Math.min(50, a.limit || 20);
      return { period: p.label, skus_found: out.length, total_inbound_qty: out.reduce(function (z, r) { return z + r.inboundQty; }, 0), rows: out.slice(0, lim),
        note: "Inbound = the Inbound sheet (received). Sold = placed / confirmed / delivered pieces of the SKU from its first arrival in the period until " + niceDay(L) + " (single SKUs, bundles split). soldPct = placed ÷ inbound.",
        source: "Inbound sheet + Product Only · " + p.label };
    },
    list_pages: function () { return { pages: pages().map(function (p) { return { id: p.id, name: p.label }; }) }; },
    open_page: function (a, ctx) {
      var pg = findPage(a.page) || findPage(a.label || "");
      if (!pg) return { ok: false, error: "No page like \"" + a.page + "\" for this role. Pages: " + pages().map(function (x) { return x.label; }).join(" | ") + ". Pick one of these or skip the button." };
      ctx.actions.push({ id: pg.id, label: a.label || ("Open " + pg.label) });
      return { ok: true, page: pg.label };
    }
  };

  // ======================================================================== generic data access (v1.18.17)
  // Every table the dashboard loaded (state.*) becomes a "dataset" the assistant can describe and query with a small, safe query
  // language (filter / group / sum / count / ratio / sort) — so a new kind of question does not need a new tool.
  var DS_INFO = {
    allParsedRows: "Match API (replaced Main) — one row per day × merchant × SKU as sold (bundles AND singles), until yesterday: pieces, GMV (placed/confirmed/delivered), CM3, PPM, ACM, category; orders = the merchant's orders of the day (Merchant Only) shared by pieces",
    productOnlyRows: "Product Only — one row per day × SINGLE SKU (bundles split into their singles), company-wide",
    productApiRows: "Product API — one row per day × product (bundles + singles), company-wide, until yesterday, with COGS per piece",
    merchantOnlyRows: "Merchant Only — one row per day × merchant with its account manager (ACC_MANAGER)",
    inboundRows: "Inbound sheet — received stock: one row per SKU × PO × receiving date (rcvQty)",
    inventoryMap: "Inventory — one row per SKU now: stock, DOH, category, availability, locked",
    merchantTargets: "Merchant Targets — this month's target per merchant (gmv, placed)",
    merchantSegSourceRows: "Merchant Segmentation — this month, one row per merchant (segment, confirmed orders, run rate …)",
    merchantSegHistoryRows: "Merchant Segmentation — closed months (archive tabs)",
    incentiveMerchantsRows: "Incentives tracker — merchants in the incentive program and their targets",
    acmSalesPlanData: "Sales Plan-ACM — daily targets per merchant × SKU (match)",
    debundleMap: "Bundle → single SKU map (productId, singleId, quantity, stock)",
    availabilityLockingRows: "Availability Locking — locked / unlocked SKUs",
    productsMatchesRows: "Products Matches — merchant × product matches",
    merchantSkuDailyRows: "Merchant × SKU daily",
    confirmedByDayRows: "Confirmed by Day — confirmed qty per product for the last 30 days (days[0..30])",
    supplyRepackRows: "Supply repack requests",
    purchasePlanData: "Purchase Plan (Commercial Plan) rows",
    metabaseProductsInfo: "Products Info (Metabase)",
    metabaseBeginningInventory: "Beginning inventory per month (Metabase)",
    metabaseSellthroughNeeded: "Sell-through inputs (Metabase)",
    weeklyInventoryRows: "Weekly inventory per SKU (byDate)",
    commercialTargets: "Commercial targets per category", categoryTargets: "Category targets", singleSkuTargets: "Single SKU targets"
  };
  var DS_SKIP = /(Filtered|Prepared|TableData|Sort|Page|Search|Options|Selected|Expanded|Fingerprint|Notice|Timing|Irq$|^filtered|^page|^sort|^cdz|^weeklyInv(?!entoryRows))/;
  var dsCache = { sig: "", list: null };
  function plainRow(o) { return o && typeof o === "object" && !Array.isArray(o) && !(o instanceof Map) && !(o instanceof Set); }
  function dsRows(name) {
    var st = S(); if (!st) return null; var v = st[name];
    if (Array.isArray(v)) return v.length && plainRow(v[0]) ? v : null;
    if (v instanceof Map) { var out = []; v.forEach(function (val, k) { if (plainRow(val)) out.push(Object.assign({ key: k }, val)); }); return out.length ? out : null; }
    if (plainRow(v)) { var ks = Object.keys(v); if ((ks.length < 3 && !DS_INFO[name]) || !ks.length || !plainRow(v[ks[0]])) return null; return ks.map(function (k) { return Object.assign({ key: k }, v[k]); }); }
    return null;
  }
  function dsList() {
    var st = S(); if (!st) return [];
    var sig = Object.keys(st).map(function (k) { var v = st[k]; return k + ":" + (Array.isArray(v) ? v.length : v && v.size || 0); }).join("|");
    if (dsCache.sig === sig && dsCache.list) return dsCache.list;
    var list = [];
    Object.keys(st).forEach(function (k) {
      if (DS_SKIP.test(k) && !DS_INFO[k]) return;
      var r = dsRows(k); if (!r || !r.length) return;
      list.push({ name: k, rows: r.length, info: DS_INFO[k] || "" });
    });
    list.sort(function (a, b) { return (DS_INFO[b.name] ? 1 : 0) - (DS_INFO[a.name] ? 1 : 0) || b.rows - a.rows; });
    dsCache = { sig: sig, list: list }; return list;
  }
  var CM3_FIELD = /cm3|ppm|profit|margin/i;
  function fieldOk(f) { if (CM3_FIELD.test(f) && !canCm3()) throw new Error("\"" + f + "\" is hidden for this role (CM3 / profit)."); return f; }
  function dateFieldOf(rows) {
    var r = rows[0] || {};
    var c = ["timestamp", "rcvTs", "ts", "dateTs"].filter(function (k) { return typeof r[k] === "number" && r[k] > 1e11; })[0]; if (c) return { f: c, kind: "ms" };
    c = ["date", "day", "DATE", "DAY", "DATE_GROUP", "rcvDateText"].filter(function (k) { return typeof r[k] === "string" && !isNaN(Date.parse(r[k])); })[0]; if (c) return { f: c, kind: "str" };
    return null;
  }
  function tsOf(r, df) { if (!df) return NaN; var v = r[df.f]; return df.kind === "ms" ? v : Date.parse(v); }
  function fieldsOf(rows) {
    var seen = {}, n = Math.min(rows.length, 60);
    for (var i = 0; i < n; i++) Object.keys(rows[i]).forEach(function (k) {
      var v = rows[i][k]; if (v == null || v === "") return;
      var t = typeof v === "number" ? "number" : typeof v === "string" ? "text" : typeof v === "boolean" ? "bool" : Array.isArray(v) ? "list" : "object";
      if (!seen[k]) seen[k] = { t: t, samples: {} };
      if (t === "text" && Object.keys(seen[k].samples).length < 4) seen[k].samples[String(v).slice(0, 30)] = 1;
    });
    return Object.keys(seen).filter(function (k) { return canCm3() || !CM3_FIELD.test(k); }).slice(0, 60).map(function (k) { var x = seen[k]; return k + ":" + x.t + (x.t === "text" ? " e.g. " + Object.keys(x.samples).slice(0, 3).join(" / ") : ""); });
  }
  function cmp(a, op, b) {
    if (op === "contains") return norm(a).indexOf(norm(b)) >= 0;
    if (op === "not_contains") return norm(a).indexOf(norm(b)) < 0;
    if (op === "in") return (Array.isArray(b) ? b : [b]).map(String).indexOf(String(a)) >= 0;
    if (op === "empty") return a == null || a === "";
    if (op === "not_empty") return !(a == null || a === "");
    var na = Number(a), nb = Number(b), num = isFinite(na) && isFinite(nb) && a !== "" && b !== "";
    var x = num ? na : norm(a), y = num ? nb : norm(b);
    if (op === "=" || op === "==") return x === y; if (op === "!=") return x !== y;
    if (op === ">") return x > y; if (op === ">=") return x >= y; if (op === "<") return x < y; if (op === "<=") return x <= y;
    if (op === "between") return Array.isArray(b) && Number(a) >= Number(b[0]) && Number(a) <= Number(b[1]);
    throw new Error("Unknown op " + op);
  }
  function bucket(ts, g) {
    var d = new Date(ts); if (g === "day") return ymd(ts);
    if (g === "month") return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2);
    if (g === "week") { var s0 = day0(ts) - ((d.getDay() + 1) % 7) * DAY; return "week of " + ymd(s0); } // weeks start Saturday
    return "";
  }
  function runQuery(a) {
    var name = a.dataset, rows0 = dsRows(name);
    if (!rows0) throw new Error("Unknown dataset \"" + name + "\". Call describe_data.");
    var df = dateFieldOf(rows0), filters = a.filters || [], p = null;
    filters.forEach(function (f) { fieldOk(f.field); });
    if (a.period) { if (!df) throw new Error("This dataset has no date field."); p = resolvePeriod(a.period); }
    var end = p ? p.to + DAY - 1 : 0, list = [];
    for (var i = 0; i < rows0.length; i++) {
      var r = rows0[i];
      if (p) { var t = tsOf(r, df); if (!(t >= p.from && t <= end)) continue; }
      var ok = true; for (var j = 0; j < filters.length && ok; j++) ok = cmp(r[filters[j].field], filters[j].op || "=", filters[j].value);
      if (ok) list.push(r);
    }
    var metrics = (a.metrics || []).map(function (m) { if (m.field) fieldOk(m.field); return { fn: m.fn || "sum", field: m.field, as: m.as || ((m.fn || "sum") + "_" + (m.field || "rows")) }; });
    var groupBy = (a.group_by || []).map(function (g) { return g === "day" || g === "week" || g === "month" ? g : fieldOk(g); });
    var res;
    if (!metrics.length && !groupBy.length) {
      var sel = (a.select && a.select.length ? a.select : Object.keys(list[0] || {}).slice(0, 14)).filter(function (f) { return canCm3() || !CM3_FIELD.test(f); });
      res = list.map(function (r) { var o = {}; sel.forEach(function (f) { var v = r[f]; o[f] = typeof v === "number" ? Math.round(v * 100) / 100 : (v instanceof Object ? undefined : v); }); if (df && sel.indexOf(df.f) < 0) o.date = ymd(tsOf(r, df)); return o; });
    } else {
      if (!metrics.length) metrics = [{ fn: "count", as: "rows" }];
      var groups = new Map();
      list.forEach(function (r) {
        var key = groupBy.map(function (g) { return (g === "day" || g === "week" || g === "month") ? bucket(tsOf(r, df), g) : String(r[g] == null ? "" : r[g]); });
        var k = key.join("\u0001"), o = groups.get(k);
        if (!o) { o = { key: key, acc: metrics.map(function () { return { s: 0, n: 0, mn: Infinity, mx: -Infinity, set: null }; }) }; groups.set(k, o); }
        metrics.forEach(function (m, mi) {
          var c = o.acc[mi], v = m.field ? r[m.field] : 1;
          if (m.fn === "count") { c.n++; return; }
          if (m.fn === "count_distinct") { (c.set || (c.set = new Set())).add(String(v)); return; }
          var x = Number(v); if (!isFinite(x)) return; c.s += x; c.n++; if (x < c.mn) c.mn = x; if (x > c.mx) c.mx = x;
        });
      });
      res = [];
      groups.forEach(function (o) {
        var row = {}; groupBy.forEach(function (g, gi) { row[g] = o.key[gi]; });
        metrics.forEach(function (m, mi) { var c = o.acc[mi]; var v = m.fn === "count" ? c.n : m.fn === "count_distinct" ? (c.set ? c.set.size : 0) : m.fn === "avg" ? (c.n ? c.s / c.n : null) : m.fn === "min" ? (c.n ? c.mn : null) : m.fn === "max" ? (c.n ? c.mx : null) : c.s; row[m.as] = v == null ? null : Math.round(v * 100) / 100; });
        (a.ratios || []).forEach(function (q) { var nu = row[q.num], de = row[q.den]; row[q.as || (q.num + "_per_" + q.den)] = de ? Math.round(nu / de * (q.pct === false ? 100 : 10000)) / 100 : null; });
        if (groupBy.indexOf("product") < 0 && groupBy.indexOf("sku") >= 0 && !row.name) { var nm = productName(row.sku); if (nm) row.name = nm; }
        if (groupBy.indexOf("merchantId") >= 0 && !row.merchantName) { var mm = names().m[row.merchantId]; if (mm) row.merchantName = mm.name; }
        res.push(row);
      });
      (a.having || []).forEach(function (h) { res = res.filter(function (r) { return cmp(r[h.field], h.op || ">", h.value); }); });
    }
    if (a.sort && a.sort.by) { var dir = a.sort.dir === "asc" ? 1 : -1, by = a.sort.by; res.sort(function (x, y) { var u = x[by], w = y[by]; if (typeof u === "number" || typeof w === "number") return dir * ((u || 0) - (w || 0)); return dir * String(u || "").localeCompare(String(w || "")); }); }
    var lim = Math.min(100, a.limit || 25);
    return { dataset: name, period: p ? p.label : "all rows", matched_rows: list.length, groups: res.length, rows: res.slice(0, lim), truncated: res.length > lim, source: (DS_INFO[name] ? DS_INFO[name].split(" — ")[0] : name) + (p ? " · " + p.label : "") };
  }
  // what the person sees on a page right now: KPI cards + tables (first rows) of the open view, or of another page after opening it
  function readView() {
    var sec = document.querySelector(".view-section.active-view") || document.querySelector(".view-section:not(.hidden)");
    if (!sec) return { error: "No page is open." };
    var vis = function (e) { return e && e.offsetParent !== null; };
    var cards = Array.prototype.filter.call(sec.querySelectorAll(".metric-card, .kpi-card, .tw-kpi"), vis).slice(0, 24).map(function (c) {
      var t = c.querySelector(".metric-title, .kpi-title, .tw-kpi-l"), v = c.querySelector(".metric-value, .kpi-value, .tw-kpi-v"), sub = c.querySelector(".metric-sub, .kpi-sub");
      return { title: t ? t.textContent.trim() : "", value: v ? v.textContent.trim() : c.textContent.trim().slice(0, 60), sub: sub ? sub.textContent.trim().slice(0, 80) : undefined };
    }).filter(function (c) { return c.title || c.value; });
    var tables = Array.prototype.filter.call(sec.querySelectorAll("table"), vis).slice(0, 4).map(function (tb) {
      var panel = tb.closest(".panel"), h = panel && panel.querySelector("h2, h3");
      var head = Array.prototype.map.call(tb.querySelectorAll("thead th"), function (th) { return th.textContent.trim().slice(0, 40); });
      var body = Array.prototype.slice.call(tb.querySelectorAll("tbody tr"), 0, 30).map(function (tr) { return Array.prototype.map.call(tr.children, function (td) { return td.textContent.replace(/\s+/g, " ").trim().slice(0, 60); }); });
      var info = panel && panel.querySelector(".pagination-info, .tw-page-info, [id$='PageInfo']");
      return { title: h ? h.textContent.trim() : "", columns: head, rows: body, shown: body.length, paging: info ? info.textContent.trim() : undefined };
    });
    var hidden = canCm3() ? undefined : "CM3 / profit columns are hidden for this role";
    if (!canCm3()) tables.forEach(function (t) { var drop = t.columns.map(function (c, i) { return CM3_FIELD.test(c) ? i : -1; }).filter(function (i) { return i >= 0; }); if (drop.length) { t.columns = t.columns.filter(function (c, i) { return drop.indexOf(i) < 0; }); t.rows = t.rows.map(function (r) { return r.filter(function (c, i) { return drop.indexOf(i) < 0; }); }); } });
    return { page: currentPage(), cards: cards, tables: tables, note: "Only what is on screen: tables show their first rows / current page. For full numbers use query_data.", hidden: hidden, source: "Page on screen · " + currentPage() };
  }
  var STEP_LABEL = { describe_data: "Looking at the data", query_data: "Querying", read_page: "Reading the page", inbound_vs_sold: "Checking inbound vs sold", get_overview: "Reading totals", rank: "Ranking", compare_periods: "Comparing periods", search: "Searching", get_product: "Reading product", get_merchant: "Reading merchant", stock_status: "Checking stock", list_pages: "Listing pages", open_page: "Adding a shortcut" };
  function stepText(name, a) {
    var t = STEP_LABEL[name] || name; a = a || {};
    if (name === "rank") t += " " + (a.by || "") + "s by " + (a.metric || "");
    else if (name === "search") t += " \"" + (a.query || "") + "\"";
    else if (name === "get_product") t += " " + (a.sku || "");
    else if (name === "get_merchant") t += " " + (a.merchant_id || "");
    else if (name === "compare_periods") t += " · " + (a.metric || "") + " by " + (a.by || "");
    else if (name === "query_data" || name === "describe_data") t += " " + (a.dataset || "") + (a.group_by && a.group_by.length ? " by " + a.group_by.join(", ") : "");
    else if (name === "read_page") t += " " + (a.page || "on screen");
    var p = a.period || a.period_b; if (p && p.kind) t += " · " + (p.kind === "month" ? p.month : (p.kind === "range" || p.kind === "since") ? (p.from || "") + " → " + (p.to || "today") : p.kind.replace(/_/g, " "));
    return t;
  }

  function pages() {
    var t = TC(), out = [];
    try { (t && t.navModel ? t.navModel() : []).forEach(function (n) { if (n.subs && n.subs.length) n.subs.forEach(function (s) { if (allowed(s.id)) out.push({ id: s.id, label: n.label.replace(/[▼▲]/g, "").trim() + " › " + s.label }); }); else if (allowed(n.id)) out.push({ id: n.id, label: n.label.replace(/[▼▲]/g, "").trim() }); }); } catch (e) {}
    return out;
  }
  function findPage(q) {
    var list = pages(), k = norm(q); if (!k) return null;
    var hit = list.filter(function (p) { return norm(p.id) === k; })[0] || list.filter(function (p) { return norm(p.label) === k; })[0] ||
      list.filter(function (p) { return norm(p.label.split("›").pop()) === k; })[0] || list.filter(function (p) { return norm(p.label).indexOf(k) >= 0; })[0];
    if (hit) return hit;
    var words = k.split(/[\s/›>-]+/).filter(function (w) { return w.length > 2; }); if (!words.length) return null;
    var best = null, score = 0;
    list.forEach(function (p) { var l = norm(p.label), n = words.filter(function (w) { return l.indexOf(w) >= 0; }).length; if (n > score) { score = n; best = p; } });
    return best;
  }
  function openPage(id) {
    var a = document.getElementById(id); if (!a) return;
    var t = TC(), view = null;
    if (t && t.viewNav) Object.keys(t.viewNav).some(function (v) { if (t.viewNav[v] === id) { view = v; return true; } return false; });
    a.click();
    setTimeout(function () { if (view && typeof window.switchView === "function") { var sec = document.querySelector(".view-section.active-view"); if (!sec || sec.id.toLowerCase() !== ("view" + view).toLowerCase()) { try { window.switchView(view); } catch (e) {} } } }, 60);
  }

  // ======================================================================== UI
  var CSS = [
    ".ai-rail{position:relative}",
    "html.gl .sidebar .nav-item.ai-rail{color:#fff!important;background:conic-gradient(from 200deg,#7c3aed,#10b981,#3b82f6,#7c3aed)!important;box-shadow:0 0 16px rgba(124,58,237,.55),0 0 0 3px rgba(167,139,250,.16);margin:0 auto 6px;flex:none}",
    "html.gl .sidebar .nav-item.ai-rail:hover{filter:brightness(1.12)}",
    "html:not(.gl) .ai-rail .ai-k, html.gl .ai-rail .ai-k{display:none}",
    ".ai-fab{position:fixed;right:16px;bottom:16px;z-index:65;width:52px;height:52px;border-radius:50%;border:0;color:#fff;cursor:pointer;display:none;place-items:center;background:conic-gradient(from 200deg,#7c3aed,#10b981,#3b82f6,#7c3aed);box-shadow:0 10px 30px rgba(124,58,237,.5)}",
    "@media (max-width:860px){.ai-fab.ai-ok{display:grid}}",
    ".ai-scrim{position:fixed;inset:0;z-index:68;background:rgba(3,6,14,.18);opacity:0;pointer-events:none;transition:opacity .2s}",
    ".ai-scrim.show{opacity:1;pointer-events:auto}",
    ".ai-panel{position:fixed;top:14px;right:14px;bottom:14px;width:min(460px,calc(100vw - 28px));z-index:70;display:flex;flex-direction:column;border-radius:22px;overflow:hidden;font-family:Inter,system-ui,sans-serif;color:var(--text,#e5e7eb);",
    "background:var(--gl-card-strong,var(--panel,#0f1720));border:1px solid var(--gl-edge-hi,rgba(255,255,255,.14));box-shadow:var(--gl-shadow,0 0 0 transparent),0 30px 80px rgba(0,0,0,.45);backdrop-filter:blur(22px) saturate(150%);-webkit-backdrop-filter:blur(22px) saturate(150%);",
    "transform:translateX(24px);opacity:0;pointer-events:none;transition:transform .25s cubic-bezier(.2,.8,.2,1),opacity .2s}",
    ".ai-panel.show{transform:none;opacity:1;pointer-events:auto}",
    ".ai-panel::after{content:'';position:absolute;inset:-1px;border-radius:inherit;pointer-events:none;padding:1px;background:linear-gradient(140deg,rgba(167,139,250,.55),rgba(255,255,255,.05) 35%,rgba(16,185,129,.35));-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude}",
    ".ai-head{display:flex;align-items:center;gap:12px;padding:14px 14px 10px;border-bottom:1px solid color-mix(in srgb,var(--text,#fff) 8%,transparent)}",
    ".ai-av{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;color:#fff;flex:none;background:conic-gradient(from 200deg,#7c3aed,#10b981,#3b82f6,#7c3aed);box-shadow:0 0 14px rgba(124,58,237,.5)}",
    ".ai-ttl{display:flex;flex-direction:column;min-width:0}.ai-ttl b{font-size:15px}.ai-ttl span{font-size:11px;color:var(--text2,#94a3b8);display:flex;align-items:center;gap:6px}",
    ".ai-ttl i{width:7px;height:7px;border-radius:50%;background:#10b981;box-shadow:0 0 8px #10b981;flex:none}.ai-ttl i.off{background:#f59e0b;box-shadow:0 0 8px #f59e0b}",
    ".ai-hb{margin-left:auto;display:flex;gap:6px;align-items:center}",
    ".ai-hb button{width:30px;height:30px;border-radius:9px;border:1px solid color-mix(in srgb,var(--text,#fff) 12%,transparent);background:color-mix(in srgb,var(--text,#fff) 5%,transparent);color:var(--text2,#cbd5e1);cursor:pointer;display:grid;place-items:center}",
    ".ai-hb button:hover{color:var(--text,#fff)}",
    ".ai-use{font:600 10.5px 'JetBrains Mono',ui-monospace,monospace;padding:4px 8px;border-radius:999px;border:1px solid rgba(16,185,129,.35);color:#34d399;background:rgba(16,185,129,.1);white-space:nowrap}",
    ".ai-use.low{border-color:rgba(245,158,11,.4);color:#fbbf24;background:rgba(245,158,11,.1)}.ai-use.out{border-color:rgba(248,113,113,.45);color:#f87171;background:rgba(248,113,113,.1)}",
    ".ai-ctx{display:flex;flex-wrap:wrap;gap:6px;padding:8px 14px 2px}.ai-ctx span{font-size:11px;padding:3px 9px;border-radius:999px;background:rgba(59,130,246,.12);border:1px solid rgba(59,130,246,.3);color:#93c5fd}",
    "html[data-theme=light] .ai-ctx span{color:#1d4ed8}",
    ".ai-body{flex:1;overflow-y:auto;min-height:0;padding:10px 14px;display:flex;flex-direction:column;gap:10px;scrollbar-width:thin}",
    ".ai-m.user{display:flex;justify-content:flex-end}.ai-m.user .ai-b{max-width:85%;background:linear-gradient(135deg,#6d28d9,#4f46e5);color:#fff;padding:9px 13px;border-radius:16px 16px 4px 16px;font-size:13.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word}",
    ".ai-steps{display:flex;flex-direction:column;gap:3px;padding:7px 10px;border-radius:12px;background:color-mix(in srgb,var(--text,#fff) 4%,transparent);border:1px dashed color-mix(in srgb,var(--text,#fff) 12%,transparent)}",
    ".ai-step{font:500 11.5px 'JetBrains Mono',ui-monospace,monospace;color:var(--text2,#94a3b8)}.ai-step b{color:#10b981;margin-right:6px}.ai-step.err b{color:#f87171}.ai-step.run b{color:#a78bfa;animation:aiPulse 1s infinite}",
    "@keyframes aiPulse{50%{opacity:.3}}",
    ".ai-m.bot .ai-b{background:color-mix(in srgb,var(--text,#fff) 5%,transparent);border:1px solid color-mix(in srgb,var(--text,#fff) 10%,transparent);padding:11px 13px;border-radius:16px 16px 16px 4px;font-size:13px;line-height:1.65;word-break:break-word}",
    ".ai-b p{margin:0 0 8px}.ai-b p:last-child{margin-bottom:0}.ai-b ul,.ai-b ol{margin:0 0 8px;padding-inline-start:20px}.ai-b li{margin:2px 0}.ai-b h4{margin:6px 0;font-size:13.5px}",
    ".ai-b code{font:12px 'JetBrains Mono',ui-monospace,monospace;background:color-mix(in srgb,var(--text,#fff) 8%,transparent);padding:1px 5px;border-radius:5px}",
    ".ai-tw{overflow-x:auto;margin:4px 0 8px}.ai-tbl{width:100%;border-collapse:collapse;font-size:12px}",
    ".ai-tbl th{font-size:10px;letter-spacing:.4px;text-transform:uppercase;color:var(--text2,#94a3b8);text-align:start;padding:6px;border-bottom:1px solid color-mix(in srgb,var(--text,#fff) 12%,transparent);white-space:nowrap}",
    ".ai-tbl td{padding:6px;border-bottom:1px solid color-mix(in srgb,var(--text,#fff) 6%,transparent);font-weight:600}.ai-tbl td.n,.ai-tbl th.n{text-align:end;font-variant-numeric:tabular-nums;white-space:nowrap}",
    ".ai-xl{font:600 10.5px Inter,sans-serif;margin:-2px 0 8px;padding:3px 8px;border-radius:7px;border:1px solid color-mix(in srgb,var(--text,#fff) 14%,transparent);background:transparent;color:var(--text2,#94a3b8);cursor:pointer}",
    ".ai-act{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.ai-act button{font:600 12px Inter,sans-serif;color:var(--text,#e5e7eb);padding:7px 11px;border-radius:10px;border:1px solid rgba(167,139,250,.4);background:rgba(124,58,237,.14);cursor:pointer}",
    ".ai-act button:hover{background:rgba(124,58,237,.26)}",
    ".ai-src{font-size:10.5px;color:var(--text2,#64748b);margin-top:6px;opacity:.85}",
    ".ai-err{color:#f87171}",
    ".ai-fb{display:flex;gap:4px;align-items:center;margin-top:6px}.ai-fb button{border:0;background:transparent;cursor:pointer;font-size:13px;opacity:.55;padding:2px 4px;border-radius:6px}.ai-fb button:hover,.ai-fb button.on{opacity:1;background:color-mix(in srgb,var(--text,#fff) 8%,transparent)}.ai-fb span{font-size:10.5px;color:var(--text2,#94a3b8);margin-left:4px}",
    ".ai-sug{display:flex;gap:6px;padding:0 14px 8px;flex-wrap:wrap}.ai-sug button{font:500 11.5px Inter,sans-serif;padding:6px 10px;border-radius:10px;background:color-mix(in srgb,var(--text,#fff) 5%,transparent);border:1px solid color-mix(in srgb,var(--text,#fff) 11%,transparent);color:var(--text,#cbd5e1);cursor:pointer;text-align:start}",
    ".ai-sug button:hover{border-color:rgba(167,139,250,.5)}",
    ".ai-in{display:flex;gap:8px;align-items:flex-end;margin:0 12px 12px;padding:8px;border-radius:14px;background:color-mix(in srgb,#000 22%,transparent);border:1px solid rgba(167,139,250,.32)}",
    "html[data-theme=light] .ai-in{background:rgba(255,255,255,.7)}",
    ".ai-in textarea{flex:1;resize:none;background:transparent;border:0;color:var(--text,#e5e7eb);font:14px/1.45 Inter,system-ui,sans-serif;outline:none;padding:5px 6px;max-height:120px;min-height:22px}",
    ".ai-in button{width:36px;height:36px;border-radius:10px;border:0;background:linear-gradient(135deg,#7c3aed,#10b981);color:#fff;cursor:pointer;flex:none;display:grid;place-items:center}",
    ".ai-in button:disabled{opacity:.45;cursor:default}",
    ".ai-foot{font-size:10px;color:var(--text2,#64748b);text-align:center;margin:-6px 0 8px}",
    ".ai-hello{padding:18px 4px 6px}.ai-hello b{display:block;font-size:17px;margin-bottom:4px}.ai-hello span{font-size:12.5px;color:var(--text2,#94a3b8)}",
    ".ai-adm{display:flex;flex-direction:column;gap:10px;font-size:12.5px}.ai-adm h5{margin:8px 0 2px;font-size:12px;text-transform:uppercase;letter-spacing:.5px;color:var(--text2,#94a3b8)}",
    ".ai-adm .row{display:grid;grid-template-columns:1fr 190px;gap:8px;align-items:center}.ai-adm input,.ai-adm select,.ai-adm textarea{font:13px Inter,sans-serif;color:var(--text,#e5e7eb);background:color-mix(in srgb,var(--text,#fff) 6%,transparent);border:1px solid color-mix(in srgb,var(--text,#fff) 14%,transparent);border-radius:8px;padding:6px 8px;width:100%;box-sizing:border-box}",
    ".ai-adm .btn{align-self:flex-start;font:600 12.5px Inter,sans-serif;padding:8px 12px;border-radius:10px;border:0;background:linear-gradient(135deg,#7c3aed,#10b981);color:#fff;cursor:pointer;justify-self:start}",
    ".ai-adm .muted{color:var(--text2,#94a3b8);font-size:11.5px}"
  ].join("\n");

  var SPARK = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>';
  var I_SEND = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  var I_NEW = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
  var I_X = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var I_GEAR = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';

  var ui = {}, msgs = [], busy = false, status = null, built = false, adminView = false;
  var HELLO_SUGG_AR = ["إيه أكتر 10 منتجات بتبيع الشهر ده؟", "مين التجار اللي الـ GMV بتاعهم وقع عن الشهر اللي فات؟", "فيه منتجات بتبيع وقربت تخلص من الستوك؟"];
  var HELLO_SUGG_EN = ["Top 10 products by GMV this month", "Which categories dropped vs last month?", "Fast sellers with low DOH"];

  function build() {
    if (built) return; built = true;
    var st = el("style"); st.textContent = CSS; document.head.appendChild(st);
    // rail button (top of the rail, under the logo) — the glass tooltip reads its text
    var sb = $(".sidebar"), brand = $(".sidebar-brand");
    ui.rail = el("a", "nav-item ai-rail", '<span class="nav-icon">' + SPARK + "</span>Ask Center Control · Ctrl J");
    ui.rail.id = "navAsk"; ui.rail.href = "#"; ui.rail.setAttribute("role", "button"); ui.rail.style.display = "none";
    ui.rail.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); toggle(); }, true);
    if (sb) { if (brand && brand.parentNode === sb) brand.insertAdjacentElement("afterend", ui.rail); else sb.insertBefore(ui.rail, sb.firstChild); }
    ui.fab = el("button", "ai-fab", SPARK); ui.fab.type = "button"; ui.fab.title = "Ask Center Control"; ui.fab.addEventListener("click", function () { toggle(); });
    document.body.appendChild(ui.fab);

    ui.scrim = el("div", "ai-scrim"); ui.scrim.addEventListener("click", function () { toggle(false); });
    ui.panel = el("aside", "ai-panel"); ui.panel.setAttribute("aria-label", "Center Control AI");
    ui.panel.innerHTML =
      '<div class="ai-head"><div class="ai-av">' + SPARK + '</div><div class="ai-ttl"><b>Center Control AI</b><span><i class="ai-dot"></i><em class="ai-sub" style="font-style:normal">Ask anything about your dashboard</em></span></div>' +
      '<div class="ai-hb"><span class="ai-use" title="Questions left today">–</span>' + (isAdmin() ? '<button type="button" class="ai-gear" title="Limits & usage (admin)">' + I_GEAR + "</button>" : "") +
      '<button type="button" class="ai-new" title="New chat">' + I_NEW + '</button><button type="button" class="ai-close" title="Close (Esc)">' + I_X + "</button></div></div>" +
      '<div class="ai-ctx"></div><div class="ai-body" aria-live="polite"></div><div class="ai-sug"></div>' +
      '<div class="ai-in"><textarea rows="1" dir="auto" placeholder="Ask about products, merchants, stock, CM3…  (Enter to send)"></textarea><button type="button" class="ai-send" title="Send">' + I_SEND + "</button></div>" +
      '<div class="ai-foot">AI can make mistakes — check important numbers on the page.</div>';
    document.body.appendChild(ui.scrim); document.body.appendChild(ui.panel);
    ui.body = $(".ai-body", ui.panel); ui.ctx = $(".ai-ctx", ui.panel); ui.sug = $(".ai-sug", ui.panel); ui.ta = $("textarea", ui.panel);
    ui.send = $(".ai-send", ui.panel); ui.use = $(".ai-use", ui.panel); ui.dot = $(".ai-dot", ui.panel); ui.sub = $(".ai-sub", ui.panel);
    $(".ai-close", ui.panel).addEventListener("click", function () { toggle(false); });
    $(".ai-new", ui.panel).addEventListener("click", function () { if (busy) return; msgs = []; adminView = false; hello(); });
    var g = $(".ai-gear", ui.panel); if (g) g.addEventListener("click", function () { if (busy) return; adminView = !adminView; if (adminView) showAdmin(); else hello(); });
    ui.send.addEventListener("click", function () { ask(ui.ta.value); });
    ui.ta.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(ui.ta.value); } });
    ui.ta.addEventListener("input", function () { ui.ta.style.height = "auto"; ui.ta.style.height = Math.min(120, ui.ta.scrollHeight) + "px"; });
    document.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "j" || e.key === "J")) { if (!usable()) return; e.preventDefault(); toggle(); }
      else if (e.key === "Escape" && ui.panel.classList.contains("show")) toggle(false);
    });
    hello();
  }
  function usable() { return !!session() && !merchantScoped() && !!status && (status.on || isAdmin()); }
  function setVisible() {
    var ok = usable();
    if (ui.rail) ui.rail.style.display = ok ? "" : "none";
    if (ui.fab) ui.fab.classList.toggle("ai-ok", ok);
    if (!ok && ui.panel) toggle(false);
  }
  function toggle(force) {
    var show = force === undefined ? !ui.panel.classList.contains("show") : !!force;
    ui.panel.classList.toggle("show", show); ui.scrim.classList.toggle("show", show);
    if (show) { renderCtx(); refreshStatus(); setTimeout(function () { ui.ta.focus(); }, 60); }
  }
  function renderCtx() {
    var chips = [], pg = currentPage(), m = $("#monthSelect"), L = latestTs();
    if (pg) chips.push("📍 " + pg);
    if (m && m.value) chips.push("📅 " + m.value);
    if (L) chips.push("Data until " + niceDay(L));
    if (!canCm3()) chips.push("CM3 hidden for your role");
    ui.ctx.innerHTML = chips.map(function (c) { return "<span>" + esc(c) + "</span>"; }).join("");
  }
  function currentPage() {
    var h1 = $(".topbar-title h1"), t = h1 ? h1.textContent.trim() : "";
    var on = Array.prototype.filter.call(document.querySelectorAll("#twTabs .tw-tab.on"), function (e) { return e.offsetWidth > 0; });
    var tab = on.length ? on[on.length - 1].textContent.trim() : "";
    return (tab && t && tab !== t ? t + " › " + tab : (tab || t)).slice(0, 80);
  }
  function renderUse() {
    if (!ui.use || !status) return;
    var r = status.remaining || {}, l = status.limits || {};
    if (!status.on) { ui.use.textContent = "off"; ui.use.className = "ai-use out"; ui.use.title = status.reason || "Not available"; }
    else { ui.use.textContent = (r.questions != null ? r.questions : "–") + " / " + (l.questions != null ? l.questions : "–"); ui.use.title = "Questions left today (resets at midnight, Cairo)"; ui.use.className = "ai-use" + (r.questions === 0 || r.usd === 0 ? " out" : r.questions <= 5 ? " low" : ""); }
    ui.dot.classList.toggle("off", !status.on);
    ui.sub.textContent = status.on ? "Ask anything about your dashboard" : (status.reason || "Not available");
  }
  function refreshStatus() {
    var base = workerUrl(); if (!base || !session()) return Promise.resolve();
    return fetch(base + "?action=aiUsage", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.success) { status = j; renderUse(); setVisible(); }
    }).catch(function () {});
  }

  function hello() {
    ui.body.innerHTML = ""; var s = session(), first = s && (s.name || "").split(/\s+/)[0];
    var h = el("div", "ai-hello", "<b>" + (first ? "Hi " + esc(first) + " 👋" : "Hi 👋") + "</b><span>Ask about sales, merchants, products, stock" + (canCm3() ? ", CM3" : "") + " — in Arabic or English. I read the same data you see on the dashboard.</span>");
    ui.body.appendChild(h);
    if (status && !status.on) ui.body.appendChild(el("div", "ai-m bot", '<div class="ai-b ai-err">' + esc(status.reason || "The assistant is not available.") + (isAdmin() ? "<br><small>" + esc(status.detail || "") + " Admin: open ⚙ for settings.</small>" : "") + "</div>"));
    setSuggest(HELLO_SUGG_AR.concat(HELLO_SUGG_EN).slice(0, 4));
  }
  function setSuggest(list) {
    ui.sug.innerHTML = "";
    (list || []).slice(0, 4).forEach(function (q) { var b = el("button", null, esc(q)); b.type = "button"; b.dir = "auto"; b.addEventListener("click", function () { ask(q); }); ui.sug.appendChild(b); });
  }
  function scroll() { ui.body.scrollTop = ui.body.scrollHeight; }

  // ---- tiny markdown → HTML (paragraphs, lists, tables, **bold**, `code`, ### headings)
  function inline(s) {
    return esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>");
  }
  var NUMRE = /^[\s(+\-−]*[\d.,]+\s*(%|K|M|EGP|ج)?\)?\s*$/i;
  function md(text) {
    var lines = String(text || "").replace(/\r/g, "").split("\n"), out = [], i = 0;
    while (i < lines.length) {
      var ln = lines[i];
      if (/^\s*\|.*\|\s*$/.test(ln)) {
        var tb = []; while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) tb.push(lines[i++]);
        var cells = tb.map(function (l) { return l.trim().replace(/^\||\|$/g, "").split("|").map(function (c) { return c.trim(); }); });
        var head = cells[0], body = cells.slice(1).filter(function (r) { return !r.every(function (c) { return /^:?-{2,}:?$/.test(c); }); });
        var numCol = head.map(function (h, ci) { return body.length > 0 && body.every(function (r) { return !r[ci] || NUMRE.test(r[ci].replace(/\*\*/g, "")); }); });
        var h = '<div class="ai-tw"><table class="ai-tbl"><thead><tr>' + head.map(function (c, ci) { return '<th class="' + (numCol[ci] ? "n" : "") + '">' + inline(c) + "</th>"; }).join("") + "</tr></thead><tbody>" +
          body.map(function (r) { return "<tr>" + head.map(function (x, ci) { return '<td class="' + (numCol[ci] ? "n" : "") + '" dir="auto">' + inline(r[ci] || "") + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>";
        out.push(h + '<button type="button" class="ai-xl">⬇ Export</button>');
        continue;
      }
      if (/^\s*([-*•]|\d+[.)])\s+/.test(ln)) {
        var ordered = /^\s*\d+[.)]/.test(ln), items = [];
        while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ""));
        out.push((ordered ? "<ol>" : "<ul>") + items.map(function (t) { return "<li>" + inline(t) + "</li>"; }).join("") + (ordered ? "</ol>" : "</ul>"));
        continue;
      }
      if (/^\s*#{1,6}\s+/.test(ln)) { out.push("<h4>" + inline(ln.replace(/^\s*#{1,6}\s+/, "")) + "</h4>"); i++; continue; }
      if (!ln.trim()) { i++; continue; }
      var para = []; while (i < lines.length && lines[i].trim() && !/^\s*(\||[-*•]\s|\d+[.)]\s|#{1,6}\s)/.test(lines[i])) para.push(lines[i++]);
      if (!para.length) { para.push(lines[i++]); }
      out.push("<p>" + para.map(inline).join("<br>") + "</p>");
    }
    return out.join("");
  }
  function exportTable(tbl) {
    var data = Array.prototype.map.call(tbl.querySelectorAll("tr"), function (tr) { return Array.prototype.map.call(tr.children, function (c) { var t = c.textContent.trim(), n = t.replace(/[,\s]|EGP/gi, ""); return /^-?\d+(\.\d+)?$/.test(n) ? +n : t; }); });
    var name = "center-control-ai-" + ymd(Date.now());
    if (window.XLSX && XLSX.utils) { var wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), "AI"); XLSX.writeFile(wb, name + ".xlsx"); return; }
    var csv = "﻿" + data.map(function (r) { return r.map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(","); }).join("\n");
    var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); a.download = name + ".csv"; document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  // ---- history sent to the Worker: the last KEEP_QUESTIONS questions, starting at a question
  function trimmed() {
    var starts = []; msgs.forEach(function (m, i) { if (m.role === "user" && (typeof m.content === "string" || m.content.some(function (b) { return b.type === "text"; }))) starts.push(i); });
    var from = starts.length > KEEP_QUESTIONS ? starts[starts.length - KEEP_QUESTIONS] : 0;
    return msgs.slice(from);
  }
  function toolNames() { return Object.keys(TOOLS); }
  function call(qid) {
    var base = workerUrl();
    var ctx = { page: currentPage(), month: ($("#monthSelect") || {}).value || "", dataUntil: latestTs() ? ymd(latestTs()) : "", hidden: canCm3() ? [] : ["cm3", "cm3Pct"] };
    return fetch(base + "?action=aiChat", { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ qid: qid, messages: trimmed(), tools: toolNames(), ctx: ctx }) })
      .then(function (r) { return r.json().catch(function () { return { success: false, message: "HTTP " + r.status }; }); });
  }

  function ask(text) {
    text = String(text || "").trim(); if (!text || busy) return;
    if (adminView) { adminView = false; ui.body.innerHTML = ""; }
    if (!rows().length) { ui.body.appendChild(el("div", "ai-m bot", '<div class="ai-b ai-err">The data has not loaded yet — wait a few seconds and try again.</div>')); scroll(); return; }
    var hi = $(".ai-hello", ui.body); if (hi) hi.remove();
    ui.ta.value = ""; ui.ta.style.height = "auto"; setSuggest([]);
    var um = el("div", "ai-m user"); var ub = el("div", "ai-b"); ub.dir = "auto"; ub.textContent = text; um.appendChild(ub); ui.body.appendChild(um);
    var bm = el("div", "ai-m bot"), steps = el("div", "ai-steps"), bubble = el("div", "ai-b"); bubble.dir = "auto";
    steps.style.display = "none"; bm.appendChild(steps); ui.body.appendChild(bm);
    var think = el("div", "ai-step run", "<b>●</b>Thinking…"); steps.appendChild(think); steps.style.display = "";
    scroll();
    var mark = msgs.length, qid = rid(), ctx = { actions: [], sources: {}, seen: {} }, stepEls = {};
    msgs.push({ role: "user", content: text });
    busy = true; ui.send.disabled = true;

    function fail(msg, j) {
      msgs.length = mark; busy = false; ui.send.disabled = false; think.remove();
      if (!steps.children.length) steps.remove();
      bubble.innerHTML = '<span class="ai-err">' + esc(msg) + "</span>"; bm.appendChild(bubble);
      if (j && j.remaining) { status = status || {}; status.remaining = j.remaining; renderUse(); }
      scroll();
    }
    function round() {
      call(qid).then(function (j) {
        if (!j || !j.success) return fail(((j && j.message) || "Something went wrong.") + (isAdmin() && j && j.detail && j.detail !== j.message ? " (" + j.detail + ")" : ""), j);
        if (status) { status.remaining = j.remaining; status.limits = j.limits || status.limits; renderUse(); }
        var content = j.content || [];
        msgs.push({ role: "assistant", content: content });
        var uses = content.filter(function (b) { return b.type === "tool_use"; });
        if (j.stop_reason === "tool_use" && uses.length) {
          var results = uses.map(function (b, bi) {
            var label0 = stepText(b.name, b.input);
            var label = label0, sig = b.name + ":" + JSON.stringify(b.input || {});
            var out, err = false;
            if (bi >= 6) { out = { error: "Too many calls in one step — use the results you already have." }; err = true; }
            else if (ctx.seen[sig]) out = { note: "Same call as before (same tool, same input) — the result is above. Do not repeat it; answer with what you have." };
            else {
              ctx.seen[sig] = 1;
              try { var fn = TOOLS[b.name]; if (!fn) throw new Error("Unknown tool."); out = fn(b.input || {}, ctx); if (out && out.source) ctx.sources[out.source] = 1; if (out && out.ok === false) err = true; }
              catch (e) { out = { error: String(e && e.message || e) }; err = true; }
            }
            // one line per distinct step, "×N" when the model repeats itself
            var st = stepEls[label];
            if (st) { st.n++; st.el.querySelector("em").textContent = " ×" + st.n; }
            else { var e2 = el("div", "ai-step" + (err ? " err" : ""), "<b>" + (err ? "✕" : "✓") + "</b>" + esc(label) + "<em style=\"font-style:normal;opacity:.7\"></em>"); stepEls[label] = { el: e2, n: 1 }; steps.insertBefore(e2, think); }
            return Promise.resolve(out).catch(function (e) { err = true; return { error: String(e && e.message || e) }; }).then(function (o) {
              if (o && o.source) ctx.sources[o.source] = 1;
              var s = JSON.stringify(o); if (s.length > RESULT_MAX) s = s.slice(0, RESULT_MAX) + "…(cut — ask for fewer rows / fields)";
              return { type: "tool_result", tool_use_id: b.id, content: s, is_error: err };
            });
          });
          scroll();
          Promise.all(results).then(function (arr) {
            if (ctx.opened && !ui.panel.classList.contains("show")) toggle(true);   // read_page opened another page: bring the chat back
            msgs.push({ role: "user", content: arr }); round();
          });
          return;
        }
        // final answer
        busy = false; ui.send.disabled = false; think.remove(); if (!steps.children.length) steps.remove();
        var txt = content.filter(function (b) { return b.type === "text"; }).map(function (b) { return b.text; }).join("\n\n");
        var sug = []; txt = txt.replace(/<<\s*suggest\s*:([\s\S]*?)>>/i, function (m0, g) { sug = g.split("|").map(function (x) { return x.trim(); }).filter(Boolean); return ""; }).trim();
        bubble.innerHTML = md(txt || "(no answer)");
        Array.prototype.forEach.call(bubble.querySelectorAll(".ai-xl"), function (b) { b.addEventListener("click", function () { var t = b.previousElementSibling && b.previousElementSibling.querySelector("table"); if (t) exportTable(t); }); });
        if (ctx.actions.length) {
          var act = el("div", "ai-act");
          ctx.actions.slice(0, 4).forEach(function (a) { var b = el("button", null, esc(a.label) + " ›"); b.type = "button"; b.addEventListener("click", function () { toggle(false); openPage(a.id); }); act.appendChild(b); });
          bubble.appendChild(act);
        }
        var srcs = Object.keys(ctx.sources); if (srcs.length) bubble.appendChild(el("div", "ai-src", "Source: " + esc(srcs.slice(0, 3).join(" · "))));
        // 👍 / 👎 — a 👎 lands in the admin's list (⚙) with the question and the answer, to teach the assistant what it missed
        var fb = el("div", "ai-fb", '<button type="button" title="Good answer">👍</button><button type="button" title="Wrong or not helpful — the admin will see it">👎</button><span></span>');
        Array.prototype.forEach.call(fb.querySelectorAll("button"), function (btn, i) {
          btn.addEventListener("click", function () {
            var v = i === 0 ? 1 : -1; fb.querySelectorAll("button").forEach(function (x) { x.disabled = true; x.classList.toggle("on", x === btn); });
            fetch(workerUrl() + "?action=aiFeedback", { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ qid: qid, v: v, answer: txt.slice(0, 1500) }) })
              .then(function () { fb.querySelector("span").textContent = v > 0 ? "Thanks" : "Noted — sent to the admin"; }).catch(function () {});
          });
        });
        bubble.appendChild(fb);
        bm.appendChild(bubble); setSuggest(sug); scroll();
      }).catch(function (e) { fail("Could not reach the server (" + (e && e.message || e) + ")."); });
    }
    round();
  }

  // ======================================================================== admin view (⚙)
  // Workers AI models that can call tools — × = how fast they use the free daily allowance compared with GLM 4.7 Flash
  var WAI_CHOICES = [
    ["@cf/zai-org/glm-4.7-flash", "GLM 4.7 Flash — 1× (default, most questions)"],
    ["@cf/qwen/qwen3-30b-a3b-fp8", "Qwen3 30B — ~1×"],
    ["@cf/google/gemma-4-26b-a4b-it", "Gemma 4 26B — ~1.6×"],
    ["@cf/openai/gpt-oss-20b", "GPT-OSS 20B — ~3×"],
    ["@cf/meta/llama-4-scout-17b-16e-instruct", "Llama 4 Scout — ~4.5×"],
    ["@cf/openai/gpt-oss-120b", "GPT-OSS 120B — ~6× (smartest, fewest questions)"],
    ["@cf/mistralai/mistral-small-3.1-24b-instruct", "Mistral Small 3.1 — ~6×"]
  ];
  function showAdmin() {
    setSuggest([]); ui.body.innerHTML = '<div class="ai-adm"><div class="muted">Loading…</div></div>';
    var t = TC(); if (!t || !t.wfetch) return;
    t.wfetch("aiAdmin", { admin: true, timeout: 20000 }).then(function (j) { renderAdmin(j); }).catch(function (e) { ui.body.innerHTML = '<div class="ai-adm"><div class="ai-err">' + esc(e.message || e) + "</div><div class=\"muted\">The admin key is needed (Control › Settings).</div></div>"; });
  }
  function renderAdmin(j) {
    var c = j.config || {}, usd = function (v) { return "$" + (Math.round((+v || 0) * 100) / 100).toFixed(2); };
    var usersTxt = Object.keys(c.users || {}).map(function (e) { var u = c.users[e]; return e + (u.off ? " off" : "") + (u.daily != null ? " questions=" + u.daily : "") + (u.usd != null ? " usd=" + u.usd : ""); }).join("\n");
    var h = '<div class="ai-adm">' +
      "<h5>Engine</h5>" +
      '<div class="muted">Now answering: <b>' + (j.provider === "workers" ? "Cloudflare Workers AI" + (j.freeAccount ? " — separate account ✓" : " — this Worker's account") : j.provider === "anthropic" ? "Claude (API key)" : "none") + "</b>" +
      (j.provider === "workers" ? " · used today: " + (j.neuronsToday || 0).toLocaleString() + " / " + (c.wDailyNeurons || 0).toLocaleString() + " neurons (Cloudflare gives 10,000 / day, resets 00:00 UTC)" : "") + "</div>" +
      (j.workersBound ? "" : '<div class="ai-err">Workers AI is not bound — add <code>[ai] binding = "AI"</code> to wrangler.toml and deploy.</div>') +
      '<div class="row"><label>Engine</label><select data-k="provider"><option value="auto">Auto (Claude if key, else Workers AI)</option><option value="workers">Cloudflare Workers AI</option><option value="anthropic">Claude (API key' + (j.keySet ? "" : " — not set") + ')</option></select></div>' +
      '<div class="row"><label>Workers AI model</label><select data-k="wModelSel">' + WAI_CHOICES.map(function (m) { return '<option value="' + m[0] + '">' + esc(m[1]) + "</option>"; }).join("") + '<option value="other">Other (type the id)…</option></select></div>' +
      '<div class="row ai-wother" style="display:none"><label>Model id</label><input type="text" data-k="wModel" dir="ltr" placeholder="@cf/…"></div>' +
      '<div class="muted">Smaller × = more questions a day from the daily allowance. Better answers usually cost more ×.</div>' +
      '<div class="row"><label>Neurons / day (stop at)</label><input type="number" min="0" max="10000" step="100" data-k="wDailyNeurons"></div>' +
      "<h5>Limits</h5>" +
      '<div class="row"><label>Assistant on</label><select data-k="enabled"><option value="1">On</option><option value="0">Off</option></select></div>' +
      '<div class="row"><label>Questions / person / day</label><input type="number" min="0" data-k="userDaily"></div>' +
      '<div class="row"><label>$ / person / day</label><input type="number" min="0" step="0.1" data-k="userDailyUsd"></div>' +
      '<div class="row"><label>$ / whole team / day</label><input type="number" min="0" step="1" data-k="dailyUsd"></div>' +
      '<div class="row"><label>Tool rounds / question</label><input type="number" min="1" max="12" data-k="maxRounds"></div>' +
      '<div class="row"><label>Claude model</label><input type="text" data-k="model" dir="ltr"></div>' +
      '<div class="row"><label>Price $ / 1M tokens in · out</label><div style="display:flex;gap:6px"><input type="number" step="0.01" data-k="priceIn"><input type="number" step="0.01" data-k="priceOut"></div></div>' +
      '<label>Roles allowed (comma separated, empty = all staff)</label><input type="text" data-k="roles">' +
      '<label>Per person (one per line: <code>email off</code> or <code>email questions=50 usd=3</code>)</label><textarea rows="3" data-k="users" dir="ltr"></textarea>' +
      '<button type="button" class="btn">Save</button><div class="muted ai-saved"></div>' +
      "<h5>Last 7 days</h5>" +
      '<div class="ai-tw"><table class="ai-tbl"><thead><tr><th>Day</th><th class="n">People</th><th class="n">Questions</th><th class="n">Cost</th></tr></thead><tbody>' +
      (j.days || []).map(function (d) { return "<tr><td>" + esc(d.day) + '</td><td class="n">' + d.people + '</td><td class="n">' + d.turns + '</td><td class="n">' + usd(d.usd) + "</td></tr>"; }).join("") + "</tbody></table></div>" +
      "<h5>Per person</h5>" +
      '<div class="ai-tw"><table class="ai-tbl"><thead><tr><th>Person</th><th class="n">Today</th><th class="n">Today $</th><th class="n">7d</th><th class="n">7d $</th></tr></thead><tbody>' +
      (j.users || []).map(function (u) { return "<tr><td>" + esc(u.email) + '</td><td class="n">' + u.turns_today + '</td><td class="n">' + usd(u.usd_today) + '</td><td class="n">' + u.turns_7d + '</td><td class="n">' + usd(u.usd_7d) + "</td></tr>"; }).join("") + "</tbody></table></div>" +
      "<h5>Answers marked 👎 (" + (j.flagged || []).length + ")</h5>" +
      ((j.flagged || []).length ? '<button type="button" class="btn ai-copyflag" style="padding:5px 10px;font-size:11.5px">Copy all (to send them for improvement)</button>' +
        '<div class="ai-tw"><table class="ai-tbl"><thead><tr><th>When</th><th>Who</th><th>Question</th></tr></thead><tbody>' +
        j.flagged.slice(0, 30).map(function (r) { return "<tr><td>" + esc(new Date(r.at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })) + "</td><td>" + esc(String(r.email).split("@")[0]) + '</td><td dir="auto" style="font-weight:400">' + esc(r.q) + "</td></tr>"; }).join("") + "</tbody></table></div>"
        : '<div class="muted">None yet.</div>') +
      "<h5>Last questions</h5>" +
      '<div class="ai-tw"><table class="ai-tbl"><thead><tr><th>When</th><th>Who</th><th>Question</th><th class="n">$</th></tr></thead><tbody>' +
      (j.recent || []).slice(0, 50).map(function (r) { return "<tr><td>" + esc(new Date(r.at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })) + "</td><td>" + esc(String(r.email).split("@")[0]) + '</td><td dir="auto" style="font-weight:400">' + esc(r.q) + '</td><td class="n">' + usd(r.usd) + "</td></tr>"; }).join("") + "</tbody></table></div></div>";
    ui.body.innerHTML = h;
    var f = function (k) { return ui.body.querySelector('[data-k="' + k + '"]'); };
    f("enabled").value = c.enabled === false ? "0" : "1";
    ["provider", "wModel", "wDailyNeurons", "userDaily", "userDailyUsd", "dailyUsd", "maxRounds", "model", "priceIn", "priceOut"].forEach(function (k) { f(k).value = c[k] != null ? c[k] : ""; });
    f("roles").value = (c.roles || []).join(", "); f("users").value = usersTxt;
    var known = WAI_CHOICES.some(function (m) { return m[0] === c.wModel; });
    f("wModelSel").value = known ? c.wModel : "other";
    var other = ui.body.querySelector(".ai-wother"), syncOther = function () { other.style.display = f("wModelSel").value === "other" ? "" : "none"; };
    f("wModelSel").addEventListener("change", syncOther); syncOther();
    var cf = ui.body.querySelector(".ai-copyflag");
    if (cf) cf.addEventListener("click", function () {
      var txt = (j.flagged || []).map(function (r, i) { return (i + 1) + ") [" + r.at.slice(0, 16).replace("T", " ") + "] " + (r.page ? "(" + r.page + ") " : "") + r.q + "\n   tools: " + (r.tools || "-") + "\n   answer: " + String(r.answer || "").replace(/\s+/g, " ").slice(0, 400); }).join("\n\n");
      try { navigator.clipboard.writeText(txt).then(function () { cf.textContent = "Copied ✓"; }); } catch (e) {}
    });
    ui.body.querySelector(".btn:not(.ai-copyflag)").addEventListener("click", function () {
      var users = {};
      f("users").value.split("\n").forEach(function (ln) {
        var p = ln.trim().split(/\s+/); if (!p[0] || p[0].indexOf("@") < 0) return; var o = {};
        p.slice(1).forEach(function (x) { if (x === "off") o.off = true; var m = /^(questions|daily|usd)=([\d.]+)$/.exec(x); if (m) o[m[1] === "usd" ? "usd" : "daily"] = +m[2]; });
        users[p[0].toLowerCase()] = o;
      });
      var body = { provider: f("provider").value, wModel: f("wModelSel").value === "other" ? f("wModel").value.trim() : f("wModelSel").value, wDailyNeurons: +f("wDailyNeurons").value, enabled: f("enabled").value === "1", userDaily: +f("userDaily").value, userDailyUsd: +f("userDailyUsd").value, dailyUsd: +f("dailyUsd").value, maxRounds: +f("maxRounds").value, model: f("model").value.trim(), priceIn: +f("priceIn").value, priceOut: +f("priceOut").value, roles: f("roles").value.split(",").map(function (x) { return x.trim(); }).filter(Boolean), users: users };
      var saved = ui.body.querySelector(".ai-saved"); saved.textContent = "Saving…";
      TC().wfetch("aiConfigSave", { body: JSON.stringify(body), timeout: 20000 }).then(function () { saved.textContent = "Saved ✓"; refreshStatus(); }).catch(function (e) { saved.textContent = "Not saved: " + (e.message || e); });
    });
  }

  // ======================================================================== boot
  function boot() {
    if (!session() || merchantScoped()) { setTimeout(function () { if (session() && !merchantScoped() && !built) boot(); }, 4000); return; }
    build(); refreshStatus();
    setInterval(function () { if (document.visibilityState === "visible" && built) refreshStatus(); }, 10 * 60 * 1000);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 1200); });
  else setTimeout(boot, 1200);
  window.CenterControlAI = { open: function () { if (built) toggle(true); }, tools: TOOLS, _period: resolvePeriod };
})();
