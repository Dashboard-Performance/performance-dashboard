// =============================================================================
// v1.18.26 — Portal targets: the merchant's ACM can change the monthly Merchant Target (Target Placed · Target GMV)
// that THE MERCHANT sees in the merchant portal. Portal only: the staff dashboard keeps reading the uploaded targets
// (targets:merchants.<month>) and never sees these changes.
//   • A change is for ONE month (the current Cairo month); next month the merchant sees the uploaded target again.
//   • Who can change a merchant: its ACM (the merchant's ACC_MANAGER in the Merchant query = the user's ACM in Users & Roles),
//     Admin / Country Manager for every merchant.
// Storage: KV "portal:mtgt:<YYYY-MM>" = { "<merchantId>": { placed, gmv, note, by, at } }
// Actions:
//   ptList  (staff)         → the month's merchants the caller can change: uploaded target + the portal change
//   ptSave  (staff, POST)   → { mid, placed, gmv, note } sets the change · { mid, clear: true } removes it
//   getPortalTargetOverrides (X-Service-Key, the merchant portal) → { month, overrides }
// =============================================================================
import { whoIs } from "./loop-api.js";
import { normAcm, cairoToday, streamCsv, colFinder } from "./loop.js";

const MERCHANT_ONLY_GID = "7100000001";
const ACTIONS = ["ptList", "ptSave", "getPortalTargetOverrides"];
const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const cellText = (c) => (c == null ? "" : typeof c === "object" ? String(c.f != null ? c.f : c.v != null ? c.v : "") : String(c));
const cellNum = (c) => { const v = c && typeof c === "object" ? (c.v != null ? c.v : c.f) : c; const n = parseFloat(String(v == null ? "" : v).replace(/[,\s]/g, "")); return Number.isFinite(n) ? n : 0; };

// The uploaded "Merchant Targets" file (same reading as the portal's parseTargets): TAGER_ID · name · … GMV … Placed …
export function parseMerchantTargets(payload) {
  const rows = (payload && payload.table && payload.table.rows) || [], out = {};
  let col = null;
  const norm = (c) => cellText(c).trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  for (const r of rows) {
    const c = (r && r.c) || []; if (!c.length) continue;
    const id = cellText(c[0]).trim().replace(/\.0+$/, ""); if (!id) continue;
    const key = id.toLowerCase().replace(/[\s_]+/g, "");
    if (key === "tagerid" || key === "merchantid" || key === "id") {
      const m = { gmv: -1, placed: -1, acm: -1 };
      c.forEach((cell, i) => { const h = norm(cell); if (h.includes("gmv")) m.gmv = i; else if (h.includes("placed")) m.placed = i; else if (h === "acm" || h === "acc manager") m.acm = i; });
      if (m.gmv >= 0 && m.placed >= 0) col = m;
      continue;
    }
    let g, pl;
    if (col) { g = col.gmv; pl = col.placed; } else if (c.length >= 5) { g = 3; pl = 4; } else { g = 2; pl = 3; }
    out[id] = { gmv: cellNum(c[g]), placed: cellNum(c[pl]), name: cellText(c[1]).trim(), acm: col && col.acm >= 0 ? cellText(c[col.acm]).trim() : "" };
  }
  return out;
}

