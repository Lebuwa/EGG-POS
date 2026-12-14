"""Good Egg preview server. Run python3 server.py --help for configuration."""
import argparse
import re
import tempfile
import sales_report
import getpass
import hashlib
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import sqlite3
import threading
import time
from urllib.parse import urlsplit
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "work" / "good-egg"
SAMPLE = {"Small": 6, "Medium": 8, "Large": 7, "Extra Large": 3}
SESSION_SECONDS = 1800
MAX_STOCK = 9999
PRICES = {"Small": 9000, "Medium": 10000, "Large": 11000, "Extra Large": 12000}
USD_PRICES = {"Small": 300, "Medium": 350, "Large": 400, "Extra Large": 450}
STATIC = {"/": ("index.html", "text/html; charset=utf-8"),
          "/app.css": ("app.css", "text/css; charset=utf-8"),
          "/app.js": ("app.js", "text/javascript; charset=utf-8")}


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=1,
                          maxmem=64 * 1024 * 1024).hex()


def connect():
    db = sqlite3.connect(DATA / "inventory.sqlite3")
    db.row_factory = sqlite3.Row
    return db


def initialize():
    DATA.mkdir(parents=True, exist_ok=True, mode=0o700)
    with connect() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS movements (
                created INTEGER, size TEXT, reason TEXT, delta INTEGER, held INTEGER, note TEXT, actor TEXT
            );
            CREATE TABLE IF NOT EXISTS counts (
                created INTEGER, opening INTEGER, paid INTEGER, counted INTEGER
            );
            CREATE TABLE IF NOT EXISTS sales (
                receipt TEXT PRIMARY KEY, items TEXT, total INTEGER, cash INTEGER, created INTEGER
            );
            CREATE TABLE IF NOT EXISTS stock (size TEXT PRIMARY KEY, count INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY, version INTEGER NOT NULL);
            INSERT OR IGNORE INTO meta(id, version) VALUES (1, 0);
            CREATE TABLE IF NOT EXISTS requests (
                code TEXT PRIMARY KEY, size TEXT NOT NULL, count INTEGER NOT NULL,
                created INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
            );
        """)
        db.execute("BEGIN IMMEDIATE")
        if "prices" not in {row["name"] for row in db.execute("PRAGMA table_info(meta)")}:
            db.execute("ALTER TABLE meta ADD COLUMN prices TEXT")
        columns = {row["name"] for row in db.execute("PRAGMA table_info(sales)")}
        if "currency" not in columns:
            db.execute("ALTER TABLE sales ADD COLUMN currency TEXT DEFAULT 'USD'")
        if "prices" not in columns:
            db.execute("ALTER TABLE sales ADD COLUMN prices TEXT")
            db.execute("UPDATE sales SET prices = ?", (json.dumps(USD_PRICES),))
        if "pickup" not in columns:
            db.execute("ALTER TABLE sales ADD COLUMN pickup TEXT")
            db.execute("CREATE UNIQUE INDEX sale_pickup ON sales(pickup)")
        if "customer" not in {r["name"] for r in db.execute("PRAGMA table_info(requests)")}:
            db.execute("ALTER TABLE requests ADD COLUMN customer TEXT DEFAULT ''")
            db.execute("ALTER TABLE requests ADD COLUMN phone TEXT DEFAULT ''")
        if "unit" not in {r["name"] for r in db.execute("PRAGMA table_info(requests)")}:
            db.execute("ALTER TABLE requests ADD COLUMN unit INTEGER")
            db.execute("ALTER TABLE requests ADD COLUMN expires INTEGER")
            db.execute("UPDATE requests SET expires=created+86400")
        db.executemany("INSERT OR IGNORE INTO stock VALUES (?, ?)", SAMPLE.items())
        if not db.execute("SELECT 1 FROM movements LIMIT 1").fetchone():
            for size, count in db.execute("SELECT size,count FROM stock"):
                movement(db, size, "Opening balance", count, actor="System")


def current_prices(db):
    raw = db.execute("SELECT prices FROM meta WHERE id=1").fetchone()[0]
    return json.loads(raw) if raw else PRICES


def movement(db, size, reason, delta=0, held=0, note="", actor="Admin"):
    db.execute("INSERT INTO movements VALUES (?,?,?,?,?,?,?)",
               (int(time.time()), size, reason, delta, held, note, actor))


def begin(db):
    db.execute("BEGIN IMMEDIATE")
    expired = db.execute("SELECT * FROM requests WHERE status IN ('pending','reserved') AND expires<=?",
                         (int(time.time()),)).fetchall()
    for r in expired:
        if r["status"] == "reserved":
            movement(db, r["size"], "Expired", held=-r["count"], note=r["code"], actor="System")
            db.execute("UPDATE meta SET version=version+1 WHERE id=1")
        db.execute("UPDATE requests SET status='expired',customer='',phone='' WHERE code=?", (r["code"],))


def checkout_snapshot(db):
    record = snapshot(db)
    record["totals"] = {"PHP": 0}
    record["totals"].update(db.execute(
        "SELECT currency, SUM(total) FROM sales WHERE cash IS NOT NULL GROUP BY currency"
    ).fetchall())
    start_of_day = int(datetime.now(ZoneInfo("Asia/Manila")).replace(
        hour=0, minute=0, second=0, microsecond=0
    ).timestamp())
    record["day"] = start_of_day
    record["todayTotals"] = {"PHP": 0}
    record["todayTotals"].update(db.execute(
        "SELECT currency, SUM(total) FROM sales WHERE cash IS NOT NULL AND created >= ? GROUP BY currency",
        (start_of_day,),
    ).fetchall())
    return record


def snapshot(db):
    held = dict(db.execute("SELECT size,SUM(count) FROM requests WHERE status='reserved' GROUP BY size"))
    return {
        "stock": {size: n-held.get(size,0) for size,n in db.execute("SELECT size,count FROM stock")},
        "prices": current_prices(db),
        "version": db.execute("SELECT version FROM meta WHERE id = 1").fetchone()[0],
    }


class App(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, origin):
        super().__init__(address, Handler)
        self.origin = origin
        self.https = origin.startswith("https://")
        self.cookie = "__Host-egg-admin" if self.https else "egg-admin"
        self.setup = None
        self.sessions = {}
        self.attempts = {}
        self.guard = threading.Lock()
        self.slots = threading.BoundedSemaphore(24)

    def process_request(self, request, address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.slots.release()


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(8)
        super().setup()

    def reply(self, status, data, content_type="application/json; charset=utf-8", cookie=None, filename=None):
        body = json.dumps(data).encode() if isinstance(data, dict) else data
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; script-src 'self'; style-src 'self'; "
                         "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        elif content_type == "application/pdf":
            self.send_header("Content-Disposition", 'attachment; filename="good-egg-sales.pdf"')
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def error(self, status, message):
        self.reply(status, {"error": message})

    def credential(self):
        path = DATA / "admin.hash"
        return path.read_text().strip() if path.exists() else ""

    def session_token(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", ""))
            token = cookie.get(self.server.cookie)
            return token.value if token else ""
        except CookieError:
            return ""

    def is_admin(self):
        if not (credential := self.credential()):
            return False
        with self.server.guard:
            session = self.server.sessions.get(self.session_token())
            return bool(session and session[0] > time.monotonic() and session[1] == credential)

    def session_cookie(self, token="", age=0):
        secure = "; Secure" if self.server.https else ""
        return f"{self.server.cookie}={token}; Path=/; Max-Age={age}; HttpOnly; SameSite=Strict{secure}"

    def limited(self, action, max_attempts, window):
        now = time.monotonic()
        key = (action, self.client_address[0])
        with self.server.guard:
            entries = self.server.attempts
            for expired in [key for key, (_, until) in entries.items() if until <= now]:
                del entries[expired]
            count, until = entries.get(key, (0, now + window))
            if count >= max_attempts or (key not in entries and len(entries) >= 2048):
                return True
            entries[key] = (count + 1, until)
            return False

    def do_GET(self):
        if self.path in STATIC:
            name, mime = STATIC[self.path]
            self.reply(200, (ROOT / "output" / name).read_bytes(), mime)
        elif self.path in ("/api/admin/backup", "/api/admin/labels"):
            if not self.is_admin():
                return self.error(401, "Sign in to download files.")
            if self.path.endswith("labels"):
                return self.reply(200, sales_report.labels(SAMPLE), "application/pdf",
                                  filename="good-egg-barcodes.pdf")
            with tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / "backup.sqlite3"
                with connect() as db:
                    copy = sqlite3.connect(path)
                    try:
                        db.backup(copy)
                    finally:
                        copy.close()
                self.reply(200, path.read_bytes(), "application/octet-stream",
                           filename=f"good-egg-{int(time.time())}.sqlite3")
        elif self.path == "/api/setup":
            self.reply(200, {"enabled": self.setup_available()})
        elif self.path == "/api/stock":
            with connect() as db:
                begin(db)
                self.reply(200, snapshot(db))
        elif self.path in {"/api/admin/sales", "/api/admin/sales.pdf"}:
            if not self.is_admin():
                return self.error(401, "Sign in to view sales.")
            with connect() as db:
                report = sales_report.history(db)
            if self.path.endswith(".pdf"):
                return self.reply(200, sales_report.pdf(report), "application/pdf")
            self.reply(200, report)
        elif self.path == "/api/admin":
            if not self.is_admin():
                return self.error(401, "Sign in to manage stock.")
            with connect() as db:
                begin(db)
                record = checkout_snapshot(db)
                record["requests"] = [dict(r) for r in db.execute(
                    "SELECT * FROM requests WHERE status IN ('pending','reserved') ORDER BY expires")]
                record["movements"] = [dict(r) for r in db.execute(
                    "SELECT * FROM movements ORDER BY rowid DESC LIMIT 100")]
                record["counts"] = [dict(r) for r in db.execute(
                    "SELECT * FROM counts ORDER BY rowid DESC LIMIT 10")]
                record["legacy"] = [dict(r) for r in db.execute(
                    "SELECT pickup,total,currency FROM sales WHERE cash IS NULL")]
                self.reply(200, record)
        else:
            self.error(404, "Page not found.")

    def do_POST(self):
        origin = self.headers.get("Origin")
        if origin != self.server.origin or self.headers.get("Sec-Fetch-Site") == "cross-site":
            return self.error(403, "Request origin rejected.")
        if self.headers.get_content_type() != "application/json":
            return self.error(415, "Expected JSON.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 4096 or self.headers.get("Transfer-Encoding"):
                return self.error(400, "Invalid request size.")
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError
        except (ValueError, UnicodeError, RecursionError):
            return self.error(400, "Invalid request.")

        if self.path == "/api/setup":
            return self.configure(body)
        if self.path == "/api/login":
            return self.login(body)
        if self.path == "/api/request":
            return self.request_pickup(body)
        if self.path not in {"/api/admin/closing", "/api/admin/password", "/api/logout", "/api/admin/count", "/api/admin/stock", "/api/admin/review", "/api/admin/sale"}:
            return self.error(404, "Page not found.")
        if not self.is_admin():
            return self.error(401, "Sign in to manage stock.")
        if self.path == "/api/admin/password":
            return self.change_password(body)
        if self.path == "/api/logout":
            with self.server.guard:
                self.server.sessions.pop(self.session_token(), None)
            return self.reply(200, {}, cookie=self.session_cookie())
        if self.path == "/api/admin/stock":
            return self.update_stock(body)
        if self.path == "/api/admin/sale":
            return self.sale(body)
        if self.path == "/api/admin/closing":
            try:
                day = datetime.strptime(str(body.get("date")), "%Y-%m-%d").replace(tzinfo=ZoneInfo("Asia/Manila"))
                if day.year < 2000 or day > datetime.now(day.tzinfo):
                    raise ValueError
            except ValueError:
                return self.error(400, "Choose today or an earlier date.")
            start = int(day.timestamp())
            bounds = (start, start + 86400)
            with connect() as db:
                db.execute("BEGIN")
                row = db.execute("SELECT COUNT(*) AS transactions, "
                    "COALESCE(SUM(CASE WHEN pickup IS NULL THEN total ELSE 0 END),0) AS counter, "
                    "COALESCE(SUM(CASE WHEN pickup IS NOT NULL THEN total ELSE 0 END),0) AS pickup "
                    "FROM sales WHERE created>=? AND created<? AND cash IS NOT NULL AND currency='PHP'", bounds).fetchone()
                count = db.execute("SELECT * FROM counts WHERE created>=? AND created<? "
                                   "ORDER BY created DESC, rowid DESC LIMIT 1", bounds).fetchone()
            return self.reply(200, {**dict(row), "count": dict(count) if count else None})
        if self.path == "/api/admin/count":
            opening, counted = body.get("opening"), body.get("counted")
            if any(type(x) is not int or not 0 <= x <= 999999999 for x in (opening, counted)):
                return self.error(400, "Check the cash amounts.")
            with connect() as db:
                begin(db)
                current = checkout_snapshot(db)
                paid = current["todayTotals"]["PHP"]
                if paid != body.get("paid") or current["day"] != body.get("day"):
                    return self.error(409, "Sales changed. Refresh and count again.")
                db.execute("INSERT INTO counts VALUES (?,?,?,?)", (int(time.time()), opening, paid, counted))
            return self.reply(200, {})
        self.review_request(body)

    def sale(self, body):
        items = body.get("items")
        cash = body.get("cash")
        receipt = body.get("receipt")
        if (not isinstance(receipt, str) or len(receipt) != 32
                or any(c not in "0123456789abcdef" for c in receipt)
                or not isinstance(items, dict) or not items
                or any(size not in PRICES or type(q) is not int or not 1 <= q <= MAX_STOCK
                       for size, q in items.items())):
            return self.error(400, "Check the items in this sale.")
        with connect() as db:
            begin(db)
            prior = db.execute("SELECT * FROM sales WHERE receipt = ?", (receipt,)).fetchone()
            if prior:
                if json.loads(prior["items"]) != items or prior["cash"] != cash:
                    return self.error(409, "This receipt was already used.")
                total = prior["total"]
                prices = json.loads(prior["prices"])
            else:
                prices = current_prices(db)
                if body.get("prices") != prices:
                    return self.error(409, "Prices changed. Review the new total.")
                total = sum(prices[size] * q for size, q in items.items())
                if type(cash) is not int or not total <= cash <= 999999999:
                    return self.error(400, "Check the cash amount.")
                current = snapshot(db)["stock"]
                if any(q > current[size] for size, q in items.items()):
                    return self.error(409, "Stock changed. Check the quantities in your cart.")
                for size, qty in items.items():
                    movement(db, size, "Counter sale", -qty, note=receipt[:8])
                db.executemany("UPDATE stock SET count = count - ? WHERE size = ?",
                               [(q, size) for size, q in items.items()])
                db.execute("INSERT INTO sales (receipt, items, total, cash, created, currency, prices) "
                           "VALUES (?, ?, ?, ?, ?, 'PHP', ?)",
                           (receipt, json.dumps(items), total, cash, int(time.time()), json.dumps(prices)))
                db.execute("UPDATE meta SET version = version + 1 WHERE id = 1")
            result = checkout_snapshot(db)
            result["soldAt"] = db.execute("SELECT created FROM sales WHERE receipt=?", (receipt,)).fetchone()[0]
            result["soldPrices"] = prices
        self.reply(200, {**result, "total": total, "receipt": receipt})

    def setup_available(self):
        setup = self.server.setup
        return bool(setup and time.monotonic() < setup[1] and self.credential() == setup[2])

    def configure(self, body):
        code, password = body.get("code"), body.get("password")
        if self.limited("setup", 8, 300):
            return self.error(429, "Try again in five minutes.")
        setup = self.server.setup
        if not setup or not self.setup_available():
            return self.error(409, "Setup is closed. Reopen Admin access to sign in.")
        if not isinstance(code, str) or not code.isascii() or not secrets.compare_digest(code.strip(), setup[0]):
            return self.error(403, "Check the one-time setup code.")
        if (not isinstance(password, str) or not 16 <= len(password) <= 256
                or not password.strip() or password != body.get("confirm")):
            return self.error(400, "Enter the same password twice, using 16–256 characters.")
        salt = secrets.token_bytes(16)
        try:
            value = f"{salt.hex()}:{password_hash(password, salt)}"
        except UnicodeError:
            return self.error(400, "Invalid password characters.")
        with self.server.guard:
            if self.server.setup is not setup or not self.setup_available():
                return self.error(409, "Setup is closed. Reopen Admin access to sign in.")
            with tempfile.NamedTemporaryFile(mode="w", dir=DATA, delete=False) as temp:
                temp.write(value)
            Path(temp.name).replace(DATA / "admin.hash")
            self.server.setup = None
            self.server.sessions.clear()
            self.server.attempts.pop(("login", self.client_address[0]), None)
        self.login(body)

    def login(self, body):
        password = body.get("password")
        credential = self.credential()
        if not credential:
            return self.error(503, "Admin access hasn’t been configured.")
        if self.limited("login", 12, 300):
            return self.error(429, "Too many attempts. Try again in a few minutes.")
        if not isinstance(password, str) or not 1 <= len(password) <= 256:
            return self.error(401, "Incorrect admin password.")
        salt, expected = credential.split(":")
        try:
            actual = password_hash(password, bytes.fromhex(salt))
        except UnicodeError:
            return self.error(401, "Incorrect admin password.")
        if not secrets.compare_digest(actual, expected):
            return self.error(401, "Incorrect admin password.")
        token = secrets.token_urlsafe(32)
        now = time.monotonic()
        with self.server.guard:
            sessions = self.server.sessions
            sessions.pop(self.session_token(), None)
            for expired in [key for key, (expiry, _) in sessions.items() if expiry <= now]:
                del sessions[expired]
            if len(sessions) >= 128:
                sessions.pop(next(iter(sessions)))
            sessions[token] = (now + SESSION_SECONDS, credential)
        self.reply(200, {}, cookie=self.session_cookie(token, SESSION_SECONDS))

    def change_password(self, body):
        if self.limited("password", 6, 300):
            return self.error(429, "Too many attempts. Try again in five minutes.")
        current, new = body.get("current"), body.get("new")
        if (not isinstance(current, str) or not 1 <= len(current) <= 256
                or not isinstance(new, str) or not 16 <= len(new) <= 256
                or new != body.get("confirm") or new == current or not new.strip()):
            return self.error(400, "Choose a different password of 16–256 characters and confirm it.")
        credential = self.credential()
        salt, expected = credential.split(":")
        try:
            if not secrets.compare_digest(password_hash(current, bytes.fromhex(salt)), expected):
                return self.error(403, "Current password is incorrect.")
            salt = secrets.token_bytes(16)
            replacement = f"{salt.hex()}:{password_hash(new, salt)}"
        except UnicodeError:
            return self.error(400, "Invalid password characters.")
        with self.server.guard:
            session = self.server.sessions.get(self.session_token())
            if not session or session[0] <= time.monotonic() or session[1] != credential or self.credential() != credential:
                return self.error(401, "Sign in again.")
            with tempfile.NamedTemporaryFile(mode="w", dir=DATA, delete=False) as temp:
                temp.write(replacement)
            Path(temp.name).replace(DATA / "admin.hash")
            self.server.sessions.clear()
            (DATA / "preview-password").unlink(missing_ok=True)
        self.reply(200, {}, cookie=self.session_cookie())

    def update_stock(self, body):
        prices = body.get("prices")
        if (not isinstance(prices, dict) or prices.keys() != SAMPLE.keys()
                or any(type(p) is not int or not 1 <= p <= 9999999 for p in prices.values())):
            return self.error(400, "Check the price per tray.")
        counts, version = body.get("stock"), body.get("version")
        if (not isinstance(counts, dict) or counts.keys() != SAMPLE.keys()
                or type(version) is not int
                or any(type(count) is not int or not 0 <= count <= MAX_STOCK for count in counts.values())):
            return self.error(400, "Enter a valid tray count for each size.")
        with connect() as db:
            begin(db)
            if version != snapshot(db)["version"]:
                return self.error(409, "Stock changed. Reopen the editor and try again.")
            reason, note = body.get("reason"), body.get("note", "")
            if reason not in ("Delivery","Damage","Return","Correction") or not isinstance(note,str) or len(note)>100:
                return self.error(400, "Choose a reason and use up to 100 characters.")
            old = snapshot(db)["stock"]
            changes = {k:v-old[k] for k,v in counts.items() if v != old[k]}
            for size, delta in changes.items():
                if (reason in ("Delivery","Return") and delta<0) or (reason=="Damage" and delta>0):
                    return self.error(400, "Deliveries and returns add trays. Damage removes trays.")
                physical = db.execute("SELECT count FROM stock WHERE size=?", (size,)).fetchone()[0]
                if physical+delta>MAX_STOCK:
                    return self.error(400, "Maximum 9,999 trays per size including holds.")
            for size, delta in changes.items():
                movement(db, size, reason, delta, note=note.strip())
                db.execute("UPDATE stock SET count=count+? WHERE size=?", (delta,size))
            db.execute("UPDATE meta SET version = version + 1 WHERE id = 1")
            db.execute("UPDATE meta SET prices=? WHERE id=1", (json.dumps(prices),))
            updated = snapshot(db)
        self.reply(200, updated)

    def request_pickup(self, body):
        size, count = body.get("size"), body.get("count")
        if not isinstance(size, str) or size not in SAMPLE or type(count) is not int or not 1 <= count <= MAX_STOCK:
            return self.error(400, "Choose a size and a valid tray count.")
        customer, phone = body.get("customer", ""), body.get("phone", "")
        if not isinstance(customer, str) or len(customer)>80 or not customer.isprintable():
            return self.error(400, "Use up to 80 printable characters for the pickup name.")
        if not isinstance(phone, str) or (phone and (not re.fullmatch(r"[+]?[0-9 ().-]{7,23}", phone)
                or not 7 <= sum(c.isdigit() for c in phone) <= 15)):
            return self.error(400, "Enter a phone number with 7–15 digits or leave it blank.")
        if self.limited("pickup", 20, 300):
            return self.error(429, "Too many pickup requests. Please try again later.")
        now = int(time.time())
        with connect() as db:
            begin(db)

            if count > snapshot(db)["stock"][size]:
                return self.error(409, "That quantity is no longer available.")
            if db.execute("SELECT COUNT(*) FROM requests WHERE status = 'pending'").fetchone()[0] >= 50:
                return self.error(429, "The pickup request queue is full. Try again later.")
            code = secrets.token_hex(5).upper()
            db.execute("INSERT INTO requests (code, size, count, created, expires, customer, phone) VALUES (?, ?, ?, ?, ?, ?, ?)",
                       (code, size, count, now, now+86400, customer.strip(), phone.strip()))
        self.reply(201, {"code": code})

    def review_request(self, body):
        code, action = body.get("code"), body.get("action")
        if not isinstance(code,str) or action not in ("reserve","cancel","collect"):
            return self.error(400, "Invalid pickup request.")
        with connect() as db:
            begin(db)
            row = db.execute("SELECT * FROM requests WHERE code=?", (code,)).fetchone()
            if not row or row["status"] not in ("pending","reserved"):
                return self.error(409, "Pickup already handled or expired. Refresh the list.")
            size, qty = row["size"], row["count"]
            reserved = row["status"] == "reserved"
            if action == "reserve":
                if reserved or snapshot(db)["stock"][size] < qty:
                    return self.error(409, "Already reserved or insufficient trays. Refresh the list.")
                price = current_prices(db)[size]
                if price != body.get("unit"):
                    return self.error(409, "Price changed. Refresh the list.")
                db.execute("UPDATE requests SET status='reserved',unit=?,expires=? WHERE code=?",
                           (price,int(time.time())+86400,code))
                movement(db,size,"Reserved",held=qty,note=code)
            elif action == "cancel":
                db.execute("UPDATE requests SET status='cancelled',customer='',phone='' WHERE code=?", (code,))
                if reserved:
                    movement(db,size,"Released",held=-qty,note=code)
            else:
                if not reserved:
                    return self.error(409, "Reserve this pickup first.")
                amount, cash = qty*row["unit"], body.get("cash")
                if type(cash) is not int or not amount <= cash <= 999999999:
                    return self.error(400, "Check cash received.")
                db.execute("INSERT INTO sales(receipt,items,total,cash,created,currency,prices,pickup) "
                           "VALUES(?,?,?,?,?,'PHP',?,?)",
                           (secrets.token_hex(16),json.dumps({size:qty}),amount,cash,int(time.time()),
                            json.dumps({size:row["unit"]}),code))
                db.execute("UPDATE stock SET count=count-? WHERE size=?", (qty,size))
                db.execute("UPDATE requests SET status='collected',customer='',phone='' WHERE code=?", (code,))
                movement(db,size,"Paid pickup",-qty,-qty,code)
            db.execute("UPDATE meta SET version=version+1 WHERE id=1")
        self.reply(200, {})


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://localhost:3000")
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--set-password", action="store_true")
    parser.add_argument("--backup", action="store_true")
    parser.add_argument("--setup-code", action="store_true")
    args = parser.parse_args()
    initialize()
    if args.backup:
        dest = DATA / f"backup-{time.time_ns()}.sqlite3"
        with connect() as db, sqlite3.connect(dest) as copy:
            db.backup(copy)
        print(dest)
    elif args.set_password:
        password = getpass.getpass("New admin password (at least 16 characters): ")
        if (not 16 <= len(password) <= 256
                or password != getpass.getpass("Confirm admin password: ")):
            parser.error("Passwords must match and contain 16–256 characters.")
        salt = secrets.token_bytes(16)
        temporary = DATA / "admin.hash.new"
        temporary.write_text(f"{salt.hex()}:{password_hash(password, salt)}")
        temporary.replace(DATA / "admin.hash")
        (DATA / "preview-password").unlink(missing_ok=True)
        print("Admin password saved. Previous sessions are invalid.")
    else:
        origin = args.origin.rstrip("/")
        address = urlsplit(origin)
        loopback = {"localhost", "127.0.0.1", "::1"}
        if address.scheme != "https" and address.hostname not in loopback:
            parser.error("Use HTTPS when the preview is accessed remotely.")
        host = "0.0.0.0" if address.scheme == "https" else "127.0.0.1"
        app = App((host, args.port), origin)
        path = DATA / "admin.hash"
        if args.setup_code or not path.exists():
            code = secrets.token_hex(6)
            app.setup = (code, time.monotonic()+86400, path.read_text().strip() if path.exists() else "")
            print("One-time admin setup code (valid for 24 hours):", code, flush=True)
        app.serve_forever()
