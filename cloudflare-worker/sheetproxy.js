// =============================================================================
// v1.18.25 — Sheet proxy. The dashboard's Google Sheet (SHEET_ID) is "Restricted" now: nobody can open it by link,
// so neither the Worker nor the browser can read it straight from docs.google.com any more.
// Every read goes through Apps Script (action "sheet_proxy", signed in as the sheet owner, checked with SERVICE_KEY):
//   • Worker code: sheetText / sheetResponse (WareHouse stock, Debundle map, Incentive Merchants, Provision list, …)
//   • Browser:     GET ?action=sheetGviz&gid=…&tq=…  (staff sign-in required) — the same gviz JSON the page used to get by JSONP,
//                  kept 5 minutes in KV so many people opening the dashboard do not all hit Apps Script.
// The Users tab (passwords) is blocked in Apps Script; only "select A,B,D" (name, email, role) is allowed.
// =============================================================================

const CACHE_TTL_S = 300;                 // 5 min
const CACHE_MAX_BYTES = 20 * 1024 * 1024; // KV values are capped at 25 MB

export async function sheetText(env, o) {
  o = o || {};
  if (!env.APPS_SCRIPT_URL) throw new Error("APPS_SCRIPT_URL is not set on the Worker");
  const body = { action: "sheet_proxy", serviceKey: env.SERVICE_KEY || "", gid: String(o.gid || ""), tq: o.tq || "", out: o.out === "csv" ? "csv" : "json", mode: o.mode === "export" ? "export" : "gviz" };
  const r = await fetch(env.APPS_SCRIPT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), redirect: "follow" });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (!j) throw new Error("Apps Script did not answer the sheet read (HTTP " + r.status + ") — is the new Code.gs deployed?");
  if (j.success !== true) throw new Error("Sheet read failed (gid " + body.gid + "): " + (j.message || j.error || "unknown error"));
  return String(j.text == null ? "" : j.text);
}

// A Response with the text, for code written around fetch() (streamCsv, r.text(), r.json() …)
export async function sheetResponse(env, gid, o) {
  o = Object.assign({}, o || {}, { gid });
  const t = await sheetText(env, o);
  const csv = o.mode === "export" || o.out === "csv";
  return new Response(t, { status: 200, headers: { "Content-Type": csv ? "text/csv; charset=utf-8" : "application/json; charset=utf-8" } });
}

// gviz "out:json" answer → the JSON inside setResponse(…), with Date(…) values turned into strings so JSON.parse works
export function gvizInner(text) {
  const m = String(text || "").match(/setResponse\(([\s\S]*)\);?\s*$/);
  if (!m) throw new Error("Unexpected answer from Google Sheets (no setResponse)");
  return m[1].replace(/"v":(?:new )?Date\(([^)]*)\)/g, (x, inner) => '"v":"Date(' + inner + ')"');
}

