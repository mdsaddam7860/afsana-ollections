import "express-async-errors";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import { requestLogger } from "./middleware/requestLogger";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { globalApiRateLimiter } from "./middleware/rateLimit";
import { authRouter } from "./routes/auth.routes";
import { productRouter } from "./routes/product.routes";
import { categoryRouter } from "./routes/category.routes";
import { cartRouter } from "./routes/cart.routes";
import { orderRouter } from "./routes/order.routes";
import { discountRouter } from "./routes/discount.routes";
import { paymentRouter } from "./routes/payment.routes";
import { mediaRouter } from "./routes/media.routes";
import { userRouter } from "./routes/user.routes";
import { reviewRouter } from "./routes/review.routes";
import { auditLogRouter } from "./routes/auditLog.routes";
import { docsRouter } from "./routes/docs.routes";
import { webhookRouter } from "./routes/webhook.routes";
import { healthRouter } from "./routes/health.routes";

export const app = express();

app.use(requestLogger);

// Helmet's default CSP blocks Swagger UI's inline <style>/<script> tags.
// A single conditional middleware (rather than two separate app.use(helmet())
// calls) avoids the second, unscoped call re-applying the strict CSP on top
// of the relaxed one for the same request.
const defaultHelmet = helmet();
const relaxedHelmetForDocs = helmet({ contentSecurityPolicy: false });
app.use((req, res, next) => {
  if (req.path.startsWith("/api/docs")) return relaxedHelmetForDocs(req, res, next);
  return defaultHelmet(req, res, next);
});
// FRONTEND_ORIGIN accepts a comma-separated list (e.g. for a marketing site +
// app subdomain, or staging + production during a migration) — split and
// trimmed into an array, then matched via a callback rather than passing the
// array directly to `origin`, so a request with no Origin header (e.g. same-
// origin server-to-server calls, curl, mobile apps) is still allowed through
// rather than rejected outright.
const allowedOrigins = (process.env.FRONTEND_ORIGIN || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error(`Origin ${origin} is not allowed by CORS`));
      }
    },
    credentials: true,
  })
);
app.use(cookieParser(process.env.COOKIE_SECRET));

// Stripe webhooks need the raw body — mounted BEFORE express.json()
app.use("/api", webhookRouter);

app.use(express.json({ limit: "1mb" }));
app.use(globalApiRateLimiter);

app.use("/api", healthRouter);
app.use("/api", authRouter);
app.use("/api", productRouter);
app.use("/api", categoryRouter);
app.use("/api", cartRouter);
app.use("/api", orderRouter);
app.use("/api", discountRouter);
app.use("/api", paymentRouter);
app.use("/api", mediaRouter);
app.use("/api", userRouter);
app.use("/api", reviewRouter);
app.use("/api", auditLogRouter);
app.use("/api", docsRouter);

app.use(notFoundHandler);
app.use(errorHandler);
