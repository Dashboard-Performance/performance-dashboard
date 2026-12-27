// =============================================================================
// v1.18.45 — System Health: daily-column checks on the dashboard's Google Sheet (WEBSITE sheet, read through Apps Script).
// Tabs that get ONE NEW DATE COLUMN every day from their Apps Script:
//   • Stock_Archive     (gid 1289659887) — headers like "24-December"
//   • Inventory_Archive (gid 942329986)  — headers like "24-Dec-2026"
// For each tab: is there a column for TODAY (Cairo)? is it filled (vs yesterday's column)? any day missing in the last 7 days?
// Read at most once every 30 min (cron + when System Health is opened); the result is kept in KV "health:sheets".
// =============================================================================
import { sheetText, gvizInner } from "./sheetproxy.js";

export const DAILY_TABS = [
  { id: "stockarchive", gid: "1289659887", name: "Stock_Archive — today's column", warnHour: 9, badHour: 11 },
  { id: "invarchive", gid: "942329986", name: "Inventory_Archive — today's column", warnHour: 9, badHour: 11 },
];
// v1.18.45 — Google Sheets that must be edited every day (by a script or the team): last edit time from Drive (Apps Script "files_freshness").
//   warnH / badH = hours since the last edit. Manual sheets get a longer limit so a Friday off is not an alarm.
export const DAILY_FILES = [
  { id: "1t5Dzke7_tU_7jA8P2vUe-m6AVBZWhA6Qo-0VgDzxMYk", name: "OOS Availability", warnH: 26, badH: 50 },
  { id: "1ncdJsSQceK3zIvMSQhjXMucfOqUXqesEF0r_D6jtGFw", name: "Commercial Plan EGY", warnH: 26, badH: 50 },
  { id: "1EAq7r0MrtyCX41LJdXzIEMuPsSWzjBULb8klKDzzw1g", name: "Supply Chain ROP (APP DATA, hourly)", warnH: 3, badH: 8 },
  { id: "1ifja7w8ZTbGP1Yd3odbXJbApym5-4Qojec8aZsX2rxw", name: "EGY Sellthrough rate & Sold from inbound", warnH: 30, badH: 74 },
  { id: "1qsYJlBcC3HnJ_-WVg0yIHnnf06-TeBnCNRXOml50INE", name: "Daily inbound sku", warnH: 30, badH: 74 },
  { id: "18K3ZDbOB7tJ29mNa7Eigi63nZnEXJDveR1GoH2MZUJc", name: "Commercial Plan January", warnH: 48, badH: 120 },
  { id: "1NExHZ__-rhv733Es_hXo3EhDttLio9V7z1ZYHQY0Sy0", name: "Action's Supply Chain (Claude 10-min check, 11:00-19:30)", warnH: 20, badH: 44 }, // v1.18.46
];
export function fileCheck(f, rec, nowMs) {
  if (!rec) return { status: "info", detail: "not checked yet" };
  if (rec.error) return { status: "warn", detail: "could not read: " + rec.error };
  const h = (nowMs - Date.parse(rec.lastUpdated)) / 3600000;
  const txt = h < 1 ? Math.round(h * 60) + " min ago" : h < 48 ? h.toFixed(1) + " h ago" : (h / 24).toFixed(1) + " days ago";
  return { status: h >= f.badH ? "bad" : h >= f.warnH ? "warn" : "ok", detail: "last edited " + txt + " (limit " + f.warnH + " h)" };
}
async function readFiles(env) {
  const r = await fetch(env.APPS_SCRIPT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, redirect: "follow",
    body: JSON.stringify({ action: "files_freshness", serviceKey: env.SERVICE_KEY || "", ids: DAILY_FILES.map((f) => f.id) }) });
  let j = null; try { j = JSON.parse(await r.text()); } catch (e) {}
  if (!j) throw new Error("Apps Script did not answer (HTTP " + r.status + ") — is the new Code.gs deployed?");
  if (j.success !== true) throw new Error(j.message || "files_freshness failed");
  const o = {}; (j.files || []).forEach((f) => { o[f.id] = f; }); return o;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const CACHE_KEY = "health:sheets", MAX_AGE_MS = 30 * 60000;

// "24-December" / "24-Dec-2026" / "24 Dec 2026" → "2026-12-24" (no year → the year that makes it ≤ today)
export function headerDate(label, today) {
  const m = String(label || "").trim().match(/^(\d{1,2})[-\s\/]([A-Za-z]{3,9})(?:[-\s\/](\d{4}))?$/);
  if (!m) return null;
  const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()); if (mi < 0) return null;
  let y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
  const pad = (n) => String(n).padStart(2, "0");
  let iso = y + "-" + pad(mi + 1) + "-" + pad(Number(m[1]));
  if (!m[3] && iso > today) iso = (y - 1) + "-" + pad(mi + 1) + "-" + pad(Number(m[1]));
  return iso;
}
const colLetter = (i) => { let s = ""; i++; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };
function addDays(iso, n) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

