# v1.18.31 — Supply conversion: Damaged BOX in Beg Inv.

Upload to the site: js/supply.js (only this file changed).
No Worker / Apps Script deploy needed.

- Beg Inv. = sellable at 00:00 on the 1st (EGY Beginning Inventory query 4132, already fixed in Metabase)
  + Damaged BOX on the 1st, read from the Inventory_Archive tab (gid 942329986): the column whose header is the 1st of
  the picked month, Condition = "Damaged BOX", summed per SKU_ID.
- Returns unchanged: Product is good + Damaged BOX (Return_Archive).
- Data check panel: new row "Damaged BOX on the 1st (Inventory_Archive)" with SKUs, pieces and the column used.
- If the archive has no column for the 1st of the month, nothing is added and the Data check row says so.
- Backup of the old file: $HOME/supply.js.bak-1831 (device VM).

## Also in v1.18.31 — waterfall order
- Supply conversion (Supply Conversion page + Inventory Aging table, same code): Confirmed is now taken
  Beg Inv -> Returns -> Purchases (was Beg Inv -> Purchases -> Returns). Per-SKU table columns now show Returns before Purchases.
- Backup before this change: $HOME/supply.js.bak-1831b (device VM).
- Supply conversion summary table rows now read Beg Inv. -> Returns -> Purchases. "Send to sheet" writes the rows in the same order (Returns on row 3, Purchases on row 4 of the planning tab).
