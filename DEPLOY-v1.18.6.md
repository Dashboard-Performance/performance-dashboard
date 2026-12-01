# v1.18.6 — Stock worked out by the dashboard (WareHouse "Good item"), refreshed by the Worker

## What changed
- **Stock no longer comes from the SKU's tab (gid 1780730573).** The Worker reads the WareHouse tab (gid 897709273 — the IMPORTRANGE of `LocationMap!A2:F`) every 5 minutes and sums `TOTAL_COUNT` per `SKU_ID`:
  - `Good item` rows → the stock
  - `Damaged box` rows → Purchase Plan "Repack" column (as before)
- The dashboard builds the Inventory itself, with the same formulas the SKU's tab used:
  - Stock of a product = smallest (good stock of each single ÷ its PRODUCT_QUANTITY) over its rows in the debundle map (= `'demand-inv'!H`). 0 when the product is not in the map.
  - DOH = Stock ÷ average of the confirmed pieces yesterday / 2 days ago / 3 days ago (days above 0 only); Stock when that is 0 (= `'Demand 15'` "1st 3D Avg").
  - Name / Category / Availability / Is Locked = Products (Data Extract): SKU_NAME / CATEGORY / WEBSITE_STATUS / IS_LOCKED.
- **Apps Script no longer reads 1780730573 (SKU's) or 897709273 (WareHouse).** The General Sync now has 8 tabs: Stock_Archive, Repack QTY, Inbound + 5 Iraq tabs. Also removed: 1620722565, 1298408207, 115442405, 1656655269 — those tabs were deleted from the spreadsheet, so gviz answered each with the first tab (SKU's) = 4 extra copies of the heaviest tab per run.
- The Decline Matches email (built by Apps Script for the Worker) and the Command Loop take the stock the same way (WareHouse Good item), not from the SKU's tab.

## Files
- `cloudflare-worker/warehouse.js` (new), `cloudflare-worker/worker.js`, `cloudflare-worker/loop-api.js`, `cloudflare-worker/loop.js`
- `backend/Code.gs`
- `js/app.js` (version 1.18.6)

## Deploy (in this order)
1. **Worker** — from the `cloudflare-worker` folder: `npx wrangler deploy`
   Check: open `https://performance-dashboard-sync-cache.<your-subdomain>.workers.dev/?action=warehouseStock&live=1` while signed in to the dashboard (or from the dashboard console: `fetch(SYNC_CDN_URL+"?action=warehouseStock").then(r=>r.json())`) → `success: true`, `rows` ≈ 14,000.
2. **Apps Script** — paste `backend/Code.gs`, then **Deploy → Manage deployments → Edit → New version** (same URL).
3. **Site** — upload `js/app.js`. Sidebar shows `Ver: 1.18.6-glass`.

## Note — General Sync was stuck
Before this change the Apps Script "Last stable snapshot" was 94 h old (Stock_Archive on the dashboard stopped at 25-November while the tab has up to 29-November).
The two tabs removed here were the heaviest ones in that sync (≈14K and ≈15.5K rows). After deploying Code.gs, check Apps Script → Executions for `runScheduledSync`: it should finish without a timeout and "Last stable snapshot" should drop to a few minutes.

---

# v1.18.7 — Live stock (no page refresh)

- **Worker** re-reads the WareHouse tab every **2 min** (was 5). `?action=warehouseStock&since=<at>` answers `{ unchanged: true }` when nothing moved (tiny response).
- **Dashboard** asks the Worker every 2 min, when a page opens and when the tab comes back. When the stock is newer than what is on screen it puts it in place (singles, bundles = min(single ÷ qty), DOH, Purchase Plan Repack) and redraws the current page. No full reload, no page refresh.
- Under the sync line in the sidebar: **"Stock: updated Xm ago"** (hover = exact time the Worker read the tab).
- The WareHouse tab itself is an IMPORTRANGE: Google refreshes it on its own schedule (usually within minutes of a change in LocationMap). The dashboard can only be as fresh as that tab.

Files: `js/app.js` (Ver 1.18.7-glass), `cloudflare-worker/warehouse.js`.
Deploy: `npx --yes wrangler deploy` from `cloudflare-worker`, then upload `js/app.js`. No Apps Script change.

---

# v1.18.8 — Stock checked every minute, pushed to the open page when it changes

- **Worker** reads the WareHouse tab **every minute**. It makes a new stock version only when a SKU's Good item / Damaged box total actually changed (fingerprint of the sums); otherwise it just stamps "checked".
- `?action=warehouseStock` returns `at` = when the stock last changed, `checkedAt` = last read. `&since=<at>` → `{ unchanged: true }` (tiny) until something moves.
- **Dashboard** asks every minute (and on page open / when the tab comes back). When a new version arrives it updates stock, DOH and Repack and redraws the page you are on — no refresh, no waiting for the 20-minute reload.
- Sidebar: "Stock: checked Xm ago · changed Ym ago".
- The column header for the condition can be `Condition` (WareHouse tab) or `STATE` (LocationMap) — both are read.

Files: `cloudflare-worker/warehouse.js`, `js/app.js` (Ver 1.18.8-glass).
Deploy: `npx --yes wrangler deploy` from `cloudflare-worker`, then upload `js/app.js`. No Apps Script change.

---

# v1.18.9 — Merchant Segmentation on the 1st of the month · Apps Script sync health

- **Worker** (main worker file): Merchant Segmentation shows the current month only, so on the 1st it drops to a few rows. The "rows fell" guard let that through only when the saved copy was from the previous calendar month; on 1 Dec the copy was saved at 04:10 Cairo (still November data), so December (69 rows) was refused all day — "⚠ Merchant Segmentation" with November numbers. Now the guard reads the newest `MONTH` in the answer: a newer month than the saved copy is accepted at once. A drop inside the same month is still refused.
- **Apps Script** (`Code.gs`): every `runScheduledSync` run stamps "last attempt" and keeps its last error; Worker Sync Status shows them. `installSyncTrigger()` (run once) re-creates the every-5-minutes trigger and runs the sync.

Deploy: `npx --yes wrangler deploy` from `cloudflare-worker`; paste `Code.gs` → New version → run `installSyncTrigger` once.
