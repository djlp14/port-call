/**
 * In-memory booking store. Production would swap this for Postgres —
 * the rest of the app only touches this module.
 */
const bookings = new Map();

function save(booking) {
  bookings.set(booking.id, booking);
  return booking;
}

function get(id) {
  return bookings.get(id);
}

function list() {
  return [...bookings.values()].sort((a, b) => b.createdAt - a.createdAt);
}

module.exports = { save, get, list };
