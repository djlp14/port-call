/* PortCall frontend logic */
window.addEventListener('error', (e) => {
  console.error('PortCall error:', e.message, e.filename, e.lineno);
});
const $ = (id) => document.getElementById(id);

const state = {
  request: null,
  quotes: [],
  selectedQuote: null,
  carriers: [],
  ports: {},
  user: null,
  role: null,
};

/* ---------------- view routing ---------------- */
const VIEWS = ['view-request', 'view-quotes', 'view-contact', 'view-confirm', 'view-bookings', 'view-admin'];
function show(id) {
  VIEWS.forEach(v => $(v).hidden = v !== id);
  window.scrollTo({ top: 0 });
}

/* ---------------- init ---------------- */
async function init() {
  // Guard against a stale cached HTML (missing elements) — fail loudly
  // instead of leaving every button dead.
  const required = ['account-chip', 'login-dialog', 'login-form', 'login-step-1', 'login-step-2', 'login-step-admin', 'view-admin'];
  const missing = required.filter(id => !$(id));
  if (missing.length) {
    console.error('PortCall: page is stale — missing elements:', missing);
    const banner = document.createElement('div');
    banner.style.cssText = 'background:#C43D2F;color:#fff;padding:12px 18px;font-family:sans-serif;font-size:14px;';
    banner.textContent = 'This page loaded an outdated version. Hold Ctrl (or Cmd) and press Shift+R to hard-refresh.';
    document.body.prepend(banner);
    return;
  }

  const res = await fetch('/api/carriers');
  const data = await res.json();
  state.carriers = data.carriers;
  state.ports = data.ports;

  const origin = $('origin'), dest = $('destination');
  for (const [code, p] of Object.entries(data.ports)) {
    origin.add(new Option(`${p.name} (${code})`, code));
    dest.add(new Option(`${p.name} (${code})`, code));
  }
  dest.selectedIndex = 2; // default MNL → SIN

  $('rfq-form').addEventListener('submit', submitRfq);
  $('btn-back').addEventListener('click', () => show('view-request'));
  $('btn-back-quotes').addEventListener('click', () => show('view-quotes'));
  $('contact-form').addEventListener('submit', submitBooking);
  $('btn-new').addEventListener('click', () => { show('view-request'); });
  $('btn-copy-ref').addEventListener('click', copyRef);
  $('nav-bookings').addEventListener('click', (e) => { e.preventDefault(); renderBookings(); show('view-bookings'); });

  document.querySelectorAll('input[name="mode"]').forEach(r =>
    r.addEventListener('change', () => {
      const truck = r.form.mode.value === 'truck';
      $('lbl-container').textContent = truck ? 'Truck type' : 'Equipment';
      $('containerType').options[0].text = truck ? 'Van (20′ equiv.)' : '20′ standard';
      $('containerType').options[1].text = truck ? 'Truck (40′ equiv.)' : '40′ standard';
      $('containerType').options[2].text = truck ? 'Truck high cube' : '40′ high cube';
      $('containerType').options[3].text = truck ? 'Part load (LTL)' : 'Not a full container (LCL)';
    }));

  $('btn-withdraw').addEventListener('click', withdraw);
  $('admin-search').addEventListener('input', () => adminData && renderAdminBookings());
  $('admin-status-filter').addEventListener('change', () => adminData && renderAdminBookings());

  initAuth();
  handlePaymentReturn();
}

/* ---------------- account: email login ---------------- */
async function initAuth() {
  $('account-chip').addEventListener('click', onAccountClick);
  $('menu-dashboard').addEventListener('click', () => onMenuAction('dashboard'));
  $('menu-my-bookings').addEventListener('click', () => onMenuAction('bookings'));
  $('menu-logout').addEventListener('click', () => onMenuAction('logout'));
  // close the menu when clicking elsewhere
  document.addEventListener('click', (e) => {
    if (!$('account-menu').hidden && !e.target.closest('.account-wrap')) $('account-menu').hidden = true;
  });
  $('login-cancel').addEventListener('click', () => $('login-dialog').close());
  $('btn-change-email').addEventListener('click', () => {
    $('login-step-1').hidden = false;
    $('login-step-2').hidden = true;
  });
  $('btn-admin-mode').addEventListener('click', () => {
    $('login-step-1').hidden = true;
    $('login-step-admin').hidden = false;
    $('admin-email').focus();
  });
  $('btn-customer-mode').addEventListener('click', () => {
    $('login-step-admin').hidden = true;
    $('login-step-1').hidden = false;
  });
  $('login-form').addEventListener('submit', onLoginSubmit);
  await refreshAuthUi();
}

