import { z } from "zod";

export const productListQuerySchema = z
  .object({
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    category: z.string().min(1).optional(), // category slug
    color: z.string().min(1).optional(),
    size: z.string().min(1).optional(),
    price_min: z.coerce.number().nonnegative().optional(),
    price_max: z.coerce.number().nonnegative().optional(),
    in_stock: z.coerce.boolean().optional(),
    search_query: z.string().trim().min(1).max(200).optional(),
    sort: z.enum(["price_asc", "price_desc", "newest", "best_selling"]).default("newest"),
  })
  .strict()
  .refine(
    (data) => !(data.price_min !== undefined && data.price_max !== undefined) || data.price_min <= data.price_max,
    { message: "price_min must be <= price_max", path: ["price_min"] }
  );

export type ProductListQuery = z.infer<typeof productListQuerySchema>;

export const productSlugParamSchema = z
  .object({
    slug: z.string().trim().min(1).max(255),
  })
  .strict();

export const adminProductListQuerySchema = z
  .object({
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]).optional(),
  })
  .strict();

export const inventoryUpdateSchema = z
  .object({
    updates: z
      .array(
        z.object({
          variantId: z.string().uuid(),
          stockQuantity: z.coerce.number().int().min(0),
        })
      )
      .min(1)
      .max(500),
  })
  .strict();
