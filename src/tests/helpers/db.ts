import { PrismaClient } from "@prisma/client";
import { redis } from "../../lib/redis";

export const testDb = new PrismaClient();

/**
 * Truncates every app table and restarts identity sequences, run in
 * beforeEach so tests never see leftover state from a previous test. Uses
 * TRUNCATE ... CASCADE in one statement so FK order doesn't matter.
 */
export async function resetDatabase() {
  const tables = [
    "audit_logs",
    "discount_redemptions",
    "processed_stripe_events",
    "reviews",
    "media",
    "order_items",
    "orders",
    "cart_items",
    "carts",
    "product_variants",
    "products",
    "categories",
    "discount_codes",
    "addresses",
    "refresh_tokens",
    "users",
  ];
  await testDb.$executeRawUnsafe(`TRUNCATE TABLE ${tables.join(", ")} RESTART IDENTITY CASCADE;`);
}

export async function flushRedis() {
  await redis.flushdb();
}

export async function disconnectAll() {
  await testDb.$disconnect();
  redis.disconnect();
}
