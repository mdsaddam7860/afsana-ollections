import rateLimit from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { redis } from "../lib/redis";

// Set DISABLE_RATE_LIMIT=true in .env to bypass both limiters below — for
// local/manual testing only. Deliberately env-gated rather than a code
// comment-out, so it can't accidentally ship enabled in production (nothing
// sets this in .env.example beyond a commented-out reminder) and there's a
// single obvious place to flip it back off.
const RATE_LIMITING_DISABLED = process.env.DISABLE_RATE_LIMIT === "true";

const passthrough = (_req: any, _res: any, next: any) => next();

export const loginRateLimiter = RATE_LIMITING_DISABLED
  ? passthrough
  : rateLimit({
      windowMs: 15 * 60 * 1000, // 15 min
      limit: 5,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: (req) => req.ip ?? "unknown",
      store: new RedisStore({
        // @ts-expect-error - ioredis call signature matches redis-rate-limit expectations
        sendCommand: (...args: string[]) => redis.call(...args),
        prefix: "rl:login:",
      }),
      message: {
        success: false,
        error: { code: "TOO_MANY_REQUESTS", message: "Too many login attempts, try again later", details: [] },
      },
    });

export const globalApiRateLimiter = RATE_LIMITING_DISABLED
  ? passthrough
  : rateLimit({
      windowMs: 60 * 1000,
      limit: 120,
      standardHeaders: true,
      legacyHeaders: false,
      store: new RedisStore({
        // @ts-expect-error see above
        sendCommand: (...args: string[]) => redis.call(...args),
        prefix: "rl:global:",
      }),
    });

/** Same shape as loginRateLimiter but a separate bucket — used for OTP/verification-resend endpoints so it can't be used to spam an inbox, without sharing a counter with unrelated login attempts. */
export const otpResendRateLimiter = RATE_LIMITING_DISABLED
  ? passthrough
  : rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 5,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: (req) => req.ip ?? "unknown",
      store: new RedisStore({
        // @ts-expect-error see above
        sendCommand: (...args: string[]) => redis.call(...args),
        prefix: "rl:otp-resend:",
      }),
      message: {
        success: false,
        error: { code: "TOO_MANY_REQUESTS", message: "Too many requests, try again later", details: [] },
      },
    });

/** Separate bucket from otpResendRateLimiter — SMS costs real money per send, so this stays isolated rather than sharing a counter with email-resend spam prevention. */
export const phoneOtpRateLimiter = RATE_LIMITING_DISABLED
  ? passthrough
  : rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 5,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: (req) => req.ip ?? "unknown",
      store: new RedisStore({
        // @ts-expect-error see above
        sendCommand: (...args: string[]) => redis.call(...args),
        prefix: "rl:phone-otp:",
      }),
      message: {
        success: false,
        error: { code: "TOO_MANY_REQUESTS", message: "Too many requests, try again later", details: [] },
      },
    });
