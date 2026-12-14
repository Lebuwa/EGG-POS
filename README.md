# Good Egg POS

Responsive egg availability page and browser point of sale prototype. Customers can check availability by size and request pickup. Admins can edit stock, approve pickup requests, record in-person sales, review PHP sales totals, and download a sales PDF.

## Cloudflare Pages and D1

The repository is prepared for Cloudflare Pages Functions with D1 shared storage. Static UI files are in `output/`, API routes are in `functions/`, and ordered D1 migrations are in `migrations/`.

1. In Cloudflare, create a Pages project connected to `Lebuwa/EGG-POS` and deploy the `main` branch. Set the build command to blank and the output directory to `output`.
2. Create a D1 database named `good-egg-pos`. Copy `wrangler.toml.example` to `wrangler.toml` and replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with the ID Cloudflare gives you. The real config file is ignored by Git because the ID belongs to your Cloudflare account.
3. Bind that database to the Pages project as `DB` under **Settings → Functions → D1 database bindings** for production (and preview if needed).
4. Apply the schema and seed data with Wrangler from this repository: `npx wrangler d1 migrations apply good-egg-pos --remote`.
5. In Pages **Settings → Variables and Secrets**, set `ADMIN_PASSWORD` and `SESSION_SECRET` as secrets for production. Use a strong, unique admin password and never commit either value.
6. Trigger a new Pages deployment after setting the binding and secrets.

The Pages Functions protect admin APIs with an HTTP-only secure session cookie, same-origin POST checks, and login rate limiting. Customer stock and pickup endpoints remain public. D1 contains the shared inventory, pickup requests, sales records, and login attempt limits.

### Local preview

Install Node.js and Wrangler. Copy `wrangler.toml.example` to `wrangler.toml`, fill in the D1 ID, add `ADMIN_PASSWORD` and `SESSION_SECRET` to the ignored `.dev.vars` file, then run `npx wrangler pages dev output`.

## Laptop-only Python version

The original Python/SQLite prototype remains available for offline evaluation:

1. Install Python 3.11 or newer.
2. Install dependencies with `python3 -m pip install -r requirements.txt`.
3. Set the local admin password with `python3 server.py --set-password`.
4. Start it with `python3 server.py` and open `http://localhost:3000`.

Its database and password hash are stored under `work/good-egg/`, which is excluded from Git.

## Sample prices

| Size | Barcode | Price per tray |
| --- | --- | ---: |
| Small | 1001 | PHP 90 |
| Medium | 1002 | PHP 100 |
| Large | 1003 | PHP 110 |
| Extra Large | 1004 | PHP 120 |

Prices are prototype values in `server.py` and `functions/api/[[path]].js`. Keep regular D1 backups before using the system for real sales.
