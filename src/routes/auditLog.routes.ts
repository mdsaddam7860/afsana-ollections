import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRole } from "../middleware/auth";

export const auditLogRouter = Router();

const auditLogQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
    tableName: z.string().min(1).optional(),
    recordId: z.string().min(1).optional(),
    performedBy: z.string().uuid().optional(),
    action: z.enum(["CREATE", "UPDATE", "DELETE"]).optional(),
  })
  .strict();

/**
 * GET /admin/audit-logs — every audit_logs write throughout the app (orders,
 * products, categories, discounts, inventory) lands here. Filterable by any
 * combination of tableName/recordId/performedBy/action; defaults to newest
 * first. This is read-only — there is deliberately no way to edit or delete
 * audit log rows via the API.
 */
auditLogRouter.get("/admin/audit-logs", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const { page, pageSize, tableName, recordId, performedBy, action } = auditLogQuerySchema.parse(req.query);

  const where = {
    ...(tableName ? { tableName } : {}),
    ...(recordId ? { recordId } : {}),
    ...(performedBy ? { performedBy } : {}),
    ...(action ? { action } : {}),
  };

  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { performer: { select: { id: true, email: true, name: true } } },
    }),
    prisma.auditLog.count({ where }),
  ]);

  res.json({ success: true, data: { logs, total, page, pageSize } });
});

/** GET /admin/audit-logs/record/:tableName/:recordId — full history for one specific row (e.g. one order's entire status trail). */
auditLogRouter.get(
  "/admin/audit-logs/record/:tableName/:recordId",
  requireAuth,
  requireRole("ADMIN"),
  async (req, res) => {
    const logs = await prisma.auditLog.findMany({
      where: { tableName: req.params.tableName!, recordId: req.params.recordId! },
      orderBy: { createdAt: "asc" }, // chronological for a single record's history
      include: { performer: { select: { id: true, email: true, name: true } } },
    });
    res.json({ success: true, data: logs });
  }
);
