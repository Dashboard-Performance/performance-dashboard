// v1.18.23 — NIGHTLY SHEET REFRESH (00:00 Cairo)
// Every sheet the dashboard feeds (Inbound Sellthrough · OOS Availability Demand/Stock · Commercial Plan) is rebuilt once a day at
// midnight Cairo, even when nobody has the dashboard open:
//   1) the Worker opens the dashboard in a headless browser (Cloudflare Browser Rendering, binding BROWSER), Cairo time zone,
//      signed in with a 20-minute session it signs itself (nothing to set up, no password stored anywhere);
//   2) it waits until the page has its data and asks it for the three sheet bodies (js/sheet-feeds.js → TaagerSheetFeeds.get);
//   3) it posts each body to the Apps Script ITSELF and reads the answer ({ success, rows }) — so "done" means the sheet was written;
//   4) the result is kept in KV: Worker action nightlyRefresh shows today's run and the last 14 days.
// Schedule: cron "0 21,22,23 * * *" (UTC). The run starts at the cron that falls on 00:xx Cairo (22:00 UTC in winter, 21:00 UTC
// in summer); the next one or two crons (01:xx / 02:xx Cairo) retry only the sheets that did not finish. Off with NIGHTLY_REFRESH = "off".
import puppeteer from "@cloudflare/puppeteer";

export const NIGHTLY_CRON = "0 21,22,23 * * *";
const FEEDS = [["inbound", "Inbound Sellthrough"], ["oos", "OOS Availability"], ["commercial", "Commercial Plan"]];
const LAST_KEY = "nightly:last", HIST_KEY = "nightly:history", MAX_TRIES = 3;
const DEFAULT_SITE = "https://center-control.taager.app";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cairoNow(d) {
  const p = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d || new Date()).forEach((x) => { p[x.type] = x.value; });
  return { date: p.year + "-" + p.month + "-" + p.day, hour: +p.hour, time: p.hour + ":" + p.minute };
}
async function kvGet(env, k) { try { return JSON.parse((await env.SYNC_CACHE.get(k)) || "null"); } catch (e) { return null; } }

async function postToSheet(env, body) {
  const url = env.APPS_SCRIPT_URL;
  if (!url) return { ok: false, message: "APPS_SCRIPT_URL is not set (wrangler.toml)" };
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), redirect: "follow" });
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch (e) {}
    if (!j) return { ok: false, message: "Apps Script answered HTTP " + r.status + " (not JSON) — is the new version deployed?" };
    if (!j.success) return { ok: false, message: String(j.message || "Apps Script said no").slice(0, 300) };
    return { ok: true, rows: j.rows || 0, month: j.month || "" };
  } catch (e) {
    return { ok: false, message: "Could not reach the Apps Script: " + String((e && e.message) || e).slice(0, 200) };
  }
}

