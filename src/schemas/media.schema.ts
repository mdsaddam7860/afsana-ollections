import { z } from "zod";

export const signUploadSchema = z
  .object({
    productId: z.string().uuid().optional(),
    variantId: z.string().uuid().optional(),
  })
  .strict()
  .refine((d) => d.productId || d.variantId, {
    message: "Either productId or variantId is required",
  });

export const confirmUploadSchema = z
  .object({
    publicId: z.string().min(1),
    productId: z.string().uuid().optional(),
    variantId: z.string().uuid().optional(),
    sortOrder: z.coerce.number().int().nonnegative().optional(),
  })
  .strict()
  .refine((d) => d.productId || d.variantId, {
    message: "Either productId or variantId is required",
  });
