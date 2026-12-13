/* Portal targets (v1.18.26) — Merchant Targets → "Portal targets".
   The merchant's ACM changes the monthly Target Placed / Target GMV that THE MERCHANT sees in the merchant portal,
   for the current month only. Portal only: this dashboard keeps the uploaded targets everywhere.
   Server: cloudflare-worker/portaltargets.js (ptList, ptSave). An ACM sees and changes only their own merchants. */
(function () {
  "use strict";
  var S = { rows: null, month: "", me: null, q: "", only: false, busy: false, err: "" };
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function int(v) { return v == null || !isFinite(v) ? "—" : Math.round(+v).toLocaleString("en-US"); }
  function core() { return window.TowerCore; }
  function api(action, body) {
    var C = core(); if (!C || !C.wfetch) return Promise.reject(new Error("Not ready — reload the page."));
    return C.wfetch(action, body === undefined ? { timeout: 30000 } : { timeout: 30000, body: JSON.stringify(body) }, "").then(function (j) {
      if (j && j.success === false) throw new Error(j.message || "Failed"); return j;
    });
  }
  function load() {
    S.busy = true; S.err = ""; render();
    return api("ptList").then(function (j) { S.rows = j.rows || []; S.month = j.month; S.me = j.me; S.uploaded = j.uploaded; })
      .catch(function (e) { S.err = e.message; }).finally(function () { S.busy = false; render(); });
  }
  function open() {
    var el = $("ptModal");
    if (!el) {
      el = document.createElement("div"); el.id = "ptModal";
      el.style.cssText = "position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.55);display:flex;align-items:flex-start;justify-content:center;padding:40px 16px;overflow:auto";
      el.addEventListener("click", function (e) { if (e.target === el) close(); });
      document.body.appendChild(el);
    }
    el.style.display = "flex"; render(); load();
  }
  function close() { var el = $("ptModal"); if (el) el.style.display = "none"; }
  function list() {
    var q = S.q.trim().toLowerCase();
    return (S.rows || []).filter(function (r) {
      if (S.only && !r.ov) return false;
      return !q || String(r.id).indexOf(q) >= 0 || String(r.name || "").toLowerCase().indexOf(q) >= 0 || String(r.acm || "").toLowerCase().indexOf(q) >= 0;
    });
  }
  function render() {
    var el = $("ptModal"); if (!el || el.style.display === "none") return;
    var rows = list(), shown = rows.slice(0, 300);
    var h = '<div class="tw-card" style="width:100%;max-width:1100px;margin:auto">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px"><div><h3 style="margin:0 0 4px">Portal targets' + (S.month ? " — " + esc(S.month) : "") + '</h3>' +
      '<div class="tw-muted">Change the Target Placed / Target GMV your merchant sees in the <b>merchant portal</b> this month. ' +
      'Only the merchant sees it — this dashboard keeps the uploaded target. Next month the merchant sees the uploaded target again.</div></div>' +
      '<button class="btn" id="ptClose">Close</button></div>' +
      '<div class="tw-toolbar" style="margin:12px 0;display:flex;gap:10px;flex-wrap:wrap;align-items:center"><input id="ptQ" type="search" placeholder="Search merchant, ID or ACM…" value="' + esc(S.q) + '" style="flex:1;min-width:220px;min-height:36px;padding:0 10px">' +
      '<label style="display:inline-flex;gap:6px;align-items:center;cursor:pointer"><input type="checkbox" id="ptOnly"' + (S.only ? " checked" : "") + '> Changed only</label>' +
      '<button class="btn" id="ptReload">Refresh</button></div>';
    if (S.busy && !S.rows) h += '<div class="tw-muted">Loading…</div>';
    else if (S.err) h += '<div class="tw-msg err">' + esc(S.err) + '</div>';
    else {
      if (S.uploaded === false) h += '<div class="tw-msg">No Merchant Targets were uploaded for ' + esc(S.month) + ' yet — you can still set a portal target.</div>';
      h += '<div class="table-responsive"><table class="data-table"><thead><tr><th>Merchant</th>' + (S.me && S.me.isAdmin ? "<th>ACM</th>" : "") +
        '<th class="num">Uploaded Placed</th><th class="num">Uploaded GMV</th><th class="num">Portal Placed</th><th class="num">Portal GMV</th><th>Note (optional)</th><th></th></tr></thead><tbody>';
      shown.forEach(function (r) {
        var o = r.ov || {};
        h += '<tr data-id="' + esc(r.id) + '"><td><b>' + esc(r.name || "—") + '</b><div class="tw-muted" style="font-size:11px">' + esc(r.id) + (r.ov ? ' · changed by ' + esc(String(o.by || "").split("@")[0]) : "") + '</div></td>' +
          (S.me && S.me.isAdmin ? '<td>' + esc(r.acm || "—") + '</td>' : "") +
          '<td class="num">' + int(r.placed) + '</td><td class="num">' + int(r.gmv) + '</td>' +
          '<td class="num"><input type="number" min="0" step="1" class="ptP" value="' + (r.ov ? esc(o.placed) : "") + '" placeholder="' + (r.placed != null ? esc(Math.round(r.placed)) : "") + '" style="width:110px;text-align:right"></td>' +
          '<td class="num"><input type="number" min="0" step="1" class="ptG" value="' + (r.ov ? esc(o.gmv) : "") + '" placeholder="' + (r.gmv != null ? esc(Math.round(r.gmv)) : "") + '" style="width:130px;text-align:right"></td>' +
          '<td><input type="text" class="ptN" maxlength="300" value="' + esc(o.note || "") + '" style="width:100%;min-width:140px"></td>' +
          '<td style="white-space:nowrap"><button class="btn small btn-primary ptSave">Save</button>' + (r.ov ? ' <button class="btn small ptClear" title="Back to the uploaded target">Reset</button>' : "") + '<div class="tw-msg ptMsg" style="font-size:11px"></div></td></tr>';
      });
      h += '</tbody></table></div>';
      if (!rows.length) h += '<div class="tw-muted" style="margin-top:8px">No merchants.</div>';
      if (rows.length > shown.length) h += '<div class="tw-muted" style="margin-top:8px">Showing 300 of ' + rows.length + ' — search to find the others.</div>';
      h += '<div class="tw-toolbar" style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="tw-muted">Not in the list?</span><input id="ptNewId" placeholder="Merchant ID" style="width:140px;min-height:34px;padding:0 8px"><button class="btn" id="ptAdd">Add</button><span class="tw-msg" id="ptAddMsg"></span></div>';
    }
    h += '</div>';
    el.innerHTML = h;
    $("ptClose").onclick = close;
    $("ptReload").onclick = load;
    $("ptOnly").onchange = function () { S.only = this.checked; render(); };
    var qi = $("ptQ"); qi.oninput = function () { S.q = qi.value; var pos = qi.selectionStart; render(); var n = $("ptQ"); n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) {} };
    el.querySelectorAll("tr[data-id]").forEach(function (tr) {
      var id = tr.getAttribute("data-id"), msg = tr.querySelector(".ptMsg");
      var go = function (body) {
        msg.className = "tw-msg ptMsg"; msg.textContent = "Saving…";
        api("ptSave", body).then(function (j) {
          var r = (S.rows || []).filter(function (x) { return String(x.id) === id; })[0]; if (r) r.ov = j.ov;
          render();
        }).catch(function (e) { msg.className = "tw-msg err ptMsg"; msg.textContent = e.message; });
      };
      tr.querySelector(".ptSave").onclick = function () {
        var p = tr.querySelector(".ptP").value, g = tr.querySelector(".ptG").value;
        if (p === "" || g === "") { msg.className = "tw-msg err ptMsg"; msg.textContent = "Enter both targets."; return; }
        go({ mid: id, placed: +p, gmv: +g, note: tr.querySelector(".ptN").value });
      };
      var c = tr.querySelector(".ptClear"); if (c) c.onclick = function () { go({ mid: id, clear: true }); };
    });
    var add = $("ptAdd"); if (add) add.onclick = function () {
      var id = ($("ptNewId").value || "").trim(), m = $("ptAddMsg");
      if (!/^\d+$/.test(id)) { m.className = "tw-msg err"; m.textContent = "Enter a Merchant ID."; return; }
      if ((S.rows || []).some(function (x) { return String(x.id) === id; })) { S.q = id; render(); return; }
      S.rows = (S.rows || []).concat([{ id: id, name: "", acm: "", placed: null, gmv: null, ov: null }]); S.q = id; render();
    };
  }
  // the button next to the search box of Merchant Targets
  function mount() {
    var host = document.querySelector("#viewMerchantTargets .table-controls");
    if (!host || $("ptOpenBtn")) return;
    var b = document.createElement("button"); b.type = "button"; b.className = "btn"; b.id = "ptOpenBtn"; b.textContent = "Portal targets";
    b.title = "Change the target your merchant sees in the merchant portal (this month, portal only)";
    b.onclick = open; host.appendChild(b);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
  window.TaagerPortalTargets = { open: open };
})();
