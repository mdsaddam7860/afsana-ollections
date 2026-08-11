import { Router } from "express";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { requireAuth, requireRole } from "../middleware/auth";
import { createDiscountSchema, updateDiscountSchema, validateDiscountSchema } from "../schemas/discount.schema";
import { validateAndComputeDiscount } from "../services/discount.service";

export const discountRouter = Router();

discountRouter.post("/admin/discounts", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const body = createDiscountSchema.parse(req.body);
  const discount = await prisma.discountCode.create({ data: body });
  res.status(201).json({ success: true, data: discount });
});

discountRouter.get("/admin/discounts", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const page = Number(req.query.page ?? 1);
  const pageSize = Math.min(Number(req.query.pageSize ?? 20), 100);
  const [items, total] = await Promise.all([
    prisma.discountCode.findMany({
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.discountCode.count(),
  ]);
  res.json({ success: true, data: { items, total, page, pageSize } });
});

discountRouter.get("/admin/discounts/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const discount = await prisma.discountCode.findUnique({ where: { id: req.params.id } });
  if (!discount) throw AppError.notFound("Discount code not found");
  res.json({ success: true, data: discount });
});

discountRouter.patch("/admin/discounts/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const body = updateDiscountSchema.parse(req.body);
  const existing = await prisma.discountCode.findUnique({ where: { id: req.params.id } });
  if (!existing) throw AppError.notFound("Discount code not found");

  const updated = await prisma.discountCode.update({ where: { id: req.params.id }, data: body });

  await prisma.auditLog.create({
    data: {
      tableName: "discount_codes",
      recordId: existing.id,
      action: "UPDATE",
      oldValues: existing as any,
      newValues: body as any,
      performedBy: req.user!.id,
    },
  });

  res.json({ success: true, data: updated });
});

discountRouter.delete("/admin/discounts/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const existing = await prisma.discountCode.findUnique({ where: { id: req.params.id } });
  if (!existing) throw AppError.notFound("Discount code not found");

  // Soft-disable rather than hard delete, since past orders may reference this
  // code's redemption history for reporting.
  await prisma.discountCode.update({ where: { id: req.params.id }, data: { isActive: false } });

  res.json({ success: true, data: { message: "Discount code deactivated" } });
});

/** POST /api/discounts/validate — preview a discount against a cart before checkout, without applying it. */
discountRouter.post("/discounts/validate", requireAuth, async (req, res) => {
  const { code, cartSubtotalCents, cartCategoryIds, cartProductIds } = validateDiscountSchema.parse(req.body);

  const result = await validateAndComputeDiscount(
    prisma,
    code,
    req.user!.id,
    cartSubtotalCents,
    cartCategoryIds,
    cartProductIds
  );

  res.json({
    success: true,
    data: {
      valid: true,
      discountCents: result.discountCents,
      newTotalCents: cartSubtotalCents - result.discountCents,
    },
  });
});
