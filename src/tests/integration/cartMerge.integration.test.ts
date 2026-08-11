import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { resetDatabase, flushRedis, disconnectAll, testDb } from "../helpers/db";
import { createUser, createCategoryProductVariant } from "../helpers/fixtures";
import { mergeGuestCartIntoUserCart } from "../../services/cartMerge.service";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
});

afterAll(async () => {
  await disconnectAll();
});

describe("cart merge on login", () => {
  it("moves guest cart items into a new user cart", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    const sessionId = "guest-session-1";

    const guestCart = await testDb.cart.create({ data: { sessionId } });
    await testDb.cartItem.create({ data: { cartId: guestCart.id, variantId: variant.id, quantity: 2 } });

    await mergeGuestCartIntoUserCart(sessionId, user.id);

    const userCart = await testDb.cart.findFirst({ where: { userId: user.id }, include: { items: true } });
    expect(userCart?.items).toHaveLength(1);
    expect(userCart?.items[0]?.quantity).toBe(2);

    const staleGuestCart = await testDb.cart.findUnique({ where: { id: guestCart.id } });
    expect(staleGuestCart).toBeNull(); // hard-deleted per spec
  });

  it("dedupes by variant, summing quantities when the user already has the same item", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    const sessionId = "guest-session-2";

    const userCart = await testDb.cart.create({ data: { userId: user.id } });
    await testDb.cartItem.create({ data: { cartId: userCart.id, variantId: variant.id, quantity: 1 } });

    const guestCart = await testDb.cart.create({ data: { sessionId } });
    await testDb.cartItem.create({ data: { cartId: guestCart.id, variantId: variant.id, quantity: 4 } });

    await mergeGuestCartIntoUserCart(sessionId, user.id);

    const items = await testDb.cartItem.findMany({ where: { cartId: userCart.id } });
    expect(items).toHaveLength(1);
    expect(items[0]?.quantity).toBe(5); // 1 + 4, summed not duplicated
  });

  it("clamps merged quantity to available stock", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(3); // only 3 in stock
    const sessionId = "guest-session-3";

    const guestCart = await testDb.cart.create({ data: { sessionId } });
    await testDb.cartItem.create({ data: { cartId: guestCart.id, variantId: variant.id, quantity: 10 } });

    await mergeGuestCartIntoUserCart(sessionId, user.id);

    const userCart = await testDb.cart.findFirst({ where: { userId: user.id }, include: { items: true } });
    expect(userCart?.items[0]?.quantity).toBe(3); // clamped down to stock
  });

  it("drops items whose variant is no longer active", async () => {
    const { user } = await createUser();
    const { variant } = await createCategoryProductVariant(10);
    await testDb.productVariant.update({ where: { id: variant.id }, data: { isActive: false } });
    const sessionId = "guest-session-4";

    const guestCart = await testDb.cart.create({ data: { sessionId } });
    await testDb.cartItem.create({ data: { cartId: guestCart.id, variantId: variant.id, quantity: 2 } });

    await mergeGuestCartIntoUserCart(sessionId, user.id);

    const userCart = await testDb.cart.findFirst({ where: { userId: user.id }, include: { items: true } });
    expect(userCart?.items ?? []).toHaveLength(0);
  });

  it("is a no-op when there is no guest session", async () => {
    const { user } = await createUser();
    await expect(mergeGuestCartIntoUserCart(undefined, user.id)).resolves.not.toThrow();
  });
});