async function refreshAuthUi() {
  try {
    const me = await fetch('/api/auth/me').then(r => r.json());
    state.user = me.email;
    state.role = me.role || (me.email ? 'customer' : null);
  } catch { state.user = null; state.role = null; }
  const chip = $('account-chip');
  chip.textContent = state.role === 'admin' ? `Admin: ${state.user}` : (state.user || 'Log in');
  chip.title = state.user
    ? (state.role === 'admin' ? `Admin ${state.user} — open the menu` : `Logged in as ${state.user} — open the menu`)
    : 'Log in to save your bookings';
  // menu contents depend on role
  $('menu-dashboard').hidden = state.role !== 'admin';
  $('menu-my-bookings').hidden = state.role === 'admin';
  // nav tabs are role-aware: admins don't book freight
  $('nav-bookings').hidden = state.role === 'admin';
  applyCustomerGreeting();
}

/* Customer dashboard greeting — changes once logged in */
function applyCustomerGreeting() {
  if (state.role === 'admin') return;
  const t = $('hero-title'), s = $('hero-sub');
  if (state.user) {
    const first = state.user.split('@')[0];
    t.innerHTML = `Welcome back,<br>${first}.`;
    s.textContent = 'Your booking desk: send a new shipment request below, or manage everything you have booked.';
  } else {
    t.innerHTML = 'Send one request.<br>Every line answers.';
    s.textContent = 'PortCall puts your shipment in front of the ocean lines, airlines and truckers at once — you compare real offers, pick one, and the booking is placed with the carrier automatically. No emails, no phone tag.';
  }
}

function onAccountClick() {
  if (!state.user) { openLogin(); return; }
  const menu = $('account-menu');
  menu.hidden = !menu.hidden;
}

function onMenuAction(action) {
  $('account-menu').hidden = true;
  if (action === 'dashboard') openAdmin();
  else if (action === 'bookings') { renderBookings(); show('view-bookings'); }
  else if (action === 'logout') doLogout();
}

function doLogout() {
  fetch('/api/auth/logout', { method: 'POST' }).then(() => {
    state.user = null;
    state.role = null;
    refreshAuthUi();
    show('view-request');
  });
}

function openLogin() {
  $('login-step-1').hidden = false;
  $('login-step-2').hidden = true;
  $('login-step-admin').hidden = true;
  $('login-error').hidden = true;
  $('login-email').value = state.pendingEmail || '';
  $('login-dialog').showModal();
  $('login-email').focus();
}

let loginEmail = '';
async function onLoginSubmit(e) {
  e.preventDefault();
  const err = $('login-error');
  err.hidden = true;

  // Which step is active? (native validation is off — hidden steps'
  // required inputs would otherwise block submission silently)
  const showErr = (msg) => { err.textContent = msg; err.hidden = false; };

  // admin password login
  if (!$('login-step-admin').hidden) {
    const aEmail = $('admin-email').value.trim();
    const aPass = $('admin-password').value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(aEmail)) return showErr('Enter the admin email address.');
    if (!aPass) return showErr('Enter the admin password.');
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: aEmail, password: aPass }),
    });
    const data = await res.json();
    if (!res.ok) { err.textContent = data.error; err.hidden = false; return; }
    $('login-dialog').close();
    await refreshAuthUi();
    openAdmin(); // admins land on their dashboard
    return;
  }

  if (!$('login-step-2').hidden) {
    // step 2: verify code
    if (!/^\d{6}$/.test($('login-code').value.trim())) return showErr('Enter the 6-digit code from your email.');
    const res = await fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: loginEmail, code: $('login-code').value }),
    });
    const data = await res.json();
    if (!res.ok) { err.textContent = data.error; err.hidden = false; return; }
    $('login-dialog').close();
    await refreshAuthUi();
    // land the customer on their dashboard: booking form + greeting
    show('view-request');
    renderBookings(); // refresh saved history in the background
    return;
  }

  // step 1: request code
  loginEmail = $('login-email').value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(loginEmail)) return showErr('Enter a valid email address.');
  const res = await fetch('/api/auth/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: loginEmail }),
  });
  const data = await res.json();
  if (!res.ok) { err.textContent = data.error; err.hidden = false; return; }
  $('login-email-echo').textContent = loginEmail;
  if (data.demoCode) {
    $('login-demo-hint').hidden = false;
    $('login-demo-code').textContent = data.demoCode;
  }
  $('login-step-1').hidden = true;
  $('login-step-2').hidden = false;
  $('login-code').focus();
}

