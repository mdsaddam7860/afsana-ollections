import { describe, it, expect, beforeEach, afterAll } from "vitest";
import "../mocks/stripe.mock";
import { stripeMock } from "../mocks/stripe.mock";
import request from "supertest";
import { app } from "../../app";
import { resetDatabase, flushRedis, disconnectAll, testDb } from "../helpers/db";
import { createUser, createCategoryProductVariant, addToCart, testAddress } from "../helpers/fixtures";
import { createOrder, cancelOrder } from "../../services/order.service";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
  stripeMock.reset();
});

afterAll(async () => {
  await disconnectAll();
});

describe("payment methods: COD", () => {
  it("skips Stripe entirely and goes straight to PROCESSING", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);

    const result = await createOrder({
      userId: user.id,
      shippingAddress: testAddress,
      billingAddress: testAddress,
      paymentMethod: "COD",
    });

    expect(result.clientSecret).toBeNull();
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();

    const order = await testDb.order.findUnique({ where: { id: result.orderId } });
    expect(order?.status).toBe("PROCESSING");
    expect(order?.paymentMethod).toBe("COD");
    expect(order?.paidAt).toBeNull();
  });

  it("is cancellable while PROCESSING (unlike a paid card order)", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 2);

    const result = await createOrder({
      userId: user.id,
      shippingAddress: testAddress,
      billingAddress: testAddress,
      paymentMethod: "COD",
    });

    await cancelOrder(result.orderId, user.id);

    const order = await testDb.order.findUnique({ where: { id: result.orderId } });
    expect(order?.status).toBe("CANCELLED");

    const restocked = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(restocked?.stockQuantity).toBe(5); // fully restored
  });

  it("marking a COD order DELIVERED automatically sets paidAt", async () => {
    const { user } = await createUser();
    const { accessToken: adminToken } = await createUser({ role: "ADMIN" });
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);

    const result = await createOrder({
      userId: user.id,
      shippingAddress: testAddress,
      billingAddress: testAddress,
      paymentMethod: "COD",
    });

    // Skip straight to DELIVERED for the test (normally SHIPPED first)
    await request(app)
      .patch(`/api/admin/orders/${result.orderId}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: "DELIVERED" });

    const order = await testDb.order.findUnique({ where: { id: result.orderId } });
    expect(order?.status).toBe("DELIVERED");
    expect(order?.paidAt).not.toBeNull();
  });

  it("does not overwrite an already-recorded paidAt for a CARD order marked DELIVERED", async () => {
    const { user } = await createUser();
    const { accessToken: adminToken } = await createUser({ role: "ADMIN" });
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);

    const result = await createOrder({
      userId: user.id,
      shippingAddress: testAddress,
      billingAddress: testAddress,
      paymentMethod: "CARD",
    });

    const originalPaidAt = new Date("2026-01-01T00:00:00Z");
    await testDb.order.update({ where: { id: result.orderId }, data: { status: "SHIPPED", paidAt: originalPaidAt } });

    await request(app)
      .patch(`/api/admin/orders/${result.orderId}/status`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: "DELIVERED" });

    const order = await testDb.order.findUnique({ where: { id: result.orderId } });
    expect(order?.paidAt?.toISOString()).toBe(originalPaidAt.toISOString());
  });
});

describe("payment methods: UPI", () => {
  it("goes through the same Stripe flow as CARD, just tagged differently", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);

    const result = await createOrder({
      userId: user.id,
      shippingAddress: testAddress,
      billingAddress: testAddress,
      paymentMethod: "UPI",
    });

    expect(result.clientSecret).toBeTruthy();
    expect(stripeMock.paymentIntents.create).toHaveBeenCalledTimes(1);

    const order = await testDb.order.findUnique({ where: { id: result.orderId } });
    expect(order?.paymentMethod).toBe("UPI");
    expect(order?.status).toBe("PENDING"); // same as CARD — waits for Stripe confirmation
  });
});

describe("numeric coercion fix (discount value etc.)", () => {
  it("accepts a discount value sent as a string, the way HTML forms actually send it", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });

    const res = await request(app)
      .post("/api/admin/discounts")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        code: "STRINGVAL",
        type: "PERCENTAGE",
        value: "20", // string, not number — this is exactly what broke before
        validFrom: "2026-01-01T00:00:00.000Z",
        validUntil: "2027-01-01T00:00:00.000Z",
      });

    expect(res.status).toBe(201);
    expect(Number(res.body.data.value)).toBe(20);
  });

  it("still rejects a genuinely invalid (non-numeric) value", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });

    const res = await request(app)
      .post("/api/admin/discounts")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        code: "BADVAL",
        type: "PERCENTAGE",
        value: "not-a-number",
        validFrom: "2026-01-01T00:00:00.000Z",
        validUntil: "2027-01-01T00:00:00.000Z",
      });

    expect(res.status).toBe(400);
  });
});
