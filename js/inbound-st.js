/* Inbound Sellthrough (v1.18.22) — Supply Chain. The SKUs with an inbound THIS month, on the same criteria as
   Sellthrough Rate Panel → "Sellthrough & Inbound" (Confirmed, Beginning = Start = End = this month):
   - Available = Beginning Inventory + Total Purchases + RTOS · ST % = CNF_QTY this month ÷ Available (app.js computeSellthroughRowsForQuery).
   - Target to date = 3% a day (90% per 30 days) × days of the month up to yesterday → On target / Below target.
   - Top merchant (share of the SKU's confirmed pieces, Match API, bundles split into singles): last month vs since the first inbound.
   - Avg confirmed per active day: last month vs since the first inbound. */
(function () {
  "use strict";
  var C = null, VIEW = "inboundSellthrough", SECTION = "viewInboundSellthrough", NAV = "navInboundSellthrough";
  var TARGET = 0.9, MONTH_DAYS = 30, BEFORE_DAYS = 30, PAGE = 50;
  var S = { host: null, sig: "", data: null, q: "", cat: "all", month: "all", status: "all", hidePack: true, sort: "gap", dir: -1, page: 0, open: null, timer: null, info: false };
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function int(v) { return v == null || !isFinite(v) ? "—" : Math.round(+v).toLocaleString("en-US"); }
  function dec(v, d) { return v == null || !isFinite(v) ? "—" : (+v).toLocaleString("en-US", { minimumFractionDigits: d == null ? 1 : d, maximumFractionDigits: d == null ? 1 : d }); }
  function pct(v, d) { return v == null || !isFinite(v) ? "—" : (v * 100).toFixed(d == null ? 1 : d) + "%"; }
  function pad(n) { return String(n).padStart(2, "0"); }
  function dk(ts) { var d = new Date(ts); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function dnum(k) { var p = k.split("-"); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }
  function kOf(n) { var d = new Date(n * 864e5); return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()); }
  function fmtDay(k) { if (!k) return "—"; var p = k.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); }
  function monthLabel(n) { var d = new Date(n * 864e5); return new Date(d.getUTCFullYear(), d.getUTCMonth(), 1).toLocaleString("en-US", { month: "long", year: "numeric" }); }
  function isActive() { var v = $(SECTION); return !!(v && v.classList.contains("active-view")); }
  function st() { try { return state; } catch (e) { return null; } }
  function H() { try { return hist; } catch (e) { return null; } }
  var PACK = /gomla/i, PACK_NAME = /^\s*(box\s*c\d|warranty card)/i; // cartons / warranty cards — not sold to merchants

  // ------------------------------------------------------------------ data
  // v1.18.22b — same criteria as Sellthrough Rate Panel → "Sellthrough & Inbound" (computeSellthroughRowsForQuery in app.js,
  // Beginning month = Start = End = this month, Confirmed version, Egypt):
  //   Available = Beginning Inventory (this month) + Total Purchases (inbound this month) + RTOS (this month)
  //   ST %      = CNF_QTY this month (Metabase, debundled) ÷ Available   (= the panel's Sellthrough Rate · Confirmed)
  //   Sold from inbound = the panel's waterfall: confirmed served by Beg Inv, then RTOS, then Purchases ÷ Purchases.
  // Only SKUs with an inbound this month. Merchants (Match API, debundled): last month vs since the first inbound this month.
  function sig() {
    var s = st(); if (!s) return "";
    var h = H(), hs = h ? Array.from(h.rows.keys()).map(function (k) { return k + ":" + (h.rows.get(k) || []).length; }).join(",") + "|" + h.loading.size : "";
    return [(s.allParsedRowsFull || []).length, (s.inboundRows || []).length, (s.metabaseSellthroughNeeded || []).length, (s.metabaseBeginningInventory || []).length, (s.debundleMap || []).length, (s.weeklyInventoryRows || []).length, hs].join("|");
  }
  function panelRows(curKey) {
    var s = st(), keep = s.sellthroughCountry;
    try { s.sellthroughCountry = "EGY"; return computeSellthroughRowsForQuery(curKey, curKey, curKey, getSellthroughIndices()); }
    finally { s.sellthroughCountry = keep; }
  }
  function compute() {
    var s = st(); if (!s) return { wait: "Waiting for the dashboard data…" };
    var inb = s.inboundRows || [], sales = s.allParsedRowsFull || s.allParsedRows || [];
    if (!inb.length || !sales.length) return { wait: "Waiting for the Inbound sheet and Match API to load…" };
    if (!(s.metabaseSellthroughNeeded || []).length || !(s.metabaseBeginningInventory || []).length) return { wait: "Waiting for Beginning Inventory and Sell-through Needed (Metabase)…" };
    if (typeof computeSellthroughRowsForQuery !== "function" || typeof getSellthroughIndices !== "function") return { wait: "Sellthrough Rate Panel logic not loaded." };
    var now = new Date(), todayN = dnum(dk(now.getTime())), yN = todayN - 1;
    var mStart = new Date(now.getFullYear(), now.getMonth(), 1), monthStartN = dnum(dk(mStart.getTime()));
    var lastStartN = dnum(dk(new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime())), lastEndN = monthStartN - 1;
    var curKey = mStart.toLocaleString("en-US", { month: "long", year: "numeric" }), lastKey = monthLabel(lastStartN);
    var monthDays = Math.max(0, yN - monthStartN + 1);

    // 1) the panel's rows for this month — only SKUs with purchases this month
    var panel = new Map(); panelRows(curKey).forEach(function (r) { if ((+r.totPur || 0) > 0) panel.set(r.sku, r); });
    if (!panel.size) return { wait: "No inbound in " + curKey + " yet." };

    // 2) inbound lines this month (same Receiving Month the panel uses) → first / last date
    var skus = new Map();
    inb.forEach(function (r) {
      if (!r.sku || r.receivingMonthKey !== curKey || !panel.has(r.sku)) return;
      var n = r.rcvTs ? dnum(dk(r.rcvTs)) : monthStartN, k = kOf(n);
      var o = skus.get(r.sku); if (!o) { o = { sku: r.sku, lines: [], firstN: n, lastN: n }; skus.set(r.sku, o); }
      o.lines.push({ k: k, n: n, po: r.po || "", qty: +r.rcvQty || 0 }); if (n < o.firstN) o.firstN = n; if (n > o.lastN) o.lastN = n;
    });
    panel.forEach(function (r, sku) { if (!skus.has(sku)) skus.set(sku, { sku: sku, lines: [], firstN: monthStartN, lastN: monthStartN }); });

    // 3) last month from Match API, or the history tab when Match does not hold it
    var matchStartN = Infinity; sales.forEach(function (r) { if (r.timestamp) { var n = dnum(dk(r.timestamp)); if (n < matchStartN) matchStartN = n; } });
    var histRows = [], pending = [], missing = [], h = H();
    if (h && lastStartN < matchStartN) {
      if (h.rows.has(lastKey)) { histRows = h.rows.get(lastKey) || []; if (!histRows.length) missing.push(lastKey); }
      else if (h.months.indexOf(lastKey) >= 0) { pending.push(lastKey); try { histLoadMonth(lastKey); } catch (e) {} }
    }

    // 4) debundle → per single SKU: {n, merchant, pcs}
    var pm = new Map();
    (s.debundleMap || []).forEach(function (r) { if (!r.productId || !r.singleId) return; if (!pm.has(r.productId)) pm.set(r.productId, []); pm.get(r.productId).push({ id: r.singleId, q: +r.quantity || 1 }); });
    var bySingle = new Map(), names = new Map(), acms = new Map();
    function add(r, n) {
      var cp = +r.confirmedPieces || 0; if (!cp) return;
      if (r.merchantId && r.merchantName && !names.has(r.merchantId)) names.set(r.merchantId, r.merchantName);
      if (r.merchantId && r.acmName && r.acmName !== "Unassigned" && !acms.has(r.merchantId)) acms.set(r.merchantId, r.acmName);
      var maps = pm.get(r.sku) || [{ id: r.sku, q: 1 }];
      for (var i = 0; i < maps.length; i++) {
        var id = maps[i].id; if (!skus.has(id)) continue;
        var arr = bySingle.get(id); if (!arr) { arr = []; bySingle.set(id, arr); }
        arr.push({ n: n, m: r.merchantId || "?", p: cp * maps[i].q });
      }
    }
    sales.forEach(function (r) { if (!r.timestamp) return; var n = dnum(dk(r.timestamp)); if (n >= lastStartN && n <= yN) add(r, n); });
    histRows.forEach(function (r) { if (!r.timestamp) return; var n = dnum(dk(r.timestamp)); if (n >= lastStartN && n <= lastEndN && n < matchStartN) add(r, n); });
    var info = s.merchantInfoMap; if (info && info.forEach) info.forEach(function (v, id) { if (v && v.merchantName && !names.has(id)) names.set(id, v.merchantName); if (v && v.acmName && v.acmName !== "Unassigned") acms.set(id, v.acmName); }); // the current ACM wins

    // 5) one row per SKU
    var tgt = monthDays > 0 ? TARGET * monthDays / MONTH_DAYS : null, lastDays = lastEndN - lastStartN + 1, rows = [];
    skus.forEach(function (o) {
      var p = panel.get(o.sku), D = o.firstN, arr = bySingle.get(o.sku) || [];
      var bDay = new Map(), aDay = new Map(), bM = new Map(), aM = new Map(), bMD = new Map(), aMD = new Map(), bTot = 0, aTot = 0;
      function mday(map, m, n) { var st0 = map.get(m); if (!st0) { st0 = new Set(); map.set(m, st0); } st0.add(n); }   // active days per merchant on this SKU
      arr.forEach(function (x) {
        if (x.n >= lastStartN && x.n <= lastEndN) { bTot += x.p; bDay.set(x.n, (bDay.get(x.n) || 0) + x.p); bM.set(x.m, (bM.get(x.m) || 0) + x.p); if (x.p > 0) mday(bMD, x.m, x.n); }
        else if (x.n >= D && x.n <= yN) { aTot += x.p; aDay.set(x.n, (aDay.get(x.n) || 0) + x.p); aM.set(x.m, (aM.get(x.m) || 0) + x.p); if (x.p > 0) mday(aMD, x.m, x.n); }
      });
      function act(m) { var c = 0; m.forEach(function (v) { if (v > 0) c++; }); return c; }
      function tops(m, tot, md) { return Array.from(m.entries()).filter(function (e) { return e[1] > 0; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 5).map(function (e) { var ad = (md.get(e[0]) || new Set()).size; return { id: e[0], name: names.get(e[0]) || "", acm: acms.get(e[0]) || "", pcs: e[1], share: tot ? e[1] / tot : 0, act: ad, avg: ad ? e[1] / ad : 0 }; }); }
      var begInv = +p.begInv || 0, totPur = +p.totPur || 0, rtos = +p.rtos || 0, cnf = +p.cnfQty || 0, denom = begInv + totPur + rtos;
      var tgtCnf = tgt != null ? tgt * denom : null, gap = tgtCnf != null ? tgtCnf - cnf : null; // GAP = pieces still to confirm to be on target today (negative = ahead)
      var stp = denom > 0 ? cnf / denom : null, aDays = Math.max(0, yN - D + 1);
      var bA = act(bDay), aA = act(aDay), bAvg = bA ? bTot / bA : 0, aAvg = aA ? aTot / aA : 0;
      var tb = tops(bM, bTot, bMD), ta = tops(aM, aTot, aMD);
      var status = !tgt ? "new" : (stp != null && stp >= tgt ? "on" : "below");
      var name = p.name && p.name !== "Unknown" ? p.name : ((o.lines.length && inb.find(function (r) { return r.sku === o.sku && r.name; }) || {}).name || "");
      rows.push({
        sku: o.sku, name: name, cat: p.cat && p.cat !== "Uncategorized" ? p.cat : "", pack: PACK.test(p.cat || "") || PACK_NAME.test(name || ""),
        firstK: kOf(D), lastK: kOf(o.lastN), lines: o.lines.sort(function (a, b) { return a.n - b.n; }), nIn: o.lines.length, qty: totPur, firstBuy: p.firstBuy === "Yes",
        begInv: begInv, rtos: rtos, denom: denom, conf: cnf, tgtCnf: tgtCnf, gap: gap, st: stp, tgt: tgt, pace: stp != null && tgt ? stp / tgt : null, status: status,
        soldInb: totPur > 0 ? (+p.cPurSales || 0) / totPur : null, days: monthDays, aDays: aDays,
        bTot: bTot, bAct: bA, bAvg: bAvg, aTot: aTot, aAct: aA, aAvg: aAvg, lift: bAvg > 0 ? aAvg / bAvg - 1 : null, lastDays: lastDays,
        topB: tb, topA: ta, same: tb[0] && ta[0] ? tb[0].id === ta[0].id : null,
        cur: p.stock != null ? +p.stock : null, doh: p.doh != null && isFinite(+p.doh) ? +p.doh : null
      });
    });
    return { rows: rows, pending: pending, missing: missing, yK: kOf(yN), curKey: curKey, lastKey: lastKey, monthDays: monthDays, matchStartK: isFinite(matchStartN) ? kOf(matchStartN) : "" };
  }

  // ------------------------------------------------------------------ view
  // Sortable columns (header click) — key → value used for sorting
  var COLS = [
    ["sku", "Product"], ["firstK", "Inbound"], ["denom", "Available"], ["st", "Sellthrough vs target"], ["gap", "Gap to target"],
    ["lift", "Confirmed / active day"], ["topA", "Top merchant · last month → since inbound"], ["cur", "Stock now"]
  ];
  function filtered(skipStatus) {
    var q = S.q.trim().toLowerCase();
    return (S.data.rows || []).filter(function (r) {
      if (S.hidePack && r.pack) return false;
      if (S.cat !== "all" && r.cat !== S.cat) return false;
      if (!skipStatus && S.status !== "all" && r.status !== S.status) return false;
      if (q && (r.sku + " " + r.name + " " + (r.topB[0] ? r.topB[0].name + " " + r.topB[0].id : "") + " " + (r.topA[0] ? r.topA[0].name + " " + r.topA[0].id : "")).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function sortVal(r, k) { if (k === "topB" || k === "topA") return r[k][0] ? r[k][0].share : -1; if (k === "sku") return r.sku; var v = r[k]; return v == null ? -Infinity : v; }
  function sorted(list) { var k = S.sort, d = S.dir; return list.slice().sort(function (a, b) { var x = sortVal(a, k), y = sortVal(b, k); return (x < y ? -1 : x > y ? 1 : 0) * d; }); }
  function css() {
    if ($("istCss")) return; var el = document.createElement("style"); el.id = "istCss";
    el.textContent = [
      ".ist{--ist-g:#10b981;--ist-r:#ef4444;--ist-o:#f59e0b;--ist-b:#3b82f6;display:flex;flex-direction:column;gap:14px}",
      ".ist-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px}@media(max-width:1400px){.ist-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}@media(max-width:700px){.ist-kpis{grid-template-columns:1fr 1fr}}",
      ".ist-k{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:16px;padding:16px 18px;display:flex;flex-direction:column;gap:6px;min-width:0}",
      ".ist-k .l{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-dim);font-weight:600}",
      ".ist-k .v{font-size:26px;font-weight:700;letter-spacing:-.02em;line-height:1.1}.ist-k .v small{font-size:14px;font-weight:600;color:var(--text-dim);margin-left:4px}",
      ".ist-k .s{font-size:12px;color:var(--text-dim)}",
      ".ist-split{display:flex;height:6px;border-radius:4px;overflow:hidden;background:rgba(148,163,184,.18);margin-top:2px}.ist-split i{display:block;height:100%}",
      ".ist-card{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:18px;padding:16px 18px}",
      ".ist-bar1{display:flex;flex-wrap:wrap;gap:10px;align-items:center}",
      ".ist-search{flex:1 1 240px;max-width:340px;position:relative}.ist-search input{width:100%;box-sizing:border-box;background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;padding:9px 12px 9px 34px;color:var(--text);font:inherit;font-size:13px;outline:none}.ist-search input:focus{border-color:var(--ist-b)}.ist-search svg{position:absolute;left:11px;top:50%;transform:translateY(-50%);opacity:.5}",
      ".ist-seg{display:inline-flex;background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;padding:3px;gap:2px}.ist-seg button{font:inherit;font-size:12.5px;font-weight:600;padding:6px 12px;border-radius:7px;border:0;background:transparent;color:var(--text-dim);cursor:pointer;display:flex;gap:6px;align-items:center}.ist-seg button:hover{color:var(--text)}.ist-seg button.on{background:var(--text);color:var(--bg)}.ist-seg button em{font-style:normal;font-size:11px;opacity:.7}",
      ".ist-sel{background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;padding:8px 10px;color:var(--text);font:inherit;font-size:12.5px}",
      ".ist-chk{display:flex;gap:6px;align-items:center;font-size:12.5px;color:var(--text-dim);cursor:pointer;user-select:none}",
      ".ist-sp{flex:1}.ist-btn{background:transparent;border:1px solid var(--line);border-radius:10px;padding:8px 12px;color:var(--text);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}.ist-btn:hover{border-color:var(--text-dim)}.ist-btn.on{border-color:var(--ist-b);color:var(--ist-b)}",
      ".ist-help{margin-top:12px;padding:12px 14px;border-radius:12px;background:rgba(59,130,246,.07);border:1px solid rgba(59,130,246,.25);font-size:12.5px;line-height:1.65;color:var(--text-dim)}.ist-help b{color:var(--text)}",
      ".ist-tw{margin-top:14px;overflow-x:auto}",
      ".ist-t{width:100%;border-collapse:separate;border-spacing:0;font-size:13px}",
      ".ist-t th{position:sticky;top:0;text-align:left;font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--text-dim);font-weight:600;padding:10px 12px;border-bottom:1px solid var(--line);cursor:pointer;white-space:nowrap;user-select:none}.ist-t th:hover{color:var(--text)}.ist-t th.on{color:var(--text)}",
      ".ist-t td{padding:12px;border-bottom:1px solid var(--line);vertical-align:middle}",
      ".ist-t tbody tr.ist-row{cursor:pointer;transition:background .15s}.ist-t tbody tr.ist-row:hover td{background:rgba(148,163,184,.06)}.ist-t tbody tr.ist-row.open td{background:rgba(59,130,246,.07)}",
      ".ist-t .r{text-align:right}",
      ".ist-p{display:flex;flex-direction:column;gap:3px;min-width:200px;max-width:300px}.ist-p b{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;letter-spacing:.01em}.ist-p .n{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text-dim);font-size:12.5px}",
      ".ist-cat{display:inline-block;width:max-content;font-size:10.5px;font-weight:600;padding:2px 8px;border-radius:999px;background:rgba(148,163,184,.14);color:var(--text-dim)}",
      ".ist-big{font-size:15px;font-weight:700;letter-spacing:-.01em;white-space:nowrap}.ist-sub{font-size:11.5px;color:var(--text-dim);white-space:nowrap;margin-top:2px}.ist-ap{color:var(--ist-o)}",
      ".ist-st{min-width:220px}.ist-st .top{display:flex;align-items:center;gap:8px;justify-content:space-between}",
      ".ist-pill{font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;white-space:nowrap}.ist-pill.on{background:rgba(16,185,129,.14);color:var(--ist-g)}.ist-pill.below{background:rgba(239,68,68,.14);color:var(--ist-r)}.ist-pill.new{background:rgba(148,163,184,.16);color:var(--text-dim)}",
      ".ist-tr{position:relative;height:8px;border-radius:5px;background:rgba(148,163,184,.18);margin:7px 0 4px}.ist-tr i{position:absolute;left:0;top:0;bottom:0;border-radius:5px}.ist-tr u{position:absolute;top:-3px;bottom:-3px;width:2px;border-radius:1px;background:var(--text);opacity:.7}",
      ".ist-dm{display:flex;align-items:center;gap:8px;white-space:nowrap}.ist-dm .a{color:var(--text-dim)}.ist-dm .b{font-weight:700;font-size:14px}",
      ".ist-chg{font-size:11px;font-weight:700;padding:2px 7px;border-radius:999px}.ist-chg.up{background:rgba(16,185,129,.14);color:var(--ist-g)}.ist-chg.dn{background:rgba(239,68,68,.14);color:var(--ist-r)}.ist-chg.nw{background:rgba(59,130,246,.14);color:var(--ist-b)}",
      ".ist-mm{display:flex;flex-direction:column;gap:4px;min-width:230px;max-width:300px}.ist-mm .x{display:flex;align-items:center;gap:6px;min-width:0}.ist-mm .x span.t{font-size:10px;color:var(--text-dim);width:44px;flex:0 0 auto;text-transform:uppercase;letter-spacing:.04em}.ist-mm .x b{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}.ist-mm .x em{font-style:normal;font-size:11.5px;color:var(--text-dim);flex:0 0 auto}",
      ".ist-flag{font-size:10px;font-weight:700;padding:1px 6px;border-radius:999px;background:rgba(245,158,11,.14);color:var(--ist-o);flex:0 0 auto}",
      ".ist-det td{background:rgba(148,163,184,.04)!important;padding:16px 18px}.ist-det .g{position:sticky;left:0;display:grid;grid-template-columns:auto auto auto;gap:22px;width:max-content}.ist-det td{white-space:nowrap}@media(max-width:1000px){.ist-det .g{grid-template-columns:auto}}",
      ".ist-det h4{margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--text-dim)}.ist-det table{width:100%;border-collapse:collapse;font-size:12.5px}.ist-det td,.ist-det th{padding:5px 6px;border-bottom:1px solid var(--line);text-align:left}.ist-det th{font-size:10.5px;color:var(--text-dim);text-transform:uppercase}.ist-det .r{text-align:right}",
      ".ist-acm{display:inline-block;margin-left:6px;font-size:10px;font-weight:600;padding:1px 6px;border-radius:999px;background:rgba(139,92,246,.14);color:#a78bfa;white-space:nowrap;vertical-align:1px}.ist-sh{display:inline-block;height:4px;border-radius:2px;background:var(--ist-b);vertical-align:middle;margin-left:6px;opacity:.7}",
      ".ist-foot{display:flex;justify-content:space-between;align-items:center;margin-top:12px;font-size:12px;color:var(--text-dim);flex-wrap:wrap;gap:8px}.ist-pg{display:flex;gap:8px;align-items:center}",
      ".ist-note{padding:10px 14px;border-radius:12px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.3);font-size:12.5px}",
      ".ist-empty{padding:40px;text-align:center;color:var(--text-dim)}"
    ].join("");
    document.head.appendChild(el);
  }
  var SEARCH_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
  function pill(r) { return '<span class="ist-pill ' + r.status + '">' + (r.status === "new" ? "Day 1 of the month" : r.status === "on" ? "On target" : "Below target") + '</span>'; }
  function chg(r) {
    if (r.lift == null) return r.aAvg > 0 ? '<span class="ist-chg nw">New demand</span>' : "";
    if (Math.round(r.lift * 100) === 0) return '<span class="ist-chg nw">= 0%</span>';
    return '<span class="ist-chg ' + (r.lift >= 0 ? "up" : "dn") + '">' + (r.lift >= 0 ? "▲ " : "▼ ") + Math.abs(Math.round(r.lift * 100)) + '%</span>';
  }
  function mline(tag, t) { return '<div class="x"><span class="t">' + tag + '</span>' + (t ? '<b title="' + esc((t.name || "") + " · " + t.id + (t.acm ? " · ACM " + t.acm : "")) + '">' + esc(t.name || t.id) + '</b><em>' + pct(t.share, 0) + '</em>' : '<em>—</em>') + '</div>'; }
  function render(host) {
    css(); S.host = host || S.host || $(SECTION); if (!S.host) return;
    var sg = sig(); if (!S.data || sg !== S.sig) { S.sig = sg; S.data = compute(); }
    clearTimeout(S.timer);
    if (S.data.wait || (S.data.pending && S.data.pending.length)) { var poll = function () { if (!isActive()) return; if (sig() !== S.sig) render(); else S.timer = setTimeout(poll, 2000); }; S.timer = setTimeout(poll, 2000); }
    if (S.data.wait) { S.host.innerHTML = '<div class="ist"><div class="ist-card"><div class="ist-empty">' + esc(S.data.wait) + '</div></div></div>'; return; }
    var all = S.data.rows, base = filtered(true), list = sorted(filtered()), cats = Array.from(new Set(all.map(function (r) { return r.cat; }).filter(Boolean))).sort();
    var cnt = { all: base.length, on: 0, below: 0, new: 0 }; base.forEach(function (r) { cnt[r.status]++; });
    // KPIs follow the filters (status included)
    var gapT = 0, on = 0, judged = 0, conf = 0, den = 0, up = 0, cmp = 0, qty = 0, beg = 0, pur = 0, below = 0, nw = 0;
    list.forEach(function (r) {
      qty += r.qty; beg += r.begInv; pur += r.soldInb != null ? r.soldInb * r.qty : 0;
      if (r.status === "new") { nw++; return; } judged++; if (r.status === "on") on++; else below++;
      conf += r.conf; den += r.denom; if (r.gap > 0) gapT += r.gap; if (r.lift != null) { cmp++; if (r.lift > 0) up++; }
    });
    var wST = den ? conf / den : null, wT = S.data.monthDays ? TARGET * S.data.monthDays / MONTH_DAYS : null, soldIn = qty ? pur / qty : null, tot = Math.max(1, on + below + nw);
    var h = '<div class="ist">';
    if (S.data.pending.length) h += '<div class="ist-note">Loading ' + esc(S.data.pending.join(", ")) + ' from the history tab (last month\'s merchants) — the page refreshes by itself.</div>';
    if (S.data.missing && S.data.missing.length) h += '<div class="ist-note">' + esc(S.data.missing.join(", ")) + ' could not be read from the history tab, so last month\'s merchant numbers are missing. Reload the page to try again.</div>';
    h += '<div class="ist-kpis">' +
      '<div class="ist-k"><span class="l">On target</span><span class="v">' + int(on) + '<small>/ ' + int(judged) + '</small></span><div class="ist-split"><i style="width:' + (on / tot * 100) + '%;background:var(--ist-g)"></i><i style="width:' + (below / tot * 100) + '%;background:var(--ist-r)"></i><i style="width:' + (nw / tot * 100) + '%;background:var(--dim)"></i></div><span class="s">' + (judged ? pct(on / judged, 0) : "—") + ' of SKUs at or above the target to date</span></div>' +
      '<div class="ist-k"><span class="l">Sellthrough (weighted)</span><span class="v" style="color:' + (wST != null && wT != null ? (wST >= wT ? "var(--ist-g)" : "var(--ist-r)") : "inherit") + '">' + pct(wST) + '</span><span class="s">Target to date ' + pct(wT) + ' · day ' + int(S.data.monthDays) + ' of the month</span></div>' +
      '<div class="ist-k"><span class="l">Gap to target</span><span class="v" style="color:' + (gapT > 0 ? "var(--ist-r)" : "var(--ist-g)") + '">' + int(gapT) + '<small>pcs</small></span><span class="s">Confirmed pieces still missing on the SKUs below target</span></div>' +
      '<div class="ist-k"><span class="l">Sold from inbound</span><span class="v">' + pct(soldIn, 0) + '</span><span class="s">Of this month\'s purchases (after Beg Inv and RTOS)</span></div>' +
      '<div class="ist-k"><span class="l">Inbound ' + esc(S.data.curKey.split(" ")[0]) + '</span><span class="v">' + int(qty) + '<small>pcs</small></span><span class="s">' + int(list.length) + ' SKUs · Beg Inv ' + int(beg) + '</span></div>' +
      '<div class="ist-k"><span class="l">Demand up after inbound</span><span class="v">' + int(up) + '<small>/ ' + int(cmp) + '</small></span><span class="s">More confirmed per active day than in ' + esc(S.data.lastKey.split(" ")[0]) + '</span></div>' +
      '</div>';
    h += '<div class="ist-card"><div class="ist-bar1">' +
      '<div class="ist-search">' + SEARCH_SVG + '<input id="istQ" placeholder="Search SKU, product or merchant" value="' + esc(S.q) + '" autocomplete="off"></div>' +
      '<div class="ist-seg" id="istSeg">' + [["all", "All"], ["on", "On target"], ["below", "Below"], ["new", "Day 1"]].map(function (x) { return '<button data-s="' + x[0] + '" class="' + (S.status === x[0] ? "on" : "") + '">' + x[1] + ' <em>' + int(cnt[x[0]]) + '</em></button>'; }).join("") + '</div>' +
      '<select class="ist-sel" id="istCat"><option value="all">All categories</option>' + cats.map(function (c) { return '<option' + (S.cat === c ? " selected" : "") + '>' + esc(c) + '</option>'; }).join("") + '</select>' +
      '<label class="ist-chk"><input type="checkbox" id="istPack"' + (S.hidePack ? " checked" : "") + '> Hide boxes & warranty cards</label>' +
      '<span class="ist-sp"></span><span class="ist-sub" style="margin:0">' + esc(S.data.curKey) + ' · day ' + int(S.data.monthDays) + '</span>' +
      '<button class="ist-btn' + (S.info ? " on" : "") + '" id="istInfo">How it is calculated</button>' +
      '<button class="ist-btn" id="istSheet" title="' + esc(S.sheetMsg || "Writes this month to the Inbound-sellthrough Google Sheet (sorted by the biggest GAP)") + '">Send to sheet</button>' +
      '<a class="ist-btn" href="' + SHEET_URL + '" target="_blank" rel="noopener" style="text-decoration:none">Open sheet</a>' +
      '<button class="ist-btn" id="istCsv">Export CSV</button></div>' + (S.sheetMsg ? '<div class="ist-sub" style="margin-top:8px">' + esc(S.sheetMsg) + '</div>' : "");
    if (S.info) h += '<div class="ist-help">Same criteria as <b>Sellthrough Rate Panel → Sellthrough &amp; Inbound</b> (Confirmed, Beginning = Start = End = ' + esc(S.data.curKey) + '), only the SKUs with an inbound this month.<br>' +
      '<b>Available</b> = Beginning Inventory + Total Purchases (inbound this month) + RTOS. <b>Sellthrough</b> = confirmed pieces this month (CNF_QTY, bundles split into singles) ÷ Available.<br>' +
      '<b>Target to date</b> = 3% a day (90% per 30 days) × days of the month up to ' + esc(fmtDay(S.data.yK)) + ' = ' + pct(TARGET * S.data.monthDays / MONTH_DAYS, 0) + '. The white tick on the bar is the target.<br>' +
      '<b>Gap</b> = Target confirmed − Confirmed, where Target confirmed = Target to date × Available — the pieces still missing to be on target today (sorted by the biggest gap).<br>' +
      '<b>Sold from inbound</b> = the panel\'s waterfall: confirmed pieces are served by Beginning Inventory first, then RTOS, then Purchases — the part served by Purchases ÷ Purchases.<br>' +
      '<b>Confirmed / active day</b> and <b>Top merchant</b> (Match API, bundles split into singles): all of ' + esc(S.data.lastKey) + ' vs. from the first inbound this month to ' + esc(fmtDay(S.data.yK)) + '. Active day = a day with at least one confirmed piece.</div>';
    var pg = Math.max(1, Math.ceil(list.length / PAGE)); if (S.page >= pg) S.page = pg - 1;
    h += '<div class="ist-tw"><table class="ist-t"><thead><tr>' + COLS.map(function (c, i) { return '<th data-k="' + c[0] + '" class="' + (S.sort === c[0] ? "on " : "") + (i === 2 || i === 4 || i === 7 ? "r" : "") + '">' + esc(c[1]) + (S.sort === c[0] ? (S.dir < 0 ? " ↓" : " ↑") : "") + '</th>'; }).join("") + '</tr></thead><tbody>';
    list.slice(S.page * PAGE, S.page * PAGE + PAGE).forEach(function (r) {
      var colr = r.status === "on" ? "var(--ist-g)" : r.status === "below" ? "var(--ist-r)" : "var(--dim)";
      var bw = r.st == null ? 0 : Math.min(100, r.st * 100), tl = r.tgt == null ? null : Math.min(100, r.tgt * 100);
      h += '<tr class="ist-row' + (S.open === r.sku ? " open" : "") + '" data-sku="' + esc(r.sku) + '">' +
        '<td><div class="ist-p"><b>' + esc(r.sku) + '</b><span class="n" title="' + esc(r.name) + '">' + esc(r.name || "—") + '</span>' + (r.cat ? '<span class="ist-cat">' + esc(r.cat) + '</span>' : "") + '</div></td>' +
        '<td><div class="ist-big">' + fmtDay(r.firstK) + '</div><div class="ist-sub">' + int(r.qty) + ' pcs' + (r.nIn > 1 ? ' · ' + r.nIn + ' lines, last ' + fmtDay(r.lastK) : "") + '</div></td>' +
        '<td class="r"><div class="ist-big">' + int(r.denom) + '</div><div class="ist-sub">' + int(r.begInv) + ' beg + ' + int(r.qty) + ' in + ' + int(r.rtos) + ' RTO</div></td>' +
        '<td><div class="ist-st"><div class="top"><span class="ist-big" style="color:' + colr + '">' + pct(r.st) + '</span>' + pill(r) + '</div>' +
          '<div class="ist-tr"><i style="width:' + bw + '%;background:' + colr + '"></i>' + (tl != null ? '<u style="left:calc(' + tl + '% - 1px)"></u>' : "") + '</div>' +
          '<div class="ist-sub">' + int(r.conf) + ' confirmed · sold from inbound ' + pct(r.soldInb, 0) + '</div></div></td>' +
        '<td class="r"><div class="ist-big" style="color:' + (r.gap == null ? "inherit" : r.gap > 0 ? "var(--ist-r)" : "var(--ist-g)") + '">' + (r.gap == null ? "—" : (r.gap > 0 ? "" : "+") + int(Math.abs(r.gap)) + (r.gap > 0 ? "" : " ahead")) + '</div><div class="ist-sub">target ' + int(r.tgtCnf) + ' · confirmed ' + int(r.conf) + '</div></td>' +
        '<td><div class="ist-dm"><span class="a">' + dec(r.bAvg) + '</span><span class="a">→</span><span class="b">' + dec(r.aAvg) + '</span>' + chg(r) + '</div><div class="ist-sub">' + int(r.bAct) + '/' + int(r.lastDays) + ' → ' + int(r.aAct) + '/' + int(r.aDays) + ' active days</div></td>' +
        '<td><div class="ist-mm">' + mline(esc(S.data.lastKey.slice(0, 3)), r.topB[0]) + mline("Since", r.topA[0]) + (r.same === false ? '<span class="ist-flag" style="width:max-content">Top merchant changed</span>' : "") + '</div></td>' +
        '<td class="r"><div class="ist-big">' + (r.cur == null ? "—" : int(r.cur)) + '</div><div class="ist-sub">' + (r.doh == null ? "" : int(r.doh) + ' DOH') + '</div></td></tr>';
      if (S.open === r.sku) h += detail(r);
    });
    if (!list.length) h += '<tr><td colspan="' + COLS.length + '"><div class="ist-empty">No SKU matches these filters.</div></td></tr>';
    h += '</tbody></table></div><div class="ist-foot"><span>' + int(list.length) + ' SKUs · sales to ' + esc(fmtDay(S.data.yK)) + ' · same numbers as Sellthrough Rate Panel (Confirmed, ' + esc(S.data.curKey) + ') · click a row for details</span>' +
      '<span class="ist-pg"><button class="ist-btn" id="istPrev"' + (S.page <= 0 ? " disabled" : "") + '>‹ Prev</button><span>Page ' + (S.page + 1) + ' of ' + pg + '</span><button class="ist-btn" id="istNext"' + (S.page >= pg - 1 ? " disabled" : "") + '>Next ›</button></span></div></div></div>';
    S.host.innerHTML = h; wire();
    sendToSheet(false);
  }
  function detail(r) {
    function tbl(t, title, tot) {
      var mx = t.length ? t[0].share : 1;
      return '<div><h4>' + esc(title) + ' · ' + int(tot) + ' pcs</h4>' + (t.length ? '<table><thead><tr><th>Merchant</th><th class="r">Pcs</th><th class="r" title="Confirmed pieces ÷ days this merchant confirmed the SKU">Avg / active day</th><th class="r">Share</th></tr></thead><tbody>' + t.map(function (x) { return '<tr><td>' + esc(x.name || "—") + ' <span class="ist-sub" style="display:inline">' + esc(x.id) + '</span>' + (x.acm ? '<span class="ist-acm">ACM ' + esc(x.acm) + '</span>' : "") + '</td><td class="r">' + int(x.pcs) + '</td><td class="r">' + dec(x.avg) + ' <span class="ist-sub" style="display:inline">· ' + int(x.act) + 'd</span></td><td class="r">' + pct(x.share, 0) + '<span class="ist-sh" style="width:' + Math.round(x.share / mx * 40) + 'px"></span></td></tr>'; }).join("") + '</tbody></table>' : '<div class="ist-sub">No confirmed pieces.</div>') + '</div>';
    }
    var lines = '<div><h4>Inbound lines · ' + int(r.qty) + ' pcs</h4><table><thead><tr><th>Date</th><th>PO</th><th class="r">Qty</th></tr></thead><tbody>' + r.lines.map(function (l) { return '<tr><td>' + fmtDay(l.k) + '</td><td>' + esc(l.po || "—") + '</td><td class="r">' + int(l.qty) + '</td></tr>'; }).join("") + '</tbody></table></div>';
    return '<tr class="ist-det"><td colspan="' + COLS.length + '"><div class="g">' + lines + tbl(r.topB, "Top merchants — " + S.data.lastKey, r.bTot) + tbl(r.topA, "Top merchants — since inbound", r.aTot) + '</div></td></tr>';
  }
  function wire() {
    var q = $("istQ"); if (q) q.addEventListener("input", function () { S.q = q.value; S.page = 0; clearTimeout(S.qt); S.qt = setTimeout(function () { render(); var n = $("istQ"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); });
    [["istCat", "cat"]].forEach(function (p) { var el = $(p[0]); if (el) el.addEventListener("change", function () { S[p[1]] = el.value; S.page = 0; render(); }); });
    var seg = $("istSeg"); if (seg) seg.querySelectorAll("button").forEach(function (b) { b.onclick = function () { S.status = b.getAttribute("data-s"); S.page = 0; render(); }; });
    var pk = $("istPack"); if (pk) pk.addEventListener("change", function () { S.hidePack = pk.checked; S.page = 0; render(); });
    var inf = $("istInfo"); if (inf) inf.onclick = function () { S.info = !S.info; render(); };
    var pv = $("istPrev"), nx = $("istNext"); if (pv) pv.onclick = function () { S.page--; render(); }; if (nx) nx.onclick = function () { S.page++; render(); };
    var cv = $("istCsv"); if (cv) cv.onclick = exportCsv;
    var sb = $("istSheet"); if (sb) sb.onclick = function () { sendToSheet(true); };
    S.host.querySelectorAll(".ist-t th[data-k]").forEach(function (th) { th.onclick = function () { var k = th.getAttribute("data-k"); if (S.sort === k) S.dir = -S.dir; else { S.sort = k; S.dir = k === "sku" ? 1 : -1; } render(); }; });
    S.host.querySelectorAll(".ist-row").forEach(function (tr) { tr.onclick = function () { var k = tr.getAttribute("data-sku"); S.open = S.open === k ? null : k; render(); }; });
  }
  // ------------------------------------------------------------------ Google Sheet (Inbound-sellthrough → tab Sellthrough)
  // The page posts the table it shows to the Apps Script (action inbound_st_rows, same way as Supply conversion);
  // the script replaces this month's rows in the sheet and keeps the other months. Automatic at most once an hour
  // per browser, or with the "Send to sheet" button.
  var SHEET_URL = "https://docs.google.com/spreadsheets/d/1XvobiokNhAM9Ovf-L4fJeNT6HBrYGmtX_3In9EHJcIc/edit";
  function sheetRows() {
    var lbl = { on: "On target", below: "Below target", new: "Day 1" };
    return (S.data.rows || []).filter(function (r) { return !r.pack; }).slice().sort(function (a, b) { return (b.gap || 0) - (a.gap || 0); }).map(function (r) {
      var b = r.topB[0] || {}, a = r.topA[0] || {}, f = function (v) { return v == null || !isFinite(v) ? "" : v; }, n0 = function (v) { return v == null || !isFinite(v) ? "" : Math.round(v); }, f4 = function (v) { return v == null || !isFinite(v) ? "" : Math.round(v * 10000) / 10000; };
      return [r.sku, r.name, r.cat ? r.cat.charAt(0).toUpperCase() + r.cat.slice(1) : "", r.firstK, r.nIn, n0(r.begInv), n0(r.qty), n0(r.rtos), n0(r.denom), n0(r.conf), f4(r.st),
        cg(r.sku) || "", cg(r.sku) && isFinite(r.denom) ? Math.round(cg(r.sku) * r.denom) : "",   // v1.18.26 — COGS · COGS × Available, right after ST %
        f4(r.tgt), n0(r.tgtCnf), n0(r.gap), lbl[r.status] || r.status, f4(r.soldInb),
        n0(r.bTot), f(Math.round(r.bAvg * 10) / 10), r.bAct, n0(r.aTot), f(Math.round(r.aAvg * 10) / 10), r.aAct, f4(r.lift),
        b.name || "", b.id || "", b.acm || "", f4(b.share), a.name || "", a.id || "", a.acm || "", f4(a.share), n0(r.cur), n0(r.doh),
        b.id ? Math.round(b.avg * 10) / 10 : "", b.id ? b.act : "", a.id ? Math.round(a.avg * 10) / 10 : "", a.id ? a.act : ""];
    });
  }
  // v1.18.26 — unit COGS of a single SKU, the same as the rest of the dashboard (COGS map, Product API cost as a fallback)
  function cg(sku) {
    var s = st(), c = (s && s.cogsMap && s.cogsMap.get ? +s.cogsMap.get(sku) || 0 : 0);
    if (!c && typeof productApiCogs === "function") { try { c = +productApiCogs(sku) || 0; } catch (e) {} }
    return c ? Math.round(c * 100) / 100 : 0;
  }
  function sendToSheet(manual) {
    if (!S.data || S.data.wait || (S.data.pending && S.data.pending.length)) return;
    var url = null; try { url = DATA_API_URL; } catch (e) {}
    if (!url) { S.sheetMsg = "Sheet link not configured (DATA_API_URL)."; if (manual) render(); return; }
    var mk = S.data.yK.slice(0, 7), key = "ist:sheet:" + mk;
    if (!manual) { if (S.sentAt && Date.now() - S.sentAt < 3600e3) return; try { var t = +localStorage.getItem(key) || 0; if (Date.now() - t < 3600e3) return; } catch (e) {} }
    S.sentAt = Date.now();
    var rows = sheetRows(); if (!rows.length) return;
    try { localStorage.setItem(key, String(Date.now())); } catch (e) {}
    S.sheetMsg = "Sending " + rows.length + " SKUs to the sheet…"; if (manual) render();
    fetch(url, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "inbound_st_rows", monthKey: mk, monthLabel: S.data.curKey, rows: rows }) })
      .then(function () { S.sheetMsg = "Sent " + rows.length + " SKUs to the sheet · " + new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }); })
      .catch(function (e) { S.sheetMsg = "Could not send to the sheet: " + ((e && e.message) || e); try { localStorage.removeItem(key); } catch (x) {} })
      .then(function () { if (isActive()) render(); });
  }
  function exportCsv() {
    var q = function (v) { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }, r4 = function (v) { return v == null ? "" : Math.round(v * 10000) / 10000; };
    var head = ["SKU", "Name", "Category", "First inbound this month", "Last inbound", "Inbound lines", "Beginning Inventory", "Total Purchases", "RTOS", "Available", "Confirmed this month", "ST % (Confirmed)", "Target to date", "Target confirmed", "Gap", "Status", "Sold from inbound %", "First buy", "Confirmed last month", "Active days last month", "Avg conf/active day last month", "Confirmed since inbound", "Active days since inbound", "Avg conf/active day since", "Change %", "Top merchant last month ID", "Top merchant last month", "Top merchant last month ACM", "Top share last month", "Top merchant last month avg conf/active day", "Top merchant last month active days", "Top merchant since ID", "Top merchant since", "Top merchant since ACM", "Top share since", "Top merchant since avg conf/active day", "Top merchant since active days", "Same merchant", "Stock now", "DOH"];
    var rows = sorted(filtered()).map(function (r) { var b = r.topB[0] || {}, a = r.topA[0] || {}; return [r.sku, r.name, r.cat, r.firstK, r.lastK, r.nIn, r.begInv, r.qty, r.rtos, r.denom, r.conf, r4(r.st), r4(r.tgt), r.tgtCnf == null ? "" : Math.round(r.tgtCnf), r.gap == null ? "" : Math.round(r.gap), r.status, r4(r.soldInb), r.firstBuy ? "Yes" : "No", r.bTot, r.bAct, r4(r.bAvg), r.aTot, r.aAct, r4(r.aAvg), r4(r.lift), b.id, b.name, b.acm, r4(b.share), b.id ? r4(b.avg) : "", b.id ? b.act : "", a.id, a.name, a.acm, r4(a.share), a.id ? r4(a.avg) : "", a.id ? a.act : "", r.same == null ? "" : r.same ? "Yes" : "No", r.cur, r.doh == null ? "" : Math.round(r.doh)].map(q).join(","); });
    var el = document.createElement("a"); el.href = URL.createObjectURL(new Blob(["﻿" + [head.join(",")].concat(rows).join("\n")], { type: "text/csv" })); el.download = "inbound-sellthrough-" + dk(Date.now()) + ".csv"; document.body.appendChild(el); el.click(); el.remove();
  }

  // v1.18.23 — the body the sheet gets, without sending it (the nightly 00:00 refresh posts it from the Worker and reads the answer)
  function payload() {
    var s = st(); if (!s || !(s.debundleMap || []).length || !(s.allParsedRowsFull || []).length) return { wait: "data not loaded" };
    var sg = sig(); if (!S.data || sg !== S.sig) { S.sig = sg; S.data = compute(); }
    if (S.data.wait) return /^No inbound/.test(S.data.wait) ? { skip: S.data.wait } : { wait: S.data.wait };
    if (S.data.pending && S.data.pending.length) return { wait: "loading " + S.data.pending.join(", ") };
    var rows = sheetRows(); if (!rows.length) return { wait: "no rows" };
    return { body: { action: "inbound_st_rows", monthKey: S.data.yK.slice(0, 7), monthLabel: S.data.curKey, rows: rows } };
  }
  window.TaagerInboundSt = { state: S, compute: compute, payload: payload, render: function () { S.sig = ""; render(); } };
  // Background send from ANY page of the dashboard (not only this tab): every 5 min it checks whether this month was sent
  // in the last hour (this browser); if not and all the data is loaded, it computes the table quietly and sends it.
  // First check 3 min after the page opens, so every Metabase source has finished loading.
  function bgDue() {
    if (S.sentAt && Date.now() - S.sentAt < 3600e3) return false;
    var y = new Date(Date.now() - 864e5), mk = y.getFullYear() + "-" + pad(y.getMonth() + 1);
    try { if (Date.now() - (+localStorage.getItem("ist:sheet:" + mk) || 0) < 3600e3) return false; } catch (e) {}
    return true;
  }
  function bg() {
    try {
      var s = st();
      if (!window.__TAAGER_NIGHTLY && !isActive() && bgDue() && s && (s.debundleMap || []).length && (s.allParsedRowsFull || []).length) {
        var sg = sig(); if (!S.data || sg !== S.sig) { S.sig = sg; S.data = compute(); }
        if (!S.data.wait && !(S.data.pending && S.data.pending.length)) sendToSheet(false);
      }
    } catch (e) { /* never break the page */ }
    setTimeout(bg, 5 * 60e3);
  }
  function boot() {
    C = window.TowerCore; if (!C || !C.registerView) { setTimeout(boot, 300); return; }
    C.registerView(VIEW, { sectionId: SECTION, navId: NAV, label: "Inbound Sellthrough", sub: "SKUs received this month · Sellthrough Rate Panel criteria (Beg Inv + Purchases + RTOS) vs 3% a day · top merchant last month vs since the inbound", open: true, render: function (host) { S.host = host; render(host); } });
    var nav = $(NAV); if (nav && !nav.dataset.ist) { nav.dataset.ist = "1"; nav.addEventListener("click", function () { window.switchView(VIEW); }); }
    setTimeout(bg, 3 * 60e3);
    // v1.18.23 — deep link from the daily email: ?view=inbst opens this page once the user is signed in
    var want = false; try { want = new URLSearchParams(location.search).get("view") === "inbst"; } catch (e) {}
    if (want) { var n = 0, iv = setInterval(function () { n++; var u = typeof getLoggedInUser === "function" ? getLoggedInUser() : null; if (u || n > 120) { clearInterval(iv); if (u && window.switchView) window.switchView(VIEW); } }, 500); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 150); }); else setTimeout(boot, 150);
})();
