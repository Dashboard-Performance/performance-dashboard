// =============================================================================
// v1.18.42 — Merchant portal "Incentives Tracker" = the dashboard's Incentives Tracker (js/app.js prepareIncentiveFromUpload).
//   GET ?action=getPortalIncentives&month=YYYY-MM   (service key, server to server)
//   → { success, month, uploaded, lastDay, ndrFrom, ndrTo, rows:[{ id, name, target, prize, rate, tier, behavior,
//        placed, confirmed, delivered, lastActive, ndrPlaced, ndrDelivered }] }
//   Targets = the month's "Incentive Targets (merchants)" upload (KV targets:incentive.YYYY-MM), parsed like parseIncentiveTargetsUpload.
//   Actuals = Merchant Only (Metabase card "Merchants Daily Orders"): orders per merchant per day of the month (EGY).
//   NDR of a running month = delivered ÷ placed orders of the 7 days that end 5 days before the newest day of the month.
//   No CM3 / PPM / profit leaves this endpoint (the portal never gets them), so the 10%-of-CM3 payout cap stays a dashboard-only number.
// =============================================================================
export const INC_NDR_CUTOFF_DAYS = 5, INC_NDR_WINDOW_DAYS = 7, INC_DEFAULT_RATE = 7;
const EGY_EXTRA = new Set(["1160154"]);
// v1.18.43 — per-merchant changes agreed after the month's file was uploaded — SAME list as js/app.js INCENTIVE_OVERRIDES (test checks they match).
export const INCENTIVE_OVERRIDES = {
  "2026-12": { "73525": { target: 3000, rate: 10, perOrder: true, uncapped: true } }
};
export function applyIncOverrides(month, rows) {
  const ov = INCENTIVE_OVERRIDES[month]; if (!ov) return rows;
  rows = rows.slice();
  Object.keys(ov).forEach((id) => {
    const o = ov[id], i = rows.findIndex((r) => r.id === id), base = i >= 0 ? rows[i] : { id, name: "", tier: "", behavior: "" };
    const rate = o.rate || base.rate || INC_DEFAULT_RATE, target = o.target || base.target;
    const t = Object.assign({}, base, { target, rate, prize: target * rate, perOrder: !!o.perOrder, uncapped: !!o.uncapped });
    if (i >= 0) rows[i] = t; else rows.push(t);
  });
  return rows;
}   // js/app.js MERCHANT_ONLY_EGY_MERCHANTS
const incNum = (v) => { if (v == null) return NaN; if (typeof v === "number") return v; const t = String(v).replace(/[^0-9.\-]/g, ""); return t === "" || t === "-" ? NaN : Number(t); };

