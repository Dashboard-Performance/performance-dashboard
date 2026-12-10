/* Inbound Sellthrough (v1.18.22) — Supply Chain. Every single SKU received this month or last month:
   - ST% since inbound = confirmed pieces (single + debundled from bundles) from the first inbound day to yesterday
                         ÷ (Good-item stock on the inbound morning from Stock_Archive + every inbound qty since then).
   - Target to date    = 90% × days since inbound ÷ 30 (capped at 90%) → On target / Below target.
   - Avg confirmed per active day (a day with ≥ 1 confirmed piece) in the 30 days before the first inbound vs. since it.
   - Top merchant by share of the SKU's confirmed pieces in the 30 days before the inbound (who we bought it for) and since it.
   Sources (already loaded by the dashboard): state.inboundRows (Inbound), state.allParsedRowsFull (Match API, Nov →),
   the history tab for older days (histLoadMonth), state.debundleMap, state.weeklyInventoryRows (Stock_Archive = Inventory_Archive
   Good item summed per SKU, archived every morning). */
(function () {
  "use strict";
  var C = null, VIEW = "inboundSellthrough", SECTION = "viewInboundSellthrough", NAV = "navInboundSellthrough";
  var TARGET = 0.9, MONTH_DAYS = 30, BEFORE_DAYS = 30, PAGE = 50;
  var S = { host: null, sig: "", data: null, q: "", cat: "all", month: "all", status: "all", hidePack: true, sort: "denom", dir: -1, page: 0, open: null, timer: null };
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
  function sig() {
    var s = st(); if (!s) return "";
    var h = H(), hs = h ? Array.from(h.rows.keys()).map(function (k) { return k + ":" + (h.rows.get(k) || []).length; }).join(",") + "|" + h.loading.size : "";
    return [(s.allParsedRowsFull || []).length, (s.inboundRows || []).length, (s.weeklyInventoryRows || []).length, (s.debundleMap || []).length, hs].join("|");
  }
  function compute() {
    var s = st(); if (!s) return { wait: "Waiting for the dashboard data…" };
    var inb = s.inboundRows || [], sales = s.allParsedRowsFull || s.allParsedRows || [], inv = s.weeklyInventoryRows || [];
    if (!inb.length || !sales.length) return { wait: "Waiting for the Inbound sheet and Match API to load…" };
    var now = new Date(), todayN = dnum(dk(now.getTime())), yN = todayN - 1;
    var startTs = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), thisMonthN = dnum(dk(new Date(now.getFullYear(), now.getMonth(), 1).getTime()));

    // 1) inbound per SKU since the 1st of last month
    var skus = new Map();
    inb.forEach(function (r) {
      if (!r.sku || !r.rcvTs || r.rcvTs < startTs) return;
      var k = dk(r.rcvTs), n = dnum(k); if (n > todayN) return;
      var o = skus.get(r.sku); if (!o) { o = { sku: r.sku, name: r.name || "", cat: r.cat || "", lines: [], qty: 0, firstN: n, lastN: n }; skus.set(r.sku, o); }
      o.lines.push({ k: k, n: n, po: r.po || "", qty: +r.rcvQty || 0 }); o.qty += +r.rcvQty || 0;
      if (n < o.firstN) o.firstN = n; if (n > o.lastN) o.lastN = n; if (!o.name && r.name) o.name = r.name; if (!o.cat && r.cat) o.cat = r.cat;
    });
    if (!skus.size) return { wait: "No inbound this month or last month." };
    var minNeedN = Infinity; skus.forEach(function (o) { if (o.firstN - BEFORE_DAYS < minNeedN) minNeedN = o.firstN - BEFORE_DAYS; });

    // 2) days before the Match API start come from the history tab (month by month, cached)
    var matchStartN = Infinity; sales.forEach(function (r) { if (r.timestamp) { var n = dnum(dk(r.timestamp)); if (n < matchStartN) matchStartN = n; } });
    var histRows = [], pending = [], missing = [], h = H();
    if (h && minNeedN < matchStartN) {
      var labels = []; for (var n = minNeedN; n < matchStartN; n++) { var L = monthLabel(n); if (labels.indexOf(L) < 0) labels.push(L); }
      labels.forEach(function (L) {
        if (h.rows.has(L)) { var hr = h.rows.get(L) || []; if (!hr.length) missing.push(L); histRows = histRows.concat(hr); }
        else if (h.months.indexOf(L) >= 0) { pending.push(L); try { histLoadMonth(L); } catch (e) {} }
      });
    }

    // 3) debundle → per single SKU: rows of {n, merchantId, pcs}
    var pm = new Map();
    (s.debundleMap || []).forEach(function (r) { if (!r.productId || !r.singleId) return; if (!pm.has(r.productId)) pm.set(r.productId, []); pm.get(r.productId).push({ id: r.singleId, q: +r.quantity || 1 }); });
    var bySingle = new Map(), names = new Map();
    function add(r, n) {
      var cp = +r.confirmedPieces || 0; if (!cp) return;
      if (r.merchantId && r.merchantName && !names.has(r.merchantId)) names.set(r.merchantId, r.merchantName);
      var maps = pm.get(r.sku) || [{ id: r.sku, q: 1 }];
      for (var i = 0; i < maps.length; i++) {
        var id = maps[i].id; if (!skus.has(id)) continue;
        var arr = bySingle.get(id); if (!arr) { arr = []; bySingle.set(id, arr); }
        arr.push({ n: n, m: r.merchantId || "?", p: cp * maps[i].q });
      }
    }
    sales.forEach(function (r) { if (!r.timestamp) return; var n = dnum(dk(r.timestamp)); if (n >= minNeedN && n <= yN) add(r, n); });
    histRows.forEach(function (r) { if (!r.timestamp) return; var n = dnum(dk(r.timestamp)); if (n >= minNeedN && n < matchStartN) add(r, n); });
    var info = s.merchantInfoMap; if (info && info.forEach) info.forEach(function (v, id) { if (v && v.merchantName && !names.has(id)) names.set(id, v.merchantName); });

    // 4) stock archive (morning snapshot) per SKU per day
    var cols = (s.weeklyInventoryDateCols || []).map(function (c) { return { label: c.label, n: dnum(dk(c.ts)) }; }).sort(function (a, b) { return a.n - b.n; });
    var invBy = new Map(); inv.forEach(function (r) { invBy.set(r.sku, r); });
    var lastCol = cols.length ? cols[cols.length - 1] : null;
    function stockOn(sku, n) {
      var r = invBy.get(sku), c = null;
      for (var i = cols.length - 1; i >= 0; i--) if (cols[i].n <= n) { c = cols[i]; break; }
      if (!c) return { v: null, k: null, exact: false };
      return { v: r ? (+r.byDate.get(c.label) || 0) : 0, k: kOf(c.n), exact: c.n === n };
    }

    // 5) one row per SKU
    var rows = [];
    skus.forEach(function (o) {
      var D = o.firstN, days = Math.max(0, yN - D + 1), arr = bySingle.get(o.sku) || [];
      var bDay = new Map(), aDay = new Map(), bM = new Map(), aM = new Map(), bTot = 0, aTot = 0;
      arr.forEach(function (x) {
        if (x.n >= D - BEFORE_DAYS && x.n < D) { bTot += x.p; bDay.set(x.n, (bDay.get(x.n) || 0) + x.p); bM.set(x.m, (bM.get(x.m) || 0) + x.p); }
        else if (x.n >= D && x.n <= yN) { aTot += x.p; aDay.set(x.n, (aDay.get(x.n) || 0) + x.p); aM.set(x.m, (aM.get(x.m) || 0) + x.p); }
      });
      function act(m) { var c = 0; m.forEach(function (v) { if (v > 0) c++; }); return c; }
      function tops(m, tot) { return Array.from(m.entries()).filter(function (e) { return e[1] > 0; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 5).map(function (e) { return { id: e[0], name: names.get(e[0]) || "", pcs: e[1], share: tot ? e[1] / tot : 0 }; }); }
      var sk = stockOn(o.sku, D), cur = lastCol ? stockOn(o.sku, lastCol.n) : { v: null };
      var stock0 = sk.v == null ? 0 : sk.v, denom = stock0 + o.qty;
      var stp = denom > 0 ? aTot / denom : null, tgt = days > 0 ? TARGET * Math.min(days, MONTH_DAYS) / MONTH_DAYS : null;
      var bA = act(bDay), aA = act(aDay), bAvg = bA ? bTot / bA : 0, aAvg = aA ? aTot / aA : 0;
      var tb = tops(bM, bTot), ta = tops(aM, aTot);
      var status = days <= 0 ? "new" : (stp != null && stp >= tgt ? "on" : "below");
      rows.push({
        sku: o.sku, name: o.name, cat: o.cat, pack: PACK.test(o.cat || "") || PACK_NAME.test(o.name || ""), firstK: kOf(D), lastK: kOf(o.lastN), month: D >= thisMonthN ? "this" : "last",
        lines: o.lines.sort(function (a, b) { return a.n - b.n; }), nIn: o.lines.length, qty: o.qty,
        stock0: sk.v, stockK: sk.k, stockExact: sk.exact, denom: denom, days: days, conf: aTot, st: stp, tgt: tgt, pace: stp != null && tgt ? stp / tgt : null, status: status,
        bTot: bTot, bAct: bA, bAvg: bAvg, aAct: aA, aAvg: aAvg, lift: bAvg > 0 ? aAvg / bAvg - 1 : null,
        topB: tb, topA: ta, same: tb[0] && ta[0] ? tb[0].id === ta[0].id : null,
        cur: cur.v, used: cur.v != null && denom > 0 ? (denom - cur.v) / denom : null, cover: cur.v != null && days > 0 && aTot > 0 ? cur.v / (aTot / days) : null
      });
    });
    return { rows: rows, pending: pending, missing: missing, yK: kOf(yN), stockLast: lastCol ? lastCol.label : "", matchStartK: isFinite(matchStartN) ? kOf(matchStartN) : "" };
  }

  // ------------------------------------------------------------------ view
  var COLS = [
    ["sku", "SKU", "s"], ["firstK", "First inbound", "s"], ["qty", "Inbound qty", "n"], ["stock0", "Stock on inbound day", "n"], ["denom", "Available", "n"],
    ["days", "Days", "n"], ["conf", "Confirmed since", "n"], ["st", "ST %", "n"], ["tgt", "Target to date", "n"], ["pace", "Status", "n"],
    ["bAvg", "Avg conf / active day — before", "n"], ["aAvg", "Avg conf / active day — since", "n"], ["lift", "Change", "n"],
    ["topB", "Top merchant before (30d)", "t"], ["topA", "Top merchant since inbound", "t"], ["cur", "Stock now", "n"], ["used", "Stock used", "n"], ["cover", "Days of cover", "n"]
  ];
  function filtered() {
    var q = S.q.trim().toLowerCase();
    return (S.data.rows || []).filter(function (r) {
      if (S.hidePack && r.pack) return false;
      if (S.cat !== "all" && r.cat !== S.cat) return false;
      if (S.month !== "all" && r.month !== S.month) return false;
      if (S.status !== "all" && r.status !== S.status) return false;
      if (q && (r.sku + " " + r.name + " " + (r.topB[0] ? r.topB[0].name + " " + r.topB[0].id : "") + " " + (r.topA[0] ? r.topA[0].name + " " + r.topA[0].id : "")).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function sortVal(r, k) { if (k === "topB" || k === "topA") return r[k][0] ? r[k][0].share : -1; var v = r[k]; return v == null ? -Infinity : v; }
  function sorted(list) { var k = S.sort, d = S.dir; return list.slice().sort(function (a, b) { var x = sortVal(a, k), y = sortVal(b, k); return (x < y ? -1 : x > y ? 1 : 0) * d; }); }
  function merch(t) { return t ? '<div class="ist-m"><b>' + esc(t.name || t.id) + '</b><span>' + esc(t.id) + " · " + pct(t.share, 0) + '</span></div>' : '<span class="tw-muted">—</span>'; }
  function statusPill(r) { return r.status === "new" ? '<span class="tw-pill">Today</span>' : r.status === "on" ? '<span class="tw-pill good">On target</span>' : '<span class="tw-pill bad">Below</span>'; }
  function css() {
    if ($("istCss")) return; var el = document.createElement("style"); el.id = "istCss";
    el.textContent = ".ist-tbl th{cursor:pointer;white-space:nowrap}.ist-tbl td{white-space:nowrap;vertical-align:top}.ist-tbl td.nm{white-space:normal;min-width:200px;max-width:280px}.ist-m{display:flex;flex-direction:column;line-height:1.25}.ist-m b{font-weight:600;max-width:190px;overflow:hidden;text-overflow:ellipsis}.ist-m span{font-size:11px;opacity:.7}.ist-up{color:#16a34a}.ist-dn{color:#dc2626}.ist-ap{font-size:11px;color:#d97706}.ist-sub{font-size:11px;opacity:.7}.ist-row{cursor:pointer}.ist-det td{background:rgba(148,163,184,.08);white-space:normal}.ist-det .g{position:sticky;left:12px;max-width:min(1100px,calc(100vw - 340px));display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}@media(max-width:900px){.ist-det .g{grid-template-columns:1fr}}.ist-det table{width:100%;font-size:12px}.ist-det td,.ist-det th{padding:3px 6px;background:none}.ist-same{font-size:11px;margin-top:2px}.ist-bar{height:6px;border-radius:3px;background:rgba(148,163,184,.25);margin-top:4px;position:relative;min-width:90px}.ist-bar i{position:absolute;left:0;top:0;bottom:0;border-radius:3px}.ist-bar u{position:absolute;top:-2px;bottom:-2px;width:2px;background:currentColor;opacity:.6}";
    document.head.appendChild(el);
  }
  function render(host) {
    css(); S.host = host || S.host || $(SECTION); if (!S.host) return;
    var sg = sig(); if (!S.data || sg !== S.sig) { S.sig = sg; S.data = compute(); }
    clearTimeout(S.timer);
    if (S.data.wait || (S.data.pending && S.data.pending.length)) { var poll = function () { if (!isActive()) return; if (sig() !== S.sig) render(); else S.timer = setTimeout(poll, 2000); }; S.timer = setTimeout(poll, 2000); }
    if (S.data.wait) { S.host.innerHTML = '<div class="tw-card"><div class="tw-empty">' + esc(S.data.wait) + '</div></div>'; return; }
    var all = S.data.rows, list = sorted(filtered()), cats = Array.from(new Set(all.map(function (r) { return r.cat; }).filter(Boolean))).sort();
    var on = 0, cnt = 0, conf = 0, den = 0, tgtW = 0, up = 0, cmp = 0, qty = 0;
    list.forEach(function (r) { qty += r.qty; if (r.status === "new") return; cnt++; if (r.status === "on") on++; conf += r.conf; den += r.denom; tgtW += r.tgt * r.denom; if (r.lift != null) { cmp++; if (r.lift > 0) up++; } });
    var wST = den ? conf / den : null, wT = den ? tgtW / den : null;
    var h = "";
    if (S.data.pending.length) h += '<div class="tw-msg">Loading ' + esc(S.data.pending.join(", ")) + ' from the history tab for the 30 days before early inbounds — the page refreshes by itself.</div>';
    if (S.data.missing && S.data.missing.length) h += '<div class="tw-msg">' + esc(S.data.missing.join(", ")) + ' could not be read from the history tab, so the "before" numbers of inbounds in the first days of ' + esc(monthLabel(dnum(S.data.matchStartK || "2026-11-01"))) + ' are incomplete. Reload the page to try again.</div>';
    h += '<div class="tw-stats"><div class="tw-stat"><span>SKUs received</span><b>' + int(list.length) + '</b></div>' +
      '<div class="tw-stat"><span>On target</span><b>' + int(on) + " / " + int(cnt) + '</b></div>' +
      '<div class="tw-stat"><span>Inbound qty</span><b>' + int(qty) + '</b></div>' +
      '<div class="tw-stat"><span>ST % (weighted)</span><b class="' + (wST != null && wT != null ? (wST >= wT ? "ist-up" : "ist-dn") : "") + '">' + pct(wST) + '</b></div>' +
      '<div class="tw-stat"><span>Target to date (weighted)</span><b>' + pct(wT) + '</b></div>' +
      '<div class="tw-stat"><span>Selling more per active day after inbound</span><b>' + int(up) + " / " + int(cmp) + '</b></div></div>';
    h += '<div class="tw-card"><div class="tw-toolbar">' +
      '<input id="istQ" placeholder="Search SKU / name / merchant" value="' + esc(S.q) + '" style="min-width:230px">' +
      '<select id="istMonth"><option value="all">This + last month</option><option value="this"' + (S.month === "this" ? " selected" : "") + '>First inbound this month</option><option value="last"' + (S.month === "last" ? " selected" : "") + '>First inbound last month</option></select>' +
      '<select id="istCat"><option value="all">All categories</option>' + cats.map(function (c) { return '<option' + (S.cat === c ? " selected" : "") + '>' + esc(c) + '</option>'; }).join("") + '</select>' +
      '<select id="istStatus"><option value="all">All statuses</option><option value="on"' + (S.status === "on" ? " selected" : "") + '>On target</option><option value="below"' + (S.status === "below" ? " selected" : "") + '>Below target</option><option value="new"' + (S.status === "new" ? " selected" : "") + '>Received today</option></select>' +
      '<label class="tw-muted" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="istPack"' + (S.hidePack ? " checked" : "") + '> Hide packaging (boxes, warranty cards)</label>' +
      '<button class="btn btn-outline small" id="istCsv">Export CSV</button></div>';
    h += '<div class="tw-muted" style="margin:4px 0 10px">ST % = confirmed pieces (single + inside bundles) from the first inbound day to ' + esc(fmtDay(S.data.yK)) + ' ÷ (Good-item stock on the inbound morning + all inbound qty since). Target = 90% × days ÷ 30. Active day = a day with ≥ 1 confirmed piece. ST % can pass 100% when returned pieces go back to stock and sell again — Stock used shows the physical side (available − stock now) ÷ available. Click a row for the inbound lines and the top 5 merchants.</div>';
    var pg = Math.max(1, Math.ceil(list.length / PAGE)); if (S.page >= pg) S.page = pg - 1;
    h += '<div class="tw-scroll"><table class="tw-table ist-tbl"><thead><tr>' + COLS.map(function (c) { return '<th data-k="' + c[0] + '"' + (c[2] === "n" ? ' class="r"' : "") + '>' + esc(c[1]) + (S.sort === c[0] ? (S.dir < 0 ? " ▼" : " ▲") : "") + '</th>'; }).join("") + '</tr></thead><tbody>';
    list.slice(S.page * PAGE, S.page * PAGE + PAGE).forEach(function (r) {
      var barW = r.st == null ? 0 : Math.min(100, r.st / TARGET * 100), tgtL = r.tgt == null ? null : Math.min(100, r.tgt / TARGET * 100), col = r.status === "on" ? "#16a34a" : r.status === "below" ? "#dc2626" : "#94a3b8";
      h += '<tr class="ist-row" data-sku="' + esc(r.sku) + '">' +
        '<td class="nm"><b>' + esc(r.sku) + '</b><div class="ist-sub">' + esc(r.name) + ' · ' + esc(r.cat) + '</div></td>' +
        '<td>' + fmtDay(r.firstK) + (r.nIn > 1 ? '<div class="ist-sub">' + r.nIn + ' lines · last ' + fmtDay(r.lastK) + '</div>' : "") + '</td>' +
        '<td class="r">' + int(r.qty) + '</td>' +
        '<td class="r">' + (r.stock0 == null ? "—" : int(r.stock0)) + (r.stock0 != null && !r.stockExact ? '<div class="ist-ap" title="No archive for the inbound day — nearest earlier morning used">≈ ' + fmtDay(r.stockK) + '</div>' : "") + '</td>' +
        '<td class="r">' + int(r.denom) + '</td>' +
        '<td class="r">' + int(r.days) + '</td>' +
        '<td class="r">' + int(r.conf) + '</td>' +
        '<td class="r"><b>' + pct(r.st) + '</b><div class="ist-bar"><i style="width:' + barW + '%;background:' + col + '"></i>' + (tgtL != null ? '<u style="left:' + tgtL + '%"></u>' : "") + '</div></td>' +
        '<td class="r">' + pct(r.tgt) + '</td>' +
        '<td>' + statusPill(r) + (r.pace != null ? '<div class="ist-sub">' + pct(r.pace, 0) + ' of target</div>' : "") + '</td>' +
        '<td class="r">' + dec(r.bAvg) + '<div class="ist-sub">' + int(r.bAct) + ' active days</div></td>' +
        '<td class="r">' + dec(r.aAvg) + '<div class="ist-sub">' + int(r.aAct) + ' of ' + int(r.days) + ' days</div></td>' +
        '<td class="r ' + (r.lift == null ? "" : r.lift >= 0 ? "ist-up" : "ist-dn") + '">' + (r.lift == null ? (r.aAvg > 0 ? "new" : "—") : (r.lift >= 0 ? "+" : "") + pct(r.lift, 0)) + '</td>' +
        '<td>' + merch(r.topB[0]) + '</td>' +
        '<td>' + merch(r.topA[0]) + (r.same == null ? "" : '<div class="ist-same ' + (r.same ? "ist-up" : "ist-dn") + '">' + (r.same ? "Same merchant" : "Changed") + '</div>') + '</td>' +
        '<td class="r">' + (r.cur == null ? "—" : int(r.cur)) + '</td>' +
        '<td class="r" title="(Available − stock now) ÷ Available — physical stock that left the warehouse, net of returns">' + pct(r.used, 0) + '</td>' +
        '<td class="r">' + (r.cover == null ? "—" : int(r.cover)) + '</td></tr>';
      if (S.open === r.sku) h += detail(r);
    });
    if (!list.length) h += '<tr><td colspan="' + COLS.length + '" class="tw-empty">No SKU matches these filters.</td></tr>';
    h += '</tbody></table></div><div class="tw-toolbar" style="justify-content:space-between;margin-top:8px"><span class="tw-muted">' + int(list.length) + ' SKUs · stock archive up to ' + esc(S.data.stockLast) + ' (morning)</span><span><button class="btn btn-outline small" id="istPrev"' + (S.page <= 0 ? " disabled" : "") + '>Prev</button> <span class="tw-muted">Page ' + (S.page + 1) + ' of ' + pg + '</span> <button class="btn btn-outline small" id="istNext"' + (S.page >= pg - 1 ? " disabled" : "") + '>Next</button></span></div></div>';
    S.host.innerHTML = h; wire();
  }
  function detail(r) {
    function tbl(t, title, tot) {
      return '<div><h4 style="margin:0 0 6px">' + esc(title) + ' <span class="tw-muted">(' + int(tot) + ' pcs)</span></h4>' + (t.length ? '<table><thead><tr><th>Merchant</th><th class="r">Pcs</th><th class="r">Share</th></tr></thead><tbody>' + t.map(function (x) { return '<tr><td>' + esc(x.name || "—") + ' <span class="tw-muted">' + esc(x.id) + '</span></td><td class="r">' + int(x.pcs) + '</td><td class="r">' + pct(x.share, 0) + '</td></tr>'; }).join("") + '</tbody></table>' : '<div class="tw-muted">No confirmed pieces.</div>') + '</div>';
    }
    var lines = '<div><h4 style="margin:0 0 6px">Inbound lines</h4><table><thead><tr><th>Date</th><th>PO</th><th class="r">Qty</th></tr></thead><tbody>' + r.lines.map(function (l) { return '<tr><td>' + fmtDay(l.k) + '</td><td>' + esc(l.po) + '</td><td class="r">' + int(l.qty) + '</td></tr>'; }).join("") + '</tbody></table></div>';
    return '<tr class="ist-det"><td colspan="' + COLS.length + '"><div class="g">' + lines + tbl(r.topB, "Top merchants — 30 days before", r.bTot) + tbl(r.topA, "Top merchants — since inbound", r.conf) + '</div></td></tr>';
  }
  function wire() {
    var q = $("istQ"); if (q) q.addEventListener("input", function () { S.q = q.value; S.page = 0; clearTimeout(S.qt); S.qt = setTimeout(function () { render(); var n = $("istQ"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); });
    [["istMonth", "month"], ["istCat", "cat"], ["istStatus", "status"]].forEach(function (p) { var el = $(p[0]); if (el) el.addEventListener("change", function () { S[p[1]] = el.value; S.page = 0; render(); }); });
    var pk = $("istPack"); if (pk) pk.addEventListener("change", function () { S.hidePack = pk.checked; S.page = 0; render(); });
    var pv = $("istPrev"), nx = $("istNext"); if (pv) pv.onclick = function () { S.page--; render(); }; if (nx) nx.onclick = function () { S.page++; render(); };
    var cv = $("istCsv"); if (cv) cv.onclick = exportCsv;
    S.host.querySelectorAll(".ist-tbl th[data-k]").forEach(function (th) { th.onclick = function () { var k = th.getAttribute("data-k"); if (S.sort === k) S.dir = -S.dir; else { S.sort = k; S.dir = -1; } render(); }; });
    S.host.querySelectorAll(".ist-row").forEach(function (tr) { tr.onclick = function () { var k = tr.getAttribute("data-sku"); S.open = S.open === k ? null : k; render(); }; });
  }
  function exportCsv() {
    var q = function (v) { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }, r4 = function (v) { return v == null ? "" : Math.round(v * 10000) / 10000; };
    var head = ["SKU", "Name", "Category", "First inbound", "Last inbound", "Inbound lines", "Inbound qty", "Stock on inbound day", "Stock date used", "Available", "Days", "Confirmed since inbound", "ST %", "Target to date", "Status", "Confirmed 30d before", "Active days before", "Avg conf/active day before", "Active days since", "Avg conf/active day since", "Change %", "Top merchant before ID", "Top merchant before", "Top share before", "Top merchant since ID", "Top merchant since", "Top share since", "Same merchant", "Stock now", "Stock used %", "Days of cover"];
    var rows = sorted(filtered()).map(function (r) { var b = r.topB[0] || {}, a = r.topA[0] || {}; return [r.sku, r.name, r.cat, r.firstK, r.lastK, r.nIn, r.qty, r.stock0, r.stockK, r.denom, r.days, r.conf, r4(r.st), r4(r.tgt), r.status, r.bTot, r.bAct, r4(r.bAvg), r.aAct, r4(r.aAvg), r4(r.lift), b.id, b.name, r4(b.share), a.id, a.name, r4(a.share), r.same == null ? "" : r.same ? "Yes" : "No", r.cur, r4(r.used), r.cover == null ? "" : Math.round(r.cover)].map(q).join(","); });
    var el = document.createElement("a"); el.href = URL.createObjectURL(new Blob(["﻿" + [head.join(",")].concat(rows).join("\n")], { type: "text/csv" })); el.download = "inbound-sellthrough-" + dk(Date.now()) + ".csv"; document.body.appendChild(el); el.click(); el.remove();
  }

  window.TaagerInboundSt = { state: S, compute: compute, render: function () { S.sig = ""; render(); } };
  function boot() {
    C = window.TowerCore; if (!C || !C.registerView) { setTimeout(boot, 300); return; }
    C.registerView(VIEW, { sectionId: SECTION, navId: NAV, label: "Inbound Sellthrough", sub: "SKUs received this month and last month · ST % vs the 90% monthly target · demand and top merchant before vs since the inbound", open: true, render: function (host) { S.host = host; render(host); } });
    var nav = $(NAV); if (nav && !nav.dataset.ist) { nav.dataset.ist = "1"; nav.addEventListener("click", function () { window.switchView(VIEW); }); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 150); }); else setTimeout(boot, 150);
})();
