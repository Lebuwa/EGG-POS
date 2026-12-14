const $ = selector => document.querySelector(selector);
const sizes = ['Small', 'Medium', 'Large', 'Extra Large'];
const availabilityDialog = $('#availabilityDialog');
const loginDialog = $('#adminLogin');
const adminDialog = $('#manage');
const reserveDialog = $('#reserveModal');
const reserveSize = $('#reserveSize');
const maxStock = 9999;

let stock = null;
let draft = null;
let draftVersion = null;
let draftOriginal = null;
let quantity = 1;
let toastTimer;
let adminBusy = false;

async function api(path, body) {
  const response = await fetch('/api/' + path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.error || 'The request couldn’t be completed.'), {
      status: response.status,
    });
  }
  return result;
}

function trays(count) {
  return count === 1 ? '1 tray' : count + ' trays';
}

function total(inventory) {
  return sizes.reduce((sum, size) => sum + inventory[size], 0);
}

function showMessage(selector, error) {
  $(selector).textContent = error instanceof TypeError
    ? 'Couldn’t reach the server. Please try again.'
    : error.message;
}

function notify(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

function closeDialog(dialog) {
  if (!dialog.open || dialog.classList.contains('closing')) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    dialog.close();
    return;
  }
  dialog.classList.add('closing');
  setTimeout(() => {
    dialog.close();
    dialog.classList.remove('closing');
  }, 160);
}

for (const dialog of [availabilityDialog, loginDialog, adminDialog, reserveDialog]) {
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    closeDialog(dialog);
  });
  let backdropPressed = false;
  dialog.addEventListener('pointerdown', event => { backdropPressed = event.target === dialog; });
  dialog.addEventListener('click', event => {
    if (backdropPressed && event.target === dialog) closeDialog(dialog);
  });
}
$('#closeAvailability').onclick = () => closeDialog(availabilityDialog);
$('#closePanel').onclick = () => closeDialog(adminDialog);
$('#closeReserve').onclick = () => closeDialog(reserveDialog);
$('[data-close]').onclick = () => closeDialog(loginDialog);

function renderStock(counts) {
  stock = counts;
  const allTrays = total(stock);
  const status = $('#status');
  $('#trayCount').textContent = allTrays;
  $('#trayLabel').textContent = allTrays === 1 ? 'tray available' : 'trays available';
  status.innerHTML = allTrays ? '<span class="dot"></span> In stock' : 'Sold out';
  status.classList.toggle('sold-out', !allTrays);
  $('#reserveButton').disabled = allTrays === 0;
  $('#reserveButton').textContent = allTrays ? 'Request pickup →' : 'Sold out for today';

  $('#sizeList').innerHTML = sizes.map(size => {
    const count = stock[size];
    return '<li class="size-row"><strong>' + size + '</strong>' +
      '<span class="size-count' + (count ? '' : ' sold-out') + '">' +
      (count ? trays(count) : '0 trays · Sold out') + '</span></li>';
  }).join('');

  const previousSize = reserveSize.value;
  reserveSize.replaceChildren(...sizes.map(size => {
    const count = stock[size];
    const option = new Option(size + ' · ' + (count ? trays(count) + ' available' : 'Sold out'), size);
    option.disabled = count === 0;
    return option;
  }));
  reserveSize.value = stock[previousSize] ? previousSize : (sizes.find(size => stock[size] > 0) ?? '');
  renderQuantity();
}

async function refreshStock() {
  try {
    const record = await api('stock');
    renderStock(record.stock);
  } catch {
    $('#status').textContent = 'Stock unavailable';
    if (!stock) $('#sizeList').textContent = 'Couldn’t load availability. Please try again.';
  }
}

function renderQuantity() {
  const available = stock?.[reserveSize.value] ?? 0;
  quantity = available ? Math.max(1, Math.min(quantity, available)) : 0;
  $('#qty').textContent = quantity;
  $('#qtyMinus').disabled = quantity <= 1;
  $('#qtyPlus').disabled = quantity >= available;
  $('#confirmReserve').disabled = quantity === 0;
}

