// =============================================================================
// v1.18.46 — SUPPLY ACTIONS: the dashboard face of the "Action's Supply Chain" Google Sheet.
//
//   The sheet stays the source of truth. Claude's 10-minute scheduled check (Somaya's Claude account) reads it and does the work in
//   the purchase-request app and Odoo. The dashboard reads the sheet and writes ONLY the controls that check already reads:
//     Decision (G) · Approved qty (H) · Confirm PO (I) · Approve (on Note) (L) · Refresh All (Actions!D1) · Run ticks (Quick Actions D)
//     · Automatic checks (Quick Actions B1) · and a new "Dashboard Messages" tab (a message to Claude, answered there).
//   Rows are addressed by Action ID (column A), found again at write time; Done rows can't be changed; every change is logged in the
//   sheet's Log tab as "<name> (Dashboard)". Only the owners (Youssef, Somaya) can write; any staff user whose role opens the page reads.
//
//   GET  ?action=scaList[&fresh=1]    → { success, at, me:{email,canDecide}, rows:[…], quick:{…}, log:[…], messages:[…] }
//   POST ?action=scaWrite  { ops:[ {kind:"row", id, set:{decision|approvedQty|confirmPo|answer}, expect:{…}} | {kind:"refreshAll", value}
//                                 | {kind:"quick", id:"Q01", value} | {kind:"auto", value} | {kind:"message", id?, text} ] }
// =============================================================================
export const SCA_SHEET_ID = "1NExHZ__-rhv733Es_hXo3EhDttLio9V7z1ZYHQY0Sy0";
const KV_KEY = "sca:doc", FRESH_S = 45;
const COLS = ["id", "date", "type", "sku", "desc", "qty", "decision", "approvedQty", "confirmPo", "status", "note", "answer", "pr", "reqQty",
  "category", "reqType", "orderType", "supplier", "supplierCode", "price", "total", "ref", "executedAt"];
const num = (v) => { const s = String(v == null ? "" : v).replace(/,/g, "").trim(); if (s === "") return null; const x = Number(s); return Number.isFinite(x) ? x : null; };
const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, n);

// The long Note is one cell that each check appends to. Split it into its dated steps so the page can show "latest" + the history.
const STEP_RE = /\s+(?=(?:Updated from Survey Temp|Removed from Survey Temp|Back in Survey Temp|Qty now 0 here|Qty is 0 here|Refresh All at|Correction \d|Closed for \d|Sent to the app|EXECUTED|BUDGET APPROVED|APPROVED in Odoo|Approved \d|Opened |PO P\d+ |Note: PO|CHECK before|CAREFUL|Down (?:again )?in Survey Temp|New in (?:the app|Survey Temp)|\d{1,2} Dec \d{1,2}:\d{2}:|20\d\d-\d\d-\d\d \d\d:\d\d:)\b)/;
export function noteSteps(note) { const s = String(note || "").trim(); if (!s) return []; return s.split(STEP_RE).map((x) => x.trim()).filter(Boolean); }