export function createPortalTargets(H) {
  // H = { jsonResponse, staffSession, staffGateOn, accessCfg, metabaseResponse, serviceOk, isOwner }
  const json = H.jsonResponse;
  const key = (month) => "portal:mtgt:" + month;
  const month0 = () => cairoToday().slice(0, 7);
  let acmCache = { at: 0, m: null };
  async function acms(env) {
    if (acmCache.m && Date.now() - acmCache.at < 10 * 60e3) return acmCache.m;
    const m = new Map();
    const res = await H.metabaseResponse(env, MERCHANT_ONLY_GID);
    await streamCsv(res, (h) => {
      const f = colFinder(h), it = f(["TAGER_ID"]), ia = f(["ACC_MANAGER", "ACM"]), iname = f(["TAGER_NAME", "MERCHANT_NAME"]);
      return (c) => { const t = String(c[it] || "").trim().replace(/\.0+$/, ""); if (!t || m.has(t)) return; m.set(t, { acm: String(c[ia] || "").trim(), name: iname >= 0 ? String(c[iname] || "").trim() : "" }); };
    });
    acmCache = { at: Date.now(), m };
    return m;
  }
  async function readOv(env, month) { try { return JSON.parse((await env.SYNC_CACHE.get(key(month))) || "{}") || {}; } catch (e) { return {}; } }
  async function readUpload(env, month) { try { return parseMerchantTargets(JSON.parse((await env.SYNC_CACHE.get("targets:merchants." + month)) || "null")); } catch (e) { return {}; } }
  async function body(request) { try { return JSON.parse(await request.text()); } catch (e) { return null; } }

  async function handle(action, request, url, env) {
    if (action === "getPortalTargetOverrides") {
      if (!(await H.serviceOk(request, env))) return json({ success: false, message: "Service key required." }, 403);
      const month = url.searchParams.get("month") || "";
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ success: false, message: "month=YYYY-MM is required." }, 400);
      return json({ success: true, month, overrides: await readOv(env, month) });
    }
    const s = await H.staffSession(request, url, env, action);
    if (!s || s.pending) return json({ success: false, code: "staff_auth", message: "Please sign in again." }, 401);
    const who = whoIs(await H.accessCfg(env), s.e, s.r, H);
    if (who.inactive) return json({ success: false, message: "Your account is inactive." }, 403);
    if (!who.isAdmin && !who.acm) return json({ success: false, message: "Only the merchant's account manager (or Admin) can change portal targets. Your user has no ACM set in Users & Roles." }, 403);
    const month = month0();
    let A;
    try { A = await acms(env); } catch (e) { return json({ success: false, message: "Could not read the merchants' ACMs: " + ((e && e.message) || e) }, 502); }
    const up0 = await readUpload(env, month);
    const acmOf = (mid) => (A.get(mid) || {}).acm || (up0[mid] || {}).acm || "";
    const mine = (mid) => who.isAdmin || (!!who.acm && normAcm(acmOf(mid)) === who.acm);

    if (action === "ptList") {
      const up = up0, ov = await readOv(env, month);
      const ids = new Set(Object.keys(up).concat(Object.keys(ov)));
      if (!who.isAdmin) A.forEach((v, id) => { if (normAcm(v.acm) === who.acm) ids.add(id); });   // an ACM sees all of their merchants
      const rows = [];
      ids.forEach((id) => {
        if (!mine(id)) return;
        const u = up[id] || null, a = A.get(id) || {};
        rows.push({ id, name: (u && u.name) || a.name || "", acm: acmOf(id), placed: u ? u.placed : null, gmv: u ? u.gmv : null, ov: ov[id] || null });
      });
      rows.sort((x, y) => (y.ov ? 1 : 0) - (x.ov ? 1 : 0) || (y.placed || 0) - (x.placed || 0));
      return json({ success: true, month, me: { isAdmin: who.isAdmin, acm: who.acmLabel }, uploaded: Object.keys(up).length > 0, rows });
    }
    if (action === "ptSave") {
      if (request.method !== "POST") return json({ success: false, message: "POST required." }, 405);
      const b = await body(request); if (!b) return json({ success: false, message: "Bad request." }, 400);
      const mid = clip(b.mid, 20).replace(/\.0+$/, "");
      if (!/^\d+$/.test(mid)) return json({ success: false, message: "Merchant ID must be a number." }, 400);
      if (!mine(mid)) return json({ success: false, message: "Merchant " + mid + " is not one of your merchants." }, 403);
      const ov = await readOv(env, month);
      if (b.clear) delete ov[mid];
      else {
        const placed = +b.placed, gmv = +b.gmv;
        if (!(Number.isFinite(placed) && placed >= 0 && placed <= 1e7) || !(Number.isFinite(gmv) && gmv >= 0 && gmv <= 1e11)) return json({ success: false, message: "Enter Target Placed and Target GMV as numbers (0 or more)." }, 400);
        ov[mid] = { placed: Math.round(placed), gmv: Math.round(gmv), note: clip(b.note, 300), by: who.email, at: new Date().toISOString() };
      }
      await env.SYNC_CACHE.put(key(month), JSON.stringify(ov), { expirationTtl: 400 * 86400 });
      return json({ success: true, month, mid, ov: ov[mid] || null });
    }
    return json({ success: false, message: "Unknown action." }, 400);
  }
  return { isAction: (a) => ACTIONS.indexOf(a) >= 0, handle };
}
