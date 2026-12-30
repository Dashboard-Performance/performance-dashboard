/* OOS feed (v1.18.22) — sends the raw data of the "OOS Availability" Google Sheet; every number there is a formula.
   Tabs written by the Apps Script (action oos_rows):
     Demand : SKU | Product | Category | Confirmed GMV 30d | one column per day (last 30 days up to yesterday) = confirmed pieces | COGS (v1.18.26, unit cost)
              — single SKUs overall: a bundle's pieces are split into its singles × quantity, its GMV by COGS weight
              (buildDebundleProductMap, the same split as the rest of the dashboard). Only SKUs with ≥ 1 confirmed piece.
     Stock  : SKU | Stock now (live warehouse stock, v1.18.26; this morning's archive only as a fallback) | one column per day (the same 30 days, morning stock) — Stock_Archive = Good item.
     Supply Data (v1.18.62): SKU | Provision (Y = in the Tracking-SKU's tab) | Confirmed | Delivered | NDR % | CM3 | CM3 % — every SKU of Demand,
              the last 30 MATURED days (they end at the CM3 cutoff, so nothing restarts at zero on the 1st of the month). Same split and
              definitions as Commercial → Analyst / Single: set that page's date range to the days in the tab's note to see the same numbers.
   Sent from any page of the dashboard, at most once an hour per browser (first check 3 min after the page opens).
   Console: TaagerOosFeed.send() sends now. */
