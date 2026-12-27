# v1.18.37 — Forecast Model: procurement "Not available" SKUs

- Forecast Model (Singles): a SKU whose procurement replies in the purchase-request app (APP DATA) in the 60 days BEFORE the forecast day
  were all "Not available" (no Available / Alternative) → forecast x 0.5. Only replies made before the 1st of the month count
  (today for the next-month forecast). Nothing else limits the forecast: no stock / returns / PO cap.
- New column "Procurement" (red "Not available" badge; hover = forecast before the rule).
- Worker appData also returns fcLines (every APP DATA line, closed ones too). KV key appdata:v2.

Deploy: 1) cloudflare-worker: npx wrangler deploy   2) upload js/app.js as usual.
