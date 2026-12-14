"""Good Egg preview server. Run python3 server.py --help for configuration."""
import argparse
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
            for request in db.execute("SELECT * FROM requests WHERE status = 'approved'"):
                record_pickup(db, request, request["created"])
        db.executemany("INSERT OR IGNORE INTO stock VALUES (?, ?)", SAMPLE.items())


def current_prices(db):
    raw = db.execute("SELECT prices FROM meta WHERE id=1").fetchone()[0]
    return json.loads(raw) if raw else PRICES


def record_pickup(db, request, timestamp):
    prices = current_prices(db)
    size, count = request["size"], request["count"]
    db.execute(
        "INSERT INTO sales(receipt, items, total, cash, created, currency, prices, pickup) "
        "VALUES (?, ?, ?, NULL, ?, 'PHP', ?, ?)",
        (secrets.token_hex(16), json.dumps({size: count}), prices[size] * count,
         timestamp, json.dumps({size: prices[size]}), request["code"]),
    )


def checkout_snapshot(db):
    record = snapshot(db)
    record["totals"] = {"PHP": 0}
    record["totals"].update(db.execute(
        "SELECT currency, SUM(total) FROM sales GROUP BY currency"
    ).fetchall())
    start_of_day = int(datetime.now(ZoneInfo("Asia/Manila")).replace(
        hour=0, minute=0, second=0, microsecond=0
    ).timestamp())
    record["todayTotals"] = {"PHP": 0}
    record["todayTotals"].update(db.execute(
        "SELECT currency, SUM(total) FROM sales WHERE created >= ? GROUP BY currency",
        (start_of_day,),
    ).fetchall())
    return record


def snapshot(db):
    return {
        "stock": dict(db.execute("SELECT size, count FROM stock").fetchall()),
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

    def reply(self, status, data, content_type="application/json; charset=utf-8", cookie=None):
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
        if content_type == "application/pdf":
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
        elif self.path == "/api/stock":
            with connect() as db:
                db.execute("BEGIN")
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
                db.execute("BEGIN")
                record = checkout_snapshot(db)
                record["requests"] = [dict(row) for row in db.execute(
                    "SELECT code, size, count, status FROM requests WHERE created >= ? "
                    "ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created DESC LIMIT 100",
                    (int(time.time()) - 86400,)
                )]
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

        if self.path == "/api/login":
            return self.login(body)
        if self.path == "/api/request":
            return self.request_pickup(body)
        if self.path not in {"/api/logout", "/api/admin/stock", "/api/admin/review", "/api/admin/sale"}:
            return self.error(404, "Page not found.")
        if not self.is_admin():
            return self.error(401, "Sign in to manage stock.")
        if self.path == "/api/logout":
            with self.server.guard:
                self.server.sessions.pop(self.session_token(), None)
            return self.reply(200, {}, cookie=self.session_cookie())
        if self.path == "/api/admin/stock":
            return self.update_stock(body)
        if self.path == "/api/admin/sale":
            return self.sale(body)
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
            db.execute("BEGIN IMMEDIATE")
            prior = db.execute("SELECT * FROM sales WHERE receipt = ?", (receipt,)).fetchone()
            if prior:
                if json.loads(prior["items"]) != items or prior["cash"] != cash:
                    return self.error(409, "This receipt was already used.")
                total = prior["total"]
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
                db.executemany("UPDATE stock SET count = count - ? WHERE size = ?",
                               [(q, size) for size, q in items.items()])
                db.execute("INSERT INTO sales (receipt, items, total, cash, created, currency, prices) "
                           "VALUES (?, ?, ?, ?, ?, 'PHP', ?)",
                           (receipt, json.dumps(items), total, cash, int(time.time()), json.dumps(prices)))
                db.execute("UPDATE meta SET version = version + 1 WHERE id = 1")
            result = checkout_snapshot(db)
        self.reply(200, {**result, "total": total, "receipt": receipt})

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
            db.execute("BEGIN IMMEDIATE")
            if version != snapshot(db)["version"]:
                return self.error(409, "Stock changed. Reopen the editor and try again.")
            db.executemany("UPDATE stock SET count = ? WHERE size = ?",
                           ((count, size) for size, count in counts.items()))
            db.execute("UPDATE meta SET version = version + 1 WHERE id = 1")
            db.execute("UPDATE meta SET prices=? WHERE id=1", (json.dumps(prices),))
            updated = snapshot(db)
        self.reply(200, updated)

    def request_pickup(self, body):
        size, count = body.get("size"), body.get("count")
        if not isinstance(size, str) or size not in SAMPLE or type(count) is not int or not 1 <= count <= MAX_STOCK:
            return self.error(400, "Choose a size and a valid tray count.")
        if self.limited("pickup", 20, 300):
            return self.error(429, "Too many pickup requests. Please try again later.")
        now = int(time.time())
        with connect() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM requests WHERE created < ?", (now - 86400,))
            if count > snapshot(db)["stock"][size]:
                return self.error(409, "That quantity is no longer available.")
            if db.execute("SELECT COUNT(*) FROM requests WHERE status = 'pending'").fetchone()[0] >= 50:
                return self.error(429, "The pickup request queue is full. Try again later.")
            code = secrets.token_hex(5).upper()
            db.execute("INSERT INTO requests (code, size, count, created) VALUES (?, ?, ?, ?)",
                       (code, size, count, now))
        self.reply(201, {"code": code})

    def review_request(self, body):
        code, approve = body.get("code"), body.get("approve")
        if not isinstance(code, str) or type(approve) is not bool:
            return self.error(400, "Invalid pickup request.")
        with connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM requests WHERE code = ? AND created >= ? "
                             "AND status = 'pending'",
                             (code, int(time.time()) - 86400)).fetchone()
            if row is None:
                return self.error(404, "That request has already been handled or expired.")
            if approve:
                changed = db.execute("UPDATE stock SET count = count - ? WHERE size = ? AND count >= ?",
                                     (row["count"], row["size"], row["count"]))
                if not changed.rowcount:
                    return self.error(409, "There aren’t enough trays to approve this request.")
                db.execute("UPDATE meta SET version = version + 1 WHERE id = 1")
                record_pickup(db, row, int(time.time()))
            db.execute("UPDATE requests SET status = ? WHERE code = ?",
                       ("approved" if approve else "dismissed", code))
        self.reply(200, {})


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://localhost:3000")
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--set-password", action="store_true")
    args = parser.parse_args()
    initialize()
    if args.set_password:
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
        App((host, args.port), origin).serve_forever()
