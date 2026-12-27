// =============================================================================
// v1.18.6 — WAREHOUSE STOCK
// Replaces the dashboard's read of the SKU's tab (gid 1780730573) and the Apps Script read of the WareHouse tab.
//
// The WareHouse tab (gid 897709273) is an IMPORTRANGE of LocationMap!A2:F:
//   LOCATION · SKU_ID · PRODUCT_NAME · WAREHOUSE · Condition · TOTAL_COUNT
// The cron reads it every minute (v1.18.8) and keeps, per SKU_ID:
//   good    = Σ TOTAL_COUNT of the rows whose Condition is "Good item"   → the stock (singles); bundles = min(single ÷ qty) in the dashboard
//   damaged = Σ TOTAL_COUNT of the rows whose Condition is "Damaged box" → Purchase Plan "Repack" column
//
// GET ?action=warehouseStock        → { success, at (= when the stock last CHANGED), checkedAt (= last read), rows, goodRows, lastError, good:{sku:qty}, damaged:{sku:qty} }
// GET ?action=warehouseStock&live=1 → reads the tab now first
// GET ?action=warehouseStock&since=<at> → { success, unchanged: true, at } when the copy is still that one (v1.18.7 — tiny answer for the page's 2-min check)
// The KV copy is served; it is read live when missing or older than WH_FRESH_MS.
// A read with far fewer rows than the last good one (sheet half-recalculated) is not saved: the last good copy stays.
// =============================================================================
import { sheetText } from "./sheetproxy.js"; // v1.18.25 — the sheet is private
export const WH_GID = "897709273";
const WH_KV_KEY = "wh:stock:v1";
export const WH_EVERY_MIN = 1;   // v1.18.8 — every minute (the cron tick); only a real change makes a new version
const WH_FRESH_MS = 5 * 60 * 1000;   // v1.18.8 — a copy older than this is read live when asked
const WH_CHECKED_KEY = "wh:stock:checked";
const WH_MIN_ROWS_RATIO = 0.5;

export function whParseCsv(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = []; let row = [], field = "", i = 0, q = false; const n = text.length;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (q) {
      if (ch === 34) { if (text.charCodeAt(i + 1) === 34) { field += '"'; i += 2; continue; } q = false; i++; continue; }
      let j = text.indexOf('"', i); if (j === -1) j = n; field += text.slice(i, j); i = j; continue;
    }
    if (ch === 34) { q = true; i++; continue; }
    if (ch === 44) { row.push(field); field = ""; i++; continue; }
    if (ch === 10 || ch === 13) { row.push(field); field = ""; rows.push(row); row = []; if (ch === 13 && text.charCodeAt(i + 1) === 10) i++; i++; continue; }
    let j = i + 1; while (j < n) { const c = text.charCodeAt(j); if (c === 34 || c === 44 || c === 10 || c === 13) break; j++; }
    field += text.slice(i, j); i = j;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}
function whNum(v) { const x = parseFloat(String(v == null ? "" : v).replace(/[,\s]/g, "")); return Number.isFinite(x) ? x : 0; }

async function whFetchCsv(env) {
  if (!env.SHEET_ID) throw new Error("SHEET_ID env var is not configured in wrangler.toml");
  // export = the values exactly as shown in the tab (no gviz column-type guessing); gviz CSV only as a fallback
  // v1.18.25 — the sheet is private: both reads go through Apps Script (sheetproxy.js)
  const reads = [
    () => sheetText(env, { gid: WH_GID, mode: "export" }),
    () => sheetText(env, { gid: WH_GID, out: "csv", tq: "select *" })
  ];
  let lastErr = null;
  for (const read of reads) {
    try {
      const t = await read();
      if (/^\s*</.test(t)) throw new Error('got an HTML page (is the sheet shared with "anyone with the link"?)');
      return t;
    } catch (e) { lastErr = e; }
  }
  throw new Error("WareHouse tab could not be read: " + ((lastErr && lastErr.message) || lastErr));
}

export function whSummarise(csv) {
  const grid = whParseCsv(csv);
  if (!grid.length) throw new Error("WareHouse tab is empty");
  const head = grid[0].map((h) => String(h || "").trim().toUpperCase());
  const col = (names, fb) => { for (const nm of names) { const k = head.indexOf(nm); if (k >= 0) return k; } return fb; };
  const iSku = col(["SKU_ID", "SKU"], 1), iCond = col(["CONDITION", "STATE"], 4), iQty = col(["TOTAL_COUNT", "QTY", "QUANTITY"], 5);
  const startAt = (head.indexOf("SKU_ID") >= 0 || head.indexOf("CONDITION") >= 0 || head.indexOf("STATE") >= 0) ? 1 : 0;   // the tab keeps its header row
  const good = {}, damaged = {}; let rows = 0, goodRows = 0;
  for (let r = startAt; r < grid.length; r++) {
    const c = grid[r]; const sku = String(c[iSku] == null ? "" : c[iSku]).trim();
    if (!sku || sku.toUpperCase() === "SKU_ID") continue;
    rows++;
    const cond = String(c[iCond] == null ? "" : c[iCond]).trim().toLowerCase(), qty = whNum(c[iQty]);
    if (cond === "good item") { good[sku] = (good[sku] || 0) + qty; goodRows++; }
    else if (cond === "damaged box") damaged[sku] = (damaged[sku] || 0) + qty;
  }
  return { rows, goodRows, good, damaged };
}

