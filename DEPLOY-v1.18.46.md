# v1.18.46 — Supply Chain → Supply Actions
The "Action's Supply Chain" sheet (1NExHZ__…) inside the dashboard, linked both ways with Claude's 10-minute scheduled check (Somaya's account).

- js/supply-actions.js (new page supply-actions.html, Supply Chain hub, after Survey & PO).
  Tabs: Needs decision · Approved waiting · Survey today · Open PO · Fix · Done · All · Messages to Claude · Log · Quick Actions.
  Decision / Approved qty / Confirm PO / Answer to Claude edited in place → "Save to the sheet" (warnings first: PO in transit, CHECK notes,
  no category, qty 0, Confirm PO off). Bulk approve. Status strip: Automatic checks, last check + age, Chrome state, red banner when no check
  for 25+ min during 11:00–19:30.
- Writes ONLY the controls the check reads: G, H, I, L by Action ID (Done rows locked, "changed meanwhile" guard), Actions!D1, Quick Actions D
  ticks and B1, plus the new "Dashboard Messages" tab (created on the first message). Every change appended to Log as "<name> (Dashboard)".
- Only Youssef and Somaya (OWNER_EMAILS) can write — Worker returns 403 for everyone else. Readers: whoever's role opens the page
  (add "Supply Actions" to the Supply Chain role in Control → Users & Roles).
- cloudflare-worker/scactions.js (scaList, scaWrite; KV cache 45 s) + test/scactions.mjs. System Health: the sheet added to Daily Google Sheets
  (warn 20 h / bad 44 h without an edit = the routine stopped).
- backend/Code.gs: actions sca_read, sca_write (LockService, row found by Action ID at write time).

Upload:
1. Apps Script: paste backend/Code.gs → Deploy → Manage deployments → Edit → New version.
2. PowerShell push (precheck → copy → push), then `cd cloudflare-worker; npx wrangler deploy`.
3. Somaya pastes the "message for Claude" into her scheduled-task chat (it adds the Dashboard Messages step).
