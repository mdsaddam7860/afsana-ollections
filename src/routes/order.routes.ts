import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../middleware/auth";
import { prisma } from "../lib/prisma";
import { createOrder, cancelOrder, requestReturn, approveReturn, rejectReturn } from "../services/order.service";
import { AppError } from "../lib/errors";
import { orderAddressSchema } from "../schemas/orderAddress.schema";
import { sendOrderStatusUpdateEmail } from "../lib/email";

export const orderRouter = Router();

const createOrderSchema = z
  .object({
    shippingAddress: orderAddressSchema,
    billingAddress: orderAddressSchema,
    discountCode: z.string().min(1).optional(),
    currency: z.string().length(3).optional(),
    paymentMethod: z.enum(["CARD", "UPI", "COD"]).default("CARD"),
  })
  .strict();

orderRouter.post("/orders", requireAuth, async (req, res) => {
  const body = createOrderSchema.parse(req.body);
  const result = await createOrder({ userId: req.user!.id, ...body });
  res.status(201).json({ success: true, data: result });
});

orderRouter.get("/orders", requireAuth, async (req, res) => {
  const page = Number(req.query.page ?? 1);
  const pageSize = Math.min(Number(req.query.pageSize ?? 20), 100);

  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where: { userId: req.user!.id },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { items: true },
    }),
    prisma.order.count({ where: { userId: req.user!.id } }),
  ]);

  res.json({ success: true, data: { orders, total, page, pageSize } });
});

/**
 * GET /admin/orders — same response envelope as GET /orders above
 * ({ success, data: { orders, total, page, pageSize } }), just without the
 * userId filter, plus an optional ?status= filter for the admin dashboard.
 */
const adminOrderListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum(["PENDING", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED", "REFUNDED"]).optional(),
  })
  .strict();

orderRouter.get("/admin/orders", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const { page, pageSize, status } = adminOrderListQuerySchema.parse(req.query);

  const where = status ? { status } : {};

  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { items: true, user: { select: { id: true, email: true, name: true, phone: true } } },
    }),
    prisma.order.count({ where }),
  ]);

  res.json({ success: true, data: { orders, total, page, pageSize } });
});

orderRouter.get("/orders/:id", requireAuth, async (req, res) => {
  const order = await prisma.order.findFirst({
    where: { id: req.params.id, userId: req.user!.id },
    include: { items: true },
  });
  if (!order) throw AppError.notFound("Order not found");
  res.json({ success: true, data: order });
});

orderRouter.post("/orders/:id/cancel", requireAuth, async (req, res) => {
  await cancelOrder(req.params.id!, req.user!.id);
  res.json({ success: true, data: { message: "Order cancelled" } });
});

const returnRequestSchema = z.object({ reason: z.string().max(500).optional() }).strict();

/**
 * Requests a return — does NOT refund or restock immediately. Response
 * shape: { orderId, returnStatus: "REQUESTED", message }. Awaits an admin
 * decision via the two endpoints below.
 */
orderRouter.post("/orders/:id/return", requireAuth, async (req, res) => {
  const { reason } = returnRequestSchema.parse(req.body);
  const result = await requestReturn(req.params.id!, req.user!.id, reason);
  res.json({ success: true, data: result });
});

/**
 * Approves a pending return: refunds via Stripe AND restocks inventory in
 * one step. Response shape: { orderId, refundId, status: "RETURNED", returnStatus: "APPROVED" }.
 */
orderRouter.post(
  "/admin/orders/:id/return/approve",
  requireAuth,
  requireRole("ADMIN"),
  async (req, res) => {
    const result = await approveReturn(req.params.id!, req.user!.id);
    res.json({ success: true, data: result });
  }
);

const returnRejectSchema = z.object({ reason: z.string().max(500).optional() }).strict();

/**
 * Rejects a pending return: no refund, no stock change, order.status is
 * left as-is (still DELIVERED). Response shape: { orderId, returnStatus: "REJECTED" }.
 */
orderRouter.post(
  "/admin/orders/:id/return/reject",
  requireAuth,
  requireRole("ADMIN"),
  async (req, res) => {
    const { reason } = returnRejectSchema.parse(req.body);
    const result = await rejectReturn(req.params.id!, req.user!.id, reason);
    res.json({ success: true, data: result });
  }
);

// Locked-down, exhaustive list — matches the OrderStatus enum in schema.prisma
// exactly. PENDING = unpaid; PROCESSING = paid, being prepared; the rest are
// self-explanatory. This is the authoritative list for status dropdowns —
// there is no separate "paid"/"fulfilled" value, PROCESSING covers "paid".
const statusUpdateSchema = z
  .object({ status: z.enum(["PROCESSING", "SHIPPED", "DELIVERED"]) })
  .strict();

orderRouter.patch("/admin/orders/:id/status", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const { status } = statusUpdateSchema.parse(req.body);
  const order = await prisma.order.findUnique({ where: { id: req.params.id! }, include: { user: true } });
  if (!order) throw AppError.notFound("Order not found");

  // For a COD order, cash is collected AT delivery — there's no separate
  // online payment step, so marking it DELIVERED is also the moment it
  // becomes "paid" as far as our records are concerned. CARD/UPI orders
  // already have paidAt set earlier by the Stripe webhook, so this only
  // ever fires for COD (the `paidAt: null` check avoids ever overwriting an
  // already-recorded payment timestamp).
  const paidAtField =
    status === "DELIVERED" && order.paymentMethod === "COD" && !order.paidAt ? { paidAt: new Date() } : {};

  const timestampField =
    status === "SHIPPED" ? { shippedAt: new Date() } : status === "DELIVERED" ? { deliveredAt: new Date() } : {};

  await prisma.$transaction([
    prisma.order.update({ where: { id: order.id }, data: { status, ...timestampField, ...paidAtField } }),
    prisma.auditLog.create({
      data: {
        tableName: "orders",
        recordId: order.id,
        action: "UPDATE",
        oldValues: { status: order.status },
        newValues: { status, ...paidAtField },
        performedBy: req.user!.id,
      },
    }),
  ]);

  // Email send happens AFTER the transaction commits, not inside it — see
  // the comments on cancelOrder/approveReturn in order.service.ts for why
  // external calls (network I/O) inside $transaction risk a timeout.
  await sendOrderStatusUpdateEmail(order.user.email, order.id, status);

  res.json({ success: true, data: { message: `Order status updated to ${status}` } });
});