$('#availabilityButton').onclick = () => {
  availabilityDialog.showModal();
  refreshStock();
};

$('#reserveButton').onclick = () => {
  quantity = 1;
  $('#pickupMessage').textContent = '';
  $('#pickupConfirmation').hidden = true;
  $('#confirmReserve').hidden = false;
  renderQuantity();
  reserveDialog.showModal();
  reserveSize.focus();
};
reserveSize.onchange = () => {
  quantity = 1;
  renderQuantity();
};
$('#qtyPlus').onclick = () => { quantity += 1; renderQuantity(); };
$('#qtyMinus').onclick = () => { quantity -= 1; renderQuantity(); };
$('#confirmReserve').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  $('#pickupMessage').textContent = '';
  try {
    const receipt = await api('request', { size: reserveSize.value, count: quantity });
    const confirmation = $('#pickupConfirmation');
    confirmation.textContent = 'Request ' + receipt.code + ' sent. Save this code and check with the seller before pickup.';
    confirmation.hidden = false;
    button.hidden = true;
  } catch (error) {
    showMessage('#pickupMessage', error);
    if (error.status === 409) await refreshStock();
  } finally {
    renderQuantity();
  }
};

function renderAdmin(record) {
  $('#adminSalesTotal').textContent = displayTotals(record.todayTotals);
  renderStock(record.stock);
  savedPrices = record.prices;
  $('#priceFields').innerHTML = sizes.map((size,i) =>
    '<label>' + size + '<span>₱ <input id="price' + i + '" inputmode="decimal" maxlength="8" value="' +
    (savedPrices[size]/100).toFixed(2) + '"></span></label>').join('');
  draftOriginal = record.stock;
  draftVersion = record.version;
  draft = { ...draftOriginal };
  $('#stockEditors').innerHTML = sizes.map(size =>
    '<div class="stock-editor"><div><div>' + size + '</div><b data-count="' + size +
    '"></b></div><div class="stepper">' +
    '<button data-size="' + size + '" data-change="-1" aria-label="Remove one ' + size + ' tray">−</button>' +
    '<button data-size="' + size + '" data-change="1" aria-label="Add one ' + size + ' tray">+</button>' +
    '</div></div>'
  ).join('');
  const list = $('#pickupRequests');
  list.replaceChildren();
  if (!record.requests.length) {
    const empty = document.createElement('li');
    empty.textContent = 'No pending requests.';
    list.append(empty);
  }
  for (const request of record.requests) {
    const row = document.createElement('li');
    row.textContent = request.code + ' · ' + trays(request.count) + ' · ' + request.size;
    if (request.status !== 'pending') {
      row.append(' · ' + request.status);
      list.append(row);
      continue;
    }
    const actions = document.createElement('div');
    actions.className = 'review-actions';
    for (const [label, approve] of [['Approve & record sale', true], ['Dismiss', false]]) {
      const button = document.createElement('button');
      button.className = 'secondary-button';
      button.textContent = label;
      button.onclick = () => reviewRequest(request.code, approve);
      actions.append(button);
    }
    row.append(actions);
    list.append(row);
  }
  renderDraft();
}

let savedPrices;
function readPrices() {
  return Object.fromEntries(sizes.map((size,i) => {
    const value = $('#price'+i).value.trim();
    const cents = /^\d{1,5}(\.\d{1,2})?$/.test(value) ? Math.round(Number(value)*100) : 0;
    return [size,cents];
  }));
}
function dirty() {
  const next = readPrices();
  return sizes.some(size => draft[size] !== draftOriginal[size] || next[size] !== savedPrices[size]);
}
$('#priceFields').oninput = renderDraft;

