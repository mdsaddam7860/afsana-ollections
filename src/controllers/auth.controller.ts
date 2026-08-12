import { Request, Response } from "express";
import crypto from "crypto";
import { prisma } from "../lib/prisma";
import { redis } from "../lib/redis";
import { AppError } from "../lib/errors";
import {
  hashPassword,
  verifyPassword,
  signAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  generateOtp,
} from "../lib/tokens";
import { blacklistAccessToken } from "../middleware/auth";
import {
  registerSchema,
  verifyOtpSchema,
  loginSchema,
  refreshSchema,
  requestPasswordResetSchema,
  resetPasswordSchema,
  resendVerificationSchema,
  sendPhoneOtpSchema,
  verifyPhoneOtpSchema,
} from "../schemas/auth.schema";
import { mergeGuestCartIntoUserCart } from "../services/cartMerge.service";
import { sendVerificationOtpEmail, sendPasswordResetEmail as sendPasswordResetEmailReal } from "../lib/email";
import { sendPhoneOtpSms } from "../lib/sms";

const ACCESS_TTL_SECONDS = 15 * 60;
const PHONE_OTP_TTL_SECONDS = 10 * 60;

export async function register(req: Request, res: Response) {
  const { email, password, phone, name } = registerSchema.parse(req.body);

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw AppError.conflict("An account with this email already exists");

  const passwordHash = await hashPassword(password);
  const user = await prisma.user.create({
    data: { email, passwordHash, phone, name, role: "CUSTOMER", emailVerified: false },
  });

  const otp = generateOtp();
  await redis.set(`otp:verify:${email}`, otp, "EX", 15 * 60);
  await sendVerificationEmail(email, otp);

  res.status(201).json({
    success: true,
    data: { id: user.id, email: user.email, message: "Verification code sent to email" },
  });
}

/**
 * Reuses the exact OTP-issuing logic from register() — generateOtp() +
 * redis.set(..., "EX", 15*60) + sendVerificationEmail() — for a user who
 * either never got the original email or let the 15-minute window expire.
 * Always returns the same generic success message regardless of whether
 * the email exists or is already verified, mirroring requestPasswordReset's
 * pattern below, so this endpoint can't be used to enumerate which emails
 * are registered.
 */
export async function resendVerificationEmail(req: Request, res: Response) {
  const { email } = resendVerificationSchema.parse(req.body);

  const user = await prisma.user.findFirst({ where: { email, deletedAt: null } });
  if (user && !user.emailVerified) {
    const otp = generateOtp();
    await redis.set(`otp:verify:${email}`, otp, "EX", 15 * 60);
    await sendVerificationEmail(email, otp);
  }

  res.json({
    success: true,
    data: { message: "If that email exists and isn't already verified, a new code has been sent" },
  });
}

/**
 * POST /auth/phone/send-otp — requires the caller to be logged in (the OTP
 * verifies THIS account's phone number, not an anonymous number), sends a
 * 6-digit code via SMS valid for 10 minutes. The phone number isn't saved to
 * the user record yet at this point — only on successful verification below
 * — so entering a number you don't actually own just means you never get
 * the code, nothing is committed.
 */
export async function sendPhoneOtp(req: Request, res: Response) {
  const { phone } = sendPhoneOtpSchema.parse(req.body);
  const userId = req.user!.id;

  const otp = generateOtp();
  await redis.set(`otp:phone:${userId}`, JSON.stringify({ phone, otp }), "EX", PHONE_OTP_TTL_SECONDS);
  await sendPhoneOtpSms(phone, otp);

  res.json({ success: true, data: { message: "Verification code sent" } });
}

/**
 * POST /auth/phone/verify-otp — on success, saves `phone` to the user record
 * AND sets phoneVerified: true in the same update, atomically. The stored
 * Redis value also carries the phone number (not just the OTP) so a stale
 * code from a previous, different phone number entry can't be replayed to
 * verify a new one — both must match what was actually sent.
 */
export async function verifyPhoneOtp(req: Request, res: Response) {
  const { phone, otp } = verifyPhoneOtpSchema.parse(req.body);
  const userId = req.user!.id;

  const stored = await redis.get(`otp:phone:${userId}`);
  if (!stored) throw AppError.badRequest("Invalid or expired verification code");

  const { phone: storedPhone, otp: storedOtp } = JSON.parse(stored);
  if (storedPhone !== phone || storedOtp !== otp) {
    throw AppError.badRequest("Invalid or expired verification code");
  }

  await prisma.user.update({ where: { id: userId }, data: { phone, phoneVerified: true } });
  await redis.del(`otp:phone:${userId}`);

  res.json({ success: true, data: { message: "Phone number verified" } });
}

