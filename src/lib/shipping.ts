/**
 * Shipping cost calculation.
 *
 * NOT a real carrier-rate integration (Shiprocket/DHL/FedEx/etc — that needs
 * live carrier API credentials and a negotiated rate card, neither of which
 * exist yet). This is a configurable per-country flat-rate table instead of
 * the previous single hardcoded US-centric number ($5.99 flat / free over
 * $50), so at least India (given the Patna/Bihar business context) and a
 * few other regions get sane defaults instead of a US rate applied globally.
 *
 * Swap `getShippingRateTable()` for a real carrier-rate API call when ready
 * — the call site in order.service.ts doesn't need to change, just this file.
 */

type ShippingRate = {
  flatCents: number;
  freeAboveCents: number | null; // null = never free regardless of order size
};

const DEFAULT_RATE: ShippingRate = { flatCents: 599, freeAboveCents: 5000 };

const RATE_TABLE: Record<string, ShippingRate> = {
  IN: { flatCents: 6900, freeAboveCents: 150000 }, // ₹69 flat, free above ₹1500
  US: { flatCents: 599, freeAboveCents: 5000 },
  GB: { flatCents: 450, freeAboveCents: 4000 },
  // Add more countries as the business expands; falls back to DEFAULT_RATE otherwise.
};

// Set FREE_SHIPPING=true in .env to waive delivery charges storewide,
// regardless of country or order size, without touching the rate table
// above — flip it back to remove/unset to restore normal rates instantly.
// Read inside the function (not cached at module load) so it reflects the
// current env at call time — matters for tests and for any environment
// where the var might be set after the module first loads.

/** Returns the shipping cost in cents for a given ISO 3166-1 alpha-2 country code and subtotal (cents). */
export function calculateShippingCents(countryCode: string, subtotalCents: number): number {
  if (process.env.FREE_SHIPPING === "true") return 0;

  const rate = RATE_TABLE[countryCode.toUpperCase()] ?? DEFAULT_RATE;
  if (rate.freeAboveCents !== null && subtotalCents >= rate.freeAboveCents) {
    return 0;
  }
  return rate.flatCents;
}
