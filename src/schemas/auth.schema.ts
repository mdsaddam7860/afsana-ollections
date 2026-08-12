import { z } from "zod";

// Loose E.164-ish check: optional leading +, 7-15 digits. Kept permissive
// since strict E.164 validation varies a lot by country and isn't worth
// rejecting legitimate numbers over at signup.
const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{7,15}$/, "Phone number must be 7-15 digits, optionally prefixed with +")
  .optional();

export const registerSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(8).max(128),
    name: z.string().trim().min(1).max(150).optional(),
    phone: phoneSchema,
  })
  .strict();

export const verifyOtpSchema = z
  .object({
    email: z.string().email(),
    otp: z.string().length(6),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(1),
  })
  .strict();

export const refreshSchema = z
  .object({
    refreshToken: z.string().min(10),
  })
  .strict();

export const requestPasswordResetSchema = z.object({ email: z.string().email() }).strict();

export const resendVerificationSchema = z.object({ email: z.string().email() }).strict();

// Required (not .optional()) here — unlike the general phoneSchema above,
// these two endpoints ARE the phone number, so it can't be omitted.
const requiredPhoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{7,15}$/, "Phone number must be 7-15 digits, optionally prefixed with +");

export const sendPhoneOtpSchema = z.object({ phone: requiredPhoneSchema }).strict();

export const verifyPhoneOtpSchema = z
  .object({
    phone: requiredPhoneSchema,
    otp: z.string().length(6),
  })
  .strict();

export const resetPasswordSchema = z
  .object({
    token: z.string().min(10),
    newPassword: z.string().min(8).max(128),
  })
  .strict();
