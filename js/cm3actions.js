/* CM3 Actions (v1.18.21) — the "Daily Action's CM3" sheet, inside the dashboard. A page on its own (not the Command Loop).
   Every day the Worker reads Match API (merchant x product) for the day whose CM3 has settled and lists the matches below 80% of the
   category target on PPM per piece and/or NDR (Fix PPM · Fix NDR · Fix PPM & NDR). One match = one case.
   The merchant's ACM writes the feedback (reason + action + comment + follow-up date); on that date the Worker compares the days after
   the action with the days before it → Resolved / Improved / Not improved (re-opens for a new action).
   Server: cloudflare-worker/cm3actions.js (actions cm3aList, cm3aCase, cm3aFeedback, cm3aComment, cm3aConfig, cm3aConfigPut, cm3aRun, cm3aDismiss). */
(function () {
  "use strict";
  var C = null, PAGE = 25;
  var S = { act: null, closed: null, loading: false, err: "", tab: "todo", q: "", acm: "all", cat: "all", issue: "all", sort: "impact", dir: -1, page: 0, host: null, at: 0 };
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function int(v) { return v == null || !isFinite(v) ? "—" : Math.round(+v).toLocaleString("en-US"); }
  function egp(v) { return v == null || !isFinite(v) ? "—" : (v < 0 ? "-" : "") + "EGP " + Math.round(Math.abs(v)).toLocaleString("en-US"); }
  function pct(v, d) { return v == null || !isFinite(v) ? "—" : (v * 100).toFixed(d == null ? 1 : d) + "%"; }
  function fmtDay(ymd) { if (!ymd) return "—"; var p = String(ymd).slice(0, 10).split("-"); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString("en-GB", { day: "numeric", month: "short" }); }
  function ago(iso) { if (!iso) return ""; var h = (Date.now() - Date.parse(iso)) / 36e5; if (h < 1) return Math.max(1, Math.round(h * 60)) + "m"; if (h < 48) return Math.round(h) + "h"; return Math.round(h / 24) + "d"; }
  function ymd(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function addDays(n) { var d = new Date(); d.setDate(d.getDate() + n); return ymd(d); }
  function api(action, body, params, timeout) {
    return C.wfetch(action, body === undefined ? { timeout: timeout || 30000 } : { timeout: timeout || 30000, body: JSON.stringify(body) }, params || "").then(function (j) {
      if (j && j.success === false) throw new Error(j.message || "Failed"); return j;
    });
  }
  var ISSUE_CLS = { "Fix PPM": "ppm", "Fix NDR": "ndr", "Fix PPM & NDR": "both", "Fix CM3": "cm3" };
  function issueBadge(i) { return '<span class="cm3a-iss ' + (ISSUE_CLS[i] || "") + '">' + esc(i || "—") + '</span>'; }
  var ST = { open: ["To do", "warn"], actioned: ["In follow-up", ""], resolved: ["Resolved", "good"], improved: ["Improved", "good"], not_improved: ["Not improved", "bad"], cleared: ["Cleared", ""], dismissed: ["Dismissed", ""] };
  function stPill(s) { var x = ST[s] || [s, ""]; return '<span class="tw-pill ' + x[1] + '">' + esc(x[0]) + '</span>'; }
  // value vs target: colour by % of target (< threshold red, < 100% orange, else green)
  function vsT(val, ratio, thr, fmt) {
    if (val == null) return '<span class="tw-muted">—</span>';
    var cls = ratio == null ? "" : ratio < thr ? "cm3a-bad" : ratio < 1 ? "cm3a-mid" : "cm3a-ok";
    return '<span class="' + cls + '">' + fmt(val) + '</span>' + (ratio == null ? "" : '<small class="cm3a-sub">' + Math.round(ratio * 100) + '% of target</small>');
  }
  function style() {
    if ($("cm3aStyle")) return;
    var s = document.createElement("style"); s.id = "cm3aStyle";
    s.textContent = ".cm3a-iss{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap;border:1px solid var(--line2,#334155)}" +
      ".cm3a-iss.ppm{color:#f59e0b;border-color:color-mix(in srgb,#f59e0b 45%,transparent)}.cm3a-iss.ndr{color:#60a5fa;border-color:color-mix(in srgb,#60a5fa 45%,transparent)}.cm3a-iss.both{color:#f87171;border-color:color-mix(in srgb,#f87171 45%,transparent)}.cm3a-iss.cm3{color:#c084fc;border-color:color-mix(in srgb,#c084fc 45%,transparent)}" +
      ".cm3a-bad{color:var(--red,#f87171);font-weight:600}.cm3a-mid{color:var(--orange,#f59e0b)}.cm3a-ok{color:var(--green,#34d399)}.cm3a-sub{display:block;font-size:10.5px;color:var(--text-dim,#94a3b8)}" +
      ".cm3a-name b{display:block;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cm3a-name small{color:var(--text-dim,#94a3b8);font-size:11px}" +
      ".cm3a-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}.cm3a-head h2{margin:0 0 4px}.cm3a-head p{margin:0;color:var(--text-dim,#94a3b8);font-size:12.5px;max-width:760px}" +
      ".cm3a-late{color:var(--red,#f87171);font-weight:600}.cm3a-pager{display:flex;gap:8px;align-items:center;justify-content:flex-end;margin-top:10px}" +
      ".cm3a-form{display:grid;grid-template-columns:1fr 1fr;gap:10px}.cm3a-form .full{grid-column:1/-1}.cm3a-days td,.cm3a-days th{font-size:12px}" +
      ".cm3a-ba{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:8px 0}.cm3a-ba div{border:1px solid var(--line,#1e293b);border-radius:10px;padding:8px 10px}.cm3a-ba span{display:block;font-size:11px;color:var(--text-dim,#94a3b8)}" +
      ".cm3a-tabs{flex-direction:row!important;align-items:center!important;gap:6px!important}.cm3a-stats{grid-template-columns:repeat(5,1fr)!important}@media(max-width:1000px){.cm3a-stats{grid-template-columns:repeat(2,1fr)!important}}" +
      ".cm3a-tbl td.r{white-space:nowrap}.cm3a-tbl td.r .cm3a-sub{white-space:nowrap}.cm3a-tbl th{white-space:nowrap}" +
      ".cm3a-tgt input{width:110px}.cm3a-tgt input[data-k]{width:160px}#csR,#csA{font:inherit;font-size:13px;line-height:1.5;padding:8px 10px;border-radius:10px}" +
      "#viewCm3Actions input:not([type=checkbox]),#viewCm3Actions select,.cm3a-mbox input,.cm3a-mbox select,.cm3a-mbox textarea{padding:8px 10px;border-radius:10px;font:inherit;font-size:13px}" +
      ".cm3a-ba b.v{font-size:15px}.cm3a-ba .ln{display:flex;justify-content:space-between;gap:8px;margin-top:4px;font-size:13px}.cm3a-mbox{width:min(920px,calc(100vw - 32px))!important;max-height:calc(100vh - 32px);display:flex;flex-direction:column;overflow:hidden}.cm3a-mbox>.tw-mhead,.cm3a-mbox>.tw-mfoot{flex:0 0 auto}.cm3a-mbox>.tw-mbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain}.cm3a-mbox .tw-kv{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 16px}@media(max-width:700px){.cm3a-mbox .tw-kv{grid-template-columns:repeat(2,minmax(0,1fr))}}.tw-table td{vertical-align:middle}";
    document.head.appendChild(s);
  }

  // ---------------------------------------------------------------- data
  function load(force) {
    if (S.loading) return;
    if (!force && S.act && Date.now() - S.at < 60000) return render();
    S.loading = true; S.err = "";
    Promise.all([api("cm3aList", undefined, "&scope=active"), api("cm3aList", undefined, "&scope=closed")]).then(function (r) { S.act = r[0]; S.closed = r[1]; S.at = Date.now(); })
      .catch(function (e) { S.err = (e && e.message) || String(e); })
      .then(function () { S.loading = false; render(); });
  }
  function filtered(list) {
    var q = S.q.trim().toLowerCase();
    return list.filter(function (c) {
      if (S.acm !== "all" && (c.acm || "Unassigned") !== S.acm) return false;
      if (S.cat !== "all" && (c.category || "—") !== S.cat) return false;
      if (S.issue !== "all" && c.issue !== S.issue) return false;
      if (q && (c.tager_id + " " + (c.tager_name || "") + " " + c.product_id + " " + (c.product_name || "")).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  var SORT = {
    impact: function (c) { return c.impact || 0; }, days: function (c) { return c.flag_days || 0; }, age: function (c) { return c.ageHours || 0; },
    plc: function (c) { return (c.last && c.last.plc) || 0; }, ndr: function (c) { return c.last && c.last.ndrPct != null ? c.last.ndrPct : 9; },
    ppm: function (c) { return c.last && c.last.ppmPct != null ? c.last.ppmPct : 9; }, cm3: function (c) { return (c.last && c.last.cm3) || 0; },
    eta: function (c) { return c.eta || ""; }, closed: function (c) { return c.closed_at || ""; }
  };
  function sorted(list) { var f = SORT[S.sort] || SORT.impact, d = S.dir; return list.slice().sort(function (a, b) { var x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * d; }); }

  // ---------------------------------------------------------------- render
  function render(host) {
    host = host || S.host; if (!host) return; S.host = host; style();
    if (!S.act) {
      host.innerHTML = '<div class="tw-page"><div class="tw-card ' + (S.err ? "" : "tw-muted") + '">' + (S.err ? '<div class="tw-msg err">' + esc(S.err) + '</div>' : "Loading CM3 Actions…") + '</div></div>';
      if (!S.err) load(); return;
    }
    var A = S.act, me = A.me || {}, cfg = A.cfg || {}, all = A.cases || [], closed = (S.closed && S.closed.cases) || [];
    var todo = all.filter(function (c) { return c.status === "open"; }), fol = all.filter(function (c) { return c.status === "actioned"; });
    var overdue = todo.filter(function (c) { return c.overdue; }).length, stake = todo.reduce(function (s, c) { return s + (c.impact || 0); }, 0);
    var since30 = addDays(-30), won = closed.filter(function (c) { return (c.status === "resolved" || c.status === "improved") && String(c.closed_at || "").slice(0, 10) >= since30; }).length;
    var showTeam = !!A.team, isAdmin = !!me.isAdmin;
    var TABS = [["todo", "To do · " + todo.length], ["follow", "In follow-up · " + fol.length], ["closed", "Closed (60 days) · " + closed.length]];
    if (showTeam) TABS.push(["team", "Team"]);
    if (isAdmin) TABS.push(["settings", "Settings"]);
    if (!TABS.some(function (t) { return t[0] === S.tab; })) S.tab = "todo";
    var lr = A.lastRun, dataDay = lr && lr.days && lr.days.length ? lr.days[lr.days.length - 1] : null;
    var h = '<div class="tw-page">' +
      '<div class="tw-card"><div class="cm3a-head"><div><h2>CM3 Actions</h2><p>' + (cfg.reviewMode ? 'The list is built every <b>Monday and Thursday</b> from the <b>last ' + int(cfg.windowDays || 7) + ' settled days</b> of each match (merchant × SKU): placed ≥ <b>' + int(cfg.minWindowPcs || 30) + ' pieces</b>, CM3 <b>negative</b> and a loss of at least <b>EGP ' + int(cfg.minLossEgp || 500) + '</b> — biggest losses first, until they cover ' + Math.round((cfg.coverPct || 0.8) * 100) + '% of the total loss. The issue says what to fix: <b>PPM per piece</b> and/or <b>NDR</b> below ' + Math.round((cfg.issueThreshold || 0.9) * 100) + '% of the category target, or <b>Fix CM3</b> (costs) when both are on target. admin-service is left out. A case with feedback is checked again a week later: CM3 ≥ 0 → Resolved · loss down 50%+ → Improved · else back to To do. ' : cfg.onlyNegativeCm3 ? 'Matches (merchant × product) with <b>negative CM3</b> on the day whose CM3 has settled (Match API). The issue says what to fix: <b>PPM per piece</b> and/or <b>NDR</b> below ' + Math.round((cfg.threshold || 0.8) * 100) + '% of the category target, or <b>Fix CM3</b> when both are on target (costs). '
        : 'Matches (merchant × product) below ' + Math.round((cfg.threshold || 0.8) * 100) + '% of their category target on <b>PPM per piece</b> and/or <b>NDR</b>, from Match API on the day whose CM3 has settled. ') +
      (me.mine ? "You see every case. Write a reason and an action for the cases of your merchants (they are marked Edit)." : "The merchant's ACM writes the feedback — and Commercial can write it on Fix PPM cases (they show a Feedback button); the follow-up is measured automatically.") + '</p>' +
      (cfg.reviewMode && A.lastReview ? '<p style="margin-top:6px">Last review <b>' + fmtDay(A.lastReview.day) + '</b> on ' + esc(A.lastReview.window || "") + ' · ' + int(A.lastReview.picked) + ' matches in the list (of ' + int(A.lastReview.flagged) + ' losing) · total loss EGP ' + int(A.lastReview.totalLoss) + '</p>' : "") + '<p style="margin-top:6px">Data day <b>' + (dataDay ? fmtDay(dataDay) : "—") + '</b>' + (lr ? ' · updated ' + ago(lr.at) + ' ago' : ' · not run yet') + ' · min ' + int(cfg.minPlacedPcs) + ' placed pieces a day</p>' +
      (A.lastError && (!lr || A.lastError.at > lr.at) ? '<div class="tw-msg err" style="margin-top:8px">Last run failed: ' + esc(A.lastError.message) + '</div>' : "") +
      '</div><div class="tw-row">' + (isAdmin ? '<button class="btn" id="cm3aRun">Run now</button>' : "") + '<button class="btn" id="cm3aReload">Refresh</button><button class="btn" id="cm3aCsv">Export CSV</button></div></div></div>' +
      '<div class="tw-stats cm3a-stats"><div class="tw-stat"><span>To do</span><b>' + int(todo.length) + '</b></div><div class="tw-stat"><span>Waiting > ' + int(cfg.overdueHours) + 'h</span><b class="' + (overdue ? "cm3a-late" : "") + '">' + int(overdue) + '</b></div>' +
      '<div class="tw-stat"><span>In follow-up</span><b>' + int(fol.length) + '</b></div><div class="tw-stat"><span>' + (cfg.reviewMode ? "CM3 loss, 7 days (to do)" : cfg.onlyNegativeCm3 ? "CM3 loss / day (to do)" : "At stake / day (to do)") + '</span><b>' + egp(stake) + '</b></div><div class="tw-stat"><span>Resolved / improved (30d)</span><b>' + int(won) + '</b></div></div>' +
      '<div class="tw-tabs cm3a-tabs">' + TABS.map(function (t) { return '<button class="tw-tab' + (S.tab === t[0] ? " on" : "") + '" data-tab="' + t[0] + '">' + esc(t[1]) + '</button>'; }).join("") + '</div>' +
      '<div id="cm3aBody"></div></div>';
    host.innerHTML = h;
    host.querySelectorAll("[data-tab]").forEach(function (b) { b.onclick = function () { S.tab = b.dataset.tab; S.page = 0; S.sort = S.tab === "follow" ? "eta" : S.tab === "closed" ? "closed" : "impact"; S.dir = S.tab === "follow" ? 1 : -1; render(); }; });
    $("cm3aReload").onclick = function () { S.act = null; load(true); render(); };
    $("cm3aCsv").onclick = exportCsv;
    if ($("cm3aRun")) $("cm3aRun").onclick = function () { var b = this; b.disabled = true; b.textContent = "Running…"; api("cm3aRun", { review: true }, "", 280000).then(function (j) { var r = j.result || {}; alertMsg("Done: " + (r.skipped || ((r.opened || 0) + " new cases, " + (r.updated || 0) + " updated, " + (r.followed || 0) + " follow-ups, " + (r.cleared || 0) + " cleared"))); load(true); }).catch(function (e) { alertMsg(e.message, true); b.disabled = false; b.textContent = "Run now"; }); };
    var body = $("cm3aBody");
    if (S.tab === "team") return renderTeam(body, A.team, cfg);
    if (S.tab === "settings") return renderSettings(body, cfg);
    renderList(body, S.tab === "todo" ? todo : S.tab === "follow" ? fol : closed, me);
  }
  function alertMsg(t, bad) { var m = document.createElement("div"); m.className = "tw-msg " + (bad ? "err" : "ok"); m.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:99999;max-width:420px;padding:10px 14px;border-radius:10px;background:var(--panel,#0f172a);box-shadow:0 10px 30px rgba(0,0,0,.4)"; m.textContent = t; document.body.appendChild(m); setTimeout(function () { m.remove(); }, 5000); }

  function opts(list, cur, allLabel) { return '<option value="all">' + allLabel + '</option>' + list.map(function (v) { return '<option' + (v === cur ? " selected" : "") + ' value="' + esc(v) + '">' + esc(v) + '</option>'; }).join(""); }
  function uniq(list, f) { var s = {}; list.forEach(function (c) { s[f(c)] = 1; }); return Object.keys(s).sort(); }
  function th(key, label, cls) { var on = S.sort === key; return '<th class="' + (cls || "") + '" data-sort="' + key + '" style="cursor:pointer">' + label + (on ? (S.dir < 0 ? " ▼" : " ▲") : "") + '</th>'; }
  function renderList(body, list, me) {
    var rows = sorted(filtered(list)), pages = Math.max(1, Math.ceil(rows.length / PAGE)); if (S.page >= pages) S.page = pages - 1;
    var showAcm = true, tab = S.tab;   // v1.18.26 — every ACM sees every case
    var h = '<div class="tw-card"><div class="tw-toolbar"><input id="cm3aQ" placeholder="Search merchant / product / ID" value="' + esc(S.q) + '" style="min-width:240px">' +
      (showAcm ? '<select id="cm3aAcm">' + opts(uniq(list, function (c) { return c.acm || "Unassigned"; }), S.acm, "All ACMs") + '</select>' : "") +
      '<select id="cm3aCat">' + opts(uniq(list, function (c) { return c.category || "—"; }), S.cat, "All categories") + '</select>' +
      '<select id="cm3aIss">' + opts(["Fix PPM", "Fix NDR", "Fix PPM & NDR", "Fix CM3"], S.issue, "All issues") + '</select><span class="tw-muted">' + int(rows.length) + ' cases</span></div>';
    if (!rows.length) { body.innerHTML = h + '<div class="tw-empty">' + (tab === "todo" ? "Nothing to do — no open case." : tab === "follow" ? "No case is waiting for its follow-up." : "No closed case in the last 60 days.") + '</div></div>'; wireList(body); return; }
    h += '<div class="tw-scroll"><table class="tw-table cm3a-tbl"><thead><tr><th>Merchant</th><th>Product</th>' + (showAcm ? "<th>ACM</th>" : "") + '<th>Issue</th>';
    if (tab === "todo") h += th("days", (S.act.cfg || {}).reviewMode ? "Reviews flagged" : "Days flagged", "r") + th("plc", (S.act.cfg || {}).reviewMode ? "Placed pcs (7 days)" : "Placed pcs", "r") + th("ndr", "NDR", "r") + th("ppm", "PPM / pc", "r") + th("cm3", "CM3", "r") + th("impact", (S.act.cfg || {}).reviewMode ? "CM3 loss (7 days)" : (S.act.cfg || {}).onlyNegativeCm3 ? "CM3 loss / day" : "At stake / day", "r") + th("age", "Waiting", "r") + "<th></th>";
    else if (tab === "follow") h += "<th>Reason</th><th>Action</th>" + th("eta", "Follow-up on") + th("ndr", "NDR now", "r") + th("ppm", "PPM / pc now", "r") + "<th>By</th><th></th>";
    else h += "<th>Reason → Action</th><th>Result</th><th class=\"r\">PPM % of target</th><th class=\"r\">NDR % of target</th>" + th("closed", "Closed") + "<th></th>";
    h += '</tr></thead><tbody>';
    rows.slice(S.page * PAGE, (S.page + 1) * PAGE).forEach(function (c) {
      var L = c.last || {}, thr = (S.act.cfg || {}).threshold || 0.8;
      h += '<tr><td class="cm3a-name"><b title="' + esc(c.tager_name) + '">' + esc(c.tager_name || c.tager_id) + '</b><small>' + esc(c.tager_id) + '</small></td>' +
        '<td class="cm3a-name"><b title="' + esc(c.product_name) + '">' + esc(c.product_name || c.product_id) + '</b><small>' + esc(c.product_id) + (c.category ? " · " + esc(c.category) : "") + '</small></td>' +
        (showAcm ? '<td>' + esc(c.acm || "Unassigned") + '</td>' : "") + '<td>' + issueBadge(c.issue) + (c.reopened ? '<small class="cm3a-sub">re-opened ×' + c.reopened + '</small>' : "") + '</td>';
      if (tab === "todo") {
        h += '<td class="r">' + int(c.flag_days) + '<small class="cm3a-sub">since ' + fmtDay(c.first_day) + '</small></td><td class="r">' + int(L.plc) + '</td>' +
          '<td class="r">' + vsT(L.ndr, L.ndrPct, thr, function (v) { return pct(v); }) + '</td><td class="r">' + vsT(L.ppmPc, L.ppmPct, thr, function (v) { return egp(v); }) + '</td>' +
          '<td class="r ' + ((L.cm3 || 0) < 0 ? "cm3a-bad" : "") + '">' + egp(L.cm3) + '</td><td class="r"><b>' + egp(c.impact) + '</b></td>' +
          '<td class="r ' + (c.overdue ? "cm3a-late" : "") + '">' + ago(c.created_at) + '</td>' +
          '<td class="r"><button class="btn small ' + (c.canWrite ? "btn-primary" : "") + '" data-open="' + esc(c.id) + '">' + (c.canWrite ? "Feedback" : "View") + '</button></td>';
      } else if (tab === "follow") {
        h += '<td>' + esc(c.reason) + '</td><td>' + esc(c.act) + (c.comment ? '<small class="cm3a-sub" title="' + esc(c.comment) + '">' + esc(c.comment.slice(0, 60)) + (c.comment.length > 60 ? "…" : "") + '</small>' : "") + '</td>' +
          '<td>' + fmtDay(c.eta) + '<small class="cm3a-sub">action ' + fmtDay(c.fb_day) + '</small></td>' +
          '<td class="r">' + vsT(L.ndr, L.ndrPct, thr, function (v) { return pct(v); }) + '</td><td class="r">' + vsT(L.ppmPc, L.ppmPct, thr, function (v) { return egp(v); }) + '</td>' +
          '<td>' + esc(String(c.fb_by || "").split("@")[0]) + '</td><td class="r"><button class="btn small" data-open="' + esc(c.id) + '">' + (c.canWrite ? "Edit" : "View") + '</button></td>';
      } else {
        var af = c.after || {}, b = af.before || {}, a = af.after || {};
        h += '<td>' + esc((af.reason || c.reason || "—") + " → " + (af.act || c.act || "—")) + '</td><td>' + stPill(c.status) + '<small class="cm3a-sub">' + esc(c.outcome || "") + '</small></td>' +
          '<td class="r">' + pct(b.ppmPct, 0) + ' → ' + pct(a.ppmPct, 0) + '</td><td class="r">' + pct(b.ndrPct, 0) + ' → ' + pct(a.ndrPct, 0) + '</td>' +
          '<td>' + fmtDay(String(c.closed_at || "").slice(0, 10)) + '</td><td class="r"><button class="btn small" data-open="' + esc(c.id) + '">View</button></td>';
      }
      h += '</tr>';
    });
    h += '</tbody></table></div><div class="cm3a-pager"><button class="btn small" id="cm3aPrev"' + (S.page ? "" : " disabled") + '>‹ Prev</button><span class="tw-muted">Page ' + (S.page + 1) + ' of ' + pages + '</span><button class="btn small" id="cm3aNext"' + (S.page < pages - 1 ? "" : " disabled") + '>Next ›</button></div></div>';
    body.innerHTML = h; wireList(body);
  }
  function wireList(body) {
    var q = $("cm3aQ"); if (q) q.oninput = function () { S.q = q.value; S.page = 0; var pos = q.selectionStart; renderList($("cm3aBody"), currentList(), S.act.me || {}); var q2 = $("cm3aQ"); if (q2) { q2.focus(); q2.setSelectionRange(pos, pos); } };
    [["cm3aAcm", "acm"], ["cm3aCat", "cat"], ["cm3aIss", "issue"]].forEach(function (x) { var el = $(x[0]); if (el) el.onchange = function () { S[x[1]] = el.value; S.page = 0; renderList($("cm3aBody"), currentList(), S.act.me || {}); }; });
    body.querySelectorAll("[data-sort]").forEach(function (t) { t.onclick = function () { var k = t.dataset.sort; if (S.sort === k) S.dir = -S.dir; else { S.sort = k; S.dir = (k === "ndr" || k === "ppm" || k === "eta") ? 1 : -1; } renderList($("cm3aBody"), currentList(), S.act.me || {}); }; });
    body.querySelectorAll("[data-open]").forEach(function (b) { b.onclick = function () { openCase(b.dataset.open); }; });
    if ($("cm3aPrev")) $("cm3aPrev").onclick = function () { S.page--; renderList($("cm3aBody"), currentList(), S.act.me || {}); };
    if ($("cm3aNext")) $("cm3aNext").onclick = function () { S.page++; renderList($("cm3aBody"), currentList(), S.act.me || {}); };
  }
  function currentList() { var all = S.act.cases || []; return S.tab === "todo" ? all.filter(function (c) { return c.status === "open"; }) : S.tab === "follow" ? all.filter(function (c) { return c.status === "actioned"; }) : ((S.closed && S.closed.cases) || []); }

  // ---------------------------------------------------------------- one case: details + feedback
  function openCase(id) {
    var m = document.createElement("div"); m.className = "tw-modal";
    m.innerHTML = '<div class="tw-mback"></div><div class="tw-mbox cm3a-mbox"><div class="tw-mhead"><h3>Loading…</h3><button class="tw-x" data-x aria-label="Close">✕</button></div><div class="tw-mbody"><div class="tw-muted">Loading the case…</div></div></div>';
    document.body.appendChild(m);
    var close = function () { m.remove(); }; m.querySelectorAll("[data-x], .tw-mback").forEach(function (x) { x.onclick = close; });
    api("cm3aCase", undefined, "&id=" + encodeURIComponent(id)).then(function (j) { fillCase(m, j, close); })
      .catch(function (e) { m.querySelector(".tw-mbody").innerHTML = '<div class="tw-msg err">' + esc(e.message) + '</div>'; });
  }
  function boxLines(x, thr) {
    var col = function (r) { return r == null ? "" : r < thr ? "cm3a-bad" : r < 1 ? "cm3a-mid" : "cm3a-ok"; };
    return '<div class="ln"><span style="display:inline">PPM / pc</span><b class="' + col(x.ppmPct) + '">' + egp(x.ppmPc) + ' <small>(' + pct(x.ppmPct, 0) + ')</small></b></div>' +
      '<div class="ln"><span style="display:inline">NDR</span><b class="' + col(x.ndrPct) + '">' + pct(x.ndr) + ' <small>(' + pct(x.ndrPct, 0) + ')</small></b></div>' +
      '<div class="ln"><span style="display:inline">CM3</span><b class="' + ((x.cm3 || 0) < 0 ? "cm3a-bad" : "") + '">' + egp(x.cm3) + '</b></div>';
  }
  function fillCase(m, j, close) {
    var c = j.case, cfg = (S.act && S.act.cfg) || {}, L = c.last || {}, B = c.base || {}, thr = cfg.threshold || 0.8, me = (S.act && S.act.me) || {};
    var openSt = c.status === "open" || c.status === "actioned", editable = c.canWrite && openSt;
    m.querySelector(".tw-mhead h3").innerHTML = esc(c.tager_name || c.tager_id) + ' × ' + esc(c.product_name || c.product_id) + ' &nbsp;' + issueBadge(c.issue) + ' ' + stPill(c.status);
    var h = '<div class="tw-kv">' + [["Merchant ID", c.tager_id], ["Product", c.product_id], ["Category", c.category || "—"], ["ACM", c.acm || "Unassigned"],
      ["First flagged", fmtDay(c.first_day)], ["Days flagged", int(c.flag_days)], ["Target PPM / pc", egp(L.tgtPpm || B.tgtPpm)], ["Target NDR", pct(L.tgtNdr || B.tgtNdr)]].map(function (x) { return '<div><span>' + esc(x[0]) + '</span><b>' + esc(x[1]) + '</b></div>'; }).join("") + '</div>';
    h += '<div class="cm3a-ba"><div><span>When flagged (' + fmtDay(B.day || c.first_day) + ' · ' + int(B.plc) + ' placed)</span>' + boxLines(B, thr) + '</div>' +
      '<div><span>Latest day (' + fmtDay(c.last_day) + ' · ' + int(L.plc) + ' placed)</span>' + boxLines(L, thr) + '</div>' +
      '<div><span>' + (cfg.reviewMode ? "CM3 loss (7 days)" : cfg.onlyNegativeCm3 ? "CM3 loss / day" : "At stake / day") + '</span><b>' + egp(c.impact) + '</b><small class="cm3a-sub">' + (cfg.reviewMode ? "The CM3 loss of the match over the 7 settled days of the latest review" : cfg.onlyNegativeCm3 ? "The negative CM3 of the latest flagged day" : "PPM short on delivered pieces + deliveries missing vs the NDR target × target PPM") + '</small></div></div>';
    if (c.after && c.after.after) h += '<div class="tw-msg">Last follow-up: <b>' + esc(c.outcome || "") + '</b> — ' + esc((c.after.reason || "") + " → " + (c.after.act || "")) + ' · PPM ' + pct(c.after.before && c.after.before.ppmPct, 0) + ' → ' + pct(c.after.after.ppmPct, 0) + ' of target · NDR ' + pct(c.after.before && c.after.before.ndrPct, 0) + ' → ' + pct(c.after.after.ndrPct, 0) + ' of target</div>';
    // feedback
    if (editable) {
      var rs = cfg.reasons || [], as = cfg.actions || [];
      h += '<h4 style="margin:14px 0 8px">' + (c.status === "actioned" ? "Edit the feedback" : "Your feedback") + '</h4><div class="cm3a-form">' +
        '<div class="tw-field"><label>Reason (why it is below target)</label><select id="cfR"><option value="">Choose…</option>' + rs.map(function (r) { return '<option' + (r === c.reason ? " selected" : "") + '>' + esc(r) + '</option>'; }).join("") + '</select></div>' +
        '<div class="tw-field"><label>Action taken</label><select id="cfA"><option value="">Choose…</option>' + as.map(function (r) { return '<option' + (r === c.act ? " selected" : "") + '>' + esc(r) + '</option>'; }).join("") + '</select></div>' +
        '<div class="tw-field"><label>Follow-up on (the result is measured on this date)</label><input type="date" id="cfE" value="' + esc(c.eta || addDays(cfg.followDays || 7)) + '" min="' + addDays(3) + '" max="' + addDays(45) + '"></div>' +
        '<div class="tw-field"><label>&nbsp;</label><div class="tw-muted" style="font-size:12px">The days from today until that date are compared with the days before — no need to come back and mark it.</div></div>' +
        '<div class="tw-field full"><label>Comment (what exactly was done)</label><textarea id="cfC" rows="2" placeholder="e.g. price 449 → 399, new creative live">' + esc(c.comment || "") + '</textarea></div></div>' +
        '<div class="tw-msg" id="cfMsg"></div>';
    } else if (c.reason) {
      h += '<div class="tw-msg">Feedback by <b>' + esc(c.fb_by || "") + '</b> ' + (c.fb_at ? ago(c.fb_at) + ' ago' : "") + ': <b>' + esc(c.reason) + '</b> → <b>' + esc(c.act) + '</b>' + (c.comment ? ' — ' + esc(c.comment) : "") + ' · follow-up ' + fmtDay(c.eta) + '</div>';
    } else if (openSt) {
      h += '<div class="tw-msg">Waiting for the feedback of <b>' + esc(c.acm || "the ACM") + '</b>.</div>';
    }
    // daily history
    var days = j.days || [];
    if (days.length) {
      h += '<h4 style="margin:14px 0 6px">Daily history</h4><div class="tw-scroll" style="max-height:230px"><table class="tw-table cm3a-days"><thead><tr><th>Day</th><th class="r">Placed</th><th class="r">Delivered</th><th class="r">NDR</th><th class="r">PPM / pc</th><th class="r">CM3</th><th>Status</th></tr></thead><tbody>' +
        days.map(function (d) { var x = d.m || {}; return '<tr><td>' + fmtDay(d.day) + (c.fb_day && d.day >= c.fb_day ? ' <small class="cm3a-sub">after action</small>' : "") + '</td><td class="r">' + int(x.plc) + '</td><td class="r">' + int(x.dlv) + '</td><td class="r">' + vsT(x.ndr, x.ndrPct, thr, function (v) { return pct(v); }) + '</td><td class="r">' + vsT(x.ppmPc, x.ppmPct, thr, egp) + '</td><td class="r">' + egp(x.cm3) + '</td><td>' + (d.issue === "No Action" ? '<span class="cm3a-ok">OK</span>' : issueBadge(d.issue)) + '</td></tr>'; }).join("") + '</tbody></table></div>';
    }
    // history + comment
    h += '<h4 style="margin:14px 0 6px">History</h4><div class="tw-timeline">' + (j.events || []).map(function (e) { return '<div class="tw-tl"><div class="tw-tl-main"><b>' + esc(e.text) + '</b><p>' + esc(e.actor) + ' · ' + esc(new Date(e.at).toLocaleString("en-GB")) + '</p></div></div>'; }).join("") + '</div>' +
      '<div class="tw-toolbar" style="margin-top:10px"><input id="cfNote" placeholder="Add a comment (everybody who sees the case can)" style="flex:1"><button class="btn" id="cfNoteGo">Comment</button></div>';
    m.querySelector(".tw-mbody").innerHTML = h;
    var foot = document.createElement("div"); foot.className = "tw-mfoot";
    foot.innerHTML = (me.isAdmin && openSt ? '<button class="btn small danger" id="cfDis" style="margin-right:auto">Dismiss case</button>' : "") + '<button class="btn" data-x>Close</button>' + (editable ? '<button class="btn btn-primary" id="cfGo">Save feedback</button>' : "");
    m.querySelector(".tw-mbox").appendChild(foot); foot.querySelector("[data-x]").onclick = close;
    if ($("cfGo")) $("cfGo").onclick = function () {
      var b = this, msg = $("cfMsg");
      if (!$("cfR").value || !$("cfA").value) { msg.className = "tw-msg err"; msg.textContent = "Choose a reason and an action."; return; }
      b.disabled = true;
      api("cm3aFeedback", { id: c.id, reason: $("cfR").value, act: $("cfA").value, comment: $("cfC").value, eta: $("cfE").value }).then(function () {
        try { C.logActivity("settings", "CM3 Actions: feedback", c.tager_id + " × " + c.product_id); } catch (e) {}
        close(); alertMsg("Feedback saved ✓"); load(true);
      }).catch(function (e) { b.disabled = false; msg.className = "tw-msg err"; msg.textContent = e.message; });
    };
    $("cfNoteGo").onclick = function () { var t = $("cfNote").value.trim(); if (!t) return; api("cm3aComment", { id: c.id, text: t }).then(function () { return api("cm3aCase", undefined, "&id=" + encodeURIComponent(c.id)); }).then(function (j2) { foot.remove(); fillCase(m, j2, close); }).catch(function (e) { alertMsg(e.message, true); }); };
    if ($("cfDis")) $("cfDis").onclick = function () { var note = prompt("Why dismiss this case? (optional)"); if (note === null) return; api("cm3aDismiss", { id: c.id, note: note }).then(function () { close(); load(true); }).catch(function (e) { alertMsg(e.message, true); }); };
  }

  // ---------------------------------------------------------------- team + settings
  function renderTeam(body, T, cfg) {
    T = T || { acms: [], actions: [], reasons: [] };
    var h = '<div class="tw-card"><h3>By ACM</h3><div class="tw-muted" style="margin-bottom:8px">Open now · results of the follow-ups in the last 90 days · median time from flag to feedback.</div><div class="tw-scroll"><table class="tw-table"><thead><tr><th>ACM</th><th class="r">To do</th><th class="r">Waiting > ' + int(cfg.overdueHours) + 'h</th><th class="r">In follow-up</th><th class="r">Resolved</th><th class="r">Improved</th><th class="r">Not improved</th><th class="r">Success rate</th><th class="r">Cleared (30d)</th><th class="r">Time to act</th><th class="r">At stake / day</th></tr></thead><tbody>' +
      T.acms.map(function (a) { var done = a.resolved + a.improved + a.notImproved; return '<tr><td>' + esc(a.acm) + '</td><td class="r">' + int(a.open) + '</td><td class="r ' + (a.overdue ? "cm3a-late" : "") + '">' + int(a.overdue) + '</td><td class="r">' + int(a.actioned) + '</td><td class="r">' + int(a.resolved) + '</td><td class="r">' + int(a.improved) + '</td><td class="r">' + int(a.notImproved) + '</td><td class="r">' + (done ? Math.round((a.resolved + a.improved) / done * 100) + "%" : "—") + '</td><td class="r">' + int(a.cleared) + '</td><td class="r">' + (a.medianHoursToAct == null ? "—" : a.medianHoursToAct + "h") + '</td><td class="r">' + egp(a.impactOpen) + '</td></tr>'; }).join("") +
      '</tbody></table></div></div>';
    var tbl = function (title, list, col) { return '<div class="tw-card"><h3>' + title + '</h3>' + (list.length ? '<table class="tw-table"><thead><tr><th>' + col + '</th><th class="r">Followed up</th><th class="r">Worked</th><th class="r">Success rate</th></tr></thead><tbody>' + list.map(function (x) { return '<tr><td>' + esc(x.name) + '</td><td class="r">' + int(x.done) + '</td><td class="r">' + int(x.worked) + '</td><td class="r"><b>' + (x.rate == null ? "—" : x.rate + "%") + '</b></td></tr>'; }).join("") + '</tbody></table>' : '<div class="tw-empty">No follow-up finished yet.</div>') + '</div>'; };
    h += '<div class="tw-grid2">' + tbl("What works — actions (90 days)", T.actions || [], "Action") + tbl("Reasons (90 days)", T.reasons || [], "Reason") + '</div>';
    body.innerHTML = h;
  }
  function renderSettings(body, cfg) {
    var tg = cfg.targets || {}, keys = Object.keys(tg);
    var num = function (id, label, v, step, hint) { return '<div class="tw-field"><label>' + label + '</label><input type="number" id="' + id + '" value="' + v + '" step="' + (step || 1) + '">' + (hint ? '<div class="tw-muted" style="font-size:11.5px;margin-top:3px">' + hint + '</div>' : "") + '</div>'; };
    var h = '<div class="tw-card"><h3>Rule</h3><div class="tw-mgrid">' +
      '<div class="tw-field"><label>Which matches become cases</label><select id="csNeg"><option value="1"' + (cfg.onlyNegativeCm3 ? " selected" : "") + '>Only negative CM3 (like the sheet\'s Daily Feedback)</option><option value="0"' + (cfg.onlyNegativeCm3 ? "" : " selected") + '>Every match below the threshold</option></select><div class="tw-muted" style="font-size:11.5px;margin-top:3px">After changing it, use “Run that day” on the latest data day to rebuild the list.</div></div>' +
      num("csThr", "Threshold (% of target)", Math.round(cfg.threshold * 100), 1, "Below this on PPM/pc or NDR = a case (the sheet uses 80).") +
      num("csMin", "Min placed pieces a day", cfg.minPlacedPcs, 1, "Smaller matches are not listed.") +
      num("csLag", "CM3 settles after (days)", cfg.lagDays, 1, "Data day = today − this.") +
      num("csFol", "Default follow-up after (days)", cfg.followDays, 1, "The ACM can pick another date (3–45 days).") +
      num("csClr", "Close unanswered cases after (days not flagged)", cfg.clearAfterDays, 1, "") +
      num("csCool", "Don't re-open a closed case for (days)", cfg.reopenCooldownDays, 1, "") +
      num("csHour", "Daily run (hour, Cairo)", cfg.runHour, 1, "") +
      num("csOver", "Waiting is late after (hours)", cfg.overdueHours, 1, "") +
      '</div></div>' +
      '<div class="tw-card"><h3>Targets per category</h3><div class="tw-muted" style="margin-bottom:8px">Category = CATEGORY_L1 in Products Info. DEFAULT is used for any category not listed.</div><table class="tw-table cm3a-tgt" id="csTg"><thead><tr><th>Category</th><th>PPM / piece (EGP)</th><th>NDR target (%)</th><th></th></tr></thead><tbody>' +
      keys.map(function (k) { return trow(k, tg[k]); }).join("") + '</tbody></table><button class="btn small" id="csAdd" style="margin-top:8px">+ Category</button></div>' +
      '<div class="tw-grid2"><div class="tw-card"><h3>Reasons</h3><div class="tw-muted" style="margin-bottom:6px">One per line.</div><textarea id="csR" rows="12" style="width:100%">' + esc((cfg.reasons || []).join("\n")) + '</textarea></div>' +
      '<div class="tw-card"><h3>Actions</h3><div class="tw-muted" style="margin-bottom:6px">One per line.</div><textarea id="csA" rows="12" style="width:100%">' + esc((cfg.actions || []).join("\n")) + '</textarea></div></div>' +
      '<div class="tw-card"><div class="tw-toolbar"><button class="btn btn-primary" id="csSave">Save settings</button><span class="tw-msg" id="csMsg"></span>' +
      '<span style="margin-left:auto" class="tw-muted">Re-run one data day:</span><input type="date" id="csDay"><button class="btn" id="csRunDay">Run that day</button></div></div>';
    body.innerHTML = h;
    function trow(k, t) { return '<tr><td><input value="' + esc(k) + '" data-k></td><td><input type="number" step="1" value="' + (t ? t.ppmPc : "") + '" data-p></td><td><input type="number" step="0.01" value="' + (t ? +(t.ndr * 100).toFixed(2) : "") + '" data-n></td><td><button class="btn small" data-del>✕</button></td></tr>'; }
    var wireDel = function () { body.querySelectorAll("[data-del]").forEach(function (b) { b.onclick = function () { b.closest("tr").remove(); }; }); };
    wireDel();
    $("csAdd").onclick = function () { $("csTg").querySelector("tbody").insertAdjacentHTML("beforeend", trow("", null)); wireDel(); };
    $("csSave").onclick = function () {
      var targets = {}; $("csTg").querySelectorAll("tbody tr").forEach(function (tr) { var k = tr.querySelector("[data-k]").value.trim().toUpperCase(), p = +tr.querySelector("[data-p]").value, n = +tr.querySelector("[data-n]").value / 100; if (k && p > 0 && n > 0) targets[k] = { ppmPc: p, ndr: n }; });
      var lines = function (id) { return $(id).value.split("\n").map(function (x) { return x.trim(); }).filter(Boolean); };
      var b = { onlyNegativeCm3: $("csNeg").value === "1", threshold: +$("csThr").value / 100, minPlacedPcs: +$("csMin").value, lagDays: +$("csLag").value, followDays: +$("csFol").value, clearAfterDays: +$("csClr").value, reopenCooldownDays: +$("csCool").value, runHour: +$("csHour").value, overdueHours: +$("csOver").value, targets: targets, reasons: lines("csR"), actions: lines("csA") };
      api("cm3aConfigPut", b).then(function () { $("csMsg").className = "tw-msg ok"; $("csMsg").textContent = "Saved ✓ — applies from the next run."; try { C.logActivity("settings", "CM3 Actions settings saved", ""); } catch (e) {} load(true); })
        .catch(function (e) { $("csMsg").className = "tw-msg err"; $("csMsg").textContent = e.message; });
    };
    $("csRunDay").onclick = function () { var d = $("csDay").value; if (!d) return; var b = this; b.disabled = true; b.textContent = "Running…"; api("cm3aRun", { day: d }, "", 280000).then(function (j) { var r = j.result || {}; alertMsg(d + ": " + (r.opened || 0) + " new, " + (r.updated || 0) + " updated"); load(true); }).catch(function (e) { alertMsg(e.message, true); }).then(function () { b.disabled = false; b.textContent = "Run that day"; }); };
  }

  // ---------------------------------------------------------------- CSV of the tab on screen (all pages, filters applied)
  function exportCsv() {
    if (!S.act || S.tab === "team" || S.tab === "settings") return;
    var rows = sorted(filtered(currentList())), q = function (v) { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var head = ["Status", "Merchant ID", "Merchant", "Product ID", "Product", "Category", "ACM", "Issue", "First flagged", "Days flagged", "Placed pcs (last day)", "NDR (last day)", "NDR % of target", "PPM/pc (last day)", "PPM % of target", "CM3 (last day)", (S.act.cfg || {}).reviewMode ? "CM3 loss (7 days)" : (S.act.cfg || {}).onlyNegativeCm3 ? "CM3 loss / day" : "At stake / day", "Reason", "Action", "Comment", "Feedback by", "Follow-up on", "Outcome"];
    var out = [head.join(",")].concat(rows.map(function (c) { var L = c.last || {}; return [ST[c.status] ? ST[c.status][0] : c.status, c.tager_id, c.tager_name, c.product_id, c.product_name, c.category, c.acm, c.issue, c.first_day, c.flag_days, L.plc, L.ndr, L.ndrPct, L.ppmPc, L.ppmPct, L.cm3, c.impact, c.reason || (c.after && c.after.reason), c.act || (c.after && c.after.act), c.comment, c.fb_by, c.eta, c.outcome].map(q).join(","); }));
    var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + out.join("\n")], { type: "text/csv" })); a.download = "cm3-actions-" + S.tab + "-" + ymd(new Date()) + ".csv"; document.body.appendChild(a); a.click(); a.remove();
  }

  window.TaagerCm3Actions = { state: S, reload: function () { load(true); } };
  function boot() {
    C = window.TowerCore; if (!C || !C.registerView) { setTimeout(boot, 300); return; }
    C.registerView("cm3Actions", { sectionId: "viewCm3Actions", navId: "navCm3Actions", label: "CM3 Actions", sub: "Daily matches below the PPM / NDR target · ACM feedback · automatic follow-up", open: true, render: function (host) { S.host = host; render(host); load(); } });
    var nav = $("navCm3Actions"); if (nav && !nav.dataset.cm3a) { nav.dataset.cm3a = "1"; nav.addEventListener("click", function () { window.switchView("cm3Actions"); }); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 150); }); else setTimeout(boot, 150);
})();