function renderDraft() {
  for (const size of sizes) {
    $('[data-count="' + size + '"]').textContent = trays(draft[size]);
    $('[data-size="' + size + '"][data-change="-1"]').disabled = draft[size] === 0;
    $('[data-size="' + size + '"][data-change="1"]').disabled = draft[size] === maxStock;
  }
  $('#draftTotal').textContent = trays(total(draft)) + ' total';
  $('#saveStock').disabled = adminBusy || !dirty();
}

function openLogin() {
  $('#loginMessage').textContent = '';
  loginDialog.showModal();
}

function openAdmin(record) {
  $('#adminMessage').textContent = '';
  renderAdmin(record);
  adminDialog.showModal();
}

$('#manageButton').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const record = await api('admin');
    openAdmin(record);
  } catch (error) {
    if (error.status === 401) openLogin();
    else notify('Couldn’t open admin access. Please try again.');
  } finally {
    button.disabled = false;
  }
};

$('#loginForm').onsubmit = async event => {
  event.preventDefault();
  const button = $('#signIn');
  const password = $('#adminPassword');
  button.disabled = true;
  $('#loginMessage').textContent = '';
  try {
    await api('login', { password: password.value });
    const record = await api('admin');
    if (loginDialog.open) {
      loginDialog.close();
      openAdmin(record);
    }
  } catch (error) {
    showMessage('#loginMessage', error);
  } finally {
    password.value = '';
    button.disabled = false;
  }
};

$('#stockEditors').onclick = event => {
  const button = event.target.closest('button[data-size]');
  if (!button || adminBusy) return;
  const { size, change } = button.dataset;
  draft[size] = Math.min(maxStock, Math.max(0, draft[size] + Number(change)));
  renderDraft();
};

async function adminAction(action) {
  if (adminBusy) return;
  adminBusy = true;
  $('#adminMessage').textContent = '';
  const busyButtons = adminDialog.querySelectorAll('button:not(#closePanel):not(:disabled)');
  $('#priceFields').disabled = true;
  busyButtons.forEach(button => { button.disabled = true; });
  try {
    await action();
  } catch (error) {
    if (error.status === 401) {
      adminDialog.close();
      openLogin();
      $('#loginMessage').textContent = 'Your session expired. Sign in again.';
    } else showMessage('#adminMessage', error);
  } finally {
    $('#priceFields').disabled = false;
    adminBusy = false;
    busyButtons.forEach(button => { button.disabled = false; });
    if (draft) renderDraft();
  }
}

$('#saveStock').onclick = () => adminAction(async () => {
  try {
    const prices = readPrices();
    if (sizes.some(size => !prices[size])) throw new Error('Enter ₱0.01 to ₱99,999.99 per tray, with up to two decimal places.');
    const record = await api('admin/stock', { stock: draft, prices, version: draftVersion });
    savedPrices = record.prices;
    draftOriginal = record.stock;
    draftVersion = record.version;
    renderStock(record.stock);
    $('#adminMessage').textContent = 'Stock and prices saved.';
  } catch (error) {
    if (error.status === 409) renderAdmin(await api('admin'));
    throw error;
  }
});

function reviewRequest(code, approve) {
  return adminAction(async () => {
    if (dirty()) {
      throw new Error('Save your stock and price changes before reviewing a request.');
    }
    await api('admin/review', { code, approve });
    renderAdmin(await api('admin'));
    $('#adminMessage').textContent = approve ? 'Pickup request approved.' : 'Pickup request dismissed.';
  });
}

adminDialog.addEventListener('close', () => {
  if (adminDialog.open) return;
  $('#pickupRequests').replaceChildren();
  $('#stockEditors').replaceChildren();
  $('#priceFields').replaceChildren();
  $('#draftTotal').textContent = '';
  $('#adminMessage').textContent = '';
  draft = null;
  draftOriginal = null;
});

$('#signOut').onclick = () => adminAction(async () => {
  await api('logout', {});
  adminDialog.close();
  $('#manageButton').focus();
  notify('Signed out.');
});

refreshStock();
window.addEventListener('focus', refreshStock);

