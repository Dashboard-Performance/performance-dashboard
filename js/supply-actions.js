/* Supply Actions (v1.18.46) — Supply Chain. The "Action's Supply Chain" Google Sheet inside the dashboard.
   The sheet stays the source of truth: Claude's 10-minute scheduled check (Somaya's Claude account, 11:00-19:30 Cairo) reads it and does
   the work in the purchase-request app and Odoo. This page reads the sheet through the Worker (scaList) and writes ONLY the controls the
   check reads — Decision, Approved qty, Confirm PO, Approve (on Note), Refresh All, the Quick Actions Run ticks, Automatic checks — plus
   messages to Claude (Dashboard Messages tab). Rows are addressed by Action ID; Done rows are locked; every change is logged in the sheet.
   Only Youssef and Somaya can write (the Worker enforces it); everyone else who can open the page reads. */
(function () {
  "use strict";
  var C = null, VIEW = "supplyActions", SECTION = "viewSupplyActions", NAV = "navSupplyActions", PAGE = 60, POLL_MS = 60000;
  var SHEET_URL = "https://docs.google.com/spreadsheets/d/1NExHZ__-rhv733Es_hXo3EhDttLio9V7z1ZYHQY0Sy0/edit#gid=0";
  var TZ = "Africa/Cairo";
  var S = { host: null, data: null, loading: false, err: "", tab: "decide", q: "", day: "all", cat: "all", sup: "all", type: "all", status: "all", page: 0, open: null,
    pend: {}, sel: {}, saving: false, warnAck: false, msg: "", msgId: "", logQ: "", logDash: false, bk: { dec: "Approve", qty: "keep", qtyN: "", po: "keep" }, timer: null, qt: null, toast: "" };
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function int(v) { return v == null || v === "" || !isFinite(v) ? "—" : Math.round(+v).toLocaleString("en-US"); }
  function isActive() { var v = $(SECTION); return !!(v && v.classList.contains("active-view")); }
  function todayKey() { try { return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); } catch (e) { return new Date().toISOString().slice(0, 10); } }
  function nowCairo() { try { return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date()).replace("T", " "); } catch (e) { return ""; } }
  function minsSince(k) { if (!k) return null; var n = nowCairo(); if (!n) return null; var a = Date.parse(k.replace(" ", "T") + ":00Z"), b = Date.parse(n.replace(" ", "T") + ":00Z"); return isFinite(a) && isFinite(b) ? Math.round((b - a) / 60000) : null; }
  function ago(m) { if (m == null) return ""; if (m < 1) return "just now"; if (m < 60) return m + " min ago"; if (m < 1440) return Math.floor(m / 60) + " h " + (m % 60) + " min ago"; return Math.floor(m / 1440) + " d ago"; }
  function fmtDay(k) { if (!k) return "—"; var p = String(k).slice(0, 10).split("-"); if (p.length < 3) return k; return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); }
  function canDecide() { return !!(S.data && S.data.me && S.data.me.canDecide); }

  // ------------------------------------------------------------------ data
  function load(fresh) {
    if (S.loading) return; S.loading = true;
    C.wfetch("scaList", { timeout: 90000 }, fresh ? "&fresh=1" : "").then(function (j) {
      if (!j || j.success === false) throw new Error((j && j.message) || "failed");
      S.data = j; S.err = "";
    }).catch(function (e) { S.err = (e && e.message) || "failed"; })
      .then(function () { S.loading = false; if (isActive()) render(); });
  }
  function tick() { clearTimeout(S.timer); if (!isActive()) return; S.timer = setTimeout(function () { if (!Object.keys(S.pend).length && !S.saving) load(false); tick(); }, POLL_MS); }
  function post(ops) {
    S.saving = true; render();
    return C.wfetch("scaWrite", { timeout: 60000, body: JSON.stringify({ ops: ops }) }).then(function (j) {
      if (!j || j.success === false) throw new Error((j && j.message) || "failed");
      var bad = (j.results || []).filter(function (r) { return !r.ok; });
      S.toast = bad.length ? "Saved " + ((j.results || []).length - bad.length) + ", not saved " + bad.length + ": " + bad.map(function (r) { return r.id + " — " + r.message; }).join(" · ") : "Saved to the sheet " + (j.at || "") + ". Claude picks it up at its next check.";
      clearTimeout(S.tt); if (!bad.length) S.tt = setTimeout(function () { S.toast = ""; if (isActive()) render(); }, 8000); // v1.18.46: a "saved" note hides itself after 8 s; errors stay until closed
      return j;
    }).catch(function (e) { clearTimeout(S.tt); S.toast = "Not saved: " + ((e && e.message) || "failed"); throw e; })
      .then(function (j) { S.saving = false; load(true); return j; }, function () { S.saving = false; render(); });
  }

  // ------------------------------------------------------------------ model
  function rows() { return (S.data && S.data.rows) || []; }
  function pendOf(r) { return S.pend[r.id] || null; }
  function eff(r, k) { var p = pendOf(r); return p && p.set.hasOwnProperty(k) ? p.set[k] : r[k]; }
  function stage(r, k, v) {
    var p = S.pend[r.id] || { set: {}, expect: {} };
    var orig = k === "approvedQty" ? (r[k] == null ? "" : String(r[k])) : k === "confirmPo" ? !!r[k] : (r[k] || "");
    var nv = k === "confirmPo" ? !!v : String(v == null ? "" : v).trim();
    if (nv === orig || (k !== "confirmPo" && String(nv) === String(orig))) { delete p.set[k]; delete p.expect[k]; }
    else { p.set[k] = nv; p.expect[k] = k === "confirmPo" ? (r[k] ? "TRUE" : "FALSE") : orig; }
    if (Object.keys(p.set).length) S.pend[r.id] = p; else delete S.pend[r.id];
    S.warnAck = false;
  }
  // v1.18.60: an approved row never goes to the sheet with a blank Approved qty (Claude's check skips it) — blank = the Qty shown on the page
  function fillQty(r) { return r && !r.done && r.type !== "Fix" && r.qty > 0 && eff(r, "decision") === "Approve" && String(eff(r, "approvedQty") == null ? "" : eff(r, "approvedQty")).trim() === ""; }
  function opSet(r, p) {
    var set = Object.assign({}, p.set), expect = Object.assign({}, p.expect);
    if (fillQty(r)) { set.approvedQty = String(Math.round(r.qty)); expect.approvedQty = r.approvedQty == null ? "" : String(r.approvedQty); }
    return { kind: "row", id: r.id, set: set, expect: expect };
  }
  var TABS = [["decide", "Needs decision"], ["exec", "Approved · waiting"], ["survey", "Survey today"], ["po", "Open PO"], ["fix", "Fix"], ["done", "Done"], ["all", "All rows"], ["msgs", "Messages to Claude"], ["log", "Log"], ["quick", "Quick Actions"]];
  function inTab(r, t) {
    var today = todayKey();
    if (t === "decide") return r.needsDecision;
    if (t === "exec") return r.waitingExec;
    if (t === "survey") return r.type === "Survey" && r.date === today;
    if (t === "po") return r.type === "Open PO" && !r.done;
    if (t === "fix") return r.type === "Fix";
    if (t === "done") return r.done;
    return true;
  }
  function filtered(t) {
    var q = S.q.trim().toLowerCase();
    return rows().filter(function (r) {
      if (!inTab(r, t)) return false;
      if (S.day !== "all" && r.date !== S.day) return false;
      if (S.cat !== "all" && r.category !== S.cat) return false;
      if (S.sup !== "all" && r.supplier !== S.sup) return false;
      if (S.type !== "all" && r.type !== S.type) return false;
      if (S.status !== "all" && r.status !== S.status) return false;
      if (q && (r.id + " " + r.sku + " " + r.desc + " " + r.pr + " " + r.ref + " " + r.supplier + " " + r.note).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { return a.row === b.row ? 0 : (t === "done" || t === "all" ? b.row - a.row : (b.date < a.date ? -1 : b.date > a.date ? 1 : a.row - b.row)); });
  }
  function warningsFor(r) {
    var w = [], d = eff(r, "decision");
    if (d !== "Approve") return w;
    if (r.type === "Survey" && !r.category) w.push("no Category — Claude cannot send it");
    if (r.type === "Survey" && !(r.qty > 0) && !(+eff(r, "approvedQty") > 0)) w.push("qty is 0 — it left the filter (set an Approved qty if you still want it)");
    if (r.flags.indexOf("inTransit") >= 0) w.push("a PO for this SKU is already In transit");
    if (r.flags.indexOf("check") >= 0) w.push("the note asks to check before approving");
    if (r.flags.indexOf("needsAnswer") >= 0) w.push("Claude is waiting for an answer (write it in 'Answer to Claude')");
    if (r.type === "Open PO" && !eff(r, "confirmPo")) w.push("Confirm PO is off — the PO stays an RFQ");
    return w;
  }

  // ------------------------------------------------------------------ view
  function css() {
    if ($("scaCss")) return; var el = document.createElement("style"); el.id = "scaCss";
    el.textContent = [
      ".sca{--g:#10b981;--r:#ef4444;--o:#f59e0b;--b:#3b82f6;--p:#8b5cf6;display:flex;flex-direction:column;gap:14px}",
      /* v1.18.46: light mode — darker, readable accents (same palette as the rest of the light theme) and stronger chip/pill fills */
      "html[data-theme=light] .sca{--g:#047857;--r:#B91C1C;--o:#B45309;--b:#1D4ED8;--p:#6D28D9}",
      "html[data-theme=light] .sca-chip{background:rgba(255,255,255,.55);font-weight:700}html[data-theme=light] .sca-chip.ok{background:rgba(4,120,87,.12);border-color:rgba(4,120,87,.55)}html[data-theme=light] .sca-chip.bad{background:rgba(185,28,28,.1);border-color:rgba(185,28,28,.5)}html[data-theme=light] .sca-chip.warn{background:rgba(180,83,9,.1);border-color:rgba(180,83,9,.5)}",
      "html[data-theme=light] .sca-pill.Survey{background:rgba(29,78,216,.14)}html[data-theme=light] .sca-pill.OpenPO{background:rgba(109,40,217,.14)}html[data-theme=light] .sca-pill.Fix,html[data-theme=light] .sca-flag{background:rgba(180,83,9,.14)}html[data-theme=light] .sca-flag.red{background:rgba(185,28,28,.12)}html[data-theme=light] .sca-pill.Done{background:rgba(4,120,87,.14)}html[data-theme=light] .sca-pill.Blocked{background:rgba(185,28,28,.12)}",
      "html[data-theme=light] .sca-in,html[data-theme=light] .sca-dec select,html[data-theme=light] .sca-dec input,html[data-theme=light] .sca-ta{background:rgba(255,255,255,.7)}",
      ".sca-card{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:18px;padding:16px 18px}.sca-card h3{margin:0 0 4px;font-size:15px}.sca-card .sub{font-size:12px;color:var(--text-dim);margin-bottom:10px}",
      ".sca-strip{display:flex;flex-wrap:wrap;gap:10px;align-items:center}.sca-chip{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;padding:6px 11px;border-radius:999px;border:1px solid var(--line);background:rgba(0,0,0,.15)}",
      ".sca-chip.ok{border-color:rgba(16,185,129,.5);color:var(--g)}.sca-chip.bad{border-color:rgba(239,68,68,.5);color:var(--r)}.sca-chip.warn{border-color:rgba(245,158,11,.5);color:var(--o)}",
      ".sca-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}@media(max-width:1300px){.sca-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}@media(max-width:700px){.sca-kpis{grid-template-columns:1fr 1fr}}",
      ".sca-k{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:16px;padding:14px 16px;display:flex;flex-direction:column;gap:5px;cursor:pointer;min-width:0}.sca-k:hover{border-color:var(--text-dim)}.sca-k.hot{border-color:rgba(245,158,11,.6)}",
      ".sca-k .l{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-dim);font-weight:600}.sca-k .v{font-size:24px;font-weight:700}.sca-k .v small{font-size:12px;color:var(--text-dim);margin-left:4px;font-weight:600}.sca-k .s{font-size:12px;color:var(--text-dim)}",
      ".sca-tabs{display:flex;flex-wrap:wrap;gap:4px;border-bottom:1px solid var(--line);padding-bottom:8px}.sca-tabs button{font:inherit;font-size:12.5px;font-weight:600;padding:7px 12px;border-radius:9px;border:0;background:transparent;color:var(--text-dim);cursor:pointer}.sca-tabs button.on{background:var(--b);color:#fff}.sca-tabs em{font-style:normal;opacity:.8;margin-left:4px}",
      ".sca-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:12px}.sca-in{background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;padding:8px 11px;color:var(--text);font:inherit;font-size:12.5px}.sca-in.q{flex:1 1 240px;max-width:340px}",
      ".sca-sp{flex:1}.sca-btn{background:transparent;border:1px solid var(--line);border-radius:10px;padding:7px 12px;color:var(--text);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}.sca-btn:hover{border-color:var(--text-dim)}.sca-btn[disabled]{opacity:.4;cursor:default}.sca-btn.pri{background:var(--b);border-color:var(--b);color:#fff}.sca-btn.go{background:var(--g);border-color:var(--g);color:#fff}.sca-btn.danger{border-color:rgba(239,68,68,.5);color:var(--r)}",
      ".sca-tw{margin-top:12px;overflow-x:auto}.sca-t{width:100%;border-collapse:separate;border-spacing:0;font-size:12.5px}.sca-t th{text-align:left;font-size:10.5px;letter-spacing:.05em;text-transform:uppercase;color:var(--text-dim);font-weight:600;padding:9px 10px;border-bottom:1px solid var(--line);white-space:nowrap}",
      ".sca-t td{padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}.sca-t tr.row:hover td{background:rgba(148,163,184,.05)}.sca-t tr.row.open td{background:rgba(59,130,246,.07)}.sca-t tr.row.dirty td{background:rgba(245,158,11,.07)}.sca-t td.r,.sca-t th.r{text-align:right}",
      ".sca-id{font-family:ui-monospace,Menlo,monospace;font-size:12px;font-weight:700;white-space:nowrap;cursor:pointer}.sca-sub{font-size:11px;color:var(--text-dim);margin-top:2px}.sca-p{min-width:180px;max-width:280px}.sca-p b{font-family:ui-monospace,Menlo,monospace;font-size:12px}.sca-p .n{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text-dim);font-size:11.5px}",
      ".sca-pill{display:inline-block;font-size:10.5px;font-weight:700;padding:3px 8px;border-radius:999px;white-space:nowrap}.sca-pill.Survey{background:rgba(59,130,246,.15);color:var(--b)}.sca-pill.OpenPO{background:rgba(139,92,246,.15);color:var(--p)}.sca-pill.Fix{background:rgba(245,158,11,.15);color:var(--o)}.sca-pill.other{background:rgba(148,163,184,.15);color:var(--text-dim)}",
      ".sca-pill.Done{background:rgba(16,185,129,.15);color:var(--g)}.sca-pill.Pending{background:rgba(148,163,184,.15);color:var(--text-dim)}.sca-pill.Blocked{background:rgba(239,68,68,.15);color:var(--r)}.sca-flag{display:inline-block;font-size:10px;font-weight:700;padding:2px 6px;border-radius:6px;margin:2px 3px 0 0;background:rgba(245,158,11,.14);color:var(--o)}.sca-flag.red{background:rgba(239,68,68,.14);color:var(--r)}",
      ".sca-dec{display:flex;flex-direction:column;gap:5px;min-width:150px}.sca-dec select,.sca-dec input{background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:8px;padding:5px 7px;color:var(--text);font:inherit;font-size:12px;width:100%;box-sizing:border-box}.sca-dec label{font-size:11px;color:var(--text-dim);display:flex;gap:6px;align-items:center}",
      ".sca-note{max-width:380px;font-size:11.5px;color:var(--text-dim);line-height:1.45}.sca-note b{color:var(--text)}",
      ".sca-det td{background:rgba(148,163,184,.04)!important;padding:14px 16px}.sca-det .g{display:grid;grid-template-columns:1.4fr 1fr;gap:20px}@media(max-width:1000px){.sca-det .g{grid-template-columns:1fr}}.sca-det h4{margin:0 0 8px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--text-dim)}",
      ".sca-steps{list-style:none;margin:0;padding:0;max-height:320px;overflow:auto}.sca-steps li{font-size:12px;padding:6px 0 6px 12px;border-left:2px solid var(--line);margin-left:4px;line-height:1.45}.sca-steps li:last-child{border-left-color:var(--b)}",
      ".sca-kv{width:100%;border-collapse:collapse;font-size:12px}.sca-kv td{padding:4px 6px;border-bottom:1px solid var(--line)}.sca-kv td:first-child{color:var(--text-dim);width:42%}",
      ".sca-save{position:sticky;bottom:10px;z-index:5;display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:12px 16px;border-radius:14px;background:var(--gl-card,var(--panel));border:1px solid rgba(245,158,11,.6);box-shadow:0 8px 30px rgba(0,0,0,.35)}",
      ".sca-warn{font-size:12px;color:var(--o);width:100%}.sca-warn li{margin:2px 0}",
      ".sca-note-box{padding:10px 14px;border-radius:12px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.3);font-size:12.5px}.sca-note-box.bad{background:rgba(239,68,68,.08);border-color:rgba(239,68,68,.35)}.sca-note-box.ok{background:rgba(16,185,129,.08);border-color:rgba(16,185,129,.35)}",
      ".sca-empty{padding:30px;text-align:center;color:var(--text-dim)}.sca-foot{display:flex;justify-content:space-between;align-items:center;margin-top:10px;font-size:12px;color:var(--text-dim);flex-wrap:wrap;gap:8px}",
      ".sca-msg{border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-top:8px}.sca-msg .h{font-size:11px;color:var(--text-dim);display:flex;gap:8px;flex-wrap:wrap}.sca-msg .t{font-size:13px;margin-top:4px;white-space:pre-wrap}.sca-msg .rep{margin-top:8px;padding:8px 10px;border-radius:10px;background:rgba(59,130,246,.08);font-size:12.5px;white-space:pre-wrap}",
      ".sca-bulk{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:10px;padding:10px 14px;border-radius:12px;border:1px solid rgba(59,130,246,.5);background:rgba(59,130,246,.07)}.sca-bulk label{display:flex;gap:6px;align-items:center}",
      ".sca-ta{width:100%;box-sizing:border-box;min-height:80px;background:rgba(0,0,0,.25);border:1px solid var(--line);border-radius:10px;padding:10px;color:var(--text);font:inherit;font-size:13px;resize:vertical}",
      ".sca-qa{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px}@media(max-width:900px){.sca-qa{grid-template-columns:1fr}}.sca-qa .c{border:1px solid var(--line);border-radius:14px;padding:12px 14px;display:flex;flex-direction:column;gap:6px}",
      ".sca-log td{font-size:12px}.sca-log tr.dash td{background:rgba(59,130,246,.06)}"
    ].join("");
    document.head.appendChild(el);
  }
  function typePill(t) { var k = t === "Open PO" ? "OpenPO" : (t === "Survey" || t === "Fix") ? t : "other"; return '<span class="sca-pill ' + k + '">' + esc(t) + '</span>'; }
  function statusPill(s) { var k = /^(Done|Pending|Blocked)$/.test(s) ? s : "Pending"; return '<span class="sca-pill ' + k + '">' + esc(s || "—") + '</span>'; }
  var FLAG_TXT = { check: ["Check first", 1], inTransit: ["PO in transit", 0], moreThanRequested: ["More than requested", 0], needsAnswer: ["Claude asks you", 1], notSent: ["Not sent", 1], unmapped: ["Supplier to search", 0], leftFilter: ["Left the filter", 0] };
  function flags(r) { return r.flags.map(function (f) { var x = FLAG_TXT[f]; return x ? '<span class="sca-flag' + (x[1] ? " red" : "") + '">' + x[0] + '</span>' : ""; }).join(""); }
  function lastStep(r) { var s = r.steps || []; if (!s.length) return '<span class="sca-sub">—</span>'; var t = s[s.length - 1]; return (s.length > 1 ? '<span class="sca-sub">' + s.length + ' steps · latest:</span> ' : "") + esc(t.length > 260 ? t.slice(0, 260) + "…" : t); }
  function decCell(r) {
    if (r.done) return '<div class="sca-sub">' + (r.decision ? "<b>" + esc(r.decision) + "</b>" + (r.approvedQty != null ? " · " + int(r.approvedQty) : "") : "—") + '<br>locked (Done)</div>';
    var dis = canDecide() ? "" : " disabled", d = eff(r, "decision"), aq = eff(r, "approvedQty");
    var h = '<div class="sca-dec" data-id="' + esc(r.id) + '"><select data-k="decision"' + dis + '>' + ["", "Approve", "Hold", "Reject"].map(function (o) { return '<option value="' + o + '"' + (d === o ? " selected" : "") + '>' + (o || "— no decision —") + '</option>'; }).join("") + '</select>';
    if (r.type !== "Fix") h += '<input data-k="approvedQty" inputmode="numeric" placeholder="Approved qty (blank = ' + (r.qty > 0 ? int(r.qty) : "Qty") + ')" value="' + esc(aq == null ? "" : aq) + '"' + dis + '>';
    if (r.type === "Open PO") h += '<label><input type="checkbox" data-k="confirmPo"' + (eff(r, "confirmPo") ? " checked" : "") + dis + ' style="width:auto"> Confirm PO in Odoo</label>';
    return h + '</div>';
  }
  function supCell(r) {
    if (r.type === "Survey") return '<span class="sca-sub">' + esc(r.category || "no category") + (r.reqType ? " · " + esc(r.reqType) : "") + '</span>';
    if (!r.supplier && !r.total) return '<span class="sca-sub">—</span>';
    return '<div style="font-weight:600">' + esc(r.supplier || "—") + (r.supplierCode ? ' <span class="sca-sub">#' + esc(r.supplierCode) + '</span>' : "") + '</div><div class="sca-sub">' + (r.price != null ? int(r.price) + " each · " : "") + (r.total != null ? int(r.total) + " EGP" : "") + '</div>';
  }
  function rowHtml(r, t) {
    var dirty = !!pendOf(r), sel = !!S.sel[r.id];
    var h = '<tr class="row' + (S.open === r.id ? " open" : "") + (dirty ? " dirty" : "") + '" data-id="' + esc(r.id) + '">' +
      '<td>' + (canDecide() && !r.done ? '<input type="checkbox" class="sca-sel" data-id="' + esc(r.id) + '"' + (sel ? " checked" : "") + '>' : "") + '</td>' +
      '<td><div class="sca-id" data-open="' + esc(r.id) + '">' + esc(r.id) + ' ▾</div><div class="sca-sub">' + fmtDay(r.date) + ' · row ' + r.row + '</div></td>' +
      '<td>' + typePill(r.type) + '</td>' +
      '<td><div class="sca-p"><b>' + esc(r.sku || "—") + '</b><span class="n" title="' + esc(r.desc) + '">' + esc(r.desc || "") + '</span>' + flags(r) + '</div></td>' +
      '<td class="r"><div style="font-weight:700">' + int(r.qty) + '</div><div class="sca-sub">' + (r.reqQty != null ? "requested " + int(r.reqQty) : "") + '</div></td>' +
      '<td>' + supCell(r) + '</td>' +
      '<td>' + decCell(r) + '</td>' +
      '<td>' + statusPill(r.status) + (r.ref ? '<div class="sca-sub">' + esc(r.ref) + '</div>' : "") + (r.executedAt ? '<div class="sca-sub">' + esc(r.executedAt) + '</div>' : "") + '</td>' +
      '<td><div class="sca-note">' + lastStep(r) + '</div></td></tr>';
    if (S.open === r.id) h += detail(r);
    return h;
  }
  function detail(r) {
    var kv = function (a) { return '<table class="sca-kv"><tbody>' + a.filter(function (x) { return x[1] !== "" && x[1] != null; }).map(function (x) { return '<tr><td>' + esc(x[0]) + '</td><td>' + esc(x[1]) + '</td></tr>'; }).join("") + '</tbody></table>'; };
    var related = rows().filter(function (x) { return x.sku && x.sku === r.sku && x.id !== r.id; }).slice(-8).reverse();
    var logs = ((S.data && S.data.log) || []).filter(function (l) { return String(l.id || "").indexOf(r.id) >= 0 || (r.pr && String(l.sku || "").indexOf(r.pr) >= 0); }).slice(0, 8);
    var steps = (r.steps || []).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join("") || '<li>No note.</li>';
    var ans = "";
    if (!r.done && r.type !== "Survey") ans = '<h4 style="margin-top:14px">Answer to Claude (Approve on Note column)</h4><div class="sca-sub" style="margin-bottom:6px">Use it when the note asks you something (terms, vendor…). Claude reads it at its next check.</div><input class="sca-in" style="width:100%;box-sizing:border-box" data-ans="' + esc(r.id) + '" value="' + esc(eff(r, "answer") || "") + '"' + (canDecide() ? "" : " disabled") + ' placeholder="e.g. use 30 Days">';
    var msg = canDecide() ? '<div style="margin-top:12px"><button class="sca-btn" data-msgrow="' + esc(r.id) + '">Message Claude about this row</button></div>' : "";
    return '<tr class="sca-det"><td colspan="9"><div class="g"><div><h4>Note history (' + (r.steps || []).length + ')</h4><ul class="sca-steps">' + steps + '</ul>' + ans + msg + '</div><div><h4>All fields</h4>' +
      kv([["PR", r.pr], ["Requested qty", r.reqQty == null ? "" : int(r.reqQty)], ["Category", r.category], ["Request type", r.reqType], ["Order type", r.orderType], ["Supplier", r.supplier], ["Supplier code", r.supplierCode], ["Unit price", r.price == null ? "" : r.price], ["Total", r.total == null ? "" : int(r.total)], ["Ref (PO / REQ)", r.ref], ["Executed at", r.executedAt], ["Approve (on Note)", r.answer]]) +
      (related.length ? '<h4 style="margin-top:14px">Other rows for this SKU</h4>' + kv(related.map(function (x) { return [x.id + " · " + x.type, (x.status || "") + (x.decision ? " · " + x.decision : "") + (x.qty != null ? " · qty " + int(x.qty) : "") + (x.ref ? " · " + x.ref : "")]; })) : "") +
      (logs.length ? '<h4 style="margin-top:14px">Log</h4>' + kv(logs.map(function (l) { return [l.time + " · " + l.by, l.what]; })) : "") + '</div></div></td></tr>';
  }
  function kpis() {
    var R = rows(), today = todayKey();
    var dec = R.filter(function (r) { return r.needsDecision; }), decPo = dec.filter(function (r) { return r.type === "Open PO"; });
    var ex = R.filter(function (r) { return r.waitingExec; }), live = R.filter(function (r) { return r.live; });
    var doneT = R.filter(function (r) { return r.done && String(r.executedAt).slice(0, 10) === today; });
    var msgs = (S.data.messages || []), open = msgs.filter(function (m) { return /new|needs/i.test(m.status); });
    var sum = function (a, f) { var t = 0; a.forEach(function (x) { t += +f(x) || 0; }); return t; };
    return '<div class="sca-kpis">' +
      '<div class="sca-k' + (dec.length ? " hot" : "") + '" data-tab="decide"><span class="l">Needs your decision</span><span class="v">' + int(dec.length) + '<small>rows</small></span><span class="s">' + decPo.length + ' Open PO · ' + int(sum(decPo, function (r) { return r.total; })) + ' EGP</span></div>' +
      '<div class="sca-k" data-tab="exec"><span class="l">Approved · waiting for Claude</span><span class="v">' + int(ex.length) + '<small>rows</small></span><span class="s">' + ex.filter(function (r) { return r.type === "Open PO"; }).length + ' POs · ' + ex.filter(function (r) { return r.type === "Survey"; }).length + ' requests</span></div>' +
      '<div class="sca-k" data-tab="survey"><span class="l">Survey today (live)</span><span class="v">' + int(live.length) + '<small>SKUs</small></span><span class="s">' + int(sum(live, function (r) { return r.qty; })) + ' pcs in Survey Temp</span></div>' +
      '<div class="sca-k" data-tab="done"><span class="l">Executed today</span><span class="v">' + int(doneT.length) + '<small>rows</small></span><span class="s">' + doneT.filter(function (r) { return /^P\d/.test(r.ref); }).length + ' POs opened · ' + doneT.filter(function (r) { return /REQ/.test(r.ref); }).length + ' requests sent</span></div>' +
      '<div class="sca-k' + (open.length ? " hot" : "") + '" data-tab="msgs"><span class="l">Messages to Claude</span><span class="v">' + int(open.length) + '<small>open</small></span><span class="s">' + msgs.length + ' in total</span></div></div>';
  }
  function strip() {
    var q = S.data.quick || {}, m = minsSince(q.lastCheckAt), hr = +((nowCairo() || "0000-00-00 00:00").slice(11, 13)), inHours = hr >= 11 && (hr < 19 || (hr === 19 && +(nowCairo().slice(14, 16)) <= 30));
    var lateCls = m == null ? "warn" : (inHours && m > 25 ? "bad" : "ok");
    var h = '<div class="sca-card"><div class="sca-strip">' +
      '<span class="sca-chip ' + (q.auto === "ON" ? "ok" : "bad") + '">Automatic checks: ' + esc(q.auto || "?") + '</span>' +
      '<span class="sca-chip ' + lateCls + '" title="' + esc(q.lastCheck || "") + '">Last check ' + esc(q.lastCheckAt || "—") + (m != null ? " · " + ago(m) : "") + (inHours ? "" : " · outside 11:00-19:30") + '</span>' +
      '<span class="sca-chip ' + (q.chromeDown ? "bad" : "ok") + '">' + (q.chromeDown ? "Somaya's Chrome was NOT connected at the last check" : "Chrome OK at the last check") + '</span>' +
      '<span class="sca-sp"></span>';
    if (canDecide()) h += '<button class="sca-btn" id="scaRefAll" title="Ticks Refresh All in the sheet: the next check pulls everything without the 60 s wait">Refresh All at next check</button><button class="sca-btn ' + (q.auto === "ON" ? "danger" : "") + '" id="scaAuto">' + (q.auto === "ON" ? "Turn checks OFF" : "Turn checks ON") + '</button>';
    h += '<button class="sca-btn" id="scaReload">Reload</button><a class="sca-btn" href="' + SHEET_URL + '" target="_blank" rel="noopener" style="text-decoration:none">Open the sheet</a></div>';
    if (inHours && m != null && m > 25) h += '<div class="sca-note-box bad" style="margin-top:10px">No check for ' + ago(m).replace(" ago", "") + ' during working hours — the 10-minute routine may have stopped (it did on 25-26 Dec). Ask Somaya\'s Claude to restart it.</div>';
    if (q.lastCheck) h += '<div class="sca-sub" style="margin-top:8px"><b>Last check said:</b> ' + esc(q.lastCheck.length > 400 ? q.lastCheck.slice(0, 400) + "…" : q.lastCheck) + '</div>';
    if (!canDecide()) h += '<div class="sca-sub" style="margin-top:6px">View only — decisions are taken by Youssef and Somaya.</div>';
    return h + '</div>';
  }
  function bulkBar(n) {
    var b = S.bk, ids = Object.keys(S.sel), R = ids.map(rowById).filter(Boolean);
    var nPo = R.filter(function (r) { return r.type === "Open PO"; }).length, nSv = R.filter(function (r) { return r.type === "Survey"; }).length, nFx = R.filter(function (r) { return r.type === "Fix"; }).length;
    var opt = function (v, t, cur) { return '<option value="' + v + '"' + (cur === v ? " selected" : "") + '>' + t + '</option>'; };
    return '<div class="sca-bulk"><b>Action on ' + n + ' selected</b><span class="sca-sub">' + nPo + ' Open PO · ' + nSv + ' Survey · ' + nFx + ' Fix</span>' +
      '<label class="sca-sub">Decision <select class="sca-in" id="bkDec">' + opt("keep", "keep as is", b.dec) + opt("Approve", "Approve", b.dec) + opt("Hold", "Hold", b.dec) + opt("Reject", "Reject", b.dec) + opt("", "clear", b.dec) + '</select></label>' +
      '<label class="sca-sub">Approved qty <select class="sca-in" id="bkQty">' + opt("keep", "keep as is", b.qty) + opt("qty", "= Qty", b.qty) + opt("req", "= Requested qty", b.qty) + opt("num", "set a number", b.qty) + opt("clear", "blank (saved as Qty)", b.qty) + '</select></label>' +
      (b.qty === "num" ? '<input class="sca-in" id="bkQtyN" inputmode="numeric" placeholder="qty" value="' + esc(b.qtyN) + '" style="width:90px">' : "") +
      (nPo ? '<label class="sca-sub">Confirm PO <select class="sca-in" id="bkPo">' + opt("keep", "keep as is", b.po) + opt("on", "tick", b.po) + opt("off", "untick", b.po) + '</select></label>' : "") +
      '<span class="sca-sp"></span><button class="sca-btn pri" id="bkApply">Apply to ' + n + ' rows</button></div>';
  }
  function applyBulk() {
    var b = S.bk, n = 0;
    Object.keys(S.sel).forEach(function (id) {
      var r = rowById(id); if (!r || r.done) return;
      if (b.dec !== "keep") stage(r, "decision", b.dec);
      if (r.type !== "Fix" && b.qty !== "keep") {
        var v = b.qty === "qty" ? r.qty : b.qty === "req" ? (r.reqQty != null ? r.reqQty : r.qty) : b.qty === "num" ? b.qtyN : "";
        if (b.qty === "clear" || (v != null && v !== "" && +v > 0)) stage(r, "approvedQty", b.qty === "clear" ? "" : String(Math.round(+v)));
      }
      if (r.type === "Open PO" && b.po !== "keep") stage(r, "confirmPo", b.po === "on");
      n++;
    });
    S.sel = {}; S.toast = n + " rows prepared - check them, then press Save to the sheet."; clearTimeout(S.tt); S.tt = setTimeout(function () { S.toast = ""; if (isActive()) render(); }, 8000); render();
  }
  function tableTab(t) {
    var R = rows(), list = filtered(t), cats = uniq(R.map(function (r) { return r.category; })), sups = uniq(R.map(function (r) { return r.supplier; })), days = uniq(R.map(function (r) { return r.date; })).sort().reverse();
    // v1.18.59: Type and Status filters list only what the open tab holds
    var inT = R.filter(function (r) { return inTab(r, t); }), types = uniq(inT.map(function (r) { return r.type; }).concat(S.type === "all" ? [] : [S.type])), stats = uniq(inT.map(function (r) { return r.status; }).concat(S.status === "all" ? [] : [S.status]));
    var pg = Math.max(1, Math.ceil(list.length / PAGE)); if (S.page >= pg) S.page = pg - 1;
    var selN = Object.keys(S.sel).length;
    var h = '<div class="sca-bar"><input class="sca-in q" id="scaQ" placeholder="Search ID, SKU, product, PR, PO, supplier, note" value="' + esc(S.q) + '" autocomplete="off">' +
      sel("scaType", S.type, "All types", types) + sel("scaStatus", S.status, "All statuses", stats) + sel("scaDay", S.day, "All dates", days) + sel("scaCat", S.cat, "All categories", cats) + sel("scaSup", S.sup, "All suppliers", sups) + '<span class="sca-sp"></span>';
    var selectable = list.filter(function (r) { return !r.done; }), selHere = selectable.filter(function (r) { return S.sel[r.id]; }).length;
    if (canDecide()) h += '<span class="sca-sub">' + selN + ' selected</span>' + (selN ? '<button class="sca-btn" id="scaSelNone">Unselect all</button>' : "");
    h += '<button class="sca-btn" id="scaCsv">Export CSV</button></div>';
    if (canDecide() && selN) h += bulkBar(selN);
    h += '<div class="sca-tw"><table class="sca-t"><thead><tr><th>' + (canDecide() ? '<input type="checkbox" id="scaAll" title="Select / unselect every row in this list (all pages)"' + (selectable.length && selHere === selectable.length ? " checked" : "") + (selHere && selHere < selectable.length ? ' data-ind="1"' : "") + (selectable.length ? "" : " disabled") + '>' : "") + '</th><th>Action</th><th>Type</th><th>Product</th><th class="r">Qty</th><th>Supplier / value</th><th>Decision</th><th>Status</th><th>Latest note</th></tr></thead><tbody>';
    list.slice(S.page * PAGE, S.page * PAGE + PAGE).forEach(function (r) { h += rowHtml(r, t); });
    if (!list.length) h += '<tr><td colspan="9"><div class="sca-empty">' + (t === "decide" ? "Nothing waits for a decision." : "No row matches.") + '</div></td></tr>';
    h += '</tbody></table></div><div class="sca-foot"><span>' + int(list.length) + ' rows · sheet read ' + esc(S.data.at ? new Date(S.data.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ }) : "") + ' Cairo · click an Action ID for the full note and history</span><span><button class="sca-btn" id="scaPrev"' + (S.page <= 0 ? " disabled" : "") + '>‹ Prev</button> Page ' + (S.page + 1) + ' of ' + pg + ' <button class="sca-btn" id="scaNext"' + (S.page >= pg - 1 ? " disabled" : "") + '>Next ›</button></span></div>';
    return h;
  }
  function uniq(a) { var s = {}; a.forEach(function (x) { if (x) s[x] = 1; }); return Object.keys(s).sort(); }
  function sel(id, v, all, opts) { return '<select class="sca-in" id="' + id + '"><option value="all">' + all + '</option>' + opts.map(function (o) { return '<option' + (v === o ? " selected" : "") + '>' + esc(o) + '</option>'; }).join("") + '</select>'; }
  function msgsTab() {
    var M = S.data.messages || [];
    var h = '<div class="sca-sub" style="margin:12px 0 8px">A message goes into the sheet\'s <b>Dashboard Messages</b> tab. Claude\'s 10-minute check reads every <b>New</b> message, acts on it, and writes its answer back here. Use it for anything that is not a Decision: “cancel REQ1740”, “use 30 Days for القناوى”, “why did X leave the filter?”…</div>';
    if (canDecide()) h += '<textarea class="sca-ta" id="scaMsgT" placeholder="Write to Claude…">' + esc(S.msg) + '</textarea><div class="sca-bar" style="margin-top:8px"><input class="sca-in" id="scaMsgId" placeholder="Action ID (optional, e.g. 1227-P04)" value="' + esc(S.msgId) + '" style="width:240px"><span class="sca-sp"></span><button class="sca-btn pri" id="scaMsgSend"' + (S.saving ? " disabled" : "") + '>Send to Claude</button></div>';
    if (!M.length) return h + '<div class="sca-empty">No messages yet.</div>';
    return h + M.map(function (m) {
      var st = /done/i.test(m.status) ? "ok" : /needs/i.test(m.status) ? "bad" : "warn";
      return '<div class="sca-msg"><div class="h"><b>' + esc(m.id) + '</b><span>' + esc(m.time) + '</span><span>' + esc(m.from) + '</span>' + (m.actionId ? '<span>row ' + esc(m.actionId) + '</span>' : "") + '<span class="sca-chip ' + st + '" style="padding:2px 8px">' + esc(m.status) + '</span></div><div class="t">' + esc(m.text) + '</div>' +
        (m.reply ? '<div class="rep"><b>Claude' + (m.repliedAt ? " · " + esc(m.repliedAt) : "") + ':</b> ' + esc(m.reply) + '</div>' : '<div class="sca-sub" style="margin-top:6px">Waiting for Claude\'s next check…</div>') + '</div>';
    }).join("");
  }
  function logTab() {
    var q = S.logQ.trim().toLowerCase(), L = ((S.data && S.data.log) || []).filter(function (l) { return (!S.logDash || l.dash) && (!q || (l.time + " " + l.by + " " + l.step + " " + l.id + " " + l.sku + " " + l.what + " " + l.result + " " + l.ref).toLowerCase().indexOf(q) >= 0); });
    var h = '<div class="sca-bar"><input class="sca-in q" id="scaLogQ" placeholder="Search the log" value="' + esc(S.logQ) + '"><label class="sca-sub"><input type="checkbox" id="scaLogDash"' + (S.logDash ? " checked" : "") + '> Dashboard changes only</label><span class="sca-sp"></span><span class="sca-sub">newest ' + L.length + ' of ' + int(S.data.logTotal) + ' log lines</span></div>';
    return h + '<div class="sca-tw"><table class="sca-t sca-log"><thead><tr><th>Time</th><th>By</th><th>Step</th><th>Action</th><th>What happened</th><th>Result</th></tr></thead><tbody>' + L.slice(0, 250).map(function (l) {
      return '<tr class="' + (l.dash ? "dash" : "") + '"><td style="white-space:nowrap">' + esc(l.time) + '</td><td>' + esc(l.by) + '</td><td>' + esc(l.step) + '</td><td>' + esc(l.id) + (l.sku ? '<div class="sca-sub">' + esc(l.sku) + '</div>' : "") + '</td><td style="max-width:560px">' + esc(l.what) + '</td><td>' + esc(l.result) + (l.ref ? '<div class="sca-sub">' + esc(l.ref) + '</div>' : "") + '</td></tr>';
    }).join("") + '</tbody></table></div>';
  }
  function quickTab() {
    var A = (S.data.quick && S.data.quick.actions) || [];
    return '<div class="sca-sub" style="margin-top:12px">Pressing Run ticks the action in the sheet. Claude runs it at its next check, unticks it and writes the result here. If Somaya\'s Chrome is not connected the tick stays on and it runs when Chrome is back.</div><div class="sca-qa">' + A.map(function (a) {
      return '<div class="c"><div style="display:flex;gap:8px;align-items:center"><b>' + esc(a.id) + ' · ' + esc(a.name) + '</b><span class="sca-sp"></span>' + (a.run ? '<span class="sca-chip warn">Queued</span>' : "") + '</div><div class="sca-sub">' + esc(a.what) + '</div>' +
        '<div class="sca-sub"><b>Status:</b> ' + esc(a.status || "—") + (a.lastRun ? " · " + esc(a.lastRun) : "") + '</div>' + (a.result ? '<div class="sca-note">' + esc(a.result) + '</div>' : "") +
        (canDecide() ? '<div><button class="sca-btn ' + (a.run ? "" : "pri") + '" data-q="' + esc(a.id) + '" data-v="' + (a.run ? "0" : "1") + '">' + (a.run ? "Cancel (untick)" : "Run at next check") + '</button></div>' : "") + '</div>';
    }).join("") + '</div>';
  }
  function saveBar() {
    var ids = Object.keys(S.pend); if (!ids.length) return "";
    var R = rows(), warns = [];
    ids.forEach(function (id) { var r = R.filter(function (x) { return x.id === id; })[0]; if (!r) return; warningsFor(r).forEach(function (w) { warns.push(id + ": " + w); }); });
    return '<div class="sca-save"><b>' + ids.length + ' row' + (ids.length > 1 ? "s" : "") + ' changed</b><span class="sca-sub">' + esc(ids.slice(0, 8).join(", ")) + (ids.length > 8 ? "…" : "") + '</span><span class="sca-sp"></span><button class="sca-btn" id="scaDiscard">Discard</button><button class="sca-btn ' + (warns.length && !S.warnAck ? "" : "go") + '" id="scaSave"' + (S.saving ? " disabled" : "") + '>' + (S.saving ? "Saving…" : warns.length && !S.warnAck ? "Review " + warns.length + " warning" + (warns.length > 1 ? "s" : "") : "Save to the sheet") + '</button>' +
      (warns.length && S.warnAck ? "" : warns.length ? '<ul class="sca-warn">' + warns.map(function (w) { return '<li>⚠ ' + esc(w) + '</li>'; }).join("") + '</ul>' : "") + '</div>';
  }
  function render(host) {
    css(); S.host = host || S.host || $(SECTION); if (!S.host) return;
    if (!S.data) {
      if (!S.loading && !S.err) load(false);
      S.host.innerHTML = '<div class="sca"><div class="sca-card">' + (S.err ? '<div class="sca-note-box bad"><b>Could not read the Action\'s Supply Chain sheet.</b><br>' + esc(S.err) + '<br><span class="sca-sub">First time: deploy the Worker, paste the new Code.gs in Apps Script and deploy it as a <b>New version</b>, then press Reload.</span></div><div style="margin-top:12px"><button class="sca-btn" id="scaReload">Reload</button></div>' : '<div class="sca-empty">Reading the Action\'s Supply Chain sheet…</div>') + '</div></div>';
      var rb = $("scaReload"); if (rb) rb.onclick = function () { S.err = ""; render(); };
      tick(); return;
    }
    tick();
    var d = S.data, R = rows(), cnt = {};
    TABS.forEach(function (t) { cnt[t[0]] = t[0] === "msgs" ? (d.messages || []).filter(function (m) { return /new|needs/i.test(m.status); }).length : t[0] === "log" || t[0] === "quick" ? null : R.filter(function (r) { return inTab(r, t[0]); }).length; });
    var h = '<div class="sca">';
    if (d.stale) h += '<div class="sca-note-box">The sheet could not be re-read just now (' + esc(d.error || "") + ') — showing the copy from ' + int((d.ageSec || 0) / 60) + ' min ago.</div>';
    if (S.toast) h += '<div class="sca-note-box ' + (/^Not saved|not saved/.test(S.toast) ? "bad" : "ok") + '">' + esc(S.toast) + ' <button class="sca-btn" id="scaToastX" style="padding:2px 8px;margin-left:8px">✕</button></div>';
    h += strip() + kpis();
    h += '<div class="sca-card"><div class="sca-tabs">' + TABS.map(function (t) { return '<button data-t="' + t[0] + '" class="' + (S.tab === t[0] ? "on" : "") + '">' + t[1] + (cnt[t[0]] != null ? '<em>' + cnt[t[0]] + '</em>' : "") + '</button>'; }).join("") + '</div>';
    h += S.tab === "msgs" ? msgsTab() : S.tab === "log" ? logTab() : S.tab === "quick" ? quickTab() : tableTab(S.tab);
    h += '</div>' + saveBar() + '</div>';
    S.host.innerHTML = h; wire();
  }
  function rowById(id) { return rows().filter(function (r) { return r.id === id; })[0]; }
  function wire() {
    var H = S.host;
    H.querySelectorAll(".sca-tabs button").forEach(function (b) { b.onclick = function () { S.tab = b.getAttribute("data-t"); S.type = S.status = "all"; S.page = 0; S.open = null; S.sel = {}; render(); }; });
    H.querySelectorAll(".sca-k[data-tab]").forEach(function (b) { b.onclick = function () { S.tab = b.getAttribute("data-tab"); S.type = S.status = "all"; S.page = 0; S.sel = {}; render(); }; });
    var rl = $("scaReload"); if (rl) rl.onclick = function () { rl.textContent = "Reading…"; rl.disabled = true; load(true); };
    var tx = $("scaToastX"); if (tx) tx.onclick = function () { clearTimeout(S.tt); S.toast = ""; render(); };
    var ra = $("scaRefAll"); if (ra) ra.onclick = function () { post([{ kind: "refreshAll", value: true }]); };
    var au = $("scaAuto"); if (au) au.onclick = function () {
      var on = (S.data.quick || {}).auto === "ON";
      if (on && !window.confirm("Turn the automatic checks OFF?\n\nThe 10-minute check stops at its next wake-up and does NOT restart by itself when you turn it back ON — Somaya's Claude must be asked to start it again.")) return;
      post([{ kind: "auto", value: !on }]);
    };
    var q = $("scaQ"); if (q) q.addEventListener("input", function () { S.q = q.value; S.page = 0; clearTimeout(S.qt); S.qt = setTimeout(function () { render(); var n = $("scaQ"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); });
    [["scaDay", "day"], ["scaCat", "cat"], ["scaSup", "sup"]].forEach(function (p) { var el = $(p[0]); if (el) el.onchange = function () { S[p[1]] = el.value; S.page = 0; render(); }; });
    // changing Type / Status clears the ticks, so a bulk action never touches rows that are no longer on screen
    [["scaType", "type"], ["scaStatus", "status"]].forEach(function (p) { var el = $(p[0]); if (el) el.onchange = function () { S[p[1]] = el.value; S.sel = {}; S.page = 0; render(); }; });
    var pv = $("scaPrev"), nx = $("scaNext"); if (pv) pv.onclick = function () { S.page--; render(); }; if (nx) nx.onclick = function () { S.page++; render(); };
    H.querySelectorAll("[data-open]").forEach(function (el) { el.onclick = function () { var k = el.getAttribute("data-open"); S.open = S.open === k ? null : k; render(); }; });
    H.querySelectorAll(".sca-dec").forEach(function (box) {
      var r = rowById(box.getAttribute("data-id")); if (!r) return;
      box.querySelectorAll("[data-k]").forEach(function (el) {
        var k = el.getAttribute("data-k");
        el.onchange = function () { stage(r, k, el.type === "checkbox" ? el.checked : el.value); render(); };
      });
    });
    H.querySelectorAll("[data-ans]").forEach(function (el) { el.onchange = function () { var r = rowById(el.getAttribute("data-ans")); if (r) { stage(r, "answer", el.value); render(); } }; });
    H.querySelectorAll("[data-msgrow]").forEach(function (b) { b.onclick = function () { S.msgId = b.getAttribute("data-msgrow"); S.tab = "msgs"; render(); var t = $("scaMsgT"); if (t) t.focus(); }; });
    H.querySelectorAll(".sca-sel").forEach(function (c) { c.onchange = function () { var id = c.getAttribute("data-id"); if (c.checked) S.sel[id] = 1; else delete S.sel[id]; render(); }; });
    var all = $("scaAll"); if (all) { if (all.getAttribute("data-ind")) all.indeterminate = true; all.onchange = function () { var on = all.checked; filtered(S.tab).forEach(function (r) { if (r.done) return; if (on) S.sel[r.id] = 1; else delete S.sel[r.id]; }); render(); }; }
    var sn = $("scaSelNone"); if (sn) sn.onclick = function () { S.sel = {}; render(); };
    [["bkDec", "dec"], ["bkQty", "qty"], ["bkPo", "po"]].forEach(function (p) { var el = $(p[0]); if (el) el.onchange = function () { S.bk[p[1]] = el.value; render(); }; });
    var bq = $("bkQtyN"); if (bq) bq.oninput = function () { S.bk.qtyN = bq.value.replace(/[^0-9]/g, ""); };
    var bap = $("bkApply"); if (bap) bap.onclick = applyBulk;
    var dc = $("scaDiscard"); if (dc) dc.onclick = function () { S.pend = {}; S.warnAck = false; render(); };
    var sv = $("scaSave"); if (sv) sv.onclick = function () {
      var ids = Object.keys(S.pend), hasWarn = ids.some(function (id) { var r = rowById(id); return r && warningsFor(r).length; });
      if (hasWarn && !S.warnAck) { S.warnAck = true; render(); return; }
      var ops = ids.map(function (id) { var p = S.pend[id]; var r = rowById(id); return r ? opSet(r, p) : { kind: "row", id: id, set: p.set, expect: p.expect }; });
      post(ops).then(function (j) { if (!j) return; var bad = {}; (j.results || []).forEach(function (r) { if (!r.ok) bad[r.id] = 1; }); Object.keys(S.pend).forEach(function (id) { if (!bad[id]) delete S.pend[id]; }); S.warnAck = false; render(); });
    };
    var mt = $("scaMsgT"); if (mt) mt.oninput = function () { S.msg = mt.value; };
    var mi = $("scaMsgId"); if (mi) mi.oninput = function () { S.msgId = mi.value; };
    var ms = $("scaMsgSend"); if (ms) ms.onclick = function () { if (!S.msg.trim()) return; post([{ kind: "message", id: S.msgId.trim(), text: S.msg }]).then(function (j) { if (j && (j.results || []).every(function (r) { return r.ok; })) { S.msg = ""; S.msgId = ""; } render(); }); };
    var lq = $("scaLogQ"); if (lq) lq.addEventListener("input", function () { S.logQ = lq.value; clearTimeout(S.qt); S.qt = setTimeout(function () { render(); var n = $("scaLogQ"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); });
    var ld = $("scaLogDash"); if (ld) ld.onchange = function () { S.logDash = ld.checked; render(); };
    H.querySelectorAll("[data-q]").forEach(function (b) { b.onclick = function () { post([{ kind: "quick", id: b.getAttribute("data-q"), value: b.getAttribute("data-v") === "1" }]); }; });
    var cv = $("scaCsv"); if (cv) cv.onclick = exportCsv;
  }
  function exportCsv() {
    var q = function (v) { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var head = ["Action ID", "Date", "Type", "SKU", "Description", "Qty", "Decision", "Approved qty", "Confirm PO", "Status", "Note", "Approve (on Note)", "PR", "Requested qty", "Category", "Request type", "Order type", "Supplier", "Supplier code", "Unit price", "Total", "Ref", "Executed at"];
    var out = filtered(S.tab).map(function (r) { return [r.id, r.date, r.type, r.sku, r.desc, r.qty, r.decision, r.approvedQty, r.confirmPo ? "TRUE" : "FALSE", r.status, r.note, r.answer, r.pr, r.reqQty, r.category, r.reqType, r.orderType, r.supplier, r.supplierCode, r.price, r.total, r.ref, r.executedAt].map(q).join(","); });
    var el = document.createElement("a"); el.href = URL.createObjectURL(new Blob(["\ufeff" + [head.join(",")].concat(out).join("\n")], { type: "text/csv" })); el.download = "supply-actions-" + todayKey() + ".csv"; document.body.appendChild(el); el.click(); setTimeout(function () { URL.revokeObjectURL(el.href); el.remove(); }, 500);
  }
  window.TaagerSupplyActions = { state: S, opSet: opSet, stage: stage, render: function () { render(); } };
  function boot() {
    C = window.TowerCore; if (!C || !C.registerView) { setTimeout(boot, 300); return; }
    C.registerView(VIEW, { sectionId: SECTION, navId: NAV, label: "Supply Actions", sub: "The Action's Supply Chain sheet · decisions for Claude's 10-minute check, messages to Claude, log", open: true, render: function (host) { S.host = host; render(host); } });
    var nav = $(NAV); if (nav && !nav.dataset.sca) { nav.dataset.sca = "1"; nav.addEventListener("click", function () { window.switchView(VIEW); }); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 150); }); else setTimeout(boot, 150);
})();
