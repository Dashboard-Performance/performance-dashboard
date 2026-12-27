# v1.18.38 — every ASP on Product Revenue (no shipping)
ASP / Placed ASP / Delivered ASP / LAST ASP PLACED / ASP DELIVERED (10D) = GROSS_*_REVENUE ÷ pieces (was GROSS_*_GMV ÷ pieces, which includes the shipping fee).
Files: js/app.js, provision.js, supply.js, cpa.js, cpa-core.js, telesales.js, all *.html (tooltips).
Not changed (not computed by the dashboard): Sales Plan "ASP" (Merchant SKU Daily sheet), Telesales Agents "ASP" (agents sheet), Commercial Plan "ASP planned" (plan sheet).
GMV estimates (Forecast GMV, Decline Matches lost GMV) keep GMV per piece.
CPA calculator: an empty AVE Market uses Delivered ASP + the shipping fee (same as before in money terms).