const pos = $('#pos');
const scan = $('#scan');
const tender = $('#tender');
const money = (cents, currency = 'PHP') =>
  (cents / 100).toLocaleString('en-PH', {style: 'currency', currency});
const codes = ['1001', '1002', '1003', '1004'];
let available, prices, basket, receipt, pending;

function displayTotals(totals) {
  return Object.entries({ PHP: 0, ...totals })
    .map(([currency, amount]) => money(amount, currency)).join(' · ');
}

function updateCheckout(record) {
  available = record.stock;
  prices = record.prices;
  $('#runningTotal').textContent = displayTotals(record.todayTotals);
  renderStock(available);
}

pos.addEventListener('close', () => {
  $('#runningTotal').textContent = $('#feedback').textContent = '';
  $('#products').replaceChildren();
  $('#cart').replaceChildren();
  scan.value = tender.value = '';
  $('#change').textContent = $('#amount').textContent = '';
  basket = {};
});

function newReceipt() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

async function startCheckout() {
  if (pending || !adminDialog.open || !draft) return;
  if (dirty()) {
    $('#adminMessage').textContent = 'Save your stock and price changes first.';
    return;
  }
  await adminAction(async () => {
    const record = await api('admin');
    if (!adminDialog.open) return;
    updateCheckout(record);
    basket = {};
    receipt = newReceipt();
    drawCart();
    adminDialog.close();
    pos.showModal();
    if (matchMedia('(pointer:fine)').matches) scan.focus();
  });
}

function adjust(size, delta) {
  if (pending) return;
  const next = (basket[size] || 0) + delta;
  if (delta > 0 && next > available[size]) {
    $('#feedback').textContent = 'No more ' + size.toLowerCase() + ' trays available.';
    return;
  }
  if (next > 0) basket[size] = next;
  else delete basket[size];
  $('#feedback').textContent = '';
  drawCart();
  if (matchMedia('(pointer:fine)').matches) scan.focus({preventScroll:true});
}

function drawCart() {
  $('#products').replaceChildren();
  $('#cart').replaceChildren();
  sizes.forEach((size, i) => {
    const count = basket[size] || 0;
    const left = available[size] - count;
    const tile = document.createElement('button');
    tile.innerHTML = '<strong>' + size + '</strong><b>' + money(prices[size]) +
      '</b><small>' + codes[i] + ' · ' + Math.max(0,left) + ' left</small>';
    if (left <= 2) tile.classList.add('low');
    tile.disabled = left <= 0;
    tile.onclick = () => adjust(size, 1);
    $('#products').append(tile);
    if (!count) return;
    const row = document.createElement('div');
    row.className = 'line';
    row.innerHTML = '<span>' + size + '<br>' + money(prices[size] * count) + '</span>';
    for (const step of [-1,1]) {
      const key = document.createElement('button');
      key.className = 'secondary-button';
      key.textContent = step < 0 ? '−' : '+';
      key.setAttribute('aria-label', (step < 0 ? 'Remove ' : 'Add ') + size);
      key.disabled = step > 0 && left <= 0;
      key.onclick = () => adjust(size, step);
      row.append(key);
      if (step < 0) row.append(String(count));
    }
    $('#cart').append(row);
  });
  if (!Object.keys(basket).length) $('#cart').textContent = 'Scan a tray or select a size.';
  calculate();
}

function calculate() {
  const total = Object.entries(basket).reduce((sum,[size,count]) => sum + prices[size]*count,0);
  const cash = /^\d{1,7}(\.\d{1,2})?$/.test(tender.value.trim())
    ? Math.round(Number(tender.value)*100) : -1;
  $('#saleCount').textContent = trays(Object.values(basket).reduce((n,q)=>n+q,0));
  $('#quickCash').querySelectorAll('button').forEach(button => {
    button.disabled = !!pending || !total || (button.value !== 'exact' && Number(button.value)*100 < total);
  });
  $('#amount').textContent = money(total);
  $('#change').textContent = total && cash >= 0 ? (cash < total ? 'Short ' + money(total-cash) : money(cash-total)) : '—';
  $('#finish').disabled = !!pending || !total || cash < total ||
    sizes.some(size => basket[size] > available[size]);
  return {cash,total};
}

