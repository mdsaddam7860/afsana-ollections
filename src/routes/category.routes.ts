import { Router } from "express";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { requireAuth, requireRole } from "../middleware/auth";
import { createCategorySchema, updateCategorySchema } from "../schemas/category.schema";

export const categoryRouter = Router();

/** GET /categories — public, excludes inactive categories (same convention as listProducts excluding non-ACTIVE/deleted products). */
categoryRouter.get("/categories", async (_req, res) => {
  const categories = await prisma.category.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, slug: true, description: true, imageUrl: true, parentId: true, sortOrder: true },
  });
  res.json({ success: true, data: categories });
});

categoryRouter.post("/admin/categories", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const body = createCategorySchema.parse(req.body);

  const existingSlug = await prisma.category.findUnique({ where: { slug: body.slug } });
  if (existingSlug) throw AppError.conflict("A category with this slug already exists");

  if (body.parentId) {
    const parent = await prisma.category.findUnique({ where: { id: body.parentId } });
    if (!parent) throw AppError.badRequest("parentId does not reference an existing category");
  }

  const category = await prisma.category.create({ data: body });

  await prisma.auditLog.create({
    data: {
      tableName: "categories",
      recordId: category.id,
      action: "CREATE",
      newValues: { name: category.name, slug: category.slug },
      performedBy: req.user!.id,
    },
  });

  res.status(201).json({ success: true, data: category });
});

categoryRouter.patch("/admin/categories/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const body = updateCategorySchema.parse(req.body);
  const existing = await prisma.category.findUnique({ where: { id: req.params.id } });
  if (!existing) throw AppError.notFound("Category not found");

  if (body.slug && body.slug !== existing.slug) {
    const clash = await prisma.category.findUnique({ where: { slug: body.slug } });
    if (clash) throw AppError.conflict("A category with this slug already exists");
  }

  const updated = await prisma.category.update({ where: { id: req.params.id }, data: body });

  await prisma.auditLog.create({
    data: {
      tableName: "categories",
      recordId: existing.id,
      action: "UPDATE",
      oldValues: existing,
      newValues: body,
      performedBy: req.user!.id,
    },
  });

  res.json({ success: true, data: updated });
});

/** Soft-disable rather than hard delete, since existing Products may reference this category's id. */
categoryRouter.delete("/admin/categories/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const existing = await prisma.category.findUnique({ where: { id: req.params.id } });
  if (!existing) throw AppError.notFound("Category not found");

  await prisma.category.update({ where: { id: req.params.id }, data: { isActive: false } });

  await prisma.auditLog.create({
    data: {
      tableName: "categories",
      recordId: existing.id,
      action: "UPDATE",
      oldValues: { isActive: true },
      newValues: { isActive: false },
      performedBy: req.user!.id,
    },
  });

  res.json({ success: true, data: { message: "Category deactivated" } });
});
