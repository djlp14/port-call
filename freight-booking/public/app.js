/* PortCall frontend logic */
const $ = (id) => document.getElementById(id);

const state = {
  request: null,
  quotes: [],
  selectedQuote: null,
  carriers: [],
  ports: {},
};

/* ---------------- view routing ---------------- */
const VIEWS = ['view-request', 'view-quotes', 'view-contact', 'view-confirm', 'view-bookings'];
function show(id) {
  VIEWS.forEach(v => $(v).hidden = v !== id);
  window.scrollTo({ top: 0 });
}

/* ---------------- init ---------------- */
async function init() {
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
    renderConfirm(booking);
  } catch (err) {
    fail('contact-error', err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Place booking with the line';
  }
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
  `;

  const ms = b.milestones || [];
  $('confirm-milestones').innerHTML = ms.map(m =>
    `<div class="ms ${m.done ? 'done' : ''}"><span class="dot"></span>${m.label}</div>`).join('');

  $('confirm-note').textContent = b.message + (b.contact.remarks ? ` Remarks sent to the line: “${b.contact.remarks}”.` : '');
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
  box.innerHTML = rows.length ? '' : '<p class="empty-state">Nothing booked yet. Your confirmed shipments will appear here.</p>';
  for (const r of rows) {
    const el = document.createElement('div');
    el.className = 'booking-row';
    const statusLabel = { confirmed: 'Confirmed', pending_acceptance: 'Pending', cancelled: 'Cancelled' }[r.status] || r.status;
    el.innerHTML = `
      <div>
        <div class="ref">${r.bookingRef}</div>
        <div class="meta">${r.carrierName} · ${r.route} · $${Number(r.total).toFixed(2)}</div>
      </div>
      <div class="row-actions">
        <span class="badge ${r.status}">${statusLabel}</span>
        ${r.status !== 'cancelled' ? `<button class="btn-cancel" type="button">Cancel booking</button>` : ''}
      </div>
    `;
    const btn = el.querySelector('.btn-cancel');
    if (btn) btn.addEventListener('click', () => cancelBooking(r, el));
    box.append(el);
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
