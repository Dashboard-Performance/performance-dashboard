// =============================================================================
// v1.18.29 — SURVEY & PO (Supply Chain). Open purchase-request lines of the app, read from the "APP DATA" tab of the Supply Chain ROP sheet.
//
// The purchase-request app (late-violet-9508.ibrahim-awad.workers.dev) is copied into "APP DATA" by its own script. The dashboard reads
// that tab through ITS Apps Script (action "app_data" in Code.gs, same route as every other private-sheet read), picks the columns BY HEADER
// NAME (so a column added or moved in the tab does not break the page) and keeps only the lines that are still open:
//   Waiting procurement reply · Waiting manager / commercial / budget approval (anything "Waiting …") · In transit · Arrived, to be received · Partially received
// Lines that are Received / Cancelled / Rejected / Not available are only counted (statusCounts), they are not sent to the page.
//
// GET ?action=appData            → { success, at, rows:[…], totalRows, statusCounts, missingHeaders, stale? }   (staff session required, like every data action)
// GET ?action=appData&fresh=1    → reads the tab now (otherwise a copy younger than APPDATA_FRESH_S is served)
// =============================================================================

const KV_KEY = "appdata:v2";   // v1.18.37 — v2 adds fcLines (every line, for the Forecast Model)
const APPDATA_FRESH_S = 90;   // a copy younger than this is served as it is

// header text (case-insensitive) → key of the row object sent to the page
const COLS = {
  "pr": "pr", "request no.": "reqNo", "sku": "sku", "description": "name", "requested qty": "reqQty", "category": "cat",
  "request type": "reqType", "order type": "orderType", "odoo number": "odoo", "requested on": "requestedOn", "requested by": "requestedBy",
  "status": "status", "buyer": "buyer", "availability": "availability", "available qty": "availQty", "unit price": "price", "total value": "total",
  "supplier": "supplier", "supplier code": "supplierCode", "payment terms": "terms", "down payment %": "dpPct", "down payment amount": "dpAmt",
  "procurement reply by": "procBy", "procurement reply on": "procOn", "manufacturing days": "mfgDays", "location": "location",
  "manager decision by": "managerBy", "manager decision on": "managerOn", "manager note": "managerNote",
  "commercial decision": "commercialDecision", "commercial decision on": "commercialOn", "commercial decision by": "commercialBy", "rejection reason": "rejReason",
  "budget approved on": "budgetOn", "eta": "eta", "first eta": "firstEta", "eta changes": "etaChanges", "eta sla": "etaSla",
  "first arrival (ata)": "ata", "last arrival": "lastArrival", "arrived qty": "arrivedQty", "received qty": "receivedQty", "rejected qty": "rejectedQty",
  "cancel reason": "cancelReason", "in transit qty": "toCome", "eta in transit": "etaTransit", "lt pending": "ltPending", "eta pending": "etaPending"
};
const NUM = new Set(["reqQty", "availQty", "price", "total", "dpPct", "dpAmt", "mfgDays", "etaChanges", "arrivedQty", "receivedQty", "rejectedQty", "toCome", "ltPending"]);
// Dates typed by the app are day/month/year (the sheet's own note: "J and AU are entered day/month/year"). The two formula columns the sheet
// builds itself (ETA in transit, ETA pending) display month/day/year because the file locale is US.
const DMY_TIME = new Set(["requestedOn", "procOn", "managerOn", "commercialOn", "budgetOn", "ata", "lastArrival"]);
const DMY_DATE = new Set(["eta", "firstEta"]);
const MDY_DATE = new Set(["etaTransit", "etaPending"]);

function pad(n) { return String(n).padStart(2, "0"); }
function numOf(v) { const x = parseFloat(String(v == null ? "" : v).replace(/[,\s]/g, "")); return Number.isFinite(x) ? x : null; }
// "16/12/2026 15:56" · "17/12/2026"  →  "2026-12-16T15:56" · "2026-12-17"   (Cairo wall-clock, no zone)
function isoFrom(str, order, withTime) {
  const m = String(str == null ? "" : str).trim().match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})(?:[ T]+(\d{1,2}):(\d{2}))?/);
  if (!m) return "";
  let a = +m[1], b = +m[2]; const y = +m[3];
  let d = order === "mdy" ? b : a, mo = order === "mdy" ? a : b;
  if (mo > 12 && d <= 12) { const t = d; d = mo; mo = t; }   // a day in the month slot: the other order was meant
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return "";
  const day = y + "-" + pad(mo) + "-" + pad(d);
  return withTime && m[4] != null ? day + "T" + pad(+m[4]) + ":" + m[5] : day;
}
const isOpenStatus = (s) => /^waiting/i.test(s) || /^(in transit|arrived, to be received|partially received)$/i.test(s);

