// Supply Actions — scactions.js: sheet parsing, note steps, flags, quick actions, op cleaning, write gate.
import { parseActions, parseQuick, parseLog, parseMessages, noteSteps, cleanOps, nameFromEmail, createSupplyActions } from "../scactions.js";
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.error("FAIL:", m); } else console.log("ok  :", m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + (JSON.stringify(a) === JSON.stringify(b) ? "" : "  got " + JSON.stringify(a) + "  want " + JSON.stringify(b)));
const H1 = ["Date filter", "All", "Refresh All", "TRUE", "How it works"], H2 = ["Action ID", "Date", "Type", "SKU", "Description", "Qty", "Decision", "Approved qty", "Confirm PO", "Status", "Note", "Approve (on Note)", "PR", "Requested qty", "Category", "Request type", "Order type", "Supplier", "Supplier code", "Unit price", "Total", "Ref", "Executed at"];
const R = (a) => { const o = new Array(23).fill(""); Object.keys(a).forEach((k) => { o[+k] = a[k]; }); return o; };
const vals = [H1, H2,
  R({ 0: "1227-S03", 1: "2026-12-27", 2: "Survey", 3: "EG030301SWFW99", 5: "432", 9: "Pending", 10: "Down in Survey Temp today (2026-12-27 13:05), qty 432. Updated from Survey Temp 2026-12-27 13:16: qty 432 -> 440.", 14: "Home" }),
  R({ 0: "1227-P04", 1: "2026-12-27", 2: "Open PO", 3: "EG050101ELQI99", 5: "100", 6: "Approve", 7: "100", 8: "TRUE", 9: "Pending", 10: "CAREFUL: the app groups lines - tell me which to use before I open the PO.", 12: "EG050101ELQI99-REQ1796", 19: "450.00", 20: "45,000" }),
  R({ 0: "1214-S01", 2: "Survey", 3: "07SB0099", 5: "2,718", 6: "Approve", 9: "Done" }),
  R({ 0: "1225-S04", 2: "Survey", 3: "X", 5: "0", 9: "Pending", 10: "Removed from Survey Temp (checked 2026-12-27 13:05): qty now 0 (was 40)." }),
  R({})];
const rows = parseActions(vals);
eq(rows.length, 4, "empty rows skipped, header rows skipped");
eq([rows[0].row, rows[0].qty, rows[0].live, rows[0].needsDecision], [3, 432, true, true], "live survey row needs a decision");
eq([rows[1].total, rows[1].confirmPo, rows[1].waitingExec, rows[1].needsDecision], [45000, true, true, false], "approved Open PO waits for execution; commas parsed");
ok(rows[1].flags.indexOf("check") >= 0 && rows[1].flags.indexOf("needsAnswer") >= 0, "CAREFUL / tell me flagged");
eq([rows[2].done, rows[2].qty, rows[2].needsDecision], [true, 2718, false], "Done row");
ok(rows[3].flags.indexOf("leftFilter") >= 0 && !rows[3].live && !rows[3].needsDecision, "zeroed survey row left the filter, no decision needed");
eq(noteSteps(rows[0].note).length, 2, "note split into its dated steps");
const q = parseQuick([["Automatic checks", "ON"], ["Last check", "2026-12-27 14:20 - Chrome disconnected before the result could be read"], ["How to use", "x"], ["ID", "Action", "What", "Run"], ["Q01", "Update approvals", "w", "TRUE", "Waiting for Chrome", "2026-12-27 13:18", "r"]]);
eq([q.auto, q.lastCheckAt, q.chromeDown, q.actions.length, q.actions[0].run], ["ON", "2026-12-27 14:20", true, 1, true], "quick actions parsed, Chrome state read from the last-check text");
const lg = parseLog([["2026-12-27 13:10", "Claude", "Step", "", "", "a", "b", ""], ["2026-12-27 14:00", "Youssef Hanafy (Dashboard)", "Dashboard decision", "1227-S03", "", "x", "", ""]]);
eq([lg[0].time, lg[0].dash], ["2026-12-27 14:00", true], "log newest first, dashboard lines marked");
eq(parseMessages([["M1227140000", "t", "Y (Dashboard)", "", "hi", "New", "", ""]])[0].status, "New", "messages parsed");
const ops = cleanOps([{ kind: "row", id: "1227-S03", set: { decision: "Approve", approvedQty: "450" }, expect: { decision: "" } }, { kind: "row", id: "bad id", set: { decision: "Approve" } }, { kind: "row", id: "1227-S03", set: { decision: "Delete" } },
  { kind: "quick", id: "Q01", value: true }, { kind: "quick", id: "Q1; drop", value: true }, { kind: "message", text: "  " }, { kind: "message", id: "1227-P04", text: "use 30 Days" }, { kind: "nuke" }]);
eq(ops.map((o) => o.kind + ":" + (o.id || "")), ["row:1227-S03", "quick:Q01", "message:1227-P04"], "only valid ops pass");
eq(nameFromEmail("somaya.youssef@taager.com"), "Somaya Youssef", "name from email");
// write gate
const json = (o, s) => ({ o, s: s || 200 });
const env = { SYNC_CACHE: { get: async () => null, put: async () => {}, delete: async () => {} }, APPS_SCRIPT_URL: "" };
const mk = (email) => createSupplyActions({ jsonResponse: json, staffGateOn: () => true, isOwner: (e) => e === "owner@taager.com", staffSession: async () => ({ e: email }) });
const req = (body) => ({ method: "POST", text: async () => JSON.stringify(body) });
const r1 = await mk("viewer@taager.com").handle("scaWrite", req({ ops: [{ kind: "refreshAll", value: true }] }), new URL("https://x/?action=scaWrite"), env);
eq(r1.s, 403, "a non-owner cannot write");
const r2 = await mk("owner@taager.com").handle("scaWrite", req({ ops: [] }), new URL("https://x/?action=scaWrite"), env);
eq(r2.s, 400, "owner with nothing to change → 400");
const r3 = await createSupplyActions({ jsonResponse: json, staffGateOn: () => true, isOwner: () => true, staffSession: async () => null }).handle("scaList", { method: "GET" }, new URL("https://x/?action=scaList"), env);
eq(r3.s, 401, "no session → 401");
if (fails) { console.error(fails + " FAILED"); process.exit(1); } else console.log("all passed");
