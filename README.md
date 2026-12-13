# Good Egg POS prototype

A responsive egg availability page and small Python point of sale prototype. It supports USB barcode scanners that type a product code, manual product selection, cash change calculation, seller inventory controls, pickup requests, sales history and a PDF report.

## Run locally

1. Install Python 3.11 or newer.
2. Install dependencies with `python3 -m pip install -r requirements.txt`.
3. Set the admin password with `python3 server.py --set-password`.
4. Start the local website with `python3 server.py`.
5. Open `http://localhost:3000` in a browser.

The local database and password hash are stored under `work/good-egg/`. That directory is excluded from Git. Keep backups of the database before using real inventory.

## Sample products

| Size | Barcode | Price per tray |
| --- | --- | ---: |
| Small | 1001 | PHP 90 |
| Medium | 1002 | PHP 100 |
| Large | 1003 | PHP 110 |
| Extra Large | 1004 | PHP 120 |

Prices are sample values in `server.py` and can be changed there.

## Prototype notes

- Sales and approved pickup requests contribute to the daily sales total using Philippine time.
- The sales history and PDF keep older records after midnight.
- Customer pickup requests reduce stock only after an admin approves them.
- The preview is intended for evaluation. Before public deployment, use HTTPS, persistent storage, backups and a maintained production server.
