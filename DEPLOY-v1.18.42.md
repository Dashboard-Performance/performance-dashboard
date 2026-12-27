# v1.18.42 — Merchant portal Incentives Tracker = the dashboard's Incentives Tracker

- Staff Worker: new service-key action `getPortalIncentives&month=YYYY-MM` (cloudflare-worker/portalinc.js):
  the month's "Incentive Targets (merchants)" upload + Merchant Only actuals (placed / confirmed / delivered, last active, NDR window). No CM3.
- Portal Worker: refreshIncentives uses it first; old config tab only when the month has no upload.
  Same run rate / Ach % / NDR % / Needed per day / status (Qualified, NDR low, On Track, Stopped, At Risk) as the dashboard.
  Prize shown "up to" — the dashboard's 10%-of-CM3 cap is not applied in the portal because CM3 never goes to the portal.
- merchant-portal/src/cpa-core.js re-synced (tools/sync-cpa.mjs) with the v1.18.38 ASP change.

Deploy: staff Worker first (cd cloudflare-worker; npx wrangler deploy), then the portal (cd merchant-portal; npx wrangler deploy).
