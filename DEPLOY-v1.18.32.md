# v1.18.32 — Decline Matches: follow-up system

## What changed
- ACM feedback now needs the next step:
  - **Will scale again → follow up** (follow-up date, default 3 days, 1–30)
  - **Won't scale → stop following**
- A match answered on an earlier day leaves the daily list:
  - "Will scale again" → **Follow-up** table until its date. On that date, if it still declines, it is back in the daily list with a "Follow-up due" banner and the last feedback; the ACM answers again (round 2, 3…). If it no longer declines it shows "Recovered ✓" and drops off 7 days after its date.
  - "Won't scale" → **Closed** table. It never shows again unless the match works again (a day after the decision with Placed ≥ the baseline it had then) and then declines → back in the daily list as a new case.
  - Feedback saved before this version (no next step) = "Will scale again", follow-up 3 days after its decline day.
  - "Back to list" (ACM of the merchant / Admin) takes a match out of tracking.
- Answers saved today stay in today's list; they move tomorrow.

## Files
- cloudflare-worker/declinefb.js — table dfb_track, actions dfbTrack / dfbTrackSet, dfbSave takes outcome + followOn
- cloudflare-worker/test/declinefb.mjs — 7 new tests
- js/app.js, index.html, rebuilt pages (decline-matches.html …)

## Deploy
1. cd "C:\Users\Youssef Hanafy\Desktop\New-Ver\Performance_dashboard_v1_18_9\cloudflare-worker"  →  npx wrangler deploy
2. Upload js/app.js, index.html, decline-matches.html (and the other rebuilt .html pages)

## Not changed
- The daily decline email (Apps Script decline_digest_build) still lists every declining match, followed / closed ones included.

## v1.18.33 (same deploy) — tabs
- The Decline Matches panel now has tabs: Today's list · Follow-up · Closed · Assigned to teams · Feedback history (with counts). The other tables are no longer stacked under the page; Feedback history loads when its tab is opened.
- Files: index.html, js/app.js, rebuilt pages (decline-matches.html …). Site upload only.
