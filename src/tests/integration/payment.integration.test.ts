import { describe, it, expect, beforeEach, afterAll } from "vitest";
import "../mocks/stripe.mock";
import { stripeMock } from "../mocks/stripe.mock";
import request from "supertest";
import { app } from "../../app";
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

describe("REST API: payments", () => {
  it("GET /payments/:orderId/status returns the order's payment fields", async () => {
    const { user, accessToken } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });

    const res = await request(app).get(`/api/payments/${orderId}/status`).set("Authorization", `Bearer ${accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(orderId);
    expect(res.body.data.status).toBe("PENDING");
  });

  it("a user cannot see another user's payment status", async () => {
    const { user: owner } = await createUser();
    const { accessToken: strangerToken } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(owner.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: owner.id, shippingAddress: testAddress, billingAddress: testAddress });

    const res = await request(app).get(`/api/payments/${orderId}/status`).set("Authorization", `Bearer ${strangerToken}`);
    expect(res.status).toBe(404);
  });

  it("create-intent retries and reuses the existing PaymentIntent if one already exists", async () => {
    const { user, accessToken } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });

    stripeMock.paymentIntents.create.mockClear(); // clear the call made during createOrder itself

    const res = await request(app)
      .post("/api/payments/create-intent")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ orderId });

    expect(res.status).toBe(200);
    expect(res.body.data.clientSecret).toBeTruthy();
    // Order already had a PaymentIntent from checkout, so retrieve() should be
    // used instead of creating a second, redundant PaymentIntent.
    expect(stripeMock.paymentIntents.retrieve).toHaveBeenCalledTimes(1);
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();
  });

  it("create-intent creates a fresh PaymentIntent when the order has none", async () => {
    const { user, accessToken } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });

    // Simulate the "Stripe call failed after DB commit" recovery scenario from
    // order.service.ts's comments: strip the intent id so create-intent has to
    // make a fresh one.
    await testDb.order.update({ where: { id: orderId }, data: { stripePaymentIntentId: null } });
    stripeMock.paymentIntents.create.mockClear();

    const res = await request(app)
      .post("/api/payments/create-intent")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ orderId });

    expect(res.status).toBe(200);
    expect(stripeMock.paymentIntents.create).toHaveBeenCalledTimes(1);

    const updated = await testDb.order.findUnique({ where: { id: orderId } });
    expect(updated?.stripePaymentIntentId).toBeTruthy();
  });

  it("rejects create-intent for an order that's no longer PENDING", async () => {
    const { user, accessToken } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });
    await testDb.order.update({ where: { id: orderId }, data: { status: "PROCESSING" } });

    const res = await request(app)
      .post("/api/payments/create-intent")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ orderId });

    expect(res.status).toBe(400);
  });

  it("rejects create-intent with no orderId", async () => {
    const { accessToken } = await createUser();
    const res = await request(app).post("/api/payments/create-intent").set("Authorization", `Bearer ${accessToken}`).send({});
    expect(res.status).toBe(400);
  });
});
