// =============================================================================
// v1.18.21 — CM3 Actions: the "Daily Action's CM3" sheet, done inside the dashboard. A module on its own (not the Command Loop).
//
//   Every day (CM3A_RUN_HOUR Cairo, cron) the Worker reads Match API (merchant x product per day) for the day whose CM3 has settled
//   (today − lagDays), and for every match with enough placed pieces applies the sheet's rule:
//       PPM %  = PPM per delivered piece ÷ category target PPM/piece      (blank when nothing was delivered → "Fix NDR")
//       NDR %  = delivered pieces ÷ placed pieces ÷ category target NDR
//       both < 80% → Fix PPM & NDR · PPM < 80% → Fix PPM · NDR < 80% → Fix NDR · else No Action
//   A flagged match is ONE case (not a new row every day). The merchant's ACM writes the feedback (reason + action + comment + ETA).
//   On the ETA the Worker compares the days after the action with the days before it → Resolved / Improved / Not improved (re-opens).
//   An open case nobody answered that stops being flagged for clearAfterDays closes as "Cleared".
//
// Storage: the D1 database bound as LOOP_DB (own tables, prefix cm3a_; created on first use). Settings: KV key cm3a:config.
// =============================================================================
import { whoIs } from "./loop-api.js";
import { normAcm, cairoToday, cairoHour, addDays, dayDiff, streamCsv, colFinder, num } from "./loop.js";

export const CM3A_VERSION = "1.2.0";
const MATCH_GID = "7100000005", PRODUCTS_INFO_GID = "531154071", MERCHANT_ONLY_GID = "7100000001";
const PROVISION_GID = "1999299868";      // v1.18.25 — "Tracking-SKU's" tab (Commercial → Provision Products): these SKUs never become CM3 cases
const MAX_PRICE_PC = 200000;            // same outlier rule as the dashboard (a line above 200,000 EGP per piece is a data error)
const KEEP_DAYS = 150;                  // daily history kept per case
const OPEN = ["open", "actioned"];
const CLOSED = ["resolved", "improved", "not_improved", "cleared", "dismissed"];