export function appDataSummarise(header, rawRows) {
  const idx = {}, seen = new Set();
  (header || []).forEach((h, i) => { const k = COLS[String(h || "").trim().toLowerCase()]; if (k && idx[k] == null) { idx[k] = i; seen.add(k); } });
  const need = ["pr", "sku", "status", "reqQty", "availQty", "price", "odoo", "eta", "toCome", "etaTransit", "etaPending"];
  const missingHeaders = need.filter((k) => !seen.has(k));
  if (idx.pr == null || idx.sku == null || idx.status == null) throw new Error('The "APP DATA" tab has no PR / SKU / Status column (headers: ' + (header || []).slice(0, 8).join(" | ") + " …)");
  const statusCounts = {}, rows = [], fcLines = [];
  const cell = (r, k) => (idx[k] == null ? "" : r[idx[k]]);
  for (const r of rawRows || []) {
    const status = String(r[idx.status] == null ? "" : r[idx.status]).trim();
    statusCounts[status || "(blank)"] = (statusCounts[status || "(blank)"] || 0) + 1;
    // v1.18.37 — Forecast Model (supply known on the lock day): EVERY line, closed ones too ("Not available" replies are closed lines),
    // as a short array: [sku, status, availability, availQty, reqQty, requestedOn, procOn, budgetOn, ata, arrivedQty, toCome]
    const sku = String(cell(r, "sku") == null ? "" : cell(r, "sku")).trim();
    if (sku) fcLines.push([sku, status, String(cell(r, "availability") == null ? "" : cell(r, "availability")).trim(),
      numOf(cell(r, "availQty")), numOf(cell(r, "reqQty")), isoFrom(cell(r, "requestedOn"), "dmy", true), isoFrom(cell(r, "procOn"), "dmy", true),
      isoFrom(cell(r, "budgetOn"), "dmy", true), isoFrom(cell(r, "ata"), "dmy", true), numOf(cell(r, "arrivedQty")), numOf(cell(r, "toCome"))]);
    if (!isOpenStatus(status)) continue;
    const o = {};
    for (const k of Object.keys(idx)) {
      const v = r[idx[k]];
      if (NUM.has(k)) o[k] = numOf(v);
      else if (DMY_TIME.has(k)) o[k] = isoFrom(v, "dmy", true);
      else if (DMY_DATE.has(k)) o[k] = isoFrom(v, "dmy", false);
      else if (MDY_DATE.has(k)) o[k] = isoFrom(v, "mdy", false);
      else o[k] = String(v == null ? "" : v).trim();
    }
    o.status = status;
    rows.push(o);
  }
  return { rows, totalRows: (rawRows || []).length, statusCounts, missingHeaders, fcLines };
}

async function readAppsScript(env) {
  if (!env.APPS_SCRIPT_URL) throw new Error("APPS_SCRIPT_URL is not set on the Worker");
  const r = await fetch(env.APPS_SCRIPT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "app_data", serviceKey: env.SERVICE_KEY || "" }), redirect: "follow" });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (!j) throw new Error("Apps Script did not answer the APP DATA read (HTTP " + r.status + ") — is the new Code.gs deployed (New version)?");
  if (j.success !== true) throw new Error("APP DATA read failed: " + (j.message || "Unknown action — deploy the new Code.gs as a New version."));
  return j;
}

export async function handleAppData(request, url, env, jsonResponse) {
  if (!env.SYNC_CACHE) return jsonResponse({ success: false, message: "KV (SYNC_CACHE) is not bound." }, 503);
  const fresh = url.searchParams.get("fresh") === "1";
  let doc = null;
  try { doc = JSON.parse((await env.SYNC_CACHE.get(KV_KEY)) || "null"); } catch (e) {}
  const age = doc && doc.at ? (Date.now() - Date.parse(doc.at)) / 1000 : Infinity;
  if (doc && !fresh && age < APPDATA_FRESH_S) return jsonResponse(Object.assign({}, doc, { success: true, ageSec: Math.round(age) }));
  try {
    const j = await readAppsScript(env);
    const sum = appDataSummarise(j.header, j.rows);
    // an empty / half-recalculated tab must not wipe the last good copy
    if (doc && doc.totalRows > 20 && sum.totalRows < doc.totalRows * 0.5) throw new Error("the tab came back with " + sum.totalRows + " rows (last good: " + doc.totalRows + ") — kept the last good copy");
    doc = { at: new Date().toISOString(), tab: j.tab || "APP DATA", rows: sum.rows, totalRows: sum.totalRows, statusCounts: sum.statusCounts, missingHeaders: sum.missingHeaders, fcLines: sum.fcLines };
    await env.SYNC_CACHE.put(KV_KEY, JSON.stringify(doc)).catch(() => {});
    return jsonResponse(Object.assign({}, doc, { success: true, ageSec: 0 }));
  } catch (e) {
    if (doc) return jsonResponse(Object.assign({}, doc, { success: true, stale: true, ageSec: Math.round(age), error: (e && e.message) || String(e) }));
    return jsonResponse({ success: false, message: (e && e.message) || String(e) }, 502);
  }
}