/* ---------------- admin ---------------- */
let adminData = null;

function openAdmin() {
  show('view-admin');
  loadAdmin();
}

async function loadAdmin() {
  const [rev, bk] = await Promise.all([
    fetch('/api/admin/revenue').then(r => r.json()),
    fetch('/api/admin/bookings').then(r => r.json()),
  ]);
  if (rev.error) { // session lost
    openLogin();
    return;
  }
  adminData = { rev, bk };
  $('admin-who').textContent = `Logged in as ${state.user} · payment mode: ${rev.paymentMode}`;

  const money = v => '$' + Number(v || 0).toFixed(2);

  // Bookings summary — totals by count and status
  const all = adminData.bk;
  const count = st => all.filter(b => b.status === st).length;
  const totalValue = all.filter(b => b.status !== 'cancelled').reduce((s, b) => s + Number(b.total || 0), 0);
  $('admin-summary').innerHTML = `
    <div class="stat accent"><div class="v">${all.length}</div><div class="k">Total bookings</div></div>
    <div class="stat"><div class="v">${count('confirmed')}</div><div class="k">Confirmed</div></div>
    <div class="stat"><div class="v">${count('awaiting_payment')}</div><div class="k">Payment due</div></div>
    <div class="stat"><div class="v">${count('pending_acceptance')}</div><div class="k">Pending</div></div>
    <div class="stat"><div class="v">${count('cancelled')}</div><div class="k">Cancelled</div></div>
  `;

  // Prices — money view of the same bookings
  $('admin-prices').innerHTML = `
    <div class="stat accent"><div class="v">${money(totalValue)}</div><div class="k">Total booking value (active)</div></div>
    <div class="stat"><div class="v">${money(rev.collectedUsd)}</div><div class="k">Collected from customers</div></div>
    <div class="stat"><div class="v">${money(rev.feesEarnedUsd)}</div><div class="k">Booking fees earned</div></div>
    <div class="stat"><div class="v">${money(rev.carrierPayablesUsd)}</div><div class="k">Owed to carriers</div></div>
    <div class="stat"><div class="v">${money(rev.refundedUsd)}</div><div class="k">Refunded</div></div>
  `;

  $('wd-available').textContent = money(rev.availableToWithdrawUsd);
  $('wd-note').textContent = rev.paymentMode === 'stripe'
    ? 'Withdrawals are Stripe payouts to your registered bank account.'
    : 'Demo mode — no real money. Add STRIPE_SECRET_KEY for real payouts.';
  renderWithdrawals(rev.withdrawals || []);
  renderAdminBookings();
}

function renderWithdrawals(list) {
  const box = $('withdraw-history');
  box.innerHTML = list.length
    ? '<h3 class="admin-sec">Withdrawal history</h3>' + list.slice().reverse().map(w => `
      <div class="wd-row">
        <span class="amt">$${Number(w.amountUsd).toFixed(2)}</span>
        <span>${new Date(w.requestedAt).toLocaleString()} · by ${w.requestedBy}</span>
        <span class="badge ${w.status === 'completed' || w.status === 'paid' ? 'confirmed' : 'pending_acceptance'}">${w.status}</span>
      </div>`).join('')
    : '';
}

