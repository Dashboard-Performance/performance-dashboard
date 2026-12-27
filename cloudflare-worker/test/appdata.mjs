// Survey & PO — appData.js: header-name mapping, the two date orders, open-status filter, cache / stale / shrink guard.
import { appDataSummarise, handleAppData } from "../appdata.js";
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.error("FAIL:", m); } else console.log("ok  :", m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + (JSON.stringify(a) === JSON.stringify(b) ? "" : "  got " + JSON.stringify(a) + "  want " + JSON.stringify(b)));

// the real header row of the "APP DATA" tab (Supply Chain ROP sheet), 66 columns
const HEADER = ["PR","Request no.","SKU","Description","Requested qty","Category","Request type","Order type","Odoo number","Requested on","Requested by","Status","Buyer","Availability","Available qty","Unit price","Total value","Supplier","Supplier code","Actual supplier","Down payment %","Down payment amount","Payment terms","Procurement reply by","Procurement reply on","Procurement SLA","Manager SLA","Manufacturing","Manufacturing days","Location","ETA (set at budget approval)","LPP","LPP date","Price above LPP","Supplier default terms","Supplier default down payment %","Manager decision by","Manager decision on","Manager note","Reply made by the manager","Commercial decision","Rejection reason","Rejection notes","Commercial decision on","Commercial decision by","Commercial SLA","Budget approved on","ETA","First ETA","ETA changes","ETA SLA","Invoice uploaded","First arrival (ATA)","Last arrival","Arrival SLA","Arrival vs ETA (days)","Arrived qty","Received qty","Rejected qty","Cancel reason","in transit QTY","ETA in transit","LT","LT Pending","ETA pending","Helper"];
const row = (o) => HEADER.map((h) => (o[h] == null ? "" : String(o[h])));

const rows = [
  row({ PR: "EG030303JPG99-REQ1727", "Request no.": "1727", SKU: "EG030303JPG99", Description: "لحاف الكنبه", "Requested qty": "300", Category: "Home", "Request type": "Existing", "Order type": "Urgent", "Requested on": "16/12/2026 15:56", "Requested by": "Somaya Youssef", Status: "Waiting procurement reply", "LT Pending": "7", "ETA pending": "12/23/2026" }),
  row({ PR: "EG030201KSHU99-P47218", "Request no.": "1724", SKU: "EG030201KSHU99", "Requested qty": "1,500", "Odoo number": "P47218", "Requested on": "15/12/2026 12:19", Status: "Waiting budget approval", Buyer: "Hamada Atef", "Available qty": "1500", "Unit price": "165", "Total value": "247,500", Supplier: "الطيار", "Payment terms": "15 Days", "Manager decision on": "15/12/2026 23:11", "Commercial decision": "Approved", "Commercial decision on": "16/12/2026 11:34", "ETA pending": "12/19/2026", "ETA changes": "0" }),
  row({ PR: "07SB0099-P47083", SKU: "07SB0099", Status: "In transit", "Available qty": "2718", "Unit price": "42", "Budget approved on": "15/12/2026 12:00", ETA: "17/12/2026", "First ETA": "17/12/2026", "ETA changes": "2", "in transit QTY": "2718", "ETA in transit": "12/17/2026" }),
  row({ PR: "A-P1", SKU: "A", Status: "Partially received", "Available qty": "100", "Received qty": "0", "Arrived qty": "50", "Rejected qty": "50", ETA: "26/12/2026", "in transit QTY": "100", "ETA in transit": "12/26/2026" }),
  row({ PR: "B-P2", SKU: "B", Status: "Arrived, to be received", "First arrival (ATA)": "16/12/2026 10:00", ETA: "16/12/2026", "in transit QTY": "200", "ETA in transit": "12/16/2026" }),
  row({ PR: "C-P3", SKU: "C", Status: "Received" }),
  row({ PR: "D-P4", SKU: "D", Status: "cancelled_budget" }),
  row({ PR: "E-P5", SKU: "E", Status: "Rejected by commercial" }),
  row({ PR: "F-P6", SKU: "F", Status: "Waiting manager approval", "ETA pending": "13/12/2026" })   // a day in the month slot → the other order was meant
];

