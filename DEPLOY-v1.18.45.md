# v1.18.45 — Merchant portal 1.5.3: RE-CPA Activity (account managers only)

Every SKU a merchant looks up in the portal's RE-CPA tab, and every set of numbers they type, is now kept
and shown to **their own** account manager. The merchant's portal shows nothing about it anywhere.

## What is recorded
One event per action, with the full row as it stood at that moment:
SKU, product name, CR, DR, NDR, Taager price, Profit, AVE Market, Delivered ASP, Margin/piece,
Actual CPA, Max CPA, Safe CPA, Conversions, Ad spend, Net profit, Status, and who typed it.

- `add` — the merchant looked a SKU up and added it
- `calc` — the merchant changed one of the numbers (debounced 2.5 s, only when a value really changed)
- `save` / `csv` — saved the plan / exported it
- `remove` — removed a SKU

Sent in batches (every 8 s, or 25 events, or when the tab is hidden — `sendBeacon`), `keepalive`, failures swallowed.

## Who can read it
- `GET /api/cpa/history` → **403 for a merchant**, always. Only a login with `acm` is served.
- An account manager gets only the merchants under their own name (`acm:map`), and `?mid=` is refused for anyone else's.
- An account manager's own use of the calculator is **not** logged.
- New portal tab **RE-CPA Activity** (nav item hidden unless `/api/me` returns `acm`): filter All / one merchant,
  period 7–90 days, activity type, free-text search, and Export CSV.

## Storage (PORTAL_KV)
- `cpalog:<merchantId>:<YYYY-MM-DD>` — the day's events, max 400, **expires after 90 days**.
- `cpalog:days:<merchantId>` — the days that have something (last 120), so a read costs one GET per day that exists.

## Files
- `js/cpa-core.js` — optional silent `A.track(events)` hook; **the staff dashboard does not pass it, so nothing is
  recorded there**. Then `node tools/sync-cpa.mjs` (→ `merchant-portal/src/cpa-core.js`).
- `merchant-portal/src/notify.js` — `cpaLog`, `cpaHistoryData`.
- `merchant-portal/src/worker.js` — `POST /api/cpa/log`, `GET /api/cpa/history`; VERSION 1.5.2 → 1.5.3.
- `merchant-portal/src/dash.js` — `track` on the merchant's calculator + the account manager's RE-CPA Activity tab.
- `merchant-portal/test/acm.mjs` — 16 new checks (50 passing).

Deploy: site (GitHub) + **merchant portal** (`cd merchant-portal; npx wrangler deploy`). Staff Worker unchanged.

> Note: the request to `/api/cpa/log` is visible to anyone who opens the browser's Network tab. There is no UI,
> no message and no stored plan change, but it is not invisible to someone who goes looking.