function renderAdminBookings() {
  const q = ($('admin-search').value || '').toLowerCase();
  const st = $('admin-status-filter').value;
  const rows = adminData.bk.filter(b =>
    (!q || [b.bookingRef, b.userEmail, b.carrierName, b.route, b.status].join(' ').toLowerCase().includes(q))
    && (!st || b.status === st));
  const box = $('admin-bookings');
  box.innerHTML = rows.length ? '' : '<p class="empty-state">No bookings match.</p>';
  for (const b of rows) {
    const el = document.createElement('div');
    el.className = 'admin-booking';
    const statusLabel = { confirmed: 'Confirmed', pending_acceptance: 'Pending', cancelled: 'Cancelled', awaiting_payment: 'Payment due' }[b.status] || b.status;
    el.innerHTML = `
      <div>
        <div class="ref">${b.bookingRef} ${b.paid ? '· paid' : '· unpaid'}</div>
        <div class="meta">${b.userEmail || 'guest'} · ${b.carrierName} · ${b.route} · ${new Date(b.createdAt).toLocaleDateString()}</div>
      </div>
      <div class="actions">
        <span class="meta fee">fee $${Number(b.platformFee).toFixed(2)}</span>
        <span class="meta">total $${Number(b.total).toFixed(2)}</span>
        <span class="badge ${b.status}">${statusLabel}</span>
        ${b.status !== 'cancelled' ? '<button class="btn-cancel" type="button">Cancel</button>' : ''}
      </div>
    `;
    const cx = el.querySelector('.btn-cancel');
    if (cx) cx.addEventListener('click', async () => {
      if (!confirm(`Cancel booking ${b.bookingRef} (${b.userEmail || 'guest'})? Paid customers are refunded automatically.`)) return;
      const res = await fetch('/api/admin/force-cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: b.id }),
      });
      const data = await res.json();
      if (!res.ok) return alert(data.error);
      loadAdmin();
    });
    box.append(el);
  }
}

async function withdraw() {
  const rev = adminData?.rev;
  if (!rev || rev.availableToWithdrawUsd <= 0) return alert('Nothing available to withdraw yet.');
  const amountStr = prompt(`Withdraw earnings to your bank account.\n\nAvailable: $${rev.availableToWithdrawUsd.toFixed(2)}\nEnter an amount (blank = everything):`, rev.availableToWithdrawUsd.toFixed(2));
  if (amountStr == null) return;
  const amount = amountStr === '' ? null : Number(amountStr);
  if (amount != null && (!(amount > 0) || amount > rev.availableToWithdrawUsd)) return alert('Enter a valid amount within the available balance.');
  const res = await fetch('/api/admin/withdraw', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amountUsd: amount }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error);
  alert(`Withdrawal of $${data.withdrawal.amountUsd.toFixed(2)} is ${data.withdrawal.status} — ${data.withdrawal.destination}.`);
  loadAdmin();
}

