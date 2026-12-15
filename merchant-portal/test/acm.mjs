import worker from "../src/worker.js";
function makeKV() { const m = new Map(); return { _m: m,
  async get(k, o) { const e = m.get(k); if (!e) return null; const t = (o && o.type) || "text"; if (t === "arrayBuffer") return e instanceof ArrayBuffer ? e : new TextEncoder().encode(e).buffer; return typeof e === "string" ? e : new TextDecoder().decode(e); },
  async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); },
  async list({ prefix }) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }; } }; }
const head = ["MONTH","COUNTRY","TAGER_ID","TAGER_NAME","ACC_MANAGER","DELIVERED_GMV","PLACED_ORDERS","CONFIRMED_ORDERS","DELIVERED_ORDERS","CR","DR","NDR","SEGMENT","NEW_SEGMENT","PLACED_PCS","CONFIRMED_PCS","DELIVERED_PCS"];
const R = (mo, id, nm, acm, gmv) => [mo,"EG",id,nm,acm,gmv,10,8,6,"","","","Gold","",12,9,7].join(",");
const csv = [head.join(","), R("2026-11-01","1","S1","Ahmed Reda",100), R("2026-12-01","1","S1","Ahmed Reda",200), R("2026-12-01","2","S2","Ahmed Reda",50),
  R("2026-11-01","3","S3","Ahmed Reda",70), R("2026-12-01","3","S3","Fady Safwat",80), R("2026-12-01","4","S4","Unassigned",5), R("2026-12-01","5","S5","Thanaa Lotfy",9)].join("\n") + "\n";
const mails = []; let staffChecks = 0;
globalThis.fetch = async (url, o) => { url = String(url);
  if (url.includes("/query/csv")) return new Response(csv);
  if (url.includes("api.resend.com")) { mails.push(JSON.parse(o.body).to[0]); return new Response("{}"); }
  if (url.includes("action=portalStaffCheck")) { const b = JSON.parse(o.body); staffChecks++; return new Response(JSON.stringify(b.password === "Dash#Pass2026" ? { success: true, name: "X" } : { success: false })); }
  if (url.startsWith("https://dash.example")) return new Response(JSON.stringify({ users: {
    "ahmed.reda@taager.com": { role: "Account Manager" }, "fady.safwat@taager.com": { role: "Admin", acm: "Fady Safwat" },
    "sanaa.lotfy@taager.com": { role: "Account Manager" }, "x@taager.com": { role: "Commercial" }, "old@taager.com": { role: "Account Manager", status: "inactive" } } }));
  throw new Error("fetch " + url); };
const env = { PORTAL_KV: makeKV(), ADMIN_KEY: "admin-key-1234567890", SESSION_SECRET: "s".repeat(40), MERCHANT_QUERY_URL: "https://mb.example/public/question/5761d362-9da0-4f6a-9c83-2d569d8c5f38", RESEND_API_KEY: "x", MAIL_FROM: "a@b.c", DASHBOARD_WORKER_URL: "https://dash.example/", DASHBOARD_SERVICE_KEY: "svc-key-1234567890" };
const ctx = { waitUntil() {} }, O = "https://portal.example";
async function call(p, { method = "GET", body, cookie, admin, mid } = {}) { const h = { "X-Portal": "1", Origin: O, "CF-Connecting-IP": "9.9.9.9" }; if (mid) h["X-Portal-Mid"] = mid; if (body) h["Content-Type"] = "application/json"; if (cookie) h.Cookie = cookie; if (admin) h["X-Admin-Key"] = admin;
  const r = await worker.fetch(new Request(O + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, ctx); const sc = r.headers.get("Set-Cookie"); const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; } return { s: r.status, j, cookie: sc ? sc.split(";")[0] : null }; }
