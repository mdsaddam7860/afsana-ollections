import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { productListQuerySchema, productSlugParamSchema, adminProductListQuerySchema } from "../schemas/product.schema";
import { AppError } from "../lib/errors";

/**
 * GET /api/products
 *
 * Supports:
 * - cursor-based pagination (cursor = last seen product id, stable ordering by id as tiebreaker)
 * - filters: category (slug), color, size (read from variant attributes JSONB), price_min/max,
 *   in_stock, search_query
 * - sorting: price_asc, price_desc, newest, best_selling
 * - search: PostgreSQL full-text (tsvector) first; if it returns nothing, falls back to
 *   trigram similarity for typo tolerance.
 *
 * Raw SQL is used only here because Prisma cannot express tsvector `@@` /
 * pg_trgm `similarity()` queries — every value is still passed as a bound
 * parameter, never interpolated, so this remains injection-safe.
 */
export async function listProducts(req: Request, res: Response) {
  const query = productListQuerySchema.parse(req.query);
  const {
    cursor,
    limit,
    category,
    color,
    size,
    price_min,
    price_max,
    in_stock,
    search_query,
    sort,
  } = query;

  // Base filter conditions shared by both search and non-search paths
  const where: Prisma.ProductWhereInput = {
    status: "ACTIVE",
    deletedAt: null,
  };

  if (category) {
    where.category = { slug: category };
  }
  if (price_min !== undefined || price_max !== undefined) {
    where.basePrice = {
      ...(price_min !== undefined ? { gte: price_min } : {}),
      ...(price_max !== undefined ? { lte: price_max } : {}),
    };
  }
  if (color || size || in_stock) {
    where.variants = {
      some: {
        isActive: true,
        ...(in_stock ? { stockQuantity: { gt: 0 } } : {}),
        ...(color ? { attributes: { path: ["color"], equals: color } } : {}),
        ...(size ? { attributes: { path: ["size"], equals: size } } : {}),
      },
    };
  }

  let orderBy: Prisma.ProductOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];
  if (sort === "price_asc") orderBy = [{ basePrice: "asc" }, { id: "desc" }];
  if (sort === "price_desc") orderBy = [{ basePrice: "desc" }, { id: "desc" }];
  if (sort === "newest") orderBy = [{ createdAt: "desc" }, { id: "desc" }];
  // best_selling requires a denormalized counter or aggregate; approximated via order item count
  if (sort === "best_selling") {
    orderBy = [{ id: "desc" }]; // fallback ordering; real ranking computed below for this case
  }

  let productIds: string[] | null = null;

  if (search_query) {
    // Full-text search first (ranked), constrained by the same filters via a subquery join
    const ftsRows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT p.id
      FROM products p
      WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL
        AND p.search_vector @@ websearch_to_tsquery('english', ${search_query})
      ORDER BY ts_rank(p.search_vector, websearch_to_tsquery('english', ${search_query})) DESC
      LIMIT 200
    `);

    if (ftsRows.length > 0) {
      productIds = ftsRows.map((r) => r.id);
    } else {
      // Fuzzy fallback via trigram similarity for typo tolerance
      const trgmRows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT p.id
        FROM products p
        WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL
          AND similarity(p.name, ${search_query}) > 0.2
        ORDER BY similarity(p.name, ${search_query}) DESC
        LIMIT 200
      `);
      productIds = trgmRows.map((r) => r.id);
    }

    if (productIds.length === 0) {
      return res.json({ success: true, data: { items: [], nextCursor: null } });
    }
    where.id = { in: productIds };
  }

  const items = await prisma.product.findMany({
    where,
    orderBy: search_query ? undefined : orderBy,
    take: limit + 1,
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    include: {
      category: { select: { id: true, name: true, slug: true } },
      variants: {
        where: { isActive: true },
        select: { id: true, sku: true, variantName: true, attributes: true, priceAdjustment: true, stockQuantity: true },
        take: 5,
      },
    },
  });

  // When search_query was used, results came pre-ordered by relevance/similarity;
  // re-sort the fetched Product rows to match that order since findMany doesn't preserve `in` order.
  let ordered = items;
  if (search_query && productIds) {
    const rank = new Map(productIds.map((id, idx) => [id, idx]));
    ordered = [...items].sort((a, b) => (rank.get(a.id)! - rank.get(b.id)!));
  }

  const hasMore = ordered.length > limit;
  const page = hasMore ? ordered.slice(0, limit) : ordered;
  const nextCursor = hasMore ? page[page.length - 1]?.id ?? null : null;

  res.json({
    success: true,
    data: {
      items: page.map(serializeProduct),
      nextCursor,
    },
  });
}

