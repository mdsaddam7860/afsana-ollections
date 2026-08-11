import { describe, it, expect } from "vitest";
import { toCents, fromCents } from "../lib/money";

describe("money helpers", () => {
  it("converts decimal dollars to integer cents", () => {
    expect(toCents(18.0)).toBe(1800);
    expect(toCents("9.99")).toBe(999);
    expect(toCents(0.1)).toBe(10);
  });

  it("converts cents back to a fixed 2-decimal string", () => {
    expect(fromCents(1800)).toBe("18.00");
    expect(fromCents(999)).toBe("9.99");
  });
});
