const SIZES = ['Small', 'Medium', 'Large', 'Extra Large'];
const PRICES = { Small: 9000, Medium: 10000, Large: 11000, 'Extra Large': 12000 };
const MAX_STOCK = 9999;
const encoder = new TextEncoder();
const json = (value, status = 200, extra = {}) => new Response(JSON.stringify(value), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  },
});
const now = () => Math.floor(Date.now() / 1000);

async function hmac(secret, value) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function secureEqual(left, right) {
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(left)),
    crypto.subtle.digest('SHA-256', encoder.encode(right)),
  ]);
  const aa = new Uint8Array(a);
  const bb = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}

function readCookie(request, name) {
  const pair = (request.headers.get('Cookie') || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  if (!pair) return '';
  try { return decodeURIComponent(pair.slice(name.length + 1)); } catch { return ''; }
}

function sessionCookie(value = '', age = 0) {
  return `__Host-egg-admin=${encodeURIComponent(value)}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;
}

async function isAdmin(request, env) {
  if (!env.SESSION_SECRET) return false;
  const token = readCookie(request, '__Host-egg-admin');
  const [expiry, signature, ...extra] = token.split('.');
  if (extra.length || !/^\d+$/.test(expiry || '') || Number(expiry) < now()) return false;
  return signature === await hmac(env.SESSION_SECRET, expiry);
}

async function readBody(request) {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return null;
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > 4096) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 4096) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  if (!size) return null;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const text = new TextDecoder().decode(bytes);
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch { return null; }
}

async function snapshot(db) {
  const [rows, metadata] = await db.batch([
    db.prepare('SELECT size, count FROM stock'),
    db.prepare('SELECT version, prices FROM meta WHERE id = 1'),
  ]);
  const meta = metadata.results[0];
  return {
    stock: Object.fromEntries(rows.results.map(row => [row.size, row.count])),
    prices: meta?.prices ? JSON.parse(meta.prices) : PRICES,
    version: meta?.version ?? 0,
  };
}

function manilaMidnightUnix() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return Math.floor(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)) / 1000) - 8 * 60 * 60;
}

async function totals(db, since = null) {
  const query = since === null
    ? db.prepare('SELECT currency, SUM(total) AS amount FROM sales GROUP BY currency')
    : db.prepare('SELECT currency, SUM(total) AS amount FROM sales WHERE created >= ? GROUP BY currency').bind(since);
  const rows = await query.all();
  return Object.fromEntries(rows.results.map(row => [row.currency, row.amount || 0]));
}

async function adminSnapshot(db) {
  const [inventory, allTotals, todayTotals] = await Promise.all([
    snapshot(db), totals(db), totals(db, manilaMidnightUnix()),
  ]);
  return {
    ...inventory,
    totals: { PHP: 0, ...allTotals },
    todayTotals: { PHP: 0, ...todayTotals },
  };
}

async function salesReport(db) {
  const rows = await db.prepare('SELECT * FROM sales ORDER BY created DESC, rowid DESC').all();
  const sales = rows.results.map(row => ({
    ...row,
    items: JSON.parse(row.items),
    prices: JSON.parse(row.prices),
    date: new Intl.DateTimeFormat('en-PH', {
      timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'medium',
    }).format(new Date(row.created * 1000)),
  }));
  const currencyTotals = {};
  for (const sale of sales) currencyTotals[sale.currency] = (currencyTotals[sale.currency] || 0) + sale.total;
  return { sales, totals: currencyTotals };
}

function pdfResponse(lines) {
  const pages = [];
  for (let i = 0; i < lines.length; i += 45) {
    const commands = lines.slice(i, i + 45).map((line, index) => {
      const escaped = String(line).replace(/[^\x20-\x7E]/g, '?').replace(/[()\\]/g, '\\$&');
      return `BT /F1 10 Tf 40 ${790 - index * 16} Td (${escaped}) Tj ET`;
    }).join('\n');
    pages.push(commands);
  }
  const pageObjectIds = pages.map((_, i) => 4 + i * 2);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageObjectIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let i = 0; i < pages.length; i++) {
    const pageId = pageObjectIds[i];
    const contentId = pageId + 1;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`);
    objects.push(`<< /Length ${encoder.encode(pages[i]).length} >>\nstream\n${pages[i]}\nendstream`);
  }
  let content = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(encoder.encode(content).length);
    content += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = encoder.encode(content).length;
  content += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) content += `${String(offset).padStart(10, '0')} 00000 n \n`;
  content += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Response(content, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="good-egg-sales.pdf"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function isLimited(db, action, ip, maxAttempts, windowSeconds) {
  await db.prepare('DELETE FROM attempts WHERE created < ?').bind(now() - 86400).run();
  const row = await db.prepare('SELECT COUNT(*) AS count FROM attempts WHERE action = ? AND ip = ? AND created > ?')
    .bind(action, ip, now() - windowSeconds).first();
  if ((row?.count || 0) >= maxAttempts) return true;
  await db.prepare('INSERT INTO attempts(action, ip, created) VALUES(?, ?, ?)').bind(action, ip, now()).run();
  return false;
}

function validInventory(items) {
  return items && typeof items === 'object' && !Array.isArray(items) && Object.keys(items).length > 0 &&
    Object.entries(items).every(([size, count]) => SIZES.includes(size) && Number.isInteger(count) && count >= 1 && count <= MAX_STOCK);
}

function availabilityCondition(items) {
  const parts = Object.entries(items).map(([size]) => `(size = '${size}' AND count >= ?)`);
  return {
    sql: `SELECT COUNT(*) FROM stock WHERE ${parts.join(' OR ')}`,
    values: Object.values(items),
  };
}

async function handle(request, env) {
  if (!env.DB) return json({ error: 'Database binding DB is not configured.' }, 503);
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (method === 'GET' && path === '/api/stock') return json(await snapshot(env.DB));
  if (method === 'GET' && path === '/api/admin/sales.pdf') {
    if (!await isAdmin(request, env)) return json({ error: 'Sign in to view sales.' }, 401);
    const report = await salesReport(env.DB);
    const lines = [
      'Good Egg | Sales report | Manila time',
      `${report.sales.length} completed sales`,
      ...report.sales.map(sale => `${sale.date} | ${sale.currency} ${(sale.total / 100).toFixed(2)} | ${Object.entries(sale.items).map(([size, count]) => `${size} x ${count}`).join(', ')}`),
      `Totals: ${Object.entries(report.totals).map(([currency, amount]) => `${currency} ${(amount / 100).toFixed(2)}`).join('  ')}`,
    ];
    return pdfResponse(lines);
  }
  if (method === 'GET' && path === '/api/admin/sales') {
    if (!await isAdmin(request, env)) return json({ error: 'Sign in to view sales.' }, 401);
    return json(await salesReport(env.DB));
  }
  if (method === 'GET' && path === '/api/admin') {
    if (!await isAdmin(request, env)) return json({ error: 'Sign in to manage stock.' }, 401);
    const [record, requests] = await Promise.all([
      adminSnapshot(env.DB),
      env.DB.prepare("SELECT code, size, count, status FROM requests WHERE created >= ? ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created DESC LIMIT 100")
        .bind(now() - 86400).all(),
    ]);
    return json({ ...record, requests: requests.results });
  }
  if (method !== 'POST') return json({ error: 'Page not found.' }, 404);
  if (request.headers.get('Origin') !== url.origin || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    return json({ error: 'Request origin rejected.' }, 403);
  }
  const body = await readBody(request);
  if (!body) return json({ error: 'Invalid request.' }, 400);

  if (path === '/api/login') {
    if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) return json({ error: 'Admin access has not been configured.' }, 503);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (await isLimited(env.DB, 'login', ip, 12, 300)) return json({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
    if (typeof body.password !== 'string' || body.password.length > 256 || !await secureEqual(body.password, env.ADMIN_PASSWORD)) {
      return json({ error: 'Incorrect admin password.' }, 401);
    }
    const expiry = now() + 1800;
    const signature = await hmac(env.SESSION_SECRET, String(expiry));
    return json({}, 200, { 'Set-Cookie': sessionCookie(`${expiry}.${signature}`, 1800) });
  }

  if (path === '/api/request') {
    const { size, count } = body;
    if (!SIZES.includes(size) || !Number.isInteger(count) || count < 1 || count > MAX_STOCK) {
      return json({ error: 'Choose a size and a valid tray count.' }, 400);
    }
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (await isLimited(env.DB, 'pickup', ip, 20, 300)) return json({ error: 'Too many pickup requests. Please try again later.' }, 429);
    const current = await snapshot(env.DB);
    if (count > current.stock[size]) return json({ error: 'That quantity is no longer available.' }, 409);
    const pending = await env.DB.prepare("SELECT COUNT(*) AS count FROM requests WHERE status = 'pending' AND created >= ?").bind(now() - 86400).first();
    if ((pending?.count || 0) >= 50) return json({ error: 'The pickup request queue is full. Try again later.' }, 429);
    const bytes = crypto.getRandomValues(new Uint8Array(5));
    const code = Array.from(bytes, byte => byte.toString(16).padStart(2, '0').toUpperCase()).join('');
    await env.DB.prepare("INSERT INTO requests(code, size, count, created, status) VALUES(?, ?, ?, ?, 'pending')")
      .bind(code, size, count, now()).run();
    return json({ code }, 201);
  }

  if (!['/api/logout', '/api/admin/stock', '/api/admin/review', '/api/admin/sale'].includes(path)) {
    return json({ error: 'Page not found.' }, 404);
  }
  if (!await isAdmin(request, env)) return json({ error: 'Sign in to manage stock.' }, 401);
  if (path === '/api/logout') return json({}, 200, { 'Set-Cookie': sessionCookie() });

  if (path === '/api/admin/stock') {
    const { stock, version, prices } = body;
    if (!prices || Object.keys(prices).length !== 4 || SIZES.some(size =>
      !Number.isInteger(prices[size]) || prices[size] < 1 || prices[size] > 9999999)) {
      return json({ error: 'Check the price per tray.' }, 400);
    }
    if (!stock || Object.keys(stock).sort().join('|') !== [...SIZES].sort().join('|') || !Number.isInteger(version) ||
      Object.values(stock).some(count => !Number.isInteger(count) || count < 0 || count > MAX_STOCK)) {
      return json({ error: 'Enter a valid tray count for each size.' }, 400);
    }
    const cases = SIZES.map(size => `WHEN '${size}' THEN ?`).join(' ');
    const values = SIZES.map(size => stock[size]);
    const update = env.DB.prepare(`UPDATE stock SET count = CASE size ${cases} END WHERE size IN (${SIZES.map(() => '?').join(',')}) AND (SELECT version FROM meta WHERE id = 1) = ?`)
      .bind(...values, ...SIZES, version);
    const bump = env.DB.prepare('UPDATE meta SET version = version + 1, prices = ? WHERE id = 1 AND version = ?').bind(JSON.stringify(prices), version);
    const result = await env.DB.batch([update, bump]);
    if (result[1].meta.changes === 0) return json({ error: 'Stock changed. Reopen the editor and try again.' }, 409);
    return json(await snapshot(env.DB));
  }

  if (path === '/api/admin/sale') {
    const { items, cash, receipt } = body;
    if (typeof receipt !== 'string' || !/^[0-9a-f]{32}$/.test(receipt) || !validInventory(items)) {
      return json({ error: 'Check the items in this sale.' }, 400);
    }
    const {prices, version} = await snapshot(env.DB);
    if (SIZES.some(size => body.prices?.[size] !== prices[size])) {
      return json({ error: 'Prices changed. Review the new total.' }, 409);
    }
    const total = Object.entries(items).reduce((sum, [size, count]) => sum + prices[size] * count, 0);
    if (!Number.isInteger(cash) || cash < total || cash > 999999999) return json({ error: 'Check the cash amount.' }, 400);
    const previous = await env.DB.prepare('SELECT * FROM sales WHERE receipt = ?').bind(receipt).first();
    if (previous) {
      if (JSON.stringify(JSON.parse(previous.items)) !== JSON.stringify(items) || previous.cash !== cash) return json({ error: 'This receipt was already used.' }, 409);
      return json({ ...await adminSnapshot(env.DB), total: previous.total, receipt });
    }
    const availability = availabilityCondition(items);
    // A concurrent retry must hit the unique receipt constraint even if stock ran out.
    const createSale = env.DB.prepare(`INSERT INTO sales(receipt, items, total, cash, created, currency, prices, pickup)
      SELECT ?, ?, ?, ?, ?, 'PHP', ?, NULL
      WHERE (SELECT version FROM meta WHERE id=1) = ? AND (${availability.sql}) = ? OR EXISTS (SELECT 1 FROM sales WHERE receipt = ?)`)
      .bind(receipt, JSON.stringify(items), total, cash, now(), JSON.stringify(prices), version, ...availability.values, Object.keys(items).length, receipt);
    const cases = Object.entries(items).map(([size]) => `WHEN '${size}' THEN ?`).join(' ');
    const quantities = Object.values(items);
    const decrement = env.DB.prepare(`UPDATE stock SET count = count - CASE size ${cases} END WHERE size IN (${Object.keys(items).map(() => '?').join(',')}) AND EXISTS (SELECT 1 FROM sales WHERE receipt = ?)`)
      .bind(...quantities, ...Object.keys(items), receipt);
    const bump = env.DB.prepare('UPDATE meta SET version = version + 1 WHERE id = 1 AND EXISTS (SELECT 1 FROM sales WHERE receipt = ?)').bind(receipt);
    let result;
    try { result = await env.DB.batch([createSale, decrement, bump]); }
    catch {
      const duplicate = await env.DB.prepare('SELECT * FROM sales WHERE receipt = ?').bind(receipt).first();
      if (duplicate && duplicate.cash === cash && JSON.stringify(JSON.parse(duplicate.items)) === JSON.stringify(items)) {
        return json({ ...await adminSnapshot(env.DB), total: duplicate.total, receipt });
      }
      return json({ error: 'Stock changed. Check the quantities in your cart.' }, 409);
    }
    if (result[0].meta.changes === 0) return json({ error: 'Stock changed. Check the quantities in your cart.' }, 409);
    return json({ ...await adminSnapshot(env.DB), total, receipt });
  }

  if (path === '/api/admin/review') {
    const { code, approve } = body;
    if (typeof code !== 'string' || typeof approve !== 'boolean') return json({ error: 'Invalid pickup request.' }, 400);
    const requestRow = await env.DB.prepare("SELECT * FROM requests WHERE code = ? AND created >= ? AND status = 'pending'")
      .bind(code, now() - 86400).first();
    if (!requestRow) return json({ error: 'That request has already been handled or expired.' }, 404);
    if (!approve) {
      const dismissed = await env.DB.prepare("UPDATE requests SET status = 'dismissed' WHERE code = ? AND status = 'pending'").bind(code).run();
      if (dismissed.meta.changes === 0) return json({ error: 'That request has already been handled or expired.' }, 404);
      return json({});
    }
    const receipt = crypto.randomUUID().replaceAll('-', '');
    const {prices, version} = await snapshot(env.DB);
    const requestAsItems = { [requestRow.size]: requestRow.count };
    const availability = availabilityCondition(requestAsItems);
    const createSale = env.DB.prepare(`INSERT INTO sales(receipt, items, total, cash, created, currency, prices, pickup)
      SELECT ?, ?, ?, NULL, ?, 'PHP', ?, code FROM requests
      WHERE code = ? AND status = 'pending' AND created >= ? AND (SELECT version FROM meta WHERE id=1) = ? AND (${availability.sql}) = 1`)
      .bind(receipt, JSON.stringify(requestAsItems), prices[requestRow.size] * requestRow.count, now(),
        JSON.stringify({ [requestRow.size]: prices[requestRow.size] }), code, now() - 86400, version, ...availability.values);
    const decrement = env.DB.prepare('UPDATE stock SET count = count - ? WHERE size = ? AND (SELECT COUNT(*) FROM sales WHERE receipt = ?) = 1')
      .bind(requestRow.count, requestRow.size, receipt);
    const mark = env.DB.prepare("UPDATE requests SET status = 'approved' WHERE code = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM sales WHERE receipt = ?)")
      .bind(code, receipt);
    const bump = env.DB.prepare('UPDATE meta SET version = version + 1 WHERE id = 1 AND EXISTS (SELECT 1 FROM sales WHERE receipt = ?)').bind(receipt);
    let result;
    try { result = await env.DB.batch([createSale, decrement, mark, bump]); }
    catch { return json({ error: 'There aren’t enough trays to approve this request.' }, 409); }
    if (result[0].meta.changes === 0) return json({ error: 'There aren’t enough trays to approve this request.' }, 409);
    return json({});
  }

  return json({ error: 'Page not found.' }, 404);
}

export async function onRequest(context) {
  try { return await handle(context.request, context.env); }
  catch { return json({ error: 'The request could not be completed.' }, 500); }
}
