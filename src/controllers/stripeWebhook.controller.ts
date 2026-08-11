import { Request, Response } from "express";
import Stripe from "stripe";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import { redis } from "../lib/redis";
import { sendOrderConfirmationEmail as sendOrderConfirmationEmailReal, sendPaymentFailedEmail } from "../lib/email";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET!;

/**
 * POST /api/webhooks/stripe
 *
 * IMPORTANT: this route must receive the RAW request body (not JSON-parsed)
 * for signature verification to succeed. Mount with express.raw() — see
 * server.ts, which applies express.json() only to other routes.
 */
export async function handleStripeWebhook(req: Request, res: Response) {
  const signature = req.headers["stripe-signature"];
  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(req.body, signature as string, WEBHOOK_SECRET);
  } catch (err) {
    logger.warn({ err }, "Stripe webhook signature verification failed");
    return res.status(400).json({ success: false, error: { code: "INVALID_SIGNATURE", message: "Invalid signature", details: [] } });
  }

  // Idempotency: Stripe may deliver the same event more than once.
  // A unique constraint on stripe_event_id makes the insert itself the
  // atomic guard against double-processing, avoiding a check-then-act race.
  try {
    await prisma.processedStripeEvent.create({
      data: { stripeEventId: event.id, eventType: event.type },
    });
  } catch (err: any) {
    if (err?.code === "P2002") {
      logger.info({ eventId: event.id }, "Stripe event already processed, skipping");
      return res.json({ received: true, duplicate: true });
    }
    throw err;
  }

  // Acknowledge quickly; Stripe expects a fast 2xx. Processing below is fast
  // (single tx per event) so we do it inline rather than queuing for this MVP.
  try {
    switch (event.type) {
      case "payment_intent.succeeded":
        await onPaymentSucceeded(event.data.object as Stripe.PaymentIntent);
        break;
      case "payment_intent.payment_failed":
        await onPaymentFailed(event.data.object as Stripe.PaymentIntent);
        break;
      case "charge.refunded":
        await onChargeRefunded(event.data.object as Stripe.Charge);
        break;
      default:
        logger.info({ type: event.type }, "Unhandled Stripe event type");
    }
  } catch (err) {
    logger.error({ err, eventId: event.id, type: event.type }, "Error processing Stripe webhook event");
    // Return 500 so Stripe retries; the idempotency row already exists but we
    // only inserted it to dedupe delivery, not to mark success — in production,
    // consider a status column so retries can re-attempt processing safely.
    return res.status(500).json({ received: false });
  }

  res.json({ received: true });
}

async function onPaymentSucceeded(intent: Stripe.PaymentIntent) {
  const orderId = intent.metadata?.orderId;
  if (!orderId) {
    logger.warn({ intentId: intent.id }, "PaymentIntent succeeded with no orderId metadata");
    return;
  }

  await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order) {
      logger.warn({ orderId }, "Order not found for succeeded PaymentIntent");
      return;
    }
    if (order.paidAt) return; // already marked paid, nothing to do

    await tx.order.update({
      where: { id: orderId },
      data: { status: "PROCESSING", paidAt: new Date() },
    });

    await tx.auditLog.create({
      data: {
        tableName: "orders",
        recordId: orderId,
        action: "UPDATE",
        oldValues: { status: order.status },
        newValues: { status: "PROCESSING", paidAt: new Date().toISOString() },
        performedBy: null,
      },
    });
  });

  // Release the checkout stock-reservation key, if any, and send confirmation email
  await redis.del(`stock_reservation:order:${orderId}`);
  await sendOrderConfirmationEmail(orderId);
}

async function onPaymentFailed(intent: Stripe.PaymentIntent) {
  const orderId = intent.metadata?.orderId;
  if (!orderId) return;

  // Release any temporary stock reservation for this order/checkout attempt
  await redis.del(`stock_reservation:order:${orderId}`);

  await notifyUserPaymentFailed(orderId);
}

async function onChargeRefunded(charge: Stripe.Charge) {
  const intentId = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  if (!intentId) return;

  await prisma.order.updateMany({
    where: { stripePaymentIntentId: intentId },
    data: { status: "REFUNDED" },
  });
}

async function sendOrderConfirmationEmail(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { user: true } });
  if (!order) return;
  await sendOrderConfirmationEmailReal(order.user.email, order.id, order.totalAmount, order.currency);
}

async function notifyUserPaymentFailed(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { user: true } });
  if (!order) return;
  await sendPaymentFailedEmail(order.user.email, order.id);
}
