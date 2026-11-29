# v1.18.6 — Stock worked out by the dashboard (WareHouse "Good item"), refreshed by the Worker

## What changed
- **Stock no longer comes from the SKU's tab (gid 1780730573).** The Worker reads the WareHouse tab (gid 897709273 — the IMPORTRANGE of `LocationMap!A2:F`) every 5 minutes and sums `TOTAL_COUNT` per `SKU_ID`:
  - `Good item` rows → the stock
  - `Damaged box` rows → Purchase Plan "Repack" column (as before)
- The dashboard builds the Inventory itself, with the same formulas the SKU's tab used:
  - Stock of a product = smallest (good stock of each single ÷ its PRODUCT_QUANTITY) over its rows in the debundle map (= `'demand-inv'!H`). 0 when the product is not in the map.
  - DOH = Stock ÷ average of the confirmed pieces yesterday / 2 days ago / 3 days ago (days above 0 only); Stock when that is 0 (= `'Demand 15'` "1st 3D Avg").
  - Name / Category / Availability / Is Locked = Products (Data Extract): SKU_NAME / CATEGORY / WEBSITE_STATUS / IS_LOCKED.
- **Apps Script no longer reads 1780730573 (SKU's) or 897709273 (WareHouse).** The General Sync now has 12 tabs (7 + 5 Iraq).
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
