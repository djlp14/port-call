/**
 * Payment gateway layer — Stripe Checkout.
 *
 * Two modes:
 *  - "stripe": real Stripe Checkout sessions via the Stripe REST API.
 *    Set STRIPE_SECRET_KEY (sk_test_... or sk_live_...). No SDK needed —
 *    the gateway talks to Stripe's REST API with fetch (Node 18+).
 *  - "demo":  self-contained simulated checkout, used when no key is set.
 *    The flow, states and records are identical; only the money movement
 *    is simulated. Test card 4242 4242 4242 4242, any future expiry/CVC.
 *
 * Payouts (Stripe Connect / Dashboard):
 *  In stripe mode the operator enables payouts in the Stripe Dashboard
 *  (Balance → Payouts → schedule: daily/weekly/monthly) and Stripe pays
 *  the collected balance to the registered bank account automatically.
 *  GET /api/payouts reports the collected balance eligible for payout.
 */
const crypto = require('crypto');

const STRIPE_API = 'https://api.stripe.com/v1';
const SECRET_KEY = process.env.STRIPE_SECRET_KEY || '';

const mode = SECRET_KEY ? 'stripe' : 'demo';

/* ---------------- Stripe REST helper ---------------- */

async function stripeRequest(endpoint, params) {
  const body = new URLSearchParams(params).toString();
  const res = await fetch(`${STRIPE_API}${endpoint}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  const data = await res.json();
  if (!res.ok) {
    const msg = data.error ? `${data.error.type}: ${data.error.message}` : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

/* ---------------- checkout session / payment intent ---------------- */

/**
 * Create a payment for a booking attempt.
 * Returns { paymentId, mode, checkoutUrl, amountUsd } — the frontend
 * redirects to checkoutUrl (Stripe-hosted page, or the built-in demo one).
 */
async function createPayment({ amountUsd, description, customerEmail, successUrl, cancelUrl }) {
  if (mode === 'stripe') {
    const session = await stripeRequest('/checkout/sessions', {
      mode: 'payment',
      'payment_method_types[0]': 'card',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': Math.round(amountUsd * 100),
      'line_items[0][price_data][product_data][name]': description,
      'line_items[0][quantity]': 1,
      ...(customerEmail ? { customer_email: customerEmail } : {}),
      success_url: successUrl,
      cancel_url: cancelUrl,
    });
    return {
      paymentId: session.id,
      mode,
      checkoutUrl: session.url,
      amountUsd,
      stripeSession: session.id,
    };
  }

  // demo mode — deterministic simulated payment record
  const paymentId = 'pi_demo_' + crypto.randomBytes(9).toString('hex');
  const params = new URLSearchParams({ payment: paymentId, amount: amountUsd });
  return {
    paymentId,
    mode,
    checkoutUrl: '/pay-demo.html?' + params.toString(),
    amountUsd,
  };
}

/**
 * After the customer returns from checkout, verify & capture the payment.
 * In stripe mode we confirm the session with Stripe (the webhook in
 * production does this asynchronously; polling keeps the prototype simple).
 */
async function confirmPayment(payment) {
  if (mode === 'stripe') {
    const session = await stripeRequestGet('/checkout/sessions/' + payment.stripeSession);
    if (session.payment_status !== 'paid') {
      return { paid: false, status: session.payment_status, message: 'Payment not completed yet.' };
    }
    return {
      paid: true,
      status: 'paid',
      chargeRef: session.payment_intent,
      paidAmountUsd: session.amount_total / 100,
      message: 'Card payment captured by Stripe.',
    };
  }
  // demo mode: payment was "confirmed" by the demo checkout page
  return payment.demoPaid
    ? { paid: true, status: 'paid', chargeRef: payment.paymentId, paidAmountUsd: payment.amountUsd, message: 'Demo payment captured (no real money moved).' }
    : { paid: false, status: 'unpaid', message: 'Demo payment not completed.' };
}

async function stripeRequestGet(endpoint) {
  const res = await fetch(`${STRIPE_API}${endpoint}`, {
    headers: { 'Authorization': `Bearer ${SECRET_KEY}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ? data.error.message : `HTTP ${res.status}`);
  return data;
}

/**
 * Refund a payment (used when a booking is cancelled).
 */
async function refundPayment(payment, amountUsd) {
  if (mode === 'stripe') {
    const params = { payment_intent: payment.chargeRef };
    if (amountUsd != null) params.amount = Math.round(amountUsd * 100);
    const refund = await stripeRequest('/refunds', params);
    return { refunded: true, refundRef: refund.id, refundedUsd: refund.amount / 100 };
  }
  return { refunded: true, refundRef: 're_demo_' + crypto.randomBytes(6).toString('hex'), refundedUsd: amountUsd ?? payment.amountUsd };
}

/* ---------------- payouts (Stripe Connect / Dashboard) ---------------- */

/**
 * Report the collected balance available for payout to the operator's bank.
 * In stripe mode this queries Stripe Balance; the actual bank transfer is
 * scheduled in the Dashboard (Balance → Payouts) — daily/weekly/monthly.
 */
async function payoutStatus(ledger, withdrawals = []) {
  let stripe = null;
  if (mode === 'stripe') {
    try {
      const res = await fetch(`${STRIPE_API}/balance`, { headers: { 'Authorization': `Bearer ${SECRET_KEY}` } });
      const bal = await res.json();
      const available = bal.available?.find(b => b.currency === 'usd');
      const pending = bal.pending?.find(b => b.currency === 'usd');
      stripe = {
        availableUsd: available ? available.amount / 100 : 0,
        pendingUsd: pending ? pending.amount / 100 : 0,
        bankAccountLast4: null, // visible in Dashboard → Payouts
        payoutSchedule: 'configured in Stripe Dashboard → Balance → Payouts',
      };
    } catch (e) {
      stripe = { error: e.message };
    }
  }
  const withdrawnUsd = withdrawals.filter(w => w.status === 'completed' || w.status === 'paid').reduce((s, w) => s + w.amountUsd, 0);
  const processingUsd = withdrawals.filter(w => w.status === 'processing' || w.status === 'in_transit').reduce((s, w) => s + w.amountUsd, 0);
  const earningsUsd = Math.round((ledger.collectedUsd - ledger.refundedUsd - Math.max(0, ledger.carrierPayablesUsd)) * 100) / 100;
  return {
    mode,
    collectedUsd: Math.round(ledger.collectedUsd * 100) / 100,
    refundedUsd: Math.round(ledger.refundedUsd * 100) / 100,
    netUsd: Math.round((ledger.collectedUsd - ledger.refundedUsd) * 100) / 100,
    carrierPayablesUsd: Math.round(ledger.carrierPayablesUsd * 100) / 100,
    platformEarningsUsd: earningsUsd,
    withdrawnUsd: Math.round(withdrawnUsd * 100) / 100,
    processingUsd: Math.round(processingUsd * 100) / 100,
    availableToWithdrawUsd: Math.round((earningsUsd - withdrawnUsd - processingUsd) * 100) / 100,
    withdrawals,
    stripe,
    howToWithdraw: mode === 'stripe'
      ? 'Admin → Withdraw triggers a Stripe payout to your registered bank account. Dashboard → Balance → Payouts shows status and schedule.'
      : 'Demo mode: no real money is collected. Add STRIPE_SECRET_KEY to collect real card payments, then withdraw from the Admin dashboard.',
  };
}

module.exports = { createPayment, confirmPayment, refundPayment, payoutStatus, mode };
