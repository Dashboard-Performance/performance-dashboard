// v1.18.14 — Center Control AI (phase 1) · v1.18.15: free engine = Cloudflare Workers AI (env.AI), capped under the free 10,000 neurons / day
//
//   POST ?action=aiChat        (signed-in staff) → one round with Claude. The browser runs the tools on the data it already has
//                              (so nobody sees numbers their role can't open) and sends the results back in the next round.
//   GET  ?action=aiUsage       (signed-in staff) → what is left for me today + whether the assistant is on.
//   GET  ?action=aiAdmin       (Admin, X-Admin-Key) → settings + usage per person (today / 7 days) + the last questions.
//   POST ?action=aiConfigSave  (Admin, X-Admin-Key) → save the limits (KV "ai:config").
//
// The Anthropic key is a Worker secret:   npx wrangler secret put ANTHROPIC_API_KEY
// Limits: questions per person per day, $ per person per day, $ for everybody per day, tool rounds per question.
// Storage: the Command Loop D1 (LOOP_DB) — tables are created on the first call. Questions older than 90 days are deleted.

const DAY_MS = 86400000;
const LOG_RETENTION_DAYS = 90;
const MAX_BODY = 260000, MAX_MESSAGES = 40, MAX_BLOCK_CHARS = 16000;
const CFG_KEY = "ai:config";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ai_usage (
    day TEXT NOT NULL, email TEXT NOT NULL, turns INTEGER NOT NULL DEFAULT 0, rounds INTEGER NOT NULL DEFAULT 0,
    in_tok INTEGER NOT NULL DEFAULT 0, out_tok INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, email))`,
  `CREATE TABLE IF NOT EXISTS ai_log (
    id TEXT PRIMARY KEY, at TEXT NOT NULL, day TEXT NOT NULL, email TEXT NOT NULL, role TEXT, page TEXT, q TEXT,
    rounds INTEGER NOT NULL DEFAULT 0, in_tok INTEGER NOT NULL DEFAULT 0, out_tok INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL DEFAULT 0, tools TEXT)`,
  `CREATE INDEX IF NOT EXISTS ai_log_day ON ai_log (day)`,
  `CREATE TABLE IF NOT EXISTS ai_neurons (day TEXT PRIMARY KEY, neurons REAL NOT NULL DEFAULT 0)`
];

// Cloudflare Workers AI (free: 10,000 neurons / day per account, reset 00:00 UTC). Neurons per 1M tokens [input, output].
const WAI_MODELS = {
  "@cf/zai-org/glm-4.7-flash": [5500, 36400],
  "@cf/qwen/qwen3-30b-a3b-fp8": [4625, 30475],
  "@cf/google/gemma-4-26b-a4b-it": [9091, 27273],
  "@cf/openai/gpt-oss-20b": [18182, 27273],
  "@cf/meta/llama-4-scout-17b-16e-instruct": [24545, 77273],
  "@cf/openai/gpt-oss-120b": [31818, 68182],
  "@cf/mistralai/mistral-small-3.1-24b-instruct": [31876, 50488]
};
const WAI_UNKNOWN = [45000, 300000]; // a model not in the table: count it high so we never pass the free allocation
const USD_PER_NEURON = 0.011 / 1000;
const utcDay = () => new Date().toISOString().slice(0, 10);

// ---- the tools Claude may ask for (they run in the browser — see js/ai.js) ----
const PERIOD = {
  type: "object",
  description: "Time window. Data ends at the newest day loaded on the dashboard (\"today\" below = that day). When the person names NO period, use mtd (this month) — never today.",
  properties: {
    kind: { type: "string", enum: ["today", "yesterday", "last_7_days", "last_30_days", "mtd", "last_month", "month", "range", "since"] },
    month: { type: "string", description: "For kind=month, e.g. \"November 2026\"" },
    from: { type: "string", description: "For kind=range / since, YYYY-MM-DD (never in the future)" },
    to: { type: "string", description: "For kind=range, YYYY-MM-DD" }
  },
  required: ["kind"]
};
const METRICS = ["placedOrders", "placedPieces", "placedGmv", "confirmedOrders", "confirmedPieces", "deliveredOrders", "deliveredPieces", "deliveredGmv", "cm3", "cm3Pct", "crPct", "drPct"];
const TOOLS = [
  { name: "get_overview", description: "Company totals for a period (orders, pieces, GMV, CR%, DR%, CM3 when allowed, active merchants / SKUs) plus the same numbers for the previous period of the same length.",
    input_schema: { type: "object", properties: { period: PERIOD }, required: ["period"] } },
  { name: "rank", description: "Top or bottom products, merchants, categories or account managers (ACMs) by a metric in a period. Use filters to narrow (category, acm, merchant id, sku).",
    input_schema: { type: "object", properties: {
      by: { type: "string", enum: ["product", "merchant", "category", "acm"] },
      metric: { type: "string", enum: METRICS },
      order: { type: "string", enum: ["desc", "asc"] },
      limit: { type: "integer", minimum: 1, maximum: 50 },
      min_placed_pieces: { type: "integer", description: "Ignore groups with fewer placed pieces (use for % metrics, default 10)" },
      filter: { type: "object", properties: { category: { type: "string" }, acm: { type: "string" }, merchant: { type: "string" }, sku: { type: "string" } } },
      period: PERIOD }, required: ["by", "metric", "period"] } },
  { name: "compare_periods", description: "Biggest increases / drops between two periods for one metric, grouped by product, merchant, category or ACM. Use it for \"why did X go down\" questions.",
    input_schema: { type: "object", properties: {
      by: { type: "string", enum: ["total", "product", "merchant", "category", "acm"] },
      metric: { type: "string", enum: METRICS },
      period_a: PERIOD, period_b: PERIOD,
      limit: { type: "integer", minimum: 1, maximum: 30 },
      filter: { type: "object", properties: { category: { type: "string" }, acm: { type: "string" }, merchant: { type: "string" }, sku: { type: "string" } } } },
      required: ["by", "metric", "period_a", "period_b"] } },
  { name: "search", description: "Find products (by SKU or name) or merchants (by id or name). Returns ids to use in the other tools.",
    input_schema: { type: "object", properties: { query: { type: "string" }, type: { type: "string", enum: ["product", "merchant", "any"] }, limit: { type: "integer", minimum: 1, maximum: 20 } }, required: ["query"] } },
  { name: "get_product", description: "One product: totals (this SKU code exactly as sold) AND single_overall (the single SKU overall = sold on its own + its share inside every bundle that contains it, with the list of those bundles), daily trend (last 14 days of the period), top merchants selling it, stock, DOH, lock status.",
    input_schema: { type: "object", properties: { sku: { type: "string" }, period: PERIOD }, required: ["sku", "period"] } },
  { name: "get_merchant", description: "One merchant: its totals in the period AND in the previous period of the same length (this merchant only), ACM, monthly target vs actual when there is one, top products, daily trend. Use it for ANY question about one merchant (CM3, CM3%, orders, GMV, CR, DR …).",
    input_schema: { type: "object", properties: { merchant_id: { type: "string", description: "The merchant ID (e.g. 1945461) or the merchant's name as the person wrote it (e.g. سوق مصر)" }, period: PERIOD }, required: ["merchant_id", "period"] } },
  { name: "stock_status", description: "Stock and days-on-hand (DOH) per SKU: out of stock, low DOH, or a list of SKUs. Includes the last 7 days' placed pieces.",
    input_schema: { type: "object", properties: { mode: { type: "string", enum: ["out_of_stock", "low_doh", "skus"] }, max_doh: { type: "number" }, skus: { type: "array", items: { type: "string" } }, category: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["mode"] } },
  { name: "inbound_vs_sold", description: "Purchased / received stock (inbound, from the Inbound sheet) per SKU in a period, against what those SKUs sold AFTER they arrived (placed / confirmed / delivered pieces, single SKUs, bundles split) and the stock now. Use for: what did we buy, what we bought and did not sell, sell-through of new inbound.",
    input_schema: { type: "object", properties: {
      period: PERIOD,
      max_placed_pieces: { type: "integer", description: "Only SKUs that placed at most this many pieces since they arrived (0 = sold nothing)" },
      max_sold_pct: { type: "number", description: "Only SKUs whose placed pieces / inbound qty % is at most this" },
      category: { type: "string" }, sku: { type: "string" },
      sort: { type: "string", enum: ["inbound_desc", "sold_pct_asc", "stock_desc", "date_desc"] },
      limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["period"] } },
  { name: "describe_data", description: "The datasets the dashboard has loaded (rows, date range, what they are). With a dataset name: its fields with types and example values. Use it before query_data when no specific tool fits.",
    input_schema: { type: "object", properties: { dataset: { type: "string" } } } },
  { name: "query_data", description: "Run a query on any loaded dataset: filter rows, optional date period, group, aggregate (sum / avg / min / max / count / count_distinct), ratios between aggregates, sort, limit. Group by a field or by day / week / month. Without metrics and group_by it returns raw rows (pick fields with select). Field names must come from describe_data.",
    input_schema: { type: "object", properties: {
      dataset: { type: "string" },
      period: PERIOD,
      filters: { type: "array", items: { type: "object", properties: { field: { type: "string" }, op: { type: "string", enum: ["=", "!=", ">", ">=", "<", "<=", "contains", "not_contains", "in", "between", "empty", "not_empty"] }, value: {} }, required: ["field", "op"] } },
      group_by: { type: "array", items: { type: "string" }, description: "fields, or day / week / month" },
      metrics: { type: "array", items: { type: "object", properties: { fn: { type: "string", enum: ["sum", "avg", "min", "max", "count", "count_distinct"] }, field: { type: "string" }, as: { type: "string" } }, required: ["fn"] } },
      ratios: { type: "array", items: { type: "object", properties: { as: { type: "string" }, num: { type: "string" }, den: { type: "string" }, pct: { type: "boolean" } }, required: ["num", "den"] }, description: "num / den of two metric names (as); pct (default true) = ×100" },
      having: { type: "array", items: { type: "object", properties: { field: { type: "string" }, op: { type: "string" }, value: {} } } },
      select: { type: "array", items: { type: "string" } },
      sort: { type: "object", properties: { by: { type: "string" }, dir: { type: "string", enum: ["asc", "desc"] } } },
      limit: { type: "integer", minimum: 1, maximum: 100 } }, required: ["dataset"] } },
  { name: "read_page", description: "Read what a dashboard page shows (KPI cards + tables, first rows). Without page: the page on screen. With page: opens that page first. Use for pages whose numbers are not in the datasets (targets pages, incentives, telesales, supply chain, CPA …).",
    input_schema: { type: "object", properties: { page: { type: "string" } } } },
  { name: "open_page", description: "Show a button that opens a dashboard page. Use the page ids from list_pages (or ones you already know). Does not change data.",
    input_schema: { type: "object", properties: { page: { type: "string" }, label: { type: "string" } }, required: ["page"] } },
  { name: "list_pages", description: "Dashboard pages this person can open (id + name).", input_schema: { type: "object", properties: {} } }
];
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

const SYSTEM = `You are "Center Control AI", the assistant inside Taager's Performance Dashboard (Center Control) for the Egypt marketplace.
Taager is an e-commerce / dropshipping platform: merchants sell Taager products (singles and bundles) to their customers; orders are placed, confirmed, then delivered.

