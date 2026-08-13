import Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { toCents } from "../lib/money";
import { validateAndComputeDiscount, recordDiscountRedemption, reverseDiscountRedemption } from "./discount.service";
import { reserveStockForCheckout, releaseReservation } from "./stockReservation.service";
import { logger } from "../lib/logger";
import { v4 as uuid } from "uuid";
import type { OrderAddressInput } from "../schemas/orderAddress.schema";
import { calculateShippingCents } from "../lib/shipping";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
const TAX_RATE_PERCENT = Number(process.env.TAX_RATE_PERCENT || 8);

// This store operates in INR only. Currency is deliberately NOT a
// caller-supplied parameter anymore — it used to default to "usd" if the
// `currency` field didn't arrive as expected, which is exactly the kind of
// gap that lets a USD/INR mismatch sneak into a total that was computed
// entirely in rupees. Locking it to a single hardcoded constant removes
// that code path entirely: there is no longer any way for "usd" to reach
// the Stripe PaymentIntent call, because there is no variable to default.
const STORE_CURRENCY = "inr";

export type CreateOrderInput = {
  userId: string;
  shippingAddress: OrderAddressInput;
  billingAddress: OrderAddressInput;
  discountCode?: string;
  paymentMethod?: "CARD" | "UPI" | "COD";
};

export type CreateOrderResult = {
  orderId: string;
  clientSecret: string | null;
  totalAmount: number; // paise (smallest unit of INR) — see STORE_CURRENCY above
  paymentMethod: "CARD" | "UPI" | "COD";
};

/**
 * Full transactional checkout flow:
 *  a. Validate cart items and recalculate totals
 *  b. Verify stock with row locking (SELECT ... FOR UPDATE via Prisma raw inside the tx)
 *  c. Apply discount code (expiry, usage limits, min amount)
 *  d. Calculate tax
 *  e. Create order + order items
 *  f. Decrement variant stock
 *  g. Clear cart
 *  h. Create Stripe PaymentIntent — SKIPPED for COD (see paymentMethod below)
 *
 * Steps a-g run inside a single Prisma $transaction so a failure at any point
 * (e.g. insufficient stock discovered under lock) rolls back the whole operation.
 * The Stripe PaymentIntent is created AFTER the DB transaction commits, using the
 * now-durable order id as idempotency key — Stripe calls should never live inside
 * a DB transaction since they are slow, external, and not rollback-able.
 *
 * Currency: always STORE_CURRENCY ("inr"). totalAmount is computed purely as
 * subtotal + tax + shipping - discount, in paise, with NO multiplier, NO FX
 * lookup, and no conversion of any kind — the exact integer stored on the
 * order is the exact integer sent to Stripe as `amount`. If you ever see
 * Order.totalAmount and the Stripe charge disagree, or either doesn't equal
 * subtotal+taxAmount+shippingAmount-discountAmount exactly, something
 * OUTSIDE this function is touching the value — this function has no
 * currency-conversion code path left to cause it.
 *
 * paymentMethod:
 *  - CARD: standard Stripe card payment.
 *  - UPI: also goes through Stripe — Stripe's automatic_payment_methods
 *    (already enabled below) surfaces UPI automatically for INR/India-
 *    configured Stripe accounts. This is the SAME code path as CARD; the
 *    distinct enum value exists for record-keeping (which method the
 *    customer picked), not because the server does anything different.
 *    UPI will not appear as an option if currency isn't genuinely "inr" —
 *    locking STORE_CURRENCY above fixes that as a side effect.
 *  - COD: no Stripe call at all. Order goes straight to PROCESSING inside
 *    the transaction (there's no online payment to wait for — "PENDING"
 *    would be misleading since nothing is pending). paidAt stays null until
 *    an admin marks the order DELIVERED, at which point cash was actually
 *    collected — see the status-update route in order.routes.ts.
 */