let ok = 0, bad = 0; const t = (n, c) => { if (c) { ok++; console.log("  ✓ " + n); } else { bad++; console.log("  ✗ " + n); } };
const A = env.ADMIN_KEY;
let r = await call("/api/admin/import-acms", { method: "POST", body: {}, admin: A }); t("refuses before the ACM map exists", r.s === 409);
await worker.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((x) => setTimeout(x, 300));
const map = JSON.parse(env.PORTAL_KV._m.get("acm:map")).map; console.log("  map", JSON.stringify(map));
t("merchant 3 follows its latest-month ACM (Fady)", map["fady safwat"].ids.join() === "3" && map["ahmed reda"].ids.sort().join() === "1,2");
t("Unassigned is not an ACM", !map["unassigned"]);
r = await call("/api/admin/import-acms", { method: "POST", body: {}, admin: A });
const res = r.j.results; console.log("  results", JSON.stringify(res.map((x) => [x.email, x.acm, x.merchants, !!x.created])), "uncovered", JSON.stringify(r.j.uncovered));
t("ahmed.reda + fady (Admin with ACM) + sanaa imported; inactive / non-ACM skipped", res.length === 3 && !res.find((x) => x.email.startsWith("old")) && !res.find((x) => x.email.startsWith("x@")));
t("Thanaa Lotfy reported as uncovered", r.j.uncovered.some((x) => x.acm === "Thanaa Lotfy"));
t("sanaa (no merchants under \"Sanaa Lotfy\") skipped, 2 invites sent", res.find((x) => x.email.startsWith("sanaa")).skipped && mails.length === 2);
t("import sends no set-password links", res.every((x) => !x.link));
r = await call("/api/login", { method: "POST", body: { email: "ahmed.reda@taager.com", password: "wrong-password-1" } }); t("wrong dashboard password refused", r.s === 401);
r = await call("/api/login", { method: "POST", body: { email: "ahmed.reda@taager.com", password: "Dash#Pass2026" } }); t("dashboard password signs the ACM in", r.s === 200 && !!r.cookie);
const ck = r.cookie;
r = await call("/api/me", { cookie: ck }); t("me shows acm + 2 merchants", r.j.acm === "Ahmed Reda" && r.j.merchantIds.sort().join() === "1,2");
r = await call("/api/data", { cookie: ck }); t("data has both merchants, nobody else", r.j.merchants.map((m) => m.id).sort().join() === "1,2" && !JSON.stringify(r.j).includes("Ahmed Reda"));
t("stored account keeps its own (empty) Merchant IDs", JSON.parse(env.PORTAL_KV._m.get("acct:ahmed.reda@taager.com")).merchantIds.length === 0);
r = await call("/api/data", { cookie: ck, mid: "2" }); t("filter: one merchant picked → only merchant 2", r.j.merchants.map((m) => m.id).join() === "2");
r = await call("/api/data", { cookie: ck, mid: "4" }); t("filter: a merchant that is not his is ignored (still 1,2)", r.j.merchants.map((m) => m.id).sort().join() === "1,2");
r = await call("/api/me", { cookie: ck, mid: "2" }); t("filter: /api/me keeps the full list", r.j.merchantIds.length === 2);
r = await call("/api/admin/accounts", { admin: A }); t("admin list shows acm", r.j.accounts.find((a) => a.email.startsWith("fady")).acm === "Fady Safwat");
r = await call("/api/admin/import-acms", { method: "POST", body: {}, admin: A }); t("re-import only updates, no new emails", r.j.results.filter((x) => x.updated).length === 2 && mails.length === 2);
// a brand-new ACM with no portal account yet: created on first sign-in
env.PORTAL_KV._m.delete("acct:fady.safwat@taager.com");
r = await call("/api/login", { method: "POST", body: { email: "fady.safwat@taager.com", password: "Dash#Pass2026" } }); t("Admin+ACM (Fady) auto-created on first sign-in", r.s === 200);
r = await call("/api/me", { cookie: r.cookie }); t("Fady sees his merchant (3)", r.j.merchantIds.join() === "3");
r = await call("/api/login", { method: "POST", body: { email: "x@taager.com", password: "Dash#Pass2026" } }); t("non-ACM staff refused", r.s === 403);
r = await call("/api/login", { method: "POST", body: { email: "sanaa.lotfy@taager.com", password: "Dash#Pass2026" } }); t("ACM with no merchants gets a clear message", r.s === 403 && /No merchants/.test(r.j.error));
r = await call("/api/login", { method: "POST", body: { email: "fady.safwat@taager.com", password: "nope-nope-nope" } }); t("wrong password for an ACM refused", r.s === 401);
console.log(ok + " passed, " + bad + " failed"); process.exit(bad ? 1 : 0);
