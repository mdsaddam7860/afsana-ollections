import { Router } from "express";
import { z } from "zod";
import { listProducts, getProductBySlug, getProductVariants, listProductsAdmin } from "../controllers/product.controller";
import { requireAuth, requireRole } from "../middleware/auth";
import { inventoryUpdateSchema } from "../schemas/product.schema";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";

export const productRouter = Router();

productRouter.get("/products", listProducts);
productRouter.get("/products/:slug", getProductBySlug);
productRouter.get("/products/:slug/variants", getProductVariants);

/** GET /admin/products — see listProductsAdmin for why this differs from the public /products route. */
productRouter.get("/admin/products", requireAuth, requireRole("ADMIN"), listProductsAdmin);

const createProductVariantSchema = z
  .object({
    sku: z.string().trim().min(1).max(100),
    variantName: z.string().trim().min(1).max(150),
    attributes: z.record(z.string()).default({}), // {color, size, material}
    priceAdjustment: z.coerce.number().default(0),
    stockQuantity: z.coerce.number().int().min(0).default(0),
    weightGrams: z.coerce.number().int().positive().optional(),
    barcode: z.string().max(100).optional(),
    isActive: z.boolean().default(true),
  })
  .strict();

const createProductSchema = z
  .object({
    name: z.string().trim().min(1).max(255),
    slug: z.string().trim().min(1).max(255),
    description: z.string().trim().max(5000).optional(),
    basePrice: z.coerce.number().positive(),
    categoryId: z.string().uuid(),
    status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]).default("DRAFT"),
    images: z.array(z.string().url()).default([]),
    tags: z.array(z.string()).default([]),
    variants: z.array(createProductVariantSchema).default([]),
  })
  .strict();

productRouter.post("/admin/products", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const body = createProductSchema.parse(req.body);

  const category = await prisma.category.findUnique({ where: { id: body.categoryId } });
  if (!category) throw AppError.badRequest("categoryId does not reference an existing category");

  const existingSlug = await prisma.product.findUnique({ where: { slug: body.slug } });
  if (existingSlug) throw AppError.conflict("A product with this slug already exists");

  const product = await prisma.$transaction(async (tx) => {
    const created = await tx.product.create({
      data: {
        name: body.name,
        slug: body.slug,
        description: body.description,
        basePrice: body.basePrice,
        categoryId: body.categoryId,
        status: body.status,
        images: body.images,
        tags: body.tags,
        variants: { create: body.variants },
      },
      include: { variants: true, category: true },
    });

    await tx.auditLog.create({
      data: {
        tableName: "products",
        recordId: created.id,
        action: "CREATE",
        newValues: { name: created.name, slug: created.slug, status: created.status },
        performedBy: req.user!.id,
      },
    });

    return created;
  });

  res.status(201).json({ success: true, data: product });
});

/**
 * Soft delete — sets deletedAt and flips status to ARCHIVED, rather than a
 * hard DELETE. Products already support soft delete throughout the schema
 * (listProducts filters deletedAt: null), and a hard delete would either
 * cascade-fail on any historical OrderItems referencing this product's
 * variants, or require orphaning order history — soft delete keeps past
 * orders intact while making the product disappear from the storefront.
 */
productRouter.delete("/admin/products/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const existing = await prisma.product.findFirst({ where: { id: req.params.id, deletedAt: null } });
  if (!existing) throw AppError.notFound("Product not found");

  await prisma.$transaction(async (tx) => {
    await tx.product.update({
      where: { id: req.params.id },
      data: { deletedAt: new Date(), status: "ARCHIVED" },
    });
    await tx.auditLog.create({
      data: {
        tableName: "products",
        recordId: existing.id,
        action: "DELETE",
        oldValues: { status: existing.status, deletedAt: null },
        newValues: { status: "ARCHIVED", deletedAt: new Date().toISOString() },
        performedBy: req.user!.id,
      },
    });
  });

  res.json({ success: true, data: { message: "Product deleted" } });
});

const updateProductSchema = z
  .object({
    name: z.string().trim().min(1).max(255),
    description: z.string().trim().max(5000),
    basePrice: z.coerce.number().positive(),
    categoryId: z.string().uuid(),
    status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]),
    images: z.array(z.string().url()),
    tags: z.array(z.string()),
  })
  .partial()
  .strict();

/**
 * General update route — closes the gap where images (and name/description/
 * price/status/tags) could only ever be set once, at creation time. In
 * particular, this lets the frontend push the final image list after the
 * signed-upload flow (POST /admin/upload/sign + /confirm) completes, since
 * uploaded Media rows are never automatically synced back into
 * Product.images — the storefront only ever reads that field directly.
 */
productRouter.patch("/admin/products/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const body = updateProductSchema.parse(req.body);
  const existing = await prisma.product.findFirst({ where: { id: req.params.id, deletedAt: null } });
  if (!existing) throw AppError.notFound("Product not found");

  if (body.categoryId) {
    const category = await prisma.category.findUnique({ where: { id: body.categoryId } });
    if (!category) throw AppError.badRequest("categoryId does not reference an existing category");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.product.update({
      where: { id: req.params.id },
      data: body,
      include: { variants: true, category: true },
    });

    await tx.auditLog.create({
      data: {
        tableName: "products",
        recordId: existing.id,
        action: "UPDATE",
        oldValues: {
          name: existing.name,
          status: existing.status,
          basePrice: existing.basePrice,
          images: existing.images,
        },
        newValues: body,
        performedBy: req.user!.id,
      },
    });

    return result;
  });

  res.json({ success: true, data: updated });
});

productRouter.patch(
  "/admin/products/:id/inventory",
  requireAuth,
  requireRole("ADMIN"),
  async (req, res) => {
    const { updates } = inventoryUpdateSchema.parse(req.body);

    await prisma.$transaction(async (tx) => {
      for (const u of updates) {
        const before = await tx.productVariant.findUnique({ where: { id: u.variantId } });
        await tx.productVariant.update({
          where: { id: u.variantId },
          data: { stockQuantity: u.stockQuantity },
        });
        await tx.auditLog.create({
          data: {
            tableName: "product_variants",
            recordId: u.variantId,
            action: "UPDATE",
            oldValues: { stockQuantity: before?.stockQuantity },
            newValues: { stockQuantity: u.stockQuantity },
            performedBy: req.user!.id,
          },
        });
      }
    });

    res.json({ success: true, data: { updated: updates.length } });
  }
);
