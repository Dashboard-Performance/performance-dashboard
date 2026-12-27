// =============================================================================
// v1.18.44 — System Health (Control → System Health, admins only).
// One read of every background job's own status record in KV (nothing is re-run here):
//   Apps Script sync · Metabase prewarm · warehouse stock · hourly orders · nightly sheet refresh · the 4 daily emails ·
//   the 3 sheet exports · purchase-request app · failed feedback writes · the merchant portal's data jobs.
// Each check: { id, group, name, status: ok | warn | bad | info, at, ageMin, detail }.
// The every-minute cron also calls healthWatch(): when a check turns bad it adds ONE dashboard alert for the admins
// (bell icon) and does not repeat it until that check has been ok again.
// =============================================================================
import { DAILY_TABS, dailyTabCheck, refreshDailyTabs, DAILY_FILES, fileCheck } from "./health-sheets.js"; // v1.18.45
const MIN = 60000;
const DIGESTS = [["decline", "Decline Matches email"], ["inbst", "Inbound Sellthrough email"], ["oosrisk", "OOS At Risk email"], ["cplan", "Commercial Plan email"]];
const EXPORTS = [["plannerdoh", "Planner DOH export"], ["supplyconv", "Supply Conversion export"], ["invcat", "Inventory by Category export"]];
const DIGEST_HOUR = 12, DIGEST_LAST_HOUR = 14;

function cairo(d) {
  const p = {}; new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d || new Date()).forEach((x) => { p[x.type] = x.value; });
  return { date: p.year + "-" + p.month + "-" + p.day, hour: Number(p.hour), minute: Number(p.minute) };
}
const ageMin = (iso, now) => (iso ? Math.max(0, Math.round((now - Date.parse(iso)) / MIN)) : null);
async function kvJson(env, key) { try { return JSON.parse((await env.SYNC_CACHE.get(key)) || "null"); } catch (e) { return null; } }
function byAge(age, warnMin, badMin) { return age == null ? "bad" : age >= badMin ? "bad" : age >= warnMin ? "warn" : "ok"; }

