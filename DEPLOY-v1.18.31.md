# v1.18.31 — Supply conversion: Damaged BOX in Beg Inv.

Upload to the site: js/supply.js (only this file changed).
No Worker / Apps Script deploy needed.

- Beg Inv. = sellable at 00:00 on the 1st (EGY Beginning Inventory query 4132, already fixed in Metabase)
  + Damaged BOX on the 1st, read from the Inventory_Archive tab (gid 942329986): the column whose header is the 1st of
  the picked month, Condition = "Damaged BOX", summed per SKU_ID.
- Returns unchanged: Product is good + Damaged BOX (Return_Archive).
- Data check panel: new row "Damaged BOX on the 1st (Inventory_Archive)" with SKUs, pieces and the column used.
- If the archive has no column for the 1st of the month, nothing is added and the Data check row says so.
- Backup of the old file: $HOME/supply.js.bak-1831 (device VM).

## Also in v1.18.31 — waterfall order
- Supply conversion (Supply Conversion page + Inventory Aging table, same code): Confirmed is now taken
  Beg Inv -> Returns -> Purchases (was Beg Inv -> Purchases -> Returns). Per-SKU table columns now show Returns before Purchases.
- Backup before this change: $HOME/supply.js.bak-1831b (device VM).
- Supply conversion summary table rows now read Beg Inv. -> Returns -> Purchases. "Send to sheet" writes the rows in the same order (Returns on row 3, Purchases on row 4 of the planning tab).

## Also in v1.18.31 — Sell-through Rate panel RTOS
- RTOS now = warehouse returns of the Beginning Inventory month (Return_Archive via Worker actualReturns:
  Product is good + Damaged BOX), instead of RTO_QTY of query 2941 (which only counted orders confirmed the month before).
- Used in the per-SKU table (single month and bucket mode) and the trend chart. Iraq, and months with no returns archive,
  keep RTO_QTY. The table redraws by itself once the returns are loaded.
- Files: js/app.js, index.html + rebuilt pages (sellthrough-rate-panel.html etc.). Backup: $HOME/app.js.bak-1831.

## Also in v1.18.31 — Decline Matches: Export feedback
- Export now lists EVERY decline match of the days picked, with or without feedback (new column "Feedback status":
  No feedback / Waiting Commercial / Waiting Supply Chain / Done).
- Downloads a real Excel file (.xlsx): column widths set, filter on the header, numbers as numbers, line breaks in
  feedback turned into " · " so no cell wraps.
- How: the page stores the day's decline matches (numbers only) in the dashboard database once per day
  (new Worker action dfbSnapshot — never touches feedback). Days before this version only have the matches that got feedback.
- Files: cloudflare-worker/declinefb.js (+ test) → deploy the Worker (npx wrangler deploy);
  js/app.js, index.html + rebuilt pages (decline-matches.html …) → upload to the site.

## Also in v1.18.31 — Merchant portal: no more "error code: 1042"
- Cause: the portal Worker called the dashboard Worker on its workers.dev address; Cloudflare sometimes refuses a
  Worker→workers.dev fetch on the same account ("HTTP 404 … error code: 1042"), so Sales Plan / Incentives / Inventory
  builds failed and kept old data.
- Fix: merchant-portal/wrangler.toml now has a service binding (DASH → performance-dashboard-sync-cache); every call to the
  dashboard goes through dashFetch() in src/worker.js (binding first, retries twice on 5xx / 429 / 1042 / network errors).
- Refresh stays every 30 minutes (crons = "*/30 * * * *"). A successful build clears its old error.
- Deploy: cd merchant-portal → npx wrangler deploy. Backups: $HOME/portal-worker.js.bak-1831, $HOME/portal-wrangler.toml.bak-1831.
