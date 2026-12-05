/**
 * Carrier adapter layer.
 *
 * Each shipping line / airline / trucker implements a common interface:
 *   meta()                    -> { id, name, modes, serviceTypes, regions }
 *   async quote(request)      -> Quote | null   (null = doesn't serve this lane)
 *   async book(quote, cargo)  -> BookingResult
 *   async track(bookingRef)   -> TrackEvent[]
 *
 * In production, `quote`/`book` would call the carrier's real API
 * (e.g. Maersk Ship / MSC / CMA CGM / project44 / INTTRA) using stored
 * API credentials. Here each connector ships with a deterministic
 * simulator so the full flow — RFQ → quotes → booking → confirmation —
 * works end to end without live contracts.
 */
const crypto = require('crypto');

function seedFrom(str) {
  const h = crypto.createHash('sha256').update(str).digest();
  return h.readUInt32BE(0);
}

// Small seeded PRNG so quotes are stable per (lane, cargo, date) but vary
// across carriers — mimics real differential pricing.
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bookingNumber(prefix, seedStr) {
  const rnd = mulberry32(seedFrom(seedStr));
  let digits = '';
  for (let i = 0; i < 8; i++) digits += Math.floor(rnd() * 10);
  return `${prefix}-${digits}`;
}

const PORTS = {
  // UN/LOCODE-style codes for the demo network
  MNL: { name: 'Manila', country: 'PH', lat: 14.6, lon: 121.0 },
  HKG: { name: 'Hong Kong', country: 'HK', lat: 22.3, lon: 114.2 },
  SIN: { name: 'Singapore', country: 'SG', lat: 1.29, lon: 103.85 },
  SHA: { name: 'Shanghai', country: 'CN', lat: 31.2, lon: 121.5 },
  BUS: { name: 'Busan', country: 'KR', lat: 35.1, lon: 129.04 },
  LAX: { name: 'Los Angeles', country: 'US', lat: 33.7, lon: -118.26 },
  NYC: { name: 'New York', country: 'US', lat: 40.67, lon: -74.04 },
  RTM: { name: 'Rotterdam', country: 'NL', lat: 51.9, lon: 4.48 },
  DXB: { name: 'Dubai', country: 'AE', lat: 25.27, lon: 55.3 },
  SYD: { name: 'Sydney', country: 'AU', lat: -33.86, lon: 151.2 },
};

const AIRPORTS = {
  MNL: { name: 'Ninoy Aquino Intl', city: 'Manila' },
  HKG: { name: 'Hong Kong Intl', city: 'Hong Kong' },
  SIN: { name: 'Changi', city: 'Singapore' },
  NRT: { name: 'Narita', city: 'Tokyo' },
  LAX: { name: 'Los Angeles Intl', city: 'Los Angeles' },
  FRA: { name: 'Frankfurt am Main', city: 'Frankfurt' },
  DXB: { name: 'Dubai Intl', city: 'Dubai' },
  SYD: { name: 'Kingsford Smith', city: 'Sydney' },
};

