import { NextFunction, Request, Response } from "express";
import { AppError } from "../lib/errors";
import { verifyAccessToken } from "../lib/tokens";
import { redis } from "../lib/redis";
import { prisma } from "../lib/prisma";
import crypto from "crypto";

declare global {
  namespace Express {
    interface Request {
      user?: { id: string; role: "CUSTOMER" | "ADMIN" };
    }
  }
}

/**
 * Verifies the access JWT from the Authorization header, checks it hasn't
 * been blacklisted (logout), and attaches req.user. Throws 401 otherwise.
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    throw AppError.unauthorized("Missing bearer token");
  }
  const token = header.slice("Bearer ".length);

  // Blacklist check (populated on logout, keyed by token hash, TTL = remaining token life)
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const isBlacklisted = await redis.get(`blacklist:access:${tokenHash}`);
  if (isBlacklisted) {
    throw AppError.unauthorized("Token has been revoked");
  }

  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, role: payload.role };
    next();
  } catch {
    throw AppError.unauthorized("Invalid or expired access token");
  }
}

/** Optional auth: attaches req.user if a valid token is present, but does not require one (used for guest-or-user cart routes). */
export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return next();
  try {
    const token = header.slice("Bearer ".length);
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, role: payload.role };
  } catch {
    // ignore invalid token for optional auth
  }
  next();
}

/** RBAC guard factory: requireRole("ADMIN") */
export function requireRole(...roles: Array<"CUSTOMER" | "ADMIN">) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw AppError.unauthorized();
    if (!roles.includes(req.user.role)) {
      throw AppError.forbidden("You do not have permission to perform this action");
    }
    next();
  };
}

/** Ensures a customer can only access their own resource (userId param/body must match req.user.id), bypassed for admins. */
export function requireOwnershipOrAdmin(resourceUserId: string, req: Request) {
  if (!req.user) throw AppError.unauthorized();
  if (req.user.role === "ADMIN") return;
  if (req.user.id !== resourceUserId) throw AppError.forbidden();
}

/** Blacklists the current access token until its natural expiry (used on logout). */
export async function blacklistAccessToken(token: string, expiresInSeconds: number) {
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  await redis.set(`blacklist:access:${tokenHash}`, "1", "EX", Math.max(expiresInSeconds, 1));
}

/** Confirms the given user still exists and is not soft-deleted (defense in depth beyond JWT trust). */
export async function assertActiveUser(userId: string) {
  const user = await prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
  if (!user) throw AppError.unauthorized("Account no longer active");
  return user;
}