$('#checkout').onclick = startCheckout;
$('#exitPos').onclick = () => { if (!pending) closeDialog(pos); };
pos.oncancel = event => {
  event.preventDefault();
  if (!pending) closeDialog(pos);
};
$('#scanForm').onsubmit = event => {
  event.preventDefault();
  const size = sizes[codes.indexOf(scan.value.trim())];
  scan.value = '';
  if (size) adjust(size,1);
  else $('#feedback').textContent = 'Unknown barcode. Use a code shown on a product.';
  scan.focus();
};
$('#quickCash').onclick = event => {
  if (pending || !event.target.matches('button')) return;
  const value = event.target.value;
  tender.value = value === 'exact' ? (calculate().total/100).toFixed(2) : value;
  calculate();
};
tender.oninput = calculate;
$('#finish').onclick = async () => {
  const {cash,total} = calculate();
  if ($('#finish').disabled) return;
  pending = true;
  calculate();
  $('#posHistory').disabled = true;
  tender.disabled = scan.disabled = $('#finish').disabled = true;
  try {
    const result = await api('admin/sale', {items: basket, cash, receipt, prices});
    updateCheckout(result);
    $('#feedback').textContent = 'Sale #' + result.receipt.slice(0,8) +
      ' · ' + money(result.total) + ' paid · Change ' + money(cash - result.total);
    basket = {};
    receipt = newReceipt();
    tender.value = '';
  } catch (error) {
    if (error.status === 401) {
      pos.close();
      openLogin();
      $('#loginMessage').textContent = 'Session expired. Sign in again.';
      return;
    }
    showMessage('#feedback',error);
    if (error.status === 409) {
      try {
        updateCheckout(await api('admin'));
        tender.value = '';
      } catch { $('#feedback').textContent = 'Reopen checkout to refresh stock and prices.'; }
    }
  } finally {
    pending = false;
    $('#posHistory').disabled = false;
    tender.disabled = scan.disabled = false;
    if (pos.open) {
      drawCart();
      scan.focus({preventScroll:true});
    }
  }
};

const salesDialog = $('#salesHistory');
const reportButton = $('#downloadReport');
$('#closeHistory').onclick = () => closeDialog(salesDialog);
salesDialog.oncancel = event => {
  event.preventDefault();
  closeDialog(salesDialog);
};
let historySales = [];
let historyRequest = 0;
function clearSlip() {
  $('#printSlip').classList.remove('ready');
  $('#printSlip').replaceChildren();
}
window.addEventListener('afterprint', clearSlip);

