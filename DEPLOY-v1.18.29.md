# v1.18.29 — Supply Chain → "Survey & PO"

New tab inside the Supply Chain section. It shows the open lines of the purchase-request app
(Waiting approval, Approved / in transit, Arrived, Waiting procurement reply) with ETA, qty, value,
supplier and a detail row per line, plus "Arriving today" and "Arrivals by day".

Data path: purchase-request app → its script → tab **APP DATA** of the Supply Chain ROP sheet
(`1EAq7r0MrtyCX41LJdXzIEMuPsSWzjBULb8klKDzzw1g`, gid 0) → Apps Script `app_data` → Worker `appData` → the tab.
Columns are read by header name, so a column that moves does not break it.

## Files
- `backend/Code.gs` — new action `app_data` (`handleAppData_`) — reads APP DATA through the existing worker service key.
- `cloudflare-worker/appdata.js` (new) + route `appData` in `worker.js` — 90 s cache in KV (`appdata:v1`), `&fresh=1` to force, last good copy if the sheet fails.
- `cloudflare-worker/test/appdata.mjs` (new, added to `npm test`).
- `js/survey-po.js` (new), `js/tower.js` (VIEW_NAV / VIEW_SLUG / Supply Chain hub tab / role migration), `js/glass.js` (nav map), `index.html` (nav item + script), `survey-po.html` + all tab pages rebuilt with `node tools/build-pages.mjs`.

## Deploy (order matters)
1. Apps Script: paste `backend/Code.gs` → Deploy → Manage deployments → pencil → **New version** (same URL).
2. Worker: `cd cloudflare-worker` then `npx wrangler deploy`.
3. Site: upload the zip contents (js/survey-po.js, js/tower.js, js/glass.js, index.html, survey-po.html and the rebuilt tab pages).
4. Ctrl+F5 → Supply Chain → **Survey & PO**. Tab visibility for existing roles is added by the `navSurveyPo` migration (same as the other tabs).

If the tab says it could not read the data: the Apps Script owner must have access to the ROP sheet, and step 1 must be a *new version* of the deployment the Worker points to.