/* ---------------- RFQ ---------------- */
async function submitRfq(e) {
  e.preventDefault();
  const f = e.target;
  const request = {
    origin: f.origin.value,
    destination: f.destination.value,
    mode: f.mode.value,
    cargo: {
      containerType: f.containerType.value,
      weightKg: Number(f.weightKg.value),
      volumeM3: Number(f.volumeM3.value),
      commodity: f.commodity.value,
    },
  };
  if (request.origin === request.destination) {
    return fail('rfq-error', 'Origin and destination are the same — pick two different places.');
  }

  $('btn-quote').disabled = true;
  show('view-quotes');
  $('quotes-waiting').hidden = false;
  $('quote-list').hidden = true;
  $('quotes-lane').innerHTML = '';
  $('quotes-title').textContent = 'Offers for your shipment';

  // live "asking the lines" panel
  const waitList = $('waiting-list');
  waitList.innerHTML = '';
  const li = {};
  for (const c of state.carriers) {
    if (!c.modes.includes(request.mode)) continue;
    li[c.id] = document.createElement('li');
    li[c.id].innerHTML = `<span>${c.name}</span><span class="st">…</span>`;
    waitList.append(li[c.id]);
  }

  try {
    const res = await fetch('/api/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!res.ok) throw new Error((await res.json()).error);
    const data = await res.json();
    state.request = data.request;
    state.quotes = data.quotes;

    // mark each waiting line done/skipped with slight stagger for legibility
    const served = new Set(state.quotes.map(q => q.carrierId));
    let i = 0;
    for (const [cid, el] of Object.entries(li)) {
      setTimeout(() => {
        el.querySelector('.st').textContent = served.has(cid) ? 'offer received' : 'doesn\'t serve this lane';
        el.querySelector('.st').className = 'st ' + (served.has(cid) ? 'ok' : 'skip');
      }, i++ * 220);
    }

    setTimeout(() => {
      $('quotes-waiting').hidden = true;
      renderQuotes();
    }, i * 220 + 350);
  } catch (err) {
    show('view-request');
    fail('rfq-error', err.message);
  } finally {
    $('btn-quote').disabled = false;
  }
}

/* ---------------- init ---------------- */

function laneText(q) {
  return `${q.originPort} <span class="mono">${q.originCode}</span> → ${q.destPort} <span class="mono">${q.destCode}</span>`;
}

function renderQuotes() {
  const req = state.request;
  $('quotes-lane').innerHTML =
    `${laneText({ originPort: state.ports[req.origin].name, originCode: req.origin, destPort: state.ports[req.destination].name, destCode: req.destination })} · ` +
    `${req.cargo.commodity}, ${req.cargo.weightKg.toLocaleString()} kg · ${req.cargo.containerType}`;

  const list = $('quote-list');
  list.innerHTML = '';
  list.hidden = false;

  if (!state.quotes.length) {
    list.innerHTML = '<p class="empty-state">No line serves this lane with the selected mode. Try another mode or pair of cities.</p>';
    return;
  }

  state.quotes.forEach((q, idx) => {
    const card = document.createElement('article');
    card.className = 'quote-card' + (idx === 0 ? ' best' : '');
    card.innerHTML = `
      ${idx === 0 ? '<p class="best-tag">Best offer — lowest total</p>' : ''}
      <div>
        <p class="qc-carrier">${q.carrierName}</p>
        <p class="qc-service">${q.service} · on-time ${q.onTimePct}%</p>
        <p class="qc-route">${laneText(q)}</p>
        <p class="qc-meta">
          <span>Transit <b>${q.transitDays} d</b></span>
          <span>ETD <b>${q.etd}</b></span>
          <span>ETA <b>${q.eta}</b></span>
          <span>Quote <b class="mono">${q.quoteId}</b></span>
          <span>Valid until <b>${q.validUntil.slice(0, 10)}</b></span>
        </p>
      </div>
      <div class="qc-pricebox">
        <p class="quote-price">$${q.total.toLocaleString(undefined, { minimumFractionDigits: 2 })}<br><small>freight + charges, ${q.currency}</small></p>
        <button class="qc-detail-link" type="button">See breakdown</button>
        <button class="btn-primary qc-book" type="button">Book with ${q.carrierName.split(' ')[0]}</button>
      </div>
      <div class="surcharges" hidden>
        <table>
          <tr><td>Base freight</td><td>$${q.amount.toFixed(2)}</td></tr>
          ${q.surcharges.map(s => `<tr><td>${s.name}</td><td>$${s.amount.toFixed(2)}</td></tr>`).join('')}
          <tr><td>Carrier subtotal</td><td>$${q.carrierTotal.toFixed(2)}</td></tr>
          <tr class="platform-fee"><td>PortCall booking fee</td><td>$${q.platformFee.toFixed(2)}</td></tr>
          <tr class="total"><td>Total</td><td>$${q.total.toFixed(2)}</td></tr>
        </table>
      </div>
    `;
    card.querySelector('.qc-detail-link').addEventListener('click', (e) => {
      const box = card.querySelector('.surcharges');
      box.hidden = !box.hidden;
      e.target.textContent = box.hidden ? 'See breakdown' : 'Hide breakdown';
    });
    card.querySelector('.qc-book').addEventListener('click', () => selectQuote(q));
    list.append(card);
  });
}

/* ---------------- contact / booking ---------------- */
function selectQuote(q) {
  state.selectedQuote = q;
  $('contact-carrier').textContent = q.carrierName;
  show('view-contact');
}

async function submitBooking(e) {
  e.preventDefault();
  const f = e.target;
  const contact = { name: f['c-name'].value, email: f['c-email'].value, phone: f['c-phone'].value, remarks: f['c-remarks'].value };
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  btn.textContent = 'Sending to the line…';

  try {
    const res = await fetch('/api/booking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteId: state.selectedQuote.quoteId,
        carrierId: state.selectedQuote.carrierId,
        request: state.request,
        contact,
      }),
    });
    if (!res.ok) throw new Error((await res.json()).error);
    const booking = await res.json();
    state.pendingBooking = booking;

    // Payment step — checkout hosted by Stripe (live mode) or demo page
    if (booking.payment && booking.payment.checkoutUrl && !booking.payment.error) {
      btn.textContent = 'Redirecting to payment…';
      const isDemo = booking.payment.mode === 'demo';
      if (isDemo) {
        // demo checkout returns to /?payment_return=1&payment=...&bkg=...
        setTimeout(() => { location.href = booking.payment.checkoutUrl; }, 400);
        return;
      }
      location.href = booking.payment.checkoutUrl; // Stripe-hosted
      return;
    }
    // No payment available — confirm without payment (booking stands)
    renderConfirm(booking);
  } catch (err) {
    fail('contact-error', err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Place booking with the line';
  }
}

