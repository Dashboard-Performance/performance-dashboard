// =============================================================================
// v1.18.27 — Studio API (read-only). One key, read-only, one call per country × dataset:
//
//   GET https://<worker>/studio?country=EGY                            (ONE link: every dataset of the country in one JSON)
//   GET https://<worker>/studio?country=EGY&dataset=inventory          (JSON)
//   GET https://<worker>/studio?country=EGY&dataset=sales&format=csv   (CSV)
//   GET https://<worker>/studio                                        (what is available + the columns)
//   Header:  X-API-Key: <STUDIO_API_KEY>     (also accepted: Authorization: Bearer <key>, or &key=<key>)
//
// Datasets (same column names for every country):
//   inventory — one row per SKU: SKU_ID SKU_NAME CATEGORY STOCK DOH AVAILABILITY IS_LOCKED IS_EXPIRED SELLING_PRICE PROFIT CR% DR% NDR% AVG_15D
//   sales     — one row per day × merchant × product (the "Metabase Performance" tab): CREATION_DATE TAGER_ID TAGER_NAME PRODUCT_ID
//               PRODUCT_NAME CATEGORY PLACED_ORDERS CONFIRMED_ORDERS DELIVERED_ORDERS PLACED_PIECES DELIVERED_PIECES PLACED_GMV
//               DELIVERED_GMV MERCH_MARGIN DELIVERED_PPM CURRENCY
//   cost      — one row per SKU: SKU WAVG PO_CURRENCY            (Metabase "COGS - API": every country it has)
//   bundles   — one row per bundle × piece: PARENT_CODE CHILD_CODE QTY
//   images    — v1.18.30: one row per SINGLE SKU: SKU_ID SKU_NAME CATEGORY IMAGE_URL   (Metabase "Porducts_infor #4259", column IMAGE)
//   (inventory also carries IMAGE_URL at the end since v1.18.30)
//
// Countries: EGY today for every dataset (from the dashboard's sheet + Metabase sources); cost also for any other country
// the COGS source holds. Others answer 404 "not_available" until their sources are added to SOURCES below.
//
// Nothing here writes anywhere except the Studio cache (R2 "studio/v1/…"). The key is a Worker secret:
//   npx wrangler secret put STUDIO_API_KEY      (at least 24 characters; give it ONLY to the Studio)
// Each dataset is rebuilt when its copy is older than its TTL (or &refresh=1, at most once per 10 minutes);
// if a rebuild fails, the last good copy is served with X-Studio-Stale: 1.
// =============================================================================

const PREFIX = "studio/v1/";
const TTL_MIN = { inventory: 60, sales: 180, cost: 360, bundles: 360, images: 360 };
const FORCE_GAP_MS = 10 * 60 * 1000;
const COUNTRIES = ["IRQ", "EGY", "ARE", "OMN", "KWT", "SAU"];
const CURRENCY = { IRQ: "IQD", EGY: "EGP", ARE: "AED", OMN: "OMR", KWT: "KWD", SAU: "SAR" };

