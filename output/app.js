const $ = selector => document.querySelector(selector);
const sizes = ['Small', 'Medium', 'Large', 'Extra Large'];
const availabilityDialog = $('#availabilityDialog');
const loginDialog = $('#adminLogin');
const adminDialog = $('#manage');
const reserveDialog = $('#reserveModal');
const reserveSize = $('#reserveSize');
const maxStock = 9999;

let stock = null, publicPrices, dashboard;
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

function renderStock(counts, rates) {
  publicPrices = rates;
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
    return '<li class="size-row"><strong>' + size + '<small class="rate">' + money(publicPrices[size]) + ' / tray</small></strong>' +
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
    renderStock(record.stock, record.prices);
  } catch {
    $('#status').textContent = 'Stock unavailable';
    if (!stock) $('#sizeList').textContent = 'Couldn’t load availability. Please try again.';
  }
}

function renderQuantity() {
  const available = stock?.[reserveSize.value] ?? 0;
  quantity = available ? Math.max(1, Math.min(quantity, available)) : 0;
  $('#quote').textContent = quantity ? 'Estimated total · ' + money(quantity*publicPrices[reserveSize.value]) + ' · Price fixed when reserved' : '';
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
  $('#contactFields').hidden = false;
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
    const receipt = await api('request', { size: reserveSize.value, count: quantity,
      customer: $('#customer').value.trim(), phone: $('#phone').value.trim() });
    $('#customer').value = $('#phone').value = '';
    $('#contactFields').hidden = true;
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
  dashboard = record;
  const today = new Date((record.day+28800)*1000).toISOString().slice(0,10);
  $('#closeDate').max = $('#closeDate').value = today;
  resetClosing();
  $('#note').value = '';
  $('#reason').value = 'Correction';
  drawOperations(record);
  $('#adminSalesTotal').textContent = displayTotals(record.todayTotals);
  renderStock(record.stock, record.prices);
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
    const reserved = request.status === 'reserved';
    const unit = request.unit ?? record.prices[request.size];
    const due = unit * request.count;
    const info = document.createElement('small');
    info.textContent = (reserved ? 'Reserved' : 'Requested') + ' · ' + money(due) + ' · Until ' + stamp(request.expires);
    row.append(info);
    if (request.customer || request.phone) {
      const contact = document.createElement('div');
      contact.className = 'pickupContact';
      contact.textContent = request.customer || '';
      if (request.phone) {
        const call = document.createElement('a');
        call.href = 'tel:' + request.phone.replace(/[^+0-9]/g,'');
        call.textContent = request.phone;
        contact.append(call);
      }
      row.append(contact);
    }
    const actions = document.createElement('div');
    actions.className = 'review-actions';
    const cash = document.createElement('input');
    if (reserved) {
      cash.inputMode = 'decimal';
      cash.placeholder = 'Cash received (₱)';
      cash.setAttribute('aria-label', 'Cash received for ' + request.code);
      const change = document.createElement('small');
      cash.oninput = () => {
        const paid = cents(cash);
        change.textContent = paid >= due ? 'Change ' + money(paid-due) : 'Due ' + money(due);
      };
      row.append(cash, change);
    }
    for (const [label, action] of [[reserved ? 'Collect & mark paid' : 'Reserve', reserved ? 'collect' : 'reserve'], [reserved ? 'Release' : 'Dismiss', 'cancel']]) {
      const button = document.createElement('button');
      button.className = 'secondary-button';
      button.textContent = label;
      button.onclick = () => reviewRequest(request.code, action, unit, cents(cash), due);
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

function openLogin(setup = false) {
  $('#loginForm').reset();
  $('#setupFields').hidden = $('#confirmFields').hidden = !setup;
  for (const field of [$('#setupCode'), $('#setupConfirm')]) {
    field.disabled = !setup;
    field.required = setup;
  }
  $('#adminLoginHeading').textContent = setup ? 'Create admin password' : 'Admin sign in';
  $('#adminLogin .panel-intro').textContent = setup
    ? 'Enter the one-time code from your private chat or startup window. Choose a password with 16–256 characters.'
    : 'Sign in to update tray counts and review pickup requests.';
  $('label[for="adminPassword"]').textContent = setup ? 'New password' : 'Admin password';
  $('#adminPassword').autocomplete = setup ? 'new-password' : 'current-password';
  $('#adminPassword').minLength = setup ? 16 : 1;
  $('#signIn').textContent = setup ? 'Save password & sign in' : 'Sign in';
  $('#loginMessage').textContent = '';
  loginDialog.showModal();
  if (setup) $('#setupCode').focus();
}
loginDialog.addEventListener('close', () => $('#loginForm').reset());

function openAdmin(record) {
  $('#adminMessage').textContent = '';
  renderAdmin(record);
  viewTool('orders');
  adminDialog.showModal();
}

$('#manageButton').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const record = await api('admin');
    openAdmin(record);
  } catch (error) {
    if (error.status === 401) {
      const state = await api('setup').catch(() => ({enabled:false}));
      openLogin(state.enabled);
    }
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
    if (!$('#setupCode').disabled) {
      if (password.value !== $('#setupConfirm').value) {
        $('#loginMessage').textContent = 'Passwords do not match. Please confirm your new password.';
        $('#setupConfirm').focus();
        return;
      }
      await api('setup', {code: $('#setupCode').value.trim(), password:password.value, confirm:$('#setupConfirm').value});
    } else await api('login', { password: password.value });
    const record = await api('admin');
    if (loginDialog.open) {
      loginDialog.close();
      openAdmin(record);
    }
  } catch (error) {
    showMessage('#loginMessage', error);
  } finally {
    if ($('#setupCode').disabled) password.value = '';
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
    const record = await api('admin/stock', { stock: draft, prices, version: draftVersion, reason: $('#reason').value, note: $('#note').value });
    savedPrices = record.prices;
    draftOriginal = record.stock;
    draftVersion = record.version;
    renderStock(record.stock, record.prices);
    $('#note').value = '';
    $('#reason').value = 'Correction';
    $('#adminMessage').textContent = 'Stock and prices saved.';
    renderAdmin(await api('admin'));
  } catch (error) {
    if (error.status === 409) renderAdmin(await api('admin'));
    throw error;
  }
});

