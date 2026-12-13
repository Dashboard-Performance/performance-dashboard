/* Sheet feeds (v1.18.23)
   1) Commercial Plan → the "Inbound-sellthrough" Google Sheet, tab "Commercial Plan" (action commercial_plan_rows).
      Same numbers as Commercial → Commercial Plan (computeCommercialPlan, in-plan SKUs, Product API, ACM = All),
      month = the month of the last full day of data. D = days of that month up to the last full day.
        TARGET … MTD = daily target × D · AVG … DAILY = actual ÷ D · GAP DAILY = avg − daily target · GAP MTD = actual − MTD target
      v1.18.24: + TOP MERCHANT · MERCHANT ID · ACM · MERCHANT PLACED · CONTR % (the merchant with the most placed pieces this month).
      Sent from any page at most once an hour per browser (only when the top filters show that month, all ACMs, no date range).
   2) window.TaagerSheetFeeds.collect() — the three sheet bodies (Inbound Sellthrough, OOS, Commercial Plan) without sending them.
      The Worker's nightly 00:00 (Cairo) run opens the dashboard in a headless browser, calls it, posts each body to the
      Apps Script itself and records the answer (Worker action nightlyRefresh shows the log).
   Console: TaagerSheetFeeds.collect() · TaagerSheetFeeds.sendCommercial() */
