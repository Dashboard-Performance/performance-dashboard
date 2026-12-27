// v1.18.42 — portal Incentives Tracker = the dashboard's (upload targets + Merchant Only), no CM3.   node test/incentives.mjs
import { __test } from "../src/worker.js";
let pass = 0, fail = 0; const ok = (c, n) => { c ? pass++ : fail++; console.log((c ? "  ✓ " : "  ✗ ") + n); };
const { incDeriveUpload, merchantIncentives } = __test;
const d = { month: "2027-01", lastDay: "2027-01-20" };
// running month, day 21 at 12:00 → elapsed 20.5
let r = incDeriveUpload({ target: 310, prize: 2170, confirmed: 205, placed: 400, delivered: 100, ndrP: 100, ndrD: 40, lastActive: "2027-01-20" }, d, "2027-01-21", 12);
ok(Math.abs(r.runRate - 205 / 20.5 * 31) < 1e-9 && r.status === "on-track", "run rate = confirmed ÷ elapsed × days; on track");
ok(Math.abs(r.ndr - 40) < 1e-9 && Math.abs(r.needPerDay - 105 / 10.5) < 1e-9, "NDR from the window; needed per remaining day");
ok(r.earned === 0 && r.projected === 2150, "projected prize = uploaded prize rounded to 50, nothing won yet");
r = incDeriveUpload({ target: 100, prize: 700, confirmed: 120, ndrP: 50, ndrD: 10, lastActive: "2027-01-20" }, d, "2027-01-21", 12);
ok(r.status === "ndr" && r.earned === 0, "target reached but NDR 20% < 25% → no prize");
r = incDeriveUpload({ target: 100, prize: 700, confirmed: 120, ndrP: 50, ndrD: 20, lastActive: "2027-01-20" }, d, "2027-01-21", 12);
ok(r.status === "qualified" && r.earned === 700, "qualified → prize won");
r = incDeriveUpload({ target: 500, prize: 3500, confirmed: 30, ndrP: 0, ndrD: 0, lastActive: "2027-01-10" }, d, "2027-01-21", 12);
ok(r.status === "stopped", "no confirmed order for 7+ days → stopped");
r = incDeriveUpload({ target: 100, prize: 700, confirmed: 90, placed: 200, delivered: 80 }, d, "2027-02-03", 9);
ok(r.runRate === 90 && Math.abs(r.ndr - 40) < 1e-9 && r.status === "at-risk", "closed month: run rate = actual, NDR = whole month");
const kv = new Map([["inc:data", JSON.stringify({ builtAt: "x", month: "2027-01", mode: "upload", lastDay: "2027-01-20", rows: {
  "1001": { n: "Shop A", target: 100, prize: 700, confirmed: 50, ndrP: 10, ndrD: 5, lastActive: "2027-01-20" }, "2002": { n: "Other", target: 1, prize: 1 } } })]]);
const res = await merchantIncentives({ merchantIds: ["1001"] }, { PORTAL_KV: { get: async (k) => kv.get(k) || null } });
const j = await res.json();
ok(j.mode === "upload" && j.rows.length === 1 && j.rows[0].id === "1001", "a merchant only sees its own IDs");
ok(!/cm3|ppm|profit/i.test(JSON.stringify(j)), "no CM3 / PPM / profit in the portal answer");
// v1.18.43 — per-order, uncapped (Nashaat 73525)
r = incDeriveUpload({ target: 3000, rate: 10, prize: 30000, perOrder: true, uncapped: true, confirmed: 3400, ndrP: 100, ndrD: 30, lastActive: "2027-01-20" }, d, "2027-01-21", 12);
ok(r.status === "qualified" && r.earned === 34000, "per order: 10 EGP × every confirmed order (3,400 → 34,000), no cap");
r = incDeriveUpload({ target: 3000, rate: 10, prize: 30000, perOrder: true, confirmed: 2100, ndrP: 100, ndrD: 30, lastActive: "2027-01-20" }, d, "2027-01-21", 12);
ok(r.status === "on-track" && r.earned === 0 && r.projected === Math.round(2100 / 20.5 * 31) * 10, "per order: projected = run rate × 10, nothing won before the target");
console.log(pass + " passed, " + fail + " failed"); if (fail) process.exit(1);
