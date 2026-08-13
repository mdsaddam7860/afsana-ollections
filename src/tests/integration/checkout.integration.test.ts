import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import "../mocks/stripe.mock";
import { stripeMock } from "../mocks/stripe.mock";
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

describe("checkout flow (createOrder)", () => {
  it("creates an order, decrements stock, clears the cart, and creates a PaymentIntent", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 2);

    const result = await createOrder({
      userId: user.id,
      shippingAddress: testAddress,
      billingAddress: testAddress,
    });

    expect(result.orderId).toBeTruthy();
    expect(result.clientSecret).toBeTruthy();
    expect(stripeMock.paymentIntents.create).toHaveBeenCalledTimes(1);

    const updatedVariant = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(updatedVariant?.stockQuantity).toBe(8); // 10 - 2

    const cartItems = await testDb.cartItem.findMany({ where: {} });
    expect(cartItems).toHaveLength(0);

    const order = await testDb.order.findUnique({ where: { id: result.orderId }, include: { items: true } });
    expect(order?.status).toBe("PENDING");
    expect(order?.items).toHaveLength(1);
    expect(order?.items[0]?.quantity).toBe(2);
    expect(order?.subtotal).toBe(4000); // 20.00 * 2 in cents
  });

  it("rejects checkout when the cart is empty", async () => {
    const { user } = await createUser();
    await expect(
      createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress })
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it("rejects checkout for a user whose email is not verified, even with a non-empty cart", async () => {
    const { user } = await createUser({ emailVerified: false });
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 1);

    await expect(
      createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress })
    ).rejects.toMatchObject({ statusCode: 403 });

    // Confirm nothing was touched — stock must be untouched by a rejected checkout
    const unchanged = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(unchanged?.stockQuantity).toBe(10);
  });

  it("rejects checkout when requested quantity exceeds available stock", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(1);
    await addToCart(user.id, variant.id, 5);

    await expect(
      createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress })
    ).rejects.toMatchObject({ statusCode: 409 });

    // Stock must be untouched after a failed transaction
    const unchanged = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(unchanged?.stockQuantity).toBe(1);
  });

  it("applies a valid discount code and records a redemption", async () => {
    const { user } = await createUser();
    const { variant, category } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 1);

    await testDb.discountCode.create({
      data: {
        code: "SAVE10",
        type: "PERCENTAGE",
        value: 10,
        validFrom: new Date(Date.now() - 86400000),
        validUntil: new Date(Date.now() + 86400000),
        applicableCategories: [],
        applicableProducts: [],
      },
    });

    const result = await createOrder({
      userId: user.id,
      shippingAddress: testAddress,
      billingAddress: testAddress,
      discountCode: "SAVE10",
    });

    const order = await testDb.order.findUnique({ where: { id: result.orderId } });
    expect(order?.discountAmount).toBe(200); // 10% of 2000 cents

    const redemption = await testDb.discountRedemption.findUnique({ where: { orderId: result.orderId } });
    expect(redemption).not.toBeNull();
  });

  it("reverses stock and discount redemption on cancellation of a pending order", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 3);

    await testDb.discountCode.create({
      data: {
        code: "FIXED5",
        type: "FIXED_AMOUNT",
        value: 5,
        validFrom: new Date(Date.now() - 86400000),
        validUntil: new Date(Date.now() + 86400000),
        applicableCategories: [],
        applicableProducts: [],
      },
    });

    const result = await createOrder({
      userId: user.id,
      shippingAddress: testAddress,
      billingAddress: testAddress,
      discountCode: "FIXED5",
    });

    await cancelOrder(result.orderId, user.id);

    const restocked = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(restocked?.stockQuantity).toBe(10); // fully restored

    const order = await testDb.order.findUnique({ where: { id: result.orderId } });
    expect(order?.status).toBe("CANCELLED");

    const redemption = await testDb.discountRedemption.findUnique({ where: { orderId: result.orderId } });
    expect(redemption).toBeNull(); // reversed

    const discount = await testDb.discountCode.findUnique({ where: { code: "FIXED5" } });
    expect(discount?.usageCount).toBe(0); // decremented back
  });
});

describe("currency lock (INR only, no conversion possible)", () => {
  it("Order.totalAmount equals subtotal + tax + shipping - discount exactly, no multiplier", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 1);

    const result = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });

    const order = await testDb.order.findUnique({ where: { id: result.orderId } });
    expect(order?.currency).toBe("inr");

    const expectedTotal = order!.subtotal + order!.taxAmount + order!.shippingAmount - order!.discountAmount;
    expect(order?.totalAmount).toBe(expectedTotal);
    expect(result.totalAmount).toBe(expectedTotal); // response matches the stored row exactly
  });

  it("the Stripe PaymentIntent is created with currency inr and amount equal to totalAmount, nothing else", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 1);

    const result = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });

    expect(stripeMock.paymentIntents.create).toHaveBeenCalledTimes(1);
    const callArgs = stripeMock.paymentIntents.create.mock.calls[0][0];
    expect(callArgs.currency).toBe("inr");
    expect(callArgs.amount).toBe(result.totalAmount);
  });

  it("createOrder no longer accepts a currency argument at all — TypeScript would reject it, this confirms the runtime shape too", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 1);

    // Even if something upstream tried to smuggle a currency field through
    // (e.g. a stale client, a proxy, anything), createOrder's destructuring
    // no longer reads a `currency` key from its input at all — it always
    // uses the hardcoded STORE_CURRENCY constant.
    const result = await createOrder({
      userId: user.id,
      shippingAddress: testAddress,
      billingAddress: testAddress,
      // @ts-expect-error — intentionally passing a field that no longer exists on CreateOrderInput
      currency: "usd",
    });

    const order = await testDb.order.findUnique({ where: { id: result.orderId } });
    expect(order?.currency).toBe("inr"); // smuggled "usd" had no effect
  });
});

