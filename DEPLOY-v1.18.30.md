# v1.18.30 — Decline Matches rework + Over View Delivered GMV + Studio images

## Decline Matches (Marketplace)
- Baseline per match = MAX( last month's avg Placed over the days the match worked (Match API), avg of the 7 days before yesterday (DAY2–DAY8 ÷ 7) ).
  New "Type" column says which one (Last month / Last 7 days). Drop = Baseline − yesterday.
- A match with no Placed in the 7 days before yesterday is stopped, not declining → left out.
- No Top 20: the list = the biggest drops until they make 70% of the total drop (DW_COVER_PCT / DD_COVER_PCT).
- Feedback lives in the dashboard (Worker D1 table `dfb_items`), not the "Decline Feedback" sheet:
  ACM writes first (Admin always) → can assign Commercial and/or Supply Chain → each writes its own part. Saved parts lock (Admin can edit).
  "Assigned to Commercial / Supply Chain" table shows what still waits. "⬇ Export feedback" downloads every team's feedback (CSV) for a date range.
- The daily 12:00 email uses the same rules (Code.gs computeDeclineDigest_ reads Match API for last month).

## Over View — Delivered GMV tile
- Sum of GROSS_DELIVERED_GMV from "Product - API" for the picked month (falls back to Match API with an ACM / merchant account / All Months).

## Studio API
- dataset `images` (single SKUs: SKU_ID, SKU_NAME, CATEGORY, IMAGE_URL) + IMAGE_URL at the end of `inventory`.

## Files
- js/app.js · index.html + rebuilt tab pages (`node tools/build-pages.mjs`)
- cloudflare-worker/declinefb.js (new), worker.js, studio.js, test/declinefb.mjs (in `npm test`)
- backend/Code.gs

## Deploy (order)
1. Apps Script: paste backend/Code.gs → Deploy → Manage deployments → ✏️ → New version.
2. Worker: `cd cloudflare-worker` → `npx wrangler deploy`.
3. Site: upload js/app.js, index.html and the rebuilt *.html pages.