async function sha1(s) {
  const b = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

// GET ?action=sheetGviz&gid=<gid>[&tq=<gviz query>][&fresh=1]  — the browser's replacement for the gviz JSONP read.
// deps = { staffGateOn, staffSession, corsHeaders }
export async function handleSheetGviz(request, url, env, deps) {
  const headers = deps.corsHeaders();
  const fail = (status, obj) => new Response(JSON.stringify(Object.assign({ success: false }, obj)), { status, headers });
  if (deps.staffGateOn(env)) {
    const s = await deps.staffSession(request, url, env, "sheetGviz");
    if (!s) return fail(401, { code: "staff_auth", message: "Please sign in again." });
    if (s.pending) return fail(403, { message: "Your access is waiting for approval." });
  }
  const gid = String(url.searchParams.get("gid") || "").replace(/\D/g, "");
  const tq = String(url.searchParams.get("tq") || "").slice(0, 4000);
  if (!gid) return fail(400, { message: "gid is required." });
  const key = "sg:" + gid + ":" + (tq ? await sha1(tq) : "all");
  if (url.searchParams.get("fresh") !== "1") {
    const hit = await env.SYNC_CACHE.get(key);
    if (hit) return new Response(hit, { headers });
  }
  let inner;
  try { inner = gvizInner(await sheetText(env, { gid, tq, out: "json" })); }
  catch (e) {
    // a stale copy is better than nothing when Apps Script hiccups
    const old = await env.SYNC_CACHE.get(key + ":last");
    if (old) return new Response(old, { headers });
    return fail(502, { message: (e && e.message) || String(e) });
  }
  if (inner.length < CACHE_MAX_BYTES && !/"status"\s*:\s*"error"/.test(inner.slice(0, 400))) {
    await Promise.all([
      env.SYNC_CACHE.put(key, inner, { expirationTtl: CACHE_TTL_S }),
      env.SYNC_CACHE.put(key + ":last", inner, { expirationTtl: 7 * 86400 })
    ]).catch(() => {});
  }
  return new Response(inner, { headers });
}

// -----------------------------------------------------------------------------
// v1.18.25 — Merchant portal: its Worker reads a few tabs of the private sheet HERE (X-Service-Key, the key it already uses
// for getPortalTargets). Only these tabs and only these columns can ever leave — never CM3 / PPM / margin / price / profit.
// GET ?action=portalSheet&gid=<gid>&tq=<gviz query>  →  CSV
export const PORTAL_SHEET_RULES = {
  "444785453": "ABDJKPQRW", // Metabase Performance: date · merchant · SKU · placed/confirmed orders · placed/confirmed/delivered pieces · delivered GMV (never MERCH_MARGIN)
  "1780730573": "ABCEF",    // SKU's: SKU · name · stock · category · availability (never price / profit / CR / DR)
  "1409034448": "ACDFH",    // demand-inv: product · is bundle · single · quantity · stock
  "1548963809": "ABCDEFG",  // Incentives_Merchants: the merchant's own incentive row
  "620123165": "ACH"        // segmentation archive: month · merchant · confirmed orders
};
const TQ_WORDS = new Set(["select", "where", "and", "or", "not", "date", "group", "by", "sum", "max", "min", "count", "order", "asc", "desc", "limit", "is", "null"]);
export function portalTqOk(gid, tq) {
  const cols = PORTAL_SHEET_RULES[String(gid)];
  const q = String(tq || "").trim();
  if (!cols || !q || q.length > 3000) return false;
  if (!/^[A-Za-z0-9\s,()=<>'\-.:]+$/.test(q)) return false;          // no "*", no back-ticks, no double quotes
  const bare = q.replace(/'[^']*'/g, " ");                               // dates / strings in quotes are values, not columns
  if (!/^\s*select\s/i.test(bare)) return false;
  const words = bare.match(/[A-Za-z]+/g) || [];
  for (const w of words) {
    if (TQ_WORDS.has(w)) continue;                                        // keywords: lower-case only
    if (w.length === 1 && w === w.toUpperCase() && cols.indexOf(w) >= 0) continue;   // an allowed column
    return false;                                                         // anything else (other columns, LABEL, FORMAT, upper-case keywords …)
  }
  return true;
}
export async function handlePortalSheet(request, url, env, deps) {
  const headers = Object.assign({}, deps.corsHeaders(), { "Content-Type": "text/csv; charset=utf-8" });
  if (!(await deps.serviceOk(request, env))) return new Response("Service key required.", { status: 403, headers });
  const gid = String(url.searchParams.get("gid") || ""), tq = String(url.searchParams.get("tq") || "");
  if (!portalTqOk(gid, tq)) return new Response("Not allowed for the portal: gid " + gid.slice(0, 20), { status: 403, headers });
  try { return new Response(await sheetText(env, { gid, tq, out: "csv" }), { headers }); }
  catch (e) { return new Response((e && e.message) || String(e), { status: 502, headers }); }
}
