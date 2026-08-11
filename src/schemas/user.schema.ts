import { z } from "zod";

const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{7,15}$/, "Phone number must be 7-15 digits, optionally prefixed with +")
  .optional();

export const updateProfileSchema = z
  .object({
    email: z.string().email().optional(),
    name: z.string().trim().min(1).max(150).optional(),
    phone: phoneSchema,
  })
  .strict();

const requiredPhoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{7,15}$/, "Phone number must be 7-15 digits, optionally prefixed with +");

export const createAddressSchema = z
  .object({
    type: z.enum(["SHIPPING", "BILLING"]),
    label: z.string().max(100).optional(),
    fullName: z.string().trim().min(1).max(150), // recipient name — required, may differ from the account holder
    street: z.string().min(1).max(255),
    addressLine2: z.string().trim().max(255).optional(),
    city: z.string().min(1).max(100),
    state: z.string().min(1).max(100),
    postalCode: z.string().min(1).max(20),
    country: z.string().min(2).max(2), // ISO 3166-1 alpha-2
    phone: requiredPhoneSchema, // required — couriers need a contact number to deliver
    isDefault: z.boolean().default(false),
  })
  .strict();

export const updateAddressSchema = createAddressSchema.partial().strict();

