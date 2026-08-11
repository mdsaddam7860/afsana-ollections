import { z } from "zod";

const discountBaseSchema = z
  .object({
    code: z.string().trim().min(3).max(50).toUpperCase(),
    type: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]),
    value: z.number().positive(),
    minOrderAmount: z.number().int().nonnegative().optional(),
    maxDiscountAmount: z.number().int().positive().optional(),
    usageLimitGlobal: z.number().int().positive().optional(),
    usageLimitPerUser: z.number().int().positive().optional(),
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
    cartSubtotalCents: z.number().int().nonnegative(),
    cartCategoryIds: z.array(z.string().uuid()).default([]),
    cartProductIds: z.array(z.string().uuid()).default([]),
  })
  .strict();
