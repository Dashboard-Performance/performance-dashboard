# v1.18.39 — Decline Matches: a due follow-up keeps its team assignment
When a "Will scale again" follow-up is due and the match still declines, its new decline-day record gets the same
Commercial / Supply Chain assignment as the last assigned record (assigned_by = "follow-up (assigned on <day>)").
Done in the Worker on dfbSnapshot (cloudflare-worker/declinefb.js); the page re-reads the day when something was carried (js/app.js).
Test: cloudflare-worker/test/declinefb.mjs (5 new checks).
Deploy: Worker (npx wrangler deploy) + js/app.js.
