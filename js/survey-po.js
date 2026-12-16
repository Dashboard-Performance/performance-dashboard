/* Survey & PO (v1.18.29) — Supply Chain. The OPEN lines of the purchase-request app (Survey → request → PO in Odoo → budget approval → in transit),
   read from the "APP DATA" tab of the Supply Chain ROP sheet through the Worker (action appData → Apps Script app_data).
   Nothing is calculated here that the tab does not already say:
   - Waiting approval = Waiting manager approval · Waiting commercial approval · Waiting budget approval.   Waiting procurement reply is its own group (the buyer has not replied).
   - Approved = lines past budget approval: In transit · Partially received · Arrived, to be received.
   - Qty of an approved line = the tab's "in transit QTY" (Available qty; minus Received qty when Partially received). Waiting lines: Available qty, or Requested qty while it is empty.
   - ETA of an approved line = the tab's "ETA in transit" (an ETA that already passed counts as TODAY, the same rule the planning sheet uses); waiting lines = "ETA pending" (an estimate).
   - Value = qty × the unit price of the buyer's reply. */
(function () {
  "use strict";
  var C = null, VIEW = "surveyPo", SECTION = "viewSurveyPo", NAV = "navSurveyPo", PAGE = 50, POLL_MS = 120000;
  var S = { host: null, data: null, loading: false, err: "", q: "", seg: "all", status: "all", cat: "all", day: "all", sort: "eta", dir: 1, page: 0, open: null, timer: null, qt: null, info: false, rows: [] };
  var TZ = "Africa/Cairo";
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function int(v) { return v == null || !isFinite(v) ? "—" : Math.round(+v).toLocaleString("en-US"); }
  function money(v) { return v == null || !isFinite(v) ? "—" : "EGP " + Math.round(+v).toLocaleString("en-US"); }
  function price(v) { return v == null || !isFinite(v) ? "—" : (+v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function isActive() { var v = $(SECTION); return !!(v && v.classList.contains("active-view")); }
  function todayKey() { try { return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); } catch (e) { var d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); } }
  function dnum(k) { var p = String(k).slice(0, 10).split("-"); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }
  function fmtDay(k) { if (!k) return "—"; var p = String(k).slice(0, 10).split("-"); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); }
  function fmtDT(k) { if (!k) return "—"; var t = String(k).length > 10 ? " · " + String(k).slice(11, 16) : ""; return fmtDay(k) + t; }

  // ------------------------------------------------------------------ model
  var ORDER = { "waiting procurement reply": 1, "waiting manager approval": 2, "waiting commercial approval": 3, "waiting budget approval": 4, "in transit": 5, "partially received": 6, "arrived, to be received": 7 };
  function grpOf(st) { var l = String(st).toLowerCase(); return l === "waiting procurement reply" ? "reply" : /^waiting/.test(l) ? "approval" : l === "arrived, to be received" ? "arrived" : "transit"; }
  function build(rows, today) {
    var tn = dnum(today);
    return (rows || []).map(function (r) {
      var g = grpOf(r.status), approved = g === "transit" || g === "arrived";
      var qty = approved ? (r.toCome != null ? r.toCome : (r.availQty || 0)) : ((r.availQty || 0) > 0 ? r.availQty : (r.reqQty || 0));
      var etaK = approved ? (r.etaTransit || r.eta || "") : (r.etaPending || "");
      var late = g === "transit" && r.eta && dnum(r.eta) < tn ? tn - dnum(r.eta) : 0;
      var dd = etaK ? dnum(etaK) - tn : null;
      return Object.assign({}, r, { g: g, approved: approved, qty: qty, qtyBasis: approved ? "to come" : ((r.availQty || 0) > 0 ? "available" : "requested"), val: r.price > 0 ? qty * r.price : null, etaK: etaK, dd: dd, late: late,
        due: g === "transit" && etaK && dd <= 0, ord: ORDER[String(r.status).toLowerCase()] || 9 });
    });
  }
  function bucket(r) { if (r.g !== "transit" || !r.etaK) return ""; return r.dd <= 0 ? "today" : r.dd <= 6 ? "d" + r.dd : "later"; }
  function sum(a, f) { var t = 0; a.forEach(function (x) { t += +f(x) || 0; }); return t; }
  function skus(a) { var s = {}; a.forEach(function (x) { s[x.sku] = 1; }); return Object.keys(s).length; }

  function segOk(r) { var s = S.seg; return s === "all" || (s === "approval" && r.g === "approval") || (s === "approved" && r.approved) || (s === "reply" && r.g === "reply") || (s === "arrived" && r.g === "arrived"); }
  function filtered(skipSeg) {
    var q = S.q.trim().toLowerCase();
    return S.rows.filter(function (r) {
      if (!skipSeg && !segOk(r)) return false;
      if (S.status !== "all" && r.status !== S.status) return false;
      if (S.cat !== "all" && r.cat !== S.cat) return false;
      if (S.day !== "all" && bucket(r) !== S.day) return false;
      if (q && (r.sku + " " + r.name + " " + r.pr + " " + r.odoo + " " + r.supplier + " " + r.buyer + " " + r.requestedBy).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  var COLS = [["sku", "Product"], ["odoo", "Request / PO"], ["ord", "Status"], ["qty", "Qty"], ["val", "Value"], ["supplier", "Supplier"], ["eta", "ETA"]];
  function sortVal(r, k) {
    if (k === "eta") return r.etaK || "9999";
    if (k === "val") return r.val == null ? -1 : r.val;
    if (k === "odoo") return r.odoo || "~";
    var v = r[k]; return v == null ? "" : v;
  }
  function sorted(list) { var k = S.sort, d = S.dir; return list.slice().sort(function (a, b) { var x = sortVal(a, k), y = sortVal(b, k); var c = x < y ? -1 : x > y ? 1 : 0; return c ? c * d : (a.sku < b.sku ? -1 : 1); }); }

  // ------------------------------------------------------------------ load
  function load(fresh) {
    if (S.loading) return; S.loading = true;
    C.wfetch("appData", { timeout: 90000 }, fresh ? "&fresh=1" : "").then(function (j) {
      if (!j || j.success === false) throw new Error((j && j.message) || "failed");
      S.data = j; S.err = ""; S.day0 = todayKey(); S.rows = build(j.rows, S.day0);
    }).catch(function (e) { S.err = (e && e.message) || "failed"; })
      .then(function () { S.loading = false; if (isActive()) render(); });
  }
  function tick() { clearTimeout(S.timer); if (!isActive()) return; S.timer = setTimeout(function () { load(false); tick(); }, POLL_MS); }

  // ------------------------------------------------------------------ view
  function css() {
    if ($("spoCss")) return; var el = document.createElement("style"); el.id = "spoCss";
    el.textContent = [
      ".spo{--g:#10b981;--r:#ef4444;--o:#f59e0b;--b:#3b82f6;--p:#8b5cf6;display:flex;flex-direction:column;gap:14px}",
      ".spo-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}@media(max-width:1300px){.spo-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}@media(max-width:700px){.spo-kpis{grid-template-columns:1fr 1fr}}",
      ".spo-k{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:16px;padding:16px 18px;display:flex;flex-direction:column;gap:6px;min-width:0}",
      ".spo-k .l{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-dim);font-weight:600}.spo-k .v{font-size:26px;font-weight:700;letter-spacing:-.02em;line-height:1.1}.spo-k .v small{font-size:13px;font-weight:600;color:var(--text-dim);margin-left:4px}.spo-k .s{font-size:12px;color:var(--text-dim)}",
      ".spo-k.hot{border-color:rgba(16,185,129,.55)}",
      ".spo-card{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:18px;padding:16px 18px}.spo-card h3{margin:0 0 4px;font-size:15px}.spo-card .sub{font-size:12px;color:var(--text-dim);margin-bottom:10px}",
      ".spo-days{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:8px}@media(max-width:900px){.spo-days{grid-template-columns:repeat(4,minmax(0,1fr))}}",
      ".spo-d{border:1px solid var(--line);border-radius:12px;padding:10px 12px;cursor:pointer;background:rgba(0,0,0,.12);display:flex;flex-direction:column;gap:3px;min-width:0}.spo-d:hover{border-color:var(--text-dim)}.spo-d.on{border-color:var(--b);background:rgba(59,130,246,.1)}",
      ".spo-d .n{font-size:11px;color:var(--text-dim);text-transform:uppercase;letter-spacing:.05em;font-weight:600}.spo-d .q{font-size:18px;font-weight:700}.spo-d .c{font-size:11px;color:var(--text-dim)}",
      ".spo-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center}",
      ".spo-search{flex:1 1 240px;max-width:340px}.spo-search input{width:100%;box-sizing:border-box;background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;padding:9px 12px;color:var(--text);font:inherit;font-size:13px}",
      ".spo-seg{display:inline-flex;flex-wrap:wrap;background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;padding:3px;gap:2px}.spo-seg button{font:inherit;font-size:12.5px;font-weight:600;padding:6px 12px;border-radius:7px;border:0;background:transparent;color:var(--text-dim);cursor:pointer}.spo-seg button.on{background:var(--b);color:#fff}.spo-seg em{font-style:normal;opacity:.75;margin-left:3px}",
      ".spo-sel{background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;padding:8px 10px;color:var(--text);font:inherit;font-size:12.5px}",
      ".spo-sp{flex:1}.spo-btn{background:transparent;border:1px solid var(--line);border-radius:10px;padding:8px 12px;color:var(--text);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}.spo-btn:hover{border-color:var(--text-dim)}.spo-btn[disabled]{opacity:.4;cursor:default}.spo-btn.on{border-color:var(--b)}",
      ".spo-help{margin-top:12px;padding:12px 14px;border-radius:12px;background:rgba(59,130,246,.07);border:1px solid rgba(59,130,246,.25);font-size:12.5px;line-height:1.65;color:var(--text-dim)}.spo-help b{color:var(--text)}",
      ".spo-tw{margin-top:14px;overflow-x:auto}.spo-t{width:100%;border-collapse:separate;border-spacing:0;font-size:13px}",
      ".spo-t th{text-align:left;font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--text-dim);font-weight:600;padding:10px 12px;border-bottom:1px solid var(--line);cursor:pointer;white-space:nowrap;user-select:none}.spo-t th.on{color:var(--text)}.spo-t th.r,.spo-t td.r{text-align:right}",
      ".spo-t td{padding:11px 12px;border-bottom:1px solid var(--line);vertical-align:middle}.spo-t tbody tr.row{cursor:pointer}.spo-t tbody tr.row:hover td{background:rgba(148,163,184,.06)}.spo-t tbody tr.row.open td{background:rgba(59,130,246,.07)}",
      ".spo-p{display:flex;flex-direction:column;gap:3px;min-width:190px;max-width:290px}.spo-p b{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}.spo-p .n{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text-dim);font-size:12px}",
      ".spo-cat{display:inline-block;width:max-content;font-size:10.5px;font-weight:600;padding:2px 8px;border-radius:999px;background:rgba(148,163,184,.14);color:var(--text-dim)}",
      ".spo-big{font-size:14px;font-weight:700;white-space:nowrap}.spo-sub{font-size:11.5px;color:var(--text-dim);white-space:nowrap;margin-top:2px}",
      ".spo-pill{display:inline-block;font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;white-space:nowrap}.spo-pill.reply{background:rgba(148,163,184,.18);color:var(--text-dim)}.spo-pill.approval{background:rgba(245,158,11,.15);color:var(--o)}.spo-pill.transit{background:rgba(59,130,246,.15);color:var(--b)}.spo-pill.arrived{background:rgba(16,185,129,.15);color:var(--g)}.spo-pill.late{background:rgba(239,68,68,.15);color:var(--r)}.spo-pill.today{background:rgba(16,185,129,.15);color:var(--g)}",
      ".spo-det td{background:rgba(148,163,184,.04)!important;padding:16px 18px}.spo-det .g{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px}@media(max-width:1000px){.spo-det .g{grid-template-columns:1fr}}",
      ".spo-det h4{margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--text-dim)}.spo-det table{width:100%;border-collapse:collapse;font-size:12.5px}.spo-det td{padding:5px 6px;border-bottom:1px solid var(--line)}.spo-det td:first-child{color:var(--text-dim);width:46%}",
      ".spo-foot{display:flex;justify-content:space-between;align-items:center;margin-top:12px;font-size:12px;color:var(--text-dim);flex-wrap:wrap;gap:8px}.spo-pg{display:flex;gap:8px;align-items:center}",
      ".spo-note{padding:10px 14px;border-radius:12px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.3);font-size:12.5px}.spo-note.bad{background:rgba(239,68,68,.08);border-color:rgba(239,68,68,.35)}",
      ".spo-empty{padding:34px;text-align:center;color:var(--text-dim)}"
    ].join("");
    document.head.appendChild(el);
  }
  function pill(r) { return '<span class="spo-pill ' + r.g + '">' + esc(r.status) + '</span>'; }
  function etaCell(r) {
    if (r.g === "arrived") return '<div class="spo-big">' + (r.ata ? "Arrived " + fmtDay(r.ata) : "Arrived") + '</div><div class="spo-sub">ETA was ' + fmtDay(r.eta || r.etaK) + '</div>';
    if (!r.etaK) return '<div class="spo-big">—</div><div class="spo-sub">' + (r.approved ? "no ETA in the app" : "no estimate yet") + '</div>';
    if (!r.approved) return '<div class="spo-big" style="color:var(--text-dim)">≈ ' + fmtDay(r.etaK) + '</div><div class="spo-sub">estimate · ' + (r.dd <= 0 ? "today" : "in " + r.dd + "d") + '</div>';
    var tag = r.late ? '<span class="spo-pill late">Late ' + r.late + 'd</span>' : r.dd <= 0 ? '<span class="spo-pill today">Today</span>' : '<span class="spo-sub" style="margin:0">in ' + r.dd + 'd</span>';
    return '<div class="spo-big">' + fmtDay(r.etaK) + ' ' + tag + '</div><div class="spo-sub">' + (r.late ? "app ETA " + fmtDay(r.eta) + " · counted as today" : r.firstEta && r.eta && r.firstEta !== r.eta ? "first ETA " + fmtDay(r.firstEta) : (r.budgetOn ? "ETA set " + fmtDay(r.budgetOn) : "approved line")) + (r.etaChanges ? " · changed " + r.etaChanges + "×" : "") + '</div>';
  }
  function prodCell(r) { return '<div class="spo-p"><b>' + esc(r.sku) + '</b><span class="n" title="' + esc(r.name) + '">' + esc(r.name || "—") + '</span>' + (r.cat ? '<span class="spo-cat">' + esc(r.cat) + '</span>' : "") + '</div>'; }
  function reqCell(r) { return '<div class="spo-big">' + (r.odoo ? esc(r.odoo) : '<span style="color:var(--text-dim);font-weight:600">No Odoo number yet</span>') + '</div><div class="spo-sub">Request #' + esc(r.reqNo || "—") + (r.reqType ? " · " + esc(r.reqType) : "") + (r.orderType ? " · " + esc(r.orderType) : "") + '</div><div class="spo-sub">' + fmtDay(r.requestedOn) + (r.requestedBy ? " · " + esc(r.requestedBy) : "") + '</div>'; }
  function qtyCell(r) { return '<div class="spo-big">' + int(r.qty) + '</div><div class="spo-sub">' + esc(r.qtyBasis) + (r.g !== "reply" && r.reqQty != null && r.reqQty !== r.qty ? " · requested " + int(r.reqQty) : "") + '</div>'; }
  function supCell(r) { return r.supplier ? '<div class="spo-big" style="font-size:13px">' + esc(r.supplier) + '</div><div class="spo-sub">' + esc(r.terms || "terms —") + (r.buyer ? " · " + esc(r.buyer) : "") + '</div>' : '<div class="spo-sub">' + (r.buyer ? "buyer " + esc(r.buyer) : "not assigned yet") + '</div>'; }
  function rowHtml(r, withDetail) {
    var h = '<tr class="row' + (S.open === r.pr ? " open" : "") + '" data-pr="' + esc(r.pr) + '"><td>' + prodCell(r) + '</td><td>' + reqCell(r) + '</td><td>' + pill(r) + '</td><td class="r">' + qtyCell(r) + '</td>' +
      '<td class="r"><div class="spo-big">' + money(r.val) + '</div><div class="spo-sub">' + (r.price > 0 ? "@ " + price(r.price) : "no price yet") + '</div></td><td>' + supCell(r) + '</td><td>' + etaCell(r) + '</td></tr>';
    if (withDetail && S.open === r.pr) h += detail(r);
    return h;
  }
  function detail(r) {
    function kv(a) { return '<table><tbody>' + a.map(function (x) { return '<tr><td>' + esc(x[0]) + '</td><td>' + (x[1] == null || x[1] === "" ? "—" : x[1]) + '</td></tr>'; }).join("") + '</tbody></table>'; }
    var steps = kv([["Requested", fmtDT(r.requestedOn) + (r.requestedBy ? " · " + esc(r.requestedBy) : "")], ["Procurement reply", r.procOn ? fmtDT(r.procOn) + (r.procBy ? " · " + esc(r.procBy) : "") : ""], ["Manager decision", r.managerOn ? fmtDT(r.managerOn) + (r.managerBy ? " · " + esc(r.managerBy) : "") : ""],
      ["Commercial decision", r.commercialOn ? fmtDT(r.commercialOn) + " · " + esc(r.commercialDecision || "") + (r.commercialBy ? " · " + esc(r.commercialBy) : "") : ""], ["Budget approved", r.budgetOn ? fmtDT(r.budgetOn) : ""]]);
    var qty = kv([["Requested qty", int(r.reqQty)], ["Available qty (buyer)", r.availQty == null ? "" : int(r.availQty)], ["Still to come", r.approved ? int(r.toCome) : ""], ["Arrived qty", r.arrivedQty == null ? "" : int(r.arrivedQty)], ["Received qty", r.receivedQty == null ? "" : int(r.receivedQty)], ["Rejected qty", r.rejectedQty == null ? "" : int(r.rejectedQty)]]);
    var etc = kv([["ETA (app)", r.eta ? fmtDay(r.eta) : ""], ["First ETA", r.firstEta ? fmtDay(r.firstEta) : ""], ["ETA changes", r.etaChanges == null ? "" : r.etaChanges], ["First arrival", r.ata ? fmtDT(r.ata) : ""], ["Payment terms", esc(r.terms)], ["Down payment", r.dpPct ? r.dpPct + "% · " + money(r.dpAmt) : ""], ["Location · manufacturing", esc((r.location || "") + (r.mfgDays ? " · " + r.mfgDays + " d" : ""))], ["Manager note", esc(r.managerNote)], ["Availability", esc(r.availability)]]);
    return '<tr class="spo-det"><td colspan="' + COLS.length + '"><div class="g"><div><h4>Timeline</h4>' + steps + '</div><div><h4>Quantities</h4>' + qty + '</div><div><h4>ETA · terms · notes</h4>' + etc + '</div></div></td></tr>';
  }
  function dueTable(list) {
    if (!list.length) return '<div class="spo-empty" style="padding:18px">No approved line is due today.</div>';
    return '<div class="spo-tw" style="margin-top:6px"><table class="spo-t"><thead><tr><th>Product</th><th>Request / PO</th><th class="r">Qty arriving</th><th>Supplier</th><th>ETA</th></tr></thead><tbody>' + list.map(function (r) {
      return '<tr class="row" data-pr="' + esc(r.pr) + '" data-due="1"><td>' + prodCell(r) + '</td><td>' + reqCell(r) + '</td><td class="r"><div class="spo-big">' + int(r.qty) + '</div><div class="spo-sub">' + esc(r.status) + '</div></td><td>' + supCell(r) + '</td><td>' + etaCell(r) + '</td></tr>';
    }).join("") + '</tbody></table></div>';
  }
  function render(host) {
    css(); S.host = host || S.host || $(SECTION); if (!S.host) return;
    if (!S.data) {
      if (!S.loading && !S.err) load(false);
      S.host.innerHTML = '<div class="spo"><div class="spo-card">' + (S.err ? '<div class="spo-note bad"><b>Could not read the purchase-request data.</b><br>' + esc(S.err) + '<br><span class="spo-sub">If this is the first time: deploy the Worker, paste the new Code.gs in Apps Script and deploy it as a <b>New version</b>, then press Refresh.</span></div><div style="margin-top:12px"><button class="spo-btn" id="spoRef">Refresh</button></div>' : '<div class="spo-empty">Loading the app data (APP DATA tab)…</div>') + '</div></div>';
      var rb = $("spoRef"); if (rb) rb.onclick = function () { S.err = ""; render(); };
      tick(); return;
    }
    tick();
    var all = S.rows, today = S.day0 || todayKey(), base = filtered(true), list = sorted(filtered());
    var wait = all.filter(function (r) { return r.g === "approval"; }), reply = all.filter(function (r) { return r.g === "reply"; });
    var onway = all.filter(function (r) { return r.g === "transit"; }), arr = all.filter(function (r) { return r.g === "arrived"; });
    var due = onway.filter(function (r) { return r.due; }).sort(function (a, b) { return b.qty - a.qty; }), lateN = due.filter(function (r) { return r.late > 0; });
    var cnt = { all: base.length, approval: 0, approved: 0, arrived: 0, reply: 0 };
    base.forEach(function (r) { if (r.g === "approval") cnt.approval++; if (r.approved) cnt.approved++; if (r.g === "arrived") cnt.arrived++; if (r.g === "reply") cnt.reply++; });
    var cats = Array.from(new Set(all.map(function (r) { return r.cat; }).filter(Boolean))).sort(), sts = Array.from(new Set(all.map(function (r) { return r.status; }))).sort(function (a, b) { return (ORDER[a.toLowerCase()] || 9) - (ORDER[b.toLowerCase()] || 9); });
    var noEta = onway.filter(function (r) { return !r.etaK; });
    var d = S.data, byStage = function (s) { return wait.filter(function (r) { return r.status.toLowerCase() === s; }).length; };
    var h = '<div class="spo">';
    if (S.err) h += '<div class="spo-note bad">The last refresh failed — showing the copy from ' + esc((d.at || "").slice(11, 16)) + ' UTC. ' + esc(S.err) + '</div>';
    else if (d.stale) h += '<div class="spo-note">The tab could not be re-read just now (' + esc(d.error || "") + ') — this is the last good copy, ' + int((d.ageSec || 0) / 60) + ' min old.</div>';
    if (d.missingHeaders && d.missingHeaders.length) h += '<div class="spo-note">The "APP DATA" tab has no column named: ' + esc(d.missingHeaders.join(", ")) + ' — the numbers that depend on it show "—".</div>';
    h += '<div class="spo-kpis">' +
      '<div class="spo-k"><span class="l">Waiting approval</span><span class="v">' + int(wait.length) + '<small>lines · ' + int(skus(wait)) + ' SKUs</small></span><span class="s">' + int(sum(wait, function (r) { return r.qty; })) + ' pcs · ' + money(sum(wait, function (r) { return r.val; })) + '</span><span class="s">Manager ' + byStage("waiting manager approval") + ' · Commercial ' + byStage("waiting commercial approval") + ' · Budget ' + byStage("waiting budget approval") + '</span></div>' +
      '<div class="spo-k"><span class="l">Approved · on the way</span><span class="v">' + int(onway.length) + '<small>lines · ' + int(skus(onway)) + ' SKUs</small></span><span class="s">' + int(sum(onway, function (r) { return r.qty; })) + ' pcs still to come · ' + money(sum(onway, function (r) { return r.val; })) + '</span><span class="s">In transit + Partially received</span></div>' +
      '<div class="spo-k' + (due.length ? " hot" : "") + '"><span class="l">Arriving today</span><span class="v" style="color:' + (due.length ? "var(--g)" : "inherit") + '">' + int(skus(due)) + '<small>SKUs · ' + int(sum(due, function (r) { return r.qty; })) + ' pcs</small></span><span class="s">' + int(due.length) + ' lines · ' + int(lateN.length) + ' of them late (ETA already passed)</span></div>' +
      '<div class="spo-k"><span class="l">Arrived · waiting receiving</span><span class="v">' + int(arr.length) + '<small>lines · ' + int(sum(arr, function (r) { return r.qty; })) + ' pcs</small></span><span class="s">' + money(sum(arr, function (r) { return r.val; })) + ' · status "Arrived, to be received"</span></div>' +
      '<div class="spo-k"><span class="l">Waiting procurement reply</span><span class="v">' + int(reply.length) + '<small>lines · ' + int(skus(reply)) + ' SKUs</small></span><span class="s">' + int(sum(reply, function (r) { return r.qty; })) + ' pcs requested · buyer has not replied yet</span></div></div>';
    // arrivals by day (approved lines still on the way)
    var DAYS = [["today", "Today"]].concat([1, 2, 3, 4, 5, 6].map(function (n) { return ["d" + n, n === 1 ? "Tomorrow" : fmtDay(new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10) + n)).toISOString())]; })).concat([["later", "Later"]]);
    h += '<div class="spo-card"><h3>Arrivals by day</h3><div class="sub">Approved lines still on the way (In transit + Partially received), by ETA. An ETA that already passed is counted as today. Click a day to filter the table.' + (noEta.length ? ' <b>' + noEta.length + '</b> approved line' + (noEta.length > 1 ? 's have' : ' has') + ' no ETA in the app yet.' : '') + '</div><div class="spo-days">' + DAYS.map(function (x) {
      var a = onway.filter(function (r) { return bucket(r) === x[0]; });
      return '<div class="spo-d' + (S.day === x[0] ? " on" : "") + '" data-day="' + x[0] + '"><span class="n">' + esc(x[1]) + '</span><span class="q">' + int(sum(a, function (r) { return r.qty; })) + '</span><span class="c">' + a.length + ' lines · ' + skus(a) + ' SKUs</span></div>';
    }).join("") + '</div></div>';
    h += '<div class="spo-card"><h3>Arriving today · ' + esc(fmtDay(today)) + '</h3><div class="sub">SKUs whose approved PO is due today (ETA = today, or an ETA that already passed).</div>' + dueTable(due) + '</div>';
    h += '<div class="spo-card"><div class="spo-bar">' +
      '<div class="spo-search"><input id="spoQ" placeholder="Search SKU, product, PO, supplier, buyer" value="' + esc(S.q) + '" autocomplete="off"></div>' +
      '<div class="spo-seg" id="spoSeg">' + [["all", "All open"], ["approval", "Waiting approval"], ["approved", "Approved"], ["arrived", "Arrived"], ["reply", "Waiting reply"]].map(function (x) { return '<button data-s="' + x[0] + '" class="' + (S.seg === x[0] ? "on" : "") + '">' + x[1] + ' <em>' + int(cnt[x[0]]) + '</em></button>'; }).join("") + '</div>' +
      '<select class="spo-sel" id="spoSt"><option value="all">All statuses</option>' + sts.map(function (c) { return '<option' + (S.status === c ? " selected" : "") + '>' + esc(c) + '</option>'; }).join("") + '</select>' +
      '<select class="spo-sel" id="spoCat"><option value="all">All categories</option>' + cats.map(function (c) { return '<option' + (S.cat === c ? " selected" : "") + '>' + esc(c) + '</option>'; }).join("") + '</select>' +
      (S.day !== "all" ? '<button class="spo-btn on" id="spoDay">Day: ' + esc((DAYS.filter(function (x) { return x[0] === S.day; })[0] || [0, S.day])[1]) + ' ✕</button>' : "") +
      '<span class="spo-sp"></span><button class="spo-btn' + (S.info ? " on" : "") + '" id="spoInfo">How it is read</button><button class="spo-btn" id="spoRef2" title="Reads the APP DATA tab again now">Refresh</button><button class="spo-btn" id="spoCsv">Export CSV</button></div>';
    if (S.info) h += '<div class="spo-help"><b>Source.</b> The purchase-request app → its script copies it into the <b>APP DATA</b> tab of the Supply Chain ROP sheet → the dashboard reads that tab (kept ~90 s). Only open lines are shown; Received, Cancelled, Rejected and Not available lines are left out.<br>' +
      '<b>Waiting approval</b> = Waiting manager / commercial / budget approval. <b>Approved</b> = lines past budget approval: In transit, Partially received, Arrived, to be received. <b>Waiting reply</b> = the buyer has not answered the request yet.<br>' +
      '<b>Qty</b>: approved lines use the tab\'s "in transit QTY" (Available qty, minus Received qty when Partially received); waiting lines use Available qty, or Requested qty while the buyer has not filled it. <b>Value</b> = Qty × the buyer\'s unit price.<br>' +
      '<b>ETA</b>: approved lines use the tab\'s "ETA in transit" — the app\'s ETA, and an ETA already passed counts as today (same rule as the planning sheet; the line shows "Late Nd"). Waiting lines show the tab\'s "ETA pending", an estimate, not a promise.</div>';
    var pg = Math.max(1, Math.ceil(list.length / PAGE)); if (S.page >= pg) S.page = pg - 1;
    h += '<div class="spo-tw"><table class="spo-t"><thead><tr>' + COLS.map(function (c, i) { return '<th data-k="' + (c[0] === "eta" ? "eta" : c[0]) + '" class="' + (S.sort === c[0] ? "on " : "") + (i === 3 || i === 4 ? "r" : "") + '">' + esc(c[1]) + (S.sort === c[0] ? (S.dir > 0 ? " ▲" : " ▼") : "") + '</th>'; }).join("") + '</tr></thead><tbody>';
    list.slice(S.page * PAGE, S.page * PAGE + PAGE).forEach(function (r) { h += rowHtml(r, true); });
    if (!list.length) h += '<tr><td colspan="' + COLS.length + '"><div class="spo-empty">No line matches these filters.</div></td></tr>';
    h += '</tbody></table></div><div class="spo-foot"><span>' + int(list.length) + ' lines · ' + int(sum(list, function (r) { return r.qty; })) + ' pcs · ' + money(sum(list, function (r) { return r.val; })) + ' · read ' + esc(d.at ? new Date(d.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ }) : "") + ' Cairo · ' + int(all.length) + ' open of ' + int(d.totalRows) + ' lines in the tab · click a line for details</span>' +
      '<span class="spo-pg"><button class="spo-btn" id="spoPrev"' + (S.page <= 0 ? " disabled" : "") + '>‹ Prev</button><span>Page ' + (S.page + 1) + ' of ' + pg + '</span><button class="spo-btn" id="spoNext"' + (S.page >= pg - 1 ? " disabled" : "") + '>Next ›</button></span></div></div></div>';
    S.host.innerHTML = h; wire();
  }
  function wire() {
    var q = $("spoQ"); if (q) q.addEventListener("input", function () { S.q = q.value; S.page = 0; clearTimeout(S.qt); S.qt = setTimeout(function () { render(); var n = $("spoQ"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); });
    [["spoSt", "status"], ["spoCat", "cat"]].forEach(function (p) { var el = $(p[0]); if (el) el.addEventListener("change", function () { S[p[1]] = el.value; S.page = 0; render(); }); });
    var seg = $("spoSeg"); if (seg) seg.querySelectorAll("button").forEach(function (b) { b.onclick = function () { S.seg = b.getAttribute("data-s"); S.page = 0; render(); }; });
    S.host.querySelectorAll(".spo-d").forEach(function (el) { el.onclick = function () { var k = el.getAttribute("data-day"); S.day = S.day === k ? "all" : k; S.page = 0; render(); }; });
    var dy = $("spoDay"); if (dy) dy.onclick = function () { S.day = "all"; render(); };
    var inf = $("spoInfo"); if (inf) inf.onclick = function () { S.info = !S.info; render(); };
    var rf = $("spoRef2"); if (rf) rf.onclick = function () { rf.textContent = "Reading…"; rf.disabled = true; S.loading = false; load(true); };
    var pv = $("spoPrev"), nx = $("spoNext"); if (pv) pv.onclick = function () { S.page--; render(); }; if (nx) nx.onclick = function () { S.page++; render(); };
    var cv = $("spoCsv"); if (cv) cv.onclick = exportCsv;
    S.host.querySelectorAll(".spo-t th[data-k]").forEach(function (th) { th.onclick = function () { var k = th.getAttribute("data-k"); if (S.sort === k) S.dir = -S.dir; else { S.sort = k; S.dir = (k === "qty" || k === "val") ? -1 : 1; } render(); }; });
    S.host.querySelectorAll("tr.row").forEach(function (tr) { if (tr.getAttribute("data-due")) return; tr.onclick = function () { var k = tr.getAttribute("data-pr"); S.open = S.open === k ? null : k; render(); }; });
  }
  function exportCsv() {
    var q = function (v) { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var head = ["SKU", "Name", "Category", "PR", "Odoo number", "Request no.", "Request type", "Order type", "Requested on", "Requested by", "Status", "Group", "Qty", "Qty basis", "Requested qty", "Available qty", "Unit price", "Value", "Supplier", "Payment terms", "Buyer", "ETA used", "ETA in the app", "First ETA", "ETA changes", "Late days", "Budget approved on", "Arrived qty", "Received qty", "Rejected qty"];
    var rows = sorted(filtered()).map(function (r) { return [r.sku, r.name, r.cat, r.pr, r.odoo, r.reqNo, r.reqType, r.orderType, r.requestedOn, r.requestedBy, r.status, r.g, r.qty, r.qtyBasis, r.reqQty, r.availQty, r.price, r.val == null ? "" : Math.round(r.val), r.supplier, r.terms, r.buyer, r.etaK, r.eta, r.firstEta, r.etaChanges, r.late || "", r.budgetOn, r.arrivedQty, r.receivedQty, r.rejectedQty].map(q).join(","); });
    var el = document.createElement("a"); el.href = URL.createObjectURL(new Blob(["﻿" + [head.join(",")].concat(rows).join("\n")], { type: "text/csv" })); el.download = "survey-po-" + todayKey() + ".csv"; document.body.appendChild(el); el.click(); setTimeout(function () { URL.revokeObjectURL(el.href); el.remove(); }, 500);
  }
  window.TaagerSurveyPo = { state: S, build: build, render: function () { render(); } };
  function boot() {
    C = window.TowerCore; if (!C || !C.registerView) { setTimeout(boot, 300); return; }
    C.registerView(VIEW, { sectionId: SECTION, navId: NAV, label: "Survey & PO", sub: "Open purchase requests of the app · waiting approval, approved, ETA and what arrives today", open: true, render: function (host) { S.host = host; render(host); } });
    var nav = $(NAV); if (nav && !nav.dataset.spo) { nav.dataset.spo = "1"; nav.addEventListener("click", function () { window.switchView(VIEW); }); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 150); }); else setTimeout(boot, 150);
})();
