# v1.18.43 — Incentive change for Nashaat (73525), December 2026
- Target 7,719 → 3,000 confirmed orders; 10 EGP per confirmed order (every order of the month once 3,000 is reached, NDR ≥ 25% like everyone); no CM3 cap, no maximum.
- js/app.js INCENTIVE_OVERRIDES + cloudflare-worker/portalinc.js INCENTIVE_OVERRIDES (same list; test checks they match).
- Upload file can now carry it too: optional columns "PAYOUT TYPE" = Per order, "CAP" = No.
Deploy: site (GitHub) + staff Worker (npx wrangler deploy) + merchant portal (npx wrangler deploy).