export function flagsOf(r) {
  const n = r.note || "", f = [];
  if (/CHECK before approving|CAREFUL/i.test(n)) f.push("check");
  if (/already In transit|is already In transit|In transit for this SKU/i.test(n)) f.push("inTransit");
  if (/More than requested|although only \d|although \d+ were requested/i.test(n)) f.push("moreThanRequested");
  if (/tell me|which terms to use|Waiting for your Decision/i.test(n) && /tell me/i.test(n)) f.push("needsAnswer");
  if (/NOT sent|was NOT|never sent|NOT be sent/i.test(n)) f.push("notSent");
  if (/not in my mapping|no Odoo vendor mapped/i.test(n)) f.push("unmapped");
  if (/Removed from Survey Temp/i.test(n) && (r.qty || 0) === 0) f.push("leftFilter");
  return f;
}
export function parseActions(vals) {
  const rows = [];
  for (let i = 2; i < (vals || []).length; i++) {
    const v = vals[i]; if (!v || !String(v[0] || "").trim()) continue;
    const o = { row: i + 1 };
    COLS.forEach((k, j) => { o[k] = String(v[j] == null ? "" : v[j]).trim(); });
    o.qty = num(o.qty); o.approvedQty = num(o.approvedQty); o.reqQty = num(o.reqQty); o.price = num(o.price); o.total = num(o.total);
    o.confirmPo = String(o.confirmPo).toUpperCase() === "TRUE";
    o.done = o.status.toLowerCase() === "done";
    o.live = o.type === "Survey" && !o.done && (o.qty || 0) > 0;
    o.waitingExec = o.decision === "Approve" && !o.done;
    o.needsDecision = !o.done && !o.decision && (o.type === "Open PO" || o.type === "Fix" || o.live);
    o.steps = noteSteps(o.note);
    o.flags = flagsOf(o);
    rows.push(o);
  }
  return rows;
}
export function parseQuick(vals) {
  const q = { auto: "", lastCheck: "", lastCheckAt: "", actions: [] };
  (vals || []).forEach((v) => {
    const a = String(v[0] || "").trim();
    if (/^automatic checks$/i.test(a)) q.auto = String(v[1] || "").trim().toUpperCase();
    else if (/^last check$/i.test(a)) { q.lastCheck = String(v[1] || "").trim(); const m = q.lastCheck.match(/(20\d\d-\d\d-\d\d \d\d:\d\d)/); q.lastCheckAt = m ? m[1] : ""; }
    else if (/^Q\d+$/.test(a)) q.actions.push({ id: a, name: String(v[1] || ""), what: String(v[2] || ""), run: String(v[3] || "").toUpperCase() === "TRUE", status: String(v[4] || ""), lastRun: String(v[5] || ""), result: String(v[6] || "") });
  });
  q.chromeDown = /chrome (?:is )?not connected|waiting for chrome|no chrome|chrome disconnected|not usable/i.test(q.lastCheck);
  return q;
}
export function parseLog(vals) {
  return (vals || []).filter((v) => String(v[0] || "").trim()).map((v) => ({ time: v[0], by: v[1], step: v[2], id: v[3], sku: v[4], what: v[5], result: v[6], ref: v[7], dash: /\(Dashboard\)/.test(String(v[1] || "")) })).reverse();
}
export function parseMessages(vals) {
  return (vals || []).filter((v) => String(v[0] || "").trim()).map((v) => ({ id: v[0], time: v[1], from: v[2], actionId: v[3], text: v[4], status: v[5] || "New", reply: v[6], repliedAt: v[7] })).reverse();
}
export function nameFromEmail(e) {
  return String(e || "").split("@")[0].split(/[._-]+/).filter(Boolean).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ") || String(e || "");
}
// what the page may send, checked here before it goes to Apps Script (Apps Script checks it again against the live sheet)
export function cleanOps(ops) {
  const out = [];
  (Array.isArray(ops) ? ops : []).slice(0, 60).forEach((op) => {
    if (!op || typeof op !== "object") return;
    if (op.kind === "row") {
      const id = clip(op.id, 20); if (!/^\d{4}-[A-Z]\d{2,3}$/.test(id)) return;
      const set = {}, expect = {};
      ["decision", "approvedQty", "confirmPo", "answer"].forEach((k) => { if (op.set && Object.prototype.hasOwnProperty.call(op.set, k)) set[k] = k === "confirmPo" ? !!op.set[k] : clip(op.set[k], k === "answer" ? 300 : 20); if (op.expect && Object.prototype.hasOwnProperty.call(op.expect, k)) expect[k] = clip(op.expect[k], 300); });
      if (set.decision !== undefined && ["", "Approve", "Hold", "Reject"].indexOf(set.decision) < 0) return;
      if (Object.keys(set).length) out.push({ kind: "row", id, set, expect, note: clip(op.note, 300) });
    } else if (op.kind === "refreshAll" || op.kind === "auto") out.push({ kind: op.kind, value: !!op.value });
    else if (op.kind === "quick") { const id = clip(op.id, 5); if (/^Q\d{2}$/.test(id)) out.push({ kind: "quick", id, value: !!op.value }); }
    else if (op.kind === "message") { const t = clip(op.text, 1500); if (t) out.push({ kind: "message", id: clip(op.id, 20), text: t }); }
  });
  return out;
}