function haversineKm(a, b) {
  const R = 6371, toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/* ------------------------------------------------------------------ */
/*  OCEAN CARRIERS                                                     */
/* ------------------------------------------------------------------ */

class OceanCarrier {
  constructor(opts) {
    Object.assign(this, opts);
  }

  meta() {
    return { id: this.id, name: this.name, modes: ['ocean'], serviceTypes: ['FCL', 'LCL'], headquarter: this.hq, onTimePct: this.onTimePct };
  }

  serves(origin, dest) {
    return !!PORTS[origin] && !!PORTS[dest] && origin !== dest;
  }

  transitDays(origin, dest, rnd) {
    const base = haversineKm(PORTS[origin], PORTS[dest]) / 400; // ~16 kn avg
    return Math.max(3, Math.round(base * (1 + (rnd() - 0.4) * 0.25)) + this.transitBias);
  }

  async quote(request) {
    const { origin, destination, mode, cargo } = request;
    if (mode !== 'ocean' || !this.serves(origin, destination)) return null;

    const seedStr = `${this.id}|${origin}|${destination}|${cargo.containerType}|${new Date().toISOString().slice(0, 10)}`;
    const rnd = mulberry32(seedFrom(seedStr));

    const transit = this.transitDays(origin, destination, rnd);
    const isFCL = cargo.containerType !== 'LCL';
    const containerFactor = { '20GP': 1.0, '40GP': 1.55, '40HC': 1.62, 'LCL': 0 }[cargo.containerType] || 1.5;

    const km = haversineKm(PORTS[origin], PORTS[destination]);
    const baseUsd = isFCL ? 480 + km * 0.011 : (cargo.weightKg / 1000) * (95 + km * 0.004);
    const rate = Math.round((baseUsd * containerFactor * this.priceFactor + rnd() * 60) * 100) / 100;

    const validUntil = new Date(Date.now() + 72 * 3600e3).toISOString();
    return {
      quoteId: `Q-${this.code}-${seedFrom(seedStr).toString(36).toUpperCase().slice(0, 6)}`,
      carrierId: this.id,
      carrierName: this.name,
      mode: 'ocean',
      service: isFCL ? `${this.serviceName} (FCL)` : `${this.serviceName} (LCL)`,
      originPort: PORTS[origin].name, originCode: origin,
      destPort: PORTS[destination].name, destCode: destination,
      transitDays: transit,
      etd: new Date(Date.now() + (2 + Math.floor(rnd() * 4)) * 86400e3).toISOString().slice(0, 10),
      eta: null, // filled below
      currency: 'USD',
      amount: rate,
      surcharges: [
        { name: 'BAF (bunker adjustment)', amount: Math.round(rate * (0.08 + rnd() * 0.05)) },
        { name: 'THC (terminal handling)', amount: Math.round(isFCL ? 165 + rnd() * 60 : 45 + rnd() * 25) },
        { name: 'Documentation fee', amount: 65 },
      ],
      freeDays: 14,
      validUntil,
      onTimePct: this.onTimePct,
    };
  }

  async book(quote, cargo, contact) {
    // Simulated latency + occasional processing states, like a real API
    await new Promise(r => setTimeout(r, 400 + Math.random() * 600));
    const seed = `${quote.quoteId}|${contact.email}`;
    const rnd = mulberry32(seedFrom(seed));
    // ~7% chance the line comes back "pending carrier acceptance"
    const status = rnd() < 0.93 ? 'confirmed' : 'pending_acceptance';
    const ref = bookingNumber(this.bkgPrefix, seed);
    const eta = new Date(Date.parse(quote.etd) + quote.transitDays * 86400e3).toISOString().slice(0, 10);
    return {
      status,
      bookingRef: ref,
      carrierBookingRef: `${this.code}${ref.split('-')[1]}`,
      eta,
      vessel: status === 'confirmed' ? this.vessels[Math.floor(rnd() * this.vessels.length)] : null,
      terminal: this.terminal,
      message: status === 'confirmed'
        ? `Space confirmed on ${this.serviceName}. Booking issued by ${this.name} e-booking.`
        : `${this.name} received the request — awaiting carrier space acceptance (usually < 4 h).`,
    };
  }

  async track(bookingRef, eta) {
    const milestones = [
      { code: 'BK', label: 'Booking confirmed', offsetH: 0 },
      { code: 'GR', label: 'Empty container released', offsetH: 18 },
      { code: 'GP', label: 'Gate-in at origin terminal', offsetH: 30 },
      { code: 'LS', label: 'Loaded on vessel / departed', offsetH: 40 },
      { code: 'TS', label: 'In transit', offsetH: null },
      { code: 'DL', label: 'Discharged at destination', offsetH: null },
      { code: 'OD', label: 'Out for delivery', offsetH: null },
      { code: 'DLV', label: 'Delivered', offsetH: null },
    ];
    return milestones;
  }

  /**
   * Cancel a booking with the carrier's API.
   * Free cancellation up to 48 h before ETD; afterwards a fee may apply,
   * and cargo already loaded ("In transit") can no longer be cancelled.
   */
  async cancel(booking) {
    await new Promise(r => setTimeout(r, 250 + Math.random() * 350));
    const hoursToEtd = (Date.parse(booking.quote.etd) - Date.now()) / 3600e3;
    if (hoursToEtd < 0) {
      return { ok: false, status: booking.status, cancellationRef: null,
        feeUsd: null,
        message: `${this.name} cannot cancel — the shipment has already departed (ETD ${booking.quote.etd}). Contact the line's customer service for a cargo recovery request.` };
    }
    const fee = hoursToEtd < 48 ? Math.round(booking.quote.total * 0.15) : 0;
    const seed = `${booking.bookingRef}|cancel`;
    return {
      ok: true,
      status: 'cancelled',
      cancellationRef: `${this.code}-CXL-${(Math.abs(seedFrom(seed)) % 90000 + 10000)}`,
      feeUsd: fee,
      message: fee
        ? `${this.name} cancelled the booking. Late-cancellation fee (15%): $${fee}, deducted from refund.`
        : `${this.name} cancelled the booking. Free of charge — cancelled more than 48 h before ETD.`,
    };
  }
}

class MeridianLine extends OceanCarrier {
  constructor() {
    super({
      id: 'meridian', code: 'MRD', bkgPrefix: 'MRD', name: 'Meridian Container Line',
      serviceName: 'Trans-Pacific Express', hq: 'Singapore', priceFactor: 1.0, transitBias: 0,
      onTimePct: 92, terminal: 'CT2, Manila International Container Terminal',
      vessels: ['MV Meridian Dawn', 'MV Meridian Tracer', 'MV Meridian Venture'],
    });
  }
}

class PacificGate extends OceanCarrier {
  constructor() {
    super({
      id: 'pacificgate', code: 'PGW', bkgPrefix: 'PGW', name: 'Pacific Gateway Lines',
      serviceName: 'Orient Loop 3', hq: 'Hong Kong', priceFactor: 0.86, transitBias: 2,
      onTimePct: 84, terminal: 'Berth 7, Manila South Harbor',
      vessels: ['PGW Kestrel', 'PGW Meridian Bay', 'PGW Ocean Arc'],
    });
  }
}

class BlueAnchor extends OceanCarrier {
  constructor() {
    super({
      id: 'blueanchor', code: 'BAN', bkgPrefix: 'BAN', name: 'Blue Anchor Shipping',
      serviceName: 'Asia–Europe Premier', hq: 'Rotterdam', priceFactor: 1.18, transitBias: -1,
      onTimePct: 96, terminal: 'CT5, Asian Terminal Inc.',
      vessels: ['BAN Northern Star', 'BAN Atlantic Hope'],
    });
  }
}

/* ------------------------------------------------------------------ */
/*  AIR CARRIER                                                        */
/* ------------------------------------------------------------------ */

class AirCarrier {
  meta() {
    return { id: 'skybridge', name: 'SkyBridge Cargo Airlines', modes: ['air'], serviceTypes: ['Air freight'], headquarter: 'Tokyo', onTimePct: 89 };
  }

  async quote(request) {
    const { origin, destination, mode, cargo } = request;
    const airportMap = { MNL: 'MNL', HKG: 'HKG', SIN: 'SIN', LAX: 'LAX', DXB: 'DXB', SYD: 'SYD', NYC: 'NRT', RTM: 'FRA', SHA: 'HKG', BUS: 'SIN' };
    const o = airportMap[origin], d = airportMap[destination];
    if (mode !== 'air' || !o || !d || o === d) return null;

    const seaPortLike = { ...PORTS, NRT: { lat: 35.77, lon: 140.39 }, FRA: { lat: 50.03, lon: 8.56 } };
    const seedStr = `skybridge|${o}|${d}|${cargo.weightKg}|${new Date().toISOString().slice(0, 10)}`;
    const rnd = mulberry32(seedFrom(seedStr));

    const km = haversineKm(seaPortLike[origin] || seaPortLike[o], seaPortLike[destination] || seaPortLike[d]);
    const chargeable = Math.max(cargo.weightKg, cargo.volumeM3 * 167); // IATA volumetric
    const amount = Math.round((90 + chargeable * (2.4 + km * 0.00018)) * 100) / 100;
    const transit = km > 6000 ? 2 : 1;

    return {
      quoteId: `Q-SBA-${seedFrom(seedStr).toString(36).toUpperCase().slice(0, 6)}`,
      carrierId: 'skybridge', carrierName: 'SkyBridge Cargo Airlines', mode: 'air',
      service: 'SkyBridge General Cargo',
      originPort: AIRPORTS[o].city + ' — ' + AIRPORTS[o].name, originCode: o,
      destPort: AIRPORTS[d].city + ' — ' + AIRPORTS[d].name, destCode: d,
      transitDays: transit,
      etd: new Date(Date.now() + (1 + Math.floor(rnd() * 2)) * 86400e3).toISOString().slice(0, 10),
      eta: null,
      currency: 'USD',
      amount,
      surcharges: [
        { name: 'Fuel surcharge (FSC)', amount: Math.round(chargeable * 0.55) },
        { name: 'Security fee', amount: 18 },
        { name: 'AWB fee', amount: 35 },
      ],
      freeDays: 2,
      validUntil: new Date(Date.now() + 24 * 3600e3).toISOString(),
      onTimePct: 89,
    };
  }

  async book(quote, cargo, contact) {
    await new Promise(r => setTimeout(r, 300 + Math.random() * 400));
    const seed = `${quote.quoteId}|${contact.email}`;
    return {
      status: 'confirmed',
      bookingRef: bookingNumber('SBA', seed),
      carrierBookingRef: `618-${Math.abs(seedFrom(seed)) % 10000000}`,
      eta: new Date(Date.parse(quote.etd) + quote.transitDays * 86400e3).toISOString().slice(0, 10),
      vessel: 'Flight SB-2' + (Math.abs(seedFrom(seed)) % 90 + 10),
      terminal: 'Cargo Terminal 1, ' + quote.destPort.split(' — ')[0],
      message: 'AWB slot confirmed. Air waybill will be issued at tender.',
    };
  }

  async cancel(booking) {
    await new Promise(r => setTimeout(r, 200 + Math.random() * 250));
    const hoursToEtd = (Date.parse(booking.quote.etd) - Date.now()) / 3600e3;
    if (hoursToEtd < 0) {
      return { ok: false, status: booking.status, cancellationRef: null, feeUsd: null,
        message: 'SkyBridge cannot cancel — the shipment has already been tendered. Contact cargo customer service.' };
    }
    const fee = Math.round(booking.quote.total * 0.05);
    const seed = `${booking.bookingRef}|cancel`;
    return {
      ok: true,
      status: 'cancelled',
      cancellationRef: `SBA-CXL-${(Math.abs(seedFrom(seed)) % 90000 + 10000)}`,
      feeUsd: fee,
      message: `SkyBridge cancelled the AWB booking. Cancellation fee (5%): $${fee}.`,
    };
  }

  async track() { return []; }
}

/* ------------------------------------------------------------------ */
/*  TRUCKING CARRIER                                                   */
/* ------------------------------------------------------------------ */

class TruckCarrier {
  meta() {
    return { id: 'roadrunner', name: 'RoadRunner Freightways', modes: ['truck'], serviceTypes: ['FTL', 'LTL'], headquarter: 'Manila', onTimePct: 87 };
  }

  async quote(request) {
    const { origin, destination, mode, cargo } = request;
    if (mode !== 'truck' || !PORTS[origin] || !PORTS[destination]) return null;
    const seedStr = `roadrunner|${origin}|${destination}|${cargo.weightKg}|${new Date().toISOString().slice(0, 10)}`;
    const rnd = mulberry32(seedFrom(seedStr));

    const km = Math.round(haversineKm(PORTS[origin], PORTS[destination]) * 1.25); // road factor
    if (km > 4000) return null; // regional trucker only
    const ftl = cargo.weightKg > 6000 || cargo.containerType === '40GP' || cargo.containerType === '40HC';
    const amount = Math.round((ftl ? 220 + km * 0.9 : 85 + km * 0.35) * (1 + (rnd() - 0.5) * 0.1) * 100) / 100;
    const transit = Math.max(1, Math.ceil(km / 550));

    return {
      quoteId: `Q-RRF-${seedFrom(seedStr).toString(36).toUpperCase().slice(0, 6)}`,
      carrierId: 'roadrunner', carrierName: 'RoadRunner Freightways', mode: 'truck',
      service: ftl ? 'Full truckload (FTL)' : 'Less-than-truckload (LTL)',
      originPort: PORTS[origin].name, originCode: origin,
      destPort: PORTS[destination].name, destCode: destination,
      transitDays: transit,
      etd: new Date(Date.now() + 86400e3).toISOString().slice(0, 10),
      eta: null,
      currency: 'USD',
      amount,
      surcharges: [{ name: 'Toll & fuel adjustment', amount: Math.round(km * 0.12) }],
      freeDays: 0,
      validUntil: new Date(Date.now() + 48 * 3600e3).toISOString(),
      onTimePct: 87,
    };
  }

  async book(quote, cargo, contact) {
    await new Promise(r => setTimeout(r, 200 + Math.random() * 300));
    const seed = `${quote.quoteId}|${contact.email}`;
    return {
      status: 'confirmed',
      bookingRef: bookingNumber('RRF', seed),
      carrierBookingRef: `WAYBILL ${Math.abs(seedFrom(seed)) % 900000 + 100000}`,
      eta: new Date(Date.parse(quote.etd) + quote.transitDays * 86400e3).toISOString().slice(0, 10),
      vessel: 'Truck unit #' + (Math.abs(seedFrom(seed)) % 400 + 100),
      terminal: 'RoadRunner cross-dock, ' + quote.destPort,
      message: 'Truck assigned. Driver details sent 12 h before pickup.',
    };
  }

  async cancel(booking) {
    await new Promise(r => setTimeout(r, 150 + Math.random() * 200));
    const hoursToEtd = (Date.parse(booking.quote.etd) - Date.now()) / 3600e3;
    if (hoursToEtd < 0) {
      return { ok: false, status: booking.status, cancellationRef: null, feeUsd: null,
        message: 'RoadRunner cannot cancel — the truck is already en route. Contact dispatch.' };
    }
    const seed = `${booking.bookingRef}|cancel`;
    return {
      ok: true,
      status: 'cancelled',
      cancellationRef: `RRF-CXL-${(Math.abs(seedFrom(seed)) % 90000 + 10000)}`,
      feeUsd: 0,
      message: 'RoadRunner cancelled the booking and released the truck. No charge.',
    };
  }

  async track() { return []; }
}

/* ------------------------------------------------------------------ */

const CARRIERS = [
  new MeridianLine(),
  new PacificGate(),
  new BlueAnchor(),
  new AirCarrier(),
  new TruckCarrier(),
];

/**
 * Fan-out an RFQ to every carrier that serves the lane, in parallel.
 * Returns quotes sorted by total landed price.
 */
async function requestQuotes(request) {
  const results = await Promise.all(CARRIERS.map(async (c) => {
    try {
      const q = await c.quote(request);
      if (!q) return null;
      q.carrierTotal = Math.round((q.amount + q.surcharges.reduce((s, x) => s + x.amount, 0)) * 100) / 100;
      // Platform booking fee — PortCall's revenue on the shipment.
      // 2.5% of the carrier total, $25 minimum.
      q.platformFee = Math.round(Math.max(25, q.carrierTotal * 0.025) * 100) / 100;
      q.total = Math.round((q.carrierTotal + q.platformFee) * 100) / 100;
      q.eta = new Date(Date.parse(q.etd) + q.transitDays * 86400e3).toISOString().slice(0, 10);
      return q;
    } catch (e) {
      console.error(`[carrier ${c.id}] quote failed:`, e.message);
      return null;
    }
  }));
  return results.filter(Boolean).sort((a, b) => a.total - b.total);
}

function getCarrier(id) {
  return CARRIERS.find(c => (c.meta ? c.meta().id : c.id) === id);
}

module.exports = { CARRIERS, requestQuotes, getCarrier, PORTS };
