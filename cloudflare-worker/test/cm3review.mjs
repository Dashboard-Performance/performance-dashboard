// CM3 Actions v1.2.0 — Monday / Thursday review on the last 7 settled days
import { DatabaseSync } from "node:sqlite";
import { createCm3Actions } from "../cm3actions.js";
import { cairoToday, addDays } from "../loop.js";
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.error("FAIL:", m); } else console.log("ok  :", m); };
const sq = new DatabaseSync(":memory:");
const stmt = (q, args = []) => ({ bind: (...a) => stmt(q, a), run: async () => { sq.prepare(q).run(...args); return {}; },
  first: async () => sq.prepare(q).get(...args) || null, all: async () => ({ results: sq.prepare(q).all(...args) }) });
const db = { prepare: (q) => stmt(q), batch: async (l) => { for (const s of l) await s.run(); } };
const kv = new Map(); const SYNC_CACHE = { get: async (k) => kv.get(k) || null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } };
const env = { LOOP_DB: db, SYNC_CACHE };
const D = addDays(cairoToday(), -5), days = []; for (let i = 6; i >= 0; i--) days.push(addDays(D, -i));
const H = ["DATE_GROUP,TAGER_ID,MERCHANT_NAME,PRODUCT_ID,PRODUCT_NAME,PLC_PIECES_ACTUAL,CNF_PIECES_ACTUAL,DLV_PIECES_ACTUAL,TOTAL_PPM_DELIVERED,TOTAL_CM3_DELIVERED,GROSS_PLACED_REVENUE,GROSS_DELIVERED_GMV"];
days.forEach((d, i) => {
  H.push(`${d},111,Ali,SKU_A,Bucket,10,6,3,450,-200,5000,3000`);          // loss 1400 / 7 days, 70 placed → flagged
  H.push(`${d},222,Small,SKU_B,Thing,2,1,1,100,-300,800,500`);            // big loss but only 14 placed → out
  H.push(`${d},1160154,admin-service,SKU_C,X,20,10,5,500,-900,9000,4000`); // excluded merchant
  H.push(`${d},333,Tiny,SKU_D,Y,10,6,3,450,-10,5000,3000`);               // loss 70 < 500 → out
  H.push(`${d},444,Err,SKU_E,Z,10,6,3,450,${i === 3 ? -37000000 : 50},5000,3000`); // one impossible row dropped → CM3 positive → out
});
const csv = H.join("\n");
const resp = (t, type) => new Response(t, { headers: { "Content-Type": type || "text/csv" } });
const Hd = {
  jsonResponse: (o, st) => new Response(JSON.stringify(o), { status: st || 200 }),
  staffSession: async () => ({ e: "boss@taager.com" }), staffGateOn: () => true,
  accessCfg: async () => ({ users: { "boss@taager.com": { role: "Admin" } }, roles: {} }), isOwner: () => true,
  metabaseResponse: async (env, gid) => gid === "7100000005" ? resp(csv) : gid === "7100000001" ? resp("TAGER_ID,ACC_MANAGER\n111,Asma Adel") : resp(JSON.stringify([{ PRODUCT_ID: "SKU_A", CATEGORY_L1: "home", COUNTRY: "EGY" }]), "application/json"),
  sheetText: async () => "SKU ID\nPROV1\n"
};
const C = createCm3Actions(Hd);
const call = async (action, body) => { const u = new URL("https://x/?action=" + action); const r = await C.handle(action, new Request(u, body ? { method: "POST", body: JSON.stringify(body) } : {}), u, env); return r.json(); };
let j = await call("cm3aRun", {});
ok(j.success && j.result.opened === 0, "a normal day opens no case (review mode)");
j = await call("cm3aRun", { review: true });
ok(j.success && j.result.picked === 1 && j.result.opened === 1, "review: only SKU_A qualifies (placed ≥ 30, CM3 < 0, loss ≥ 500; admin-service and the bad row left out)");
j = await call("cm3aList");
const a = j.cases.find((c) => c.id === "111|SKU_A");
ok(a && a.impact === 1400 && a.last.loss === 1400 && a.acm === "Asma Adel" && /Fix/.test(a.issue), "case carries the 7-day loss (1,400 EGP), ACM and issue");
ok(j.cfg.reviewMode && j.cfg.reviewDays.join() === "1,4", "config: review on Monday + Thursday");
j = await call("cm3aClearTodo", { confirm: "CLEAR" });
ok(j.success && j.deleted === 1, "Clear To do deletes the open cases without feedback");
j = await call("cm3aList"); ok(j.cases.length === 0, "To do is empty");
if (fails) { console.error(fails + " failed"); process.exit(1); } else console.log("cm3review: all passed");
