# Good Egg • Private laptop edition

Extract the entire folder before starting. Use Python 3.11 or newer. No Git, hosting account or subscription is needed. The first install downloads free Python packages. The app runs on this computer only.

## Windows

Install Python with the Python launcher, then double-click **Start Good Egg.cmd**. On first launch copy the one-time code from this window into Admin access in the browser, then choose and confirm a password of 16–256 characters. Keep the terminal open and visit http://localhost:3000 in your browser. Stop with Ctrl+C. Use the same folder each time.

## macOS or Linux

In this folder run these commands. After setup only the last command is needed.

    python3 -m venv .venv
    .venv/bin/python -m pip install -r requirements.txt
    .venv/bin/python server.py --set-password
    .venv/bin/python server.py

Visit http://localhost:3000. Opening index.html directly cannot connect to the database.

## Seller workflow

- This edition uses 12 eggs per tray and sample counts and PHP prices. In Stock, correct the available trays and prices before recording sales. Physical trays equal available plus reserved. Only mark a return when it can go back into available stock. A return creates no refund.
- Pickups are requests for 24 hours. Refresh the list to see new requests. Reserve fixes the price and holds stock for 24 hours from reservation. Release cancels it. Expired holds clear on the next stock read or transaction. Collect & mark paid records cash and change once. Older unpaid or unknown pickup payments are listed separately in Cash. Reconcile them manually before using historical totals.
- In POS use the size buttons or focus the scan field and enter 1001 through 1004 (Small through Extra Large) or an exact size name followed by Enter. Set a USB keyboard scanner to append Enter.
- Cash compares counted pesos with opening cash plus paid sales since Manila midnight. Counts are snapshots. This assumes no cash withdrawals. Reopen the dashboard to refresh totals. Sales history prints individual receipts and exports all paid sales to PDF.
- Sign out after use. The shared admin account records actions as Admin. Activity shows the latest 100 movements. Supplier or batch details can be saved as notes.

## Data and recovery

Keep work/good-egg private. To back up, run .venv\Scripts\python.exe server.py --backup on Windows or .venv/bin/python server.py --backup elsewhere. Copy the printed SQLite file to another private drive. The password is separate. To restore, stop the app, preserve the current work/good-egg folder, and copy the selected backup to work/good-egg/inventory.sqlite3 before starting again. Keep admin.hash or set a fresh password.

To upgrade an earlier local copy, stop it and back up its work/good-egg folder before copying that folder into the extracted app. The first launch updates its database. A fresh extraction starts with sample data.

## Admin settings

Choose Settings to download a Code 128 barcode sheet or save the SQLite database to a private drive. To change the password enter the current password, then enter the new password twice. Sign back in after saving. The backup excludes credentials. For counter receipts use Print last receipt before leaving checkout or use Sales history later.

Pickup names and phone numbers are optional. Active contact details are included in private backups. Under Cash, save a count, select a Manila date, then View report and Print / Save as PDF. The latest saved count for that day is used.
