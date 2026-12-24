// v1.18.44 — Decline Reasons model (js/decline-reasons.js build())
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
global.window = {}; global.document = { readyState: "complete", getElementById: () => null };
const { build } = require("../js/decline-reasons.js");
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.error("FAIL:", m); } else console.log("ok  :", m); };
const today = new Date(2026, 11, 24).setHours(0, 0, 0, 0), DAY = 864e5;
const rows = [];
const add = (mid, d, p, c, price) => rows.push({ sku: "S1", merchantId: mid, merchantName: "M" + mid, timestamp: today - d * DAY, placedPieces: p, confirmedPieces: c, placedRev: p * price });
for (let d = 1; d <= 30; d++) {
  add("A", d, d <= 3 ? 4 : 20, d <= 7 ? (d >= 3 ? 1 : 0) : 12, d <= 3 ? 600 : 500); // A: price up 20%, CR down, placed down
  add("B", d, d <= 3 ? 25 : 10, 6, 450);                                            // B: 25% cheaper than A now, placing more
}
const out = build([{ skuId: "S1", merchantId: "A", merchantName: "MA", cause: "Demand drop", drop: 16, y: 4, base: 20, stock: 500 }], rows, today)[0];
ok(out.why.indexOf("Cheaper competitor") >= 0 && out.comp.id === "B", "a cheaper merchant who places more → Cheaper competitor (B)");
ok(out.why.indexOf("Price up") >= 0 && Math.round(out.priceChg) === 20, "own price +20% → Price up");
ok(out.why.indexOf("CR drop") >= 0, "Confirmed ÷ Placed fell → CR drop");
ok(out.why.indexOf("SKU demand down") < 0, "the SKU overall did not drop (B took the demand) → not SKU demand down");
const oos = build([{ skuId: "S1", merchantId: "A", cause: "Out of stock + Locked Qty", drop: 16, y: 4, base: 20, stock: 0 }], rows, today)[0];
ok(oos.main === "Out of stock" && oos.why.indexOf("Locked Qty") === 1, "stock and lock come first, from Decline Matches");
const none = build([{ skuId: "S9", merchantId: "Z", cause: "Demand drop", drop: 12 }], [], today)[0];
ok(none.why[0] === "No clear reason", "no data → No clear reason");
// v1.18.45 — a tiny cheaper merchant (≈1 piece/day) must NOT be blamed for a 35-piece drop
const rows2 = [], add2 = (mid, d, p, price) => rows2.push({ sku: "S2", merchantId: mid, merchantName: "M" + mid, timestamp: today - d * DAY, placedPieces: p, confirmedPieces: Math.round(p * .6), placedRev: p * price });
for (let d = 1; d <= 30; d++) { add2("A", d, d <= 3 ? 39 : 74, d <= 3 ? 525 : 581); add2("T", d, d <= 3 ? 1 : (d % 3 === 0 ? 1 : 0), 370); }
const tiny = build([{ skuId: "S2", merchantId: "A", cause: "Demand drop", drop: 35, y: 39, base: 74 }], rows2, today)[0];
ok(tiny.why.indexOf("Cheaper competitor") < 0 && !tiny.comp, "cheaper merchant selling ~1/day → not a Cheaper competitor");
ok(out.comp.nowDay === 25 && out.comp.share > 50, "competitor shows his pcs/day now and share of the drop");
if (fails) { console.error(fails + " failed"); process.exit(1); } else console.log("decline-reasons: all passed");