// pure: every check from the raw records (tested in test/health.mjs)
export function healthChecks(rec, nowMs) {
  const now = nowMs || Date.now(), c = cairo(new Date(now)), out = [];
  const add = (o) => out.push(Object.assign({ at: null, ageMin: null, detail: "" }, o));
  // Apps Script sync (trigger every 5 min). v1.18.45: judged on the trigger's own run stamps (lastAttempt / lastOkAt / lastError, read live),
  // NOT on fetchedAt — fetchedAt only moves when the sheets' CONTENT changes, so a quiet hour looked like a stopped sync.
  { const m = rec.syncLive || {}, kv = rec.lastsync || {};
    const okAt = m.lastOkAt || null, tried = (m.lastAttempt && m.lastAttempt.fetchedAt) || null, err = m.lastError || null, changed = m.fetchedAt || kv.fetchedAt || null;
    const aOk = ageMin(okAt, now), aTry = ageMin(tried, now);
    let st, detail;
    if (rec.syncLiveError) { st = "warn"; detail = "could not ask Apps Script: " + rec.syncLiveError; }
    else if (!okAt && !tried) { st = "bad"; detail = "the trigger never ran"; }
    else {
      st = byAge(aOk, 20, 45);
      if (aTry != null && aTry >= 20) st = "bad";
      const errNew = err && err.at && (!okAt || Date.parse(err.at) > Date.parse(okAt));
      detail = "last run " + (aTry != null ? aTry + " min ago" : "?") + " · last OK " + (aOk != null ? aOk + " min ago" : "never") +
        (changed ? " · data last changed " + ageMin(changed, now) + " min ago" : "") + (errNew ? " · last error: " + String(err.message || "").slice(0, 120) : "");
      if (aTry != null && aTry >= 20) detail = "the 5-minute trigger stopped — " + detail;
    }
    add({ id: "appsscript", group: "Data", name: "Google Sheets sync (Apps Script)", at: okAt, ageMin: aOk, status: st, detail }); }
  // Metabase prewarm (every few minutes)
  { const m = rec.prewarm, at = m && m.at, a = ageMin(at, now), src = (m && m.sources) || {};
    const failed = Object.keys(src).filter((k) => src[k] && (src[k].error || src[k].source === "none"));
    let st = byAge(a, 25, 90); if (st === "ok" && failed.length) st = "warn";
    add({ id: "metabase", group: "Data", name: "Metabase queries (prewarm)", at, ageMin: a, status: st,
      detail: Object.keys(src).length + " queries" + (failed.length ? " · failed: " + failed.map((k) => k + (src[k].error ? " (" + String(src[k].error).slice(0, 60) + ")" : "")).join(", ") : " · all answered") }); }
  // Warehouse stock (every 5 min)
  { const doc = rec.wh || {}, at = rec.whChecked || null, a = ageMin(at, now), err = doc.lastError;
    let st = byAge(a, 20, 60); const errNew = err && (!doc.at || Date.parse(err.at) > Date.parse(doc.at)) && ageMin(err.at, now) < 30;
    if (st === "ok" && errNew) st = "warn";
    add({ id: "warehouse", group: "Data", name: "Warehouse stock (WareHouse tab)", at, ageMin: a, status: st, detail: errNew ? "last read failed: " + String(err.message).slice(0, 120) : (doc.rows ? doc.rows + " rows · stock last changed " + (ageMin(doc.at, now) ?? "?") + " min ago" : "") }); }
  // Hourly orders snapshot (Over View · Orders per Hour)
  { const h = rec.hourly, at = h && h.at, a = ageMin(at, now);
    let st = byAge(a, 90, 180); if (h && h.ok === false && st === "ok") st = "warn";
    add({ id: "hourly", group: "Data", name: "Orders per hour snapshot", at, ageMin: a, status: st, detail: h ? (h.ok === false ? "last run: " + String(h.why || "failed").slice(0, 120) : String(h.why || "ok")) : "no run recorded" }); }
  // Purchase-request app (APP DATA) — read on demand, so only stale = info
  { const d = rec.appdata, at = d && d.at, a = ageMin(at, now);
    add({ id: "appdata", group: "Data", name: "Purchase-request app (APP DATA)", at, ageMin: a, status: at ? "info" : "warn", detail: d ? (d.totalRows || 0) + " lines · read when Survey & PO is opened" : "never read" }); }
  // Nightly sheet refresh (00:00 Cairo, retries 01:00 / 02:00)
  { const n = rec.nightly, today = n && n.date === c.date, at = n && (n.finishedAt || n.startedAt), feeds = (n && n.feeds) || {};
    const bad = Object.keys(feeds).filter((k) => !(feeds[k] && feeds[k].ok));
    let st = "ok", detail = "";
    if (!n) { st = "bad"; detail = "never ran"; }
    else if (!today) { st = c.hour >= 3 ? "bad" : "info"; detail = "last run " + n.date + (c.hour >= 3 ? " — tonight's run did not happen" : " — tonight's run starts at 00:00"); }
    else if (n.state === "running") { st = "info"; detail = "running now"; }
    else if (bad.length) { st = c.hour >= 3 ? "bad" : "warn"; detail = "failed: " + bad.join(", "); }
    else detail = Object.keys(feeds).length + " sheets refreshed";
    add({ id: "nightly", group: "Daily jobs", name: "Nightly sheet refresh (00:00)", at, ageMin: ageMin(at, now), status: st, detail }); }
  // Daily emails (12:00–14:59 Cairo)
  DIGESTS.forEach(([k, label]) => {
    const d = rec.digests && rec.digests[k], today = d && d.date === c.date, at = d && d.at;
    let st, detail;
    if (today && (d.state === "sent" || d.state === "empty")) { st = "ok"; detail = d.state === "empty" ? "nothing to send today" : "sent" + (d.recipients ? " to " + d.recipients : "") + (d.test ? " (test mode)" : ""); }
    else if (today && d.state === "failed") { st = c.hour > DIGEST_LAST_HOUR ? "bad" : "warn"; detail = "failed (try " + (d.tries || 1) + "): " + String(d.message || "").slice(0, 120); }
    else if (today && d.state === "running") { st = "info"; detail = "sending now"; }
    else if (c.hour < DIGEST_HOUR) { st = "info"; detail = "goes out at 12:00" + (d ? " · last sent " + d.date : ""); }
    else { st = c.hour > DIGEST_LAST_HOUR ? "bad" : "warn"; detail = "not sent today" + (d ? " · last " + d.date + " (" + d.state + ")" : ""); }
    add({ id: "digest-" + k, group: "Daily jobs", name: label, at, ageMin: ageMin(at, now), status: st, detail });
  });
  // Sheet exports (once a day)
  EXPORTS.forEach(([k, label]) => {
    const d = rec.exports && rec.exports[k], at = d && d.at;
    let st = "ok", detail = "";
    if (!d) { st = "warn"; detail = "never ran"; }
    else if (d.date !== c.date) { st = c.hour >= 15 ? "warn" : "info"; detail = "last run " + d.date; }
    else if (d.state === "failed") { st = "bad"; detail = "failed: " + String(d.message || "").slice(0, 120); }
    else detail = d.state || "done";
    add({ id: "export-" + k, group: "Daily jobs", name: label, at, ageMin: ageMin(at, now), status: st, detail });
  });
  // v1.18.45 — tabs that get a new date column every day (Stock_Archive, Inventory_Archive)
  DAILY_TABS.forEach((tab) => {
    const r = rec.dailyTabs && rec.dailyTabs.tabs && rec.dailyTabs.tabs[tab.id], at = rec.dailyTabs && rec.dailyTabs.at;
    if (!r) return add({ id: "sheet-" + tab.id, group: "Daily sheet columns", name: tab.name, status: "info", detail: "not checked yet" });
    if (r.error) return add({ id: "sheet-" + tab.id, group: "Daily sheet columns", name: tab.name, at, ageMin: ageMin(at, now), status: "warn", detail: "could not read the tab: " + r.error });
    const v = dailyTabCheck(tab, Object.assign({}, r, { seen: rec.dailyTabs.firstSeen && rec.dailyTabs.firstSeen[tab.id] }), c);
    add({ id: "sheet-" + tab.id, group: "Daily sheet columns", name: tab.name, at, ageMin: ageMin(at, now), status: v.status, detail: v.detail });
  });
  // v1.18.45 — Google Sheets that must be edited every day
  DAILY_FILES.forEach((f) => {
    const dt = rec.dailyTabs, r = dt && (dt.filesError ? { error: dt.filesError } : dt.files && dt.files[f.id]);
    const v = fileCheck(f, r, now);
    add({ id: "file-" + f.id.slice(0, 8), group: "Daily Google Sheets", name: f.name, at: r && r.lastUpdated || null, ageMin: r && r.lastUpdated ? ageMin(r.lastUpdated, now) : null, status: v.status, detail: v.detail });
  });
  // Feedback writes that could not reach the sheet
  { const n = rec.fbFailed || 0;
    add({ id: "feedback", group: "Data", name: "Feedback writes to Google Sheets", status: n ? "warn" : "ok", detail: n ? n + " write(s) failed in the last 7 days" : "no failed writes" }); }
  // Merchant portal
  { const p = rec.portal;
    if (!p) add({ id: "portal", group: "Merchant portal", name: "Merchant portal", status: "info", detail: "PORTAL_URL / key not set on the Worker" });
    else if (p.unreachable) add({ id: "portal", group: "Merchant portal", name: "Merchant portal", status: "bad", detail: "not answering: " + p.unreachable });
    else {
      const errs = (p.errors) || {}, names = { daily: "Daily numbers", salesPlan: "Sales Plan", incentives: "Incentives", inventory: "Inventory", notifications: "Notifications" };
      Object.keys(names).forEach((k) => {
        const e = errs[k];
        add({ id: "portal-" + k, group: "Merchant portal", name: "Portal · " + names[k], at: e ? e.at : null, ageMin: e ? ageMin(e.at, now) : null,
          status: e ? (ageMin(e.at, now) > 120 ? "bad" : "warn") : "ok", detail: e ? String(e.message || "").slice(0, 140) : "no error" });
      });
    }
  }
  return out;
}

