import { Decimal } from "@prisma/client/runtime/library";

/** Converts a DECIMAL(10,2) price (dollars) to integer cents. Never use floats for money. */
export function toCents(amount: Decimal | number | string): number {
  const d = new Decimal(amount as any);
  return d.mul(100).round().toNumber();
}

export function fromCents(cents: number): string {
  return (cents / 100).toFixed(2);
}
