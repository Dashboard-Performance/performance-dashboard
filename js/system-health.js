/* System Health (v1.18.44) — Control → System Health (Admin / Country Manager).
   One screen with every background job: when it last ran, did it work, and what is wrong.
   Source: the Worker's systemHealth action (cloudflare-worker/health.js), which only READS each job's own status record.
   The Worker also checks every 15 min and sends ONE alert (bell icon) to Admin / Country Manager when a job turns red. */
(function () {
  "use strict";
  var VIEW = "systemHealth", SECTION = "viewSystemHealth", NAV = "navSystemHealth";
  var S = { host: null, data: null, err: "", loading: false, timer: null };
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function ago(m) { if (m == null) return "—"; if (m < 1) return "just now"; if (m < 60) return m + " min ago"; if (m < 48 * 60) return Math.round(m / 60) + " h ago"; return Math.round(m / 1440) + " days ago"; }
  var COL = { ok: "#10b981", warn: "#f59e0b", bad: "#ef4444", info: "#64748b" }, LBL = { ok: "OK", warn: "Check", bad: "Stopped", info: "Info" };
  function css() {
    if ($("shCss")) return; var st = document.createElement("style"); st.id = "shCss";
    st.textContent = ".sh-wrap{display:flex;flex-direction:column;gap:14px}.sh-sum{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}" +
      ".sh-k{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:14px;padding:12px 14px}.sh-k .l{font-size:11px;color:var(--text-dim);font-weight:600}.sh-k .v{font-size:24px;font-weight:700;color:var(--c)}" +
      ".sh-g{background:var(--gl-card,var(--panel));border:1px solid var(--line);border-radius:16px;padding:6px 14px 10px}.sh-g h3{font-size:13px;margin:10px 0 6px}" +
      ".sh-r{display:grid;grid-template-columns:110px 1fr 130px;gap:12px;align-items:start;padding:9px 0;border-top:1px solid var(--line);font-size:12px}.sh-r:first-of-type{border-top:0}" +
      ".sh-b{display:inline-flex;align-items:center;gap:6px;font-weight:700;color:var(--c)}.sh-b i{width:9px;height:9px;border-radius:50%;background:var(--c);box-shadow:0 0 0 3px color-mix(in srgb,var(--c) 25%,transparent)}" +
      ".sh-n{font-weight:600}.sh-d{color:var(--text-dim);margin-top:2px}.sh-a{color:var(--text-dim);text-align:right}.sh-bar{display:flex;gap:8px;align-items:center;font-size:12px;color:var(--text-dim)}" +
      ".sh-btn{background:transparent;color:var(--text);border:1px solid var(--line-light);border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer}.sh-sp{flex:1}.sh-err{color:#ef4444;font-size:13px}";
    document.head.appendChild(st);
  }
  function load() {
    if (S.loading) return; S.loading = true; S.err = ""; render();
    var C = window.TowerCore;
    C.wfetch("systemHealth", { timeout: 20000 }).then(function (j) { S.data = j; S.loading = false; render(); })
      .catch(function (e) { S.err = (e && e.message) || String(e); S.loading = false; render(); });
  }
  function render() {
    if (!S.host) return; css();
    var d = S.data, h = '<div class="sh-wrap"><div class="sh-bar"><span>' + (d ? "Checked " + new Date(d.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Cairo" }) + " (Cairo) · refreshes every minute while open" : "") +
      '</span><span class="sh-sp"></span><button class="sh-btn" id="shRef">' + (S.loading ? "Checking…" : "Check now") + "</button></div>";
    if (S.err) h += '<div class="sh-err">Could not read the health status: ' + esc(S.err) + "</div>";
    if (d && d.checks) {
      h += '<div class="sh-sum">' + ["bad", "warn", "ok", "info"].map(function (k) { return '<div class="sh-k" style="--c:' + COL[k] + '"><div class="l">' + LBL[k] + '</div><div class="v">' + (d.summary[k] || 0) + "</div></div>"; }).join("") + "</div>";
      var groups = []; d.checks.forEach(function (c) { if (groups.indexOf(c.group) < 0) groups.push(c.group); });
      var rank = { bad: 0, warn: 1, info: 2, ok: 3 };
      groups.forEach(function (g) {
        var list = d.checks.filter(function (c) { return c.group === g; }).sort(function (a, b) { return rank[a.status] - rank[b.status]; });
        h += '<div class="sh-g"><h3>' + esc(g) + "</h3>" + list.map(function (c) {
          return '<div class="sh-r" style="--c:' + COL[c.status] + '"><span class="sh-b"><i></i>' + LBL[c.status] + '</span><div><div class="sh-n">' + esc(c.name) + '</div><div class="sh-d">' + esc(c.detail || "") + '</div></div><div class="sh-a">' + (c.at ? ago(c.ageMin) : "") + "</div></div>";
        }).join("") + "</div>";
      });
    } else if (!S.err) h += '<div class="sh-d">Checking every job…</div>';
    S.host.innerHTML = h + "</div>";
    var b = $("shRef"); if (b) b.onclick = load;
  }
  function isActive() { var v = $(SECTION); return !!(v && v.classList.contains("active-view")); }
  function boot() {
    var C = window.TowerCore; if (!C || !C.registerView) { setTimeout(boot, 300); return; }
    C.registerView(VIEW, { sectionId: SECTION, navId: NAV, label: "System Health", sub: "Every background job — when it last ran, and whether it worked", open: true,
      render: function (host) { S.host = host; render(); load(); clearInterval(S.timer); S.timer = setInterval(function () { if (isActive()) load(); else clearInterval(S.timer); }, 60000); } });
  }
  window.TaagerSystemHealth = { state: S, load: load };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 150); }); else setTimeout(boot, 150);
})();