const s = appDataSummarise(HEADER, rows);
eq(s.rows.map((r) => r.sku), ["EG030303JPG99", "EG030201KSHU99", "07SB0099", "A", "B", "F"], "only open lines are kept (Received / cancelled_* / Rejected dropped)");
eq(s.totalRows, 9, "totalRows counts every line of the tab");
eq(s.statusCounts["Received"], 1, "statusCounts counts the dropped lines too");
eq(s.missingHeaders, [], "no header missing on the real tab");
const a = s.rows[0], b = s.rows[1], c = s.rows[2], d = s.rows[3], e = s.rows[4], f = s.rows[5];
eq([a.requestedOn, a.etaPending, a.reqQty, a.availQty, a.ltPending], ["2026-12-16T15:56", "2026-12-23", 300, null, 7], "waiting reply line: dd/mm/yyyy hh:mm → ISO, ETA pending is month/day/year");
eq([b.reqQty, b.price, b.total, b.availQty, b.odoo, b.supplier, b.terms, b.commercialOn, b.managerOn], [1500, 165, 247500, 1500, "P47218", "الطيار", "15 Days", "2026-12-16T11:34", "2026-12-15T23:11"], "waiting budget approval line: numbers with commas, Arabic supplier, decision times");
eq([c.eta, c.firstEta, c.etaTransit, c.toCome, c.budgetOn, c.etaChanges], ["2026-12-17", "2026-12-17", "2026-12-17", 2718, "2026-12-15T12:00", 2], "in transit line: ETA dd/mm/yyyy, ETA in transit m/d/yyyy");
eq([d.etaTransit, d.toCome, d.arrivedQty, d.receivedQty, d.rejectedQty], ["2026-12-26", 100, 50, 0, 50], "partially received line");
eq([e.ata, e.status], ["2026-12-16T10:00", "Arrived, to be received"], "arrived line: first arrival");
eq(f.etaPending, "2026-12-13", "13/12 in a month/day/year column is read as 13 December");

// v1.18.37 — fcLines: every line (closed ones too) for the Forecast Model
eq(s.fcLines.length, 9, "fcLines keeps every line, closed ones too");
eq(s.fcLines[2], ["07SB0099", "In transit", "", 2718, null, "", "", "2026-12-15T12:00", "", null, 2718], "fcLines in-transit line: [sku, status, availability, availQty, reqQty, requestedOn, procOn, budgetOn, ata, arrivedQty, toCome]");
eq(s.fcLines[5][1], "Received", "fcLines keeps a Received line");

// a tab without the Status column is refused with a clear message
let msg = ""; try { appDataSummarise(["A", "B"], []); } catch (x) { msg = x.message; }
ok(/no PR \/ SKU \/ Status column/.test(msg), "a tab without PR / SKU / Status is refused");
eq(appDataSummarise(HEADER.filter((h) => h !== "ETA pending"), rows.map((r) => r.filter((_, i) => HEADER[i] !== "ETA pending"))).missingHeaders, ["etaPending"], "a missing column is reported, not fatal");

// ---- the handler: cache, fresh, stale, shrink guard
const kv = new Map();
const env = { SYNC_CACHE: { get: async (k) => kv.get(k) || null, put: async (k, v) => { kv.set(k, v); } }, APPS_SCRIPT_URL: "https://script.example/exec", SERVICE_KEY: "k".repeat(20) };
const json = (obj, status) => new Response(JSON.stringify(obj), { status: status || 200 });
let calls = 0, mode = "ok", body = null;
globalThis.fetch = async (u, o) => { calls++; body = JSON.parse(o.body); if (mode === "down") return new Response("<html>err</html>", { status: 500 }); return new Response(JSON.stringify({ success: true, tab: "APP DATA", header: HEADER, rows: mode === "small" ? rows.slice(0, 1) : mode === "big" ? Array.from({ length: 40 }, (_, i) => rows[i % 6].map((v, j) => (j === 0 ? v + "-" + i : v))) : rows }), { status: 200 }); };
const get = async (q) => (await handleAppData(null, new URL("https://w/?action=appData" + (q || "")), env, json)).json();

let r1 = await get(); ok(r1.success && r1.rows.length === 6 && calls === 1, "first call reads Apps Script");
eq([body.action, body.serviceKey.length], ["app_data", 20], "asks Apps Script for action app_data with the service key");
let r2 = await get(); ok(r2.success && calls === 1 && r2.ageSec != null, "a copy younger than 90 s is served from KV");
let r3 = await get("&fresh=1"); ok(calls === 2 && r3.ageSec === 0, "fresh=1 reads again");
mode = "down"; let r4 = await get("&fresh=1"); ok(r4.success && r4.stale === true && /did not answer/.test(r4.error) && r4.rows.length === 6, "Apps Script down → the last good copy is served with stale:true");
mode = "big"; let r4b = await get("&fresh=1"); ok(r4b.success && !r4b.stale && r4b.totalRows === 40, "a bigger tab replaces the copy");
mode = "small"; let r5 = await get("&fresh=1"); ok(r5.stale === true && r5.totalRows === 40 && /last good/.test(r5.error), "a tab that suddenly has far fewer rows does not replace the good copy");
kv.clear(); mode = "down"; const resp = await handleAppData(null, new URL("https://w/?action=appData"), env, json); ok(resp.status === 502 && (await resp.json()).success === false, "nothing cached and Apps Script down → 502 with a message");
console.log(fails ? "\n" + fails + " FAILED" : "\nall appdata tests passed"); process.exit(fails ? 1 : 0);
