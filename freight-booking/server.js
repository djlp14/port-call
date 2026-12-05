/**
 * PortCall — freight booking platform server.
 * Zero dependencies: runs with `node server.js` (Node 18+).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { requestQuotes, getCarrier, CARRIERS, PORTS } = require('./lib/carriers');
const store = require('./lib/store');
const payments = require('./lib/payments');
const auth = require('./lib/auth');
const adminAuth = require('./lib/admin');
const { issueCarrierInvoice, settleCarrierInvoice } = require('./lib/invoicing');

// Financial ledger: money collected from customers, owed to carriers, kept as fees
const ledger = { collectedUsd: 0, refundedUsd: 0, carrierPayablesUsd: 0 };

// Withdrawals (admin payouts of platform earnings to the bank account)
const withdrawals = [];

const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };

function json(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => { buf += c; if (buf.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(buf ? JSON.parse(buf) : {}); }
      catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  try {
    /* ---------- API ---------- */
    if (p === '/api/carriers') {
      return json(res, 200, { carriers: CARRIERS.map(c => c.meta()), ports: PORTS, authMode: auth.mode() });
    }

    /* ---------- auth: email login ---------- */
    if (p === '/api/auth/request' && req.method === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return json(res, 400, { error: 'Enter a valid email address.' });
      const out = auth.requestCode(email);
      // Demo mode: return the code so the flow is testable without a mail server.
      // In email mode the code only goes to the inbox.
      return json(res, 200, auth.mode() === 'demo' ? { ...out, demoCode: out.code } : out);
    }

    if (p === '/api/auth/verify' && req.method === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const out = auth.verifyCode(email, body.code);
      if (!out.ok) return json(res, 401, { error: out.error });
      res.setHeader('Set-Cookie', auth.sessionCookie(out.token));
      return json(res, 200, { ok: true, email });
    }

    if (p === '/api/auth/me' && req.method === 'GET') {
      const s = auth.sessionFromRequest(req);
      return json(res, 200, s ? { email: s.email, role: s.role } : { email: null, role: null });
    }

    if (p === '/api/auth/logout' && req.method === 'POST') {
      const m2 = (req.headers.cookie || '').match(/pc_session=([\w]+)/);
      auth.logout(m2 && m2[1]);
      res.setHeader('Set-Cookie', auth.clearCookie());
      return json(res, 200, { ok: true });
    }

    if (p === '/api/quote' && req.method === 'POST') {
      const body = await readBody(req);
      const { origin, destination, mode, cargo } = body;
      if (!origin || !destination) return json(res, 400, { error: 'origin and destination are required.' });
      if (!cargo || !cargo.weightKg) return json(res, 400, { error: 'cargo.weightKg is required.' });

      const request = {
        origin: String(origin).toUpperCase(),
        destination: String(destination).toUpperCase(),
        mode: mode || 'ocean',
        cargo: {
          containerType: cargo.containerType || '40HC',
          weightKg: Number(cargo.weightKg),
          volumeM3: Number(cargo.volumeM3 || 0),
          commodity: cargo.commodity || 'General cargo',
        },
      };
      const quotes = await requestQuotes(request);
      return json(res, 200, { request, quotes, fetchedAt: new Date().toISOString() });
    }

    if (p === '/api/booking' && req.method === 'POST') {
      const body = await readBody(req);
      const { quoteId, carrierId, request, contact } = body;
      if (!carrierId || !request || !contact || !contact.email)
        return json(res, 400, { error: 'carrierId, request, and contact.email are required.' });

      const carrier = getCarrier(carrierId);
      if (!carrier) return json(res, 404, { error: `Unknown carrier "${carrierId}".` });

      // Re-price against the line's current offer, then book
      const quotes = await requestQuotes(request);
      const quote = quotes.find(q => q.quoteId === quoteId) || quotes[0];
      if (!quote) return json(res, 409, { error: 'Quote no longer available for this lane.' });

      const result = await carrier.book(quote, request.cargo, contact);
      const session = auth.sessionFromRequest(req);
      const booking = {
        id: crypto.randomUUID(),
        createdAt: Date.now(),
        status: result.status,
        quote, request, contact,
        userEmail: session ? session.email : String(contact.email || '').toLowerCase(),
        platformFee: quote.platformFee,
        ...result,
      };

      // Carrier issues its invoice through its normal invoicing — the
      // platform owes the line the carrier total (the payable).
      booking.carrierInvoice = issueCarrierInvoice(booking);

      // Payment: create a checkout (Stripe in stripe mode, demo page otherwise)
      try {
        const base = `http${req.headers['x-forwarded-proto'] ? 's' : ''}://${req.headers.host}`;
        booking.payment = await payments.createPayment({
          amountUsd: quote.total,
          description: `${quote.carrierName} — ${request.origin}→${request.destination} ${quote.service}`,
          customerEmail: contact.email,
          successUrl: `${base}/?payment_return=1&payment=${quote.total}&bkg=${booking.id}`,
          cancelUrl: `${base}/`,
        });
        if (result.status === 'confirmed') booking.status = 'awaiting_payment';
      } catch (e) {
        console.error('payment setup failed:', e.message);
        booking.payment = { mode: payments.mode, error: e.message };
      }

      store.save(booking);
      return json(res, 200, booking);
    }

    let m;
    if ((m = p.match(/^\/api\/booking\/([\w-]+)$/)) && req.method === 'GET') {
      const b = store.get(m[1]);
      if (!b) return json(res, 404, { error: 'Booking not found.' });
      const elapsedH = (Date.now() - b.createdAt) / 3600e3;
      const milestones = [
        { label: 'Booking placed', done: true },
        { label: 'Carrier confirmation', done: b.status === 'confirmed' },
        { label: 'Cargo picked up / gate-in', done: b.status === 'confirmed' && elapsedH > 0.02 },
        { label: 'Departed origin', done: false },
        { label: 'Arrived destination', done: false },
      ];
      return json(res, 200, { ...b, milestones });
    }

    if (p === '/api/bookings' && req.method === 'GET') {
      const s = auth.sessionFromRequest(req);
      // Logged in: that email's saved history. Logged out: this session's
      // recent bookings only (unattributed demo usage).
      const all = s ? store.list(s.email) : store.list().filter(b => !b.userEmail || Date.now() - b.createdAt < 86400e3);
      return json(res, 200, all.map(b => ({
        id: b.id, status: b.status, bookingRef: b.bookingRef,
        carrierName: b.quote.carrierName, mode: b.quote.mode,
        route: `${b.request.origin} → ${b.request.destination}`,
        createdAt: b.createdAt, total: b.quote.total,
      })));
    }

    if ((m = p.match(/^\/api\/booking\/([\w-]+)\/cancel$/)) && req.method === 'POST') {
      const b = store.get(m[1]);
      if (!b) return json(res, 404, { error: 'Booking not found.' });
      if (b.status === 'cancelled') return json(res, 409, { error: 'This booking is already cancelled.' });

      const carrier = getCarrier(b.quote.carrierId);
      if (!carrier || typeof carrier.cancel !== 'function')
        return json(res, 501, { error: 'This carrier does not support cancellation yet.' });

      const result = await carrier.cancel(b);
      b.status = result.status;
      b.cancellationRef = result.cancellationRef;
      b.cancellationFee = result.feeUsd;
      b.cancellationMessage = result.message;

      // Money out: refund the customer (minus any cancellation fee) and
      // release the carrier payable.
      if (b.payment && b.payment.status === 'paid') {
        const refundUsd = Math.max(0, (b.payment.paidAmountUsd || b.quote.total) - (result.feeUsd || 0));
        try {
          const r = await payments.refundPayment(b.payment, refundUsd);
          b.refund = { ...r, cancelledFeeKeptUsd: result.feeUsd || 0 };
          ledger.refundedUsd += refundUsd;
          ledger.carrierPayablesUsd -= b.quote.carrierTotal;
          if (b.carrierInvoice && b.carrierInvoice.status === 'paid') {
            b.carrierInvoice.status = 'cancelled';
            b.carrierInvoice.cancelNote = 'Cancelled — released from customer collection.';
          }
          b.cancellationMessage += ` Customer refund of $${refundUsd.toFixed(2)} initiated.`;
        } catch (e) {
          b.refund = { refunded: false, error: e.message };
          b.cancellationMessage += ` Automatic refund failed (${e.message}) — refund manually.`;
        }
      }
      store.save(b);
      return json(res, 200, { ...result, booking: b });
    }

    if (p.startsWith('/api/webhook/carrier/') && req.method === 'POST') {
      const body = await readBody(req);
      const b = store.list().find(x => x.bookingRef === body.bookingRef);
      if (b) { b.status = body.status || b.status; b.statusNote = body.note; }
      return json(res, 200, { ok: true });
    }

    if (p === '/api/revenue' && req.method === 'GET') {
      const all = store.list();
      const paidBookings = all.filter(b => b.payment && b.payment.status === 'paid');
      const activePaid = paidBookings.filter(b => b.status !== 'cancelled');
      const cancelledPaid = paidBookings.filter(b => b.status === 'cancelled');
      const feeKept = cancelledPaid.reduce((s, b) => s + (b.refund?.cancelledFeeKeptUsd || 0), 0);
      return json(res, 200, {
        paymentMode: payments.mode,
        bookingFeeRate: '2.5% of carrier total, $25 minimum',
        bookingsCount: all.length,
        paidCount: paidBookings.length,
        cancelledCount: all.filter(b => b.status === 'cancelled').length,
        collectedUsd: Math.round(ledger.collectedUsd * 100) / 100,
        refundedUsd: Math.round(ledger.refundedUsd * 100) / 100,
        feesEarnedUsd: Math.round((activePaid.reduce((s, b) => s + (b.platformFee || 0), 0) + feeKept) * 100) / 100,
        byCarrier: activePaid.reduce((acc, b) => {
          acc[b.quote.carrierName] = Math.round(((acc[b.quote.carrierName] || 0) + b.platformFee) * 100) / 100;
          return acc;
        }, {}),
      });
    }

    if ((m = p.match(/^\/api\/booking\/([\w-]+)\/payment$/)) && req.method === 'POST') {
      const body = await readBody(req);
      const b = store.get(m[1]);
      if (!b) return json(res, 404, { error: 'Booking not found.' });
      if (!b.payment) return json(res, 409, { error: 'No payment was set up for this booking.' });
      if (b.payment.status === 'paid') return json(res, 200, { paid: true, booking: b });

      // demo mode: the checkout page marks the payment as paid client-side
      if (payments.mode === 'demo' && body && body.demoPaid) {
        b.payment.demoPaid = true;
      }
      const result = await payments.confirmPayment(b.payment);
      if (result.paid) {
        b.payment = { ...b.payment, ...result, status: 'paid' };
        b.status = b.carrierBookingStatus || 'confirmed';
        b.paymentConfirmedAt = Date.now();

        // Money in: customer paid carrier total + fee. Credit the ledger.
        ledger.collectedUsd += result.paidAmountUsd;
        ledger.carrierPayablesUsd += b.quote.carrierTotal;
        // The carrier invoice is settled from the customer's collection.
        settleCarrierInvoice(b.carrierInvoice, 'customer_collection');
      }
      store.save(b);
      return json(res, 200, { ...result, booking: b });
    }

    if ((m = p.match(/^\/api\/booking\/([\w-]+)\/invoice$/)) && req.method === 'GET') {
      const b = store.get(m[1]);
      if (!b || !b.carrierInvoice) return json(res, 404, { error: 'No carrier invoice for this booking.' });
      return json(res, 200, b.carrierInvoice);
    }

    if (p === '/api/payouts' && req.method === 'GET') {
      return json(res, 200, await payments.payoutStatus(ledger, withdrawals));
    }

    /* ---------- admin ---------- */
    if (p === '/api/admin/login' && req.method === 'POST') {
      const body = await readBody(req);
      const out = adminAuth.login(body.email, body.password);
      if (!out.ok) return json(res, 401, { error: out.error });
      const token = auth.adminLogin(out.email, out.role);
      res.setHeader('Set-Cookie', auth.sessionCookie(token));
      return json(res, 200, { ok: true, email: out.email, role: out.role });
    }

    if (p === '/api/admin/bookings' && req.method === 'GET') {
      if (!auth.requireAdmin(req)) return json(res, 403, { error: 'Admin access required.' });
      const all = store.list().map(b => ({
        id: b.id, status: b.status, bookingRef: b.bookingRef,
        carrierName: b.quote.carrierName, mode: b.quote.mode,
        route: `${b.request.origin} → ${b.request.destination}`,
        createdAt: b.createdAt, total: b.quote.total,
        userEmail: b.userEmail || b.contact?.email || null,
        carrierTotal: b.quote.carrierTotal,
        platformFee: b.platformFee || b.quote.platformFee,
        paid: b.payment?.status === 'paid',
        carrierInvoice: b.carrierInvoice ? { invoiceNumber: b.carrierInvoice.invoiceNumber, status: b.carrierInvoice.status } : null,
      }));
      return json(res, 200, all);
    }

    if (p === '/api/admin/force-cancel' && req.method === 'POST') {
      if (!auth.requireAdmin(req)) return json(res, 403, { error: 'Admin access required.' });
      const body = await readBody(req);
      const b = store.get(body.id);
      if (!b) return json(res, 404, { error: 'Booking not found.' });
      if (b.status === 'cancelled') return json(res, 409, { error: 'Already cancelled.' });
      b.status = 'cancelled';
      b.cancellationRef = `ADMIN-CXL-${String(Math.abs(crypto.randomBytes(3).readUIntBE(0, 3)) % 90000 + 10000)}`;
      b.cancellationMessage = 'Cancelled by PortCall admin.';
      // financial unwind like a customer cancellation
      if (b.payment && b.payment.status === 'paid') {
        const refundUsd = Math.max(0, (b.payment.paidAmountUsd || b.quote.total) - (b.cancellationFee || 0));
        try {
          const r = await payments.refundPayment(b.payment, refundUsd);
          b.refund = { ...r, cancelledFeeKeptUsd: 0 };
          ledger.refundedUsd += refundUsd;
          ledger.carrierPayablesUsd -= b.quote.carrierTotal;
          if (b.carrierInvoice && b.carrierInvoice.status === 'paid') {
            b.carrierInvoice.status = 'cancelled';
          }
        } catch (e) {
          b.refund = { refunded: false, error: e.message };
        }
      }
      store.save(b);
      return json(res, 200, { ok: true, booking: { id: b.id, status: b.status, cancellationRef: b.cancellationRef } });
    }

    if (p === '/api/admin/revenue' && req.method === 'GET') {
      if (!auth.requireAdmin(req)) return json(res, 403, { error: 'Admin access required.' });
      const all = store.list();
      const paidBookings = all.filter(b => b.payment && b.payment.status === 'paid');
      const activePaid = paidBookings.filter(b => b.status !== 'cancelled');
      const feeKept = paidBookings.filter(b => b.status === 'cancelled')
        .reduce((s, b) => s + (b.refund?.cancelledFeeKeptUsd || 0), 0);
      const withdrawnUsd = withdrawals.filter(w => w.status === 'completed').reduce((s, w) => s + w.amountUsd, 0);
      const pendingWithdrawUsd = withdrawals.filter(w => w.status === 'processing').reduce((s, w) => s + w.amountUsd, 0);
      const perBooking = paidBookings.map(b => ({
        bookingRef: b.bookingRef,
        userEmail: b.userEmail || b.contact?.email || null,
        carrierName: b.quote.carrierName,
        total: b.quote.total,
        platformFee: b.platformFee || b.quote.platformFee,
        carrierTotal: b.quote.carrierTotal,
        status: b.status,
      }));
      return json(res, 200, {
        paymentMode: payments.mode,
        collectedUsd: Math.round(ledger.collectedUsd * 100) / 100,
        refundedUsd: Math.round(ledger.refundedUsd * 100) / 100,
        feesEarnedUsd: Math.round((activePaid.reduce((s, b) => s + (b.platformFee || 0), 0) + feeKept) * 100) / 100,
        carrierPayablesUsd: Math.round(Math.max(0, ledger.carrierPayablesUsd) * 100) / 100,
        withdrawnUsd: Math.round(withdrawnUsd * 100) / 100,
        pendingWithdrawUsd: Math.round(pendingWithdrawUsd * 100) / 100,
        availableToWithdrawUsd: Math.round((activePaid.reduce((s, b) => s + (b.platformFee || 0), 0) + feeKept - withdrawnUsd - pendingWithdrawUsd) * 100) / 100,
        bookingsCount: all.length,
        paidCount: paidBookings.length,
        customersCount: new Set(all.map(b => (b.userEmail || b.contact?.email || '').toLowerCase()).filter(Boolean)).size,
        byCarrier: activePaid.reduce((acc, b) => {
          const k = b.quote.carrierName;
          acc[k] = Math.round(((acc[k] || 0) + b.platformFee) * 100) / 100;
          return acc;
        }, {}),
        perBooking,
        withdrawals,
      });
    }

    if (p === '/api/admin/withdraw' && req.method === 'POST') {
      if (!auth.requireAdmin(req)) return json(res, 403, { error: 'Admin access required.' });
      const body = await readBody(req);
      // compute available
      const all = store.list();
      const activePaid = all.filter(b => b.payment?.status === 'paid' && b.status !== 'cancelled');
      const feeKept = all.filter(b => b.payment?.status === 'paid' && b.status === 'cancelled')
        .reduce((s, b) => s + (b.refund?.cancelledFeeKeptUsd || 0), 0);
      const withdrawnOrPending = withdrawals.reduce((s, w) => s + w.amountUsd, 0);
      const available = Math.round((activePaid.reduce((s, b) => s + (b.platformFee || 0), 0) + feeKept - withdrawnOrPending) * 100) / 100;
      const amount = body.amountUsd != null ? Math.round(Number(body.amountUsd) * 100) / 100 : available;
      if (!(amount > 0)) return json(res, 400, { error: 'Nothing available to withdraw yet — earnings appear once bookings are paid.' });
      if (amount > available) return json(res, 400, { error: `Requested $${amount.toFixed(2)} exceeds the $${available.toFixed(2)} available.` });
      // In stripe mode this triggers a Stripe payout; here it's recorded and processed.
      let stripePayout = null;
      if (payments.mode === 'stripe') {
        try {
          const body2 = new URLSearchParams({ amount: Math.round(amount * 100), currency: 'usd' });
          const r2 = await fetch('https://api.stripe.com/v1/payouts', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body2,
          });
          const data2 = await r2.json();
          if (!r2.ok) throw new Error(data2.error?.message || `HTTP ${r2.status}`);
          stripePayout = { id: data2.id, status: data2.status, arrivalDate: data2.arrival_date };
        } catch (e) {
          return json(res, 502, { error: `Stripe payout failed: ${e.message}` });
        }
      }
      const w = {
        id: crypto.randomUUID(),
        amountUsd: amount,
        requestedAt: Date.now(),
        requestedBy: auth.requireAdmin(req).email,
        // Stripe payouts carry their real status; demo withdrawals settle
        // immediately (no real bank rail to wait for).
        status: stripePayout ? stripePayout.status : 'completed',
        destination: 'registered bank account (Stripe Dashboard → Payouts)',
        stripePayout,
        completedAt: stripePayout ? (stripePayout.status === 'paid' ? Date.now() : null) : Date.now(),
      };
      withdrawals.push(w);
      return json(res, 200, { ok: true, withdrawal: w, remainingUsd: Math.round((available - amount) * 100) / 100 });
    }

    /* ---------- static files ---------- */    let file = p === '/' ? '/index.html' : p;
    file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(PUBLIC, file);
    if (!full.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
    fs.readFile(full, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
      const ext = path.extname(full);
      // Always revalidate: a stale HTML + fresh JS mix crashes the app on load.
      const cache = ext === '.html'
        ? 'no-store'
        : 'no-cache';
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
      res.end(data);
    });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: e.message || 'Internal error' });
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`PortCall running → http://localhost:${PORT}`));
