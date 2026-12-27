// v1.18.44 — System Health checks (health.js)
import { healthChecks, healthWatch } from "../health.js";
import { headerDate, dailyTabCheck, DAILY_TABS, fileCheck, DAILY_FILES } from "../health-sheets.js";
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.error("FAIL:", m); } else console.log("ok  :", m); };
const now = Date.parse("2026-12-24T13:30:00Z"); // 15:30 Cairo
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();
const good = { lastsync: { fetchedAt: iso(300) }, syncLive: { fetchedAt: iso(300), lastOkAt: iso(3), lastAttempt: { fetchedAt: iso(3) } }, prewarm: { at: iso(4), sources: { a: { source: "live", rows: 10 }, b: { source: "prewarmed" } } }, wh: { at: iso(100), rows: 900 }, whChecked: iso(3),
  hourly: { at: iso(20), ok: true, why: "saved" }, appdata: { at: iso(300), totalRows: 700 }, nightly: { date: "2026-12-24", state: "done", finishedAt: iso(800), feeds: { inbound: { ok: true }, oos: { ok: true } } },
  digests: { decline: { date: "2026-12-24", state: "sent", at: iso(200), recipients: 9 }, inbst: { date: "2026-12-24", state: "empty", at: iso(200) }, oosrisk: { date: "2026-12-24", state: "sent", at: iso(200) }, cplan: { date: "2026-12-24", state: "sent", at: iso(200) } },
  exports: { plannerdoh: { date: "2026-12-24", state: "done", at: iso(60) }, supplyconv: { date: "2026-12-24", state: "done", at: iso(60) }, invcat: { date: "2026-12-24", state: "done", at: iso(60) } },
  fbFailed: 0, portal: { errors: { daily: null, salesPlan: null, incentives: null, inventory: null, notifications: null } } };
let c = healthChecks(good, now), st = (id) => (c.find((x) => x.id === id) || {}).status;
ok(c.every((x) => x.status === "ok" || x.status === "info"), "everything healthy → no warn / bad");
const bad = JSON.parse(JSON.stringify(good));
bad.syncLive = { fetchedAt: iso(400), lastOkAt: iso(200), lastAttempt: { fetchedAt: iso(200) } }; bad.prewarm.sources.b = { error: "timeout" }; bad.digests.decline = { date: "2026-12-23", state: "sent" };
bad.nightly = { date: "2026-12-23", state: "done", feeds: {} }; bad.fbFailed = 2; bad.portal = { errors: { incentives: { at: iso(30), message: "getPortalIncentives HTTP 502" } } };
c = healthChecks(bad, now);
ok(st("appsscript") === "bad", "Apps Script sync 200 min old → bad");
ok(st("metabase") === "warn", "a Metabase query failed → warn");
ok(st("digest-decline") === "bad", "Decline email not sent today after 15:00 → bad");
ok(st("nightly") === "bad", "no nightly run today after 03:00 → bad");
ok(st("feedback") === "warn" && st("portal-incentives") === "warn", "failed feedback writes and a portal error → warn");
c = healthChecks(Object.assign({}, good, { digests: {} }), Date.parse("2026-12-24T08:00:00Z")); // 10:00 Cairo
ok(st("digest-cplan") === "info", "before 12:00 the email is just pending");
ok(healthChecks(Object.assign({}, good, { portal: { unreachable: "timeout" } }), now).find((x) => x.id === "portal").status === "bad", "portal not answering → bad");
// v1.18.45 — daily date columns
ok(headerDate("24-December", "2026-12-24") === "2026-12-24" && headerDate("24-Dec-2026", "2026-12-24") === "2026-12-24", "both header styles → date");
ok(headerDate("31-December", "2027-01-02") === "2026-12-31" && headerDate("SKU_ID", "2026-12-24") === null, "no year → last year when needed; text → null");
const T = DAILY_TABS[0], days = (from, to, f) => { const o = []; for (let d = from; d <= to; d++) o.push(f(d)); return o; };
const lab = ["SKU_ID", "SKU_NAME"].concat(days(10, 24, (d) => d + "-December"));
ok(dailyTabCheck(T, { labels: lab, todayFilled: 2700, prevFilled: 2750 }, { date: "2026-12-24", hour: 15 }).status === "ok", "today's column there and full → ok");
ok(dailyTabCheck(T, { labels: lab.slice(0, -1), todayFilled: null }, { date: "2026-12-24", hour: 12 }).status === "bad", "no column for today after 11:00 → bad");
ok(dailyTabCheck(T, { labels: lab.slice(0, -1), todayFilled: null }, { date: "2026-12-24", hour: 7 }).status === "info", "before 09:00 → still waiting");
ok(dailyTabCheck(T, { labels: lab, todayFilled: 900, prevFilled: 2750 }, { date: "2026-12-24", hour: 15 }).status === "warn", "half-loaded column → warn");
const gapLab = lab.filter((l) => l !== "20-December");
const g = dailyTabCheck(T, { labels: gapLab, todayFilled: 2700, prevFilled: 2700 }, { date: "2026-12-24", hour: 15 });
ok(g.status === "warn" && /12-20/.test(g.detail), "a missing day in the last 7 → warn and named");
const F = DAILY_FILES[0], hAgo = (h) => new Date(now - h * 3600000).toISOString();
ok(fileCheck(F, { lastUpdated: hAgo(3) }, now).status === "ok" && fileCheck(F, { lastUpdated: hAgo(30) }, now).status === "warn" && fileCheck(F, { lastUpdated: hAgo(60) }, now).status === "bad", "daily sheet: 3 h ok · 30 h warn · 60 h bad");
ok(fileCheck(F, { error: "no access" }, now).status === "warn", "sheet we cannot read → warn");
ok(healthChecks(good, now).find((x) => x.id === "appsscript").status === "ok", "sheets unchanged for 5 h but the trigger ran 3 min ago → ok (no false alarm)");
const errRec = Object.assign({}, good, { syncLive: { lastOkAt: iso(40), lastAttempt: { fetchedAt: iso(2) }, lastError: { at: iso(2), message: "Exceeded maximum execution time" } } });
ok(healthChecks(errRec, now).find((x) => x.id === "appsscript").status === "warn", "runs but fails for 40 min → warn with the error");
if (fails) { console.error(fails + " failed"); process.exit(1); } else console.log("health: all passed");