/* Called when the customer returns from checkout: /?payment_return=1&bkg=... */
async function handlePaymentReturn() {
  const qs = new URLSearchParams(location.search);
  if (qs.get('payment_return') !== '1' || !qs.get('bkg')) return false;

  show('view-confirm');
  $('confirm-ref').textContent = '…';
  $('confirm-status').textContent = 'Confirming your payment…';
  $('confirm-stamp').hidden = true;

  try {
    const res = await fetch(`/api/booking/${qs.get('bkg')}/payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ demoPaid: qs.get('paid') === '1' }),
    });
    if (!res.ok) throw new Error((await res.json()).error);
    const data = await res.json();
    renderConfirm(data.booking);
    if (!data.paid) {
      $('confirm-status').textContent = 'Payment not completed — the booking is held but not confirmed. Retry from My bookings.';
    }
  } catch (err) {
    $('confirm-status').textContent = 'Payment confirmation failed: ' + err.message;
  }
  // clean the URL
  history.replaceState({}, '', '/');
  return true;
}

/* ---------------- confirmation ---------------- */
function renderConfirm(b) {
  const confirmed = b.status === 'confirmed';
  const cancelled = b.status === 'cancelled';
  $('confirm-ref').textContent = b.bookingRef;
  const st = $('confirm-status');
  st.textContent = cancelled
    ? `Cancelled with ${b.quote.carrierName}`
    : confirmed
      ? `Confirmed by ${b.quote.carrierName}`
      : `Awaiting acceptance from ${b.quote.carrierName}`;
  st.className = 'doc-status ' + b.status;

  const stamp = $('confirm-stamp');
  stamp.hidden = false;
  stamp.textContent = cancelled ? 'CANCELLED' : confirmed ? 'BOOKED' : 'PENDING';
  stamp.classList.toggle('pending', !confirmed || cancelled);
  // restart the slam animation
  stamp.classList.remove('slam');
  void stamp.offsetWidth;
  stamp.classList.add('slam');
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) stamp.classList.add('slam');

  const req = b.request;
  $('confirm-details').innerHTML = `
    <div><dt>Carrier</dt><dd>${b.quote.carrierName}</dd></div>
    <div><dt>Their reference</dt><dd class="ref-num">${b.carrierBookingRef}</dd></div>
    <div><dt>Route</dt><dd>${state.ports[req.origin].name} → ${state.ports[req.destination].name}</dd></div>
    <div><dt>Mode</dt><dd style="text-transform:capitalize">${b.quote.mode}</dd></div>
    <div><dt>${b.quote.mode === 'air' ? 'Flight' : b.quote.mode === 'truck' ? 'Unit' : 'Vessel'}</dt><dd>${b.vessel || '—'}</dd></div>
    <div><dt>ETD / ETA</dt><dd>${b.quote.etd} / ${b.eta}</dd></div>
    <div><dt>Cargo</dt><dd>${req.cargo.commodity}, ${req.cargo.weightKg.toLocaleString()} kg, ${req.cargo.containerType}</dd></div>
    <div><dt>Carrier charges</dt><dd class="ref-num">$${b.quote.carrierTotal.toFixed(2)}</dd></div>
    <div><dt>PortCall booking fee</dt><dd class="ref-num">$${b.quote.platformFee.toFixed(2)}</dd></div>
    <div><dt>Total</dt><dd class="ref-num">$${b.quote.total.toFixed(2)}</dd></div>
    <div><dt>Terminal at destination</dt><dd>${b.terminal}</dd></div>
    ${b.payment ? `<div><dt>Payment</dt><dd>${b.payment.status === 'paid'
      ? `Paid — ${b.payment.mode === 'stripe' ? 'card via Stripe' : 'demo checkout'}, ref <span class="ref-num">${(b.payment.chargeRef || '').slice(0, 22)}</span>`
      : (b.payment.mode === 'stripe' ? 'Card payment required' : 'Demo checkout required')}</dd></div>` : ''}
    ${b.carrierInvoice ? `<div><dt>${b.carrierInvoice.carrierName.split(' ')[0]} invoice</dt><dd><span class="ref-num">${b.carrierInvoice.invoiceNumber}</span> · $${b.carrierInvoice.totalUsd.toFixed(2)} · net ${b.carrierInvoice.termsDays} days · ${b.carrierInvoice.status}</dd></div>` : ''}
  `;

  const ms = b.milestones || [];
  $('confirm-milestones').innerHTML = ms.map(m =>
    `<div class="ms ${m.done ? 'done' : ''}"><span class="dot"></span>${m.label}</div>`).join('');

  $('confirm-note').textContent = b.message
    + (b.contact.remarks ? ` Remarks sent to the line: “${b.contact.remarks}”.` : '')
    + (state.user
      ? ` Saved to ${state.user} — find it any time under My bookings.`
      : ' Log in with your email to keep this booking in your history.');
  state.lastRef = b.bookingRef;
  show('view-confirm');
}

function copyRef() {
  navigator.clipboard.writeText(state.lastRef || '').then(() => {
    $('btn-copy-ref').textContent = 'Copied ✓';
    setTimeout(() => $('btn-copy-ref').textContent = 'Copy booking number', 1600);
  });
}

/* ---------------- my bookings ---------------- */
async function renderBookings() {
  const res = await fetch('/api/bookings');
  const rows = await res.json();
  const box = $('bookings-list');
  box.innerHTML = rows.length ? '' : (state.user
    ? `<p class="empty-state">No bookings saved to ${state.user} yet. Bookings you place while logged in are kept here.</p>`
    : '<p class="empty-state">Nothing booked in this session yet. <button class="btn-ghost" id="inline-login" type="button">Log in with your email</button> to keep your booking history across visits.</p>');
  const inlineLogin = $('inline-login');
  if (inlineLogin) inlineLogin.addEventListener('click', openLogin);
  for (const r of rows) {
    const el = document.createElement('div');
    el.className = 'booking-row';
    const statusLabel = { confirmed: 'Confirmed', pending_acceptance: 'Pending', cancelled: 'Cancelled', awaiting_payment: 'Payment due' }[r.status] || r.status;
    el.innerHTML = `
      <div>
        <div class="ref">${r.bookingRef}</div>
        <div class="meta">${r.carrierName} · ${r.route} · $${Number(r.total).toFixed(2)}</div>
      </div>
      <div class="row-actions">
        <span class="badge ${r.status}">${statusLabel}</span>
        ${r.status === 'awaiting_payment' ? `<button class="btn-pay" type="button" data-id="${r.id}" data-amount="${r.total}">Complete payment</button>` : ''}
        ${r.status !== 'cancelled' ? `<button class="btn-cancel" type="button">Cancel booking</button>` : ''}
      </div>
    `;
    const btn = el.querySelector('.btn-cancel');
    if (btn) btn.addEventListener('click', () => cancelBooking(r, el));
    const pay = el.querySelector('.btn-pay');
    if (pay) pay.addEventListener('click', () => payBooking(r.id));
    box.append(el);
  }
}

/* Retry / complete payment for an unpaid booking */
async function payBooking(id) {
  const res = await fetch(`/api/booking/${id}/payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ demoPaid: true }),
  });
  const data = await res.json();
  if (data.paid) {
    renderConfirm(data.booking);
  } else if (data.checkoutUrl) {
    location.href = data.checkoutUrl;
  } else {
    alert('Payment could not be completed: ' + (data.message || 'unknown error'));
    renderBookings();
  }
}

