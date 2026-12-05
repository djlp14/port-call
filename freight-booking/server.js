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
      return json(res, 200, { carriers: CARRIERS.map(c => c.meta()), ports: PORTS });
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
      const booking = {
        id: crypto.randomUUID(),
        createdAt: Date.now(),
        status: result.status,
        quote, request, contact,
        platformFee: quote.platformFee,
        ...result,
      };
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
      return json(res, 200, store.list().map(b => ({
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
      // Booking fee is earned when the carrier confirms; refunded on cancellation
      const earned = all.filter(b => b.status !== 'cancelled');
      const cancelled = all.filter(b => b.status === 'cancelled');
      return json(res, 200, {
        bookingFeeRate: '2.5% of carrier total, $25 minimum',
        bookingsCount: all.length,
        activeCount: earned.length,
        cancelledCount: cancelled.length,
        feesEarnedUsd: Math.round(earned.reduce((s, b) => s + (b.platformFee || 0), 0) * 100) / 100,
        feesRefundedUsd: Math.round(cancelled.reduce((s, b) => s + (b.platformFee || 0), 0) * 100) / 100,
        byCarrier: earned.reduce((acc, b) => {
          acc[b.quote.carrierName] = Math.round(((acc[b.quote.carrierName] || 0) + b.platformFee) * 100) / 100;
          return acc;
        }, {}),
      });
    }

    /* ---------- static files ---------- */    let file = p === '/' ? '/index.html' : p;
    file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(PUBLIC, file);
    if (!full.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
    fs.readFile(full, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
      res.end(data);
    });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: e.message || 'Internal error' });
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`PortCall running → http://localhost:${PORT}`));