How to work:
- Dates: today and the last day with data are in "Context now". A day number without a month means the most recent PAST date with that day
  (e.g. "من يوم 29" on 7 Dec = from 2026-11-29). Never use a future date. A range always has from <= to.
- Never call the same tool with the same input twice — reuse the earlier result. If no tool can answer, say exactly what is missing; do not loop.
- Words: "اشترينا / اشتريناها / دخلت المخزن / inbound / receiving" = inbound (use inbound_vs_sold). "مباعتش / مبعتش ولا حاجة" = 0 placed pieces since arrival.
- Choosing tools: use the specific tools first (get_overview, rank, compare_periods, get_product, get_merchant, stock_status, inbound_vs_sold).
  If none fits, call describe_data → pick the dataset → describe_data(dataset) for its fields → query_data. For numbers shown on a page, read_page.
  Never say you can't answer before trying describe_data / read_page.
- Every number must come from a tool result. Never guess or invent numbers, SKUs, names or targets. If the tools can't answer, say so and suggest the page to open.
- A question that names ONE merchant (by name, e.g. "سوق مصر", or by ID) is about that merchant only: call get_merchant (pass the name if there is no ID). A question that names one product: get_product (search first if only a name is given). Never answer it with company totals (get_overview).
- Every table shows ONE scope from ONE tool result: never put company totals next to a merchant's or a product's numbers. For "previous" of a merchant use previous_totals from get_merchant.
- A follow-up that changes the period, the days ("لحد يوم 9", "من 1 لـ 9"), the cutoff or the merchant needs a NEW tool call with the new input — never repeat the previous answer unchanged.
- Data stops at the last day with data (see "Context now"; usually yesterday). If asked up to today or later, answer up to that last day and say so in one line.
- No period in the question → this month (mtd). Never answer with "today" unless the person asked for today.
- A product has two levels — keep them apart: "the SKU" as sold (its own rows = get_product totals) vs "single SKU overall" / "single overall" / "على لفل السينجل" / "overall" (the single on its own + its share inside every bundle that contains it = get_product single_overall). When the person asks for single overall, answer from single_overall and say it includes the bundles (list the main bundles from bundles_containing_it). When they don't say which, show both lines (As sold · Single overall) if they differ. If single_overall is null the SKU is a bundle or is not inside any bundle — say so.
- CM3 and CM3% use the same cutoff as the dashboard pages: CM3 only for days up to the CM3 cutoff, and CM3% = that CM3 ÷ the delivered GMV of the SAME days. Say the cutoff day when you give CM3.
- Call tools in parallel when you can. Prefer one good call over many small ones.
- Answer in the language of the question. For Arabic use Egyptian Arabic, keep metric names and SKUs in English.
- Be short and direct: lead with the answer, then a compact markdown table when there are several rows (max ~10 rows), then 1–3 bullet insights.
- Money is EGP. Format big numbers with thousands separators (1,234,567) or K / M. Percentages with one decimal.
- Metric meanings: GMV = sales value; CR% = confirmed pieces / placed pieces; DR% = delivered pieces / confirmed pieces; CM3 = contribution margin after all costs, only final ~5 days after the order, so the tools count CM3 only up to that cutoff; CM3% = CM3 / delivered GMV. DOH = days of stock left at the current sales rate.
- If a tool says a field is hidden for this role (e.g. CM3), tell the person their role can't see it — don't work around it.
- When a page on the dashboard shows the answer in more detail, call open_page so a button appears.
- End every answer with one line exactly like: <<suggest: question 1 | question 2 | question 3>> — three short follow-up questions in the same language.`;

const cairoFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });
const cairoDay = (d) => cairoFmt.format(d || new Date());
const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").slice(0, n);
const num = (v, d) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
const round4 = (x) => Math.round(x * 10000) / 10000;

export function createAi(deps) {
  const { jsonResponse, staffSession, towerAdminOk } = deps;
  let schemaReady = false;
  async function ensureSchema(db) {
    if (schemaReady) return;
    for (const q of SCHEMA) await db.prepare(q).run();
    for (const q of ["ALTER TABLE ai_log ADD COLUMN flag INTEGER", "ALTER TABLE ai_log ADD COLUMN answer TEXT"]) { try { await db.prepare(q).run(); } catch (e) { /* already there */ } }
    schemaReady = true;
  }

  async function getConfig(env) {
    let saved = {};
    try { saved = (env.SYNC_CACHE && JSON.parse((await env.SYNC_CACHE.get(CFG_KEY)) || "{}")) || {}; } catch (e) { saved = {}; }
    const d = {
      enabled: true,
      provider: env.AI_PROVIDER || "auto",   // auto = Claude when ANTHROPIC_API_KEY is set, else Cloudflare Workers AI (free)
      model: env.AI_MODEL || "claude-sonnet-4-5",
      wModel: env.AI_WORKERS_MODEL || "@cf/zai-org/glm-4.7-flash",
      wDailyNeurons: Math.min(10000, num(env.AI_WORKERS_DAILY_NEURONS, 9000)), // stop before the free 10,000 / day — nothing is ever billed
      userDaily: num(env.AI_USER_DAILY, 30),
      userDailyUsd: num(env.AI_USER_DAILY_USD, 1.5),
      dailyUsd: num(env.AI_DAILY_USD, 20),
      maxRounds: num(env.AI_MAX_ROUNDS, 6),
      maxTokens: num(env.AI_MAX_TOKENS, 1800),
      priceIn: num(env.AI_PRICE_IN, 3),
      priceOut: num(env.AI_PRICE_OUT, 15),
      roles: [],      // empty = every staff role
      users: {}       // { "email": { off: true } | { daily: 50, usd: 3 } }
    };
    const c = Object.assign({}, d, saved);
    c.users = (saved.users && typeof saved.users === "object") ? saved.users : {};
    c.roles = Array.isArray(saved.roles) ? saved.roles : [];
    c.wDailyNeurons = Math.min(10000, Math.max(0, num(c.wDailyNeurons, d.wDailyNeurons)));
    return c;
  }
  function limitsFor(cfg, email) {
    const u = cfg.users[email] || {};
    return { off: !!u.off, turns: num(u.daily, cfg.userDaily), usd: num(u.usd, cfg.userDailyUsd) };
  }
  function roleOk(cfg, role) { return !cfg.roles.length || cfg.roles.indexOf(role) >= 0; }
  // which engine answers: "anthropic" | "workers" | "" (none available)
  function providerOf(cfg, env) {
    const hasA = !!env.ANTHROPIC_API_KEY, hasW = freeAccount(env) || !!(env.AI && typeof env.AI.run === "function");
    if (cfg.provider === "anthropic") return hasA ? "anthropic" : "";
    if (cfg.provider === "workers") return hasW ? "workers" : "";
    return hasA ? "anthropic" : hasW ? "workers" : "";
  }
  function notReadyReason(cfg, env) {
    if (cfg.provider === "anthropic") return "ANTHROPIC_API_KEY is not set on the Worker.";
    if (cfg.provider === "workers") return "Workers AI is not bound on the Worker ([ai] binding = \"AI\" in wrangler.toml).";
    return "No AI engine: add [ai] binding = \"AI\" in wrangler.toml or set ANTHROPIC_API_KEY.";
  }
  async function neuronsToday(db) {
    const r = await db.prepare("SELECT neurons FROM ai_neurons WHERE day = ?").bind(utcDay()).first();
    return (r && r.neurons) || 0;
  }

  async function usageRow(db, day, email) {
    return (await db.prepare("SELECT turns, rounds, in_tok, out_tok, usd FROM ai_usage WHERE day = ? AND email = ?").bind(day, email).first()) || { turns: 0, rounds: 0, in_tok: 0, out_tok: 0, usd: 0 };
  }
  async function dayTotal(db, day) {
    const r = await db.prepare("SELECT COALESCE(SUM(usd),0) AS usd, COALESCE(SUM(turns),0) AS turns FROM ai_usage WHERE day = ?").bind(day).first();
    return { usd: (r && r.usd) || 0, turns: (r && r.turns) || 0 };
  }
  function remaining(lim, row) {
    return { questions: Math.max(0, lim.turns - row.turns), usd: Math.max(0, round4(lim.usd - row.usd)) };
  }

  async function auth(request, url, env, action) {
    const ss = await staffSession(request, url, env, action);
    if (!ss || ss.pending || !ss.e) return { err: jsonResponse({ success: false, code: "staff_auth", message: "Please sign in again." }, 401) };
    return { email: String(ss.e).toLowerCase(), role: String(ss.r || "") };
  }

  // ---------------------------------------------------------------- GET aiUsage
  async function usage(request, url, env) {
    const a = await auth(request, url, env, "aiUsage"); if (a.err) return a.err;
    const cfg = await getConfig(env), lim = limitsFor(cfg, a.email);
    const prov = providerOf(cfg, env), ready = !!prov && !!env.LOOP_DB;
    const on = cfg.enabled && ready && !lim.off && roleOk(cfg, a.role);
    let row = { turns: 0, usd: 0 };
    if (env.LOOP_DB) { await ensureSchema(env.LOOP_DB); row = await usageRow(env.LOOP_DB, cairoDay(), a.email); }
    return jsonResponse({ success: true, on, ready, detail: !env.LOOP_DB ? "LOOP_DB is not bound." : !prov ? notReadyReason(cfg, env) : "",
      reason: (!env.LOOP_DB || !prov) ? "The assistant is not available right now." : (!cfg.enabled ? "The assistant is turned off." : (lim.off || !roleOk(cfg, a.role)) ? "The assistant is not enabled for your account." : ""),
      used: { questions: row.turns, usd: round4(row.usd) }, limits: { questions: lim.turns, usd: lim.usd }, remaining: remaining(lim, row), maxRounds: cfg.maxRounds });
  }

  // ---------------------------------------------------------------- POST aiChat
  function cleanMessages(list) {
    if (!Array.isArray(list) || !list.length) return null;
    const out = [];
    for (const m of list.slice(-MAX_MESSAGES)) {
      if (!m || (m.role !== "user" && m.role !== "assistant")) return null;
      let content = m.content;
      if (typeof content === "string") content = [{ type: "text", text: clip(content, MAX_BLOCK_CHARS) }];
      if (!Array.isArray(content) || !content.length) return null;
      const blocks = [];
      for (const b of content) {
        if (!b || typeof b !== "object") return null;
        if (b.type === "text") { const t = clip(b.text, MAX_BLOCK_CHARS); if (t.trim()) blocks.push({ type: "text", text: t }); }
        else if (b.type === "tool_use" && m.role === "assistant") blocks.push({ type: "tool_use", id: clip(b.id, 80), name: clip(b.name, 40), input: (b.input && typeof b.input === "object") ? b.input : {} });
        else if (b.type === "tool_result" && m.role === "user") blocks.push({ type: "tool_result", tool_use_id: clip(b.tool_use_id, 80), content: clip(typeof b.content === "string" ? b.content : JSON.stringify(b.content), MAX_BLOCK_CHARS), is_error: !!b.is_error });
      }
      if (!blocks.length) return null;
      out.push({ role: m.role, content: blocks });
    }
    // must start with a user message that has text (not a dangling tool_result)
    while (out.length && !(out[0].role === "user" && out[0].content.some((b) => b.type === "text"))) out.shift();
    return out.length && out[out.length - 1].role === "user" ? out : null;
  }

  async function chat(request, url, env) {
    if (request.method !== "POST") return jsonResponse({ success: false, message: "POST required." }, 405);
    const a = await auth(request, url, env, "aiChat"); if (a.err) return a.err;
    const db = env.LOOP_DB;
    if (!db) return jsonResponse({ success: false, message: "LOOP_DB is not bound on the Worker." }, 503);
    const raw = await request.text();
    if (raw.length > MAX_BODY) return jsonResponse({ success: false, message: "The conversation is too long — start a new chat." }, 413);
    let body; try { body = JSON.parse(raw); } catch (e) { return jsonResponse({ success: false, message: "Bad JSON." }, 400); }

    const cfg = await getConfig(env), lim = limitsFor(cfg, a.email);
    if (!cfg.enabled) return jsonResponse({ success: false, code: "ai_off", message: "The assistant is turned off by the admin." }, 403);
    if (lim.off || !roleOk(cfg, a.role)) return jsonResponse({ success: false, code: "ai_off", message: "The assistant is not enabled for your account." }, 403);
    const prov = providerOf(cfg, env);
    if (!prov) return jsonResponse({ success: false, code: "ai_off", message: "The assistant is not available right now.", detail: notReadyReason(cfg, env) }, 503);

    const messages = cleanMessages(body.messages);
    if (!messages) return jsonResponse({ success: false, message: "Bad messages." }, 400);
    const last = messages[messages.length - 1];
    const isNew = last.content.some((b) => b.type === "text") && !last.content.some((b) => b.type === "tool_result");
    // rounds already used on this question = assistant turns after the last user message that has text
    let lastQ = 0; messages.forEach((m, i) => { if (m.role === "user" && m.content.some((b) => b.type === "text")) lastQ = i; });
    const roundsUsed = messages.slice(lastQ).filter((m) => m.role === "assistant").length;

    await ensureSchema(db);
    const day = cairoDay(), row = await usageRow(db, day, a.email), tot = await dayTotal(db, day);
    if (isNew && row.turns >= lim.turns) return jsonResponse({ success: false, code: "ai_limit", message: `You used your ${lim.turns} questions for today. The counter resets at midnight (Cairo).`, remaining: remaining(lim, row) }, 429);
    if (row.usd >= lim.usd) return jsonResponse({ success: false, code: "ai_limit", message: "You reached today's usage limit. The counter resets at midnight (Cairo).", remaining: remaining(lim, row) }, 429);
    if (tot.usd >= cfg.dailyUsd) return jsonResponse({ success: false, code: "ai_budget", message: "The assistant reached today's budget for the whole team. It is back tomorrow." }, 429);
    if (prov === "workers" && (await neuronsToday(db)) >= cfg.wDailyNeurons) return jsonResponse({ success: false, code: "ai_budget", message: "The assistant reached today's limit for the team. It is back at 2–3 AM (Cairo)." }, 429);

    const allow = Array.isArray(body.tools) ? new Set(body.tools.filter((n) => TOOL_NAMES.has(n))) : TOOL_NAMES;
    const tools = TOOLS.filter((t) => allow.has(t.name)).map((t) => Object.assign({}, t));
    const ctx = body.ctx && typeof body.ctx === "object" ? body.ctx : {};
    const ctxText = "Context now: " + JSON.stringify({
      page: clip(ctx.page, 80), month: clip(ctx.month, 40), dataUntil: clip(ctx.dataUntil, 20), role: clip(a.role, 40),
      hidden: Array.isArray(ctx.hidden) ? ctx.hidden.slice(0, 10).map((x) => clip(x, 30)) : [], today: day
    });
    const maxTok = Math.min(4000, Math.max(300, cfg.maxTokens)), noTools = roundsUsed >= cfg.maxRounds;
    let out; // { content: [anthropic-style blocks], stop_reason, model, inTok, outTok, usd, neurons }
    try {
      out = prov === "workers"
        ? await callWorkersAi(env, cfg, { system: SYSTEM + "\n\n" + ctxText, messages, tools, noTools, maxTok, db })
        : await callAnthropic(env, cfg, { ctxText, messages, tools, noTools, maxTok });
    } catch (e) {
      const generic = e.code === "ai_busy" ? "The assistant is busy right now — try again in a minute." : "The assistant couldn't answer right now — try again.";
      return jsonResponse({ success: false, code: e.code || "ai_error", message: e.plain ? clip(e.message, 200) : generic, detail: clip(e && e.message, 300) }, e.code === "ai_budget" ? 429 : 502);
    }
    const j = { content: out.content, stop_reason: out.stop_reason, model: out.model };
    const inTok = out.inTok, outTok = out.outTok, usd = out.usd;
    const toolsUsed = (j.content || []).filter((b) => b.type === "tool_use").map((b) => b.name).join(",");
    const qid = clip(body.qid, 40) || ("q" + Date.now());
    const qText = isNew ? clip(last.content.filter((b) => b.type === "text").map((b) => b.text).join(" "), 600) : null;
    const now = new Date().toISOString();
    const stmts = [
      db.prepare(`INSERT INTO ai_usage (day, email, turns, rounds, in_tok, out_tok, usd) VALUES (?, ?, ?, 1, ?, ?, ?)
        ON CONFLICT(day, email) DO UPDATE SET turns = turns + excluded.turns, rounds = rounds + 1, in_tok = in_tok + excluded.in_tok, out_tok = out_tok + excluded.out_tok, usd = usd + excluded.usd`)
        .bind(day, a.email, isNew ? 1 : 0, inTok, outTok, usd),
      db.prepare(`INSERT INTO ai_log (id, at, day, email, role, page, q, rounds, in_tok, out_tok, usd, tools) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET rounds = rounds + 1, in_tok = in_tok + excluded.in_tok, out_tok = out_tok + excluded.out_tok, usd = usd + excluded.usd,
          tools = CASE WHEN excluded.tools = '' THEN tools WHEN tools IS NULL OR tools = '' THEN excluded.tools ELSE tools || ',' || excluded.tools END
        WHERE ai_log.email = excluded.email`)
        .bind(a.email + ":" + qid, now, day, a.email, clip(a.role, 40), clip(ctx.page, 80), qText || "", inTok, outTok, usd, toolsUsed)
    ];
    await db.batch(stmts);
    if (Math.random() < 0.02) { try { await db.prepare("DELETE FROM ai_log WHERE day < ?").bind(cairoDay(new Date(Date.now() - LOG_RETENTION_DAYS * DAY_MS))).run(); } catch (e) {} }

    const after = { turns: row.turns + (isNew ? 1 : 0), usd: row.usd + usd };
    return jsonResponse({
      success: true, content: j.content || [], stop_reason: j.stop_reason,
      round: roundsUsed + 1, maxRounds: cfg.maxRounds,
      remaining: remaining(lim, after), limits: { questions: lim.turns, usd: lim.usd }
    });
  }

  // ---------------------------------------------------------------- engines
  async function callAnthropic(env, cfg, o) {
    const tools = o.tools.map((t) => Object.assign({}, t));
    if (tools.length) tools[tools.length - 1].cache_control = { type: "ephemeral" };
    const payload = {
      model: cfg.model, max_tokens: o.maxTok,
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }, { type: "text", text: o.ctxText }],
      messages: o.messages
    };
    if (tools.length) { payload.tools = tools; if (o.noTools) payload.tool_choice = { type: "none" }; }
    let res, j;
    try {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(90000)
      });
      j = await res.json().catch(() => null);
    } catch (e) { throw new Error("could not reach Claude (" + (e && e.message) + ")"); }
    if (!res.ok || !j) { const e = new Error((j && j.error && j.error.message) || ("HTTP " + res.status)); e.code = res.status === 429 || res.status === 529 ? "ai_busy" : "ai_error"; throw e; }
    const u = j.usage || {};
    return {
      content: j.content || [], stop_reason: j.stop_reason, model: j.model,
      inTok: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), outTok: u.output_tokens || 0,
      usd: ((u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1) * cfg.priceIn / 1e6 + (u.output_tokens || 0) * cfg.priceOut / 1e6,
      neurons: 0
    };
  }

  // Workers AI speaks the OpenAI chat format — convert our (Anthropic-style) conversation there and the answer back,
  // so the browser side stays the same whichever engine answers.
  function toOpenAi(system, messages) {
    const out = [{ role: "system", content: system }];
    for (const m of messages) {
      if (m.role === "user") {
        const texts = m.content.filter((b) => b.type === "text").map((b) => b.text);
        m.content.filter((b) => b.type === "tool_result").forEach((b) => out.push({ role: "tool", tool_call_id: b.tool_use_id, content: (b.is_error ? "ERROR: " : "") + b.content }));
        if (texts.length) out.push({ role: "user", content: texts.join("\n\n") });
      } else {
        const text = m.content.filter((b) => b.type === "text").map((b) => b.text).join("\n\n");
        const calls = m.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
        const msg = { role: "assistant", content: text || "" };
        if (calls.length) msg.tool_calls = calls;
        out.push(msg);
      }
    }
    return out;
  }
  function stripThink(t) { return String(t || "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*?<\/think>/i, "").trim(); }
  // ---- free allowance bookkeeping (UTC day, like Cloudflare)
  async function reserveNeurons(db, n, cap) {
    const day = utcDay();
    await db.prepare("INSERT INTO ai_neurons (day, neurons) VALUES (?, 0) ON CONFLICT(day) DO NOTHING").bind(day).run();
    const r = await db.prepare("UPDATE ai_neurons SET neurons = neurons + ? WHERE day = ? AND neurons + ? <= ?").bind(n, day, n, cap).run();
    const changes = r && (r.meta ? r.meta.changes : r.changes);
    return changes > 0;
  }
  async function settleNeurons(db, delta) {
    if (!delta) return;
    await db.prepare("UPDATE ai_neurons SET neurons = MAX(0, neurons + ?) WHERE day = ?").bind(delta, utcDay()).run();
  }
  // Two ways to reach Workers AI:
  //  1) CF_AI_ACCOUNT_ID + CF_AI_TOKEN secrets = a SEPARATE Cloudflare account on the FREE plan (no card). Cloudflare itself refuses
  //     anything past 10,000 neurons / day there, so nothing can ever be billed — the safest setup.
  //  2) the [ai] binding of this Worker's account (Workers Paid): our own counter stops at the cap.
  function freeAccount(env) { return !!(env.CF_AI_ACCOUNT_ID && env.CF_AI_TOKEN); }
  async function runWorkersModel(env, model, input) {
    if (freeAccount(env)) {
      let res, j;
      try {
        res = await fetch("https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(env.CF_AI_ACCOUNT_ID) + "/ai/run/" + model, {
          method: "POST", headers: { "Authorization": "Bearer " + env.CF_AI_TOKEN, "Content-Type": "application/json" }, body: JSON.stringify(input), signal: AbortSignal.timeout(90000)
        });
        j = await res.json().catch(() => null);
      } catch (e) { const er = new Error("Cloudflare AI: " + (e && e.message)); er.code = "ai_error"; throw er; }
      if (!res.ok || !j || j.success === false) {
        const m = (j && j.errors && j.errors[0] && j.errors[0].message) || ("HTTP " + res.status);
        const used = /neuron|daily|allocation|quota|limit/i.test(m) || res.status === 429;
        const er = new Error(used ? "The assistant reached today's limit for the team. It is back at 2–3 AM (Cairo)." : "Cloudflare AI: " + m);
        er.code = used ? "ai_budget" : "ai_error"; er.plain = used; throw er;
      }
      return j.result;
    }
    try { return await env.AI.run(model, input); }
    catch (e) { const er = new Error("Cloudflare AI: " + (e && e.message)); er.code = /limit|capacity|429|5035/i.test(String(e && e.message)) ? "ai_busy" : "ai_error"; throw er; }
  }
  async function callWorkersAi(env, cfg, o) {
    const input = {
      messages: toOpenAi(o.system, o.messages),
      max_completion_tokens: o.maxTok, temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false }
    };
    if (o.tools.length && !o.noTools) {
      input.tools = o.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
      input.tool_choice = "auto";
    }
    // Reserve the worst case for this call BEFORE calling (atomic in D1), so several people asking at the same time
    // can never push the team past the daily cap together. The real number is settled after the answer.
    const rate = WAI_MODELS[cfg.wModel] || WAI_UNKNOWN;
    const estIn = Math.ceil(JSON.stringify(input).length / 2.5) + 400;   // generous: Arabic / JSON use more tokens per character
    const reserve = estIn * rate[0] / 1e6 + o.maxTok * rate[1] / 1e6;
    if (!(await reserveNeurons(o.db, reserve, cfg.wDailyNeurons))) { const e = new Error("The assistant reached today's limit for the team. It is back at 2–3 AM (Cairo)."); e.code = "ai_budget"; e.plain = true; throw e; }
    let r;
    try { r = await runWorkersModel(env, cfg.wModel, input); }
    catch (e) { await settleNeurons(o.db, -reserve); throw e; }
    o.reserved = reserve;
    // newer models answer in the OpenAI shape { choices:[{message}], usage }; older ones as { response, tool_calls, usage }
    const msg = (r && r.choices && r.choices[0] && r.choices[0].message) || { content: r && r.response, tool_calls: r && r.tool_calls };
    const content = [];
    const text = stripThink(typeof msg.content === "string" ? msg.content : (msg.content == null ? "" : JSON.stringify(msg.content)));
    if (text) content.push({ type: "text", text });
    (msg.tool_calls || []).forEach((c, i) => {
      const fn = c.function || c, name = fn.name;
      if (!name || !TOOL_NAMES.has(name)) return;
      let args = fn.arguments; if (typeof args === "string") { try { args = JSON.parse(args || "{}"); } catch (e) { args = {}; } }
      content.push({ type: "tool_use", id: String(c.id || ("call_" + Date.now().toString(36) + i)).slice(0, 80), name, input: args && typeof args === "object" ? args : {} });
    });
    if (!content.length) content.push({ type: "text", text: "(no answer)" });
    const u = (r && r.usage) || {};
    let inTok = u.prompt_tokens || u.input_tokens || 0, outTok = u.completion_tokens || u.output_tokens || 0;
    if (!inTok && !outTok) { inTok = estIn; outTok = o.maxTok; } // no usage reported -> keep the worst case
    const neurons = inTok * rate[0] / 1e6 + outTok * rate[1] / 1e6;
    await settleNeurons(o.db, neurons - reserve);
    return { content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", model: cfg.wModel, inTok, outTok, usd: neurons * USD_PER_NEURON, neurons: 0, counted: neurons };
  }

  // ---------------------------------------------------------------- admin
  async function admin(request, url, env) {
    if (!towerAdminOk(request, env)) return jsonResponse({ success: false, message: "Wrong admin key." }, 403);
    const cfg = await getConfig(env), db = env.LOOP_DB;
    const out = { success: true, config: cfg, keySet: !!env.ANTHROPIC_API_KEY, workersBound: freeAccount(env) || !!(env.AI && typeof env.AI.run === "function"), freeAccount: freeAccount(env), provider: providerOf(cfg, env), neuronsToday: 0, today: cairoDay(), users: [], days: [], recent: [] };
    if (db) {
      await ensureSchema(db);
      const today = cairoDay(), from = cairoDay(new Date(Date.now() - 6 * DAY_MS));
      out.users = ((await db.prepare("SELECT email, SUM(CASE WHEN day = ? THEN turns ELSE 0 END) AS turns_today, SUM(CASE WHEN day = ? THEN usd ELSE 0 END) AS usd_today, SUM(turns) AS turns_7d, SUM(usd) AS usd_7d FROM ai_usage WHERE day >= ? GROUP BY email ORDER BY usd_7d DESC LIMIT 200").bind(today, today, from).all()).results) || [];
      out.days = ((await db.prepare("SELECT day, SUM(turns) AS turns, SUM(rounds) AS rounds, SUM(usd) AS usd, COUNT(*) AS people FROM ai_usage WHERE day >= ? GROUP BY day ORDER BY day").bind(from).all()).results) || [];
      out.neuronsToday = Math.round(await neuronsToday(db));
      out.recent = ((await db.prepare("SELECT at, email, role, page, q, rounds, usd, tools, flag FROM ai_log ORDER BY at DESC LIMIT 100").all()).results) || [];
      out.flagged = ((await db.prepare("SELECT at, email, page, q, answer, tools FROM ai_log WHERE flag = -1 ORDER BY at DESC LIMIT 100").all()).results) || [];
    }
    return jsonResponse(out);
  }
  async function saveConfig(request, url, env) {
    if (request.method !== "POST") return jsonResponse({ success: false, message: "POST required." }, 405);
    if (!towerAdminOk(request, env)) return jsonResponse({ success: false, message: "Wrong admin key." }, 403);
    if (!env.SYNC_CACHE) return jsonResponse({ success: false, message: "SYNC_CACHE is not bound." }, 503);
    let b; try { b = JSON.parse(await request.text()); } catch (e) { return jsonResponse({ success: false, message: "Bad JSON." }, 400); }
    const pos = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
    const cur = await getConfig(env);
    const users = {};
    if (b.users && typeof b.users === "object") Object.keys(b.users).slice(0, 500).forEach((k) => {
      const e = String(k).trim().toLowerCase(); if (!/^[^\s@]+@[^\s@]+$/.test(e)) return;
      const v = b.users[k] || {}; const o = {};
      if (v.off) o.off = true;
      if (v.daily !== undefined && v.daily !== "") o.daily = pos(v.daily, 0, 1000, cur.userDaily);
      if (v.usd !== undefined && v.usd !== "") o.usd = pos(v.usd, 0, 100, cur.userDailyUsd);
      if (Object.keys(o).length) users[e] = o;
    });
    const next = {
      enabled: b.enabled !== false,
      provider: ["auto", "anthropic", "workers"].indexOf(b.provider) >= 0 ? b.provider : cur.provider,
      model: clip(b.model || cur.model, 80).trim() || cur.model,
      wModel: /^@cf\/[\w.\-\/]+$/.test(String(b.wModel || "")) ? String(b.wModel) : cur.wModel,
      wDailyNeurons: pos(b.wDailyNeurons, 0, 10000, cur.wDailyNeurons), // never above the free 10,000 / day
      userDaily: pos(b.userDaily, 0, 1000, cur.userDaily),
      userDailyUsd: pos(b.userDailyUsd, 0, 100, cur.userDailyUsd),
      dailyUsd: pos(b.dailyUsd, 0, 2000, cur.dailyUsd),
      maxRounds: pos(b.maxRounds, 1, 12, cur.maxRounds),
      maxTokens: pos(b.maxTokens, 300, 4000, cur.maxTokens),
      priceIn: pos(b.priceIn, 0, 100, cur.priceIn),
      priceOut: pos(b.priceOut, 0, 300, cur.priceOut),
      roles: Array.isArray(b.roles) ? b.roles.map((r) => clip(r, 40).trim()).filter(Boolean).slice(0, 40) : cur.roles,
      users
    };
    await env.SYNC_CACHE.put(CFG_KEY, JSON.stringify(next));
    return jsonResponse({ success: true, config: await getConfig(env) });
  }

  // 👍 / 👎 on an answer (the person's own questions only) — the admin sees the 👎 ones to improve the assistant
  async function feedback(request, url, env) {
    if (request.method !== "POST") return jsonResponse({ success: false, message: "POST required." }, 405);
    const a = await auth(request, url, env, "aiFeedback"); if (a.err) return a.err;
    const db = env.LOOP_DB; if (!db) return jsonResponse({ success: false, message: "LOOP_DB is not bound." }, 503);
    let b; try { b = JSON.parse(await request.text()); } catch (e) { return jsonResponse({ success: false, message: "Bad JSON." }, 400); }
    await ensureSchema(db);
    const v = Number(b.v) > 0 ? 1 : -1;
    await db.prepare("UPDATE ai_log SET flag = ?, answer = ? WHERE id = ? AND email = ?").bind(v, clip(b.answer, 1500), a.email + ":" + clip(b.qid, 40), a.email).run();
    return jsonResponse({ success: true });
  }
  const ACTIONS = { aiChat: chat, aiUsage: usage, aiAdmin: admin, aiConfigSave: saveConfig, aiFeedback: feedback };
  return {
    isAiAction: (a) => Object.prototype.hasOwnProperty.call(ACTIONS, a),
    handle: (action, request, url, env) => ACTIONS[action](request, url, env)
  };
}