export async function createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
  const { userId, shippingAddress, billingAddress, discountCode, paymentMethod = "CARD" } = input;
  const currency = STORE_CURRENCY;

  // Server-side enforcement of email verification, checked before anything
  // else (stock reservation, cart lookup). The frontend already blocks
  // checkout for unverified users, but that's a client-side gate anyone
  // calling the API directly can bypass — this is the actual enforcement.
  const user = await prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
  if (!user?.emailVerified) {
    throw AppError.forbidden("Please verify your email before placing an order");
  }

  // Reserve stock in Redis for the checkout window BEFORE opening the DB
  // transaction, so a slow client (e.g. entering payment details) doesn't lose
  // items to someone else mid-checkout. This is a soft hold on top of the hard
  // guarantee enforced by SELECT FOR UPDATE below; it's released in the
  // `finally` block regardless of outcome.
  const reservationId = uuid();
  const cartForReservation = await prisma.cart.findFirst({
    where: { userId },
    include: { items: true },
  });
  if (!cartForReservation || cartForReservation.items.length === 0) {
    throw AppError.badRequest("Cart is empty");
  }
  const reservationItems = cartForReservation.items.map((i) => ({
    variantId: i.variantId,
    quantity: i.quantity,
  }));
  await reserveStockForCheckout(reservationId, reservationItems);

  let orderId: string, totalAmount: number, subtotal: number, taxAmount: number, shippingAmount: number, discountAmount: number;
  try {
    ({ orderId, totalAmount, subtotal, taxAmount, shippingAmount, discountAmount } =
      await prisma.$transaction(
      async (tx) => {
        // a. Load cart with items
        const cart = await tx.cart.findFirst({
          where: { userId },
          include: { items: { include: { variant: { include: { product: true } } } } },
        });
        if (!cart || cart.items.length === 0) {
          throw AppError.badRequest("Cart is empty");
        }

        const variantIds = cart.items.map((i) => i.variantId);

        // b. Row-lock the variants being purchased to prevent concurrent oversell.
        // Prisma has no native SELECT FOR UPDATE, so it's issued as raw SQL inside
        // the transaction. Every id is a bound parameter via Prisma.sql/Prisma.join —
        // never string-interpolated — so this stays injection-safe.
        const lockedVariants = await tx.$queryRaw<
          Array<{ id: string; stock_quantity: number; is_active: boolean }>
        >(Prisma.sql`
          SELECT id, stock_quantity, is_active
          FROM product_variants
          WHERE id IN (${Prisma.join(variantIds)})
          FOR UPDATE
        `);

        const stockById = new Map(lockedVariants.map((v) => [v.id, v]));

        let subtotalCents = 0;
        const orderItemsData: Array<{
          variantId: string;
          productName: string;
          variantName: string;
          sku: string;
          unitPrice: number;
          quantity: number;
          totalPrice: number;
        }> = [];

        for (const item of cart.items) {
          const locked = stockById.get(item.variantId);
          if (!locked || !locked.is_active) {
            throw AppError.conflict(`Item "${item.variant.variantName}" is no longer available`);
          }
          if (locked.stock_quantity < item.quantity) {
            throw AppError.conflict(
              `Insufficient stock for "${item.variant.variantName}" (requested ${item.quantity}, available ${locked.stock_quantity})`
            );
          }
          const unitPrice =
            toCents(item.variant.product.basePrice) + toCents(item.variant.priceAdjustment);
          const totalPrice = unitPrice * item.quantity;
          subtotalCents += totalPrice;

          orderItemsData.push({
            variantId: item.variantId,
            productName: item.variant.product.name,
            variantName: item.variant.variantName,
            sku: item.variant.sku,
            unitPrice,
            quantity: item.quantity,
            totalPrice,
          });
        }

        // c. Discount code
        let discountCents = 0;
        let discountId: string | null = null;
        if (discountCode) {
          const categoryIds = cart.items.map((i) => i.variant.product.categoryId);
          const productIds = cart.items.map((i) => i.variant.productId);
          const result = await validateAndComputeDiscount(
            tx,
            discountCode,
            userId,
            subtotalCents,
            categoryIds,
            productIds
          );
          discountCents = result.discountCents;
          discountId = result.discountId;
        }

        // d. Tax (flat rate for MVP; swap for region-based lookup table later)
        const taxableAmount = subtotalCents - discountCents;
        const taxCents = Math.round((taxableAmount * TAX_RATE_PERCENT) / 100);

        // Shipping: per-country flat-rate table (see src/lib/shipping.ts) —
        // not a real carrier-rate API, but configurable per country instead
        // of a single hardcoded US-centric number.
        const shippingCents = calculateShippingCents(shippingAddress.country, subtotalCents);

        const totalCents = taxableAmount + taxCents + shippingCents;

        // e. Create order + order items. COD orders skip the online-payment
        // wait entirely — there's nothing to be "pending" on, so they go
        // straight to PROCESSING. CARD/UPI orders stay PENDING until the
        // Stripe PaymentIntent succeeds (see the webhook handler).
        const order = await tx.order.create({
          data: {
            userId,
            status: paymentMethod === "COD" ? "PROCESSING" : "PENDING",
            paymentMethod,
            totalAmount: totalCents,
            subtotal: subtotalCents,
            taxAmount: taxCents,
            shippingAmount: shippingCents,
            discountAmount: discountCents,
            currency,
            shippingAddress: shippingAddress as any,
            billingAddress: billingAddress as any,
            items: { create: orderItemsData },
          },
        });

        // f. Decrement stock (still inside the same lock/transaction)
        for (const item of cart.items) {
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { stockQuantity: { decrement: item.quantity }, version: { increment: 1 } },
          });
        }

        if (discountId) {
          await recordDiscountRedemption(tx, discountId, userId, order.id);
        }

        // g. Clear cart
        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });

        // Audit log for financial record creation
        await tx.auditLog.create({
          data: {
            tableName: "orders",
            recordId: order.id,
            action: "CREATE",
            newValues: { totalAmount: totalCents, status: order.status, paymentMethod },
            performedBy: userId,
          },
        });

        return {
          orderId: order.id,
          totalAmount: totalCents,
          subtotal: subtotalCents,
          taxAmount: taxCents,
          shippingAmount: shippingCents,
          discountAmount: discountCents,
        };
      },
      { isolationLevel: "Serializable" }
    ));
  } finally {
    // Release the soft reservation regardless of success/failure — real stock
    // has either been decremented (success) or nothing changed (failure), so
    // the temporary hold is no longer needed either way.
    await releaseReservation(reservationId, reservationItems);
  }

  // h. Create Stripe PaymentIntent AFTER commit — idempotency key tied to order id
  // means retried requests (e.g. client timeout + retry) won't double-charge.
  // COD orders skip this entirely: there's no Stripe payment to collect,
  // cash is collected on delivery instead.
  let clientSecret: string | null = null;
  if (paymentMethod !== "COD") {
    try {
      const intent = await stripe.paymentIntents.create(
        {
          amount: totalAmount,
          currency,
          metadata: { orderId },
          automatic_payment_methods: { enabled: true },
        },
        { idempotencyKey: `order_${orderId}_intent` }
      );
      clientSecret = intent.client_secret;

      await prisma.order.update({
        where: { id: orderId },
        data: { stripePaymentIntentId: intent.id },
      });
    } catch (err) {
      logger.error({ err, orderId }, "Failed to create Stripe PaymentIntent for order");
      // Order remains PENDING with no payment intent; a retry endpoint
      // (POST /api/payments/create-intent) can be used to recover.
    }
  }

  return { orderId, clientSecret, totalAmount, paymentMethod };
}