function reviewRequest(code, action, unit, cash, due) {
  return adminAction(async () => {
    if (dirty()) {
      throw new Error('Save your stock and price changes before reviewing a request.');
    }
    if (action === 'collect' && !(cash >= due)) throw new Error('Enter enough cash to cover the pickup.');
    await api('admin/review', { code, action, unit, cash });
    renderAdmin(await api('admin'));
    $('#adminMessage').textContent = action === 'collect' ? 'Paid ' + money(due) + ' · Change ' + money(cash-due) : action === 'reserve' ? 'Trays held for 24 hours.' : 'Pickup cancelled.';
  });
}

adminDialog.addEventListener('close', () => {
  if (adminDialog.open) return;
  $('#passwordChange').reset();
  dashboard = null;
  resetClosing();
  clearSlip();
  $('#opening').value = '0';
  $('#counted').value = '';
  for (const id of ['moves','counts','legacy','pickupRequests']) $('#'+id).replaceChildren();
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
  renderStock(available, prices);
}

pos.addEventListener('close', () => {
  $('#runningTotal').textContent = $('#feedback').textContent = '';
  $('#products').replaceChildren();
  $('#cart').replaceChildren();
  $('#lastSlip').hidden = true;
  $('#lastSlip').onclick = null;
  clearSlip();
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
  const size = sizes[sizes.findIndex((name,i) => codes[i] === scan.value.trim() || name.toLowerCase() === scan.value.trim().toLowerCase())];
  scan.value = '';
  if (size) {
    const before = basket[size] || 0;
    adjust(size,1);
    if (basket[size] > before) $('#feedback').textContent = size+' · '+trays(basket[size])+' in cart · '+(available[size]-basket[size])+' left';
  }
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
    prepareReceipt(result, {...basket}, cash);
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
    label.textContent = key === 'counter' ? 'Counter sales' : 'Paid pickups';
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
    payment.textContent = (sale.pickup ? 'Pickup ' + sale.pickup + ' · ' : '') + 'Cash ' + format(sale.cash) + ' · Change ' + format(sale.cash - sale.total);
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

function stamp(seconds) {
  return new Date(seconds*1000).toLocaleString('en-PH', {
    timeZone:'Asia/Manila', month:'short', day:'numeric', hour:'numeric', minute:'2-digit'
  });
}
function cents(input) {
  const raw = input.value.trim();
  return /^\d{1,7}(\.\d{1,2})?$/.test(raw) ? Math.round(Number(raw)*100) : null;
}
function viewTool(id) {
  if (id !== 'settings') $('#passwordChange').reset();
  for (const button of $('#tools').children) {
    const selected = button.dataset.view === id;
    button.setAttribute('aria-pressed', String(selected));
    $('#'+button.dataset.view).hidden = !selected;
  }
}
$('#tools').onclick = event => {
  if (!event.target.dataset.view) return;
  if (dirty()) {
    $('#adminMessage').textContent = 'Save stock changes before switching tabs.';
    return;
  }
  $('#adminMessage').textContent = '';
  viewTool(event.target.dataset.view);
  $('#tools').scrollIntoView({block:'nearest'});
};
$('#reload').onclick = () => adminAction(async () => renderAdmin(await api('admin')));
function entry(title, text) {
  const row = document.createElement('article');
  const heading = document.createElement('strong');
  heading.textContent = title;
  const detail = document.createElement('small');
  detail.textContent = text;
  row.append(heading,detail);
  return row;
}
function drawOperations(record) {
  const held = record.requests.reduce((sum,r)=>sum+(r.status==='reserved'?r.count:0),0);
  $('#held').textContent = total(record.stock)+' available · '+held+' held';
  $('#tools button').textContent = 'Pickups ('+record.requests.length+')';
  $('#balance').replaceChildren(...sizes.map(size => {
    const reserved = record.requests.filter(r=>r.status==='reserved' && r.size===size).reduce((n,r)=>n+r.count,0);
    return entry(size+' · '+trays(record.stock[size]+reserved), record.stock[size]+' available · '+reserved+' held');
  }));
  const signed = n => n>0 ? '+'+n : String(n);
  $('#moves').replaceChildren(...record.movements.map(m => entry(
    m.size+' · '+m.reason+' · '+(m.delta ? signed(m.delta)+' stock' : '')+
    (m.held ? ' '+signed(m.held)+' held' : ''),
    [stamp(m.created),m.actor,m.note].filter(Boolean).join(' · ')
  )));
  $('#counts').replaceChildren(...record.counts.map(c => entry(
    stamp(c.created)+' · Difference '+money(c.counted-c.opening-c.paid),
    'Opening '+money(c.opening)+' · Paid '+money(c.paid)+' · Counted '+money(c.counted)
  )));
  $('#legacy').replaceChildren(...record.legacy.map(r=>entry('Earlier pickup '+r.pickup,
    money(r.total,r.currency)+' · Payment unknown, excluded from totals')));
  cashSummary();
}
function cashSummary() {
  const opening = cents($('#opening')), counted = cents($('#counted'));
  const expected = dashboard.todayTotals.PHP + opening;
  $('#variance').textContent = opening === null ? 'Enter opening cash.' :
    'Expected '+money(expected)+(counted === null ? '' : ' · Difference '+money(counted-expected));
}
$('#opening').oninput = $('#counted').oninput = cashSummary;
$('#saveCount').onclick = () => adminAction(async () => {
  const opening = cents($('#opening')), counted = cents($('#counted'));
  if (opening === null || counted === null) throw new Error('Enter both amounts in pesos.');
  await api('admin/count',{opening,counted,day:dashboard.day,paid:dashboard.todayTotals.PHP});
  $('#counted').value = '';
  renderAdmin(await api('admin'));
  $('#adminMessage').textContent = 'Cash count saved.';
});

$('#passwordChange').onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  adminAction(async () => {
    const values = Object.fromEntries(new FormData(form));
    if (values.new !== values.confirm) {
      form.elements.namedItem('confirm').focus();
      throw new Error('New passwords do not match.');
    }
    await api('admin/password', values);
    form.reset();
    adminDialog.close();
    openLogin();
    $('#loginMessage').textContent = 'Password changed. Sign in with your new password.';
  });
};

for (const key of ['backup','labels']) {
  $('#'+key).onclick = () => adminAction(async () => {
    const response = await fetch('/api/admin/'+key);
    if (!response.ok) throw Object.assign(new Error('Download failed. Try again.'), {status:response.status});
    const file = document.createElement('a');
    file.href = URL.createObjectURL(await response.blob());
    file.download = key === 'backup' ? 'good-egg-'+Date.now()+'.sqlite3' : 'good-egg-barcodes.pdf';
    file.click();
    setTimeout(()=>URL.revokeObjectURL(file.href),60000);
  });
}

function prepareReceipt(result, items, cash) {
  const button = $('#lastSlip');
  button.hidden = false;
  button.onclick = () => {
    const slip = $('#printSlip');
    const heading = document.createElement('h2');
    heading.textContent = 'Good Egg · Cash receipt';
    slip.replaceChildren(heading);
    const lines = [
      '#'+result.receipt.slice(0,8),
      new Date(result.soldAt*1000).toLocaleString('en-PH',{timeZone:'Asia/Manila'}),
      ...Object.entries(items).map(([size,qty])=>size+' · '+qty+' × '+money(result.soldPrices[size])+' = '+money(qty*result.soldPrices[size])),
      'Total '+money(result.total), 'Cash '+money(cash), 'Change '+money(cash-result.total)
    ];
    for (const text of lines) {
      const line = document.createElement('div');
      line.textContent = text;
      slip.append(line);
    }
    slip.classList.add('ready');
    window.print();
  };
}

reserveDialog.addEventListener('close', () => {
  $('#customer').value = $('#phone').value = '';
});

function resetClosing() {
  $('#closeResult').replaceChildren();
  $('#printClose').hidden = true;
}
$('#closeDate').oninput = resetClosing;
$('#getClose').onclick = () => adminAction(async () => {
  resetClosing();
  const date = $('#closeDate').value;
  const report = await api('admin/closing', {date});
  if (!adminDialog.open || date !== $('#closeDate').value) return;
  const {counter, pickup, transactions, count} = report;
  const paid = counter + pickup;
  const output = $('#closeResult');
  output.append(entry('Good Egg · Daily closing', date+' · Manila · '+transactions+' paid transactions'));
  const line = (label,amount) => {
    const row = document.createElement('div');
    const value = document.createElement('strong');
    value.textContent = amount === null ? '—' : money(amount);
    row.append(label,value);
    output.append(row);
  };
  line('Counter sales',counter);
  line('Paid pickups',pickup);
  line('Total paid',paid);
  line('Opening cash',count?.opening ?? null);
  line('Expected cash',count ? count.opening+paid : null);
  line('Cash counted',count?.counted ?? null);
  const current = count && count.paid === paid;
  line('Difference',current ? count.counted-count.opening-paid : null);
  const note = document.createElement('p');
  note.textContent = count ? 'Last count · '+stamp(count.created)+(current ? '' : ' · Sales changed after this count. Recount needed.') : 'No saved cash count for this date.';
  output.append(note);
  $('#printClose').hidden = false;
});
$('#printClose').onclick = () => {
  const slip = $('#printSlip');
  slip.replaceChildren($('#closeResult').cloneNode(true));
  slip.firstChild.removeAttribute('id');
  slip.firstChild.className = 'closingCopy';
  slip.classList.add('ready');
  window.print();
};
