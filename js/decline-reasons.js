/* Decline Reasons (v1.18.44) — Marketplace → Matches. VIEW ONLY (a first look, nothing is written anywhere).
   For every match on today's Decline Matches list (same rules: dwComputeAll in js/app.js) it reads the match's own daily rows
   (state.allParsedRows = Match API / Main: per day × merchant × SKU) and says WHY it probably dropped:
     • Out of stock / Low stock / Locked Qty — the same cause Decline Matches already shows.
     • Cheaper competitor — another merchant sells the same SKU ≥ 5% cheaper (Placed product revenue per piece, last 3 days)
                            and is placing more than before (his last 3 days vs his 14 days before).
     • Price up — this merchant's own price (Placed product revenue per piece) last 3 days is ≥ 5% above his 14 days before.
     • CR drop — Confirmed ÷ Placed pieces of days 3–7 vs days 8–30 (the last 2 days are not confirmed yet) fell ≥ 8 points.
     • SKU demand down — the SKU's Placed across ALL merchants (last 3 days vs 14 days before) fell ≥ 25%: the market, not the match.
   Windows: day 1 = yesterday (today is not complete). Prices are product revenue (no shipping), like every ASP in the dashboard. */
(function () {
  "use strict";
  var VIEW = "mpDeclineReasons", SECTION = "viewMpDeclineReasons", NAV = "navMpDeclineReasons", PAGE = 40;
  var PRICE_PCT = 5, CR_PTS = 8, SKU_DOWN_PCT = 25, RECENT = [1, 3], BEFORE = [4, 17], CR_RECENT = [3, 7], CR_BEFORE = [8, 30];
  var S = { host: null, rows: [], q: "", acm: "all", why: "all", sort: "drop", dir: -1, page: 0, info: false, builtAt: 0 };
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function int(v) { return v == null || !isFinite(v) ? "—" : Math.round(+v).toLocaleString("en-US"); }
  function pct(v, d) { return v == null || !isFinite(v) ? "—" : (v > 0 ? "+" : "") + v.toFixed(d == null ? 0 : d) + "%"; }
  var COMP_MIN_DAY = 3, COMP_MIN_UP = 2, COMP_SHARE = 0.2; // v1.18.45 — cheaper competitor must place ≥ 3/day now and gain ≥ max(2, 20% of the drop)
  function rev(r) { return r.placedRev != null ? (+r.placedRev || 0) : (+r.placedGmv || 0); }

  // ------------------------------------------------------------------ model (pure: build(declines, rows, todayMs) — testable)
  function agg() { return { p: 0, c: 0, rev: 0, pr: 0, days: 0 }; }
  function build(declines, rows, todayMs) {
    var DAY = 864e5, bySku = {}, wantSku = {};
    (declines || []).forEach(function (x) { wantSku[x.skuId] = 1; });
    (rows || []).forEach(function (r) {
      if (!r || !r.sku || !wantSku[r.sku] || !r.timestamp) return;
      var d = Math.round((todayMs - r.timestamp) / DAY); if (d < 1 || d > 30) return;
      var s = bySku[r.sku] || (bySku[r.sku] = {}), m = s[r.merchantId] || (s[r.merchantId] = { name: r.merchantName || r.merchantId, rec: agg(), bef: agg(), crR: agg(), crB: agg() });
      var p = +r.placedPieces || 0, c = +r.confirmedPieces || 0, v = rev(r);
      if (d >= RECENT[0] && d <= RECENT[1]) { m.rec.p += p; m.rec.rev += v; }
      if (d >= BEFORE[0] && d <= BEFORE[1]) { m.bef.p += p; m.bef.rev += v; }
      if (d >= CR_RECENT[0] && d <= CR_RECENT[1]) { m.crR.p += p; m.crR.c += c; }
      if (d >= CR_BEFORE[0] && d <= CR_BEFORE[1]) { m.crB.p += p; m.crB.c += c; }
    });
    var nR = RECENT[1] - RECENT[0] + 1, nB = BEFORE[1] - BEFORE[0] + 1;
    return (declines || []).map(function (x) {
      var s = bySku[x.skuId] || {}, me = s[x.merchantId] || { rec: agg(), bef: agg(), crR: agg(), crB: agg(), name: x.merchantName };
      var priceNow = me.rec.p > 0 ? me.rec.rev / me.rec.p : null, priceBefore = me.bef.p > 0 ? me.bef.rev / me.bef.p : null;
      var priceChg = priceNow && priceBefore ? (priceNow / priceBefore - 1) * 100 : null;
      var crNow = me.crR.p >= 5 ? me.crR.c / me.crR.p * 100 : null, crBefore = me.crB.p >= 10 ? me.crB.c / me.crB.p * 100 : null;
      var crChg = crNow != null && crBefore != null ? crNow - crBefore : null;
      var skuR = 0, skuB = 0, comp = null;
      Object.keys(s).forEach(function (mid) {
        var o = s[mid]; skuR += o.rec.p; skuB += o.bef.p;
        if (String(mid) === String(x.merchantId) || !(o.rec.p > 0)) return;
        // v1.18.45 — the cheaper merchant must be REAL competition: ≥ COMP_MIN_DAY pcs/day now AND his gain covers ≥ COMP_SHARE of this match's drop
        //            (a merchant who sells ~1 piece cheaper does not explain a 35-piece drop)
        var op = o.rec.rev / o.rec.p, nowDay = o.rec.p / nR, befDay = o.bef.p / nB, upDay = nowDay - befDay, ref = priceNow || priceBefore;
        var needUp = Math.max(COMP_MIN_UP, (+x.drop || 0) * COMP_SHARE);
        if (ref && op <= ref * (1 - PRICE_PCT / 100) && nowDay >= COMP_MIN_DAY && upDay >= needUp && (!comp || upDay > comp.upDay))
          comp = { id: mid, name: o.name, price: op, cheaperPct: (1 - op / ref) * 100, upDay: upDay, nowDay: nowDay, befDay: befDay, share: x.drop > 0 ? Math.min(100, upDay / x.drop * 100) : null };
      });
      var skuChg = skuB > 0 ? ((skuR / nR) / (skuB / nB) - 1) * 100 : null;
      var why = [];
      if (/Out of stock/.test(x.cause)) why.push("Out of stock"); else if (/Low stock/.test(x.cause)) why.push("Low stock");
      if (/Locked Qty/.test(x.cause)) why.push("Locked Qty");
      if (comp) why.push("Cheaper competitor");
      if (priceChg != null && priceChg >= PRICE_PCT) why.push("Price up");
      if (crChg != null && crChg <= -CR_PTS) why.push("CR drop");
      if (skuChg != null && skuChg <= -SKU_DOWN_PCT) why.push("SKU demand down");
      if (!why.length) why.push("No clear reason");
      return Object.assign({}, x, { why: why, main: why[0], priceNow: priceNow, priceBefore: priceBefore, priceChg: priceChg, crNow: crNow, crBefore: crBefore, crChg: crChg, skuChg: skuChg, comp: comp });
    });
  }

  // ------------------------------------------------------------------ data
  function compute() {
    try { if ((!window.dwState || !dwState.all || !dwState.all.length) && typeof dwComputeAll === "function") dwComputeAll(); } catch (e) {}
    var all = (typeof dwState !== "undefined" && dwState.all) || [];
    var rows = (typeof state !== "undefined" && (state.allParsedRows || [])) || [];
    S.rows = build(all, rows, new Date().setHours(0, 0, 0, 0)); S.builtAt = Date.now();
    S.dateLabel = (typeof dwState !== "undefined" && dwState.dateLabel) || "";
  }
  var CHIP = { "Out of stock": "#ef4444", "Low stock": "#f59e0b", "Locked Qty": "#a855f7", "Cheaper competitor": "#ec4899", "Price up": "#f97316", "CR drop": "#eab308", "SKU demand down": "#3b82f6", "No clear reason": "#64748b" };
  var ORDER = ["Out of stock", "Low stock", "Locked Qty", "Cheaper competitor", "Price up", "CR drop", "SKU demand down", "No clear reason"];
  function chips(list) { return list.map(function (w) { return '<span class="dr-chip" style="--c:' + CHIP[w] + '">' + esc(w) + "</span>"; }).join(""); }
  function filtered() {
    var q = S.q.trim().toLowerCase();
    return S.rows.filter(function (r) {
      if (S.acm !== "all" && r.acm !== S.acm) return false;
      if (S.why !== "all" && r.why.indexOf(S.why) < 0) return false;
      if (q && (r.skuId + " " + r.skuName + " " + r.merchantId + " " + r.merchantName).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { var k = S.sort, x = k === "main" ? ORDER.indexOf(a.main) : a[k], y = k === "main" ? ORDER.indexOf(b.main) : b[k]; x = x == null ? -1e9 : x; y = y == null ? -1e9 : y; return (x < y ? -1 : x > y ? 1 : 0) * S.dir; });
  }

  // ------------------------------------------------------------------ view
  function css() {
    if ($("drCss")) return; var st = document.createElement("style"); st.id = "drCss";
    st.textContent = [
      ".dr-wrap{display:flex;flex-direction:column;gap:14px}.dr-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}",
      ".dr-k{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:14px;padding:12px 14px;cursor:pointer}.dr-k.on{outline:2px solid var(--c)}",
      ".dr-k .l{font-size:11px;color:var(--text-dim);font-weight:600;display:flex;gap:6px;align-items:center}.dr-k .l i{width:8px;height:8px;border-radius:50%;background:var(--c)}.dr-k .v{font-size:22px;font-weight:700;margin-top:4px}",
      ".dr-card{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:16px;padding:14px}.dr-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px}",
      ".dr-bar input,.dr-bar select{background:transparent;color:var(--text);border:1px solid var(--line-light);border-radius:8px;padding:7px 10px;font-size:12px}.dr-bar input{min-width:240px}",
      ".dr-btn{background:transparent;color:var(--text);border:1px solid var(--line-light);border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer}.dr-sp{flex:1}",
      ".dr-tw{overflow:auto}.dr-t{width:100%;border-collapse:collapse;font-size:12px}.dr-t th{text-align:left;color:var(--text-dim);font-weight:600;padding:8px;border-bottom:1px solid var(--line);cursor:pointer;white-space:nowrap}",
      ".dr-t td{padding:8px;border-bottom:1px solid var(--line);vertical-align:top}.dr-t .r{text-align:right;white-space:nowrap}.dr-t .s{color:var(--text-dim);font-size:11px}",
      ".dr-chip{display:inline-block;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;margin:0 4px 4px 0;color:var(--c);background:color-mix(in srgb,var(--c) 16%,transparent);border:1px solid color-mix(in srgb,var(--c) 40%,transparent)}",
      ".dr-help{font-size:12px;color:var(--text-dim);line-height:1.6;margin-bottom:10px}.dr-up{color:#ef4444}.dr-dn{color:#10b981}.dr-foot{display:flex;justify-content:space-between;align-items:center;margin-top:10px;font-size:12px;color:var(--text-dim)}"
    ].join(""); document.head.appendChild(st);
  }
  function render() {
    if (!S.host) return; css();
    if (!S.rows.length || Date.now() - S.builtAt > 5 * 60000) compute();
    var all = S.rows, list = filtered(), acms = Array.from(new Set(all.map(function (r) { return r.acm; }).filter(Boolean))).sort();
    var h = '<div class="dr-wrap"><div class="dr-kpis">';
    ORDER.forEach(function (w) { var n = all.filter(function (r) { return r.why.indexOf(w) >= 0; }).length; if (!n && w !== "No clear reason") return;
      h += '<div class="dr-k' + (S.why === w ? " on" : "") + '" style="--c:' + CHIP[w] + '" data-w="' + esc(w) + '"><div class="l"><i></i>' + esc(w) + '</div><div class="v">' + int(n) + '</div></div>'; });
    h += '</div><div class="dr-card"><div class="dr-bar"><input id="drQ" placeholder="Search SKU, product, merchant" value="' + esc(S.q) + '" autocomplete="off">' +
      '<select id="drAcm"><option value="all">All ACMs</option>' + acms.map(function (a) { return "<option" + (S.acm === a ? " selected" : "") + ">" + esc(a) + "</option>"; }).join("") + "</select>" +
      (S.why !== "all" ? '<button class="dr-btn" id="drWhy">Reason: ' + esc(S.why) + " ✕</button>" : "") +
      '<span class="dr-sp"></span><button class="dr-btn" id="drInfo">How it is read</button><button class="dr-btn" id="drRef">Recalculate</button><button class="dr-btn" id="drCsv">Export</button></div>';
    if (S.info) h += '<div class="dr-help">View only — a first look at why each match on the <b>Decline Matches</b> list (' + esc(S.dateLabel || "yesterday") + ') dropped. Day 1 = yesterday.<br>' +
      "<b>Out of stock / Low stock / Locked Qty</b>: same as Decline Matches. <b>Cheaper competitor</b>: another merchant sells the SKU ≥ " + PRICE_PCT + "% cheaper (last 3 days), places ≥ " + COMP_MIN_DAY + " pcs/day now, and his gain vs his 14 days before covers ≥ " + (COMP_SHARE * 100) + "% of this match's drop (min " + COMP_MIN_UP + "/day). " +
      "<b>Price up</b>: this merchant's price (Placed product revenue ÷ pieces) last 3 days ≥ " + PRICE_PCT + "% above days 4–17. <b>CR drop</b>: Confirmed ÷ Placed pieces of days 3–7 vs days 8–30 fell ≥ " + CR_PTS + " points. " +
      "<b>SKU demand down</b>: the SKU's Placed across all merchants, last 3 days vs days 4–17, fell ≥ " + SKU_DOWN_PCT + "% — the market dropped, not only this match.</div>";
    var COLS = [["skuId", "Product"], ["merchantName", "Merchant"], ["drop", "Drop (pcs)", 1], ["main", "Reasons"], ["priceChg", "Price now vs before", 1], ["comp", "Cheaper competitor"], ["crChg", "CR now vs before", 1], ["skuChg", "SKU (all merchants)", 1], ["stock", "Stock", 1]];
    h += '<div class="dr-tw"><table class="dr-t"><thead><tr>' + COLS.map(function (c) { return '<th data-k="' + c[0] + '" class="' + (c[2] ? "r" : "") + '">' + c[1] + (S.sort === c[0] ? (S.dir < 0 ? " ▼" : " ▲") : "") + "</th>"; }).join("") + "</tr></thead><tbody>";
    var pg = Math.max(1, Math.ceil(list.length / PAGE)); if (S.page >= pg) S.page = pg - 1;
    list.slice(S.page * PAGE, S.page * PAGE + PAGE).forEach(function (r) {
      h += "<tr><td><b>" + esc(r.skuId) + '</b><div class="s">' + esc(r.skuName) + "</div></td><td>" + esc(r.merchantName) + '<div class="s">' + esc(r.merchantId) + " · " + esc(r.acm || "—") + "</div></td>" +
        '<td class="r"><b>' + int(r.drop) + '</b><div class="s">' + int(r.y) + " vs " + int(r.base) + "/day</div></td><td>" + chips(r.why) + "</td>" +
        '<td class="r">' + (r.priceNow != null ? "EGP " + int(r.priceNow) : "—") + '<div class="s">before ' + (r.priceBefore != null ? int(r.priceBefore) : "—") + ' <span class="' + (r.priceChg > 0 ? "dr-up" : "dr-dn") + '">' + pct(r.priceChg) + "</span></div></td>" +
        "<td>" + (r.comp ? esc(r.comp.name) + '<div class="s">EGP ' + int(r.comp.price) + " · " + r.comp.cheaperPct.toFixed(0) + "% cheaper</div><div class=\"s\">" + r.comp.nowDay.toFixed(1) + "/day (was " + r.comp.befDay.toFixed(1) + ") · took ~" + (r.comp.share != null ? r.comp.share.toFixed(0) + "% of the drop" : "+" + r.comp.upDay.toFixed(1) + "/day") + "</div>" : '<span class="s">—</span>') + "</td>" +
        '<td class="r">' + (r.crNow != null ? r.crNow.toFixed(0) + "%" : "—") + '<div class="s">before ' + (r.crBefore != null ? r.crBefore.toFixed(0) + "%" : "—") + ' <span class="' + (r.crChg < 0 ? "dr-up" : "dr-dn") + '">' + (r.crChg != null ? (r.crChg > 0 ? "+" : "") + r.crChg.toFixed(0) + " pts" : "") + "</span></div></td>" +
        '<td class="r"><span class="' + (r.skuChg < 0 ? "dr-up" : "dr-dn") + '">' + pct(r.skuChg) + '</span><div class="s">last 3 days vs before</div></td>' +
        '<td class="r">' + int(r.stock) + (r.hasLock ? '<div class="s">locked ' + int(r.locked) + "</div>" : "") + "</td></tr>";
    });
    if (!list.length) h += '<tr><td colspan="' + COLS.length + '" class="s" style="text-align:center;padding:24px">' + (all.length ? "No match fits these filters." : "No declining matches yet — the data is still loading, or nothing dropped yesterday.") + "</td></tr>";
    h += '</tbody></table></div><div class="dr-foot"><span>' + int(list.length) + " matches · " + int(list.reduce(function (a, r) { return a + r.drop; }, 0)) + ' pcs dropped</span><span><button class="dr-btn" id="drPrev"' + (S.page <= 0 ? " disabled" : "") + ">‹ Prev</button> Page " + (S.page + 1) + " of " + pg + ' <button class="dr-btn" id="drNext"' + (S.page >= pg - 1 ? " disabled" : "") + ">Next ›</button></span></div></div></div>";
    S.host.innerHTML = h; wire();
  }
  function wire() {
    var q = $("drQ"); if (q) q.addEventListener("input", function () { S.q = q.value; S.page = 0; clearTimeout(S.qt); S.qt = setTimeout(function () { render(); var n = $("drQ"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); });
    var a = $("drAcm"); if (a) a.onchange = function () { S.acm = a.value; S.page = 0; render(); };
    S.host.querySelectorAll(".dr-k").forEach(function (el) { el.onclick = function () { var w = el.getAttribute("data-w"); S.why = S.why === w ? "all" : w; S.page = 0; render(); }; });
    var w = $("drWhy"); if (w) w.onclick = function () { S.why = "all"; render(); };
    var i = $("drInfo"); if (i) i.onclick = function () { S.info = !S.info; render(); };
    var rf = $("drRef"); if (rf) rf.onclick = function () { S.builtAt = 0; S.rows = []; try { if (typeof dwComputeAll === "function") dwComputeAll(); } catch (e) {} render(); };
    var p = $("drPrev"), n = $("drNext"); if (p) p.onclick = function () { S.page--; render(); }; if (n) n.onclick = function () { S.page++; render(); };
    var cv = $("drCsv"); if (cv) cv.onclick = exportCsv;
    S.host.querySelectorAll(".dr-t th[data-k]").forEach(function (th) { th.onclick = function () { var k = th.getAttribute("data-k"); if (k === "comp") return; if (S.sort === k) S.dir = -S.dir; else { S.sort = k; S.dir = k === "main" ? 1 : -1; } render(); }; });
  }
  function exportCsv() {
    var q = function (v) { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var head = ["SKU", "Product", "Merchant ID", "Merchant", "ACM", "Yesterday placed", "Baseline/day", "Drop pcs", "Reasons", "Price now", "Price before", "Price change %", "Cheaper competitor", "Competitor price", "CR now %", "CR before %", "SKU all merchants change %", "Stock", "Locked"];
    var rows = filtered().map(function (r) { return [r.skuId, r.skuName, r.merchantId, r.merchantName, r.acm, r.y, Math.round(r.base), Math.round(r.drop), r.why.join(" + "), r.priceNow != null ? Math.round(r.priceNow) : "", r.priceBefore != null ? Math.round(r.priceBefore) : "", r.priceChg != null ? r.priceChg.toFixed(1) : "", r.comp ? r.comp.name : "", r.comp ? Math.round(r.comp.price) : "", r.crNow != null ? r.crNow.toFixed(1) : "", r.crBefore != null ? r.crBefore.toFixed(1) : "", r.skuChg != null ? r.skuChg.toFixed(1) : "", r.stock, r.locked].map(q).join(","); });
    var el = document.createElement("a"); el.href = URL.createObjectURL(new Blob(["\ufeff" + [head.join(",")].concat(rows).join("\n")], { type: "text/csv" })); el.download = "decline-reasons.csv"; document.body.appendChild(el); el.click(); setTimeout(function () { el.remove(); }, 500);
  }
  window.TaagerDeclineReasons = { build: build, state: S, render: render };
  function boot() {
    var C = window.TowerCore; if (!C || !C.registerView) { setTimeout(boot, 300); return; }
    C.registerView(VIEW, { sectionId: SECTION, navId: NAV, label: "Decline Reasons", sub: "Why each declining match dropped — stock, lock, a cheaper merchant, price, CR or the whole SKU (view only)", open: true, render: function (host) { S.host = host; render(); } });
  }
  if (typeof module !== "undefined" && module.exports) { module.exports = { build: build }; return; }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 150); }); else setTimeout(boot, 150);
})();