/**
 * Customer cancellation — only allowed while PENDING. Restocks and refunds if paid.
 *
 * IMPORTANT: the Stripe refund call happens OUTSIDE any Prisma transaction.
 * Prisma's interactive transactions have a timeout (default 5s) — calling a
 * slow external API (Stripe) from inside `$transaction` risks the
 * transaction closing before the callback finishes, which surfaces as
 * "Transaction not found... refers to an old closed transaction" on the
 * very next Prisma call made through that `tx` handle. The DB writes that
 * follow the refund are wrapped in their own transaction, guarded by a
 * conditional update (`updateMany` matching the expected prior status) so a
 * concurrent duplicate cancel request can't apply the refund/restock twice.
 */
export async function cancelOrder(orderId: string, userId: string) {
  const order = await prisma.order.findFirst({ where: { id: orderId, userId }, include: { items: true } });
  if (!order) throw AppError.notFound("Order not found");

  // COD orders start life at PROCESSING (not PENDING — see createOrder),
  // since there's no online payment to wait on. "Cancellable" therefore
  // means different things per payment method: CARD/UPI can only be
  // cancelled before payment succeeds (still PENDING); COD can be cancelled
  // any time before it ships (still PROCESSING, not yet SHIPPED/DELIVERED).
  const cancellableStatus = order.paymentMethod === "COD" ? "PROCESSING" : "PENDING";
  if (order.status !== cancellableStatus) {
    throw AppError.badRequest(
      order.paymentMethod === "COD"
        ? "This order can no longer be cancelled — it has already shipped"
        : "Only pending orders can be cancelled"
    );
  }

  if (order.stripePaymentIntentId && order.paidAt) {
    await stripe.refunds.create({ payment_intent: order.stripePaymentIntentId });
  }

  await prisma.$transaction(async (tx) => {
    // Conditional update acts as the concurrency guard: only succeeds if the
    // order is still in the expected cancellable state, preventing a
    // duplicate/concurrent cancel call from re-applying the restock or
    // discount reversal a second time.
    const { count } = await tx.order.updateMany({
      where: { id: orderId, status: cancellableStatus },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    if (count === 0) {
      throw AppError.conflict("Order was already cancelled or its status changed");
    }

    for (const item of order.items) {
      await tx.productVariant.update({
        where: { id: item.variantId },
        data: { stockQuantity: { increment: item.quantity } },
      });
    }

    await reverseDiscountRedemption(tx, orderId);

    await tx.auditLog.create({
      data: {
        tableName: "orders",
        recordId: orderId,
        action: "UPDATE",
        oldValues: { status: order.status },
        newValues: { status: "CANCELLED" },
        performedBy: userId,
      },
    });
  });
}

/**
 * Customer-initiated return REQUEST — only allowed once an order has been
 * DELIVERED. This does NOT refund or restock anything yet: it just records
 * intent (returnStatus = REQUESTED) for an admin to review. Money only moves
 * and stock only changes once an admin makes a decision via approveReturn/
 * rejectReturn below — a customer clicking "request return" should never by
 * itself trigger a refund.
 */
export async function requestReturn(orderId: string, userId: string, reason?: string) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where: { id: orderId, userId } });
    if (!order) throw AppError.notFound("Order not found");
    if (order.status !== "DELIVERED") {
      throw AppError.badRequest("Only delivered orders can be returned");
    }
    if (order.returnStatus === "REQUESTED") {
      throw AppError.conflict("A return has already been requested for this order");
    }

    const updated = await tx.order.update({
      where: { id: orderId },
      data: {
        returnStatus: "REQUESTED",
        returnReason: reason ?? null,
        returnRequestedAt: new Date(),
      },
    });

    await tx.auditLog.create({
      data: {
        tableName: "orders",
        recordId: orderId,
        action: "UPDATE",
        oldValues: { returnStatus: order.returnStatus },
        newValues: { returnStatus: "REQUESTED", reason: reason ?? null },
        performedBy: userId,
      },
    });

    return { orderId, returnStatus: updated.returnStatus, message: "Return requested, pending admin review" };
  });
}

