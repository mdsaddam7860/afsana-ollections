# Deployment Checklist

## Local dev
1. `cp .env.example .env` and fill in secrets.
2. `docker compose up -d postgres redis`
3. `npm install`
4. `npm run prisma:migrate:dev` (generates the initial migration on first run) then apply `prisma/manual-sql/001_search_and_indexes.sql`
   against the same database (tsvector/GIN/trigram objects aren't expressible in Prisma's schema).
5. `npm run db:seed`
6. `npm run dev`

## Build & run via Docker
```
docker compose up -d --build
```
The `api` service depends on Postgres/Redis health checks before starting.

## Before first production deploy
- [ ] Run `prisma migrate deploy`, then apply `prisma/manual-sql/001_search_and_indexes.sql` against the same database.
- [ ] Rotate `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` to unique, random 32+ byte values — never reuse dev secrets.
- [ ] Confirm `STRIPE_WEBHOOK_SECRET` matches the endpoint registered in the Stripe dashboard for this environment.
- [ ] Set `FRONTEND_ORIGIN` to the exact production origin(s) (no wildcards) — comma-separated if you have more than one (e.g. app + admin dashboard on different subdomains). The password-reset email link always uses the *first* one listed, so put your primary customer-facing app first. CORS is credentialed.
- [ ] Enable TLS termination in front of the app (load balancer/ingress); Helmet's HSTS header assumes HTTPS.
- [ ] Set `NODE_ENV=production`.
- [ ] Verify `/api/health` is wired into your platform's liveness/readiness probes.
- [ ] Confirm SIGTERM is what your orchestrator sends on scale-down/redeploy (the app handles SIGTERM/SIGINT for graceful shutdown).
- [ ] Set `RESEND_API_KEY` (from a verified sending domain at resend.com) and `EMAIL_FROM` — without these, verification/reset/order emails silently just log instead of sending.