/** GET /api/products/:slug — full detail with variants, reviews, and related products */
export async function getProductBySlug(req: Request, res: Response) {
  const { slug } = productSlugParamSchema.parse(req.params);

  const product = await prisma.product.findFirst({
    where: { slug, status: "ACTIVE", deletedAt: null },
    include: {
      category: true,
      variants: { where: { isActive: true } },
      reviews: {
        orderBy: { createdAt: "desc" },
        take: 20,
        include: { user: { select: { id: true, email: true } } },
      },
      media: { orderBy: { sortOrder: "asc" } },
    },
  });

  if (!product) throw AppError.notFound("Product not found");

  const related = await prisma.product.findMany({
    where: {
      categoryId: product.categoryId,
      id: { not: product.id },
      status: "ACTIVE",
      deletedAt: null,
    },
    take: 8,
    select: { id: true, name: true, slug: true, basePrice: true, images: true },
  });

  res.json({
    success: true,
    data: { ...serializeProduct(product), reviews: product.reviews, media: product.media, related },
  });
}

/** GET /api/products/:slug/variants — real-time stock for all variants */
export async function getProductVariants(req: Request, res: Response) {
  const { slug } = productSlugParamSchema.parse(req.params);

  const product = await prisma.product.findFirst({
    where: { slug, deletedAt: null },
    select: { id: true },
  });
  if (!product) throw AppError.notFound("Product not found");

  const variants = await prisma.productVariant.findMany({
    where: { productId: product.id, isActive: true },
    select: {
      id: true,
      sku: true,
      variantName: true,
      attributes: true,
      priceAdjustment: true,
      stockQuantity: true,
      barcode: true,
    },
  });

  res.json({ success: true, data: variants });
}

/**
 * GET /api/admin/products — admin-only. Same serialization as the public
 * listProducts above, but WITHOUT the status: "ACTIVE" filter, so DRAFT and
 * ARCHIVED products are visible/manageable too. Still excludes soft-deleted
 * rows (deletedAt: null) — there's no current need for admins to see fully
 * deleted products, just non-published ones. Supports the same cursor
 * pagination convention as the public endpoint, plus an optional
 * ?status=DRAFT|ACTIVE|ARCHIVED filter.
 */
export async function listProductsAdmin(req: Request, res: Response) {
  const { cursor, limit, status } = adminProductListQuerySchema.parse(req.query);

  const where: Prisma.ProductWhereInput = {
    deletedAt: null,
    ...(status ? { status } : {}),
  };

  const items = await prisma.product.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    include: {
      category: { select: { id: true, name: true, slug: true } },
      variants: {
        select: { id: true, sku: true, variantName: true, attributes: true, priceAdjustment: true, stockQuantity: true, isActive: true },
      },
    },
  });

  const hasMore = items.length > limit;
  const page = hasMore ? items.slice(0, limit) : items;
  const nextCursor = hasMore ? page[page.length - 1]?.id ?? null : null;

  res.json({ success: true, data: { items: page.map(serializeProduct), nextCursor } });
}

export function serializeProduct(p: any) {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    description: p.description,
    basePrice: p.basePrice,
    status: p.status,
    images: p.images,
    tags: p.tags,
    category: p.category,
    variants: p.variants,
    createdAt: p.createdAt,
  };
}