describe("returns", () => {
  it("requesting a return does NOT refund or restock — it only marks returnStatus REQUESTED", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 2);

    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });
    await testDb.order.update({ where: { id: orderId }, data: { status: "DELIVERED", paidAt: new Date() } });

    const { requestReturn } = await import("../../services/order.service");
    const result = await requestReturn(orderId, user.id, "Wrong color");

    expect(result.returnStatus).toBe("REQUESTED");
    expect(stripeMock.refunds.create).not.toHaveBeenCalled(); // no refund yet

    const order = await testDb.order.findUnique({ where: { id: orderId } });
    expect(order?.status).toBe("DELIVERED"); // order status itself is untouched at request time
    expect(order?.returnStatus).toBe("REQUESTED");
    expect(order?.returnReason).toBe("Wrong color");

    // Stock must NOT be restored at request time
    const variantAfterRequest = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(variantAfterRequest?.stockQuantity).toBe(8); // still decremented (10 - 2)
  });

  it("rejects a return request on an order that hasn't been delivered", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });
    // still PENDING

    const { requestReturn } = await import("../../services/order.service");
    await expect(requestReturn(orderId, user.id)).rejects.toMatchObject({ statusCode: 400 });
  });

  it("rejects a second return request while one is already pending", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });
    await testDb.order.update({ where: { id: orderId }, data: { status: "DELIVERED", paidAt: new Date() } });

    const { requestReturn } = await import("../../services/order.service");
    await requestReturn(orderId, user.id);
    await expect(requestReturn(orderId, user.id)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("admin approval refunds via Stripe AND restocks inventory together", async () => {
    const { user } = await createUser();
    const { user: admin } = await createUser({ role: "ADMIN" });
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 4);

    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });
    await testDb.order.update({ where: { id: orderId }, data: { status: "DELIVERED", paidAt: new Date() } });

    const { requestReturn, approveReturn } = await import("../../services/order.service");
    await requestReturn(orderId, user.id);

    const beforeApproval = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(beforeApproval?.stockQuantity).toBe(6); // 10 - 4, unchanged until approval

    const result = await approveReturn(orderId, admin.id);
    expect(result.status).toBe("RETURNED");
    expect(result.returnStatus).toBe("APPROVED");
    expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);

    const afterApproval = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(afterApproval?.stockQuantity).toBe(10); // fully restocked after approval

    const order = await testDb.order.findUnique({ where: { id: orderId } });
    expect(order?.status).toBe("RETURNED");
    expect(order?.returnStatus).toBe("APPROVED");
  });

  it("admin rejection does not refund or restock, and leaves order.status untouched", async () => {
    const { user } = await createUser();
    const { user: admin } = await createUser({ role: "ADMIN" });
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 3);

    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });
    await testDb.order.update({ where: { id: orderId }, data: { status: "DELIVERED", paidAt: new Date() } });

    const { requestReturn, rejectReturn } = await import("../../services/order.service");
    await requestReturn(orderId, user.id);

    const result = await rejectReturn(orderId, admin.id, "Item shows signs of use");
    expect(result.returnStatus).toBe("REJECTED");
    expect(stripeMock.refunds.create).not.toHaveBeenCalled();

    const variantAfterRejection = await testDb.productVariant.findUnique({ where: { id: variant.id } });
    expect(variantAfterRejection?.stockQuantity).toBe(7); // 10 - 3, unchanged

    const order = await testDb.order.findUnique({ where: { id: orderId } });
    expect(order?.status).toBe("DELIVERED"); // untouched
    expect(order?.returnStatus).toBe("REJECTED");
  });

  it("rejects approving or rejecting a return that was never requested", async () => {
    const { user } = await createUser();
    const { user: admin } = await createUser({ role: "ADMIN" });
    const { variant } = await createCategoryProductVariant(10);
    await addToCart(user.id, variant.id, 1);
    const { orderId } = await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });
    // never requested a return

    const { approveReturn, rejectReturn } = await import("../../services/order.service");
    await expect(approveReturn(orderId, admin.id)).rejects.toMatchObject({ statusCode: 400 });
    await expect(rejectReturn(orderId, admin.id)).rejects.toMatchObject({ statusCode: 400 });
  });
});