// same rules as js/app.js parseIncentiveTargetsUpload
export function parseIncTargets(payload) {
  const rows = (payload && payload.table && payload.table.rows) || [];
  const txt = (c) => (c == null ? "" : String(c.f != null && typeof c.v === "number" && String(c.f).indexOf("%") >= 0 ? c.f : (c.v != null ? c.v : c.f)).trim());
  const key = (h) => String(h || "").toUpperCase().replace(/[^A-Z0-9%]/g, "");
  let hi = -1; const ix = {};
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const cells = (rows[i].c || []).map(txt).map(key);
    const id = cells.findIndex((k) => k === "TAGERID" || k === "MERCHANTID" || k === "TAGER" || k === "ID");
    if (id >= 0) { hi = i; cells.forEach((k, j) => { if (k && ix[k] === undefined) ix[k] = j; }); break; }
  }
  if (hi < 0) return [];
  const find = (...tests) => { for (const k of Object.keys(ix)) for (const t of tests) if (t(k)) return ix[k]; return -1; };
  const cId = find((k) => k === "TAGERID" || k === "MERCHANTID" || k === "TAGER" || k === "ID");
  const cName = find((k) => k === "TAGERNAME" || k === "MERCHANTNAME" || k === "NAME");
  const cTarget = find((k) => k.indexOf("TARGET") === 0 && k.indexOf("SOURCE") < 0 && k.indexOf("MTD") < 0);
  const cPrize = find((k) => k.indexOf("PRIZE") === 0 && k.indexOf("IFACHIEVED") < 0, (k) => k.indexOf("PRIZE") === 0);
  const cRate = find((k) => k.indexOf("RATEUSED") === 0, (k) => k.indexOf("RATE") === 0 || k.indexOf("SPECIALRATE") === 0);
  const cBeh = find((k) => k === "BEHAVIOR" || k === "BEHAVIOUR"), cTier = find((k) => k === "TIER");
  const cPay = find((k) => k === "PAYOUTTYPE" || k === "TYPE"), cCap = find((k) => k === "CAP" || k === "CM3CAP" || k === "UNCAPPED");
  if (cId < 0 || cTarget < 0) return [];
  const out = [], seen = new Set();
  for (let i = hi + 1; i < rows.length; i++) {
    const c = rows[i].c || [], g = (j) => (j >= 0 ? txt(c[j]) : "");
    const id = g(cId).replace(/\.0+$/, ""); if (!/^\d+$/.test(id) || seen.has(id)) continue;
    const target = incNum(g(cTarget)); if (!(target > 0)) continue;
    seen.add(id);
    const rate = incNum(g(cRate)), prize = incNum(g(cPrize)), useRate = rate > 0 ? rate : INC_DEFAULT_RATE;
    const capTxt = g(cCap).toUpperCase(), perOrder = /PER\s*ORDER/i.test(g(cPay));
    const uncapped = cCap >= 0 && (/^(NO|N|FALSE|0|NONE|UNCAPPED|NO CAP)$/.test(capTxt) || (ix.UNCAPPED === cCap && /^(YES|Y|TRUE|1)$/.test(capTxt)));
    out.push({ perOrder, uncapped, id, name: g(cName).slice(0, 120), target: Math.round(target), prize: prize > 0 ? prize : Math.round(target * useRate / 50) * 50,
      rate: useRate, tier: g(cTier).slice(0, 60), behavior: g(cBeh).slice(0, 60) });
  }
  return out;
}
function csvRows(text) {
  text = String(text || "").replace(/^\uFEFF/, "");
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; } else if (c !== "\r") cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
const addDay = (d, n) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
// Merchant Only CSV → per-merchant actuals of the month (only the merchants asked)
export function incActuals(csvText, ids, month, isCurrent) {
  const rows = csvRows(csvText); if (rows.length < 2) return null;
  const ix = {}; rows[0].forEach((h, i) => { ix[String(h).trim().toUpperCase()] = i; });
  for (const k of ["DAY", "COUNTRY", "TAGER_ID", "PLACED_ORDERS", "CONFIRMED", "DELIVERED"]) if (ix[k] === undefined) throw new Error("Merchant Only is missing " + k);
  const n = (v) => Number(String(v == null ? "" : v).replace(/,/g, "")) || 0;
  const want = new Set(ids), mon = [];
  let lastDay = "";
  for (let r = 1; r < rows.length; r++) {
    const c = rows[r], id = String(c[ix.TAGER_ID] || "").trim(); if (!id) continue;
    if (String(c[ix.COUNTRY] || "").trim().toUpperCase() !== "EGY" && !EGY_EXTRA.has(id)) continue;
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(c[ix.DAY] || "").trim()); if (!m || m[1].slice(0, 7) !== month) continue;
    if (m[1] > lastDay) lastDay = m[1];
    if (want.has(id)) mon.push([id, m[1], n(c[ix.PLACED_ORDERS]), n(c[ix.CONFIRMED]), n(c[ix.DELIVERED])]);
  }
  const monthStart = month + "-01";
  const ndrTo = lastDay ? addDay(lastDay, -INC_NDR_CUTOFF_DAYS) : "";
  let ndrFrom = ndrTo ? addDay(ndrTo, -(INC_NDR_WINDOW_DAYS - 1)) : ""; if (ndrFrom && ndrFrom < monthStart) ndrFrom = monthStart;
  const win = isCurrent && ndrTo && ndrTo >= monthStart;
  const by = {};
  mon.forEach(([id, d, p, cf, dl]) => {
    const a = by[id] || (by[id] = { placed: 0, confirmed: 0, delivered: 0, lastActive: "", ndrPlaced: 0, ndrDelivered: 0 });
    a.placed += p; a.confirmed += cf; a.delivered += dl;
    if (cf > 0 && d > a.lastActive) a.lastActive = d;
    if (win && d >= ndrFrom && d <= ndrTo) { a.ndrPlaced += p; a.ndrDelivered += dl; }
  });
  return { lastDay, ndrFrom: win ? ndrFrom : null, ndrTo: win ? ndrTo : null, byId: by };
}
export async function buildPortalIncentives(env, month, cairoMonth, readKv, readMerchantOnlyCsv) {
  const payload = await readKv("targets:incentive." + month);
  let targets = payload ? parseIncTargets(payload) : [];
  if (targets.length) targets = applyIncOverrides(month, targets);
  if (!targets.length) return { success: true, month, uploaded: false, rows: [] };
  const csv = await readMerchantOnlyCsv();
  const act = csv ? incActuals(csv, targets.map((t) => t.id), month, month === cairoMonth) : null;
  if (!act) return { success: false, message: "Merchant Only (Merchants Daily Orders) could not be read." };
  const zero = { placed: 0, confirmed: 0, delivered: 0, lastActive: "", ndrPlaced: 0, ndrDelivered: 0 };
  return { success: true, month, uploaded: true, lastDay: act.lastDay, ndrFrom: act.ndrFrom, ndrTo: act.ndrTo,
    rows: targets.map((t) => Object.assign({}, t, act.byId[t.id] || zero)) };
}
