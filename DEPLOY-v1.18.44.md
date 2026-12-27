# v1.18.44
- Light mode = navy palette (dark shades in the background only, light readable cards; all text/accent colours checked for contrast).
- New Marketplace → Matches → Decline Reasons (view only).
- New Control → System Health (admins) + bell alert every 15 min when a check turns bad (staff Worker).
- Over View paints the local cache first (faster open).
- tools/precheck.mjs runs before every push.

Upload: run the PowerShell command (precheck → copy → push), then `cd cloudflare-worker; npx wrangler deploy`. Merchant portal unchanged.

## + System Health: daily sheet columns
- New cloudflare-worker/health-sheets.js: Stock_Archive (gid 1289659887) and Inventory_Archive (gid 942329986) must have a column for today (Cairo).
  Before 09:00 = waiting, 09–11 = warn, after 11:00 with no column = bad (bell alert). Also flags an empty / half-loaded today column and any missing day in the last 7.
- Read through Apps Script at most every 30 min. Worker deploy only.

## + Daily Google Sheets (last edited) + Decline Reasons fix
- backend/Code.gs: new action files_freshness (Drive last-edited time). Paste the new Code.gs in Apps Script → Deploy → Manage deployments → Edit → New version.
- System Health group "Daily Google Sheets": OOS Availability, Commercial Plan EGY, Supply Chain ROP, EGY Sellthrough, Daily inbound sku, Commercial Plan January.
- Decline Reasons: Cheaper competitor only when that merchant places ≥ 3/day now and his gain covers ≥ 20% of the drop (min 2/day).
