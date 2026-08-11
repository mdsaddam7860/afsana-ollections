import { z } from "zod";

const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{7,15}$/, "Phone number must be 7-15 digits, optionally prefixed with +");

/**
 * The minimum a courier actually needs to deliver a parcel: who to hand it
 * to (fullName — may differ from the account holder, e.g. gifts/offices),
 * a contact number, and a complete address. Used for both shippingAddress
 * and billingAddress at checkout — previously these accepted arbitrary,
 * unvalidated JSON (z.record(z.unknown())), so an order could be created
 * with an empty or incomplete address.
 */
export const orderAddressSchema = z
  .object({
    fullName: z.string().trim().min(1).max(150),
    phone: phoneSchema,
    street: z.string().trim().min(1).max(255),
    addressLine2: z.string().trim().max(255).optional(),
    city: z.string().trim().min(1).max(100),
    state: z.string().trim().min(1).max(100),
    postalCode: z.string().trim().min(1).max(20),
    country: z.string().trim().min(2).max(2), // ISO 3166-1 alpha-2
  })
  .strict();

export type OrderAddressInput = z.infer<typeof orderAddressSchema>;
