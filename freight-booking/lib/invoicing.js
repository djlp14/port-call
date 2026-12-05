/**
 * Carrier invoicing.
 *
 * In the real model, the shipping line bills for its freight through its
 * own invoicing system (typically to the platform as freight forwarder of
 * record, or directly to the customer). This module produces the per-booking
 * carrier invoice — itemized, with the line's reference, due terms and
 * payables tracking — so the platform's books are complete:
 *
 *   Customer pays PortCall (card)  =  carrier total + booking fee
 *   PortCall owes the carrier      =  carrier total (the payable)
 *   PortCall keeps                 =  booking fee
 */
const crypto = require('crypto');

const TERMS_DAYS = { ocean: 30, air: 14, truck: 14 };

function issueCarrierInvoice(booking) {
  const q = booking.quote;
  const issuedAt = Date.now();
  const termsDays = TERMS_DAYS[q.mode] || 30;
  return {
    invoiceNumber: `${q.carrierId.toUpperCase().slice(0, 3)}-INV-${String(Math.abs(crypto.randomBytes(3).readUIntBE(0, 3)) % 900000 + 100000)}`,
    carrierId: q.carrierId,
    carrierName: q.carrierName,
    bookingRef: booking.bookingRef,
    issuedAt,
    dueAt: issuedAt + termsDays * 86400e3,
    termsDays,
    currency: 'USD',
    lines: [
      { description: `${q.service} — ${q.originCode} → ${q.destCode}`, amount: q.amount },
      ...q.surcharges.map(s => ({ description: s.name, amount: s.amount })),
    ],
    totalUsd: q.carrierTotal,
    status: 'payable',          // payable → paid
    settledBy: null,            // 'customer_collection' | 'platform'
    note: `Billed by ${q.carrierName} through its normal invoicing. Settled from customer collection held by PortCall.`,
  };
}

function settleCarrierInvoice(invoice, method) {
  invoice.status = 'paid';
  invoice.settledBy = method;
  invoice.settledAt = Date.now();
  return invoice;
}

module.exports = { issueCarrierInvoice, settleCarrierInvoice };