export async function readHealthRecords(env) {
  const rec = {};
  const [lastsync, prewarm, wh, whChecked, hourly, appdata, nightly] = await Promise.all([
    kvJson(env, "lastsync:meta_v1"), kvJson(env, "mb:prewarm:last"), kvJson(env, "wh:stock:v1"), env.SYNC_CACHE.get("wh:stock:checked"),
    kvJson(env, "hourly:status"), kvJson(env, "appdata:v2"), kvJson(env, "nightly:last")]);
  Object.assign(rec, { lastsync, prewarm, wh, whChecked, hourly, nightly, appdata: appdata ? { at: appdata.at, totalRows: appdata.totalRows } : null });
  rec.digests = {}; rec.exports = {};
  await Promise.all(DIGESTS.map(async ([k]) => { rec.digests[k] = await kvJson(env, "digest:" + k + ":last"); }));
  await Promise.all(EXPORTS.map(async ([k]) => { rec.exports[k] = await kvJson(env, "export:" + k + ":last"); }));
  // v1.18.45 — the sync trigger's own stamps, live from Apps Script (the KV copy is only rewritten when the data changes)
  if (env.APPS_SCRIPT_URL) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
    try {
      const r = await fetch(env.APPS_SCRIPT_URL + "?action=getLastSyncMeta" + (env.APPS_SCRIPT_SERVICE_KEY ? "&k=" + encodeURIComponent(env.APPS_SCRIPT_SERVICE_KEY) : ""), { redirect: "follow", signal: ac.signal });
      const j = JSON.parse(await r.text()); if (j && j.success !== false) rec.syncLive = j; else rec.syncLiveError = (j && j.message) || "failed";
    } catch (e) { rec.syncLiveError = (e && e.name === "AbortError") ? "timeout" : String((e && e.message) || e).slice(0, 100); }
    finally { clearTimeout(t); }
  }
  try { rec.dailyTabs = await refreshDailyTabs(env, cairo().date, false); } catch (e) { rec.dailyTabs = null; }
  try { const l = await env.SYNC_CACHE.list({ prefix: "fbfail:" }); rec.fbFailed = (l.keys || []).length; } catch (e) { rec.fbFailed = 0; }
  const portal = String(env.PORTAL_URL || "").replace(/\/+$/, ""), pk = env.PORTAL_ADMIN_KEY || env.ADMIN_KEY;
  if (/^https:\/\//.test(portal) && pk) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 5000);
    try { const r = await fetch(portal + "/api/admin/status", { headers: { "X-Admin-Key": pk }, signal: ac.signal }); rec.portal = r.ok ? await r.json() : { unreachable: "HTTP " + r.status }; }
    catch (e) { rec.portal = { unreachable: (e && e.name === "AbortError") ? "timeout" : String((e && e.message) || e) }; }
    finally { clearTimeout(t); }
  }
  return rec;
}
export async function buildHealth(env) {
  const checks = healthChecks(await readHealthRecords(env), Date.now());
  const count = (s) => checks.filter((x) => x.status === s).length;
  return { success: true, at: new Date().toISOString(), summary: { ok: count("ok"), warn: count("warn"), bad: count("bad"), info: count("info") }, checks };
}
// cron: once every 15 min; a check that turns bad → one admin alert (bell), not repeated until it was ok again
export async function healthWatch(env, addAlert) {
  if (!env.SYNC_CACHE || new Date().getUTCMinutes() % 15 !== 7) return { skipped: "not this minute" };
  const h = await buildHealth(env), prev = (await kvJson(env, "health:alerted")) || {}, next = {};
  const newly = h.checks.filter((c) => c.status === "bad" && !prev[c.id]);
  h.checks.forEach((c) => { if (c.status === "bad") next[c.id] = prev[c.id] || new Date().toISOString(); });
  await env.SYNC_CACHE.put("health:alerted", JSON.stringify(next), { expirationTtl: 7 * 86400 });
  await env.SYNC_CACHE.put("health:last", JSON.stringify({ at: h.at, summary: h.summary }), { expirationTtl: 7 * 86400 });
  if (newly.length && addAlert) await addAlert({ title: "System Health: " + newly.length + " job(s) stopped", severity: "critical",
    body: newly.map((c) => "• " + c.name + " — " + c.detail).join("\n") + "\n\nOpen Control → System Health for details.", link: "systemHealth" });
  return { alerted: newly.length, summary: h.summary };
}
