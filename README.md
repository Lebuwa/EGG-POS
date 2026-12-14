# Good Egg POS

**Prototype in development.** Run it on your laptop to try customer pickups, inventory editing, barcode checkout and sales reports. Cloudflare is optional until launch.

## Start in VS Code

Install Git and Python 3.11 or later. Open **Terminal → New Terminal** and run these commands once if you don't already have a copy.

```sh
git clone https://github.com/Lebuwa/EGG-POS.git
cd EGG-POS
code .
```

If the code command is unavailable, use **File → Open Folder** and select EGG-POS. Run the remaining commands from the folder containing server.py.

### Windows

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe server.py --set-password
.\.venv\Scripts\python.exe server.py
```

### macOS or Linux

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python server.py --set-password
.venv/bin/python server.py
```

Enter a unique password of 16–256 characters twice when prompted. Typing stays hidden. Open [localhost:3000](http://localhost:3000) on the same laptop. Keep the terminal open. Stop with Ctrl+C and repeat only the last command to restart. Opening index.html directly skips the API.

SQLite saves local records in `work/good-egg/`. Keep this folder and `.venv/` out of commits. Use browser device emulation to review the mobile layout.

## Change tray prices

Open **Admin access** and edit the peso amount for each size below the stock controls. Select **Save stock & prices** before opening checkout. Prices support two decimal places. Existing sales retain their original prices. Pending pickups use the price when approved.

The register highlights sizes down to two trays or fewer. Use **Exact** for the amount due or select a cash denomination to calculate change. If prices change during checkout, review the updated total and reenter cash.

Restart the Python server to upgrade local SQLite automatically. For existing Wrangler previews, apply migration 0008 with the local migration command below before restarting. Hosted D1 also needs migration 0008 before using this version.

## Walk through a sample sale

On a fresh database, expect 24 trays and ₱0 in sales. Use sample data only.

1. Open **Ready for pickup today**. Request two Medium trays and note the pickup code.
2. Open **Admin access** and approve that code. Medium should drop from eight to six. Today's sales should increase by ₱200. Approval currently counts as a sale even before payment is collected.
3. In the POS, scan 1003 with a USB keyboard scanner or select one Large tray manually. Enter ₱150 cash. Expect ₱40 change and ₱310 in sales for the day.
4. Check both entries in sales history and download the PDF. At midnight in Manila the daily total starts over. History is retained.

## Sample prices

| Size | Barcode | Price per tray |
| --- | --- | ---: |
| Small | 1001 | PHP 90 |
| Medium | 1002 | PHP 100 |
| Large | 1003 | PHP 110 |
| Extra Large | 1004 | PHP 120 |

These are starting prices for a new database.

## Review sales and print receipts

Open **Sales history & PDF** from the admin panel or checkout. Choose Today, This week (Monday onward), This month or All time. Dates follow Manila time. The bars show each size's share of trays sold. Sales include approved pickups, even if payment has not been confirmed.

Choose **Print receipt** under a cash sale or **Print pickup record** under an approved request. Select a printer or Save as PDF in the browser. The separate **Download all sales (PDF)** button always exports the entire history regardless of the selected period.

## Prototype priorities before launch

- Verify concurrent checkout and pickup approvals on both backends.
- Keep the cart visible during scanning and show quantity, amount due and change together.
- Distinguish approved pickups from collected payments in reports.
- Review mobile checkout, sold-out sizes and PDF totals with sample transactions.

## Optional local Cloudflare preview

To work on Pages Functions instead of Python, install a supported Node.js LTS version. In VS Code duplicate `wrangler.toml.example` as `wrangler.toml`. For local simulation use `00000000-0000-0000-0000-000000000000` as the database ID. Duplicate `.dev.vars.example` as `.dev.vars` and replace both placeholders with distinct private values. Generate a random session secret locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep both local files out of Git.

```sh
npx wrangler@4 d1 migrations apply good-egg-pos --local
npx wrangler@4 pages dev output
```

Open the localhost address Wrangler prints. Local D1, Python SQLite and hosted D1 are separate databases. Records do not sync automatically.

## Cloudflare Pages and D1 launch guide

**Stop here while the prototype is private.** A Pages deployment can create a publicly accessible URL. A password on the admin screen protects only the seller tools.

1. When ready, open [Cloudflare](https://dash.cloudflare.com/) and create a D1 database named `good-egg-pos` under **Storage & databases → D1**. Copy its database ID into the local `wrangler.toml` in place of the example ID.
2. From the repository root, authenticate Wrangler and apply the migrations below. Confirm the target database before accepting. The migrations create tables and sample inventory. Back up any existing records first.

```sh
npx wrangler@4 login
npx wrangler@4 d1 migrations apply good-egg-pos --remote
```

3. In **Workers & Pages**, create a Pages application and choose Git import. Signing in with GitHub alone does not connect a repository. Grant Cloudflare access to **Lebuwa/EGG-POS** and select it.

| Pages setting | Value |
| --- | --- |
| Production branch | main |
| Framework preset | None |
| Root directory | Repository root |
| Build command | Leave blank |
| Build output directory | output |

4. Under project settings, add a production **D1 database binding** named `DB` pointing to `good-egg-pos`. The ignored local Wrangler file does not configure the Git deployment. Use a separate database for previews.
5. Under **Variables and Secrets**, add encrypted production secrets `ADMIN_PASSWORD` and `SESSION_SECRET`. Use fresh independent values. Never put them in GitHub source or the browser JavaScript.
6. Deploy or redeploy after saving the settings. Review automatic deployments before pushing future changes to main.
7. Before sharing the URL, check `/api/stock` for all four sizes and confirm `/api/admin` returns 401 while signed out. Review the sample workflow on a staging database. Set actual quantities and prices before taking real orders.

If stock fails to load, check the DB binding, migration target and deployment logs. If admin access is unconfigured, check both production secrets and redeploy. See [Pages bindings](https://developers.cloudflare.com/pages/functions/bindings/) and [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/).
