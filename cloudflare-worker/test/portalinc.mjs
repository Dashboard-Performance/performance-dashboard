// v1.18.42 — merchant portal Incentives Tracker endpoint logic (portalinc.js)
import { parseIncTargets, incActuals, buildPortalIncentives } from "../portalinc.js";
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.error("FAIL:", m); } else console.log("ok  :", m); };
const cell = (v, f) => ({ v, f });
const payload = { table: { rows: [
  { c: [cell("Incentive targets — January")] },
  { c: [cell("TAGER_ID"), cell("TAGER_NAME"), cell("TIER"), cell("BEHAVIOR"), cell("TARGET"), cell("RATE USED"), cell("PRIZE")] },
  { c: [cell(1001), cell("Shop A"), cell("Gold"), cell("Growing"), cell(300), cell(7), cell(2100)] },
  { c: [cell(1002), cell("Shop B"), cell(""), cell(""), cell(100), cell(null), cell(null)] },
  { c: [cell(1003), cell("No target"), cell(""), cell(""), cell(0), cell(7), cell(0)] },
  { c: [cell(1001), cell("dup"), cell(""), cell(""), cell(50), cell(7), cell(350)] }
] } };
const t = parseIncTargets(payload);
ok(t.length === 2 && t[0].id === "1001" && t[0].prize === 2100 && t[0].tier === "Gold", "targets: header row found under a title row, prize from the file");
ok(t[1].prize === 700 && t[1].rate === 7, "targets: no PRIZE → target × 7 rounded to 50");
const csv = "DAY,COUNTRY,TAGER_ID,TAGER_NAME,PLACED_ORDERS,CONFIRMED,DELIVERED,TOTAL_PROFIT\n" +
  ["2027-01-01,EGY,1001,A,20,12,6,999", "2027-01-05,EGY,1001,A,20,12,8,999", "2027-01-15,EGY,1001,A,10,6,0,999", "2027-01-20,EGY,2000,X,1,1,0,1",
   "2026-12-31,EGY,1001,A,50,50,50,999", "2027-01-05,SAU,1002,B,30,30,30,0", "2027-01-08,EGY,1160154,T,5,5,5,0"].join("\n") + "\n";
const a = incActuals(csv, ["1001", "1002", "1160154"], "2027-01", true);
ok(a.lastDay === "2027-01-20", "newest day of the month across all merchants");
ok(a.ndrTo === "2027-01-15" && a.ndrFrom === "2027-01-09", "NDR window = 7 days ending 5 days before the newest day");
ok(a.byId["1001"].confirmed === 30 && a.byId["1001"].placed === 50 && a.byId["1001"].lastActive === "2027-01-15", "month actuals (December row left out)");
ok(a.byId["1001"].ndrPlaced === 10 && a.byId["1001"].ndrDelivered === 0, "NDR window counts only its days");
ok(!a.byId["1002"] && a.byId["1160154"].confirmed === 5, "non-EGY rows dropped, tele-sales merchant kept");
ok(!JSON.stringify(a).includes("999"), "no profit / CM3 numbers leave the endpoint");
const closed = incActuals(csv, ["1001"], "2027-01", false);
ok(closed.ndrFrom === null && closed.byId["1001"].ndrPlaced === 0, "closed month: no NDR window (the page uses the whole month)");
const kv = { "targets:incentive.2027-01": payload };
let b = await buildPortalIncentives({}, "2027-01", "2027-01", async (k) => kv[k] || null, async () => csv);
ok(b.success && b.uploaded && b.rows.length === 2 && b.rows[1].confirmed === 0, "endpoint body: every target merchant, zero actuals when none");
b = await buildPortalIncentives({}, "2027-02", "2027-01", async (k) => kv[k] || null, async () => csv);
ok(b.success && !b.uploaded && !b.rows.length, "no upload for the month → uploaded:false");
if (fails) { console.error(fails + " failed"); process.exit(1); } else console.log("portalinc: all passed");
// ---- v1.18.43 overrides (Nashaat 73525, December 2026)
{
  const { INCENTIVE_OVERRIDES, applyIncOverrides } = await import("../portalinc.js");
  const fs = await import("node:fs");
  const app = fs.readFileSync(new URL("../../js/app.js", import.meta.url), "utf8");
  const m = /const INCENTIVE_OVERRIDES = (\{[\s\S]*?\n\});/.exec(app);
  const appOv = m ? Function("return " + m[1])() : null;
  const strip = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([i, x]) => [i, { target: x.target, rate: x.rate, perOrder: x.perOrder, uncapped: x.uncapped }]))])));
  ok(appOv && strip(appOv) === strip(INCENTIVE_OVERRIDES), "dashboard and portal have the same incentive overrides");
  const rows = applyIncOverrides("2026-12", [{ id: "73525", name: "Nashaat", target: 7719, prize: 54050, rate: 7 }, { id: "1", target: 10, prize: 70, rate: 7 }]);
  ok(rows[0].target === 3000 && rows[0].rate === 10 && rows[0].perOrder && rows[0].uncapped && rows[0].prize === 30000 && rows[0].name === "Nashaat", "73525 → target 3,000 · 10 EGP per order · no cap");
  ok(rows[1].target === 10 && !rows[1].perOrder, "other merchants untouched");
  ok(applyIncOverrides("2027-01", rows.slice(1)).length === 1, "override only for its month");
  const pl = { table: { rows: [{ c: [{ v: "TAGER_ID" }, { v: "TARGET" }, { v: "RATE" }, { v: "PAYOUT TYPE" }, { v: "CAP" }] }, { c: [{ v: 5 }, { v: 100 }, { v: 10 }, { v: "Per order" }, { v: "No" }] }] } };
  const t2 = parseIncTargets(pl)[0];
  ok(t2.perOrder && t2.uncapped, "file columns PAYOUT TYPE = Per order and CAP = No work too");
  if (fails) process.exit(1);
}
