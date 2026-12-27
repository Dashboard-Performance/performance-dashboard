# v1.18.36 — CM3 Actions: Monday + Thursday review (CM3A 1.2.0)

- New cases are made only on Monday and Thursday (Cairo, after runHour), from the LAST 7 SETTLED DAYS of each match (merchant × SKU):
  placed ≥ 30 pcs · CM3 < 0 · loss ≥ EGP 500 → biggest losses first until 80% of the total loss.
- Issue: PPM/pc and/or NDR below 90% of the category target → Fix PPM / Fix NDR / both; both on target → Fix CM3 (costs).
- Left out: Provision Products, admin-service (1160154), impossible CM3 lines (|CM3| > 3 × GMV and > 50,000).
- Daily runs keep the day-by-day history of open cases only (for the follow-up); they open nothing.
- Follow-up (a week after the feedback): CM3 ≥ 0 → Resolved · loss/day down 50%+ → Improved · else Not improved → back to To do.
- "Run now" (admin) runs the review now. New admin action cm3aClearTodo { confirm: "CLEAR" } empties To do (open cases without feedback).
- Settings keys (KV cm3a:config): reviewMode, reviewDays [1,4], windowDays 7, minWindowPcs 30, minLossEgp 500, coverPct 0.8, issueThreshold 0.9, excludeMerchants.

Files: cloudflare-worker/cm3actions.js, cloudflare-worker/test/cm3review.mjs (+ package.json test), js/cm3actions.js.
Deploy: Worker (npx wrangler deploy) + upload js/cm3actions.js.