/**
 * Admin approves a pending return request: creates the Stripe refund AND
 * restocks inventory together. As with cancelOrder above, the Stripe call
 * happens OUTSIDE the Prisma transaction — see the comment there for why
 * (avoids the transaction-timeout/"transaction not found" failure mode) —
 * and the DB writes are guarded by a conditional update on returnStatus so
 * a duplicate approval request can't double-refund or double-restock.
 */
export async function approveReturn(orderId: string, adminUserId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!order) throw AppError.notFound("Order not found");
  if (order.returnStatus !== "REQUESTED") {
    throw AppError.badRequest("Order does not have a pending return request");
  }
  if (!order.stripePaymentIntentId || !order.paidAt) {
    throw AppError.badRequest("Order has no payment on record to refund");
  }

  const refund = await stripe.refunds.create({ payment_intent: order.stripePaymentIntentId });

  await prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, returnStatus: "REQUESTED" },
      data: { status: "RETURNED", returnStatus: "APPROVED", returnDecidedAt: new Date() },
    });
    if (count === 0) {
      throw AppError.conflict("Return request was already decided");
    }

    for (const item of order.items) {
      await tx.productVariant.update({
        where: { id: item.variantId },
        data: { stockQuantity: { increment: item.quantity } },
      });
    }

    await tx.auditLog.create({
      data: {
        tableName: "orders",
        recordId: orderId,
        action: "UPDATE",
        oldValues: { returnStatus: "REQUESTED" },
        newValues: { returnStatus: "APPROVED", status: "RETURNED", refundId: refund.id, restocked: true },
        performedBy: adminUserId,
      },
    });
  });

  return { orderId, refundId: refund.id, status: "RETURNED" as const, returnStatus: "APPROVED" as const };
}

/** Admin rejects a pending return request: no refund, no stock change, order status is untouched. */
export async function rejectReturn(orderId: string, adminUserId: string, reason?: string) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order) throw AppError.notFound("Order not found");
    if (order.returnStatus !== "REQUESTED") {
      throw AppError.badRequest("Order does not have a pending return request");
    }

    await tx.order.update({
      where: { id: orderId },
      data: { returnStatus: "REJECTED", returnDecidedAt: new Date() },
    });

    await tx.auditLog.create({
      data: {
        tableName: "orders",
        recordId: orderId,
        action: "UPDATE",
        oldValues: { returnStatus: "REQUESTED" },
        newValues: { returnStatus: "REJECTED", reason: reason ?? null },
        performedBy: adminUserId,
      },
    });

    return { orderId, returnStatus: "REJECTED" as const };
  });
}
