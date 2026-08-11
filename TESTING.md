# Testing Guide

## Test types in this repo

- **Unit tests** (`src/tests/*.test.ts`, e.g. `money.test.ts`): pure functions, no DB/Redis/network. Run with `npm test`.
- **Integration tests** (`src/tests/integration/*.integration.test.ts`): exercise real service functions against a real (throwaway) Postgres + Redis, with Stripe mocked. Run with `npm run test:integration`.

Keeping them separate matters: unit tests should run in CI on every commit in seconds; integration tests need infra spun up first and take longer.

## What's covered

| File | What it proves |
|---|---|
| `checkout.integration.test.ts` | Full `createOrder` flow: stock decrement, cart clearing, PaymentIntent creation, discount application + redemption recording, cancellation reversing both stock and discount usage; plus the full return request/approve/reject workflow — `requestReturn` moves no money and no stock, only `approveReturn` refunds + restocks together, `rejectReturn` does neither |
| `webhook.integration.test.ts` | Signature failure returns 400; `payment_intent.succeeded` marks order PROCESSING/paidAt; **duplicate event delivery is a no-op** (idempotency); `charge.refunded` marks REFUNDED |
| `api.integration.test.ts` | **REST-level** tests via Supertest against the real Express app (not just service functions): register/login/refresh-rotation, product listing + 404 + validation errors, RBAC 403/401 on protected routes, guest cart cookie flow, health check, resend-verification generic response, email-verification-enforced checkout, and that error responses never leak stack traces |
| `adminCatalog.integration.test.ts` | Categories (public list excludes inactive; admin create/update/deactivate; duplicate-slug 409) and admin products (list includes DRAFT/ARCHIVED unlike the public list; `?status=` filter; create with inline variants; `PATCH` for images/partial fields; soft-delete) |
| `adminOrdersAudit.integration.test.ts` | `GET /admin/orders` (cross-user, unlike customer-scoped `GET /orders`; `?status=` filter; RBAC) and the audit log viewer (`GET /admin/audit-logs`, filtering, and per-record chronological history) |
| `address.integration.test.ts` | Required `fullName`/`phone` enforcement, phone format validation, auto-default on first address, un-defaulting the previous default when a new one is set, max-10-per-user enforcement, default auto-promotion on delete, and that a stranger's address id 404s rather than 403s |
| `media.integration.test.ts` | Signed-upload payload never leaks the Cloudinary secret; confirming a real vs. non-existent vs. wrong-folder upload; delete removes both the DB row and the Cloudinary asset. Uses a Cloudinary mock (`src/tests/mocks/cloudinary.mock.ts`) — never a real network call |
| `discountAdmin.integration.test.ts` | Full admin discount CRUD (create/list/get/update/soft-delete), date-order validation, 404s on a nonexistent code, and the validate-preview endpoint (valid/expired/nonexistent codes, and that preview never records a redemption) |
| `payment.integration.test.ts` | Payment status is scoped to the order's owner (404 for anyone else); create-intent retry reuses an existing PaymentIntent via `retrieve()` rather than creating a duplicate, creates a fresh one when none exists, and rejects for orders no longer PENDING |
| `cartMerge.integration.test.ts` | Guest→user merge: dedup+sum by variant, stock-clamping, dropping inactive variants, no-op with no guest session, guest cart hard-deleted after merge |
| `reviews.integration.test.ts` | Verified-purchase detection only counts PROCESSING/SHIPPED/DELIVERED orders (not PENDING); one review per user per product enforced; average rating aggregation |
| `concurrency.integration.test.ts` | **The most important one** — fires N concurrent checkout attempts against stock < N and asserts exactly `stock` orders succeed, the rest fail with 409, and final stock is never negative. Also checks a cancelled order's stock becomes purchasable again. |

## Running integration tests locally

**Order matters — each step below depends on the previous one actually completing.**

0. Install dependencies (this now also runs `prisma generate` automatically via `postinstall`):
   ```
   npm install
   ```
1. Start Postgres + Redis (one instance each — dev and test share them, see below for how they stay isolated):
   ```
   docker compose up -d postgres redis
   ```
   **Important:** the `hairco_test_db` database is created by `docker/postgres-init/001-create-test-db.sql`, which only runs the *first* time the Postgres container starts on a fresh volume. If you already had this stack running before this change, that database won't exist yet. Fix it once with:
   ```
   docker compose down -v   # wipes the existing dev DB volume — re-seed after
   docker compose up -d postgres redis
   ```
   or, without losing dev data, create it manually:
   ```
   docker compose exec postgres psql -U hairco -d hairco_db -c "CREATE DATABASE hairco_test_db OWNER hairco;"
   ```

