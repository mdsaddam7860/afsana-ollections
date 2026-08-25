import { describe, it, expect, afterEach } from "vitest";
import { calculateShippingCents } from "../lib/shipping";

afterEach(() => {
  delete process.env.FREE_SHIPPING;
});

describe("calculateShippingCents", () => {
  it("charges the India flat rate below the India free-shipping threshold", () => {
    expect(calculateShippingCents("IN", 50000)).toBe(6900); // ₹500 subtotal, well under ₹1500 threshold
  });

  it("is free above the India threshold", () => {
    expect(calculateShippingCents("IN", 150000)).toBe(0); // exactly at threshold
    expect(calculateShippingCents("IN", 200000)).toBe(0);
  });

  it("is case-insensitive on country code", () => {
    expect(calculateShippingCents("in", 50000)).toBe(6900);
  });

  it("falls back to the default rate table entry for an unlisted country", () => {
    expect(calculateShippingCents("ZZ", 100)).toBe(599);
    expect(calculateShippingCents("ZZ", 10000)).toBe(0); // above default free threshold ($50)
  });

  it("applies the US rate correctly", () => {
    expect(calculateShippingCents("US", 100)).toBe(599);
    expect(calculateShippingCents("US", 5000)).toBe(0);
  });

  it("FREE_SHIPPING=true waives delivery charges regardless of country or order size", () => {
    process.env.FREE_SHIPPING = "true";
    expect(calculateShippingCents("IN", 100)).toBe(0); // would normally be 6900
    expect(calculateShippingCents("US", 100)).toBe(0); // would normally be 599
    expect(calculateShippingCents("ZZ", 100)).toBe(0); // unlisted country too
  });

  it("any value other than the exact string 'true' leaves normal rates in effect", () => {
    process.env.FREE_SHIPPING = "false";
    expect(calculateShippingCents("IN", 100)).toBe(6900);

    process.env.FREE_SHIPPING = "1"; // not the literal string "true" — doesn't count
    expect(calculateShippingCents("IN", 100)).toBe(6900);
  });
});