const COLUMNS = {
  inventory: ["SKU_ID", "SKU_NAME", "CATEGORY", "STOCK", "DOH", "AVAILABILITY", "IS_LOCKED", "IS_EXPIRED", "SELLING_PRICE", "PROFIT", "CR%", "DR%", "NDR%", "AVG_15D", "IMAGE_URL"],
  sales: ["CREATION_DATE", "TAGER_ID", "TAGER_NAME", "PRODUCT_ID", "PRODUCT_NAME", "CATEGORY", "PLACED_ORDERS", "CONFIRMED_ORDERS", "DELIVERED_ORDERS",
    "PLACED_PIECES", "DELIVERED_PIECES", "PLACED_GMV", "DELIVERED_GMV", "MERCH_MARGIN", "DELIVERED_PPM", "CURRENCY"],
  cost: ["SKU", "WAVG", "PO_CURRENCY"],
  bundles: ["PARENT_CODE", "CHILD_CODE", "QTY"],
  images: ["SKU_ID", "SKU_NAME", "CATEGORY", "IMAGE_URL"]
};
const NOTES = {
  inventory: "STOCK = sellable pieces now · DOH = days of cover · CR% / DR% / NDR% are percents (45 = 45%) · AVG_15D = average daily orders, last 15 days · IS_LOCKED / IS_EXPIRED are true/false. IMAGE_URL = the product picture (null when the product has none).",
  sales: "One row per CREATION_DATE × TAGER_ID × PRODUCT_ID. Delivered numbers update as orders close. Money in CURRENCY. TAGER_NAME is for the internal team only.",
  cost: "WAVG = weighted average purchase cost per piece, in PO_CURRENCY.",
  bundles: "Every bundle (PARENT_CODE) with each single it contains (CHILD_CODE) and how many pieces of it (QTY).",
  images: "Single SKUs only (bundles left out): the product picture link per SKU_ID, from the Products Info source (IMAGE)."
};

// Where each dataset comes from, per country. Add a country here when its sources exist.
const SOURCES = {
  EGY: { inventory: true, sales: true, cost: true, bundles: true, images: true }
};
const GID = { SKUS: "1780730573", DEMAND_INV: "1409034448", PERF: "444785453", PRODUCTS: "1779314157", COGS: "7100000004", DEBUNDLE: "1409034448", PRODUCTS_INFO: "531154071" };

