import { z } from "zod";

export const createCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(150),
    slug: z.string().trim().min(1).max(150),
    description: z.string().trim().max(1000).optional(),
    imageUrl: z.string().url().optional(),
    parentId: z.string().uuid().optional(),
    sortOrder: z.coerce.number().int().nonnegative().optional(),
  })
  .strict();

export const updateCategorySchema = createCategorySchema.partial().strict();