async function callScript(env, payload) {
  if (!env.APPS_SCRIPT_URL) throw new Error("APPS_SCRIPT_URL is not set on the Worker");
  const r = await fetch(env.APPS_SCRIPT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(Object.assign({ serviceKey: env.SERVICE_KEY || "" }, payload)), redirect: "follow" });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (!j) throw new Error("Apps Script did not answer (HTTP " + r.status + ") - is the new Code.gs deployed as a New version?");
  if (j.success !== true) throw new Error(j.message || "Unknown action - deploy the new Code.gs as a New version.");
  return j;
}
export function buildDoc(j) {
  return { at: new Date().toISOString(), edited: j.edited || "", rows: parseActions(j.actions), quick: parseQuick(j.quick), log: parseLog(j.log), logTotal: j.logTotal || 0, messages: parseMessages(j.messages), sheetId: SCA_SHEET_ID };
}

export function createSupplyActions(H) {
  // H = { jsonResponse, staffSession, staffGateOn, isOwner }
  const json = H.jsonResponse;
  const ACTIONS = ["scaList", "scaWrite"];
  async function who(request, url, env, action) {
    if (!H.staffGateOn(env)) { const e = String(url.searchParams.get("email") || "").toLowerCase(); return { email: e, canDecide: H.isOwner(e) }; }
    const s = await H.staffSession(request, url, env, action); if (!s || s.pending) return null;
    const e = String(s.e || "").toLowerCase(); return { email: e, canDecide: H.isOwner(e) };
  }
  async function handle(action, request, url, env) {
    const me = await who(request, url, env, action);
    if (!me) return json({ success: false, code: "staff_auth", message: "Please sign in again." }, 401);
    if (!env.SYNC_CACHE) return json({ success: false, message: "KV (SYNC_CACHE) is not bound." }, 503);
    if (action === "scaList") {
      const fresh = url.searchParams.get("fresh") === "1";
      let doc = null; try { doc = JSON.parse((await env.SYNC_CACHE.get(KV_KEY)) || "null"); } catch (e) {}
      const age = doc && doc.at ? (Date.now() - Date.parse(doc.at)) / 1000 : Infinity;
      if (doc && !fresh && age < FRESH_S) return json(Object.assign({}, doc, { success: true, me, ageSec: Math.round(age) }));
      try {
        const nd = buildDoc(await callScript(env, { action: "sca_read" }));
        if (doc && doc.rows && doc.rows.length > 50 && nd.rows.length < doc.rows.length * 0.5) throw new Error("the sheet came back with " + nd.rows.length + " rows (last good: " + doc.rows.length + ") - kept the last good copy");
        await env.SYNC_CACHE.put(KV_KEY, JSON.stringify(nd)).catch(() => {});
        return json(Object.assign({}, nd, { success: true, me, ageSec: 0 }));
      } catch (e) {
        if (doc) return json(Object.assign({}, doc, { success: true, me, stale: true, ageSec: Math.round(age), error: (e && e.message) || String(e) }));
        return json({ success: false, message: (e && e.message) || String(e) }, 502);
      }
    }
    if (action === "scaWrite") {
      if (request.method !== "POST") return json({ success: false, message: "POST only." }, 405);
      if (!me.canDecide) return json({ success: false, message: "Only Youssef and Somaya can take decisions on Supply Actions." }, 403);
      let b = null; try { b = JSON.parse(await request.text()); } catch (e) {}
      const ops = cleanOps(b && b.ops);
      if (!ops.length) return json({ success: false, message: "Nothing to change." }, 400);
      try {
        const j = await callScript(env, { action: "sca_write", by: me.email, byName: nameFromEmail(me.email), ops });
        await env.SYNC_CACHE.delete(KV_KEY).catch(() => {});
        return json({ success: true, results: j.results || [], at: j.at });
      } catch (e) { return json({ success: false, message: (e && e.message) || String(e) }, 502); }
    }
    return json({ success: false, message: "Unknown action." }, 400);
  }
  return { isScaAction: (a) => ACTIONS.indexOf(a) >= 0, handle };
}