// cheap fingerprint of the sums (FNV-1a over the sorted sku:qty pairs) — equal = nothing moved
function whHash(good, damaged) {
  let h = 0x811c9dc5;
  const feed = (str) => { for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } };
  Object.keys(good).sort().forEach((k) => feed(k + ":" + good[k] + ";"));
  feed("|");
  Object.keys(damaged).sort().forEach((k) => feed(k + ":" + damaged[k] + ";"));
  return h.toString(16);
}
async function whReadKv(env) { try { return JSON.parse((await env.SYNC_CACHE.get(WH_KV_KEY)) || "null"); } catch (e) { return null; } }

// Cron: every WH_EVERY_MIN minutes (force = read now).
// v1.18.8 — `at` is the VERSION: the time the stock last changed. A read with the same sums only stamps "checked"
// (one tiny KV write), so the page's every-minute question is answered "unchanged" until a SKU's stock really moves.
export async function refreshWarehouseStock(env, force) {
  if (!env.SYNC_CACHE) return { skipped: "no KV" };
  if (!force && new Date().getUTCMinutes() % WH_EVERY_MIN !== 0) return { skipped: "not this minute" };
  const prev = await whReadKv(env);
  const now = new Date().toISOString();
  try {
    const sum = whSummarise(await whFetchCsv(env));
    if (prev && prev.rows && sum.rows < prev.rows * WH_MIN_ROWS_RATIO) {
      prev.lastError = { at: now, message: "read only " + sum.rows + " rows (last good: " + prev.rows + ") — kept the last good copy" };
      await env.SYNC_CACHE.put(WH_KV_KEY, JSON.stringify(prev));
      return { ok: false, kept: true, rows: sum.rows };
    }
    const hash = whHash(sum.good, sum.damaged);
    await env.SYNC_CACHE.put(WH_CHECKED_KEY, now);
    if (prev && prev.hash === hash && !prev.lastError) return { ok: true, unchanged: true, at: prev.at };
    const doc = { at: (prev && prev.hash === hash) ? prev.at : now, hash, rows: sum.rows, goodRows: sum.goodRows, good: sum.good, damaged: sum.damaged };
    await env.SYNC_CACHE.put(WH_KV_KEY, JSON.stringify(doc));
    return { ok: true, changed: !prev || prev.hash !== hash, rows: sum.rows, skus: Object.keys(sum.good).length };
  } catch (e) {
    if (prev) { prev.lastError = { at: now, message: (e && e.message) || String(e) }; await env.SYNC_CACHE.put(WH_KV_KEY, JSON.stringify(prev)).catch(() => {}); }
    throw e;
  }
}

// For code inside the Worker (Command Loop): the KV copy, read live when it was not checked lately. null when nothing can be read.
async function whCheckedAt(env) { try { return (await env.SYNC_CACHE.get(WH_CHECKED_KEY)) || null; } catch (e) { return null; } }
export async function warehouseStock(env) {
  let doc = await whReadKv(env);
  const checked = await whCheckedAt(env);
  const last = Date.parse(checked || (doc && doc.at) || "") || 0;
  if (!doc || Date.now() - last > WH_FRESH_MS) {
    try { await refreshWarehouseStock(env, true); doc = await whReadKv(env); } catch (e) { console.error("[warehouseStock] live read failed:", e && e.message); }
  }
  return doc;
}

export async function handleWarehouseStock(url, env, jsonResponse) {
  let doc = null;
  if (url.searchParams.get("live") === "1") { try { await refreshWarehouseStock(env, true); } catch (e) {} doc = await whReadKv(env); }
  else doc = await warehouseStock(env);
  if (!doc || !doc.good) return jsonResponse({ success: false, message: "Warehouse stock is not available yet (the WareHouse tab could not be read)." }, 503);
  const checkedAt = (await whCheckedAt(env)) || doc.at;
  const since = url.searchParams.get("since");
  if (since && since === doc.at) return jsonResponse({ success: true, unchanged: true, at: doc.at, checkedAt, lastError: doc.lastError || null });
  return jsonResponse({ success: true, at: doc.at, checkedAt, rows: doc.rows || 0, goodRows: doc.goodRows || 0, lastError: doc.lastError || null, good: doc.good, damaged: doc.damaged || {} });
}

// Stock per product, the same way the sheet worked it out ('demand-inv'!H = MINIFS over the product's rows of single stock ÷ PRODUCT_QUANTITY).
// rows: [{ productId, singleId, qty }], good: { sku: qty }. Products not in the map are not returned (the sheet showed 0).
export function productStockFromGood(rows, good) {
  const out = new Map();
  for (const r of rows || []) {
    if (!r.productId || !r.singleId) continue;
    const g = (+(good && good[r.singleId]) || 0) / (r.qty || 1);
    out.set(r.productId, out.has(r.productId) ? Math.min(out.get(r.productId), g) : g);
  }
  return out;
}
