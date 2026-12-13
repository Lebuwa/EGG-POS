from collections import Counter
from datetime import datetime
from io import BytesIO
from zoneinfo import ZoneInfo
import json

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen.canvas import Canvas

MANILA = ZoneInfo("Asia/Manila")


def history(db):
    records = []
    totals = Counter()
    for row in db.execute("SELECT * FROM sales ORDER BY created DESC, rowid DESC"):
        sale = dict(row)
        sale["items"] = json.loads(row["items"])
        sale["prices"] = json.loads(row["prices"])
        sale["date"] = datetime.fromtimestamp(row["created"], MANILA).strftime("%d %b %Y, %H:%M:%S")
        totals[row["currency"]] += row["total"]
        records.append(sale)
    return {"sales": records, "totals": dict(totals)}


def pdf(report):
    stream = BytesIO()
    page = Canvas(stream, pagesize=A4)
    page.setTitle("Good Egg | Sales")
    green = "#335942"

    def start_page():
        page.setFillColor(green)
        page.setFont("Times-Bold", 24)
        page.drawString(36, 785, "Good Egg   /   Sales")
        page.setFont("Helvetica", 10)
        page.drawRightString(559, 786, "Manila time   |   Page %d" % page.getPageNumber())
        totals = "    ".join(f"{code} {amount/100:,.2f}" for code, amount in report["totals"].items())
        page.drawString(36, 758, f'{len(report["sales"])} completed sales     {totals}')
        page.setStrokeColor("#c9d5cb")
        page.line(36, 746, 559, 746)
        return 722

    y = start_page()
    for sale in report["sales"]:
        if y < 110 + len(sale["items"]) * 15:
            page.showPage()
            y = start_page()
        page.setFillColor(green)
        page.setFont("Helvetica-Bold", 11)
        page.drawString(36, y, f'#{sale["receipt"][:8]}     {sale["date"]}')
        page.drawRightString(559, y, f'{sale["currency"]} {sale["total"]/100:,.2f}')
        page.setFillColor("#323832")
        page.setFont("Helvetica", 10)
        y -= 18
        for size, qty in sale["items"].items():
            price = sale["prices"][size]
            page.drawString(44, y, f"{size}     {qty} x {price/100:,.2f}")
            page.drawRightString(559, y, f"{qty*price/100:,.2f}")
            y -= 15
        if sale["pickup"]:
            page.drawString(44, y, f'Pickup {sale["pickup"]}   |   Payment unrecorded')
        else:
            page.drawString(44, y, f'Cash received   {sale["cash"]/100:,.2f}       Change   {(sale["cash"]-sale["total"])/100:,.2f}')
        page.line(36, y-11, 559, y-11)
        y -= 32
    page.save()
    return stream.getvalue()
