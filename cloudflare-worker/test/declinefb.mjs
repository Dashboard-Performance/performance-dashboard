// Decline Matches feedback (declinefb.js): ACM first, assign to Commercial / Supply Chain, their parts, locks, pending + export.
import { DatabaseSync } from "node:sqlite";
import { createDeclineFeedback } from "../declinefb.js";
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.error("FAIL:", m); } else console.log("ok  :", m); };

// D1-shaped wrapper over node:sqlite
const sq = new DatabaseSync(":memory:");
const stmt = (q, args = []) => ({
  bind: (...a) => stmt(q, a),
  run: async () => { sq.prepare(q).run(...args); return { success: true }; },
  first: async () => sq.prepare(q).get(...args) || null,
  all: async () => ({ results: sq.prepare(q).all(...args) })
});
const db = { prepare: (q) => stmt(q), batch: async (l) => { for (const s of l) await s.run(); } };
const env = { LOOP_DB: db };
const USERS = {
  "acm@taager.com": { role: "Account Manager", acm: "Marwan Gamal" }, "other@taager.com": { role: "Account Manager", acm: "Amgad Metwally" },
  "com@taager.com": { role: "Commercial" }, "sc@taager.com": { role: "Supply Chain" }, "boss@taager.com": { role: "Admin" }
};
let current = "acm@taager.com";
const H = {
  jsonResponse: (o, st) => new Response(JSON.stringify(o), { status: st || 200 }),
  staffSession: async () => ({ e: current, r: "" }), staffGateOn: () => true,
  accessCfg: async () => ({ users: USERS, roles: {} }), isOwner: (e) => e === "boss@taager.com"
};
const D = createDeclineFeedback(H);
const call = async (who, action, q, body) => {
  current = who; const u = new URL("https://x/?action=" + action + (q || ""));
  const r = await D.handle(action, new Request(u, body ? { method: "POST", body: JSON.stringify(body) } : {}), u, env);
  return [r.status, await r.json()];
};
const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10), key = "73525||SE0105";
const row = { skuId: "SE0105", skuName: "Sewing", merchantId: "73525", merchantName: "M", acm: "Marwan Gamal", basis: "Last month", lmAvg: 40, d7Avg: 30, base: 40, y: 10, drop: 30, lostGmv: 9000, cause: "Demand drop", stock: 100, locked: 0 };

let [st, j] = await call("com@taager.com", "dfbSave", "", { day, key, row, part: "commercial", text: "x" });
ok(st === 403, "Commercial cannot start a record before the ACM");
[st, j] = await call("other@taager.com", "dfbSave", "", { day, key, row, part: "acm", text: "x" });
ok(st === 403, "another merchant's ACM cannot write");
[st, j] = await call("acm@taager.com", "dfbSave", "", { day, key, row, part: "acm", text: "Price went up — commercial to check", assign: { commercial: true } });
ok(st === 200 && j.item.acm_fb && j.item.assign_com === 1 && j.item.assign_sc === 0, "ACM saves + assigns Commercial");
[st, j] = await call("acm@taager.com", "dfbSave", "", { day, key, row, part: "acm", text: "changed" });
ok(st === 409 && j.locked, "ACM feedback is locked after saving");
[st, j] = await call("sc@taager.com", "dfbSave", "", { day, key, row, part: "supply", text: "x" });
ok(st === 403, "Supply Chain cannot write before it is assigned");
[st, j] = await call("acm@taager.com", "dfbAssign", "", { day, key, row, assign: { supply: true } });
ok(st === 200 && j.item.assign_sc === 1, "ACM adds Supply Chain later");
[st, j] = await call("sc@taager.com", "dfbPending", "");
ok(st === 200 && j.items.length === 1 && j.items[0].canSupply && !j.items[0].canCommercial, "pending list shows it to Supply Chain (can write supply only)");
[st, j] = await call("com@taager.com", "dfbSave", "", { day, key, row, part: "commercial", text: "Price fixed" });
ok(st === 200 && j.item.com_fb === "Price fixed", "Commercial writes its part");
[st, j] = await call("sc@taager.com", "dfbSave", "", { day, key, row, part: "supply", text: "Stock arrives Sunday" });
ok(st === 200 && j.item.sc_by === "sc@taager.com", "Supply Chain writes its part");
[st, j] = await call("com@taager.com", "dfbPending", "");
ok(j.items.length === 0, "nothing pending once both teams answered");
[st, j] = await call("boss@taager.com", "dfbSave", "", { day, key, row, part: "acm", text: "admin edit" });
ok(st === 200 && j.item.acm_fb === "admin edit", "Admin can still edit a locked part");
[st, j] = await call("other@taager.com", "dfbList", "&day=" + day);
ok(st === 200 && j.items[key] && !j.items[key].canAcm && !j.items[key].canAssign, "list: everyone can read, not write");
[st, j] = await call("other@taager.com", "dfbExport", "&from=" + day + "&to=" + day);
ok(st === 200 && j.items.length === 1 && j.items[0].com_fb === "Price fixed" && j.items[0].drop_pcs === 30, "export carries all teams + the match numbers");
// v1.18.31 — snapshot of all matches of the day: rows without feedback show in the export; an existing record keeps its feedback
const row2 = Object.assign({}, row, { skuId: "EG050101CAMA99", merchantId: "2111690", drop: 12 });
[st, j] = await call("com@taager.com", "dfbSnapshot", "", { day, rows: [{ key, row }, { key: "2111690||EG050101CAMA99", row: row2 }] });
ok(st === 200 && j.stored === 2, "any staff member can store the day's matches");
[st, j] = await call("other@taager.com", "dfbExport", "&from=" + day + "&to=" + day);
ok(j.items.length === 2 && j.items.find(r => r.mkey === key).com_fb === "Price fixed" && !j.items.find(r => r.sku === "EG050101CAMA99").acm_fb, "export lists matches with and without feedback; feedback kept");
[st, j] = await call("com@taager.com", "dfbSnapshot", "", { day: "2020-01-01", rows: [] });
ok(st === 409, "old days cannot be stored");

