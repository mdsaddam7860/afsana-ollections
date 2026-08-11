import winston from "winston";
import { Logtail } from "@logtail/node";
import { LogtailTransport } from "@logtail/winston";

const REDACT_KEYS = new Set([
  "password",
  "passwordHash",
  "password_hash",
  "tokenHash",
  "token_hash",
  "refreshToken",
  "refresh_token",
  "accessToken",
  "access_token",
  "authorization",
  "cookie",
]);

/** Recursively replaces sensitive fields with "[REDACTED]" before anything is logged, mirroring the old Pino `redact` behavior. */
function redact(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (REDACT_KEYS.has(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redact(val, depth + 1);
    }
  }
  return out;
}

const redactFormat = winston.format((info) => {
  const { level, message, timestamp, ...rest } = info;
  return { level, message, timestamp, ...(redact(rest) as object) };
});

const transports: winston.transport[] = [
  new winston.transports.Console({
    format:
      process.env.NODE_ENV === "production"
        ? winston.format.json()
        : winston.format.combine(winston.format.colorize(), winston.format.simple()),
  }),
];

// Better Stack (formerly Logtail) — only wired up if a source token is
// configured, so local/dev/test runs never require it.
if (process.env.BETTERSTACK_SOURCE_TOKEN) {
  const logtail = new Logtail(process.env.BETTERSTACK_SOURCE_TOKEN, {
    endpoint: process.env.BETTERSTACK_INGESTING_URL, // e.g. https://in.logs.betterstack.com
  });
  transports.push(new LogtailTransport(logtail));
}

const winstonLogger = winston.createLogger({
  level: process.env.LOG_LEVEL || "info",
  format: winston.format.combine(redactFormat(), winston.format.timestamp()),
  transports,
});

type LogMeta = Record<string, unknown>;

/**
 * Thin wrapper preserving the Pino-style call signature used throughout the
 * codebase — `logger.info({ orderId }, "message")` — so switching the
 * underlying library didn't require touching every call site. Also accepts
 * the plain `logger.info("message")` form.
 */
function makeLevelFn(level: "info" | "warn" | "error" | "debug") {
  return (metaOrMessage: LogMeta | string, message?: string) => {
    if (typeof metaOrMessage === "string") {
      winstonLogger.log(level, metaOrMessage);
    } else {
      winstonLogger.log(level, message ?? "", metaOrMessage);
    }
  };
}

export const logger = {
  info: makeLevelFn("info"),
  warn: makeLevelFn("warn"),
  error: makeLevelFn("error"),
  debug: makeLevelFn("debug"),
};