export async function verifyEmail(req: Request, res: Response) {
  const { email, otp } = verifyOtpSchema.parse(req.body);

  const stored = await redis.get(`otp:verify:${email}`);
  if (!stored || stored !== otp) {
    throw AppError.badRequest("Invalid or expired verification code");
  }

  await prisma.user.update({ where: { email }, data: { emailVerified: true } });
  await redis.del(`otp:verify:${email}`);

  res.json({ success: true, data: { message: "Email verified" } });
}

export async function login(req: Request, res: Response) {
  const { email, password } = loginSchema.parse(req.body);
  const sessionId = req.cookies?.guest_session_id as string | undefined;

  const user = await prisma.user.findFirst({ where: { email, deletedAt: null } });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw AppError.unauthorized("Invalid email or password");
  }

  const accessToken = signAccessToken({ sub: user.id, role: user.role });
  const { raw, hash, expiresAt } = generateRefreshToken();

  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: hash,
      expiresAt,
      ipAddress: req.ip,
      userAgent: req.headers["user-agent"],
    },
  });

  // Merge guest cart (by cookie session id) into the now-authenticated user's cart
  await mergeGuestCartIntoUserCart(sessionId, user.id);

  res.json({
    success: true,
    data: {
      accessToken,
      refreshToken: raw,
      user: { id: user.id, email: user.email, role: user.role },
    },
  });
}

/** Rotates refresh tokens: issues a new one, revokes the old, to block replay of stolen tokens. */
export async function refresh(req: Request, res: Response) {
  const { refreshToken } = refreshSchema.parse(req.body);
  const tokenHash = hashRefreshToken(refreshToken);

  const stored = await prisma.refreshToken.findFirst({ where: { tokenHash } });
  if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
    throw AppError.unauthorized("Invalid or expired refresh token");
  }

  const user = await prisma.user.findFirst({ where: { id: stored.userId, deletedAt: null } });
  if (!user) throw AppError.unauthorized("Account no longer active");

  const { raw, hash, expiresAt } = generateRefreshToken();

  await prisma.$transaction([
    prisma.refreshToken.update({ where: { id: stored.id }, data: { revokedAt: new Date() } }),
    prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hash,
        expiresAt,
        ipAddress: req.ip,
        userAgent: req.headers["user-agent"],
      },
    }),
  ]);

  const accessToken = signAccessToken({ sub: user.id, role: user.role });

  res.json({ success: true, data: { accessToken, refreshToken: raw } });
}

export async function logout(req: Request, res: Response) {
  const { refreshToken } = refreshSchema.parse(req.body);
  const tokenHash = hashRefreshToken(refreshToken);

  await prisma.refreshToken.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    await blacklistAccessToken(authHeader.slice("Bearer ".length), ACCESS_TTL_SECONDS);
  }

  res.json({ success: true, data: { message: "Logged out" } });
}

export async function requestPasswordReset(req: Request, res: Response) {
  const { email } = requestPasswordResetSchema.parse(req.body);

  const user = await prisma.user.findFirst({ where: { email, deletedAt: null } });
  // Always respond 200 regardless of whether the account exists, to avoid
  // leaking which emails are registered.
  if (user) {
    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    await redis.set(`pwreset:${tokenHash}`, user.id, "EX", 60 * 60); // 1 hour, single-use
    await sendPasswordResetEmail(email, token);
  }

  res.json({ success: true, data: { message: "If that email exists, a reset link has been sent" } });
}

export async function resetPassword(req: Request, res: Response) {
  const { token, newPassword } = resetPasswordSchema.parse(req.body);
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

  const userId = await redis.get(`pwreset:${tokenHash}`);
  if (!userId) throw AppError.badRequest("Invalid or expired reset token");

  const passwordHash = await hashPassword(newPassword);
  await prisma.user.update({ where: { id: userId }, data: { passwordHash } });

  // Single-use: delete immediately, and revoke all existing sessions for safety
  await redis.del(`pwreset:${tokenHash}`);
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  res.json({ success: true, data: { message: "Password updated" } });
}

async function sendVerificationEmail(email: string, otp: string) {
  await sendVerificationOtpEmail(email, otp);
}

async function sendPasswordResetEmail(email: string, token: string) {
  // FRONTEND_ORIGIN may be a comma-separated list (see app.ts's CORS setup)
  // when multiple frontends share this API — the reset link always uses the
  // FIRST one, since a password-reset email needs exactly one canonical URL,
  // not "whichever origin happened to make the request." Put your primary
  // customer-facing app first in the list if you have more than one origin.
  const primaryOrigin = (process.env.FRONTEND_ORIGIN || "").split(",")[0]?.trim();
  const resetUrl = `${primaryOrigin}/reset-password?token=${token}`;
  await sendPasswordResetEmailReal(email, resetUrl);
}
