/* v1.19.0 — ML Forecast (Admin Panel, next to Forecast Model).
   The model runs every day in Python on GitHub Actions (ml-forecast/) and publishes to the Worker; this page only reads and shows it.
     Locked  = next month's number, frozen on the day that month started (cannot change afterwards)
     Live    = the forecast for the month after, re-made every day from everything known so far
     Pace    = where the running month is heading, from the month-to-date (vs the locked number)
   Nothing is calculated here except sums, ratios and sorting of what the model published. */
(function () {
  "use strict";
  var C = null, $ = function (id) { return document.getElementById(id); };
  var S = { data: null, err: "", empty: false, seg: "ALL", q: "", sort: "live", dir: -1, page: 0, host: null, bucket: "end", names: null, loading: false, beh: "" };
  var PAGE = 50;
  var MODEL_LABEL = { naive: "Last month", ma3: "3-mo avg", pace14: "Pace 14d", pace30: "Pace 30d", pace_mtd: "Pace MTD", gbm_l1: "GBM", gbm_tw: "GBM Tw", gbm_log: "GBM log", ens: "Ensemble", gbm_l1_cal: "GBM+fix", ens_cal: "Ens.+fix", dash: "Forecast Model recipe", blend: "Ens. + recipe", blend_gbm: "GBM + recipe", merge3: "Final (recipe + ML + NHITS)", merge3_cal: "Final + bias fix", nhits: "NHITS (deep)" };
  var BUCKET_LABEL = { "7": "Day 7", "14": "Day 14", "21": "Day 21", "end": "Month end (locked)" };
  var FEATURE_LABEL = { tsb_b30: "Intermittent-demand rate (TSB .2/.2)", tsb_c30: "Intermittent-demand rate (TSB .5/.1)", dash_ens: "Recent-rate rules average", dash_rate: "Forecast Model recipe (30 days)", m1: "Last month", m2: "2 months ago", m3: "3 months ago", m4: "4 months ago", mtd: "Month to date", mtd_rr: "Month-to-date pace", r3: "Pace 3d", r7: "Pace 7d", r14: "Pace 14d", r30: "Pace 30d", r60: "Pace 60d", r90: "Pace 90d",
    r7_r30: "7d vs 30d", r14_r60: "14d vs 60d", r30_r90: "30d vs 90d", slope30: "30-day trend", cv30: "30-day volatility", zero30: "Zero-sale days", maxshare30: "Spikiness", cr14: "Confirmation rate", dr_mature: "Delivery rate",
    nm1: "Merchants last month", nm2: "Merchants 2 months ago", nm_chg: "Merchants change", top1_1: "Top merchant share", hhi_1: "Merchant concentration", ret_1: "Merchants who stayed", nm_mtd: "Merchants this month", nm14: "Merchants last 14d",
    top1_mtd: "Top merchant still selling", new_mtd: "New merchants' share", inb30: "Inbound 30d", inb90: "Inbound 90d", inb_mtd: "Inbound this month", since_inb: "Days since inbound", inb30_m1: "Inbound vs sales", bi_c: "Stock at month start",
    bi_cover: "Stock cover", avail_pace: "Stock vs pace", miss_pace1: "Last month's miss", miss_pace2: "Miss 2 months ago", miss_ma3_1: "Trend vs 3-mo avg", age_days: "SKU age", since_sale: "Days since last sale", nz_months6: "Months with sales",
    scale: "Size", cat: "Category", p_chg30: "Price change 30d", p_chg90: "Price change 90d", dow_units_m: "Trading days of target month", len_m: "Days in target month", d: "Day of month", frac_c: "Share of month elapsed", len_c: "Days in this month",
    inb_n180: "Buys in last 180d", inb_n365: "Buys in last 365d", inb_gap_med: "Days between buys", inb_due: "Buy due (days since ÷ usual gap)", inb_mon6: "Months with a buy (of 6)",
    inb_buy_sell180: "Bought vs sold (180d)", inb_last_cover: "Last buy ÷ daily sales", inb_first_age: "Days since first buy" };
  var SPLIT_LABEL = { under_inbound: ["Under-forecast · stock was bought in the month", "Sales jumped after a buy — no inbound plan, so the model only knows the buying pattern"],
    under_demand: ["Under-forecast · stock was there", "Demand rose with stock on hand"], over_demand: ["Over-forecast · stock was there", "Demand fell with stock on hand"],
    empty_restocked: ["Empty at month start · restocked", "No stock on day 1, a buy arrived in the month"], empty_no_restock: ["Empty at month start · no restock", "No stock and nothing arrived"],
    stockout: ["Ran out in the month", "Out of stock ≥ 30% of the days, forecast above actual"], no_stock_data: ["Not in the Stock Archive", ""] };
  var MODEL_COLS = ["merge3", "merge3_cal", "naive", "ma3", "pace14", "pace_mtd", "gbm_l1", "gbm_l1_cal", "gbm_tw", "gbm_log", "ens", "ens_cal", "dash", "blend", "blend_gbm"];   // v2.3: merge3 = what is published

  function esc(v) { return C && C.esc ? C.esc(v) : String(v == null ? "" : v).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function n0(v) { return v == null || isNaN(v) ? "—" : Math.round(v).toLocaleString("en-US"); }
  function pct(v, d) { return v == null || isNaN(v) ? "—" : (+v).toFixed(d == null ? 1 : d) + "%"; }
  function monthName(m) { if (!m) return "—"; var p = m.split("-"); return new Date(+p[0], +p[1] - 1, 1).toLocaleString("en-US", { month: "long", year: "numeric" }); }
  function css() {
    if ($("mlfCss")) return;
    var st = document.createElement("style"); st.id = "mlfCss";
    st.textContent =
      ".mlf-seg{display:inline-flex;gap:4px;padding:4px;border-radius:12px;background:var(--panel);border:1px solid var(--line)}" +
      ".mlf-seg button{border:0;background:transparent;color:var(--text2);padding:6px 12px;border-radius:9px;font:inherit;font-size:13px;font-weight:600;cursor:pointer}.mlf-seg button.on{background:var(--accent);color:var(--accent-ink)}" +
      ".mlf-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin:14px 0}" +
      ".mlf-bar input{min-height:36px;padding:0 12px;border-radius:10px;border:1px solid var(--line-light,var(--line));background:var(--panel2,var(--panel));color:var(--text);font:inherit;font-size:13px;min-width:240px}" +
      ".mlf-t{width:100%;border-collapse:collapse;font-size:13px}.mlf-t th{text-align:left;font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--text-dim);font-weight:600;padding:8px 10px;border-bottom:1px solid var(--line);white-space:nowrap}" +
      ".mlf-t th.s{cursor:pointer}.mlf-t th.s:hover{color:var(--text)}.mlf-t td{padding:8px 10px;border-bottom:1px solid color-mix(in srgb,var(--line) 60%,transparent)}.mlf-t .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}" +
      ".mlf-t td.best{font-weight:800;color:var(--green)}.mlf-t td.champ{box-shadow:inset 0 -2px 0 var(--accent)}.mlf-sku b{display:block;font-weight:650}.mlf-sku span{color:var(--text-dim);font-size:11px}" +
      ".mlf-pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;background:color-mix(in srgb,var(--text) 8%,transparent);color:var(--text2)}.mlf-pill.A{background:color-mix(in srgb,var(--green) 18%,transparent);color:var(--green)}.mlf-pill.B{background:color-mix(in srgb,var(--accent) 18%,transparent);color:var(--accent)}" +
      ".mlf-beh{white-space:nowrap;font-size:12.5px}#mlfBeh{min-height:32px;padding:0 8px;border-radius:8px;border:1px solid var(--line2);background:var(--panel);color:var(--text);margin-right:6px}.mlf-up{color:var(--green)}.mlf-down{color:var(--red,#e5484d)}.mlf-dim{color:var(--text-dim)}.mlf-note{color:var(--text-dim);font-size:12.5px;line-height:1.55;margin:8px 2px}" +
      ".mlf-two{display:grid;grid-template-columns:minmax(0,1fr) 430px;gap:14px;margin:14px 0}@media(max-width:1250px){.mlf-two{grid-template-columns:1fr}}" +
      ".mlf-empty{padding:28px 18px;color:var(--text-dim);font-size:14px;line-height:1.7}.mlf-empty code{background:color-mix(in srgb,var(--text) 8%,transparent);padding:1px 6px;border-radius:6px}" +
      ".mlf-imp div{display:grid;grid-template-columns:200px 1fr 54px;gap:10px;align-items:center;padding:5px 0;font-size:13px}.mlf-imp i{display:block;height:8px;border-radius:4px;background:linear-gradient(90deg,color-mix(in srgb,var(--accent) 55%,transparent),var(--accent))}.mlf-imp b{text-align:right;font-variant-numeric:tabular-nums}.mlf-pager{display:flex;gap:10px;align-items:center;justify-content:flex-end;padding-top:10px;font-size:13px;color:var(--text-dim)}";
    document.head.appendChild(st);
  }

  function nameMap() {
    if (S.names) return S.names;
    var m = {}; try { (state.debundleMap || []).forEach(function (r) { if (r.singleId && r.singleName && !m[r.singleId]) m[r.singleId] = r.singleName; if (r.productId && r.productName && !m[r.productId]) m[r.productId] = r.productName; }); } catch (e) {}
    return (S.names = m);
  }
  function load() {
    S.loading = true;
    return C.wfetch("mlGet", { timeout: 30000 }).then(function (j) { S.data = j; S.err = ""; S.empty = false; })
      .catch(function (e) { S.data = null; if (e && e.status === 404) { S.empty = true; S.err = ""; } else { S.empty = false; S.err = (e && e.message) || "Could not load the ML forecast."; } })
      .then(function () { S.loading = false; draw(); });
  }

  // ---- Behavior per SKU (v1.18.3) — the same tag the Forecast Model gives: its own functions (fcBuildSeries → fcFeatures → fcCategorize)
  // on the last 30 FULL days of confirmed pieces, bundles split into their singles (Main), so a SKU reads the same here and there.
  // A SKU with no confirmed piece in those 30 days = "No sales" (the Forecast Model has nothing to read from it either).
  var BEH_ORDER = ["Shifting Up", "Shifting Down", "Steady", "Non-Linear / Volatile", "Spiky", "No sales"];
  var BEH_CLS = { "Shifting Up": "mlf-up", "Shifting Down": "mlf-down" };
  var BEH = { key: "", map: null, from: null, to: null };
  function behaviorMap() {
    try {
      if (typeof fcBuildSeries !== "function" || typeof fcCategorize !== "function" || typeof fcFeatures !== "function" || typeof buildDebundleProductMap !== "function") return {};
      var rows = state.allParsedRows || [], deb = state.debundleMap || [];
      var key = rows.length + "|" + deb.length + "|" + (rows.length ? rows[rows.length - 1].timestamp : 0) + "|" + new Date().toDateString();
      if (BEH.map && BEH.key === key) return BEH.map;
      var pm = buildDebundleProductMap(deb, state.cogsMap || new Map()).productMap;
      var mappingsFor = function (sku) { var m = pm.get(sku); return (m && m.length) ? m : [{ singleId: sku, quantity: 1 }]; };
      var sd = fcBuildSeries([], rows, mappingsFor, new Date()), out = {}, W = typeof FC_WINDOW_DAYS === "number" ? FC_WINDOW_DAYS : 30;
      if (sd.lastFullIdx >= W - 1) {
        sd.series.forEach(function (arr, sku) { var f = fcFeatures(arr, sd.lastFullIdx); out[sku] = f.total > 0 ? fcCategorize(f) : "No sales"; });
        BEH.from = sd.days[sd.lastFullIdx - W + 1]; BEH.to = sd.days[sd.lastFullIdx];
      }
      BEH.key = key; BEH.map = out;
      return out;
    } catch (e) { console.warn("[ML Forecast] behavior", e); return {}; }
  }

  // ---- numbers derived from what the model published
  function rowsOf(D) {
    var live = (D.live && D.live.rows) || {}, lock = (D.locked && D.locked.rows) || {}, now = (D.nowcast && D.nowcast.rows) || {}, names = nameMap(), beh = behaviorMap(), out = [], seen = {};
    function add(sku) {
      if (seen[sku]) return; seen[sku] = 1;
      var l = live[sku], k = lock[sku], c = now[sku];
      out.push({ sku: sku, name: names[sku] || "", seg: (l && l[3]) || (k && k[3]) || "C", beh: beh[sku] || "No sales",
        live: l ? l[0] : 0, liveLo: l ? l[1] : 0, liveHi: l ? l[2] : 0,
        locked: k ? k[0] : null, lockLo: k ? k[1] : null, lockHi: k ? k[2] : null,
        mtd: c ? c[0] : null, eom: c ? c[1] : null,
        pace: (k && c && k[0] > 0) ? (c[1] / k[0] - 1) * 100 : null });
    }
    Object.keys(live).forEach(add); Object.keys(lock).forEach(add); Object.keys(now).forEach(add);
    return out;
  }
  function sum(rows, k) { var s = 0, any = false; rows.forEach(function (r) { if (r[k] != null) { s += r[k]; any = true; } }); return any ? s : null; }

  function draw() {
    var host = S.host; if (!host) return; css();
    if (S.loading && !S.data) { host.innerHTML = '<div class="tw-page"><div class="tw-card tw-muted">Loading…</div></div>'; return; }
    if (S.err) { host.innerHTML = '<div class="tw-page"><div class="tw-card"><div class="mlf-empty">' + esc(S.err) + '<br><span class="ul-link" id="mlfRetry" style="cursor:pointer;color:var(--accent);font-weight:600">Try again</span></div></div></div>'; var rt = $("mlfRetry"); if (rt) rt.onclick = function () { S.loading = true; draw(); load(); }; return; }
    if (S.empty || !S.data) {
      host.innerHTML = '<div class="tw-page"><div class="tw-card"><div class="mlf-empty"><b>The model has not published anything yet.</b><br>It runs on GitHub Actions every day (<code>ML Forecast</code> workflow in the <code>taager-ml-forecast</code> repo) and sends its result here. ' +
        'Run the workflow once by hand (Actions → ML Forecast → Run workflow) and refresh this page.</div></div></div>'; return;
    }
    var D = S.data, rows = rowsOf(D), seg = S.seg === "ALL" ? rows : rows.filter(function (r) { return r.seg === S.seg; });
    var acc = (D.accuracy && D.accuracy.next) || {}, la = D.lockedAccuracy || [], lastLA = la.length ? la[la.length - 1] : null;
    var liveTot = sum(seg, "live"), lockTot = sum(seg, "locked"), mtdTot = sum(seg, "mtd"), eomTot = sum(seg, "eom");
    var paceTot = lockTot && eomTot != null ? (eomTot / lockTot - 1) * 100 : null;
    var endAll = (acc["end"] || {})["ALL"] || {}, ch = D.live && D.live.champion || {};
    var tile = function (l, v, sub, cls) { return '<div class="tw-stat"><span>' + l + '</span><b class="' + (cls || "") + '">' + v + '</b><small class="mlf-dim">' + (sub || "") + '</small></div>'; };
    var h = '<div class="tw-page">';
    h += '<div class="mlf-bar"><div class="mlf-seg">' + ["ALL", "A", "B", "C"].map(function (s) { return '<button data-seg="' + s + '" class="' + (S.seg === s ? "on" : "") + '">' + (s === "ALL" ? "All SKUs" : "Segment " + s) + '</button>'; }).join("") + '</div>' +
      '<span class="mlf-dim" style="font-size:12.5px">Data up to <b>' + esc(D.asOf) + '</b> · model published ' + esc(String(D.generatedAt || "").replace("T", " ").replace("Z", " UTC")) + '</span></div>';
    h += '<div class="tw-stats">' +
      tile("Locked · " + monthName(D.currentMonth), lockTot == null ? "—" : n0(lockTot), D.locked ? "frozen " + esc(D.locked.frozenAt || "") + " · cannot change" : "nothing was frozen for " + esc(monthName(D.currentMonth)) + " — the model had not started when the month began") +
      tile("Month-to-date", mtdTot == null ? "—" : n0(mtdTot), "day " + (D.dayOfMonth || "?") + " of " + (D.daysInMonth || "?")) +
      tile("Pace → month end", eomTot == null ? "—" : n0(eomTot), paceTot == null ? "" : '<span class="' + (paceTot >= 0 ? "mlf-up" : "mlf-down") + '">' + (paceTot >= 0 ? "+" : "") + pct(paceTot) + ' vs locked</span>') +
      tile("Live · " + monthName(D.targetMonth), n0(liveTot), "updated daily · locks on the 1st") + '</div>';
    h += '<p class="mlf-note">Pieces = confirmed pieces per Single SKU (bundles split), the same unit as the Forecast Model. “Locked” is the number frozen on the day the month began; “Live” is today’s forecast for the month after it. ' +
      'P10–P90 is a band built from this model’s own past mistakes — about 8 in 10 SKUs should land inside it' + (D.accuracy && D.accuracy.coverageP10P90 != null ? " (checked on last month: " + pct(D.accuracy.coverageP10P90, 0) + ")" : "") + '.</p>';
    // accuracy
    h += '<div class="mlf-two"><div class="tw-card"><div class="tw-card-h"><b>Backtest accuracy</b><span class="mlf-dim"> · 1 − WAPE, each past month forecast as it would have been on that day of the month before</span></div>' + accTable(acc, S.seg, ch) + '</div>';
    h += '<div class="tw-card"><div class="tw-card-h"><b>Frozen forecasts vs what happened</b></div>' + lockedTable(la) + '</div></div>';
    // month by month (the old months, as the model would have forecast them)
    h += '<div class="tw-card"><div class="mlf-bar" style="margin-top:0"><span><b>Past months, month by month</b><span class="mlf-dim"> · what the model would have forecast, compared with what really happened (all SKUs)</span></span><div class="mlf-seg">' +
      ["7", "14", "21", "end"].map(function (b) { return '<button data-bk="' + b + '" class="' + (S.bucket === b ? "on" : "") + '">' + (BUCKET_LABEL[b] || b).replace(" (locked)", "") + '</button>'; }).join("") + '</div></div>' + monthTable(D, S.bucket) + '</div>';
    // where the error comes from (Stock Archive months only)
    var es = (D.accuracy || {}).errorSplit;
    if (es && es.length) h += '<div class="tw-card"><div class="tw-card-h"><b>Where the error comes from</b><span class="mlf-dim"> · month-end forecast, split with the Stock Archive (months it covers)</span></div>' + splitTable(es) + '</div>';
    // what the model looks at most
    if (D.importance && D.importance.length) {
      var mx = D.importance[0][1] || 1;
      h += '<div class="tw-card"><div class="tw-card-h"><b>What the model looks at most</b><span class="mlf-dim"> · share of the main model\'s decisions, out of ' + (D.features || "?") + ' signals</span></div><div class="mlf-imp">' +
        D.importance.map(function (r) { return '<div><span title="' + esc(r[0]) + '">' + esc(FEATURE_LABEL[r[0]] || r[0]) + '</span><i style="width:' + Math.max(2, r[1] / mx * 100).toFixed(0) + '%"></i><b>' + r[1].toFixed(1) + '%</b></div>'; }).join("") + '</div></div>';
    }
    // per SKU table
    var q = S.q.trim().toLowerCase(), list = seg.filter(function (r) { return (!S.beh || r.beh === S.beh) && (!q || r.sku.toLowerCase().indexOf(q) >= 0 || r.name.toLowerCase().indexOf(q) >= 0); });
    var behCount = {}; seg.forEach(function (r) { behCount[r.beh] = (behCount[r.beh] || 0) + 1; });
    var behWin = BEH.from && BEH.to ? BEH.from.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " – " + BEH.to.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "the last 30 full days";
    list.sort(function (a, b) { var x = a[S.sort], y = b[S.sort]; if (typeof x === "string" || typeof y === "string") return S.dir * String(x || "").localeCompare(String(y || "")); return S.dir * ((x == null ? -Infinity : x) - (y == null ? -Infinity : y)); });
    var pages = Math.max(1, Math.ceil(list.length / PAGE)); if (S.page >= pages) S.page = pages - 1;
    var th = function (k, l, num) { return '<th class="s' + (num ? " num" : "") + '" data-sort="' + k + '">' + l + (S.sort === k ? (S.dir < 0 ? " ↓" : " ↑") : "") + '</th>'; };
    h += '<div class="tw-card"><div class="mlf-bar" style="margin-top:0"><b>Per SKU</b><span><select id="mlfBeh" title="Demand behavior over ' + esc(behWin) + ' — the same tag as the Forecast Model"><option value="">All Behaviors</option>' + BEH_ORDER.filter(function (b) { return behCount[b]; }).map(function (b) { return '<option value="' + esc(b) + '"' + (S.beh === b ? " selected" : "") + '>' + esc(b) + " (" + n0(behCount[b]) + ")</option>"; }).join("") + '</select> <input id="mlfQ" placeholder="Search SKU or name…" value="' + esc(S.q) + '"> <button class="btn btn-outline small" id="mlfExp">Export CSV</button></span></div>' +
      '<div class="table-responsive"><table class="mlf-t"><thead><tr>' + th("sku", "SKU") + th("seg", "Seg") + th("beh", "Behavior") + th("locked", "Locked · " + monthName(D.currentMonth).split(" ")[0], 1) + th("mtd", "MTD", 1) + th("eom", "Pace → end", 1) + th("pace", "vs locked", 1) +
      th("live", "Live · " + monthName(D.targetMonth).split(" ")[0], 1) + '<th class="num">P10 – P90</th></tr></thead><tbody>' +
      list.slice(S.page * PAGE, S.page * PAGE + PAGE).map(function (r) {
        return '<tr><td class="mlf-sku"><b>' + esc(r.name || r.sku) + '</b><span>' + (r.name ? esc(r.sku) : "") + '</span></td><td><span class="mlf-pill ' + r.seg + '">' + r.seg + '</span></td><td class="mlf-beh ' + (BEH_CLS[r.beh] || (r.beh === "No sales" ? "mlf-dim" : "")) + '" title="Demand behavior over ' + esc(behWin) + '">' + esc(r.beh) + '</td>' +
          '<td class="num">' + n0(r.locked) + '</td><td class="num">' + n0(r.mtd) + '</td><td class="num">' + n0(r.eom) + '</td>' +
          '<td class="num ' + (r.pace == null ? "" : r.pace >= 0 ? "mlf-up" : "mlf-down") + '">' + (r.pace == null ? "—" : (r.pace >= 0 ? "+" : "") + pct(r.pace, 0)) + '</td>' +
          '<td class="num"><b>' + n0(r.live) + '</b></td><td class="num mlf-dim">' + n0(r.liveLo) + ' – ' + n0(r.liveHi) + '</td></tr>';
      }).join("") + (list.length ? "" : '<tr><td colspan="9" class="mlf-empty">Nothing matches.</td></tr>') + '</tbody></table></div>' +
      '<div class="mlf-pager"><span>' + n0(list.length) + ' SKUs</span><button class="btn btn-outline small" id="mlfPrev"' + (S.page ? "" : " disabled") + '>Prev</button><span>Page ' + (S.page + 1) + ' of ' + pages + '</span><button class="btn btn-outline small" id="mlfNext"' + (S.page < pages - 1 ? "" : " disabled") + '>Next</button></div></div>';
    h += '<p class="mlf-note">Behavior = the Forecast Model\'s demand pattern over ' + esc(behWin) + ' (confirmed pieces, bundles split into their singles): Shifting Up, Shifting Down, Steady, Non-Linear / Volatile or Spiky; No sales = nothing confirmed in those days.</p>';
    h += '<p class="mlf-note">Data used: ' + esc(dataLine(D)) + '. Model: ' + esc(Object.keys(ch).map(function (s) { return "segment " + s + " → " + (MODEL_LABEL[ch[s]] || ch[s]); }).join(" · ")) + ' (the candidate with the best accuracy over the last finished months). Trained on ' + ((D.live && D.live.train && D.live.train.months) || "?") + ' finished months.</p></div>';
    var keepFocus = document.activeElement && document.activeElement.id === "mlfQ", caret = keepFocus ? document.activeElement.selectionStart : 0;
    host.innerHTML = h; wire(D, list);
    if (keepFocus) { var qi = $("mlfQ"); qi.focus(); try { qi.setSelectionRange(caret, caret); } catch (e) {} }
  }
  function dataLine(D) { var d = D.data || {}, a = []; if (d.inboundFrom) a.push("buying pattern from " + d.inboundFrom); if (d.stockArchiveDays) a.push(n0(d.stockArchiveDays) + " days of Stock Archive"); if (D.stockCap && D.stockCap.skus) a.push("stock cap on " + n0(D.stockCap.skus) + " SKUs (no buy for > " + D.stockCap.noInboundDays + " days → ≤ " + D.stockCap.stockX + "× stock)"); if (d.skus != null) a.push(n0(d.skus) + " Single SKUs"); if (d.firstDay) a.push("daily from " + d.firstDay); if (d.source) a.push("source: " + d.source); if (d.merchants) a.push(n0(d.merchants) + " merchants"); if (d.inboundSkus) a.push("inbound for " + n0(d.inboundSkus) + " SKUs"); if (d.inbound === false) a.push("no inbound data"); if (d.beginInventory === false) a.push("no beginning inventory"); if (d.categories === false) a.push("no categories"); if (d.prices === false) a.push("no price history"); if (d.overlap && d.overlap.days) a.push("history tab vs Product Only on " + d.overlap.days + " shared days: " + (d.overlap.ratio == null ? "n/a" : "ratio " + (+d.overlap.ratio).toFixed(3) + " (1.000 = identical)")); if (d.stale) a.push("WARNING: " + d.stale); return a.length ? a.join(", ") : "daily confirmed pieces per Single SKU"; }

  function accTable(acc, segKey, champ) {
    var b = Object.keys(acc).length; if (!b) return '<div class="mlf-empty">Not enough finished months to run a backtest yet.</div>';
    var order = ["7", "14", "21", "end"].filter(function (k) { return acc[k]; });
    var h = '<div class="table-responsive"><table class="mlf-t"><thead><tr><th>Forecast made on</th>' + MODEL_COLS.map(function (k) { return '<th class="num">' + MODEL_LABEL[k] + '</th>'; }).join("") + '</tr></thead><tbody>';
    order.forEach(function (bk) {
      var r = acc[bk][segKey] || {}, best = -1e9, bk2 = ""; MODEL_COLS.forEach(function (k) { if (r[k] != null && r[k] > best) { best = r[k]; bk2 = k; } });
      var cm = segKey === "ALL" ? null : champ[segKey];
      h += '<tr><td>' + (BUCKET_LABEL[bk] || bk) + ' <span class="mlf-dim">· n=' + n0(r.n) + '</span></td>' + MODEL_COLS.map(function (k) { return '<td class="num' + (k === bk2 ? " best" : "") + (k === cm ? " champ" : "") + '">' + (r[k] == null ? "—" : pct(r[k])) + '</td>'; }).join("") + '</tr>';
    });
    return h + '</tbody></table></div><p class="mlf-note">Green = best on that row. Underlined = the model currently used for this segment. Accuracy = 1 − (total absolute error ÷ total actual pieces). Every past month is forecast using only what was known on that day, never later.</p>';
  }
  function monthTable(D, bk) {
    var rows = (((D.accuracy || {}).byMonth || {})[bk]) || [];
    if (!rows.length) return '<div class="mlf-empty">No finished months to replay yet.</div>';
    var cols = [["merge3", "Final"], ["merge3_cal", "Final + fix"], ["nhits", "NHITS"], ["dash", "Recipe"], ["ens", "Ensemble"], ["gbm_l1", "GBM"], ["pace14", "Pace 14d"], ["naive", "Last month"]].filter(function (c) { return rows.some(function (r) { return r[c[0]] != null; }); });
    return '<div class="table-responsive"><table class="mlf-t"><thead><tr><th>Month</th><th class="num">Actual</th><th class="num">Ensemble forecast</th><th class="num">Bias</th>' + cols.map(function (c) { return '<th class="num">' + c[1] + ' acc.</th>'; }).join("") + '</tr></thead><tbody>' +
      rows.map(function (r) {
        var best = -1e9, bk2 = ""; cols.forEach(function (c) { if (r[c[0]] != null && r[c[0]] > best) { best = r[c[0]]; bk2 = c[0]; } });
        var bias = r.ensF != null && r.actual ? (r.ensF / r.actual - 1) * 100 : null;
        return '<tr><td>' + esc(monthName(r.month)) + '</td><td class="num">' + n0(r.actual) + '</td><td class="num">' + n0(r.ensF) + '</td><td class="num ' + (bias == null ? "" : bias >= 0 ? "mlf-up" : "mlf-down") + '">' + (bias == null ? "—" : (bias >= 0 ? "+" : "") + pct(bias)) + '</td>' +
          cols.map(function (c) { return '<td class="num' + (c[0] === bk2 ? " best" : "") + '">' + pct(r[c[0]]) + '</td>'; }).join("") + '</tr>';
      }).join("") + '</tbody></table></div><p class="mlf-note">Each month is forecast only with what was known on that day of the month before it. Accuracy = 1 − total absolute error ÷ total actual pieces. Green = the best one on that month. Final = what the dashboard shows (Forecast Model recipe + ML + NHITS in equal parts).</p>';
  }
  function splitTable(es) {
    var keys = Object.keys(SPLIT_LABEL);
    var h = '<div class="table-responsive"><table class="mlf-t"><thead><tr><th>Reason</th>' + es.map(function (r) { return '<th class="num">' + esc(monthName(r.month)) + ' · share of error</th><th class="num">Actual → forecast</th>'; }).join("") + '</tr></thead><tbody>';
    keys.forEach(function (k) {
      if (!es.some(function (r) { return r.classes && r.classes[k]; })) return;
      h += '<tr><td><b>' + esc(SPLIT_LABEL[k][0]) + '</b><br><span class="mlf-dim" style="font-size:11.5px">' + esc(SPLIT_LABEL[k][1]) + '</span></td>' + es.map(function (r) {
        var c = (r.classes || {})[k]; if (!c) return '<td class="num mlf-dim">—</td><td class="num mlf-dim">—</td>';
        return '<td class="num"><b>' + pct(c.share) + '</b> <span class="mlf-dim">(' + n0(c.n) + ' SKUs)</span></td><td class="num">' + n0(c.actual) + ' → ' + n0(c.forecast) + '</td>';
      }).join("") + '</tr>';
    });
    h += '<tr><td class="mlf-dim">Accuracy that month</td>' + es.map(function (r) { return '<td class="num"><b>' + pct(r.accuracy) + '</b></td><td></td>'; }).join("") + '</tr>';
    return h + '</tbody></table></div><p class="mlf-note">Each month uses the model that would have been chosen from the 3 months before it. Share = that group\'s absolute error ÷ all the error that month. Stock is read from the Stock_Archive tab (daily from 23 Aug 2026), so older months are not split.</p>';
  }
  function lockedTable(la) {
    if (!la.length) return '<div class="mlf-empty">Nothing to score yet: a frozen forecast is scored once its month has finished. The first one is frozen on the 1st of the next month.</div>';
    return '<div class="table-responsive"><table class="mlf-t"><thead><tr><th>Month</th><th class="num">Forecast</th><th class="num">Actual</th><th class="num">ML</th><th class="num">Last month</th><th class="num">Bias</th></tr></thead><tbody>' +
      la.slice().reverse().map(function (r) { return '<tr><td>' + esc(monthName(r.month)) + '</td><td class="num">' + n0(r.forecast) + '</td><td class="num">' + n0(r.actual) + '</td><td class="num"><b>' + pct(r.ml) + '</b></td><td class="num mlf-dim">' + pct(r.naive) + '</td><td class="num ' + (r.bias >= 0 ? "mlf-up" : "mlf-down") + '">' + (r.bias >= 0 ? "+" : "") + pct(r.bias) + '</td></tr>'; }).join("") + '</tbody></table></div>';
  }

  function wire(D, list) {
    var host = S.host;
    host.querySelectorAll("[data-seg]").forEach(function (b) { b.onclick = function () { S.seg = b.dataset.seg; S.page = 0; draw(); }; });
    host.querySelectorAll("[data-bk]").forEach(function (b) { b.onclick = function () { S.bucket = b.dataset.bk; draw(); }; });
    host.querySelectorAll("[data-sort]").forEach(function (t) { t.onclick = function () { var k = t.dataset.sort; if (S.sort === k) S.dir = -S.dir; else { S.sort = k; S.dir = k === "sku" || k === "seg" || k === "beh" ? 1 : -1; } S.page = 0; draw(); }; });
    var q = $("mlfQ"); if (q) q.oninput = function (e) { S.q = e.target.value; S.page = 0; draw(); };
    var bs = $("mlfBeh"); if (bs) bs.onchange = function (e) { S.beh = e.target.value; S.page = 0; draw(); };
    var p = $("mlfPrev"), n = $("mlfNext"); if (p) p.onclick = function () { S.page = Math.max(0, S.page - 1); draw(); }; if (n) n.onclick = function () { S.page++; draw(); };
    var ex = $("mlfExp"); if (ex) ex.onclick = function () {
      var cell = function (v) { return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"'; };
      var lines = ["SKU,Name,Segment,Behavior,Locked " + D.currentMonth + ",MTD,Pace to month end,Pace vs locked %,Live " + D.targetMonth + ",P10,P90"];
      list.forEach(function (r) { lines.push([r.sku, r.name, r.seg, r.beh, r.locked, r.mtd, r.eom, r.pace == null ? "" : r.pace.toFixed(1), r.live, r.liveLo, r.liveHi].map(cell).join(",")); });
      var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + lines.join("\n")], { type: "text/csv" })); a.download = "ml-forecast-" + D.asOf + ".csv"; document.body.appendChild(a); a.click(); a.remove();
    };
  }
  function render(host) { css(); S.host = host; S.names = null; if (!S.data) host.innerHTML = '<div class="tw-page"><div class="tw-card tw-muted">Loading…</div></div>'; else draw(); load(); }

  function boot() {
    C = window.TowerCore; var ready = false; try { ready = typeof state !== "undefined"; } catch (e) {}
    if (!C || !ready) { setTimeout(boot, 300); return; }
    C.registerView("mlForecast", { sectionId: "viewMlForecast", navId: "navMlForecast", label: "ML Forecast", sub: "A model that learns every day · next month locks on the 1st", open: true, render: render });
    var nav = $("navMlForecast"); if (nav && !nav.__mlf) { nav.__mlf = 1; nav.addEventListener("click", function () { window.switchView("mlForecast"); }); }
  }
  window.MlForecast = { rowsOf: rowsOf, state: S, render: render, behaviorMap: behaviorMap };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(boot, 180); }); else setTimeout(boot, 180);
})();
