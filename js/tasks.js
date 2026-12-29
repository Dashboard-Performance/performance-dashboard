/* Taager Tasks (v1.18.58) — one page for everything about tasks. Replaces js/loop.js (My Tasks, Team Tasks, Command Loop).
   Tabs:  My tasks (everyone) · Team tasks (Admin / Country Manager) · Settings (Admin / Country Manager)
   File:  1 helpers · 2 words of a task · 3 the list · 4 one task (side panel) · 5 new task · 6 settings · 7 start
   Needs tower.js (window.TowerCore). The rules that open tasks are on the server: cloudflare-worker/loop.js + loop-api.js. */
(function () {
  "use strict";
  var C = null, ME = null, tab = "", HOST = null;

  // ================================================================ 1) helpers
  function $(id) { return document.getElementById(id); }
  function esc(s) { return C.esc(s == null ? "" : s); }
  function num(n) { return Math.round(n || 0).toLocaleString("en-US"); }
  function dec(n) { return n == null ? "—" : (Math.round(n * 10) / 10).toLocaleString("en-US"); }
  function day(iso) { return iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : ""; }
  function when(iso) { return iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""; }
  function plural(n, w) { return num(n) + " " + w + (n === 1 ? "" : "s"); }
  function short(person) { return String(person || "").split("@")[0]; }
  function api(action, body, params, timeout) {
    var o = { timeout: timeout || 25000 }; if (body !== undefined) o.body = JSON.stringify(body);
    return C.wfetch(action, o, params || "").then(function (j) { if (j && j.success === false) throw new Error(j.message || "Something went wrong."); return j; });
  }
  function log(text, detail) { C.logActivity("settings", "Tasks: " + text, detail || ""); }
  function all(root, sel, fn) { Array.prototype.forEach.call(root.querySelectorAll(sel), fn); }
  function say(el, text, kind) { if (el) { el.className = "tw-msg" + (kind ? " " + kind : ""); el.textContent = text || ""; } }
  function errorCard(e) { return '<div class="tw-card"><div class="tw-msg err">' + esc(e.message) + "</div></div>"; }
  function opt(value, label, on) { return '<option value="' + esc(value) + '"' + (on ? " selected" : "") + ">" + esc(label) + "</option>"; }

  // ================================================================ 2) the words of a task: status, deadline, why, what to do
  var DONE = ["resolved", "auto_cleared", "cancelled", "upgraded"];
  var GROUPS = [["todo", "To do"], ["late", "Late"], ["waiting", "Waiting"], ["checking", "Being checked"], ["closed", "Closed"]];
  function isLate(t) { return t.slaHoursLeft != null && t.slaHoursLeft < 0 && (t.status === "open" || t.status === "in_progress"); }
  function groupOf(t) { return DONE.indexOf(t.status) >= 0 ? "closed" : t.status === "done" ? "checking" : t.status === "waiting" || t.status === "watch" ? "waiting" : "todo"; }
  function inGroup(t, g) { return g === "late" ? isLate(t) : groupOf(t) === g; }
  function statusPill(t) {
    var s = { open: ["To do", "warn"], in_progress: ["Started", "warn"], waiting: ["Waiting", ""], watch: ["Watching", ""], done: ["Checked again" + (t.followup_at ? " " + day(t.followup_at) : " later"), ""], resolved: ["Closed", "good"], auto_cleared: ["Closed by itself", "good"], cancelled: ["Dismissed", ""], upgraded: ["Became a wider task", ""] }[t.status] || [t.status, ""];
    return '<span class="tw-pill ' + s[1] + '">' + esc(s[0]) + "</span>";
  }
  function deadline(t) {
    if (DONE.indexOf(t.status) >= 0) return '<span class="tw-muted">' + day(t.closed_at) + "</span>";
    if (t.slaHoursLeft == null || (t.status !== "open" && t.status !== "in_progress")) return '<span class="tw-muted">—</span>';
    var h = Math.abs(t.slaHoursLeft), txt = h < 48 ? Math.max(1, Math.round(h)) + "h" : Math.round(h / 24) + " days";
    return isLate(t) ? '<b class="tk-late">' + txt + " late</b>" : txt + " left";
  }
  var METRIC = { demand: ["Placed", " pcs a day"], cr: ["CR", "%"], dr: ["DR", "%"], cm3: ["CM3", " EGP a day"] };
  function dropText(t) {
    var m = (t.evidence || {}).metrics || {};
    return String(t.metric || "demand").split(",").map(function (k) { var x = m[k], n = METRIC[k]; return x && n && x.r != null && x.h != null ? n[0] + " went from " + dec(x.h) + n[1] + " to " + dec(x.r) + n[1] : ""; }).filter(Boolean).join(". ");
  }
  // one plain sentence: what is wrong
  function whyText(t) {
    var ev = t.evidence || {}, L = ev.lock || {}, drop = dropText(t);
    switch (t.reason) {
      case "LOCK_LOW": return L.rem == null ? "The lock is almost used up." : num(L.rem) + " of " + num(L.alloc) + " pcs left in the lock. At " + dec(L.avg) + " confirmed a day, that lasts " + dec(L.cover) + " days.";
      case "LOCK_EXPIRING": return "The lock ends on " + (day(L.exp) || "—") + " with " + num(L.rem) + " pcs left. The merchant still sells " + dec(L.avg) + " a day.";
      case "LOCK_REQUEST": return "The merchant asked to " + (ev.kind === "extend" ? "extend the lock" : "increase the lock") + (ev.askedQty ? " by " + num(ev.askedQty) + " pcs" : "") + "." + (ev.note ? " “" + ev.note + "”" : "");
      case "LISTING_ISSUE": return "Orders dropped, and the product has a website problem: " + (ev.note || "check its status") + "." + (drop ? " " + drop + "." : "");
      case "STOCK_OUT": return "No stock left. It was selling " + dec(ev.avgDemand) + " pcs a day.";
      case "STOCK_LOW": return (ev.doh != null ? "The stock covers " + dec(ev.doh) + " days." : "The stock is short.") + (ev.locksNote ? " " + ev.locksNote + "." : "");
      case "BUNDLE_SINGLE_SHORT": return "One product inside the bundle is short: " + String(ev.note || "").replace("single ", "") + ".";
      case "PRICE_CHANGE": return "The price changed (" + (ev.note || "").replace(/^price /, "") + ")" + (drop ? ". " + drop : "") + ".";
      case "PPM_LOW": return ev.ppm ? "PPM per piece is " + num(ev.ppm.actual) + " against a category target of " + num(ev.ppm.target) + " (" + dec(ev.ppm.pct) + "%)." : "PPM per piece is below the category target.";
      case "RELAUNCH": return (ev.note || "The stock is back") + ".";
      case "ACM_ASSIGN": case "MANUAL": return ev.note || t.note || t.title;
    }
    return drop ? drop + "." : (ev.note || t.title);
  }
  // one plain sentence: what to do
  function todoText(t) {
    var ev = t.evidence || {}, P = ev.plan;
    if (t.reason === "LOCK_LOW" || t.reason === "LOCK_EXPIRING") {
      if (P && P.action != null && P.suggest > 0) return (t.reason === "LOCK_LOW" ? "Set the lock to " : "Extend it and set the lock to ") + num(P.action) + " pcs (+" + num(P.suggest) + ").";
      var q = P ? P.suggest : ev.suggestedQty; return q > 0 ? "Raise the lock by about " + num(q) + " pcs." : "Check the stock, then update the lock.";
    }
    if (t.reason === "LOCK_REQUEST") return "Approve or reject it, and write the merchant a reply.";
    if (t.reason === "LISTING_ISSUE") return "Fix the product on the website.";
    if (t.reason === "ACM_ASSIGN") return t.children && t.children.length ? "Follow up with " + plural(t.children.length, "merchant") + "." : "Follow up, then close it with what you did.";
    return ({
      STOCK_OUT: "Raise a PO or transfer stock, and set the arrival date.", STOCK_LOW: "Raise a PO or transfer stock, and set the arrival date.", BUNDLE_SINGLE_SHORT: "Raise a PO for the short product, or debundle.",
      PRICE_CHANGE: "Confirm the new price, or put the old one back.", SKU_WIDE_DEMAND: "Check the price and push it to more merchants.", CR_DROP_SKU: "Check the price, the offer and the product quality.", DR_DROP_SKU: "Check the courier, the areas and the product quality.",
      CM3_DROP: "Check the price and the product cost.", NEGATIVE_CM3: "Check the price and the product cost.", PPM_LOW: "Update the price or renegotiate the cost.", CATEGORY_DROP: "Review the prices and push the top products.",
      MERCHANT_DROP: "Call the merchant and find out why.", MATCH_DROP: "Call the merchant and find out why.", RELAUNCH: "Call the merchants and get them selling again.", ACM_DROP: "Call the top merchants and agree on a plan."
    })[t.reason] || "";
  }
  function whoText(t) {
    var p = t.product_name || t.product_id, m = t.merchant_name || t.tager_id;
    if (m && p) return m + " × " + p;
    if (t.level === "category") return "Category: " + (t.category || "");
    if (t.level === "acmall") return "Account manager: " + (t.acm || "");
    return m || p || (t.reason === "MANUAL" ? t.title : t.category || t.title);
  }
  function ownerText(t) { var o = t.owners || []; return t.assignee ? short(t.assignee) : t.ownerless ? "No owner" : o.length > 2 ? o.length + " people" : o.map(short).join(", "); }
  function sortTasks(a, b) { return (isLate(b) - isLate(a)) || (b.priority || 0) - (a.priority || 0) || (b.impact || 0) - (a.impact || 0); }

  // ================================================================ 3) the list (My tasks and Team tasks use the same one)
  var VIEW = { mine: { group: "todo", type: "", q: "", more: false }, team: { group: "todo", type: "", q: "", team: "", person: "", more: false } };
  var DATA = { mine: null, team: null }, picked = {};
  var TEAMS = ["Commercial", "Marketplace", "Supply Chain", "Account Manager"], SECTEAM = {}, TYPES = {};
  function inTeam(role, team) { var n = function (x) { return " " + String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " "; }; return n(role).indexOf(n(team)) >= 0; }
  function teamOf(t) {
    if (t.assignee) { var u = ((DATA.team || {}).users || []).filter(function (x) { return x.email === t.assignee; })[0], hit = u && TEAMS.filter(function (x) { return inTeam(u.role, x); })[0]; if (hit) return hit; }
    return (TYPES[t.reason] && TYPES[t.reason].team) || SECTEAM[t.section] || "";
  }
  function loadMine() {
    return Promise.all([api("loopTasks", undefined, "&scope=mine"), api("loopTasks", undefined, "&scope=mine&status=closed")]).then(function (r) {
      DATA.mine = { tasks: (r[0].tasks || []).concat(r[1].tasks || []), fyi: r[0].fyi || [], asOf: r[0].asOf, test: r[0].testMode };
    });
  }
  function loadTeam() {
    return Promise.all([api("loopAdminList", undefined, "&days=30"), api("loopConfig")]).then(function (r) {
      TYPES = r[1].config.routing || {}; SECTEAM = r[1].sectionTeam || {};
      DATA.team = { tasks: r[0].tasks || [], users: (r[0].users || []).filter(function (u) { return ["Admin", "Country Manager", "Merchant"].indexOf(u.role) < 0; }), test: r[1].config.testMode && r[1].config.testMode.on ? { on: 1 } : null };
    });
  }
  function renderList(box, kind) {
    var admin = kind === "team", V = VIEW[kind];
    if (!DATA[kind]) box.innerHTML = '<div class="tw-card tw-muted">Loading the tasks…</div>';
    (admin ? loadTeam() : loadMine()).then(function () {
      var D = DATA[kind]; if (tab !== kind) return;
      picked = {};
      var types = {}; D.tasks.forEach(function (t) { types[t.reason] = t.reasonLabel || t.reason; });
      box.innerHTML = (D.test ? '<div class="tk-note"><b>Test mode is on.</b> Only the test people get tasks and notifications.</div>' : "") +
        '<div class="tw-card"><div class="tk-bar"><div class="tk-groups"></div><span class="tk-grow"></span>' + (admin ? '<button class="btn" data-do="csv">Export CSV</button><button class="btn btn-primary" data-do="new">New task</button>' : "") + "</div>" +
        '<div class="tk-bar tk-filters">' + (admin ? '<select data-f="team" aria-label="Team">' + opt("", "All teams", !V.team) + TEAMS.map(function (x) { return opt(x, x, V.team === x); }).join("") + '</select><select data-f="person" aria-label="Person"></select>' : "") +
        '<select data-f="type" aria-label="Task type">' + opt("", "All task types", !V.type) + Object.keys(types).map(function (k) { return opt(k, types[k], V.type === k); }).join("") + "</select>" +
        '<input type="search" data-f="q" placeholder="Search product, merchant or ID" value="' + esc(V.q) + '"></div>' +
        (admin ? '<div class="tk-bar tk-pick" hidden><b></b><select data-do="assign" aria-label="Give to"></select><button class="btn small" data-do="assignGo">Give to</button><button class="btn small" data-do="dismiss">Dismiss</button><span class="tw-msg"></span></div>' : "") +
        '<div class="tw-scroll tk-rows"></div></div>' +
        (D.fyi && D.fyi.length ? '<div class="tw-card"><h3>Other teams are working on these</h3><div class="tw-muted tk-sub">Your merchants are affected. You do not need to do anything.</div><div class="tw-scroll">' + tableHtml(D.fyi.sort(sortTasks), false) + "</div></div>" : "");
      if (admin) wireAdmin(box, D, V);
      all(box, "[data-f]", function (el) { el[el.tagName === "INPUT" ? "oninput" : "onchange"] = function () { var f = el.getAttribute("data-f"); V[f] = el.value; V.more = false; if (f === "team") { V.person = ""; people(box, D, V); } draw(box, D, V, admin); }; });
      wireRows(box);
      draw(box, D, V, admin);
    }).catch(function (e) { box.innerHTML = errorCard(e); });
  }
  function passes(t, V, admin) {
    if (V.type && t.reason !== V.type) return false;
    if (admin && V.team && teamOf(t) !== V.team) return false;
    if (admin && V.person && t.assignee !== V.person && (t.owners || []).indexOf(V.person) < 0) return false;
    return !V.q || [t.title, t.tager_id, t.merchant_name, t.product_id, t.product_name, t.acm, t.assignee].join(" ").toLowerCase().indexOf(V.q.toLowerCase()) >= 0;
  }
  function draw(box, D, V, admin) {
    var list = D.tasks.filter(function (t) { return passes(t, V, admin); }), g = box.querySelector(".tk-groups");
    g.innerHTML = GROUPS.map(function (x) { var n = list.filter(function (t) { return inGroup(t, x[0]); }).length; return '<button class="tw-chip' + (V.group === x[0] ? " on" : "") + '" aria-pressed="' + (V.group === x[0]) + '" data-g="' + x[0] + '">' + x[1] + (x[0] === "closed" ? " (30 days)" : "") + ' <b class="' + (x[0] === "late" && n ? "tk-late" : "") + '">' + n + "</b></button>"; }).join("");
    all(g, "[data-g]", function (b) { b.onclick = function () { V.group = b.getAttribute("data-g"); V.more = false; draw(box, D, V, admin); }; });
    var rows = list.filter(function (t) { return inGroup(t, V.group); }).sort(V.group === "closed" ? function (a, b) { return String(b.closed_at || "").localeCompare(String(a.closed_at || "")); } : sortTasks), shown = V.more ? rows : rows.slice(0, 50), out = box.querySelector(".tk-rows");
    out.innerHTML = rows.length ? tableHtml(shown, admin) + (rows.length > shown.length ? '<div class="tk-more"><button class="btn" data-more>Show all ' + num(rows.length) + "</button></div>" : "") : emptyHtml(V, D);
    var m = out.querySelector("[data-more]"); if (m) m.onclick = function () { V.more = true; draw(box, D, V, admin); };
    if (admin) wirePick(box, shown);
    wireRows(out);
  }
  function emptyHtml(V, D) {
    var txt = { todo: "No tasks to do", late: "Nothing is late", waiting: "Nothing is waiting", checking: "Nothing is being checked", closed: "Nothing closed in the last 30 days" }[V.group];
    return '<div class="tk-empty"><b>' + txt + "</b><span>" + (V.q || V.type || V.team || V.person ? "Clear the filters to see more." : "New tasks open when the numbers are checked, twice a day." + (D.asOf ? " Last check: " + when(D.asOf) + "." : "")) + "</span></div>";
  }
  function tableHtml(rows, admin) {
    var closed = rows.length && groupOf(rows[0]) === "closed";
    return '<table class="tw-table tk-table"><thead><tr>' + (admin ? '<th class="tk-c"><input type="checkbox" data-pickall aria-label="Select all"></th>' : "") + "<th>Task</th><th>" + (closed ? "What was done" : "What is wrong, and what to do") + '</th><th class="r">EGP a day</th>' + (admin ? "<th>Owner</th>" : "") + "<th>" + (closed ? "Closed" : "Deadline") + "</th><th>Status</th></tr></thead><tbody>" +
      rows.map(function (t) {
        var fin = groupOf(t) === "closed";
        return '<tr data-task="' + esc(t.id) + '" class="' + (isLate(t) ? "late" : "") + '" tabindex="0">' + (admin ? '<td class="tk-c"><input type="checkbox" data-pick="' + esc(t.id) + '" aria-label="Select this task"></td>' : "") +
          "<td><b>" + esc(t.reasonLabel || t.reason) + '</b><div class="tk-who" dir="auto">' + esc(whoText(t)) + "</div></td>" +
          "<td>" + (fin ? '<div dir="auto">' + esc((t.action ? t.action + ". " : "") + (t.outcome || "—")) + "</div>" : '<div dir="auto">' + esc(whyText(t)) + '</div><div class="tk-todo">' + esc(todoText(t)) + "</div>" + (t.cleared_at ? '<div class="tk-ok">The problem is gone. Close it with what you did.</div>' : "")) + "</td>" +
          '<td class="r">' + (t.impact ? num(t.impact) : "—") + "</td>" + (admin ? '<td class="' + (t.ownerless ? "tk-late" : "") + '">' + esc(ownerText(t)) + "</td>" : "") + "<td>" + deadline(t) + "</td><td>" + statusPill(t) + "</td></tr>";
      }).join("") + "</tbody></table>";
  }
  function wireRows(root) {
    all(root, "tr[data-task]", function (r) {
      var go = function () { openTask(r.getAttribute("data-task")); };
      r.onclick = function (e) { if (!e.target.closest(".tk-c")) go(); };
      r.onkeydown = function (e) { if (e.key === "Enter" && e.target === r) go(); };
    });
  }
  function people(box, D, V) {
    box.querySelector('[data-f="person"]').innerHTML = opt("", "Everyone", !V.person) + D.users.filter(function (u) { return !V.team || inTeam(u.role, V.team); }).map(function (u) { return opt(u.email, short(u.email), V.person === u.email); }).join("");
  }
  function userOptions(D, sel) {
    return opt("", "Whole team", !sel) + TEAMS.map(function (tm) { var us = D.users.filter(function (u) { return inTeam(u.role, tm); }); return us.length ? '<optgroup label="' + tm + '">' + us.map(function (u) { return opt(u.email, short(u.email), sel === u.email); }).join("") + "</optgroup>" : ""; }).join("");
  }
  function wireAdmin(box, D, V) {
    people(box, D, V);
    box.querySelector('[data-do="assign"]').innerHTML = userOptions(D);
    box.querySelector('[data-do="new"]').onclick = function () { newTask(V.team); };
    box.querySelector('[data-do="csv"]').onclick = exportCsv;
    var msg = box.querySelector(".tk-pick .tw-msg"), change = function (set, text) {
      var ids = Object.keys(picked); say(msg, "Saving…");
      api("loopAdminUpdate", { ids: ids, set: set }).then(function () { log(ids.length + " task(s): " + text); refresh(); }).catch(function (e) { say(msg, e.message, "err"); });
    };
    box.querySelector('[data-do="assignGo"]').onclick = function () { var to = box.querySelector('[data-do="assign"]').value; change({ assignee: to || null }, "given to " + (short(to) || "the whole team")); };
    box.querySelector('[data-do="dismiss"]').onclick = function () { if (confirm("Dismiss " + plural(Object.keys(picked).length, "task") + "? The same tasks stay quiet for a few days.")) change({ status: "cancelled", outcome: "Dismissed by an admin" }, "dismissed"); };
  }
  function wirePick(box, shown) {
    var bar = box.querySelector(".tk-pick"), a = box.querySelector("[data-pickall]"), count = function () { var n = Object.keys(picked).length; bar.hidden = !n; bar.querySelector("b").textContent = n + " selected"; };
    all(box, "[data-pick]", function (c) { var id = c.getAttribute("data-pick"); c.checked = !!picked[id]; c.onchange = function () { if (c.checked) picked[id] = 1; else delete picked[id]; count(); }; });
    if (a) a.onchange = function () { shown.forEach(function (t) { if (a.checked) picked[t.id] = 1; else delete picked[t.id]; }); all(box, "[data-pick]", function (c) { c.checked = a.checked; }); count(); };
    count();
  }
  function exportCsv() {
    fetch((typeof SYNC_CDN_URL !== "undefined" ? SYNC_CDN_URL : "") + "?action=loopExport", { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("Export failed (" + r.status + ")"); return r.blob(); })
      .then(function (b) { var a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "tasks.csv"; document.body.appendChild(a); a.click(); a.remove(); }).catch(function (e) { alert(e.message); });
  }

  // ================================================================ 4) one task: side panel
  function closePanel() { var d = $("tkPanel"); if (d) { d.classList.remove("open"); setTimeout(function () { d.remove(); }, 220); } document.removeEventListener("keydown", escClose); }
  function escClose(e) { if (e.key === "Escape") closePanel(); }
  function openTask(id) {
    var d = $("tkPanel");
    if (!d) {
      d = document.createElement("div"); d.id = "tkPanel"; d.className = "tw-drawer";
      d.innerHTML = '<div class="tw-dback"></div><aside class="tw-dpanel" role="dialog" aria-label="Task"><div class="tw-dhead"><div class="tk-head"><h3>Loading…</h3></div><button class="tw-x" aria-label="Close">✕</button></div><div class="tw-dbody"></div></aside>';
      document.body.appendChild(d); d.querySelector(".tw-dback").onclick = closePanel; d.querySelector(".tw-x").onclick = closePanel; document.addEventListener("keydown", escClose);
      requestAnimationFrame(function () { d.classList.add("open"); });
    }
    return api("loopTask", undefined, "&id=" + encodeURIComponent(id)).then(function (j) { drawTask(d, j); }).catch(function (e) { d.querySelector(".tw-dbody").innerHTML = '<div class="tw-msg err">' + esc(e.message) + "</div>"; });
  }
  function facts(t) {
    var ev = t.evidence || {}, L = ev.lock, P = ev.plan, m = ev.metrics || {}, f = [], add = function (k, v) { if (v != null && v !== "" && v !== "—") f.push([k, v]); };
    if (L) { add("Left in the lock", num(L.rem) + " of " + num(L.alloc)); add("Confirmed a day", dec(L.avg)); add("The lock lasts", L.cover == null ? null : dec(L.cover) + " days"); add("Lock ends", L.exp ? day(L.exp) : null); }
    if (P) {
      if (P.stock != null) { add("Stock", num(P.stock)); if (P.contr != null) add("Merchant’s share of the stock", dec(P.contr) + "% = " + num(P.share)); }
      add("Merchant CR", P.crM == null ? null : dec(P.crM) + "%"); add("Suggested increase", num(P.suggest)); add("Set the lock to", P.action == null ? null : num(P.action));
    }
    if (!L) { add("Stock", ev.stock == null ? null : num(ev.stock)); add("Stock lasts", ev.doh == null ? null : dec(ev.doh) + " days"); }
    add("Merchant asked for", ev.askedQty == null ? null : num(ev.askedQty));
    Object.keys(METRIC).forEach(function (k) { var x = m[k]; if (x && x.r != null && x.h != null) add(METRIC[k][0] + ", usual → now", dec(x.h) + " → " + dec(x.r) + METRIC[k][1]); });
    if (ev.share != null) add("Merchants down", ev.declinedMerchants + " of " + ev.merchants + " (" + dec(ev.share) + "% of the volume)");
    if (t.impact) add("At stake a day", "EGP " + num(t.impact));
    add("Stock arrives", t.eta ? day(t.eta) : null);
    if (t.score_after != null) add("Level when checked again", dec(t.score_after) + "%");
    if (t.recovered_gmv) add("Won back a day", "EGP " + num(t.recovered_gmv));
    return f.length ? '<div class="tk-facts">' + f.map(function (x) { return "<div><span>" + esc(x[0]) + "</span><b>" + esc(x[1]) + "</b></div>"; }).join("") + "</div>" : "";
  }
  function kidsHtml(t) {
    var k = t.children || []; if (!k.length || t.level === "match") return "";
    var sku = !!k[0].sku, nums = k.some(function (x) { return x.h != null; });
    return "<section><h4>" + (sku ? "Products" : "Merchants") + " (" + k.length + ')</h4><div class="tw-scroll tk-kids"><table class="tw-table"><thead><tr><th>' + (sku ? "Product" : "Merchant") + "</th>" + (sku ? "" : "<th>Account manager</th>") + (nums ? '<th class="r">Usual a day</th><th class="r">Now</th>' : "") + "</tr></thead><tbody>" +
      k.map(function (x) { return '<tr><td dir="auto">' + esc(x.name || x.sku || x.mid) + '<div class="tw-muted">' + esc(x.sku || x.mid) + "</div></td>" + (sku ? "" : "<td>" + esc(x.acm || "—") + "</td>") + (nums ? '<td class="r">' + dec(x.h) + '</td><td class="r' + (x.declined ? " tk-late" : "") + '">' + dec(x.r) + "</td>" : "") + "</tr>"; }).join("") + "</tbody></table></div></section>";
  }
  function drawTask(d, j) {
    var t = j.task, fin = DONE.indexOf(t.status) >= 0, live = !fin && t.status !== "done", linked = j.linked || [];
    var ids = [["SKU", t.product_id], ["Merchant ID", t.tager_id]].filter(function (x) { return x[1]; });
    d.querySelector(".tk-head").innerHTML = "<h3>" + esc(t.reasonLabel || t.reason) + '</h3><div dir="auto">' + esc(whoText(t)) + '</div><div class="tk-meta">' + statusPill(t) + "<span>" + deadline(t) + "</span>" + (t.acm ? "<span>ACM: " + esc(t.acm) + "</span>" : "") + ids.map(function (x) { return '<button class="tk-id" data-copy="' + esc(x[1]) + '" title="Copy">' + x[0] + " " + esc(x[1]) + "</button>"; }).join("") + "</div>";
    var links = (j.parent ? [["Comes from", j.parent]] : []).concat(j.blocker && !linked.some(function (k) { return k.id === j.blocker.id; }) ? [["Waiting for", j.blocker]] : []).concat(linked.map(function (k) { return [k.reason === "ACM_ASSIGN" ? "Sent to " + k.acm : "Led to", k]; }));
    var html = '<section class="tk-why"><p dir="auto">' + esc(whyText(t)) + "</p>" + (live ? '<p class="tk-todo">' + esc(todoText(t)) + "</p>" : "") + (t.cleared_at && live ? '<p class="tk-ok">The problem is gone since ' + day(t.cleared_at) + ". Close it with what you did.</p>" : "") + (fin ? '<p class="tk-ok" dir="auto">' + esc((t.action ? t.action + ". " : "") + (t.outcome || "Closed")) + "</p>" : "") + "</section>" +
      (links.length ? '<section class="tk-links">' + links.map(function (x) { return '<button data-open="' + esc(x[1].id) + '"><span>' + esc(x[0]) + "</span>" + esc(x[1].title) + " " + statusPill(x[1]) + "</button>"; }).join("") + "</section>" : "");
    if (j.canEdit && live) html += actHtml(t, j);
    if (j.canEdit && !live) html += '<section><button class="btn" data-op="reopen">Open it again</button> <span class="tw-msg" id="tkMsg"></span></section>';
    html += "<section><h4>The numbers</h4>" + (facts(t) || '<div class="tw-muted">No numbers for this task.</div>') + "</section>" + kidsHtml(t) +
      '<section><h4>History</h4><ol class="tk-hist">' + (j.events || []).map(function (e) { return '<li><b dir="auto">' + esc(e.text) + "</b><span>" + esc((["engine", "system", "chain"].indexOf(e.actor) >= 0 ? "Automatic" : short(e.actor)) + ", " + when(e.at)) + "</span></li>"; }).join("") + "</ol></section>";
    d.querySelector(".tw-dbody").innerHTML = html;
    wireTask(d, t);
  }
  function actHtml(t, j) {
    var stock = /^(STOCK_|BUNDLE_)/.test(t.reason), lock = /^LOCK_/.test(t.reason);
    return '<section class="tk-act"><h4>What did you do?</h4>' +
      ((t.actions || []).length ? '<div class="tk-chips">' + t.actions.map(function (a) { return '<button class="tw-chip' + (t.action === a ? " on" : "") + '" data-act="' + esc(a) + '">' + esc(a) + "</button>"; }).join("") + "</div>" : "") +
      (lock ? '<label class="tk-f">Pieces added to the lock<input type="number" min="0" id="tkQty" value="' + esc(t.qty) + '"></label>' : "") +
      (stock ? '<label class="tk-f">When does the stock arrive? Merchants and account managers see this date.<input type="date" id="tkEta" value="' + esc(t.eta) + '"></label>' : "") +
      (t.reason === "LOCK_REQUEST" ? '<label class="tk-f">Reply to the merchant. The merchant sees this.<textarea id="tkReply" rows="2">' + esc((t.evidence || {}).reply) + "</textarea></label>" : "") +
      '<label class="tk-f">Note. Only the team sees this.<textarea id="tkNote" rows="3" placeholder="What happened? You need this to close the task.">' + esc(t.outcome) + "</textarea></label>" +
      '<div class="tw-row"><button class="btn btn-primary" data-op="done">Close task</button>' + (t.status === "open" ? '<button class="btn" data-op="start">Start</button>' : "") + (t.status !== "waiting" ? '<button class="btn" data-op="wait">Waiting for someone</button>' : "") + '<button class="btn" data-op="comment">Add comment</button>' + (ME.isAdmin ? '<button class="btn" data-op="cancel">Dismiss</button>' : "") + '</div><div class="tw-msg" id="tkMsg"></div>' +
      (ME.isAdmin && DATA.team ? '<label class="tk-f">Give this task to<select id="tkGive">' + userOptions(DATA.team, t.assignee) + "</select></label>" : "") + "</section>" +
      (j.acms ? '<section class="tk-act"><h4>Send to an account manager</h4><div class="tw-muted tk-hint">They get their own task with their merchants only. This one waits here, and opens again when they finish.</div><div class="tk-acms">' +
        (j.acms.length ? j.acms.map(function (a) { return '<label class="tw-check"><input type="checkbox" data-acm="' + esc(a.acm) + '"> ' + esc(a.acm) + (a.merchants ? ' <span class="tw-muted">' + plural(a.merchants, "merchant") + " down</span>" : "") + "</label>"; }).join("") : '<div class="tw-muted">No account manager is set up in Users &amp; Roles.</div>') +
        '</div><label class="tk-f">What should they do?<textarea id="tkAsk" rows="2"></textarea></label><div class="tw-row"><button class="btn" data-pass>Send</button><span class="tw-msg" id="tkPassMsg"></span></div></section>' : "");
  }
  function wireTask(d, t) {
    var chosen = t.action || "", msg = function (x, k) { say($("tkMsg"), x, k); }, val = function (id) { var el = $(id); return el ? el.value : undefined; };
    var after = function () { openTask(t.id); refresh(); }, send = function (b) { b.id = t.id; return api("loopUpdate", b); };
    all(d, "[data-copy]", function (b) { b.onclick = function () { try { navigator.clipboard.writeText(b.getAttribute("data-copy")); b.classList.add("ok"); setTimeout(function () { b.classList.remove("ok"); }, 900); } catch (e) {} }; });
    all(d, "[data-open]", function (b) { b.onclick = function () { openTask(b.getAttribute("data-open")); }; });
    all(d, "[data-act]", function (b) { b.onclick = function () { chosen = b.getAttribute("data-act"); all(d, "[data-act]", function (x) { x.classList.toggle("on", x === b); }); }; });
    // the quantity and the stock date are saved together with whatever button is pressed
    var extras = function () {
      var p = Promise.resolve(), q = val("tkQty"), e = val("tkEta");
      if (q !== undefined && q !== "" && +q !== t.qty) p = p.then(function () { return send({ op: "qty", qty: q }); });
      if (e && e !== t.eta) p = p.then(function () { return send({ op: "eta", eta: e }); });
      return p;
    };
    all(d, "[data-op]", function (b) { b.onclick = function () {
      var op = b.getAttribute("data-op"), note = (val("tkNote") || "").trim(), x = { op: op, note: note };
      if (op === "done") { if (!note) { msg("Write what happened, then close it.", "err"); $("tkNote").focus(); return; } x = { op: op, action: chosen, outcome: note, reply: val("tkReply") }; }
      if (op === "comment" && !note) { msg("Write the comment first.", "err"); $("tkNote").focus(); return; }
      if (op === "cancel" && !confirm("Dismiss this task? The same task stays quiet for a few days.")) return;
      msg("Saving…");
      extras().then(function () { return chosen && chosen !== t.action && ["done", "cancel", "reopen"].indexOf(op) < 0 ? send({ op: "action", action: chosen }) : null; }).then(function () { return send(x); }).then(after).catch(function (e) { msg(e.message, "err"); });
    }; });
    if ($("tkGive")) $("tkGive").onchange = function () { var to = this.value; msg("Saving…"); api("loopAdminUpdate", { ids: [t.id], set: { assignee: to || null } }).then(function () { log("given to " + (short(to) || "the whole team"), t.title); after(); }).catch(function (e) { msg(e.message, "err"); }); };
    var p = d.querySelector("[data-pass]");
    if (p) p.onclick = function () {
      var acms = [], m = $("tkPassMsg"), ask = $("tkAsk").value.trim(); all(d, "[data-acm]", function (c) { if (c.checked) acms.push(c.getAttribute("data-acm")); });
      if (!acms.length) return say(m, "Pick at least one account manager.", "err");
      if (!ask) return say(m, "Write what they should do.", "err");
      p.disabled = true; say(m, "Sending…");
      api("loopPassToAcm", { id: t.id, acms: acms, note: ask }).then(function () { log("sent to " + acms.join(", "), t.title); after(); }).catch(function (e) { p.disabled = false; say(m, e.message, "err"); });
    };
  }

  // ================================================================ 5) new task (admin)
  var HOME = { "Commercial": "navTargetsCommercial", "Marketplace": "navAvailabilityLocking", "Supply Chain": "navDohPlanner", "Account Manager": "navMerchantPerf" };
  function newTask(team) {
    var D = DATA.team, m = document.createElement("div"); m.className = "tw-modal tk-modal"; team = team || TEAMS[0];
    m.innerHTML = '<div class="tw-mback"></div><div class="tw-mbox" role="dialog" aria-label="New task"><div class="tw-mhead"><h3>New task</h3><button class="tw-x" data-x aria-label="Close">✕</button></div><div class="tw-mbody"><label class="tk-f">What needs to be done?<input id="tnTitle"></label><label class="tk-f">Details<textarea id="tnNote" rows="3"></textarea></label>' +
      '<div class="tk-two"><label class="tk-f">Team<select id="tnTeam">' + TEAMS.map(function (x) { return opt(x, x, x === team); }).join("") + '</select></label><label class="tk-f">Person<select id="tnWho"></select></label><label class="tk-f">Merchant ID (optional)<input id="tnMid"></label><label class="tk-f">SKU (optional)<input id="tnSku"></label><label class="tk-f">Deadline in hours<input id="tnDue" type="number" min="1" value="48"></label><label class="tk-f">Priority<select id="tnPrio">' + opt("0", "Normal", true) + opt("2", "High") + opt("3", "Urgent") + "</select></label></div>" +
      '</div><div class="tw-mfoot"><span class="tw-msg" id="tnMsg"></span><button class="btn" data-x>Cancel</button><button class="btn btn-primary" id="tnGo">Create task</button></div></div>';
    document.body.appendChild(m);
    var close = function () { m.remove(); }, who = function () { $("tnWho").innerHTML = opt("", "Whole team", true) + D.users.filter(function (u) { return inTeam(u.role, $("tnTeam").value); }).map(function (u) { return opt(u.email, short(u.email)); }).join(""); };
    all(m, "[data-x], .tw-mback", function (x) { x.onclick = close; }); who(); $("tnTeam").onchange = who; $("tnTitle").focus();
    $("tnGo").onclick = function () {
      var title = $("tnTitle").value.trim(), b = this; if (!title) return say($("tnMsg"), "Write what needs to be done.", "err");
      b.disabled = true;
      api("loopCreate", { title: title, note: $("tnNote").value, section: HOME[$("tnTeam").value], assignee: $("tnWho").value, mid: $("tnMid").value.trim(), sku: $("tnSku").value.trim(), dueHours: +$("tnDue").value || 48, priority: +$("tnPrio").value })
        .then(function () { log("new task", title); close(); refresh(); }).catch(function (e) { b.disabled = false; say($("tnMsg"), e.message, "err"); });
    };
  }

  // ================================================================ 6) settings (admin)
  var CFG = null, DEF = null, LABELS = {}, part = "types", dirty = false;
  var PARTS = [["types", "Task types", "Which tasks open, who gets them and how fast"], ["limits", "Limits", "The numbers that decide when a task opens"], ["checks", "Checks", "When the numbers are checked, notifications and test mode"], ["skip", "Skip list", "Products and merchants that never get tasks"], ["portal", "Merchant portal", "Notifications the merchants see"], ["cpa", "RE-CPA", "The RE-CPA calculator"]];
  function read(o, p) { return p.split(".").reduce(function (a, k) { return a == null ? a : a[k]; }, o); }
  function get(p) { return read(CFG, p); }
  function put(p, v) { var k = p.split("."), last = k.pop(), o = k.reduce(function (a, x) { return a[x] = a[x] || {}; }, CFG); o[last] = v; }
  // when each task opens, in words, with the live numbers
  function opensWhen(k) {
    var S = CFG.scoring, G = CFG.diagnose, low = S.threshold + "% of its usual level";
    return ({
      LOCK_LOW: "What is left in the lock lasts " + G.lockCoverDays + " days or less (confirmed a day over the last " + G.lockAvgDays + " days).",
      LOCK_EXPIRING: "The lock ends within " + G.lockExpiryDays + " days and the merchant still sells.",
      LOCK_REQUEST: "The merchant asks for more pieces or more time in the portal.",
      LISTING_ISSUE: "Placed or CR is below " + low + ", and the product is disabled, expired or hidden on the website.",
      STOCK_OUT: "A product that sells " + G.minActiveDemand + " or more a day has no stock.",
      STOCK_LOW: "The stock covers less than " + G.dohLow + " days.",
      BUNDLE_SINGLE_SHORT: "One product inside a bundle covers less than " + G.dohLow + " days.",
      RELAUNCH: "The stock is back and covers " + G.dohRecovered + " days or more.",
      SKU_WIDE_DEMAND: "Placed is below " + low + " at " + G.skuWideMinMerchants + " or more merchants, who make " + G.skuWideShare + "% of the volume.",
      CR_DROP_SKU: "CR is below " + low + " at " + G.skuWideMinMerchants + " or more merchants, who make " + G.skuWideShare + "% of the volume.",
      DR_DROP_SKU: "DR is below " + low + " at " + G.skuWideMinMerchants + " or more merchants, who make " + G.skuWideShare + "% of the volume.",
      PRICE_CHANGE: "The price changed in the last " + G.priceLookbackDays + " days, and Placed or CR is below " + low + ".",
      CM3_DROP: "CM3 is below " + low + ".", NEGATIVE_CM3: "CM3 is below zero.",
      PARTIAL_WATCH: "Only some merchants are down. It is there to watch, with no deadline.",
      PPM_LOW: "PPM per piece is below " + G.ppmFixPct + "% of the category target.",
      CATEGORY_DROP: "The whole category is below " + low + ".",
      MERCHANT_DROP: "The merchant as a whole is below " + low + ".",
      MATCH_DROP: "One merchant is below " + low + " on one product (Placed, CR or DR).",
      ACM_DROP: "All the merchants of one account manager together are below " + low + ".",
      ACM_ASSIGN: "Commercial or an admin sends a task to an account manager.", MANUAL: "An admin creates it."
    })[k] || "";
  }
  function settings(box) {
    var ready = CFG ? Promise.resolve() : api("loopConfig").then(function (j) { CFG = j.config; DEF = j.defaults; LABELS = j.reasons || {}; SECTEAM = j.sectionTeam || {}; dirty = false; });
    if (!CFG) box.innerHTML = '<div class="tw-card tw-muted">Loading the settings…</div>';
    ready.then(function () {
      if (tab !== "settings") return;
      var P = PARTS.filter(function (x) { return x[0] === part; })[0];
      box.innerHTML = '<div class="tk-set"><nav class="tk-side" aria-label="Settings">' + PARTS.map(function (x) { return '<button class="' + (x[0] === part ? "on" : "") + '" data-part="' + x[0] + '">' + x[1] + "</button>"; }).join("") + '</nav><div class="tk-main"><div class="tw-card"><h3>' + P[1] + '</h3><div class="tw-muted tk-sub">' + P[2] + '</div><div id="tkSet"></div></div><div class="tk-save"' + (dirty ? "" : " hidden") + '><b>You have changes that are not saved</b><span class="tk-grow"></span><span class="tw-msg" id="tkSaveMsg"></span><button class="btn" id="tkUndo">Undo</button><button class="btn btn-primary" id="tkSave">Save</button></div></div></div>';
      ({ types: setTypes, limits: setLimits, checks: setChecks, skip: setSkip, portal: setPortal, cpa: setCpa })[part]($("tkSet"));
      all(box, "[data-part]", function (b) { b.onclick = function () { part = b.getAttribute("data-part"); settings(box); }; });
      $("tkSet").addEventListener("change", function (e) {
        var el = e.target, p = el.getAttribute("data-p"), k = el.getAttribute("data-t"); if (!p) return;
        var v = k === "b" ? el.checked : k === "n" ? (el.value === "" ? read(DEF, p) : +el.value) : el.value;
        if (k === "list") { v = el.value.split(",").map(function (x) { return x.trim().toLowerCase(); }).filter(Boolean); if (p === "engine.runHours") v = v.map(Number); }
        put(p, v); changed();
      });
      $("tkUndo").onclick = function () { CFG = null; dirty = false; settings(box); };
      $("tkSave").onclick = function () {
        say($("tkSaveMsg"), "Saving…"); ["skus", "merchants"].forEach(function (k) { CFG.exclusions[k] = CFG.exclusions[k].filter(function (x) { return x.id; }); });
        api("loopConfigPut", { config: CFG }).then(function (j) { CFG = j.config; dirty = false; log("settings saved", P[1]); DATA.team = null; settings(box); }).catch(function (e) { say($("tkSaveMsg"), e.message, "err"); });
      };
    }).catch(function (e) { box.innerHTML = errorCard(e); });
  }
  function changed() { dirty = true; var b = document.querySelector(".tk-save"); if (b) b.hidden = false; }
  function sw(p, label) { return '<label class="tw-sw"><input type="checkbox" data-p="' + p + '" data-t="b" aria-label="' + esc(label) + '"' + (get(p) ? " checked" : "") + "><span></span></label>"; }
  function row(label, ctl, help) { return '<div class="tk-row"><div><b>' + esc(label) + "</b>" + (help ? "<span>" + esc(help) + "</span>" : "") + '</div><div class="tk-ctl">' + ctl + "</div></div>"; }
  function numIn(p, label) { return '<input type="number" step="any" data-p="' + p + '" data-t="n" value="' + esc(get(p)) + '" aria-label="' + esc(label) + '">'; }
  function rb(p, label, help) { return row(label, sw(p, label), help); }
  function rn(p, label, unit, help) { return row(label, numIn(p, label) + "<span>" + esc(unit) + "</span>", help); }
  function rl(p, label, help) { return row(label, '<input class="tk-txt" data-p="' + p + '" data-t="list" value="' + esc((get(p) || []).join(", ")) + '" aria-label="' + esc(label) + '">', help); }
  function rw(p, label) { return row(label, '<div class="tk-win">' + numIn(p + ".r.0", label + " from") + "–" + numIn(p + ".r.1", label + " to") + "<span>against</span>" + numIn(p + ".h.0", label + " usual from") + "–" + numIn(p + ".h.1", label + " usual to") + "</div>"); }
  function block(title, rows) { return '<div class="tk-block"><h4>' + esc(title) + "</h4>" + rows.join("") + "</div>"; }

  function setTypes(el) {
    var R = CFG.routing, home = function (k) { return SECTEAM[R[k].section] || "Any team"; }, of = function (k) { return R[k].team || home(k); };
    el.innerHTML = TEAMS.concat(["Any team"]).map(function (tm) {
      var ks = Object.keys(R).filter(function (k) { return of(k) === tm; }).sort(function (a, b) { return (R[b].enabled !== false) - (R[a].enabled !== false); }); if (!ks.length) return "";
      var on = ks.filter(function (k) { return R[k].enabled !== false; }).length;
      return '<div class="tk-block"><h4>' + tm + ' <span class="tw-muted">' + on + " of " + ks.length + ' on</span></h4><div class="tw-scroll"><table class="tw-table tk-types"><thead><tr><th>On</th><th>Task</th><th>Opens when</th><th>Goes to</th><th>Deadline</th></tr></thead><tbody>' + ks.map(function (k) {
        var fixed = k === "MANUAL" || k === "ACM_ASSIGN", name = (LABELS[k] || {}).label || k;
        var to = k === "MANUAL" ? "Whoever you pick" : R[k].byAcm ? "The merchant’s account manager" : '<select data-p="routing.' + k + '.team" data-t="s" aria-label="Team">' + opt("", home(k), !R[k].team) + TEAMS.filter(function (x) { return x !== home(k); }).map(function (x) { return opt(x, x, R[k].team === x); }).join("") + "</select>";
        return '<tr class="' + (R[k].enabled === false ? "off" : "") + '"><td>' + (fixed ? '<span class="tw-muted">Always</span>' : sw("routing." + k + ".enabled", name)) + "</td><td><b>" + esc(name) + "</b></td><td>" + esc(opensWhen(k)) + "</td><td>" + to + '</td><td><div class="tk-ctl">' + numIn("routing." + k + ".sla", "Deadline in hours") + "<span>hours</span></div></td></tr>";
      }).join("") + "</tbody></table></div></div>";
    }).join("");
  }
  function setLimits(el) {
    var d = "diagnose.", t = "tasks.", s = "scoring.";
    el.innerHTML = block("Fewer, more important tasks", [rn(t + "minImpact", "No task below", "EGP a day at stake", "Merchant requests and tasks you create are not affected."), rn(t + "maxNewPerRun", "New tasks per check, at most", "tasks", "The biggest money first. The rest wait for the next check."), rn(t + "confirmDays", "A drop must show for", "days in a row")]) +
      block("Locks", [rn(d + "lockCoverDays", "Running out when it lasts", "days or less"), rn(d + "lockAvgDays", "Confirmed a day is the average of", "days"), rn(d + "lockExpiryDays", "Expiring when it ends within", "days"), rb(d + "lockNeedsUse", "Skip locks nobody has used yet"), rb(d + "lockWaitsForStock", "Wait when there is no free stock", "The task opens by itself when the stock arrives."), rn(d + "lockMinFree", "Free stock needed to open the task", "placed pcs"), rb(d + "proactiveLock", "Open before any drop in orders")]) +
      block("Drops in Placed, CR, DR and CM3", [rn(s + "threshold", "It counts as down below", "% of usual"), rn(s + "minVolume", "Only when it usually sells at least", "placed a day"), rn(s + "minHistoryDays", "Only when it sold on at least", "days"), rn(d + "skuWideShare", "A whole-product drop covers at least", "% of the volume"), rn(d + "skuWideMinMerchants", "and at least", "merchants"), rn(d + "merchantDropMinSkus", "A merchant drop needs at least", "products"), rn(d + "categoryMinMerchants", "A category drop needs at least", "merchants"), rn(d + "acmMinMerchants", "An account manager drop needs at least", "merchants"), rn(d + "priceLookbackDays", "A price change counts for", "days"), rb(d + "partialWatch", "Keep partial drops to watch")]) +
      block("Days compared (day 1 is yesterday)", [rw(s + "windows.demand", "Placed"), rw(s + "windows.cr", "CR"), rw(s + "windows.dr", "DR"), rw(s + "windows.cm3", "CM3")]) +
      block("Measures in use", [rb(s + "metrics.demand", "Placed"), rb(s + "metrics.cr", "CR"), rb(s + "metrics.dr", "DR"), rb(s + "metrics.cm3", "CM3")]) +
      block("Stock", [rn(d + "dohLow", "Short when it covers less than", "days"), rn(d + "dohWindowDays", "Confirmed a day is the average of", "days"), rn(d + "dohRecovered", "Back when it covers", "days or more"), rn(d + "minActiveDemand", "Only products that sell at least", "a day"), rb(d + "proactiveStock", "Open before any drop in orders")]) +
      block("PPM", [rn(d + "ppmFixPct", "Low when below", "% of the category target"), rn(d + "ppmMinDelivered", "Only with at least", "delivered pcs in 7 days")]) +
      block("After a task is closed", [rn(t + "followUpDays", "Check the problem again after", "days", "Lock tasks, merchant requests and tasks you create close at once."), rn(t + "recoverScore", "It is solved when back to", "% of usual"), rn(t + "escalateLevel2", "Tell the managers after", "× the deadline"), rn(t + "dismissDays", "A dismissed task stays quiet for", "days"), rb(t + "autoClearUntouched", "Close untouched tasks when the problem is gone"), rb(t + "chainRelaunch", "When stock is back, tell the account managers", "Works only when the task type for returned stock is on.")]);
  }
  function setChecks(el) {
    el.innerHTML = '<div id="tkRun" class="tw-muted">Loading the last check…</div>' +
      block("Schedule", [rb("engine.enabled", "Check the numbers automatically", "Off stops new tasks and merchant notifications."), rl("engine.runHours", "Check at these hours (Cairo)", "For example: 10, 15"), rn("engine.staleDataDays", "Warn when the data is behind by", "days"), rn("scoring.rowCapAlert", "Warn when the data has exactly", "rows", "A round total can mean the data was cut.")]) +
      block("Notifications to the team", [rb("tasks.notifyNewTasks", "Tell people about new tasks"), rb("tasks.notifyEscalations", "Tell people about late tasks")]) +
      block("Test mode", [rb("testMode.on", "Send everything to the test people only", "Teams and merchants get nothing while this is on."), rl("testMode.recipients", "Test people", "Emails, with a comma between them")]);
    api("loopRunInfo").then(function (j) {
      var L = j.last || {}, st = L.stats || {}, box = $("tkRun"); if (!box) return;
      var own = num((L.cleared || 0) + (L.resolved || 0));
      box.className = "tk-run";
      box.innerHTML = '<div class="tw-row"><div><b>' + (j.running ? "Checking now…" : L.at ? "Last check: " + when(L.at) + (L.ok === false ? " (failed)" : "") : "Not checked yet") + "</b>" + (L.at && L.ok !== false ? '<div class="tw-muted">Opened ' + plural(L.created || 0, "task") + ", and " + own + " closed by themselves. Read " + plural(st.skus, "product") + ", " + plural(st.merchants, "merchant") + " and " + plural(st.locks, "lock") + "." + (st.gated && st.gated.small ? " Skipped " + plural(st.gated.small, "small problem") + "." : "") + (st.locksWaitingStock ? " " + plural(st.locksWaitingStock, "lock") + " waiting for stock." : "") + "</div>" : "") + '</div><span class="tk-grow"></span><button class="btn" id="tkRunNow">Check now</button></div><div class="tw-msg" id="tkRunMsg"></div>' +
        (L.error ? '<div class="tw-msg err">' + esc(L.error) + "</div>" : "") + (L.warnings || []).map(function (w) { return '<div class="tk-note">' + esc(w) + "</div>"; }).join("") +
        ((j.runs || []).length ? '<details><summary>Earlier checks</summary><table class="tw-table"><thead><tr><th>When</th><th>Started by</th><th class="r">Opened</th><th class="r">Closed by themselves</th><th>Result</th></tr></thead><tbody>' + j.runs.map(function (r) { return "<tr><td>" + when(r.at) + "</td><td>" + (r.why === "manual" ? esc(short(r.by)) : "Automatic") + '</td><td class="r">' + num(r.created) + '</td><td class="r">' + num((r.cleared || 0) + (r.resolved || 0)) + "</td><td>" + (r.ok ? "OK" : '<span class="tk-late">' + esc(r.error || "Failed") + "</span>") + "</td></tr>"; }).join("") + "</tbody></table></details>" : "");
      $("tkRunNow").onclick = function () { var b = this; b.disabled = true; say($("tkRunMsg"), "Checking. This can take a minute…"); api("loopRun", {}, "", 180000).then(function (r) { log("check started by hand", (r.run.created || 0) + " new"); DATA.mine = DATA.team = null; setChecks(el); }).catch(function (e) { b.disabled = false; say($("tkRunMsg"), e.message, "err"); }); };
    }).catch(function (e) { if ($("tkRun")) $("tkRun").innerHTML = '<div class="tw-msg err">' + esc(e.message) + "</div>"; });
  }
  function setSkip(el) {
    var one = function (kind, title, id) {
      var L = CFG.exclusions[kind] || [];
      return '<div class="tk-block"><h4>' + title + "</h4>" + (L.length ? '<table class="tw-table"><thead><tr><th>' + id + "</th><th>Until (empty = always)</th><th>Why</th><th></th></tr></thead><tbody>" + L.map(function (x, i) { var f = function (k, ty) { return '<td><input type="' + ty + '" data-skip="' + kind + "|" + i + "|" + k + '" value="' + esc(x[k]) + '" aria-label="' + k + '"></td>'; }; return "<tr>" + f("id", "text") + f("until", "date") + f("note", "text") + '<td><button class="btn small" data-rm="' + kind + "|" + i + '">Remove</button></td></tr>'; }).join("") + "</tbody></table>" : '<div class="tw-muted">The list is empty.</div>') + '<button class="btn small tk-add" data-add="' + kind + '">Add</button></div>';
    };
    var again = function () { changed(); setSkip(el); };
    el.innerHTML = one("skus", "Products", "SKU") + one("merchants", "Merchants", "Merchant ID");
    all(el, "[data-skip]", function (i) { i.onchange = function () { var k = i.getAttribute("data-skip").split("|"); CFG.exclusions[k[0]][+k[1]][k[2]] = i.value.trim(); changed(); }; });
    all(el, "[data-add]", function (b) { b.onclick = function () { CFG.exclusions[b.getAttribute("data-add")].push({ id: "", until: "", note: "" }); again(); }; });
    all(el, "[data-rm]", function (b) { b.onclick = function () { var k = b.getAttribute("data-rm").split("|"); CFG.exclusions[k[0]].splice(+k[1], 1); again(); }; });
  }
  function setPortal(el) {
    var m = "merchant.", r = "merchant.rules.";
    el.innerHTML = block("General", [rb(m + "enabled", "Merchants get notifications"), rb(m + "lockRequests", "Merchants can ask for a lock update", "Each request opens a task."), rn(m + "lockSuggestDays", "Suggested lock lasts", "days"), rn(m + "minVolume", "Only products with at least", "placed a day"), rn(m + "maxNewPerDay", "New notifications per merchant, at most", "a day"), rn(m + "cooldownDays", "Same notification again after", "days"), rn(m + "muteDays", "“Not interested” hides a product for", "days"), rw(m + "window", "Days compared for drops")]) +
      block("Drops", [rb(r + "N1.on", "Orders dropped on a product"), rn(r + "N1.critical", "Shown as critical below", "% of usual"), rb(r + "N2.on", "CR dropped on a product"), rn(r + "N2.critical", "Shown as critical below", "% of usual"), rb(r + "N8.on", "Back to normal"), rn(r + "N8.score", "Back to normal at", "% of usual")]) +
      block("Stock", [rb(r + "N3.on", "Stock is running out"), rn(r + "N3.days", "When it covers less than", "days"), rn(r + "N3.critical", "Shown as critical below", "days"), rb(r + "N4.on", "Out of stock"), rb(r + "N7.on", "Back in stock"), rn(r + "N7.doh", "When it covers", "days or more")]) +
      block("Locks", [rb(r + "N5.on", "The lock is running low"), rn(r + "N5.coverDays", "When it lasts", "days or less"), rn(r + "N5.critical", "Shown as critical at", "days or less"), rb(r + "N6.on", "The lock is ending"), rn(r + "N6.days", "When it ends within", "days")]) +
      block("Other products to sell", [rb(m + "alternatives.on", "Suggest other products", "Same category, enough stock, not locked."), rn(m + "alternatives.minDoh", "Their stock covers at least", "days"), rn(m + "alternatives.max", "How many", "products")]) +
      '<div class="tk-block"><h4>See what a merchant gets</h4><div class="tw-row"><input class="tk-txt" id="tkPv" placeholder="Merchant ID" aria-label="Merchant ID"><button class="btn" id="tkPvGo">Show</button></div><div id="tkPvOut"></div></div>';
    $("tkPvGo").onclick = function () {
      var id = $("tkPv").value.trim(), out = $("tkPvOut"); if (!id) return; out.innerHTML = '<div class="tw-muted">Loading…</div>';
      api("loopMerchantPreview", undefined, "&mid=" + encodeURIComponent(id)).then(function (j) {
        out.innerHTML = (j.signals || []).length ? '<table class="tw-table"><tbody>' + j.signals.map(function (x) {
          var d = x.data || {}, n = (j.skus[x.sku] || {}).n || x.sku, txt = { N1: "Orders went from " + dec(d.usual) + " to " + dec(d.recent) + " a day", N2: "CR went from " + dec(d.usual) + "% to " + dec(d.recent) + "%", N3: "Stock covers " + dec(d.doh) + " days", N4: "Out of stock", N5: num(d.rem) + " pcs left in the lock, " + dec(d.cover) + " days", N6: "The lock ends on " + day(d.exp) }[x.rule] || x.rule;
          return '<tr><td dir="auto"><b>' + esc(n) + "</b></td><td>" + esc(txt) + "</td><td>" + (x.sev === "critical" ? '<span class="tw-pill bad">Critical</span>' : '<span class="tw-pill warn">Warning</span>') + "</td></tr>";
        }).join("") + "</tbody></table>" : '<div class="tw-muted">Nothing for this merchant right now.</div>';
      }).catch(function (e) { out.innerHTML = '<div class="tw-msg err">' + esc(e.message) + "</div>"; });
    };
  }
  function setCpa(el) {
    el.innerHTML = block("The calculation", [rn("cpa.shipping", "Shipping the customer pays", "EGP"), rn("cpa.safetyPct", "Safety margin", "%")]) + block("CR and DR", [rn("cpa.rateDays", "Merchant’s own rates over the last", "days"), rn("cpa.minOwnPieces", "Use the merchant’s own rates from", "placed pcs"), rb("cpa.showProductAverages", "Merchants see the product averages")]) + block("Portal", [rb("cpa.portal", "Show RE-CPA in the merchant portal")]);
  }

  // ================================================================ 7) start
  function refresh() { if (HOST && tab !== "settings" && $("tkBody")) renderList($("tkBody"), tab); }
  function render(host) {
    HOST = host;
    if (!ME) {
      host.innerHTML = '<div class="tw-page tk-page"><div class="tw-card tw-muted">Loading…</div></div>';
      api("loopMe").then(function (j) { ME = { isAdmin: !!j.me.isAdmin }; render(host); }).catch(function (e) { host.innerHTML = '<div class="tw-page tk-page">' + errorCard(e) + "</div>"; });
      return;
    }
    var admin = ME.isAdmin && C.isEffAdmin(), T = [["mine", "My tasks"]].concat(admin ? [["team", "Team tasks"], ["settings", "Settings"]] : []);
    if (!T.some(function (x) { return x[0] === tab; })) tab = admin ? "team" : "mine";
    host.innerHTML = '<div class="tw-page tk-page">' + (T.length > 1 ? '<div class="tk-tabs" role="tablist">' + T.map(function (x) { return '<button role="tab" aria-selected="' + (x[0] === tab) + '" data-tab="' + x[0] + '">' + x[1] + "</button>"; }).join("") + "</div>" : "") + '<div id="tkBody"></div></div>';
    all(host, "[data-tab]", function (b) { b.onclick = function () {
      var to = b.getAttribute("data-tab");
      if (dirty && to !== "settings") { if (!confirm("Leave without saving your changes?")) return; CFG = null; dirty = false; }
      tab = to; render(host);
    }; });
    if (tab === "settings") settings($("tkBody")); else renderList($("tkBody"), tab);
  }
  function boot() {
    C = window.TowerCore; if (!C || !C.registerView || !$("towerSubmenu")) { setTimeout(boot, 300); return; }
    C.registerView("tasks", { sectionId: "viewTasks", navId: "navTasks", label: "Tasks", sub: "What needs to be done, who has it and by when", open: true, render: render });
    try { C.applyNav && C.applyNav(); } catch (e) {}
    // notifications sent before v1.18.58 open the old pages
    var orig = window.switchView, OLD = { loopTasks: 1, loopTeams: 1, loopControl: 1 };
    if (orig && !orig.__tk) { var w = function (name) { return orig.call(this, OLD[name] ? "tasks" : name); }; w.__tk = true; window.switchView = w; }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 200); }); else setTimeout(boot, 200);
})();