// opts: { by, force, only: ["oos", …], budgetMs }   deps: { robotToken(): Promise<string>, ownerEmail }
export async function runNightly(env, deps, opts) {
  opts = opts || {};
  const now = cairoNow(), key = "nightly:" + now.date;
  const prev = opts.force ? null : await kvGet(env, key);
  const feeds = Object.assign({}, (prev && prev.feeds) || {});
  const want = FEEDS.map((f) => f[0]).filter((k) => (opts.only ? opts.only.indexOf(k) >= 0 : true) && !(feeds[k] && feeds[k].ok));
  const tries = ((prev && prev.tries) || 0) + 1, started = Date.now();
  const rec = { date: now.date, by: opts.by || "schedule", tries, startedAt: new Date().toISOString(), cairo: now.time, state: "running", feeds };
  const save = async () => {
    const v = JSON.stringify(rec);
    await env.SYNC_CACHE.put(key, v, { expirationTtl: 20 * 86400 });
    await env.SYNC_CACHE.put(LAST_KEY, v, { expirationTtl: 30 * 86400 });
  };
  await save();
  if (!want.length) { rec.state = "done"; rec.finishedAt = new Date().toISOString(); await save(); return rec; }
  if (!env.BROWSER) { rec.state = "failed"; rec.message = "No BROWSER binding — add [browser] binding = \"BROWSER\" to wrangler.toml and deploy."; await save(); return rec; }

  const pending = new Set(want), waits = {}, attempts = {};
  let browser = null;
  try {
    const token = deps && deps.robotToken ? await deps.robotToken() : "";
    const session = { name: "Nightly refresh (robot)", email: (deps && deps.ownerEmail) || "", role: "Admin", token };
    browser = await puppeteer.launch(env.BROWSER, { keep_alive: 600000 });
    const page = await browser.newPage();
    await page.emulateTimezone("Africa/Cairo");          // the dashboard's "today / yesterday" are Cairo days, not UTC
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluateOnNewDocument((sess) => {
      window.__TAAGER_NIGHTLY = true;
      try { localStorage.setItem("taagerDashboardSession", JSON.stringify(sess)); localStorage.setItem("paMode", ""); } catch (e) {}
    }, session);
    const site = String(env.SITE_URL || env.DASHBOARD_URL || DEFAULT_SITE).replace(/\/+$/, "");
    await page.goto(site + "/index.html?nightly=1", { waitUntil: "domcontentloaded", timeout: 120000 });
    const deadline = started + (opts.budgetMs || 11 * 60000);   // the cron invocation may run 15 min
    while (pending.size && Date.now() < deadline) {
      await sleep(15000);
      for (const k of Array.from(pending)) {
        let p = null;
        try { p = JSON.parse(await page.evaluate((f) => (window.TaagerSheetFeeds ? window.TaagerSheetFeeds.get(f) : "null"), k)); }
        catch (e) { waits[k] = "page: " + String((e && e.message) || e).slice(0, 160); continue; }
        if (!p) { waits[k] = "dashboard scripts are still loading"; continue; }
        if (p.skip) { feeds[k] = { ok: true, skipped: p.skip, at: new Date().toISOString() }; pending.delete(k); continue; }
        if (!p.body) { waits[k] = p.wait || "waiting"; continue; }
        p.body.source = "nightly";
        const r = await postToSheet(env, p.body);
        attempts[k] = (attempts[k] || 0) + 1;
        feeds[k] = Object.assign({ at: new Date().toISOString(), cairo: cairoNow().time }, r);
        if (r.ok || attempts[k] >= 2) pending.delete(k);
      }
      rec.feeds = feeds; rec.waiting = Object.assign({}, waits); await save();
    }
    pending.forEach((k) => { feeds[k] = { ok: false, message: "Timed out waiting for the dashboard: " + (waits[k] || "?") }; });
  } catch (e) {
    rec.message = String((e && e.message) || e).slice(0, 400);
    want.forEach((k) => { if (!feeds[k] || (!feeds[k].ok && !feeds[k].message)) feeds[k] = { ok: false, message: rec.message }; });
  } finally {
    if (browser) { try { await browser.close(); } catch (e) {} }
  }
  rec.feeds = feeds; delete rec.waiting;
  const okAll = FEEDS.every((f) => feeds[f[0]] && feeds[f[0]].ok);
  rec.state = okAll ? "done" : "failed";
  rec.finishedAt = new Date().toISOString(); rec.seconds = Math.round((Date.now() - started) / 1000);
  await save();
  // short history (one line per day)
  const hist = (await kvGet(env, HIST_KEY)) || [];
  const line = { date: rec.date, state: rec.state, tries: rec.tries, cairo: rec.cairo, seconds: rec.seconds,
    feeds: FEEDS.map((f) => { const x = feeds[f[0]] || {}; return f[1] + ": " + (x.ok ? (x.skipped ? "skipped (" + x.skipped + ")" : (x.rows || 0) + " rows") : "FAILED — " + (x.message || "?")); }) };
  const h2 = [line].concat(hist.filter((x) => x.date !== rec.date)).slice(0, 14);
  await env.SYNC_CACHE.put(HIST_KEY, JSON.stringify(h2), { expirationTtl: 60 * 86400 });
  return rec;
}

// cron entry — only at 00:xx Cairo (first try) and 01:xx / 02:xx (retries of what did not finish)
export async function scheduled(env, deps) {
  if (String(env.NIGHTLY_REFRESH || "on").toLowerCase() === "off") return { skipped: "off" };
  const now = cairoNow();
  if (now.hour > 2) return { skipped: "time" };
  const st = await kvGet(env, "nightly:" + now.date);
  if (st && st.state === "done") return { skipped: "done" };
  if (st && st.state === "running" && Date.now() - Date.parse(st.startedAt) < 16 * 60000) return { skipped: "running" };
  if (st && (st.tries || 0) >= MAX_TRIES) return { skipped: "tries" };
  return runNightly(env, deps, { by: "schedule" });
}

// GET ?action=nightlyRefresh            → today's run + the last 14 days (any signed-in staff)
// GET ?action=nightlyRefresh&run=1      → run now (owner only; keep the tab open, it takes 2–6 min)
export async function handle(request, url, env, deps, isOwner) {
  const json = (o, s) => new Response(JSON.stringify(o, null, 2), { status: s || 200, headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } });
  if (url.searchParams.get("run") !== "1") {
    const now = cairoNow();
    return json({ success: true, schedule: "every day 00:00 Cairo (retries 01:00 and 02:00 for what did not finish)", on: String(env.NIGHTLY_REFRESH || "on").toLowerCase() !== "off",
      browser: !!env.BROWSER, today: await kvGet(env, "nightly:" + now.date), last: await kvGet(env, LAST_KEY), history: (await kvGet(env, HIST_KEY)) || [] });
  }
  if (!isOwner) return json({ success: false, message: "Not authorized." }, 403);
  const only = (url.searchParams.get("only") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const out = await runNightly(env, deps, { by: "manual", force: true, only: only.length ? only : null, budgetMs: 9 * 60000 });
  return json(Object.assign({ success: out.state === "done" }, out));
}