export function createStudio(deps) {
  // deps = { metabaseResponse(env, gid) → Response, sheetText(env, {gid, mode, out, tq}) → text }

  function isStudio(url) {
    return url.searchParams.get("action") === "studio" || /^\/studio\/?$/.test(url.pathname);
  }

  // ---------- small helpers ----------
  const H = (extra) => Object.assign({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "X-API-Key, X-Studio-Key, Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Cache-Control": "no-store"
  }, extra || {});
  const json = (obj, status, extra) => new Response(JSON.stringify(obj), { status: status || 200, headers: H(Object.assign({ "Content-Type": "application/json; charset=utf-8" }, extra || {})) });

  function sameKey(a, b) {
    a = String(a || ""); b = String(b || "");
    if (!a || !b || a.length !== b.length) return false;
    let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return d === 0;
  }
  function keyOf(request, url) {
    const auth = request.headers.get("Authorization") || "";
    return request.headers.get("X-API-Key") || request.headers.get("X-Studio-Key") || (/^Bearer\s+(.+)$/i.exec(auth) || [])[1] || url.searchParams.get("key") || "";
  }

  function csvParse(text) {
    const rows = []; let row = [], cur = "", q = false;
    text = String(text || "").replace(/^﻿/, "");
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true;
      else if (c === ",") { row.push(cur); cur = ""; }
      else if (c === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; }
      else if (c !== "\r") cur += c;
    }
    if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  const csvCell = (v) => { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const norm = (h) => String(h == null ? "" : h).replace(/^﻿/, "").trim().toUpperCase().replace(/%/g, "_PCT").replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  function num(v) {
    if (v == null) return null;
    if (typeof v === "number") return isFinite(v) ? v : null;
    const s = String(v).replace(/[,\s%]/g, "");
    if (s === "" || /^(null|n\/a|#n\/a|nan|-)$/i.test(s)) return null;
    const n = Number(s); return isFinite(n) ? n : null;
  }
  function bool(v) {
    if (typeof v === "boolean") return v;
    const s = String(v == null ? "" : v).trim().toLowerCase();
    if (s === "true" || s === "yes" || s === "1") return true;
    if (s === "false" || s === "no" || s === "0") return false;
    return null;
  }
  const txt = (v) => { const s = v == null ? "" : String(v).replace(/^\s+|\s+$/g, ""); return s === "" || /^null$/i.test(s) ? null : s; };
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function day(v) {
    const t = String(v == null ? "" : v).trim(); let m;
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t))) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
    if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t))) return m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0");
    if ((m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(t)) && MON[m[1].toLowerCase()]) return m[3] + "-" + String(MON[m[1].toLowerCase()]).padStart(2, "0") + "-" + m[2].padStart(2, "0");
    if ((m = /^Date\((\d{4}),(\d{1,2}),(\d{1,2})/.exec(t))) return m[1] + "-" + String(+m[2] + 1).padStart(2, "0") + "-" + m[3].padStart(2, "0");
    return null;
  }
  // header row → {NORMALISED_NAME: index}
  function indexOf(head) { const o = {}; head.forEach((h, i) => { const k = norm(h); if (k && o[k] === undefined) o[k] = i; }); return o; }
  function pick(ix, names) { for (const n of names) { const k = norm(n); if (ix[k] !== undefined) return ix[k]; } return -1; }

  // Metabase JSON (array of objects, or {data:{cols,rows}}) → array of plain objects keyed by NORMALISED column name
  async function metabaseRows(env, gid) {
    const r = await deps.metabaseResponse(env, gid);
    const t = await r.text();
    if (/^\s*[^\[{]/.test(t)) {             // CSV
      const rows = csvParse(t); if (rows.length < 2) return [];
      const head = rows[0].map(norm);
      return rows.slice(1).filter((x) => x.length > 1).map((x) => { const o = {}; head.forEach((h, i) => { o[h] = x[i]; }); return o; });
    }
    const j = JSON.parse(t);
    if (Array.isArray(j)) return j.map((o) => { const n = {}; Object.keys(o).forEach((k) => { n[norm(k)] = o[k]; }); return n; });
    if (j && j.data && Array.isArray(j.data.rows)) {
      const cols = (j.data.cols || []).map((c) => norm(c.name || c.display_name));
      return j.data.rows.map((x) => { const o = {}; cols.forEach((c, i) => { o[c] = x[i]; }); return o; });
    }
    throw new Error("Unexpected answer from Metabase source " + gid);
  }
  async function sheetCsv(env, gid, extra) {
    return csvParse(await deps.sheetText(env, Object.assign({ gid, mode: "export" }, extra || {})));
  }

  // ---------- builders (EGY) ----------
  async function buildInventory(env, country) {
    const [skus, dinv, products, pinfo] = await Promise.all([
      sheetCsv(env, GID.SKUS),
      sheetCsv(env, GID.DEMAND_INV),
      metabaseRows(env, GID.PRODUCTS).catch(() => []),
      metabaseRows(env, GID.PRODUCTS_INFO).catch(() => [])   // v1.18.30 — IMAGE per SKU
    ]);
    const images = imageMap(pinfo, country);
    if (skus.length < 2) throw new Error("SKU's tab is empty");
    const hi = skus.findIndex((r) => r.some((c) => norm(c) === "SKU_ID"));
    if (hi < 0) throw new Error("SKU's tab: no SKU_ID header");
    const ix = indexOf(skus[hi]);
    const c = {
      id: pick(ix, ["SKU_ID"]), name: pick(ix, ["SKU_NAME"]), cat: pick(ix, ["Category"]), stock: pick(ix, ["Stock"]), doh: pick(ix, ["DOH"]),
      av: pick(ix, ["Availability"]), lock: pick(ix, ["Is Locked", "IS_LOCKED"]), cr: pick(ix, ["CR%"]), dr: pick(ix, ["DR%"]), ndr: pick(ix, ["NDR%"]),
      price: pick(ix, ["Selling Price", "SELLING_PRICE"]), profit: pick(ix, ["Profit"])
    };
    // AVG 15 per product (demand-inv)
    const avg = new Map();
    const dh = dinv.findIndex((r) => r.some((x) => norm(x) === "PRODUCT_ID"));
    if (dh >= 0) {
      const di = indexOf(dinv[dh]), pI = pick(di, ["PRODUCT_ID"]), aI = pick(di, ["AVG 15", "AVG_15"]);
      if (pI >= 0 && aI >= 0) for (let i = dh + 1; i < dinv.length; i++) { const id = txt(dinv[i][pI]); if (id && !avg.has(id)) { const v = num(dinv[i][aI]); if (v != null) avg.set(id, v); } }
    }
    const expired = new Map();
    products.forEach((p) => { const id = txt(p.SKU_ID || p.PRODUCT_ID || p.SKU); if (id && p.IS_EXPIRED !== undefined) expired.set(id, bool(p.IS_EXPIRED)); });
    const g = (r, i) => (i >= 0 ? r[i] : null);
    const out = [];
    for (let i = hi + 1; i < skus.length; i++) {
      const r = skus[i], id = txt(g(r, c.id)); if (!id) continue;
      const cat = txt(g(r, c.cat));
      out.push({
        SKU_ID: id, SKU_NAME: txt(g(r, c.name)), CATEGORY: cat ? cat.charAt(0).toUpperCase() + cat.slice(1).toLowerCase() : null,
        STOCK: num(g(r, c.stock)), DOH: num(g(r, c.doh)), AVAILABILITY: txt(g(r, c.av)), IS_LOCKED: bool(g(r, c.lock)),
        IS_EXPIRED: expired.has(id) ? expired.get(id) : null, SELLING_PRICE: num(g(r, c.price)), PROFIT: num(g(r, c.profit)),
        "CR%": num(g(r, c.cr)), "DR%": num(g(r, c.dr)), "NDR%": num(g(r, c.ndr)), AVG_15D: avg.has(id) ? avg.get(id) : null,
        IMAGE_URL: images.has(id) ? images.get(id).url : null
      });
    }
    return { rows: out, info: { source: "sheet SKU's + demand-inv (AVG 15) + Metabase Products (IS_EXPIRED) + Metabase Products Info (IMAGE)" } };
  }

  // v1.18.30 — Products Info (Metabase "Porducts_infor #4259"): PRODUCT_ID → { url, single, name, cat } for one country
  function imageMap(rows, country) {
    const m = new Map();
    for (const r of rows || []) {
      const c = String(r.COUNTRY || "").toUpperCase(); if (c && country && c !== country) continue;
      const id = txt(r.PRODUCT_ID || r.SKU_ID || r.SKU); if (!id || m.has(id)) continue;
      const url = txt(r.IMAGE || r.IMAGE_URL);
      m.set(id, { url: url && /^https?:\/\//i.test(url) ? url : null, single: !/^(yes|true|1)$/i.test(String(r.IS_BUNDLE == null ? "" : r.IS_BUNDLE).trim()),
        name: txt(r.BUNDLE_NAME || r.PRODUCT_NAME), cat: txt(r.CATEGORY_L1 || r.CATEGORY) });
    }
    return m;
  }
  async function buildImages(env, country) {
    const m = imageMap(await metabaseRows(env, GID.PRODUCTS_INFO), country), out = [];
    m.forEach((v, id) => {
      if (!v.single) return;
      out.push({ SKU_ID: id, SKU_NAME: v.name, CATEGORY: v.cat ? v.cat.charAt(0).toUpperCase() + v.cat.slice(1).toLowerCase() : null, IMAGE_URL: v.url });
    });
    return { rows: out, info: { source: "Metabase Products Info (Porducts_infor #4259) — singles only" } };
  }

  async function buildSales(env, country) {
    const rows = await sheetCsv(env, GID.PERF);
    const hi = rows.findIndex((r) => r.some((x) => norm(x) === "PRODUCT_ID"));
    if (hi < 0) throw new Error("Metabase Performance tab: no PRODUCT_ID header");
    const ix = indexOf(rows[hi]);
    const want = ["CREATION_DATE", "TAGER_ID", "TAGER_NAME", "PRODUCT_ID", "PRODUCT_NAME", "CATEGORY", "PLACED_ORDERS", "CONFIRMED_ORDERS", "DELIVERED_ORDERS",
      "PLACED_PIECES", "DELIVERED_PIECES", "PLACED_GMV", "DELIVERED_GMV", "MERCH_MARGIN", "DELIVERED_PPM"];
    const at = {}; want.forEach((w) => { at[w] = pick(ix, [w]); });
    const missing = want.filter((w) => at[w] < 0); if (missing.length) throw new Error("Metabase Performance tab: missing " + missing.join(", "));
    const TEXT = { TAGER_NAME: 1, PRODUCT_NAME: 1, CATEGORY: 1, PRODUCT_ID: 1, TAGER_ID: 1 };
    const cur = CURRENCY[country] || null, out = []; let from = null, to = null;
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i], d = day(r[at.CREATION_DATE]), pid = txt(r[at.PRODUCT_ID]);
      if (!d || !pid) continue;
      const o = { CREATION_DATE: d };
      for (const w of want) if (w !== "CREATION_DATE") o[w] = TEXT[w] ? txt(r[at[w]]) : num(r[at[w]]);
      if (o.CATEGORY) o.CATEGORY = o.CATEGORY.charAt(0).toUpperCase() + o.CATEGORY.slice(1).toLowerCase();
      o.CURRENCY = cur;
      out.push(o);
      if (!from || d < from) from = d; if (!to || d > to) to = d;
    }
    return { rows: out, info: { source: "sheet Metabase Performance", from, to } };
  }

  async function buildCost(env, country) {
    const rows = await metabaseRows(env, GID.COGS);
    const out = [];
    for (const r of rows) {
      if (String(r.COUNTRY || "").toUpperCase() !== country) continue;
      const sku = txt(r.SKU || r.SKU_ID || r.PRODUCT_ID); if (!sku) continue;
      out.push({ SKU: sku, WAVG: num(r.WAVG), PO_CURRENCY: txt(r.PO_CURRENCY) });
    }
    return { rows: out, info: { source: "Metabase COGS - API" } };
  }
  // countries the COGS source holds (kept 6 h in KV so the index call stays cheap)
  async function costCountries(env) {
    const k = "studio:cost-countries";
    try { const c = JSON.parse((await env.SYNC_CACHE.get(k)) || "null"); if (Array.isArray(c)) return c; } catch (e) {}
    const rows = await metabaseRows(env, GID.COGS);
    const s = new Set(); rows.forEach((r) => { const c = String(r.COUNTRY || "").toUpperCase(); if (c) s.add(c); });
    const out = Array.from(s).sort();
    if (out.length) await env.SYNC_CACHE.put(k, JSON.stringify(out), { expirationTtl: 6 * 3600 }).catch(() => {});
    return out;
  }

  async function buildBundles(env) {
    const rows = await metabaseRows(env, GID.DEBUNDLE);
    const out = [], seen = new Set();
    for (const r of rows) {
      if (!/^(yes|true|1)$/i.test(String(r.IS_BUNDLE == null ? "" : r.IS_BUNDLE).trim())) continue;
      const p = txt(r.PRODUCT_ID), c = txt(r.SINGLE_ID); if (!p || !c || p === c) continue;
      const k = p + "|" + c; if (seen.has(k)) continue; seen.add(k);
      out.push({ PARENT_CODE: p, CHILD_CODE: c, QTY: num(r.PRODUCT_QUANTITY) || 1 });
    }
    return { rows: out, info: { source: "Metabase Products Debundle Map" } };
  }

  async function build(env, country, ds) {
    if (ds === "inventory") return buildInventory(env, country);
    if (ds === "sales") return buildSales(env, country);
    if (ds === "cost") return buildCost(env, country);
    if (ds === "bundles") return buildBundles(env, country);
    if (ds === "images") return buildImages(env, country);
    throw new Error("unknown dataset");
  }

  // ---------- cache (R2 "SNAPSHOTS", KV fallback when R2 is not bound) ----------
  async function load(env, key) {
    if (env.SNAPSHOTS) { const o = await env.SNAPSHOTS.get(PREFIX + key); if (!o) return null; return { text: await o.text(), meta: o.customMetadata || {} }; }
    const t = await env.SYNC_CACHE.get("studio:" + key); if (!t) return null;
    const m = await env.SYNC_CACHE.get("studio:" + key + ":meta"); return { text: t, meta: m ? JSON.parse(m) : {} };
  }
  async function save(env, key, text, meta) {
    if (env.SNAPSHOTS) return env.SNAPSHOTS.put(PREFIX + key, text, { customMetadata: meta, httpMetadata: { contentType: key.endsWith(".csv") ? "text/csv" : "application/json" } });
    await env.SYNC_CACHE.put("studio:" + key, text); await env.SYNC_CACHE.put("studio:" + key + ":meta", JSON.stringify(meta));
  }

  async function rebuild(env, country, ds) {
    const t0 = Date.now(), b = await build(env, country, ds);
    if (!b.rows.length) throw new Error("no rows for " + country + " / " + ds);
    const generated = new Date().toISOString();
    const body = { country, dataset: ds, generated_at: generated, rows: b.rows.length, columns: COLUMNS[ds], notes: NOTES[ds], info: b.info, data: b.rows };
    const csv = [COLUMNS[ds].map(csvCell).join(",")].concat(b.rows.map((r) => COLUMNS[ds].map((k) => csvCell(r[k])).join(","))).join("\n") + "\n";
    const meta = { generated_at: generated, rows: String(b.rows.length), ms: String(Date.now() - t0) };
    await Promise.all([save(env, country + "/" + ds + ".json", JSON.stringify(body), meta), save(env, country + "/" + ds + ".csv", csv, meta)]);
    return meta;
  }

  // the saved copy of one dataset, rebuilt first when it is older than its TTL (or refresh asked, at most every 10 min)
  // → { hit:{text, meta}, stale:"" | reason }   · throws when there is no copy at all and the build fails
  async function getOne(env, country, ds, format, refresh) {
    const key = country + "/" + ds + "." + format;
    let hit = await load(env, key), stale = "";
    const age = hit && hit.meta.generated_at ? Date.now() - Date.parse(hit.meta.generated_at) : Infinity;
    if (!hit || (refresh && age > FORCE_GAP_MS) || age > TTL_MIN[ds] * 60000) {
      try { await rebuild(env, country, ds); hit = await load(env, key); }
      catch (e) { stale = (e && e.message) || String(e); if (!hit) throw new Error(stale); }
    }
    return { hit, stale };
  }

  async function handle(request, url, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: H() });
    if (request.method !== "GET") return json({ error: "method_not_allowed", message: "Read-only: GET only." }, 405);
    const secret = env.STUDIO_API_KEY || "";
    if (secret.length < 24) return json({ error: "not_configured", message: "The Studio API key is not set on the server yet." }, 503);
    if (!sameKey(keyOf(request, url), secret)) return json({ error: "unauthorized", message: "Missing or wrong API key (header X-API-Key)." }, 401);

    const country = String(url.searchParams.get("country") || "").trim().toUpperCase();
    let ds = String(url.searchParams.get("dataset") || "").trim().toLowerCase();
    const format = String(url.searchParams.get("format") || "json").trim().toLowerCase() === "csv" ? "csv" : "json";
    if (!ds && country) ds = "all";   // v1.18.27 — one link: ?country=EGY → every dataset of that country in one JSON

    if (ds === "all") {
      if (COUNTRIES.indexOf(country) < 0) return json({ error: "bad_country", message: "country must be one of: " + COUNTRIES.join(", ") }, 400);
      if (format === "csv") return json({ error: "csv_one_dataset", message: "CSV is one table per call: add &dataset=inventory|sales|cost|bundles|images." }, 400);
      const cost = await costCountries(env).catch(() => []);
      const list = Object.keys(COLUMNS).filter((d) => (SOURCES[country] && SOURCES[country][d]) || (d === "cost" && cost.indexOf(country) >= 0));
      if (!list.length) return json({ error: "not_available", message: "Nothing is connected for " + country + " yet." }, 404);
      const force = url.searchParams.get("refresh") === "1";
      const got = await Promise.all(list.map((d) => getOne(env, country, d, "json", force).catch((e) => ({ error: (e && e.message) || String(e) }))));
      // the stored JSON texts are glued together as they are (no re-parsing of the big sales table)
      const parts = [], stale = [];
      list.forEach((d, i) => {
        const g = got[i];
        if (g.error) { parts.push(JSON.stringify(d) + ":" + JSON.stringify({ error: "build_failed", message: g.error })); stale.push(d); return; }
        if (g.stale) stale.push(d);
        parts.push(JSON.stringify(d) + ":" + g.hit.text);
      });
      const head = { country, generated_at: new Date().toISOString(), datasets_included: list, stale: stale };
      const body = JSON.stringify(head).slice(0, -1) + ',"datasets":{' + parts.join(",") + "}}";
      return new Response(body, { status: 200, headers: H({ "Content-Type": "application/json; charset=utf-8" }) });
    }

    if (!ds) {
      const cost = await costCountries(env).catch(() => []);
      const avail = {}; COUNTRIES.forEach((c) => { avail[c] = Object.keys(COLUMNS).filter((d) => (SOURCES[c] && SOURCES[c][d]) || (d === "cost" && cost.indexOf(c) >= 0)); });
      return json({ api: "Taager Studio read-only API", version: "v1", usage: "GET ?country=EGY (everything in one JSON) or ?country=EGY&dataset=inventory|sales|cost|bundles|images[&format=csv] — key in header X-API-Key (or &key=)",
        countries: COUNTRIES, available: avail, datasets: Object.keys(COLUMNS).map((d) => ({ dataset: d, columns: COLUMNS[d], notes: NOTES[d], refresh_minutes: TTL_MIN[d] })) });
    }
    if (!COLUMNS[ds]) return json({ error: "bad_dataset", message: "dataset must be one of: " + Object.keys(COLUMNS).join(", ") }, 400);
    if (COUNTRIES.indexOf(country) < 0) return json({ error: "bad_country", message: "country must be one of: " + COUNTRIES.join(", ") }, 400);
    const connected = (SOURCES[country] && SOURCES[country][ds]) || (ds === "cost" && (await costCountries(env).catch(() => [])).indexOf(country) >= 0);
    if (!connected) return json({ error: "not_available", message: ds + " for " + country + " is not connected yet." }, 404);

    let one;
    try { one = await getOne(env, country, ds, format, url.searchParams.get("refresh") === "1"); }
    catch (e) { return json({ error: "build_failed", message: (e && e.message) || String(e) }, 502); }
    const hit = one.hit, stale = one.stale;
    const extra = { "X-Studio-Generated-At": hit.meta.generated_at || "", "X-Studio-Rows": hit.meta.rows || "" };
    if (stale) { extra["X-Studio-Stale"] = "1"; extra["X-Studio-Stale-Reason"] = stale.replace(/[^\x20-\x7E]/g, " ").slice(0, 200); }
    extra["Content-Type"] = format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8";
    if (format === "csv") extra["Content-Disposition"] = 'inline; filename="' + country + "_" + ds + '.csv"';
    return new Response(hit.text, { status: 200, headers: H(extra) });
  }

  return { isStudio, handle };
}
