import { describe, it, expect, beforeEach, afterAll } from "vitest";
import "../mocks/stripe.mock";
import { stripeMock } from "../mocks/stripe.mock";
import { resetDatabase, flushRedis, disconnectAll, testDb } from "../helpers/db";
import { createUser, createCategoryProductVariant, addToCart, testAddress } from "../helpers/fixtures";
import { createOrder } from "../../services/order.service";
import { handleStripeWebhook } from "../../controllers/stripeWebhook.controller";

function fakeReqRes(eventBody: object) {
  const req: any = {
    headers: { "stripe-signature": "fake_sig" },
    body: Buffer.from(JSON.stringify(eventBody)),
  };
  const res: any = {
    statusCode: 200,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.payload = payload;
      return this;
    },
  };
  return { req, res };
}

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
  stripeMock.reset();
});

afterAll(async () => {
  await disconnectAll();
});

describe("stripe webhook handler", () => {
  it("marks an order PROCESSING and sets paidAt on payment_intent.succeeded", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });

    const event = {
      id: "evt_test_1",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_test_1", metadata: { orderId } } },
    };
    const { req, res } = fakeReqRes(event);

    await handleStripeWebhook(req, res);

    expect(res.statusCode).toBe(200);
    const order = await testDb.order.findUnique({ where: { id: orderId } });
    expect(order?.status).toBe("PROCESSING");
    expect(order?.paidAt).not.toBeNull();
  });

  it("does not reprocess a duplicate event id (idempotency)", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });

    const event = {
      id: "evt_test_dup",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_test_dup", metadata: { orderId } } },
    };

    const first = fakeReqRes(event);
    await handleStripeWebhook(first.req, first.res);
    expect(first.res.payload.duplicate).toBeUndefined();

    // Manually flip the order back to simulate "already processed" being the
    // only reason a second delivery shouldn't re-apply side effects.
    await testDb.order.update({ where: { id: orderId }, data: { status: "SHIPPED" } });

    const second = fakeReqRes(event);
    await handleStripeWebhook(second.req, second.res);
    expect(second.res.payload.duplicate).toBe(true);

    // Status must remain whatever it was set to after the first (real) processing —
    // the duplicate delivery must not have run onPaymentSucceeded again and reverted it.
    const order = await testDb.order.findUnique({ where: { id: orderId } });
    expect(order?.status).toBe("SHIPPED");
  });

  it("marks order REFUNDED on charge.refunded", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(5);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });
    await testDb.order.update({ where: { id: orderId }, data: { stripePaymentIntentId: "pi_refund_test" } });

    const event = {
      id: "evt_refund_1",
      type: "charge.refunded",
      data: { object: { payment_intent: "pi_refund_test" } },
    };
    const { req, res } = fakeReqRes(event);

    await handleStripeWebhook(req, res);

    const order = await testDb.order.findUnique({ where: { id: orderId } });
    expect(order?.status).toBe("REFUNDED");
  });

  it("rejects events with an invalid signature", async () => {
    stripeMock.webhooks.constructEvent.mockImplementationOnce(() => {
      throw new Error("invalid signature");
    });
    const { req, res } = fakeReqRes({ id: "evt_bad", type: "payment_intent.succeeded", data: { object: {} } });

    await handleStripeWebhook(req, res);

    expect(res.statusCode).toBe(400);
  });
});