(function () {
  "use strict";
  var ROBOT = !!window.__TAAGER_NIGHTLY, S = { sentAt: 0, last: null };
  function $(id) { return document.getElementById(id); }
  function pad(n) { return String(n).padStart(2, "0"); }
  function dk(ts) { var d = new Date(ts); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function st() { try { return state; } catch (e) { return null; } }
  function monthOf(ts) { return new Date(ts).toLocaleString("en-US", { month: "long", year: "numeric" }); }
  function r1(v) { return Math.round(v * 10) / 10; }
  function r2(v) { return Math.round(v * 100) / 100; }

  // switch a top filter (robot only) — the page reloads that month's targets through the normal "change" handler
  function setSel(id, v) {
    var el = $(id); if (!el) return false;
    for (var i = 0; i < el.options.length; i++) if (el.options[i].value === v) { el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); return true; }
    return false;
  }

  // v1.18.24 — top merchant per PRODUCT_ID this month (Match API / Main rows, same r.sku == PRODUCT_ID rule as the plan, no debundling):
  // the merchant with the most PLACED pieces from the 1st of the month to the last full day · share = its pieces ÷ all placed pieces of that SKU.
  function topMerchants(s, fromTs, toTs) {
    var rows = s.allParsedRowsFull || s.allParsedRows || [], by = new Map(), names = new Map(), acms = new Map(), out = new Map();
    rows.forEach(function (r) {
      if (!r.sku || !r.timestamp || r.timestamp < fromTs || r.timestamp >= toTs) return;
      var p = +r.placedPieces || 0; if (!p) return;
      var id = String(r.merchantId || "?"), m = by.get(r.sku); if (!m) { m = { tot: 0, m: new Map() }; by.set(r.sku, m); }
      m.tot += p; m.m.set(id, (m.m.get(id) || 0) + p);
      if (r.merchantName && !names.has(id)) names.set(id, r.merchantName);
      if (r.acmName && r.acmName !== "Unassigned" && !acms.has(id)) acms.set(id, r.acmName);
    });
    var info = s.merchantInfoMap; if (info && info.forEach) info.forEach(function (v, id) { id = String(id); if (v && v.merchantName && !names.has(id)) names.set(id, v.merchantName); if (v && v.acmName && v.acmName !== "Unassigned") acms.set(id, v.acmName); }); // the current ACM wins
    by.forEach(function (o, sku) {
      var best = null, bp = 0; o.m.forEach(function (p, id) { if (p > bp) { bp = p; best = id; } });
      if (best) out.set(String(sku), { id: best, name: names.get(best) || "", acm: acms.get(best) || "", pcs: bp, share: o.tot ? bp / o.tot : 0 });
    });
    return out;
  }

  function commercialPayload() {
    var s = st(); if (!s) return { wait: "no state" };
    if (typeof computeCommercialPlan !== "function" || typeof planProductRows !== "function") return { wait: "app.js not loaded" };
    if (!(s.debundleMap || []).length) return { wait: "debundle map not loaded" };
    if (!Object.keys(s.singleSkuTargets || {}).length) return { wait: "plan targets not loaded" };
    var all = planProductRows({ acm: "All" }); if (!all || !all.length) return { wait: "Product API not loaded" };
    var shift = typeof planDayShift === "function" ? planDayShift(all) : 0;
    var newest = 0; all.forEach(function (r) { if (r.timestamp > newest) newest = r.timestamp; });
    // last FULL day: Product API stops at yesterday (its newest day is full); Main runs until now (its newest day is partial)
    var lastFull = new Date(newest); lastFull.setHours(0, 0, 0, 0); if (!shift) lastFull.setDate(lastFull.getDate() - 1);
    var month = monthOf(lastFull.getTime());

    var ms = $("monthSelect"), acm = $("acmSelect");
    if (!ms) return { skip: "no month filter on this page" };
    if (ms.value !== month) { if (ROBOT && setSel("monthSelect", month)) return { wait: "switching the month to " + month }; return { skip: "the month picked is " + (ms.value || "All Months") + ", not " + month }; }
    if (acm && acm.value !== "All") { if (ROBOT && setSel("acmSelect", "All")) return { wait: "switching to all ACMs" }; return { skip: "an ACM is picked" }; }
    if (typeof getActiveDateRangeFilter === "function" && getActiveDateRangeFilter("commercialPlan")) return { skip: "a date range is set on Commercial Plan" };
    var TT = window.TowerTargets; if (TT && TT.keyForSelect && TT.activeKey && TT.keyForSelect() !== TT.activeKey) return { wait: "loading the targets of " + month };

    // D = the days of the month that computeCommercialPlan counts as actual (its "today" = newest day of the month + shift)
    var newestM = 0; all.forEach(function (r) { if (r.monthYear === month && r.timestamp > newestM) newestM = r.timestamp; });
    if (!newestM) return { skip: "no data in " + month + " yet" };
    var dm = new Date(newestM); dm.setHours(0, 0, 0, 0); if (!shift) dm.setDate(dm.getDate() - 1);
    var D = Math.max(1, dm.getDate());
    if (!shift && dm.getMonth() !== new Date(newestM).getMonth()) return { skip: "first day of " + month + " is not over yet" };

    var out = computeCommercialPlan({ inPlanOnly: true }).rows || [];
    var tops = topMerchants(s, new Date(dm.getFullYear(), dm.getMonth(), 1).getTime(), dm.getTime() + 86400e3);
    var rows = out.map(function (r) {
      var pT = r.placedDailyRaw > 0 ? +r.placedDailyRaw : null, cT = r.confirmedDailyTarget > 0 ? +r.confirmedDailyTarget : null;
      var pA = +r.placedMtdActual || 0, cA = +r.confirmedMtdActual || 0, pAvg = pA / D, cAvg = cA / D;
      var pM = pT == null ? null : pT * D, cM = cT == null ? null : cT * D, e = function (v, f) { return v == null || !isFinite(v) ? "" : f(v); };
      return [String(r.singleId), r.singleName || "", r.category || "", Math.round(r.stock || 0), Math.round(r.doh || 0), r.activeDays || 0,
        e(pT, r2), e(pM, Math.round), Math.round(pA), r1(pAvg), e(pT == null ? null : pAvg - pT, r1), e(pM == null ? null : pA - pM, Math.round),
        e(cT, r2), e(cM, Math.round), Math.round(cA), r1(cAvg), e(cT == null ? null : cAvg - cT, r1), e(cM == null ? null : cA - cM, Math.round)]
        .concat((function (t) { return t ? [t.name, t.id, t.acm, Math.round(t.pcs), Math.round(t.share * 10000) / 10000] : ["", "", "", "", ""]; })(tops.get(String(r.singleId))));
    });
    if (!rows.length) return { skip: "no SKU in the plan for " + month };
    rows.sort(function (a, b) { return (+b[12] || 0) - (+a[12] || 0) || b[14] - a[14]; });
    return { body: { action: "commercial_plan_rows", monthLabel: month, days: D, dataThrough: dk(dm.getTime()), rows: rows } };
  }

  function post(body) {
    var url = null; try { url = DATA_API_URL; } catch (e) {}
    if (!url) return Promise.resolve({ ok: false, error: "DATA_API_URL not configured" });
    return fetch(url, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body) }).then(function () { return { ok: true }; });
  }
  function sendCommercial(manual) {
    var p = commercialPayload(); if (!p.body) return Promise.resolve(p);
    S.sentAt = Date.now(); try { localStorage.setItem("cp:sent", String(S.sentAt)); } catch (e) {}
    return post(p.body).then(function (r) { S.last = { at: new Date().toISOString(), rows: p.body.rows.length, month: p.body.monthLabel }; console.log("[Commercial Plan feed] sent " + p.body.rows.length + " SKUs · " + p.body.monthLabel + " · D = " + p.body.days); return r; })
      .catch(function (e) { try { localStorage.removeItem("cp:sent"); } catch (x) {} return { ok: false, error: (e && e.message) || String(e) }; });
  }
  function due() {
    if (S.sentAt && Date.now() - S.sentAt < 3600e3) return false;
    try { if (Date.now() - (+localStorage.getItem("cp:sent") || 0) < 3600e3) return false; } catch (e) {}
    return true;
  }
  function tick() { try { if (!ROBOT && due()) sendCommercial(false); } catch (e) {} setTimeout(tick, 5 * 60e3); }

  function one(fn) { try { return fn(); } catch (e) { return { wait: "error: " + ((e && e.message) || e) }; } }
  var FEEDS = {
    inbound: function () { return window.TaagerInboundSt && window.TaagerInboundSt.payload ? window.TaagerInboundSt.payload() : { wait: "inbound-st.js not loaded" }; },
    oos: function () { return window.TaagerOosFeed && window.TaagerOosFeed.payload ? window.TaagerOosFeed.payload() : { wait: "oos-feed.js not loaded" }; },
    commercial: commercialPayload
  };
  function collect() { var o = {}; Object.keys(FEEDS).forEach(function (k) { o[k] = one(FEEDS[k]); }); return o; }
  // one feed as a JSON string (the nightly robot asks for them one by one — smaller messages)
  function get(k) { return JSON.stringify(FEEDS[k] ? one(FEEDS[k]) : { wait: "unknown feed " + k }); }
  window.TaagerSheetFeeds = { collect: collect, get: get, commercial: commercialPayload, sendCommercial: function () { return sendCommercial(true); }, state: S, robot: ROBOT };
  setTimeout(tick, 3 * 60e3);
})();