(function () {
  "use strict";
  var DAYS = 30, S = { sentAt: 0, last: null, msg: "" };
  function pad(n) { return String(n).padStart(2, "0"); }
  function dk(ts) { var d = new Date(ts); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function dnum(k) { var p = k.split("-"); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }
  function kOf(n) { var d = new Date(n * 864e5); return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()); }
  function monthLabel(n) { var d = new Date(n * 864e5); return new Date(d.getUTCFullYear(), d.getUTCMonth(), 1).toLocaleString("en-US", { month: "long", year: "numeric" }); }
  function st() { try { return state; } catch (e) { return null; } }
  function H() { try { return hist; } catch (e) { return null; } }
  var PACK = /gomla/i, PACK_NAME = /^\s*(box\s*c\d|warranty card)/i;

  // v1.18.62 — the Provision list (Tracking-SKU's tab), loaded once by app.js (cm3ProvLoad). null = still loading, false = could not be read.
  var PV = { set: null, tries: 0, busy: false };
  function provision() {
    if (PV.set) return PV.set;
    if (typeof cm3ProvLoad !== "function" || PV.tries >= 3) return false;
    if (!PV.busy) {
      PV.busy = true; PV.tries++;
      cm3ProvLoad().then(function (set) { if (set && set.size) PV.set = set; }).catch(function (e) { console.warn("[OOS feed] Provision list: " + ((e && e.message) || e)); })
        .then(function () { PV.busy = false; });
    }
    return null;
  }
  // v1.18.62 — per single SKU over the last 30 matured days: confirmed, delivered, NDR % (delivered ÷ placed pieces), CM3 and CM3 % (÷ delivered GMV)
  function perf(s, pm, skus, yN, prov) {
    var po = s.productOnlyRows || [], rows = po.length ? po : (s.allParsedRowsFull || s.allParsedRows || []);
    var newest = 0; rows.forEach(function (r) { if (r.timestamp > newest) newest = r.timestamp; });
    if (!newest) return null;
    var lag = typeof CM3_LAG_DAYS !== "undefined" ? CM3_LAG_DAYS : 5, to = Math.min(dnum(dk(newest)), yN) - lag, from = to - 29;
    var acc = new Map(), oldest = Infinity, anyCm3 = false;
    rows.forEach(function (r) {
      if (!r.sku || !r.timestamp) return;
      var n = dnum(dk(r.timestamp)); if (n < oldest) oldest = n; if (n < from || n > to) return;
      (pm.get(r.sku) || [{ singleId: r.sku, quantity: 1, cogsWeight: 1 }]).forEach(function (mp) {
        var q = mp.quantity || 1, w = mp.cogsWeight == null ? 1 : mp.cogsWeight, a = acc.get(mp.singleId);
        if (!a) { a = { p: 0, c: 0, d: 0, cm: 0, g: 0 }; acc.set(mp.singleId, a); }
        a.p += (+r.placedPieces || 0) * q; a.c += (+r.confirmedPieces || 0) * q; a.d += (+r.deliveredPieces || 0) * q;
        a.cm += (+r.cm3 || 0) * w; a.g += (+r.deliveredGmv || 0) * w; if (r.cm3) anyCm3 = true;
      });
    });
    if (!anyCm3) return null;   // CM3 did not load: keep what the sheet has
    return { from: kOf(Math.max(from, oldest)), to: kOf(to), provision: prov.size, rows: skus.map(function (id) {
      var a = acc.get(id) || { p: 0, c: 0, d: 0, cm: 0, g: 0 };
      return [id, prov.has(id) ? "Y" : "", Math.round(a.c), Math.round(a.d), a.p > 0 ? Math.round(a.d / a.p * 1000) / 10 : 0, Math.round(a.cm), a.g > 0 ? Math.round(a.cm / a.g * 1000) / 10 : 0];
    }) };
  }

  function build() {
    var s = st(); if (!s) return { wait: "no state" };
    var sales = s.allParsedRowsFull || s.allParsedRows || [], inv = s.weeklyInventoryRows || [];
    if (!sales.length || !(s.debundleMap || []).length || !inv.length) return { wait: "data not loaded" };
    if (typeof buildDebundleProductMap !== "function") return { wait: "app.js not loaded" };
    var prov = provision(); if (prov === null) return { wait: "loading the Provision list" };
    var yN = dnum(dk(Date.now())) - 1, fromN = yN - DAYS + 1, days = [];
    for (var n = fromN; n <= yN; n++) days.push(n);

    // days before the Match API start come from the history tab
    var matchStartN = Infinity; sales.forEach(function (r) { if (r.timestamp) { var n2 = dnum(dk(r.timestamp)); if (n2 < matchStartN) matchStartN = n2; } });
    var histRows = [], h = H();
    if (fromN < matchStartN && h) {
      var labels = []; for (var m = fromN; m < matchStartN; m++) { var L = monthLabel(m); if (labels.indexOf(L) < 0) labels.push(L); }
      for (var i = 0; i < labels.length; i++) {
        var L2 = labels[i];
        if (h.rows.has(L2)) histRows = histRows.concat(h.rows.get(L2) || []);
        else if (h.months.indexOf(L2) >= 0) { try { histLoadMonth(L2); } catch (e) {} return { wait: "loading " + L2 }; }
      }
    }

    var dbm = buildDebundleProductMap(s.debundleMap, s.cogsMap), pm = dbm.productMap, singleNames = dbm.singlesList;
    var acc = new Map(), names = new Map(), cats = new Map();
    function add(r, n2) {
      var cp = +r.confirmedPieces || 0, gmv = +r.confirmedGmv || 0; if (!cp && !gmv) return;
      var idx = n2 - fromN, maps = pm.get(r.sku) || [{ singleId: r.sku, quantity: 1, cogsWeight: 1 }];
      if (maps.length === 1 && maps[0].singleId === r.sku) { if (r.productName && !names.has(r.sku)) names.set(r.sku, r.productName); if (r.category && !cats.has(r.sku)) cats.set(r.sku, r.category); }
      maps.forEach(function (mp) {
        var id = mp.singleId, a = acc.get(id); if (!a) { a = { pcs: new Array(DAYS).fill(0), gmv: 0 }; acc.set(id, a); }
        a.pcs[idx] += cp * (mp.quantity || 1);
        a.gmv += gmv * (mp.cogsWeight == null ? 1 : mp.cogsWeight);
      });
    }
    sales.forEach(function (r) { if (!r.timestamp) return; var n2 = dnum(dk(r.timestamp)); if (n2 >= fromN && n2 <= yN) add(r, n2); });
    histRows.forEach(function (r) { if (!r.timestamp) return; var n2 = dnum(dk(r.timestamp)); if (n2 >= fromN && n2 <= yN && n2 < matchStartN) add(r, n2); });

    // stock archive (morning) — one column per day + this morning
    var cols = (s.weeklyInventoryDateCols || []).map(function (c) { return { label: c.label, n: dnum(dk(c.ts)) }; });
    var byN = new Map(); cols.forEach(function (c) { byN.set(c.n, c.label); });
    var todayLabel = byN.get(yN + 1) || null, lastCol = cols.reduce(function (b, c) { return !b || c.n > b.n ? c : b; }, null);
    var invBy = new Map(); inv.forEach(function (r) { invBy.set(r.sku, r); });

    // v1.18.26 — "Stock now" = the LIVE warehouse stock (WareHouse "Good item", read by the Worker every minute), not the
    // Stock_Archive column of today: that column is a snapshot taken once in the morning and can be half-loaded
    // (14-Dec: 07SB0099 169 vs 1,942 live). Archive only as a fallback when the live stock is not loaded.
    var live = new Map(); (s.debundleMap || []).forEach(function (r) { if (r && r.singleId && r.stock != null) live.set(r.singleId, +r.stock || 0); });
    var useLive = !!s.warehouseAt && live.size > 0, liveLbl = "";
    if (useLive) { var wd = new Date(s.warehouseAt); liveLbl = isNaN(wd) ? "live" : "live " + dk(wd.getTime()) + " " + pad(wd.getHours()) + ":" + pad(wd.getMinutes()); }
    var invMap = s.inventoryMap || {}, demand = [], stock = [];
    acc.forEach(function (a, sku) {
      var tot = a.pcs.reduce(function (x, y) { return x + y; }, 0); if (tot <= 0) return;
      var nm = names.get(sku) || singleNames.get(sku) || (invMap[sku] && invMap[sku].skuName) || "";
      var cat = cats.get(sku) || (invMap[sku] && (invMap[sku].category || invMap[sku].cat)) || "";
      if (PACK.test(cat) || PACK_NAME.test(nm)) return;
      // v1.18.26 — unit COGS of the single SKU (same as the dashboard: COGS map, Product API cost as a fallback) → Demand column AI
      var cg = (s.cogsMap && s.cogsMap.get ? +s.cogsMap.get(sku) || 0 : 0); if (!cg && typeof productApiCogs === "function") { try { cg = +productApiCogs(sku) || 0; } catch (e) {} }
      demand.push([sku, nm, cat ? cat.charAt(0).toUpperCase() + cat.slice(1).toLowerCase() : "", Math.round(a.gmv)].concat(a.pcs.map(function (v) { return Math.round(v * 100) / 100; })).concat([cg ? Math.round(cg * 100) / 100 : ""]));
      var ir = invBy.get(sku), get = function (lbl) { return lbl && ir ? (+ir.byDate.get(lbl) || 0) : (lbl ? 0 : ""); };
      var now = todayLabel ? get(todayLabel) : (lastCol ? get(lastCol.label) : "");
      if (useLive) now = live.has(sku) ? live.get(sku) : (invMap[sku] && invMap[sku].stock != null ? +invMap[sku].stock || 0 : now);
      stock.push([sku, now].concat(days.map(function (n2) { return get(byN.get(n2)); })));
    });
    demand.sort(function (x, y) { var a = 0, b = 0; for (var i = 4; i < x.length; i++) { a += x[i]; b += y[i]; } return b - a; });
    // a merchant-scoped view holds one merchant's rows only: no performance from it
    var scoped = false; try { scoped = !!(window.TowerCore && window.TowerCore.merchantScope && window.TowerCore.merchantScope()); } catch (e) {}
    var pf = prov && !scoped ? perf(s, pm, demand.map(function (r) { return r[0]; }), yN, prov) : null;
    return { perf: pf, days: days.map(kOf), demand: demand, stock: stock, stockNow: liveLbl || todayLabel || (lastCol && lastCol.label) || "" };
  }

  function send(manual) {
    var url = null; try { url = DATA_API_URL; } catch (e) {}
    if (!url) return Promise.resolve({ ok: false, error: "DATA_API_URL not configured" });
    var d = build(); if (d.wait) return Promise.resolve({ ok: false, wait: d.wait });
    S.sentAt = Date.now(); try { localStorage.setItem("oos:sent", String(S.sentAt)); } catch (e) {}
    return fetch(url, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "oos_rows", days: d.days, stockNow: d.stockNow, demand: d.demand, stock: d.stock, perf: d.perf }) })
      .then(function () { S.last = { at: new Date().toISOString(), skus: d.demand.length }; console.log("[OOS feed] sent " + d.demand.length + " SKUs × " + d.days.length + " days"); return { ok: true, skus: d.demand.length }; })
      .catch(function (e) { try { localStorage.removeItem("oos:sent"); } catch (x) {} return { ok: false, error: (e && e.message) || String(e) }; });
  }
  function due() {
    if (S.sentAt && Date.now() - S.sentAt < 3600e3) return false;
    try { if (Date.now() - (+localStorage.getItem("oos:sent") || 0) < 3600e3) return false; } catch (e) {}
    return true;
  }
  function tick() { try { if (!window.__TAAGER_NIGHTLY && due()) send(false); } catch (e) {} setTimeout(tick, 5 * 60e3); }
  // v1.18.23 — the body only (the nightly 00:00 refresh posts it from the Worker)
  function payload() { var d = build(); if (d.wait) return { wait: d.wait }; return { body: { action: "oos_rows", days: d.days, stockNow: d.stockNow, demand: d.demand, stock: d.stock, perf: d.perf } }; }
  window.TaagerOosFeed = { build: build, payload: payload, send: function () { return send(true); }, state: S };
  setTimeout(tick, 3 * 60e3);
})();