## Recent additions (this pass)
- **Admin audit log viewer**: `GET /admin/audit-logs` (filterable by `tableName`/`recordId`/`performedBy`/`action`, paginated) and `GET /admin/audit-logs/record/:tableName/:recordId` (full chronological history for one row — e.g. every status change on a single order). Read-only; there's no edit/delete on audit log rows via the API.
- **Shipping cost is now a configurable per-country rate table** (`src/lib/shipping.ts`) instead of a single hardcoded US-centric flat rate. Still not a real carrier-rate API (needs live carrier credentials this project doesn't have) — but at least India/US/UK get sane, separately-configured defaults, with an explicit fallback for anything else. Swap the lookup for a real carrier API later without touching the call site in `order.service.ts`.
- **OpenAPI 3.0 spec, generated from the same Zod schemas used for runtime validation** (not a hand-maintained duplicate): `GET /api/docs` (Swagger UI) and `GET /api/docs.json` (raw spec). Covers the core, most-integrated endpoints — see `src/openapi/registry.ts` to extend coverage; the Postman collection remains the source of truth for full admin/auxiliary route coverage.

## Security hardening
- Run the container as the non-root `nodejs` user (already set in the Dockerfile).
- Put a WAF / rate limiting layer in front of the LB in addition to the app-level Redis rate limiter.
- Store secrets in a secrets manager (AWS Secrets Manager, Doppler, Vault) — never bake them into the image.
- Enable Postgres SSL (`sslmode=require`) in `DATABASE_URL` for managed DB providers.
- Set `helmet()` CSP directives explicitly once the frontend origin/CDN list is finalized (default policy is a safe starting point but is intentionally generic).
- Restrict media uploads to signed Cloudinary uploads only; the API never proxies raw file bytes, and `confirmUpload` independently verifies the asset exists via the Cloudinary Admin API before writing a `Media` row, so a client can't register an arbitrary external URL.
- Turn on Postgres automated backups + point-in-time recovery; the financial tables (orders, order_items) are the highest-priority data to protect.
- Logging uses Winston, with structured JSON to console always and an optional Better Stack (Logtail) transport enabled by setting `BETTERSTACK_SOURCE_TOKEN`/`BETTERSTACK_INGESTING_URL`. Sensitive fields (passwords, tokens, auth headers) are redacted before anything is logged. Alert on 5xx rate and Stripe webhook failures once logs are flowing into Better Stack.
- Consider moving Stripe webhook event processing to a queue (SQS/BullMQ) if event volume grows, so the webhook endpoint can ack immediately and process asynchronously with retries.

## Resolved since last pass
- `DiscountRedemption` table added — per-user usage limits are now enforced accurately and reversed on order cancellation, instead of being a no-op.
- Stock reservation implemented (`stockReservation.service.ts`): a Redis-backed soft hold is taken for the checkout window before the DB transaction opens, and released in a `finally` block regardless of outcome. The `SELECT ... FOR UPDATE` lock in `createOrder` remains the authoritative oversell guard.
- Discounts CRUD (`/api/admin/discounts`) and `/api/discounts/validate` preview endpoint added.
- `/api/payments/create-intent` (retry) and `/api/payments/:orderId/status` added.
- Media uploads implemented via Cloudinary: `POST /api/admin/upload/sign` (signed direct-upload params), `POST /api/admin/upload/confirm` (verifies + persists a `Media` row), `DELETE /api/admin/media/:id`.
- Users & addresses CRUD added (`/api/users/me`, `/api/users/me/addresses`) with max-10 and one-default-per-type enforcement.
- Integration test suite added — see `TESTING.md`: checkout flow, Stripe webhook idempotency, cart merge, concurrent-checkout oversell protection, reviews (verified-purchase detection), and REST-level API tests, with Stripe mocked and a separate `hairco_test_db` database / Redis logical DB sharing the same dev Postgres/Redis containers (see `docker-compose.yml`).
- Reviews implemented: `POST/GET /api/products/:id/reviews`, `PATCH/DELETE /api/reviews/:reviewId`. Verified-purchase is auto-detected server-side from completed orders (PROCESSING/SHIPPED/DELIVERED) — never client-supplied. One review per user per product enforced via a unique constraint.
- Return/refund flow: `POST /api/orders/:id/return` (customer, only on DELIVERED orders — records a pending request, does NOT refund or restock) → admin decides via `POST /api/admin/orders/:id/return/approve` (refunds via Stripe AND restocks inventory together) or `POST /api/admin/orders/:id/return/reject` (no refund, no stock change, order status untouched).
- Logging switched from Pino to Winston, with an optional Better Stack (Logtail) transport for production (see `BETTERSTACK_SOURCE_TOKEN`/`BETTERSTACK_INGESTING_URL` in `.env.example`). Sensitive fields are still redacted before logging.
- Added `phone` (optional) to both `User` and `Address` — settable at registration, via `PATCH /api/users/me`, and on any address.
- Consolidated dev/test infrastructure to a single `docker-compose.yml`: one Postgres instance hosts both `hairco_db` (dev) and `hairco_test_db` (test, auto-created via `docker/postgres-init/`); one Redis instance uses logical DB 0 for dev and DB 1 for test. No more separate test containers/ports.
- **Shipping-data audit fix**: `Address.fullName` (recipient name, required), `Address.addressLine2` (optional), `Address.phone` (now required, was optional), `User.name` (optional). Checkout's `shippingAddress`/`billingAddress` now go through a real structured schema (`orderAddressSchema`) instead of accepting arbitrary unvalidated JSON — an order can no longer be created with a missing or incomplete address.
- Return workflow reworked into a proper request → admin-decision state machine (`Order.returnStatus`: `REQUESTED`/`APPROVED`/`REJECTED`). Previously `POST /orders/:id/return` refunded immediately on customer request, before any admin review — now it only records the request; `POST /admin/orders/:id/return/approve` refunds + restocks together, and a new `POST /admin/orders/:id/return/reject` does neither.
- New endpoints: `POST /admin/products` (create, with inline variants), `DELETE /admin/products/:id` (soft delete), `GET /admin/orders` (admin-wide order list with `?status=` filter, same envelope shape as `GET /orders`).
- `PATCH /users/me` now accepts `name` in addition to `email`/`phone`.
- Admin-panel gaps closed: `GET /categories` (public) + `POST/PATCH/DELETE /admin/categories` (Category model existed but had zero routes before this); `GET /admin/products` (admin-only list including DRAFT/ARCHIVED, which the public `/products` route always excluded); `PATCH /admin/products/:id` (general update — name/description/price/status/tags/images, closing the gap where a product's `images` array could only ever be set once, at creation, even though the Cloudinary upload flow existed separately and was never synced back into it).
- Testing: added `DISABLE_RATE_LIMIT=true` env toggle (see `.env.example`) to bypass both rate limiters during manual testing, without needing to comment out middleware.
- **Fixed a real bug**: `cancelOrder` and `approveReturn` were calling the Stripe refund API from *inside* a Prisma `$transaction`. Prisma's interactive transactions have a timeout (default 5s); a slow external call risks the transaction closing before the callback finishes, surfacing as `Transaction not found... refers to an old closed transaction` on the very next query made through that `tx` handle. Both functions now call Stripe *outside* any transaction, with the subsequent DB writes wrapped in their own transaction guarded by a conditional `updateMany` (only succeeds if the order is still in the expected prior state), so a duplicate/concurrent call can't double-refund or double-restock.
- `POST /auth/resend-verification` added — reuses the same OTP-issuing logic as `register()`, rate-limited separately from login (`otpResendRateLimiter`), and returns the same generic success message regardless of whether the email exists or is already verified (same pattern as `requestPasswordReset`).
- `createOrder` now enforces `user.emailVerified` server-side, not just client-side — rejects with 403 if unverified, checked before any stock reservation or cart lookup.
- **Real transactional email wired up via Resend** (`src/lib/email.ts`), replacing every previous `logger.info("Sending X email")` stub: verification OTP, password reset (now sends a real reset link, `FRONTEND_ORIGIN` + token), order confirmation, order status change, and payment-failed notifications. If `RESEND_API_KEY` is unset (the default for local/dev), emails are logged instead of sent — nothing breaks without a provider account. Set `RESEND_API_KEY` and `EMAIL_FROM` in production.

## Scaling notes
- The app is stateless (sessions/tokens live in Postgres/Redis), so it can run behind a load balancer with multiple replicas.
- Redis is used for: OTP codes, password reset tokens, access-token blacklist, rate limiting, and stock reservation TTLs — treat it as required infrastructure, not optional caching.
- Serializable isolation is used for order creation to guarantee correctness under concurrent checkouts; monitor for serialization failures under high load and add retry-with-backoff around `createOrder` if needed.