2. Generate the initial migration against your **dev** database (one-time step, and again any time `schema.prisma` changes):
   ```
   npx prisma migrate dev --name init
   ```
   This creates `prisma/migrations/<timestamp>_init/migration.sql` and commits it to the repo. **If this step is skipped, later steps will silently do nothing** — `prisma migrate deploy` only applies migrations that already exist, it does not generate them. You'll know this step didn't run if a later command prints "No migration found in prisma/migrations".

3. Apply the manual search/index SQL to your dev database too (tsvector/GIN/trigram indexes aren't expressible in Prisma's schema DSL, so they live outside `prisma/migrations/` in `prisma/manual-sql/`):
   ```
   docker compose exec postgres psql -U hairco -d hairco_db -f /dev/stdin < prisma/manual-sql/001_search_and_indexes.sql
   ```
   (skip this for integration tests — none of the current integration tests exercise search)

4. Apply the same migration to the test database (uses `.env.test`, which points at `hairco_test_db` on the same Postgres instance):
   ```
   npm run test:integration:migrate
   ```
   If this prints "No migration found in prisma/migrations", go back to step 2.

5. Run:
   ```
   npm run test:integration
   ```

There's no separate teardown step for test infra anymore since it's the same containers as dev — just leave them running, or `docker compose down` when you're done with everything.

### How dev and test stay isolated on shared infrastructure

- **Postgres:** one server process, two separate databases (`hairco_db` for dev, `hairco_test_db` for tests). A `TRUNCATE` in test code only ever touches tables inside `hairco_test_db` — it's a completely separate database, not just a separate schema, so there's no way for test cleanup to reach dev tables.
- **Redis:** one server process, two numbered logical databases (`redis://.../0` for dev, `redis://.../1` for test, via `.env` vs `.env.test`). `flushdb()` in test cleanup only clears whichever numbered DB the connection is pointed at.

Each test file calls `resetDatabase()` (a `TRUNCATE ... CASCADE`) and `flushRedis()` in `beforeEach`, so tests don't leak state into each other. They also run with `fileParallelism: false` and a single worker thread (see `vitest.integration.config.ts`) — **both settings are required**, not just one: `singleThread` alone doesn't stop Vitest from interleaving different test *files'* async code on that one thread, and since every file shares one real database, that interleaving caused real foreign-key violations and deadlocks in practice (one file's `TRUNCATE` firing mid-way through another file's fixture setup). `fileParallelism: false` forces files to run fully to completion, one at a time.

## Why Stripe is mocked instead of hit for real

`src/tests/mocks/stripe.mock.ts` replaces the `stripe` package with an in-memory fake via `vi.mock`. This means:
- Tests never make real network calls or need real API keys (`.env.test` has placeholder `sk_test_fake` / `whsec_fake`)
- Webhook tests can hand-construct event payloads instead of needing Stripe's CLI to forward real webhooks
- The signature-failure test forces `constructEvent` to throw, so a genuinely malformed/invalid signature is exercised without needing a real bad signature

The trade-off: **this does not test Stripe integration itself** (correct signature verification against real Stripe payloads, actual PaymentIntent behavior). Before going live, run at least one manual end-to-end test using the Stripe CLI (`stripe listen --forward-to localhost:4000/api/webhooks/stripe`) against the real `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` in a Stripe test-mode account.

## Cloudinary is mocked the same way

`src/tests/mocks/cloudinary.mock.ts` follows the identical pattern as the Stripe mock — an in-memory fake registered via `vi.mock`, so media tests never hit Cloudinary's real API. Tests use `cloudinaryMock.registerFakeAsset(publicId, overrides?)` to simulate "this upload actually completed on Cloudinary's side" before calling the confirm endpoint, since `confirmUpload` independently verifies the asset exists via `cloudinary.api.resource()` rather than trusting the client's claim. Same trade-off as Stripe: this doesn't test the real Cloudinary signed-upload flow end-to-end — verify that manually against a real Cloudinary account before launch.

## Adding new integration tests

- Use `src/tests/helpers/fixtures.ts` (`createUser`, `createCategoryProductVariant`, `addToCart`) rather than hand-rolling Prisma calls in every test — keeps tests focused on behavior, not setup boilerplate.
- Always call `resetDatabase()` + `flushRedis()` in `beforeEach`, and `disconnectAll()` in `afterAll`, or the Postgres connection pool will leak across test files.
- If a test needs Stripe or Cloudinary, import `../mocks/stripe.mock` or `../mocks/cloudinary.mock` for its side effect (`vi.mock(...)`) before importing anything that imports the real package — module mocks must be registered before the mocked module is first required.

## Recommended CI wiring (not included as a workflow file yet)

```yaml
# illustrative — adapt to your CI provider
- run: npm test                                    # fast unit tests, every push
- run: docker compose up -d postgres redis
- run: npx dotenv -e .env.test -- npx prisma migrate deploy
- run: npm run test:integration
```
