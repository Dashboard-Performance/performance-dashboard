# v1.18.34 — GMV = GROSS_*_GMV · PPM% on Revenue · whole numbers

- Every GMV in the dashboard (Placed / Confirmed / Delivered GMV, ASP, Lost GMV, contr%) = GROSS_*_GMV (selling price + shipping fee),
  from EGY Match - API and Product API (was GROSS_*_REVENUE).
- PPM% = Total Delivered PPM ÷ Delivered REVENUE (GROSS_DELIVERED_REVENUE). CM3% = CM3 ÷ Delivered GMV.
- Hover a column / card name with GMV, ASP, PPM% or CM3% → the tooltip says how it is worked out.
- Money in tables: whole pounds only (EGP 1,042,324 — no ".21").
- Dec 2026 check (live data): Placed 81.5M (revenue) → 90.1M (GMV); PPM% 22.0% (on revenue); CM3% 6.9% (on GMV).
- Side effect: GMV targets (Commercial Plan / Merchant & ACM targets) are now compared with GMV incl. shipping.

Files: js/app.js, js/commercial.js, js/provision.js, js/telesales-agents.js, index.html + every rebuilt .html page. Site upload only (no Worker).

## Whole numbers everywhere
- fmtInt (all counts / pieces / orders) now has no decimals (was up to 3: "1,234.567").
- Money in tables: no decimals (app.js, control.js, loop.js). Excel downloads get the rounded number too.
- Averages that are meant to have one decimal (e.g. "17.3 / day", "−8.7" drop) and percentages are unchanged.
- Extra files: js/control.js, js/loop.js.

## v1.18.35 — Inventory: Is Locked + Is Bundle
- Supply Chain → Inventory table: two columns after Availability.
  - Is Locked = IS_LOCKED of the Products query (Data Extract), shown Yes / No.
  - Is Bundle = IS_BUNDLE of the Products Debundle Map query (demand-inv), Yes / No.
- Files: js/app.js, index.html, inventory.html (+ every rebuilt page).
