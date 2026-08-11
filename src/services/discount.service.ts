import { Prisma, PrismaClient } from "@prisma/client";
import { AppError } from "../lib/errors";
import { toCents } from "../lib/money";

type TxClient = Prisma.TransactionClient | PrismaClient;

/**
 * Validates a discount code against a cart subtotal (cents) and category/product
 * membership, and returns the discount amount in cents. Throws AppError on any
 * invalid/expired/exhausted code rather than silently ignoring it.
 *
 * Per-user usage is checked against the DiscountRedemption table (one row per
 * order that successfully used a code), not inferred from Order rows, since a
 * user could have multiple orders unrelated to any discount.
 */
export async function validateAndComputeDiscount(
  db: TxClient,
  code: string,
  userId: string,
  subtotalCents: number,
  cartCategoryIds: string[],
  cartProductIds: string[]
): Promise<{ discountId: string; discountCents: number }> {
  const discount = await db.discountCode.findUnique({ where: { code } });

  if (!discount || !discount.isActive) {
    throw AppError.badRequest("Discount code is invalid");
  }
  const now = new Date();
  if (now < discount.validFrom || now > discount.validUntil) {
    throw AppError.badRequest("Discount code has expired or is not yet active");
  }
  if (discount.usageLimitGlobal !== null && discount.usageCount >= discount.usageLimitGlobal) {
    throw AppError.badRequest("Discount code usage limit reached");
  }
  if (discount.minOrderAmount !== null && subtotalCents < discount.minOrderAmount) {
    throw AppError.badRequest(`Minimum order amount not met for this discount`);
  }
  if (discount.usageLimitPerUser !== null) {
    const userRedemptions = await db.discountRedemption.count({
      where: { discountCodeId: discount.id, userId },
    });
    if (userRedemptions >= discount.usageLimitPerUser) {
      throw AppError.badRequest("You have already used this discount code the maximum number of times");
    }
  }
  if (
    discount.applicableCategories.length > 0 &&
    !cartCategoryIds.some((c) => discount.applicableCategories.includes(c))
  ) {
    throw AppError.badRequest("Discount code is not applicable to items in this cart");
  }
  if (
    discount.applicableProducts.length > 0 &&
    !cartProductIds.some((p) => discount.applicableProducts.includes(p))
  ) {
    throw AppError.badRequest("Discount code is not applicable to items in this cart");
  }

  let discountCents: number;
  if (discount.type === "PERCENTAGE") {
    discountCents = Math.floor((subtotalCents * toCents(discount.value)) / 100 / 100);
  } else {
    discountCents = toCents(discount.value);
  }
  if (discount.maxDiscountAmount !== null) {
    discountCents = Math.min(discountCents, discount.maxDiscountAmount);
  }
  discountCents = Math.min(discountCents, subtotalCents); // never exceed subtotal

  return { discountId: discount.id, discountCents };
}

/**
 * Increments the global usage counter and records a redemption row tied to
 * the order, so subsequent per-user limit checks are accurate. Must be called
 * inside the same transaction as order creation — the unique constraint on
 * DiscountRedemption.orderId also prevents a code from being double-applied
 * to the same order under retry.
 */
export async function recordDiscountRedemption(
  db: TxClient,
  discountId: string,
  userId: string,
  orderId: string
) {
  await db.discountCode.update({
    where: { id: discountId },
    data: { usageCount: { increment: 1 } },
  });
  await db.discountRedemption.create({
    data: { discountCodeId: discountId, userId, orderId },
  });
}

/** Reverses a redemption (e.g. on order cancellation) so the code becomes usable again. */
export async function reverseDiscountRedemption(db: TxClient, orderId: string) {
  const redemption = await db.discountRedemption.findUnique({ where: { orderId } });
  if (!redemption) return;

  await db.discountCode.update({
    where: { id: redemption.discountCodeId },
    data: { usageCount: { decrement: 1 } },
  });
  await db.discountRedemption.delete({ where: { orderId } });
}
