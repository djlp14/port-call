/**
 * Booking store — persists to data/bookings.json so customers keep their
 * booking history across server restarts. Bookings are keyed by id and
 * tagged with the customer's email (from login or the booking contact).
 * Production would swap this for Postgres; the rest of the app only
 * touches this module.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'bookings.json');

let bookings = new Map();
try {
  const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  for (const b of raw) bookings.set(b.id, b);
} catch { /* first run */ }

function persist() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify([...bookings.values()]));
}

function save(booking) {
  bookings.set(booking.id, booking);
  persist();
  return booking;
}

function get(id) {
  return bookings.get(id);
}

function list(email) {
  const all = [...bookings.values()].sort((a, b) => b.createdAt - a.createdAt);
  return email ? all.filter(b => (b.contact?.email || '').toLowerCase() === email.toLowerCase()) : all;
}

module.exports = { save, get, list };