function renderPeriod(range) {
  for (const button of $('#periods').children) {
    button.setAttribute('aria-pressed', String(button.dataset.range === range));
  }
  // Manila uses UTC+8 year-round. Shift before calculating calendar boundaries.
  const offset = 8 * 3600000;
  const start = new Date(Date.now() + offset);
  start.setUTCHours(0,0,0,0);
  if (range === 'week') start.setUTCDate(start.getUTCDate() - (start.getUTCDay()+6)%7);
  if (range === 'month') start.setUTCDate(1);
  const sales = historySales.filter(sale => range === 'all' || sale.created*1000 >= start.getTime()-offset);
  const quantities = Object.fromEntries(sizes.map(size => [size,0]));
  const amounts = {all:{}, counter:{}, pickup:{}};
  for (const sale of sales) {
    for (const size of sizes) quantities[size] += sale.items[size] || 0;
    for (const group of [amounts.all, sale.pickup ? amounts.pickup : amounts.counter]) {
      group[sale.currency] = (group[sale.currency] || 0) + sale.total;
    }
  }
  const count = total(quantities);
  $('#saleStats').textContent = sales.length + (sales.length === 1 ? ' sale' : ' sales') + ' · ' + trays(count);
  $('#salesTotal').textContent = displayTotals(amounts.all);
  $('#channels').replaceChildren(...['counter','pickup'].map(key => {
    const label = document.createElement('span');
    label.textContent = key === 'counter' ? 'Counter sales' : 'Approved pickups';
    const value = document.createElement('b');
    value.textContent = displayTotals(amounts[key]);
    label.append(value);
    return label;
  }));
  $('#mix').replaceChildren(...sizes.map(size => {
    const line = document.createElement('div');
    const bar = document.createElement('progress');
    bar.max = count || 1;
    bar.value = quantities[size];
    bar.setAttribute('aria-label', size + ' trays');
    const value = document.createElement('b');
    value.textContent = quantities[size];
    line.append(size,bar,value);
    return line;
  }));
  $('#reportMessage').textContent = sales.length ? '' : 'No sales for this period.';
  const rows = sales.map(sale => {
    const row = document.createElement('article');
    const format = value => money(value, sale.currency);
    const heading = document.createElement('strong');
    heading.textContent = '#' + sale.receipt.slice(0,8) + ' · ' + format(sale.total);
    const date = document.createElement('small');
    date.textContent = sale.date;
    row.append(heading, date);
    for (const [size, qty] of Object.entries(sale.items)) {
      const line = document.createElement('div');
      line.textContent = size + ' · ' + qty + ' × ' + format(sale.prices[size]) +
        ' = ' + format(qty * sale.prices[size]);
      row.append(line);
    }
    const payment = document.createElement('small');
    payment.textContent = sale.pickup ? 'Pickup ' + sale.pickup + ' · Payment unrecorded' : 'Cash ' + format(sale.cash) + ' · Change ' + format(sale.cash - sale.total);
    const print = document.createElement('button');
    print.className = 'secondary-button';
    print.textContent = sale.pickup ? 'Print pickup record' : 'Print receipt';
    print.onclick = () => {
      const title = document.createElement('h2');
      title.textContent = sale.pickup ? 'Good Egg · Pickup record' : 'Good Egg · Cash receipt';
      const slip = $('#printSlip');
      slip.replaceChildren(title, ...Array.from(row.children).slice(0,-1).map(node => node.cloneNode(true)));
      slip.classList.add('ready');
      window.print();
    };
    row.append(payment,print);
    return row;
  });
  $('#saleRows').replaceChildren(...rows);
}
$('#periods').onclick = event => {
  if (event.target.dataset.range && !$('#summary').hidden) renderPeriod(event.target.dataset.range);
};

salesDialog.onclose = () => {
  historyRequest++;
  historySales = [];
  clearSlip();
  $('#summary').hidden = true;
  $('#channels').replaceChildren();
  $('#mix').replaceChildren();
  $('#saleStats').textContent = '';
  $('#saleRows').replaceChildren();
  $('#salesTotal').textContent = '';
};

async function showHistory() {
  const requestId = ++historyRequest;
  reportButton.disabled = true;
  $('#reportMessage').textContent = 'Loading sales…';
  salesDialog.showModal();
  salesDialog.scrollTop = 0;
  try {
    const report = await api('admin/sales');
    if (!salesDialog.open || requestId !== historyRequest) return;
    historySales = report.sales;
    $('#summary').hidden = false;
    renderPeriod('day');
    reportButton.disabled = false;
  } catch (error) {
    showMessage('#reportMessage', error);
  }
}
document.querySelectorAll('.historyButton').forEach(button => { button.onclick = showHistory; });
reportButton.onclick = async () => {
  reportButton.disabled = true;
  try {
    const response = await fetch('/api/admin/sales.pdf');
    if (response.status === 401) throw new Error('Sign in again to download sales.');
    if (!response.ok || response.headers.get('Content-Type') !== 'application/pdf') {
      throw new Error('Couldn’t download the report. Try again.');
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await response.blob());
    link.download = 'good-egg-sales.pdf';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  } catch (error) {
    showMessage('#reportMessage', error);
  } finally {
    reportButton.disabled = false;
  }
};