export const DEFAULT_CFG = {
  onlyNegativeCm3: true,   // the sheet's feedback list (Daily Feedback tab): only matches with CM3 < 0 that day
  threshold: 0.8, minPlacedPcs: 10, lagDays: 5, followDays: 7, clearAfterDays: 7, reopenCooldownDays: 7, runHour: 10, overdueHours: 48,
  // v1.2.0 — owner's rule: the list is built twice a week (Monday + Thursday, Cairo) from the LAST 7 SETTLED DAYS of each match
  // (merchant × SKU), not one day. A match enters when, over those 7 days: placed ≥ minWindowPcs AND CM3 < 0 AND loss ≥ minLossEgp.
  // Biggest losses first, until they cover coverPct of the total loss. Daily runs only keep the history of the open cases.
  reviewMode: true, reviewDays: [1, 4], windowDays: 7, minWindowPcs: 30, minLossEgp: 500, coverPct: 0.8, issueThreshold: 0.9,
  excludeMerchants: ["1160154"],   // admin-service: agents cost is far above the other merchants → reviewed on its own, not in the ACM list
  // From the sheet's Targets tab (PPM/Piece planned, NDR % −5 days). Admin edits them on the page (Settings).
  targets: {
    CONSUMABLES: { ppmPc: 155, ndr: 0.3648 }, HOME: { ppmPc: 170, ndr: 0.3630 }, LEISURE: { ppmPc: 170, ndr: 0.3432 },
    ELECTRONICS: { ppmPc: 240, ndr: 0.2585 }, FASHION: { ppmPc: 150, ndr: 0.3960 }, DEFAULT: { ppmPc: 174.94, ndr: 0.3419 }
  },
  reasons: ["Selling price too high", "Price / PPM set too low", "Landing page or creative", "Campaign targeting", "Low confirmation by the merchant",
    "Delivery / courier issue", "Product quality / returns", "Weak offer or bundle", "Out of stock", "Wrong or duplicate SKU code", "Other"],
  actions: ["Adjust selling price", "Raise PPM", "Edit landing page / creative", "Validate & fix campaign", "Upsell / bundle offer", "Add warranty or trust element",
    "Coach merchant on confirmation", "Replace with another SKU", "Pause the match", "Stop the match", "Other"]
};

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS cm3a_cases (
    id TEXT PRIMARY KEY, tager_id TEXT, tager_name TEXT, product_id TEXT, product_name TEXT, category TEXT, acm TEXT,
    status TEXT, issue TEXT, impact REAL DEFAULT 0, first_day TEXT, last_flag_day TEXT, last_day TEXT, flag_days INTEGER DEFAULT 0,
    base TEXT, last TEXT, reason TEXT, act TEXT, comment TEXT, eta TEXT, fb_by TEXT, fb_at TEXT, fb_day TEXT,
    outcome TEXT, outcome_at TEXT, after TEXT, reopened INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT, closed_at TEXT)`,
  "CREATE INDEX IF NOT EXISTS cm3a_cases_status ON cm3a_cases(status)",
  "CREATE INDEX IF NOT EXISTS cm3a_cases_acm ON cm3a_cases(acm)",
  `CREATE TABLE IF NOT EXISTS cm3a_days (case_id TEXT NOT NULL, day TEXT NOT NULL, m TEXT, issue TEXT, PRIMARY KEY (case_id, day))`,
  "CREATE INDEX IF NOT EXISTS cm3a_days_day ON cm3a_days(day)",
  `CREATE TABLE IF NOT EXISTS cm3a_events (id INTEGER PRIMARY KEY AUTOINCREMENT, case_id TEXT, at TEXT, actor TEXT, type TEXT, text TEXT)`,
  "CREATE INDEX IF NOT EXISTS cm3a_events_case ON cm3a_events(case_id)",
  `CREATE TABLE IF NOT EXISTS cm3a_outcomes (id INTEGER PRIMARY KEY AUTOINCREMENT, case_id TEXT, at TEXT, acm TEXT, category TEXT, issue TEXT, reason TEXT, act TEXT, outcome TEXT, status TEXT, fb_by TEXT)`,
  "CREATE INDEX IF NOT EXISTS cm3a_outcomes_at ON cm3a_outcomes(at)",
  `CREATE TABLE IF NOT EXISTS cm3a_runs (day TEXT PRIMARY KEY, at TEXT, matches INTEGER, flagged INTEGER, opened INTEGER, updated INTEGER, followed INTEGER, cleared INTEGER, note TEXT)`
];
let schemaReady = false;
async function ensureSchema(db) { if (schemaReady) return; for (const q of SCHEMA) await db.prepare(q).run(); schemaReady = true; }
async function batch(db, stmts) { for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50)); }
const JSON_COLS = ["base", "last", "after"];
function rowOut(r) { if (!r) return r; const o = Object.assign({}, r); JSON_COLS.forEach((k) => { try { o[k] = o[k] ? JSON.parse(o[k]) : null; } catch (e) { o[k] = null; } }); return o; }
const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100, r4 = (x) => Math.round(x * 10000) / 10000;
const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const catKey = (c) => String(c || "").trim().toUpperCase();

// ----------------------------------------------------------------------------- the sheet's rule
export function targetFor(cfg, category) { const t = cfg.targets || {}; return t[catKey(category)] || t.DEFAULT || DEFAULT_CFG.targets.DEFAULT; }
export function judge(m, tgt, thr) {
  const ppmPc = m.dlv > 0 ? m.ppm / m.dlv : null, ndr = m.plc > 0 ? m.dlv / m.plc : null;
  const ppmPct = ppmPc == null || !(tgt.ppmPc > 0) ? null : ppmPc / tgt.ppmPc;
  const ndrPct = ndr == null || !(tgt.ndr > 0) ? null : ndr / tgt.ndr;
  let issue;
  if (ppmPct == null) issue = "Fix NDR";
  else if (ppmPct < thr && ndrPct != null && ndrPct < thr) issue = "Fix PPM & NDR";
  else if (ppmPct < thr) issue = "Fix PPM";
  else if (ndrPct != null && ndrPct < thr) issue = "Fix NDR";
  else issue = "No Action";
  // EGP per day left on the table vs the targets: PPM short on the pieces delivered + deliveries missing vs the NDR target × target PPM
  const ppmGap = ppmPc == null ? 0 : Math.max(0, tgt.ppmPc - ppmPc) * m.dlv;
  const ndrGap = Math.max(0, tgt.ndr * m.plc - m.dlv) * tgt.ppmPc;
  return {
    plc: m.plc, cnf: m.cnf, dlv: m.dlv, ppm: r2(m.ppm), cm3: r2(m.cm3), gmv: r2(m.gmv || 0),
    ppmPc: ppmPc == null ? null : r2(ppmPc), ndr: ndr == null ? null : r4(ndr), cm3Pc: m.dlv > 0 ? r2(m.cm3 / m.dlv) : null,
    ppmPct: ppmPct == null ? null : r4(ppmPct), ndrPct: ndrPct == null ? null : r4(ndrPct), tgtPpm: tgt.ppmPc, tgtNdr: tgt.ndr,
    issue, impact: Math.round(ppmGap + ndrGap)
  };
}
function addM(a, m) { a.plc += m.plc || 0; a.cnf += m.cnf || 0; a.dlv += m.dlv || 0; a.ppm += m.ppm || 0; a.cm3 += m.cm3 || 0; a.gmv += m.gmv || 0; a.days++; return a; }
const zero = () => ({ plc: 0, cnf: 0, dlv: 0, ppm: 0, cm3: 0, gmv: 0, days: 0 });
const score = (j) => (j ? Math.min(j.ppmPct == null ? 0 : j.ppmPct, 1.2) + Math.min(j.ndrPct == null ? 0 : j.ndrPct, 1.2) : 0);

// Which matches become cases. Sheet (Daily Feedback): placed pieces above the minimum AND CM3 < 0 that day; the Action label
// (Fix PPM / Fix NDR / both) says what to look at. A loss-making match whose PPM and NDR are both on target → "Fix CM3" (costs).
export function decide(j, cfg) {
  const big = j.plc >= cfg.minPlacedPcs;
  if (cfg.onlyNegativeCm3) {
    const flagged = big && j.cm3 < 0;
    return { flagged, issue: flagged ? (j.issue === "No Action" ? "Fix CM3" : j.issue) : j.issue, impact: flagged ? Math.round(-j.cm3) : 0 };
  }
  const flagged = big && j.issue !== "No Action";
  return { flagged, issue: j.issue, impact: flagged ? j.impact : 0 };
}
export function mergeCfg(over) {
  const c = JSON.parse(JSON.stringify(DEFAULT_CFG));
  if (!over || typeof over !== "object") return c;
  ["threshold", "minPlacedPcs", "lagDays", "followDays", "clearAfterDays", "reopenCooldownDays", "runHour", "overdueHours", "windowDays", "minWindowPcs", "minLossEgp", "coverPct", "issueThreshold"].forEach((k) => { if (over[k] != null && Number.isFinite(+over[k])) c[k] = +over[k]; });
  if (over.reviewMode != null) c.reviewMode = !!over.reviewMode;
  if (Array.isArray(over.reviewDays) && over.reviewDays.length) c.reviewDays = over.reviewDays.map(Number).filter((d) => d >= 0 && d <= 6);
  if (Array.isArray(over.excludeMerchants)) c.excludeMerchants = over.excludeMerchants.map((x) => String(x).trim()).filter(Boolean);
  c.windowDays = Math.min(14, Math.max(3, Math.round(c.windowDays))); c.coverPct = Math.min(1, Math.max(0.1, c.coverPct));
  if (over.targets && typeof over.targets === "object") {
    Object.keys(over.targets).forEach((k) => { const t = over.targets[k] || {}; const key = catKey(k); if (!key) return; c.targets[key] = { ppmPc: +t.ppmPc > 0 ? +t.ppmPc : (c.targets[key] || c.targets.DEFAULT).ppmPc, ndr: +t.ndr > 0 && +t.ndr < 1 ? +t.ndr : (c.targets[key] || c.targets.DEFAULT).ndr }; });
  }
  if (over.onlyNegativeCm3 != null) c.onlyNegativeCm3 = !!over.onlyNegativeCm3;
  ["reasons", "actions"].forEach((k) => { if (Array.isArray(over[k])) { const l = over[k].map((x) => clip(x, 80)).filter(Boolean); if (l.length) c[k] = Array.from(new Set(l)); } });
  c.threshold = Math.min(1.5, Math.max(0.1, c.threshold)); c.minPlacedPcs = Math.max(0, Math.round(c.minPlacedPcs));
  c.lagDays = Math.min(14, Math.max(1, Math.round(c.lagDays))); c.followDays = Math.min(60, Math.max(1, Math.round(c.followDays)));
  c.clearAfterDays = Math.min(60, Math.max(1, Math.round(c.clearAfterDays))); c.runHour = Math.min(23, Math.max(0, Math.round(c.runHour)));
  return c;
}

// ----------------------------------------------------------------------------- module
export function createCm3Actions(H) {
  // H = { jsonResponse, staffSession, staffGateOn, accessCfg, metabaseResponse, isOwner, ownerEmails }
  const json = H.jsonResponse;
  const ACTIONS = ["cm3aList", "cm3aCase", "cm3aFeedback", "cm3aComment", "cm3aConfig", "cm3aConfigPut", "cm3aRun", "cm3aDismiss", "cm3aReset", "cm3aClearTodo"];
  let cfgCache = { at: 0, v: null };
  async function getCfg(env, fresh) {
    if (!fresh && cfgCache.v && Date.now() - cfgCache.at < 60000) return cfgCache.v;
    let over = null; try { over = JSON.parse((await env.SYNC_CACHE.get("cm3a:config")) || "null"); } catch (e) {}
    const v = mergeCfg(over); cfgCache = { at: Date.now(), v }; return v;
  }
  async function me(request, url, env, action) {
    const s = await H.staffSession(request, url, env, action);
    if (!s || s.pending) return null;
    return whoIs(await H.accessCfg(env), s.e, s.r, H);
  }
  async function body(request) { try { return JSON.parse(await request.text()); } catch (e) { return null; } }
  // v1.18.28 — a case whose issue is about PPM ("Fix PPM", "Fix PPM & NDR") can also be answered by Commercial (PPM is the price /
  // margin side Commercial owns); every other case stays with the merchant's own ACM. Admin can always write.
  const isCommercial = (who) => /commercial/i.test(String((who && who.role) || ""));
  const canWrite = (c, who) => !!who && (who.isAdmin || (!!who.acm && normAcm(c.acm) === who.acm) || (isCommercial(who) && /PPM/i.test(String(c.issue || ""))));
  const event = (db, id, actor, type, text) => db.prepare("INSERT INTO cm3a_events (case_id, at, actor, type, text) VALUES (?,?,?,?,?)").bind(id, new Date().toISOString(), actor || "system", type, clip(text, 1000));

  // ---------------------------------------------------------------- sources
  async function loadMatch(env, days) {
    const want = new Set(days), out = new Map(); // day → Map(key → {tager_id, tager_name, product_id, product_name, plc, …})
    days.forEach((d) => out.set(d, new Map()));
    const res = await H.metabaseResponse(env, MATCH_GID);
    let I = null;
    const rows = await streamCsv(res, (header) => {
      const f = colFinder(header);
      I = { d: f(["DATE_GROUP"]), t: f(["TAGER_ID"]), tn: f(["MERCHANT_NAME"]), p: f(["PRODUCT_ID"]), pn: f(["PRODUCT_NAME"]),
        plc: f(["PLC_PIECES_ACTUAL"]), cnf: f(["CNF_PIECES_ACTUAL"]), dlv: f(["DLV_PIECES_ACTUAL"]), ppm: f(["TOTAL_PPM_DELIVERED"]), cm3: f(["TOTAL_CM3_DELIVERED"]),
        rev: f(["GROSS_PLACED_REVENUE"]), gmv: f(["GROSS_DELIVERED_GMV"]) };
      if (I.d < 0 || I.t < 0 || I.p < 0 || I.plc < 0 || I.dlv < 0 || I.ppm < 0 || I.cm3 < 0) throw new Error("Match API is missing DATE_GROUP / TAGER_ID / PRODUCT_ID / PLC/DLV pieces / TOTAL_PPM_DELIVERED / TOTAL_CM3_DELIVERED");
      return (c) => {
        const day = String(c[I.d] || "").slice(0, 10); if (!want.has(day)) return;
        const plc = num(c[I.plc]); if (plc > 0 && I.rev >= 0 && num(c[I.rev]) / plc > MAX_PRICE_PC) return;
        const tid = String(c[I.t] || "").trim().replace(/\.0+$/, ""), pid = String(c[I.p] || "").trim(); if (!tid || !pid) return;
        // v1.2.0 — a line whose CM3 is impossible (10 Dec 2026: −37M EGP on 50 pieces) is a data error: dropped
        { const cv = num(c[I.cm3]), gv = I.gmv >= 0 ? num(c[I.gmv]) : 0; if (Math.abs(cv) > Math.max(gv * 3, 50000)) return; }
        const key = tid + "|" + pid, M = out.get(day);
        let a = M.get(key);
        if (!a) { a = { tager_id: tid, tager_name: I.tn >= 0 ? String(c[I.tn] || "") : "", product_id: pid, product_name: I.pn >= 0 ? String(c[I.pn] || "") : "", plc: 0, cnf: 0, dlv: 0, ppm: 0, cm3: 0, gmv: 0 }; M.set(key, a); }
        a.plc += plc; a.cnf += I.cnf >= 0 ? num(c[I.cnf]) : 0; a.dlv += num(c[I.dlv]); a.ppm += num(c[I.ppm]); a.cm3 += num(c[I.cm3]); a.gmv += I.gmv >= 0 ? num(c[I.gmv]) : 0;
      };
    });
    return { byDay: out, rows, source: (res.dataSource && res.dataSource.source) || "live" };
  }
  async function loadCategories(env) {
    const cat = new Map();
    try {
      const res = await H.metabaseResponse(env, PRODUCTS_INFO_GID);
      const ct = String(res.headers.get("Content-Type") || "");
      if (ct.indexOf("csv") >= 0) {
        await streamCsv(res, (h) => { const f = colFinder(h), ip = f(["PRODUCT_ID"]), ic = f(["CATEGORY_L1", "CATEGORY"]), ik = f(["COUNTRY"]); return (c) => { if (ik >= 0 && c[ik] && String(c[ik]).toUpperCase() !== "EGY") return; if (ip >= 0 && ic >= 0 && c[ip]) cat.set(String(c[ip]).trim(), String(c[ic] || "").trim()); }; });
      } else {
        const j = await res.json(); const arr = Array.isArray(j) ? j : [];
        arr.forEach((o) => { if (o.COUNTRY && String(o.COUNTRY).toUpperCase() !== "EGY") return; const p = String(o.PRODUCT_ID || "").trim(); if (p) cat.set(p, String(o.CATEGORY_L1 || o.CATEGORY || "").trim()); });
      }
    } catch (e) { console.warn("[cm3a] categories:", e && e.message); }
    return cat;
  }
  async function loadAcms(env) {
    const acm = new Map();
    try {
      const res = await H.metabaseResponse(env, MERCHANT_ONLY_GID);
      await streamCsv(res, (h) => { const f = colFinder(h), it = f(["TAGER_ID"]), ia = f(["ACC_MANAGER", "ACM"]); return (c) => { const t = String(c[it] || "").trim().replace(/\.0+$/, ""), a = String(c[ia] || "").trim(); if (t && a && !acm.has(t)) acm.set(t, a); }; });
    } catch (e) { console.warn("[cm3a] acms:", e && e.message); }
    return acm;
  }

  // v1.18.25 — Provision Products (Tracking-SKU's tab of the dashboard sheet): left out of CM3 Actions.
  // The last good list is kept in KV, so a hiccup reading the sheet never lets those SKUs back in.
  async function loadExcluded(env) {
    const out = new Set();
    try {
      if (!H.sheetText) throw new Error("sheet reader not wired");
      const res = new Response(await H.sheetText(env, { gid: PROVISION_GID, out: "csv" }));   // the sheet is private: read through Apps Script
      await streamCsv(res, (h) => { const i = colFinder(h)(["SKU ID", "SKU", "PRODUCT_ID"], 0); return (c) => { const v = String(c[i] || "").trim(); if (v) out.add(v); }; });
      if (!out.size) throw new Error("empty list");
      await env.SYNC_CACHE.put("cm3a:excluded", JSON.stringify(Array.from(out)), { expirationTtl: 30 * 86400 });
      return out;
    } catch (e) {
      console.warn("[cm3a] provision list:", e && e.message);
      let last = null; try { last = JSON.parse((await env.SYNC_CACHE.get("cm3a:excluded")) || "null"); } catch (x) {}
      if (Array.isArray(last) && last.length) return new Set(last);
      throw new Error("Could not read the Provision Products list (Tracking-SKU's tab): " + ((e && e.message) || e));
    }
  }
  // ---------------------------------------------------------------- the daily job
  async function run(env, opts) {
    opts = opts || {};
    const db = env.LOOP_DB; if (!db) throw new Error("D1 binding LOOP_DB is missing");
    await ensureSchema(db);
    const cfg = await getCfg(env, true), today = cairoToday(), D = opts.day || addDays(today, -cfg.lagDays);
    const lastDone = await env.SYNC_CACHE.get("cm3a:lastDay");
    let days = [];
    if (opts.day) days = [opts.day];
    else { let d = lastDone && lastDone < D ? addDays(lastDone, 1) : D; if (dayDiff(D, d) > 4) d = addDays(D, -4); for (; d <= D; d = addDays(d, 1)) days.push(d); }
    if (!days.length) return { skipped: "nothing new", day: D };
    const [match, cats, acms, excl] = await Promise.all([loadMatch(env, days), loadCategories(env), loadAcms(env), loadExcluded(env)]);
    // a SKU that joined the Provision list: its open cases without feedback go away, the ones with feedback are dismissed
    {
      const live = ((await db.prepare("SELECT id, product_id, fb_at FROM cm3a_cases WHERE status IN ('open','actioned')").all()).results || []).filter((c) => excl.has(String(c.product_id || "").trim()));
      const st0 = [], nowIso = new Date().toISOString();
      live.forEach((c) => {
        if (!c.fb_at) st0.push(db.prepare("DELETE FROM cm3a_cases WHERE id=?").bind(c.id), db.prepare("DELETE FROM cm3a_days WHERE case_id=?").bind(c.id), db.prepare("DELETE FROM cm3a_events WHERE case_id=?").bind(c.id));
        else st0.push(db.prepare("UPDATE cm3a_cases SET status='dismissed', outcome='Provision product', outcome_at=?, closed_at=?, updated_at=? WHERE id=?").bind(nowIso, nowIso, nowIso, c.id), event(db, c.id, "system", "dismissed", "Provision product — left out of CM3 Actions"));
      });
      await batch(db, st0);
    }
    const now = new Date().toISOString(), stats = { matches: 0, flagged: 0, opened: 0, updated: 0, followed: 0, cleared: 0 };
    for (const day of days) {
      const M = match.byDay.get(day); if (!M || !M.size) continue;
      stats.matches += M.size;
      const all = ((await db.prepare("SELECT * FROM cm3a_cases").all()).results || []).map(rowOut), byId = new Map(all.map((c) => [c.id, c]));
      const stmts = [];
      for (const [key, a] of M) {
        if (excl.has(a.product_id)) continue;                          // v1.18.25 — Provision Products are not CM3 cases
        const category = cats.get(a.product_id) || "", acm = acms.get(a.tager_id) || "", j = judge(a, targetFor(cfg, category), cfg.threshold);
        const c = byId.get(key), dc = decide(j, cfg), flagged = dc.flagged;
        j.issue = dc.issue; j.impact = dc.impact;
        if (c && OPEN.indexOf(c.status) >= 0) {
          // tracked case: keep its daily history (flagged or not)
          stmts.push(db.prepare("INSERT OR REPLACE INTO cm3a_days (case_id, day, m, issue) VALUES (?,?,?,?)").bind(key, day, JSON.stringify(j), flagged ? j.issue : "No Action"));
          // re-run of a day under a changed rule: a case that this day opened and that no longer qualifies (and has no feedback) goes away
          if (!cfg.reviewMode && !flagged && c.status === "open" && !c.fb_at && c.last_flag_day === day) {
            if ((c.flag_days || 0) <= 1) { stmts.push(db.prepare("DELETE FROM cm3a_cases WHERE id=?").bind(key), db.prepare("DELETE FROM cm3a_days WHERE case_id=?").bind(key), db.prepare("DELETE FROM cm3a_events WHERE case_id=?").bind(key)); stats.removed = (stats.removed || 0) + 1; continue; }
            stmts.push(db.prepare("UPDATE cm3a_cases SET flag_days=flag_days-1 WHERE id=?").bind(key));
          }
          const set = { last: JSON.stringify(j), last_day: day > (c.last_day || "") ? day : c.last_day, updated_at: now, tager_name: a.tager_name || c.tager_name, product_name: a.product_name || c.product_name, category: category || c.category, acm: acm || c.acm };
          if (flagged && !cfg.reviewMode && (!c.last_flag_day || day >= c.last_flag_day)) { if (day > (c.last_flag_day || "")) set.flag_days = (c.flag_days || 0) + 1; set.last_flag_day = day; set.issue = j.issue; set.impact = j.impact; stats.flagged++; }
          const ks = Object.keys(set); stmts.push(db.prepare("UPDATE cm3a_cases SET " + ks.map((k) => k + "=?").join(",") + " WHERE id=?").bind(...ks.map((k) => set[k]), key));
          stats.updated++;
          continue;
        }
        if (!flagged || cfg.reviewMode) continue;   // v1.2.0 — new cases only come from the Monday / Thursday review
        stats.flagged++;
        if (c && c.outcome_at && dayDiff(today, c.outcome_at.slice(0, 10)) < cfg.reopenCooldownDays && c.status !== "cleared") continue; // just closed: give the action time
        const row = { id: key, tager_id: a.tager_id, tager_name: a.tager_name, product_id: a.product_id, product_name: a.product_name, category, acm,
          status: "open", issue: j.issue, impact: j.impact, first_day: day, last_flag_day: day, last_day: day, flag_days: 1, base: JSON.stringify(j), last: JSON.stringify(j),
          reason: null, act: null, comment: null, eta: null, fb_by: null, fb_at: null, fb_day: null, outcome: null, outcome_at: null, after: null,
          reopened: c ? (c.reopened || 0) + 1 : 0, created_at: now, updated_at: now, closed_at: null };
        const ks = Object.keys(row);
        stmts.push(db.prepare("INSERT OR REPLACE INTO cm3a_cases (" + ks.join(",") + ") VALUES (" + ks.map(() => "?").join(",") + ")").bind(...ks.map((k) => row[k])));
        stmts.push(db.prepare("INSERT OR REPLACE INTO cm3a_days (case_id, day, m, issue) VALUES (?,?,?,?)").bind(key, day, JSON.stringify(j), j.issue));
        stmts.push(event(db, key, "system", c ? "reopened" : "opened", (c ? "Flagged again on " : "Flagged on ") + day + ": " + j.issue));
        stats.opened++;
      }
      await batch(db, stmts);
      await db.prepare("INSERT OR REPLACE INTO cm3a_runs (day, at, matches, flagged, opened, updated, followed, cleared, note) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(day, now, M.size, stats.flagged, stats.opened, stats.updated, 0, 0, match.source === "cache" ? "Match API served from the last good copy" : "").run();
    }
    const lastDay = days[days.length - 1];
    if (cfg.reviewMode && (opts.review || (!opts.day && isReviewDay(cfg, today) && !(await env.SYNC_CACHE.get("cm3a:review:" + today))))) {
      const rv = await review(env, db, cfg, D, { cats, acms, excl, now, by: opts.by });
      Object.assign(stats, { reviewed: rv.window, reviewFlagged: rv.flagged, opened: stats.opened + rv.opened, updated: stats.updated + rv.updated, picked: rv.picked });
      await env.SYNC_CACHE.put("cm3a:review:" + today, JSON.stringify(rv), { expirationTtl: 10 * 86400 });
      await env.SYNC_CACHE.put("cm3a:lastReview", JSON.stringify(Object.assign({ at: now, day: today }, rv)), { expirationTtl: 60 * 86400 });
    }
    // follow-ups + auto-clear, on the newest data day
    const f = await followUps(env, db, cfg, lastDay); stats.followed = f.followed; stats.cleared = f.cleared;
    await db.prepare("UPDATE cm3a_runs SET followed=?, cleared=? WHERE day=?").bind(stats.followed, stats.cleared, lastDay).run().catch(() => {});
    await db.prepare("DELETE FROM cm3a_days WHERE day < ?").bind(addDays(lastDay, -KEEP_DAYS)).run().catch(() => {});
    if (!opts.day || lastDay >= (lastDone || "")) await env.SYNC_CACHE.put("cm3a:lastDay", lastDay);
    await env.SYNC_CACHE.put("cm3a:lastRun", JSON.stringify(Object.assign({ at: now, days, by: opts.by || "schedule" }, stats)));
    return Object.assign({ days }, stats);
  }
  // ---------------------------------------------------------------- v1.2.0 — the Monday / Thursday review (last 7 settled days)
  function isReviewDay(cfg, today) { const wd = new Date(today + "T12:00:00Z").getUTCDay(); return (cfg.reviewDays || [1, 4]).indexOf(wd) >= 0; }
  function judgeWindow(a, tgt, cfg) {
    const j = judge(a, tgt, cfg.issueThreshold || 0.9);
    j.issue = j.issue === "No Action" ? "Fix CM3" : j.issue;   // a losing match on target for PPM and NDR → the costs
    j.loss = Math.round(-a.cm3); j.days = a.days; j.impact = Math.max(0, j.loss);
    return j;
  }
  async function review(env, db, cfg, D, ctx) {
    const days = []; for (let i = cfg.windowDays - 1; i >= 0; i--) days.push(addDays(D, -i));
    const match = await loadMatch(env, days), agg = new Map(), exM = new Set((cfg.excludeMerchants || []).map(String));
    days.forEach((day) => { const M = match.byDay.get(day); if (!M) return; M.forEach((a, key) => {
      if (ctx.excl.has(a.product_id) || exM.has(String(a.tager_id))) return;
      let w = agg.get(key); if (!w) { w = Object.assign({ tager_id: a.tager_id, tager_name: a.tager_name, product_id: a.product_id, product_name: a.product_name }, zero()); agg.set(key, w); }
      addM(w, a); if (a.tager_name) w.tager_name = a.tager_name; if (a.product_name) w.product_name = a.product_name;
    }); });
    const flagged = [];
    agg.forEach((w, key) => { if (w.plc >= cfg.minWindowPcs && w.cm3 < 0 && -w.cm3 >= cfg.minLossEgp) flagged.push([key, w]); });
    flagged.sort((x, y) => x[1].cm3 - y[1].cm3);                       // biggest loss first
    const totalLoss = flagged.reduce((s, x) => s - x[1].cm3, 0), stop = totalLoss * cfg.coverPct;
    let run = 0; const picked = flagged.filter((x) => { if (run >= stop) return false; run -= x[1].cm3; return true; });
    const all = ((await db.prepare("SELECT * FROM cm3a_cases").all()).results || []).map(rowOut), byId = new Map(all.map((c) => [c.id, c]));
    const stmts = [], now = ctx.now, today = cairoToday(); let opened = 0, updated = 0;
    for (const [key, w] of picked) {
      const category = ctx.cats.get(w.product_id) || "", acm = ctx.acms.get(w.tager_id) || "", j = judgeWindow(w, targetFor(cfg, category), cfg);
      j.window = days[0] + " → " + days[days.length - 1];
      const c = byId.get(key);
      if (c && OPEN.indexOf(c.status) >= 0) {
        stmts.push(db.prepare("UPDATE cm3a_cases SET last=?, issue=?, impact=?, last_flag_day=?, flag_days=flag_days+1, updated_at=?, tager_name=?, product_name=?, category=?, acm=? WHERE id=?")
          .bind(JSON.stringify(j), j.issue, j.impact, D, now, w.tager_name || c.tager_name, w.product_name || c.product_name, category || c.category, acm || c.acm, key));
        updated++; continue;
      }
      if (c && c.outcome_at && dayDiff(today, c.outcome_at.slice(0, 10)) < cfg.reopenCooldownDays && c.status !== "cleared") continue;   // just closed: give the action time
      const row = { id: key, tager_id: w.tager_id, tager_name: w.tager_name, product_id: w.product_id, product_name: w.product_name, category, acm,
        status: "open", issue: j.issue, impact: j.impact, first_day: D, last_flag_day: D, last_day: D, flag_days: 1, base: JSON.stringify(j), last: JSON.stringify(j),
        reason: null, act: null, comment: null, eta: null, fb_by: null, fb_at: null, fb_day: null, outcome: null, outcome_at: null, after: null,
        reopened: c ? (c.reopened || 0) + 1 : 0, created_at: now, updated_at: now, closed_at: null };
      const ks = Object.keys(row);
      stmts.push(db.prepare("INSERT OR REPLACE INTO cm3a_cases (" + ks.join(",") + ") VALUES (" + ks.map(() => "?").join(",") + ")").bind(...ks.map((k) => row[k])));
      days.forEach((day) => { const M = match.byDay.get(day), a = M && M.get(key); if (a) { const jd = judge(a, targetFor(cfg, category), cfg.issueThreshold || 0.9); stmts.push(db.prepare("INSERT OR REPLACE INTO cm3a_days (case_id, day, m, issue) VALUES (?,?,?,?)").bind(key, day, JSON.stringify(jd), a.cm3 < 0 ? j.issue : "No Action")); } });
      stmts.push(event(db, key, "system", c ? "reopened" : "opened", "Review " + today + " (" + j.window + "): CM3 " + Math.round(w.cm3) + " EGP on " + Math.round(w.plc) + " placed pcs — " + j.issue));
      opened++;
    }
    await batch(db, stmts);
    return { window: days[0] + " → " + days[days.length - 1], matches: agg.size, flagged: flagged.length, picked: picked.length, totalLoss: Math.round(totalLoss), opened, updated };
  }

  async function followUps(env, db, cfg, D) {
    const now = new Date().toISOString(); let followed = 0, cleared = 0;
    const acted = ((await db.prepare("SELECT * FROM cm3a_cases WHERE status='actioned' AND eta IS NOT NULL AND eta <= ?").bind(D).all()).results || []).map(rowOut);
    for (const c of acted) {
      const hist = ((await db.prepare("SELECT day, m FROM cm3a_days WHERE case_id=? ORDER BY day").bind(c.id).all()).results || []).map((r) => { try { return { day: r.day, m: JSON.parse(r.m) }; } catch (e) { return null; } }).filter(Boolean);
      const before = hist.filter((h) => h.day < c.fb_day).slice(-7), after = hist.filter((h) => h.day >= c.fb_day && h.day <= D);
      const tgt = targetFor(cfg, c.category);
      const aggB = before.reduce((a, h) => addM(a, h.m), zero()), aggA = after.reduce((a, h) => addM(a, h.m), zero());
      const jb = aggB.days ? judge(aggB, tgt, cfg.threshold) : c.base, ja = aggA.days ? judge(aggA, tgt, cfg.threshold) : null;
      let outcome, status, text;
      const stopAct = /stop|pause/i.test(c.act || "");
      if (cfg.reviewMode) {   // v1.2.0 — Resolved: CM3 ≥ 0 after the action · Improved: loss per day down 50%+ · else Not improved (back to To do)
        const lb = aggB.days ? -aggB.cm3 / aggB.days : (c.base && c.base.loss ? c.base.loss / 7 : 0), la = aggA.days ? -aggA.cm3 / aggA.days : 0;
        if (!aggA.days || aggA.plc < 1) { outcome = stopAct ? "Stopped as planned" : "No sales after the action"; status = "resolved"; text = outcome; }
        else if (aggA.cm3 >= 0) { outcome = "CM3 back to positive"; status = "resolved"; text = "Resolved — CM3 " + Math.round(aggA.cm3) + " EGP after the action"; }
        else if (lb > 0 && la <= lb * 0.5) { outcome = "Loss down 50%+"; status = "improved"; text = "Improved — loss/day " + Math.round(lb) + " → " + Math.round(la) + " EGP"; }
        else { outcome = "No improvement"; status = "not_improved"; text = "Not improved — loss/day " + Math.round(lb) + " → " + Math.round(la) + " EGP. Re-opened for a new feedback."; }
      } else
      { if (!ja || aggA.plc < 1) { outcome = stopAct ? "Stopped as planned" : "No sales after the action"; status = "resolved"; text = outcome; }
      else if (ja.issue === "No Action" || (cfg.onlyNegativeCm3 && ja.cm3 >= 0)) { outcome = ja.cm3 >= 0 && ja.issue !== "No Action" ? "CM3 back to positive" : "Back on target"; status = "resolved"; text = "Resolved — CM3 " + Math.round(ja.cm3) + " EGP · PPM " + pctTxt(ja.ppmPct) + " · NDR " + pctTxt(ja.ndrPct) + " of target"; }
      else if (score(ja) >= score(jb) + 0.1 || (jb && jb.cm3Pc != null && ja.cm3Pc != null && ja.cm3Pc - jb.cm3Pc >= Math.max(5, Math.abs(jb.cm3Pc) * 0.3))) { outcome = "Better, still below target"; status = "improved"; text = "Improved — PPM " + pctTxt(jb.ppmPct) + " → " + pctTxt(ja.ppmPct) + " · NDR " + pctTxt(jb.ndrPct) + " → " + pctTxt(ja.ndrPct); }
      else { outcome = "No improvement"; status = "not_improved"; text = "Not improved — PPM " + pctTxt(jb && jb.ppmPct) + " → " + pctTxt(ja.ppmPct) + " · NDR " + pctTxt(jb && jb.ndrPct) + " → " + pctTxt(ja.ndrPct) + ". Re-opened for a new action."; } }
      const stmts = [];
      if (status === "not_improved") {
        // keep the result on record, then put the case back in the ACM's list (the old feedback stays in the history)
        stmts.push(db.prepare("UPDATE cm3a_cases SET status='open', outcome=?, outcome_at=?, after=?, reopened=reopened+1, reason=NULL, act=NULL, comment=NULL, eta=NULL, fb_by=NULL, fb_at=NULL, fb_day=NULL, updated_at=? WHERE id=?")
          .bind(outcome, now, JSON.stringify(Object.assign({ before: jb, after: ja, act: c.act, reason: c.reason, fbBy: c.fb_by })), now, c.id));
      } else {
        stmts.push(db.prepare("UPDATE cm3a_cases SET status=?, outcome=?, outcome_at=?, after=?, closed_at=?, updated_at=? WHERE id=?")
          .bind(status, outcome, now, JSON.stringify({ before: jb, after: ja, act: c.act, reason: c.reason, fbBy: c.fb_by }), now, now, c.id));
      }
      stmts.push(event(db, c.id, "system", "followup", text));
      stmts.push(db.prepare("INSERT INTO cm3a_outcomes (case_id, at, acm, category, issue, reason, act, outcome, status, fb_by) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(c.id, now, c.acm, c.category, c.issue, c.reason, c.act, outcome, status, c.fb_by));
      await batch(db, stmts); followed++;
    }
    // open cases nobody answered and no longer flagged → Cleared
    const stale = ((await db.prepare("SELECT id, last_flag_day FROM cm3a_cases WHERE status='open' AND fb_at IS NULL AND last_flag_day <= ?").bind(addDays(D, -cfg.clearAfterDays)).all()).results || []);
    const st2 = [];
    stale.forEach((c) => { st2.push(db.prepare("UPDATE cm3a_cases SET status='cleared', outcome='Cleared without action', outcome_at=?, closed_at=?, updated_at=? WHERE id=?").bind(now, now, now, c.id)); st2.push(event(db, c.id, "system", "cleared", "Not flagged since " + c.last_flag_day + " — closed without action")); cleared++; });
    await batch(db, st2);
    return { followed, cleared };
  }
  function pctTxt(x) { return x == null ? "—" : Math.round(x * 100) + "%"; }

  // ---------------------------------------------------------------- cron (every minute): once a day after runHour Cairo
  async function scheduled(env) {
    if (!env.LOOP_DB) return;
    const cfg = await getCfg(env), today = cairoToday();
    if (cairoHour() < cfg.runHour) return;
    const key = "cm3a:ran:" + today;
    if (await env.SYNC_CACHE.get(key)) return;
    const lock = await env.SYNC_CACHE.get("cm3a:lock"); if (lock && Date.now() - +lock < 15 * 60000) return;
    await env.SYNC_CACHE.put("cm3a:lock", String(Date.now()), { expirationTtl: 1800 });
    try {
      const r = await run(env, { by: "schedule" });
      await env.SYNC_CACHE.put(key, JSON.stringify(r), { expirationTtl: 3 * 86400 });
    } catch (e) {
      console.error("[cm3a] daily run failed:", e && e.message);
      await env.SYNC_CACHE.put("cm3a:lastError", JSON.stringify({ at: new Date().toISOString(), message: (e && e.message) || String(e) }));
    } finally { await env.SYNC_CACHE.delete("cm3a:lock").catch(() => {}); }
  }

  // ---------------------------------------------------------------- API
  async function handle(action, request, url, env) {
    if (H.staffGateOn && !H.staffGateOn(env)) return json({ success: false, message: "CM3 Actions needs staff sign-in (STAFF_SESSION_SECRET on the Worker)." }, 503);
    const who = await me(request, url, env, action);
    if (!who) return json({ success: false, code: "staff_auth", message: "Please sign in again." }, 401);
    if (who.inactive) return json({ success: false, message: "Your account is inactive." }, 403);
    const db = env.LOOP_DB;
    if (!db) return json({ success: false, message: "The database (D1 binding LOOP_DB) is not set up on the Worker." }, 503);
    await ensureSchema(db);
    const cfg = await getCfg(env);
    const adminOnly = ["cm3aConfigPut", "cm3aRun", "cm3aDismiss", "cm3aReset", "cm3aClearTodo"];
    if (adminOnly.indexOf(action) >= 0 && !who.isAdmin) return json({ success: false, message: "Admin / Country Manager only." }, 403);
    const mine = !who.isAdmin && !!who.acm; // an ACM sees his/her merchants; Admin and the other roles see everything (read-only unless Admin)

    if (action === "cm3aConfig") return json({ success: true, cfg, version: CM3A_VERSION });
    if (action === "cm3aConfigPut") {
      const b = await body(request); if (!b) return json({ success: false, message: "Bad request." }, 400);
      const v = mergeCfg(Object.assign({}, cfg, b)); await env.SYNC_CACHE.put("cm3a:config", JSON.stringify(v)); cfgCache = { at: 0, v: null };
      return json({ success: true, cfg: v });
    }
    if (action === "cm3aRun") {
      const b = (await body(request)) || {};
      const day = /^\d{4}-\d{2}-\d{2}$/.test(b.day || "") ? b.day : null;
      try { const r = await run(env, { day, by: who.email, review: !day && !!b.review }); return json({ success: true, result: r }); }
      catch (e) { return json({ success: false, message: (e && e.message) || String(e) }, 500); }
    }
    // v1.18.25 — start over: every case, its history, comments and outcomes are deleted, then today's run builds a fresh list
    //   (only the newest settled day). Body: { confirm: "RESET" }.
    if (action === "cm3aReset") {
      const b = (await body(request)) || {};
      if (b.confirm !== "RESET") return json({ success: false, message: 'Send { confirm: "RESET" } to delete every CM3 case.' }, 400);
      const n = (await db.prepare("SELECT COUNT(*) AS n FROM cm3a_cases").first()) || { n: 0 };
      await db.batch(["cm3a_cases", "cm3a_days", "cm3a_events", "cm3a_outcomes", "cm3a_runs"].map((t) => db.prepare("DELETE FROM " + t)));
      await Promise.all(["cm3a:lastDay", "cm3a:lastRun", "cm3a:lastError", "cm3a:ran:" + cairoToday()].map((k) => env.SYNC_CACHE.delete(k).catch(() => {})));
      let r = null, err = null;
      if (b.run !== false) { try { r = await run(env, { by: who.email }); await env.SYNC_CACHE.put("cm3a:ran:" + cairoToday(), JSON.stringify(r), { expirationTtl: 3 * 86400 }); } catch (e) { err = (e && e.message) || String(e); } }
      return json({ success: !err, deleted: n.n, result: r, message: err || undefined });
    }
    // v1.2.0 — empty the To do list: every OPEN case nobody answered yet is deleted (cases with feedback, follow-ups and history stay)
    if (action === "cm3aClearTodo") {
      const b = (await body(request)) || {};
      if (b.confirm !== "CLEAR") return json({ success: false, message: 'Send { confirm: "CLEAR" } to empty the To do list.' }, 400);
      const ids = ((await db.prepare("SELECT id FROM cm3a_cases WHERE status='open' AND (fb_at IS NULL OR fb_at='')").all()).results || []).map((r) => r.id);
      const st = []; ids.forEach((id) => st.push(db.prepare("DELETE FROM cm3a_cases WHERE id=?").bind(id), db.prepare("DELETE FROM cm3a_days WHERE case_id=?").bind(id), db.prepare("DELETE FROM cm3a_events WHERE case_id=?").bind(id)));
      await batch(db, st);
      return json({ success: true, deleted: ids.length });
    }
    if (action === "cm3aList") {
      const scope = url.searchParams.get("scope") || "active";
      let where = "status IN ('open','actioned')", args = [];
      if (scope === "closed") { where = "status IN ('resolved','improved','not_improved','cleared','dismissed') AND closed_at >= ?"; args = [addDays(cairoToday(), -60)]; }
      let rows = ((await db.prepare("SELECT * FROM cm3a_cases WHERE " + where + " ORDER BY impact DESC LIMIT 3000").bind(...args).all()).results || []).map(rowOut);
      // v1.18.26 — every ACM sees every case (owner's rule); only the merchant's own ACM (or Admin) can write the feedback (canWrite)
      const nowMs = Date.now();
      rows.forEach((c) => { c.canWrite = canWrite(c, who); c.ageHours = Math.round((nowMs - Date.parse(c.created_at)) / 36e5); c.overdue = c.status === "open" && c.ageHours > cfg.overdueHours; });
      const lastReview = JSON.parse((await env.SYNC_CACHE.get("cm3a:lastReview")) || "null");
      const lastRun = JSON.parse((await env.SYNC_CACHE.get("cm3a:lastRun")) || "null"), lastError = JSON.parse((await env.SYNC_CACHE.get("cm3a:lastError")) || "null");
      const out = { success: true, me: { email: who.email, acm: who.acmLabel, isAdmin: who.isAdmin, mine }, cfg, cases: rows, lastRun, lastReview, lastError: who.isAdmin ? lastError : null };
      if (who.isAdmin || !who.acm) out.team = await teamStats(db, cfg);
      return json(out);
    }
    if (action === "cm3aCase") {
      const id = url.searchParams.get("id") || "";
      const c = rowOut(await db.prepare("SELECT * FROM cm3a_cases WHERE id=?").bind(id).first());
      if (!c) return json({ success: false, message: "Case not found." }, 404);
      const days = ((await db.prepare("SELECT day, m, issue FROM cm3a_days WHERE case_id=? ORDER BY day DESC LIMIT 45").bind(id).all()).results || []).map((r) => { let m = null; try { m = JSON.parse(r.m); } catch (e) {} return { day: r.day, issue: r.issue, m }; });
      const events = (await db.prepare("SELECT at, actor, type, text FROM cm3a_events WHERE case_id=? ORDER BY id DESC LIMIT 100").bind(id).all()).results || [];
      c.canWrite = canWrite(c, who);
      return json({ success: true, case: c, days, events });
    }
    if (action === "cm3aFeedback") {
      const b = await body(request); if (!b || !b.id) return json({ success: false, message: "Bad request." }, 400);
      const c = rowOut(await db.prepare("SELECT * FROM cm3a_cases WHERE id=?").bind(b.id).first());
      if (!c) return json({ success: false, message: "Case not found." }, 404);
      if (!canWrite(c, who)) return json({ success: false, message: "Only the merchant's ACM, Commercial (on Fix PPM cases) or Admin can write the feedback." }, 403);
      if (OPEN.indexOf(c.status) < 0) return json({ success: false, message: "This case is closed." }, 409);
      const reason = clip(b.reason, 80), act = clip(b.act, 80), comment = clip(b.comment, 1000);
      if (!reason || !act) return json({ success: false, message: "Choose a reason and an action." }, 400);
      const today = cairoToday();
      let eta = /^\d{4}-\d{2}-\d{2}$/.test(b.eta || "") ? b.eta : addDays(today, cfg.followDays);
      if (eta < addDays(today, 3)) eta = addDays(today, 3);           // at least 3 days of data after the action
      if (eta > addDays(today, 45)) eta = addDays(today, 45);
      const now = new Date().toISOString(), first = !c.fb_at;
      await db.batch([
        db.prepare("UPDATE cm3a_cases SET status='actioned', reason=?, act=?, comment=?, eta=?, fb_by=?, fb_at=?, fb_day=?, updated_at=? WHERE id=?").bind(reason, act, comment, eta, who.email, now, c.fb_day && !first ? c.fb_day : today, now, c.id),
        event(db, c.id, who.email, first ? "feedback" : "feedback_edit", (first ? "" : "Edited · ") + reason + " → " + act + (comment ? " — " + comment : "") + " · follow-up " + eta)
      ]);
      return json({ success: true });
    }
    if (action === "cm3aComment") {
      const b = await body(request); if (!b || !b.id || !clip(b.text, 1000)) return json({ success: false, message: "Write a comment." }, 400);
      const c = await db.prepare("SELECT id, acm FROM cm3a_cases WHERE id=?").bind(b.id).first();
      if (!c) return json({ success: false, message: "Case not found." }, 404);
      if (mine && normAcm(c.acm) !== who.acm) return json({ success: false, message: "This merchant is not yours." }, 403);
      await event(db, c.id, who.email, "comment", b.text).run();
      return json({ success: true });
    }
    if (action === "cm3aDismiss") {
      const b = await body(request); if (!b || !b.id) return json({ success: false, message: "Bad request." }, 400);
      const now = new Date().toISOString();
      await db.batch([db.prepare("UPDATE cm3a_cases SET status='dismissed', outcome='Dismissed', outcome_at=?, closed_at=?, updated_at=? WHERE id=?").bind(now, now, now, b.id), event(db, b.id, who.email, "dismissed", "Dismissed" + (b.note ? ": " + clip(b.note, 300) : ""))]);
      return json({ success: true });
    }
    return json({ success: false, message: "Unknown action." }, 400);
  }

  async function teamStats(db, cfg) {
    const since = addDays(cairoToday(), -30), nowMs = Date.now();
    const rows = ((await db.prepare("SELECT acm, status, created_at, fb_at, impact FROM cm3a_cases WHERE status IN ('open','actioned') OR closed_at >= ?").bind(since).all()).results || []);
    const outs = ((await db.prepare("SELECT acm, act, reason, outcome, status FROM cm3a_outcomes WHERE at >= ?").bind(addDays(cairoToday(), -90)).all()).results || []);
    const per = new Map(), get = (k) => { k = k || "Unassigned"; let a = per.get(k); if (!a) { a = { acm: k, open: 0, overdue: 0, actioned: 0, resolved: 0, improved: 0, notImproved: 0, cleared: 0, impactOpen: 0, hoursToAct: [] }; per.set(k, a); } return a; };
    rows.forEach((c) => {
      const a = get(c.acm);
      if (c.status === "open") { a.open++; a.impactOpen += c.impact || 0; if ((nowMs - Date.parse(c.created_at)) / 36e5 > cfg.overdueHours) a.overdue++; }
      else if (c.status === "actioned") a.actioned++;
      else if (c.status === "cleared") a.cleared++;
      if (c.fb_at) a.hoursToAct.push((Date.parse(c.fb_at) - Date.parse(c.created_at)) / 36e5);
    });
    const acts = new Map(), reasons = new Map();
    outs.forEach((o) => {
      const a = get(o.acm); if (o.status === "resolved") a.resolved++; else if (o.status === "improved") a.improved++; else a.notImproved++;
      const worked = o.status === "resolved" || o.status === "improved";
      [[acts, o.act || "—"], [reasons, o.reason || "—"]].forEach(([m, k]) => { let x = m.get(k); if (!x) { x = { name: k, done: 0, worked: 0 }; m.set(k, x); } x.done++; if (worked) x.worked++; });
    });
    const median = (l) => { if (!l.length) return null; const s = l.slice().sort((a, b) => a - b); return Math.round(s[Math.floor(s.length / 2)]); };
    const fin = (m) => Array.from(m.values()).map((x) => Object.assign(x, { rate: x.done ? Math.round(x.worked / x.done * 100) : null })).sort((a, b) => b.done - a.done);
    return {
      acms: Array.from(per.values()).map((a) => { const o = Object.assign({}, a, { impactOpen: Math.round(a.impactOpen), medianHoursToAct: median(a.hoursToAct) }); delete o.hoursToAct; return o; }).sort((a, b) => b.open - a.open),
      actions: fin(acts), reasons: fin(reasons)
    };
  }

  return { isCm3aAction: (a) => ACTIONS.indexOf(a) >= 0, handle, scheduled, run };
}
