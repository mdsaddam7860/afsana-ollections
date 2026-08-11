import { Router } from "express";
import Stripe from "stripe";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { requireAuth } from "../middleware/auth";

export const paymentRouter = Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

/** Retry endpoint: creates a PaymentIntent for an order that doesn't have one yet
 * (e.g. because the initial Stripe call in createOrder failed after the DB commit). */
paymentRouter.post("/payments/create-intent", requireAuth, async (req, res) => {
  const orderId = req.body?.orderId as string | undefined;
  if (!orderId) throw AppError.badRequest("orderId is required");

  const order = await prisma.order.findFirst({ where: { id: orderId, userId: req.user!.id } });
  if (!order) throw AppError.notFound("Order not found");
  if (order.status !== "PENDING") throw AppError.badRequest("Order is not awaiting payment");

  if (order.stripePaymentIntentId) {
    const existing = await stripe.paymentIntents.retrieve(order.stripePaymentIntentId);
    return res.json({ success: true, data: { clientSecret: existing.client_secret } });
  }

  const intent = await stripe.paymentIntents.create(
    {
      amount: order.totalAmount,
      currency: order.currency,
      metadata: { orderId: order.id },
      automatic_payment_methods: { enabled: true },
    },
    { idempotencyKey: `order_${order.id}_intent` }
  );

  await prisma.order.update({ where: { id: order.id }, data: { stripePaymentIntentId: intent.id } });

  res.json({ success: true, data: { clientSecret: intent.client_secret } });
});

paymentRouter.get("/payments/:orderId/status", requireAuth, async (req, res) => {
  const order = await prisma.order.findFirst({
    where: { id: req.params.orderId, userId: req.user!.id },
    select: { id: true, status: true, paidAt: true, stripePaymentIntentId: true },
  });
  if (!order) throw AppError.notFound("Order not found");
  res.json({ success: true, data: order });
});
