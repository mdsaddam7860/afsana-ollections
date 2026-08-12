import { z } from "zod";

const discountBaseSchema = z
  .object({
    code: z.string().trim().min(3).max(50).toUpperCase(),
    type: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]),
    // z.coerce.number() — admin forms send numeric fields as strings (every
    // HTML input does), so a strict z.number() rejects perfectly valid input
    // like "20" with "Expected number, received string". Coercing here means
    // "20", 20, and "20.5" all parse correctly; a genuinely invalid value
    // like "abc" still fails validation as expected.
    value: z.coerce.number().positive(),
    minOrderAmount: z.coerce.number().int().nonnegative().optional(),
    maxDiscountAmount: z.coerce.number().int().positive().optional(),
    usageLimitGlobal: z.coerce.number().int().positive().optional(),
    usageLimitPerUser: z.coerce.number().int().positive().optional(),
    validFrom: z.coerce.date(),
    validUntil: z.coerce.date(),
    applicableCategories: z.array(z.string().uuid()).default([]),
    applicableProducts: z.array(z.string().uuid()).default([]),
    isActive: z.boolean().default(true),
  })
  .strict();

// .refine() wraps the schema in a ZodEffects, which has no .partial() method —
// so the update schema is derived from the plain base object (pre-refine),
// and the date-ordering check is applied separately to each schema instead.
export const createDiscountSchema = discountBaseSchema.refine((d) => d.validFrom < d.validUntil, {
  message: "validFrom must be before validUntil",
  path: ["validFrom"],
});

export const updateDiscountSchema = discountBaseSchema.partial().strict().refine(
  (d) => !d.validFrom || !d.validUntil || d.validFrom < d.validUntil,
  { message: "validFrom must be before validUntil", path: ["validFrom"] }
);

export const validateDiscountSchema = z
  .object({
    code: z.string().trim().min(1),
    cartSubtotalCents: z.coerce.number().int().nonnegative(),
    cartCategoryIds: z.array(z.string().uuid()).default([]),
    cartProductIds: z.array(z.string().uuid()).default([]),
  })
  .strict();

