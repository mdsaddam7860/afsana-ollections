import { redis } from "../lib/redis";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";

const RESERVATION_TTL_SECONDS = Number(process.env.STOCK_RESERVATION_TTL_SECONDS || 900); // 15 min

function reservationKey(variantId: string, reservationId: string) {
  return `stock_reservation:variant:${variantId}:${reservationId}`;
}

/**
 * Reserves stock for each cart line for the duration of checkout (default 15 min)
 * so a slow checkout can't lose the item to someone else, without permanently
 * decrementing real stock until payment succeeds. Available stock for display/
 * validation purposes = stockQuantity - sum(active reservations).
 *
 * This is a soft reservation: the authoritative oversell guard is still the
 * `SELECT ... FOR UPDATE` + decrement inside createOrder's transaction. The
 * Redis hold exists to give users a fair checkout window, not to replace the
 * DB-level lock.
 */
export async function reserveStockForCheckout(
  reservationId: string,
  items: Array<{ variantId: string; quantity: number }>
): Promise<void> {
  for (const item of items) {
    const variant = await prisma.productVariant.findUnique({ where: { id: item.variantId } });
    if (!variant) throw AppError.notFound(`Variant ${item.variantId} not found`);

    const reserved = await getReservedQuantity(item.variantId);
    const available = variant.stockQuantity - reserved;
    if (available < item.quantity) {
      throw AppError.conflict(
        `Only ${Math.max(available, 0)} of "${variant.variantName}" available right now`
      );
    }

    await redis.set(
      reservationKey(item.variantId, reservationId),
      String(item.quantity),
      "EX",
      RESERVATION_TTL_SECONDS
    );
  }
}

/** Sums all active (non-expired) reservation holds for a variant across in-flight checkouts. */
export async function getReservedQuantity(variantId: string): Promise<number> {
  const keys = await redis.keys(`stock_reservation:variant:${variantId}:*`);
  if (keys.length === 0) return 0;
  const values = await redis.mget(...keys);
  return values.reduce((sum, v) => sum + (v ? Number(v) : 0), 0);
}

/** Releases all reservation holds tied to a checkout attempt (on success, failure, or expiry cleanup). */
export async function releaseReservation(
  reservationId: string,
  items: Array<{ variantId: string }>
): Promise<void> {
  if (items.length === 0) return;
  const keys = items.map((i) => reservationKey(i.variantId, reservationId));
  await redis.del(...keys);
}