// pure: the verdict for one tab (tested in test/health.mjs)
//   info = { labels:[…], todayFilled, prevFilled } · c = { date, hour } (Cairo)
export function dailyTabCheck(tab, info, c) {
  const seenTxt = info.seen && Object.keys(info.seen).length ? " · column usually added at: " + Object.keys(info.seen).sort().slice(-5).map((d) => d.slice(5) + " " + info.seen[d]).join(", ") : "";
  const dates = (info.labels || []).map((l) => headerDate(l, c.date)).filter(Boolean);
  const has = new Set(dates), last = dates.slice().sort().pop() || null;
  const missing = []; for (let k = 1; k <= 7; k++) { const d = addDays(c.date, -k); if (!has.has(d)) missing.push(d.slice(5)); }
  const gap = missing.length ? " · missing days (last 7): " + missing.join(", ") : "";
  if (!has.has(c.date)) {
    const st = c.hour >= tab.badHour ? "bad" : c.hour >= tab.warnHour ? "warn" : "info";
    return { status: st, detail: "no column for today (" + c.date.slice(5) + ") yet · last column " + (last || "none") + gap + seenTxt };
  }
  const t = info.todayFilled, p = info.prevFilled;
  if (t != null && t === 0) return { status: c.hour >= tab.badHour ? "bad" : "warn", detail: "today's column is there but EMPTY" + gap };
  if (t != null && p && t < p * 0.5) return { status: "warn", detail: "today's column is half-loaded: " + t + " rows vs " + p + " yesterday" + gap };
  return { status: missing.length ? "warn" : "ok", detail: "today's column added" + (info.seen && info.seen[c.date] ? " (first seen " + info.seen[c.date] + ")" : "") + (t != null ? " · " + t + " rows" + (p ? " (yesterday " + p + ")" : "") : "") + gap + seenTxt };
}

async function gviz(env, gid, tq) { return JSON.parse(gvizInner(await sheetText(env, { gid, tq, out: "json" }))).table; }
async function readTab(env, tab, today) {
  const t0 = await gviz(env, tab.gid, "limit 0");
  const labels = (t0.cols || []).map((c) => String(c.label || "").trim());
  const idx = labels.map((l, i) => [headerDate(l, today), i]).filter((x) => x[0]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const ti = idx.findIndex((x) => x[0] === today);
  let todayFilled = null, prevFilled = null;
  if (ti >= 0) {
    const cols = [idx[ti][1]].concat(ti > 0 ? [idx[ti - 1][1]] : []);
    const t1 = await gviz(env, tab.gid, "select " + cols.map((i) => "count(" + colLetter(i) + ")").join(", "));
    const row = (t1.rows && t1.rows[0] && t1.rows[0].c) || [];
    todayFilled = row[0] ? Number(row[0].v) || 0 : 0; prevFilled = row[1] ? Number(row[1].v) || 0 : null;
  }
  return { labels, todayFilled, prevFilled };
}

// read the tabs (≤ every 30 min unless force) → KV; returns { at, date, tabs: { id: info | {error} } }
export async function refreshDailyTabs(env, today, force) {
  let cur = null; try { cur = JSON.parse((await env.SYNC_CACHE.get(CACHE_KEY)) || "null"); } catch (e) {}
  if (!force && cur && cur.date === today && Date.now() - Date.parse(cur.at) < MAX_AGE_MS) return cur;
  const out = { at: new Date().toISOString(), date: today, tabs: {} };
  await Promise.all(DAILY_TABS.map(async (tab) => {
    try { out.tabs[tab.id] = await readTab(env, tab, today); }
    catch (e) { out.tabs[tab.id] = { error: String((e && e.message) || e).slice(0, 160) }; }
  }));
  try { out.files = await readFiles(env); } catch (e) { out.filesError = String((e && e.message) || e).slice(0, 160); }
  // v1.18.45 — remember WHEN today's column was first seen (Cairo time) — kept 30 days, so the usual time shows on System Health
  try {
    const seen = JSON.parse((await env.SYNC_CACHE.get("health:firstseen")) || "{}") || {};
    const hm = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
    DAILY_TABS.forEach((tab) => {
      const r = out.tabs[tab.id], has = r && r.labels && r.labels.some((l) => headerDate(l, today) === today);
      const m = seen[tab.id] || (seen[tab.id] = {});
      if (has && !m[today]) m[today] = hm;
      Object.keys(m).sort().slice(0, -30).forEach((d) => { delete m[d]; });
    });
    out.firstSeen = seen;
    await env.SYNC_CACHE.put("health:firstseen", JSON.stringify(seen), { expirationTtl: 60 * 86400 });
  } catch (e) {}
  await env.SYNC_CACHE.put(CACHE_KEY, JSON.stringify(out), { expirationTtl: 3 * 86400 });
  return out;
}