// v1.18.32 — follow-up / closed tracking
{
  const k2 = "73525||SE0200", r2 = Object.assign({}, row, { skuId: "SE0200" }), k3 = "73525||SE0300", r3 = Object.assign({}, row, { skuId: "SE0300" });
  let [s1, a] = await call("acm@taager.com", "dfbSave", "", { day, key: k2, row: r2, part: "acm", text: "promo next week", outcome: "bogus" });
  ok(s1 === 400, "a wrong outcome is refused");
  [s1, a] = await call("acm@taager.com", "dfbSave", "", { day, key: k2, row: r2, part: "acm", text: "promo next week", outcome: "scale" });
  ok(s1 === 200 && a.track && a.track.status === "follow" && a.track.follow_on > day && a.track.rounds === 1, "Will scale again → follow, follow-up date set");
  [s1, a] = await call("acm@taager.com", "dfbSave", "", { day, key: k3, row: r3, part: "acm", text: "merchant stopped ads", outcome: "stop" });
  ok(s1 === 200 && a.track.status === "closed" && !a.track.follow_on, "Won't scale → closed");
  [s1, a] = await call("other@taager.com", "dfbTrack", "");
  const byK = Object.fromEntries(a.items.map((t) => [t.mkey, t]));
  ok(s1 === 200 && byK[k2] && byK[k3] && byK[key] && byK[key].legacy === 1 && !byK[k2].canEdit, "track list: follow + closed + old feedback without an outcome (legacy follow)");
  [s1, a] = await call("other@taager.com", "dfbTrackSet", "", { key: k3, status: "resolved" });
  ok(s1 === 403, "another ACM cannot reopen");
  [s1, a] = await call("acm@taager.com", "dfbTrackSet", "", { key: k3, status: "resolved" });
  [s1, a] = await call("acm@taager.com", "dfbTrack", "");
  ok(!a.items.some((t) => t.mkey === k3), "reopened match leaves the closed list");
  [s1, a] = await call("acm@taager.com", "dfbTrackSet", "", { key, status: "resolved", row });
  [s1, a] = await call("acm@taager.com", "dfbTrack", "");
  ok(!a.items.some((t) => t.mkey === key), "a legacy follow can be sent back to the daily list too");
}
// v1.18.39 — a due follow-up comes back with the teams it was assigned to
{
  const k4 = "73525||SE0400", r4 = Object.assign({}, row, { skuId: "SE0400" }), d0 = "2026-01-01";
  const addD = (d, n) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const today = new Date(Date.now()).toISOString().slice(0, 10), dPrev = addD(today, -4), dDue = addD(today, -1);
  let [s1, a] = await call("acm@taager.com", "dfbSave", "", { day: dPrev, key: k4, row: r4, part: "acm", text: "price high", outcome: "scale", followOn: addD(dPrev, 3), assign: { commercial: true } });
  ok(s1 === 200 && a.item.assign_com === 1 && a.track.follow_on === dDue, "follow-up saved with a Commercial assignment");
  [s1, a] = await call("com@taager.com", "dfbSnapshot", "", { day: dDue, rows: [{ key: k4, row: r4 }] });
  ok(s1 === 200 && a.carried === 1, "snapshot on the due day carries the assignment");
  [s1, a] = await call("com@taager.com", "dfbList", "&day=" + dDue);
  ok(a.items[k4] && a.items[k4].assign_com === 1 && a.items[k4].assign_sc === 0 && /follow-up/.test(a.items[k4].assigned_by) && a.items[k4].canCommercial, "Commercial sees the due follow-up and can answer it");
  [s1, a] = await call("com@taager.com", "dfbSnapshot", "", { day: dDue, rows: [{ key: k4, row: r4 }] });
  ok(a.carried === 0, "a second snapshot does not touch it again");
  const k5 = "73525||SE0500", r5 = Object.assign({}, row, { skuId: "SE0500" });
  await call("acm@taager.com", "dfbSave", "", { day: dPrev, key: k5, row: r5, part: "acm", text: "later", outcome: "scale", followOn: addD(today, 5), assign: { supply: true } });
  [s1, a] = await call("com@taager.com", "dfbSnapshot", "", { day: dDue, rows: [{ key: k5, row: r5 }] });
  [s1, a] = await call("com@taager.com", "dfbList", "&day=" + dDue);
  ok(a.items[k5] && a.items[k5].assign_sc === 0, "a follow-up that is not due yet is not assigned again");
}
if (fails) { console.error(fails + " failed"); process.exit(1); } else console.log("declinefb: all passed");
