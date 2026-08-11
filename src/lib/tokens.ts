import jwt from "jsonwebtoken";
import crypto from "crypto";
import bcrypt from "bcrypt";

export type AccessTokenPayload = {
  sub: string; // user id
  role: "CUSTOMER" | "ADMIN";
};

const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET!;
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET!;
const ACCESS_EXPIRES_IN = process.env.JWT_ACCESS_EXPIRES_IN || "15m";
const REFRESH_EXPIRES_IN = process.env.JWT_REFRESH_EXPIRES_IN || "7d";
const BCRYPT_COST = Number(process.env.BCRYPT_COST_FACTOR || 12);

export function signAccessToken(payload: AccessTokenPayload): string {
  // ACCESS_EXPIRES_IN comes from an env var (plain `string`), but jsonwebtoken's
  // type for `expiresIn` wants a specific literal union ("15m", "7d", etc. from
  // the `ms` package) or a number — not `string` in general. The value is a
  // valid duration string at runtime; this cast is just satisfying the overly
  // narrow type, not bypassing real validation (jwt.sign throws at runtime if
  // the string doesn't parse as a duration).
  return jwt.sign(payload, ACCESS_SECRET, { expiresIn: ACCESS_EXPIRES_IN as jwt.SignOptions["expiresIn"] });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  return jwt.verify(token, ACCESS_SECRET) as AccessTokenPayload;
}

// Refresh tokens are opaque random strings, not JWTs — this avoids leaking
// claims and lets us store only a hash server-side (never the raw token).
export function generateRefreshToken(): { raw: string; hash: string; expiresAt: Date } {
  const raw = crypto.randomBytes(64).toString("hex");
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  const days = parseDurationDays(REFRESH_EXPIRES_IN);
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return { raw, hash, expiresAt };
}

export function hashRefreshToken(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function parseDurationDays(s: string): number {
  const match = /^(\d+)d$/.exec(s);
  return match ? Number(match[1]) : 7;
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_COST);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function generateOtp(): string {
  return crypto.randomInt(100000, 999999).toString();
}
