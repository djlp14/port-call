# PortCall — multi-modal freight booking platform

A working prototype of a booking site where the customer fills one shipment
request, the platform fans it out to every connected shipping line / airline /
trucker through their booking APIs, and the customer books the best offer
directly with the carrier — no emails or phone calls.

## Run it

```bash
node server.js
# → http://localhost:3000
```

No dependencies, no build step. Node 18+ only.

## The flow

1. **Request** — customer picks a mode (ocean / air / truck), lane, equipment
   type, weight, volume, commodity.
2. **RFQ fan-out** — `POST /api/quote` sends the request to every carrier in
   parallel. Carriers that don't serve the lane return no offer.
3. **Compare** — the site shows each line's price, transit time, ETD/ETA,
   surcharge breakdown, and on-time record. The lowest total is tagged.
4. **Book** — the customer enters contact details; `POST /api/booking`
   re-prices against the line's current offer and calls the carrier's
   `book()` adapter, which returns a carrier-style booking number, vessel /
   flight / truck assignment, and confirmation status.
5. **Confirm & track** — a booking confirmation "document" with milestone
   timeline; `GET /api/bookings` lists everything booked.

## Connecting real carriers

Each carrier in `lib/carriers.js` implements one interface:

```js
meta()                    // { id, name, modes, serviceTypes, onTimePct }
async quote(request)      // → Quote | null
async book(quote, cargo, contact)  // → { status, bookingRef, carrierBookingRef, eta, vessel, terminal, message }
async track(bookingRef)
```

The included carriers (Meridian Container Line, Pacific Gateway Lines, Blue
Anchor Shipping, SkyBridge Cargo, RoadRunner Freightways) are simulators with
seeded, deterministic pricing — but a real connector (Maersk Ship API, INTTRA,
project44, an airline cargo API, etc.) only needs to implement the same three
methods and register itself in the `CARRIERS` array. Nothing else in the app
changes.

`POST /api/webhook/carrier/:carrierId` accepts carrier status callbacks
(`{ bookingRef, status, note }`), matching how production carrier APIs push
updates.

## Platform revenue — the booking fee

Every quote includes a **PortCall booking fee**: 2.5% of the carrier total,
with a $25 minimum. It's shown transparently in the quote breakdown and on
the booking confirmation, and it's the website's revenue. `GET /api/revenue`
reports the totals — fees earned, fees refunded on cancellations, and a
breakdown by carrier.

## Payments, payouts & carrier invoicing

The money flow: the customer pays **PortCall** by card for the full total
(carrier charges + booking fee); PortCall settles the carrier's invoice and
keeps the fee.

- **Payments** — `lib/payments.js`. With `STRIPE_SECRET_KEY` set, bookings
  redirect to a real Stripe Checkout session (card payments, refunds via the
  Stripe REST API — no SDK needed). Without a key it runs a self-contained
  demo checkout (`/pay-demo.html`, test card 4242 4242 4242 4242) with the
  identical flow and records. Bookings sit in `awaiting_payment` until the
  payment is captured, then flip to `confirmed`.
- **Payouts (withdrawals)** — collected funds land in your Stripe balance.
  Set the payout schedule in Stripe Dashboard → Balance → Payouts (daily/
  weekly/monthly) and Stripe transfers to your registered bank account
  automatically; "Pay out instantly" exists in supported countries.
  `GET /api/payouts` reports collected / pending / platform earnings.
- **Carrier invoicing** — `lib/invoicing.js` issues an itemized invoice per
  booking for what the line bills through its normal invoicing (net 30 for
  ocean, net 14 air/truck), settled from the customer's collection on
  payment and released on cancellation. `GET /api/booking/:id/invoice`.

Cancellations after payment refund the customer automatically (minus any
carrier cancellation fee) and release the carrier payable.

## Accounts — email login & saved bookings

Customers log in with just an email address (magic code, no password):
they enter their email, receive a 6-digit code, and stay logged in for
30 days via an HttpOnly session cookie. Bookings placed while logged in
are saved to that email and appear under **My bookings** on every future
visit — across devices and server restarts (bookings and sessions persist
to `data/*.json`; swap `lib/store.js` for a database in production).

- With no mail provider configured (demo), the login code is shown in the
  dialog so the flow is testable end to end.
- For production, set `SENDGRID_API_KEY` (or wire SMTP in `lib/auth.js`) and
  the code is sent by email instead — the API stops returning it.
- Endpoints: `POST /api/auth/request`, `POST /api/auth/verify`,
  `GET /api/auth/me`, `POST /api/auth/logout`.

## Admin — manage bookings, revenue & withdrawals

A provisioned admin account ships with the platform:

- Email: `admin@portcall.io` · Password: `portcall-admin`
- Override with `ADMIN_EMAIL` / `ADMIN_PASSWORD` env vars (change these
  before going live).

The admin logs in via **Log in → "Log in as admin instead"** (email +
password, unlike customers' magic codes) and gets the Admin dashboard:

- **All bookings** across every customer, with reference, email, carrier,
  route, payment status, and the fee each one earned — searchable, and any
  booking can be cancelled (paid customers are auto-refunded, carrier
  payables released).
- **Revenue** — totals for fees earned, collected, owed to carriers,
  refunded, plus per-booking and per-carrier breakdowns.
- **Withdrawals** — "Withdraw earnings" pays the available balance
  (fees earned minus already-withdrawn amounts) to the registered bank
  account. With a Stripe key this creates a real Stripe payout; in demo
  mode it's recorded and completed instantly. Withdrawal history is kept
  and overdraws are blocked.

Admin endpoints: `POST /api/admin/login`, `GET /api/admin/bookings`,
`GET /api/admin/revenue`, `POST /api/admin/withdraw`,
`POST /api/admin/force-cancel`. All require an admin session.

## Structure

```
server.js           HTTP server + API routes (zero dependencies)
lib/carriers.js     Carrier adapter layer + simulated carriers
lib/store.js        In-memory booking store (swap for Postgres)
public/             Frontend (vanilla HTML/CSS/JS)
```

## Notes

- Pricing is deterministic per (lane, cargo, day) so quotes are stable within
  a session but differ across carriers — like real differential pricing.
- Roughly 7% of ocean bookings return `pending_acceptance` instead of
  `confirmed`, to exercise that production state in the UI.
- The booking store is in-memory; restart clears it.
