import { describe, it, expect, beforeEach, afterAll } from "vitest";
import "../mocks/stripe.mock";
import { stripeMock } from "../mocks/stripe.mock";
import { resetDatabase, flushRedis, disconnectAll, testDb } from "../helpers/db";
import { createUser, createCategoryProductVariant, addToCart, testAddress } from "../helpers/fixtures";
import { createOrder } from "../../services/order.service";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
  stripeMock.reset();
});

afterAll(async () => {
  await disconnectAll();
});

describe("concurrent checkout / oversell protection", () => {
  it("only allows as many concurrent checkouts to succeed as there is stock, never oversells", async () => {
    // 5 units of stock, 8 users each trying to buy 1 concurrently.
    const { variant } = await createCategoryProductVariant(5);

    const buyers = await Promise.all(Array.from({ length: 8 }, () => createUser()));
    for (const { user } of buyers) {
      await addToCart(user.id, variant.id, 1);
    }

    const results = await Promise.allSettled(
      buyers.map(({ user }) =>
        createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress })
      )
    );

    const succeeded = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");

    // Exactly 5 should succeed (matching stock); the rest should fail with a
    // conflict, not silently succeed or corrupt stock into negative numbers.
    expect(succeeded).toHaveLength(5);
    expect(failed).toHaveLength(3);

    const finalVariant = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(finalVariant?.stockQuantity).toBe(0);
    expect(finalVariant!.stockQuantity).toBeGreaterThanOrEqual(0); // never negative

    // Every failed attempt should be our conflict error, not some unrelated crash
    for (const r of failed) {
      if (r.status === "rejected") {
        expect(r.reason.statusCode).toBe(409);
      }
    }

    const orderCount = await testDb.order.count();
    expect(orderCount).toBe(5);
  });

  it("allows a second buyer to succeed after a prior order for the same variant is cancelled", async () => {
    const { variant } = await createCategoryProductVariant(1);
    const { user: buyer1 } = await createUser();
    const { user: buyer2 } = await createUser();

    await addToCart(buyer1.id, variant.id, 1);
    const order1 = await createOrder({ userId: buyer1.id, shippingAddress: testAddress, billingAddress: testAddress });

    await addToCart(buyer2.id, variant.id, 1);
    await expect(
      createOrder({ userId: buyer2.id, shippingAddress: testAddress, billingAddress: testAddress })
    ).rejects.toMatchObject({ statusCode: 409 });

    const { cancelOrder } = await import("../../services/order.service");
    await cancelOrder(order1.orderId, buyer1.id);

    // Buyer 2's cart item is still there (their createOrder attempt failed
    // before decrementing anything), so retry should now succeed.
    const retry = await createOrder({ userId: buyer2.id, shippingAddress: testAddress, billingAddress: testAddress });
    expect(retry.orderId).toBeTruthy();
  });
});