async function cancelBooking(row, el) {
  const ok = confirm(
    `Cancel booking ${row.bookingRef} with ${row.carrierName}?\n\n` +
    `The cancellation request goes straight to the line. A fee may apply ` +
    `if it's close to the departure date.`
  );
  if (!ok) return;

  const btn = el.querySelector('.btn-cancel');
  btn.disabled = true;
  btn.textContent = 'Cancelling…';

  try {
    const res = await fetch(`/api/booking/${row.id}/cancel`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    // Show the outcome inline, then refresh the list
    const note = document.createElement('p');
    note.className = 'cancel-note ' + (data.ok ? 'ok' : 'blocked');
    note.textContent = data.message;
    el.append(note);
    if (data.ok) {
      btn.remove();
      el.querySelector('.badge').className = 'badge cancelled';
      el.querySelector('.badge').textContent = 'Cancelled';
    } else {
      btn.textContent = 'Cancel booking';
      btn.disabled = false;
    }
  } catch (err) {
    btn.textContent = 'Cancel booking';
    btn.disabled = false;
    alert(`Cancellation failed: ${err.message}`);
  }
}

function fail(id, msg) {
  const el = $(id);
  el.textContent = msg;
  el.hidden = false;
  setTimeout(() => el.hidden = true, 6000);
}

init();
