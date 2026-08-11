import { NextFunction, Request, Response } from "express";
import { v4 as uuid } from "uuid";
import { logger } from "../lib/logger";

/**
 * Attaches a request id (reusing an inbound x-request-id header if present)
 * and logs one line per request on completion, replacing pino-http's role
 * now that logging runs through Winston/Better Stack instead of Pino.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const id = (req.headers["x-request-id"] as string) || uuid();
  (req as any).id = id;
  res.setHeader("x-request-id", id);

  const start = Date.now();
  res.on("finish", () => {
    const durationMs = Date.now() - start;
    const meta = {
      requestId: id,
      method: req.method,
      url: req.originalUrl,
      statusCode: res.statusCode,
      durationMs,
    };
    if (res.statusCode >= 500) {
      logger.error(meta, "request completed");
    } else if (res.statusCode >= 400) {
      logger.warn(meta, "request completed");
    } else {
      logger.info(meta, "request completed");
    }
  });

  next();
}
