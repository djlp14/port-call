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
