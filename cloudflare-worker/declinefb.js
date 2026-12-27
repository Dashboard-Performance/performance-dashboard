// =============================================================================
// v1.18.30 — DECLINE MATCHES feedback, kept inside the system (no more Google Sheet).
//
//   One record per decline day × match (merchant || SKU). Three feedback parts:
//     acm        — the merchant's ACM writes first (Admin can always write). When the problem is on another team's side the ACM
//                  (or Admin) assigns the match to Commercial and/or Supply Chain.
//     commercial — written by a user whose role contains "Commercial" (or Admin), only when the match is assigned to Commercial.
//     supply     — written by a user whose role contains "Supply" (or Admin), only when the match is assigned to Supply Chain.
//   A saved part is locked for everyone except Admin (same rule as the old sheet). Assignments can be added later by the ACM / Admin.
//
//   GET  ?action=dfbList&day=YYYY-MM-DD            → { me, items:{ key → record } }       (the day's records)
//   GET  ?action=dfbPending                         → { me, items:[…] }                    (assigned, not answered yet, last 45 days)
//   GET  ?action=dfbExport&from=YYYY-MM-DD&to=…     → { items:[…] }                        (every record of the range, every team)
//   POST ?action=dfbSave   { day, key, row:{…match numbers}, part:"acm"|"commercial"|"supply", text, assign:{commercial,supply} }
//   POST ?action=dfbAssign { day, key, row, assign:{commercial,supply} }
//
// Storage: D1 (LOOP_DB), table dfb_items (created on first use).
// =============================================================================
import { whoIs } from "./loop-api.js";
import { normAcm, cairoToday, addDays } from "./loop.js";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS dfb_items (
    day TEXT NOT NULL, mkey TEXT NOT NULL, sku TEXT, sku_name TEXT, merchant_id TEXT, merchant_name TEXT, acm TEXT,
    basis TEXT, lm_avg REAL, d7_avg REAL, base REAL, y REAL, drop_pcs REAL, lost_gmv REAL, cause TEXT, stock REAL, locked REAL,
    acm_fb TEXT, acm_by TEXT, acm_at TEXT,
    assign_com INTEGER DEFAULT 0, assign_sc INTEGER DEFAULT 0, assigned_by TEXT, assigned_at TEXT,
    com_fb TEXT, com_by TEXT, com_at TEXT, sc_fb TEXT, sc_by TEXT, sc_at TEXT,
    created_at TEXT, updated_at TEXT, PRIMARY KEY (day, mkey))`,
  "CREATE INDEX IF NOT EXISTS dfb_items_day ON dfb_items(day)",
  // v1.18.32 — one tracking row per match (merchant || SKU): what the ACM decided on the last feedback.
  //   status follow = "Will scale again" → kept out of the daily list until follow_on, then back for a follow-up feedback;
  //   status closed = "Won't scale" → kept out of the list until the match works again (the page checks that);
  //   status resolved = stopped tracking (reopened by the ACM / Admin, or a new decline after it worked again).
  `CREATE TABLE IF NOT EXISTS dfb_track (
    mkey TEXT PRIMARY KEY, sku TEXT, sku_name TEXT, merchant_id TEXT, merchant_name TEXT, acm TEXT,
    status TEXT, outcome TEXT, decided_day TEXT, follow_on TEXT, base_at REAL, y_at REAL, drop_at REAL,
    fb_text TEXT, fb_by TEXT, fb_at TEXT, rounds INTEGER DEFAULT 0, note TEXT, created_at TEXT, updated_at TEXT)`
];
export const DFB_OUTCOMES = { scale: "Will scale again", stop: "Won't scale" };
let ready = false;
async function ensure(db) { if (ready) return; for (const q of SCHEMA) await db.prepare(q).run(); ready = true; }
const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, n);
const numOr = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));
export const isCommercial = (who) => /commercial/i.test(String((who && who.role) || ""));
export const isSupply = (who) => /supply/i.test(String((who && who.role) || ""));
export function canWritePart(rec, who, part) {
  if (!who) return false;
  if (who.isAdmin) return true;
  if (part === "acm") return !!who.acm && normAcm(rec.acm) === who.acm;
  if (part === "commercial") return !!rec.assign_com && isCommercial(who);
  if (part === "supply") return !!rec.assign_sc && isSupply(who);
  return false;
}
export function canAssign(rec, who) { return !!who && (who.isAdmin || (!!who.acm && normAcm(rec.acm) === who.acm)); }
const PART = { acm: ["acm_fb", "acm_by", "acm_at"], commercial: ["com_fb", "com_by", "com_at"], supply: ["sc_fb", "sc_by", "sc_at"] };

export function createDeclineFeedback(H) {
  // H = { jsonResponse, staffSession, staffGateOn, accessCfg, isOwner }
  const json = H.jsonResponse;
  const ACTIONS = ["dfbList", "dfbPending", "dfbExport", "dfbSave", "dfbAssign", "dfbSnapshot", "dfbTrack", "dfbTrackSet"];
  async function me(request, url, env, action) {
    const s = await H.staffSession(request, url, env, action);
    if (!s || s.pending) return null;
    return whoIs(await H.accessCfg(env), s.e, s.r, H);
  }
  async function body(request) { try { return JSON.parse(await request.text()); } catch (e) { return null; } }
  const meOut = (who) => ({ email: who.email, acm: who.acmLabel, role: who.role, isAdmin: who.isAdmin, commercial: isCommercial(who), supply: isSupply(who) });
  // the match numbers are saved with the record (first save wins; later saves keep them)
  function snap(row) {
    row = row || {};
    return [clip(row.skuId, 60), clip(row.skuName, 200), clip(row.merchantId, 40), clip(row.merchantName, 200), clip(row.acm, 80), clip(row.basis, 30),
      numOr(row.lmAvg), numOr(row.d7Avg), numOr(row.base), numOr(row.y), numOr(row.drop), numOr(row.lostGmv), clip(row.cause, 80), numOr(row.stock), numOr(row.locked)];
  }
  async function getRec(db, day, key) { return db.prepare("SELECT * FROM dfb_items WHERE day=? AND mkey=?").bind(day, key).first(); }
  async function upsertBase(db, day, key, row) {
    const now = new Date().toISOString(), s = snap(row);
    await db.prepare(`INSERT INTO dfb_items (day, mkey, sku, sku_name, merchant_id, merchant_name, acm, basis, lm_avg, d7_avg, base, y, drop_pcs, lost_gmv, cause, stock, locked, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(day, mkey) DO NOTHING`).bind(day, key, ...s, now, now).run();
    return getRec(db, day, key);
  }
  function decorate(r, who) {
    const o = Object.assign({}, r);
    o.canAcm = canWritePart(r, who, "acm") && (!r.acm_at || who.isAdmin);
    o.canCommercial = canWritePart(r, who, "commercial") && (!r.com_at || who.isAdmin);
    o.canSupply = canWritePart(r, who, "supply") && (!r.sc_at || who.isAdmin);
    o.canAssign = canAssign(r, who);
    return o;
  }

  async function handle(action, request, url, env) {
    if (H.staffGateOn && !H.staffGateOn(env)) return json({ success: false, message: "Decline feedback needs staff sign-in (STAFF_SESSION_SECRET on the Worker)." }, 503);
    const who = await me(request, url, env, action);
    if (!who) return json({ success: false, code: "staff_auth", message: "Please sign in again." }, 401);
    if (who.inactive) return json({ success: false, message: "Your account is inactive." }, 403);
    const db = env.LOOP_DB;
    if (!db) return json({ success: false, message: "The database (D1 binding LOOP_DB) is not set up on the Worker." }, 503);
    await ensure(db);

    if (action === "dfbList") {
      const day = url.searchParams.get("day") || "";
      if (!isDay(day)) return json({ success: false, message: "day=YYYY-MM-DD is required." }, 400);
      const rows = (await db.prepare("SELECT * FROM dfb_items WHERE day=?").bind(day).all()).results || [];
      const items = {}; rows.forEach((r) => { items[r.mkey] = decorate(r, who); });
      return json({ success: true, me: meOut(who), day, items });
    }
    if (action === "dfbPending") {
      const since = addDays(cairoToday(), -45);
      const rows = (await db.prepare("SELECT * FROM dfb_items WHERE day >= ? AND ((assign_com=1 AND (com_at IS NULL OR com_at='')) OR (assign_sc=1 AND (sc_at IS NULL OR sc_at=''))) ORDER BY day DESC, drop_pcs DESC LIMIT 1000").bind(since).all()).results || [];
      return json({ success: true, me: meOut(who), items: rows.map((r) => decorate(r, who)) });
    }
    // v1.18.31 — every decline match of the day is stored (numbers only, no feedback) so the export lists all of them,
    // with or without feedback. Any signed-in staff member's page sends it; the first copy of a match wins.
    if (action === "dfbSnapshot") {
      if (request.method !== "POST") return json({ success: false, message: "POST only." }, 405);
      const b = await body(request);
      if (!b || !isDay(b.day) || !Array.isArray(b.rows)) return json({ success: false, message: "Bad request." }, 400);
      if (b.day < addDays(cairoToday(), -3) || b.day > cairoToday()) return json({ success: false, message: "Only the last few days can be stored." }, 409);
      const now = new Date().toISOString(), list = b.rows.slice(0, 3000).filter((x) => x && x.key && x.row);
      const stmt = db.prepare(`INSERT INTO dfb_items (day, mkey, sku, sku_name, merchant_id, merchant_name, acm, basis, lm_avg, d7_avg, base, y, drop_pcs, lost_gmv, cause, stock, locked, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(day, mkey) DO NOTHING`);
      for (let i = 0; i < list.length; i += 100) {
        await db.batch(list.slice(i, i + 100).map((x) => stmt.bind(b.day, clip(x.key, 120), ...snap(x.row), now, now)));
      }
      // v1.18.39 — a follow-up that is due comes back with the teams it was assigned to last time (Commercial / Supply Chain),
      // so they see it again without the ACM assigning it again. Only a record with no assignment yet is touched.
      const keys = new Set(list.map((x) => clip(x.key, 120)));
      const due = new Set();
      const trs = (await db.prepare("SELECT mkey, follow_on, decided_day FROM dfb_track WHERE status='follow'").all()).results || [];
      trs.forEach((t) => { if (t.follow_on && t.follow_on <= b.day && t.decided_day < b.day && keys.has(t.mkey)) due.add(t.mkey); });
      const tracked = new Set(((await db.prepare("SELECT mkey FROM dfb_track").all()).results || []).map((r) => r.mkey));
      const legacy = (await db.prepare("SELECT mkey, MAX(day) AS d FROM dfb_items WHERE day >= ? AND day < ? AND acm_at IS NOT NULL AND acm_at <> '' GROUP BY mkey").bind(addDays(b.day, -7), b.day).all()).results || [];
      legacy.forEach((r) => { if (!tracked.has(r.mkey) && keys.has(r.mkey) && addDays(r.d, 3) <= b.day) due.add(r.mkey); });
      let carried = 0;
      for (const k of due) {
        const prev = await db.prepare("SELECT day, assign_com, assign_sc FROM dfb_items WHERE mkey=? AND day<? AND (assign_com=1 OR assign_sc=1) ORDER BY day DESC LIMIT 1").bind(k, b.day).first();
        if (!prev) continue;
        const cur = await getRec(db, b.day, k);
        if (!cur || cur.assign_com || cur.assign_sc) continue;
        await db.prepare("UPDATE dfb_items SET assign_com=?, assign_sc=?, assigned_by=?, assigned_at=?, updated_at=? WHERE day=? AND mkey=?")
          .bind(prev.assign_com ? 1 : 0, prev.assign_sc ? 1 : 0, "follow-up (assigned on " + prev.day + ")", now, now, b.day, k).run();
        carried++;
      }
      return json({ success: true, day: b.day, stored: list.length, carried });
    }
    // v1.18.32 — the follow-up / closed list. Feedback saved before v1.18.32 has no outcome: a match whose ACM feedback is from the
    // last 7 days and has no tracking row counts as "follow" with a follow-up 3 days after that feedback's decline day.
    if (action === "dfbTrack") {
      const rows = (await db.prepare("SELECT * FROM dfb_track WHERE status IN ('follow','closed')").all()).results || [];
      const have = new Set(((await db.prepare("SELECT mkey FROM dfb_track").all()).results || []).map((r) => r.mkey));
      const old = (await db.prepare("SELECT * FROM dfb_items WHERE day >= ? AND acm_at IS NOT NULL AND acm_at <> '' ORDER BY day DESC").bind(addDays(cairoToday(), -7)).all()).results || [];
      const seen = new Set();
      old.forEach((r) => {
        if (have.has(r.mkey) || seen.has(r.mkey)) return; seen.add(r.mkey);
        rows.push({ mkey: r.mkey, sku: r.sku, sku_name: r.sku_name, merchant_id: r.merchant_id, merchant_name: r.merchant_name, acm: r.acm, status: "follow", outcome: "",
          decided_day: r.day, follow_on: addDays(r.day, 3), base_at: r.base, y_at: r.y, drop_at: r.drop_pcs, fb_text: r.acm_fb, fb_by: r.acm_by, fb_at: r.acm_at, rounds: 1, legacy: 1 });
      });
      return json({ success: true, me: meOut(who), items: rows.map((r) => Object.assign({}, r, { canEdit: canAssign(r, who) })) });
    }
    if (action === "dfbTrackSet") {
      if (request.method !== "POST") return json({ success: false, message: "POST only." }, 405);
      const b = await body(request);
      if (!b || !b.key || b.status !== "resolved") return json({ success: false, message: "Bad request." }, 400);
      const key = clip(b.key, 120), now = new Date().toISOString();
      let t = await db.prepare("SELECT * FROM dfb_track WHERE mkey=?").bind(key).first();
      const acm = t ? t.acm : clip(b.row && b.row.acm, 80);
      if (!canAssign({ acm }, who)) return json({ success: false, message: "Only the merchant's ACM or Admin can change this." }, 403);
      const note = clip(b.note || "Back to the daily list", 200) + " — " + who.email;
      if (t) await db.prepare("UPDATE dfb_track SET status='resolved', note=?, updated_at=? WHERE mkey=?").bind(note, now, key).run();
      else { const r = b.row || {}; await db.prepare("INSERT INTO dfb_track (mkey, sku, merchant_id, acm, status, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").bind(key, clip(r.skuId, 60), clip(r.merchantId, 40), acm, "resolved", note, now, now).run(); }
      return json({ success: true });
    }
    if (action === "dfbExport") {
      const to = isDay(url.searchParams.get("to")) ? url.searchParams.get("to") : cairoToday();
      const from = isDay(url.searchParams.get("from")) ? url.searchParams.get("from") : addDays(to, -30);
      const rows = (await db.prepare("SELECT * FROM dfb_items WHERE day >= ? AND day <= ? ORDER BY day DESC, drop_pcs DESC LIMIT 20000").bind(from, to).all()).results || [];
      return json({ success: true, from, to, items: rows });
    }
    if (action === "dfbSave" || action === "dfbAssign") {
      if (request.method !== "POST") return json({ success: false, message: "POST only." }, 405);
      const b = await body(request);
      if (!b || !isDay(b.day) || !b.key || !b.row) return json({ success: false, message: "Bad request." }, 400);
      if (b.day < addDays(cairoToday(), -60)) return json({ success: false, message: "That day is too old to change." }, 409);
      const key = clip(b.key, 120);
      let rec = await getRec(db, b.day, key);
      if (!rec) {
        // only someone who may write something on this match can create its record
        const probe = { acm: clip(b.row.acm, 80), assign_com: 0, assign_sc: 0 };
        if (!canWritePart(probe, who, "acm")) return json({ success: false, message: "The merchant's ACM writes the first feedback (or Admin)." }, 403);
        rec = await upsertBase(db, b.day, key, b.row);
      }
      const now = new Date().toISOString(), sets = [], args = [];
      let trackStmt = null;
      const want = b.assign || {};
      const addCom = want.commercial === true && !rec.assign_com, addSc = want.supply === true && !rec.assign_sc;
      const dropCom = want.commercial === false && rec.assign_com && !rec.com_at, dropSc = want.supply === false && rec.assign_sc && !rec.sc_at;
      if (addCom || addSc || dropCom || dropSc) {
        if (!canAssign(rec, who)) return json({ success: false, message: "Only the merchant's ACM or Admin can assign this match." }, 403);
        if (addCom) sets.push("assign_com=1"); if (dropCom) sets.push("assign_com=0");
        if (addSc) sets.push("assign_sc=1"); if (dropSc) sets.push("assign_sc=0");
        sets.push("assigned_by=?", "assigned_at=?"); args.push(who.email, now);
      }
      if (action === "dfbSave") {
        const part = PART[b.part] ? b.part : "";
        const text = clip(b.text, 2000);
        if (!part) return json({ success: false, message: "part must be acm, commercial or supply." }, 400);
        if (!text) return json({ success: false, message: "Write the feedback first." }, 400);
        const recNow = Object.assign({}, rec, addCom ? { assign_com: 1 } : {}, addSc ? { assign_sc: 1 } : {});
        if (!canWritePart(recNow, who, part)) {
          const msg = part === "acm" ? "Only the merchant's ACM (or Admin) writes this feedback." : part === "commercial" ? "This match is not assigned to Commercial, or your role is not Commercial." : "This match is not assigned to Supply Chain, or your role is not Supply Chain.";
          return json({ success: false, message: msg }, 403);
        }
        const [fCol, byCol, atCol] = PART[part];
        if (rec[atCol] && !who.isAdmin) return json({ success: false, locked: true, message: "Already submitted — locked.", existing: { text: rec[fCol], by: rec[byCol], at: rec[atCol] } }, 409);
        // v1.18.32 — the ACM says what happens next: "scale" (follow up on follow_on) or "stop" (closed until the match works again)
        if (part === "acm" && b.outcome != null) {
          if (!DFB_OUTCOMES[b.outcome]) return json({ success: false, message: "Choose: Will scale again / Won't scale." }, 400);
          let fon = null;
          if (b.outcome === "scale") {
            fon = isDay(b.followOn) ? b.followOn : addDays(b.day, 3);
            if (fon <= b.day) fon = addDays(b.day, 1);
            if (fon > addDays(b.day, 30)) fon = addDays(b.day, 30);
          }
          trackStmt = { outcome: b.outcome, fon, text };
        }
        sets.push(fCol + "=?", byCol + "=?", atCol + "=?"); args.push(text, who.email, now);
      }
      if (!sets.length) return json({ success: true, item: decorate(rec, who), unchanged: true });
      sets.push("updated_at=?"); args.push(now);
      await db.prepare("UPDATE dfb_items SET " + sets.join(", ") + " WHERE day=? AND mkey=?").bind(...args, b.day, key).run();
      let track = null;
      if (trackStmt) {
        const r = rec, st = trackStmt.outcome === "scale" ? "follow" : "closed";
        const prev = await db.prepare("SELECT rounds, decided_day FROM dfb_track WHERE mkey=?").bind(key).first();
        const rounds = prev ? ((prev.decided_day === b.day ? 0 : 1) + (prev.rounds || 0)) || 1 : 1;
        await db.prepare(`INSERT INTO dfb_track (mkey, sku, sku_name, merchant_id, merchant_name, acm, status, outcome, decided_day, follow_on, base_at, y_at, drop_at, fb_text, fb_by, fb_at, rounds, note, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(mkey) DO UPDATE SET sku=excluded.sku, sku_name=excluded.sku_name, merchant_id=excluded.merchant_id, merchant_name=excluded.merchant_name,
          acm=excluded.acm, status=excluded.status, outcome=excluded.outcome, decided_day=excluded.decided_day, follow_on=excluded.follow_on, base_at=excluded.base_at, y_at=excluded.y_at, drop_at=excluded.drop_at,
          fb_text=excluded.fb_text, fb_by=excluded.fb_by, fb_at=excluded.fb_at, rounds=excluded.rounds, note=NULL, updated_at=excluded.updated_at`)
          .bind(key, r.sku, r.sku_name, r.merchant_id, r.merchant_name, r.acm, st, trackStmt.outcome, b.day, trackStmt.fon, r.base, r.y, r.drop_pcs, trackStmt.text, who.email, now, rounds, null, now, now).run();
        track = await db.prepare("SELECT * FROM dfb_track WHERE mkey=?").bind(key).first();
      }
      return json({ success: true, item: decorate(await getRec(db, b.day, key), who), track });
    }
    return json({ success: false, message: "Unknown action." }, 400);
  }
  return { isDfbAction: (a) => ACTIONS.indexOf(a) >= 0, handle };
}
