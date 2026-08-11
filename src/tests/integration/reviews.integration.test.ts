import { describe, it, expect, beforeEach, afterAll } from "vitest";
import "../mocks/stripe.mock";
import { resetDatabase, flushRedis, disconnectAll, testDb } from "../helpers/db";
import { createUser, createCategoryProductVariant, testAddress } from "../helpers/fixtures";
import { createReview, listReviewsForProduct, hasVerifiedPurchase } from "../../services/review.service";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
});

afterAll(async () => {
  await disconnectAll();
});

describe("reviews", () => {
  it("marks a review as verified when the user has a paid order for that product", async () => {
    const { user } = await createUser();
    const { product, variant } = await createCategoryProductVariant(10);

    const order = await testDb.order.create({
      data: {
        userId: user.id,
        status: "DELIVERED",
        totalAmount: 2000,
        subtotal: 2000,
        taxAmount: 0,
        shippingAmount: 0,
        shippingAddress: testAddress,
        billingAddress: testAddress,
        items: {
          create: [
            {
              variantId: variant.id,
              productName: product.name,
              variantName: variant.variantName,
              sku: variant.sku,
              unitPrice: 2000,
              quantity: 1,
              totalPrice: 2000,
            },
          ],
        },
      },
    });
    void order;

    const verified = await hasVerifiedPurchase(user.id, product.id);
    expect(verified).toBe(true);

    const review = await createReview(user.id, product.id, { rating: 5, title: "Great!" });
    expect(review.isVerifiedPurchase).toBe(true);
  });

  it("marks a review as unverified when there is no completed order for that product", async () => {
    const { user } = await createUser();
    const { product } = await createCategoryProductVariant(10);

    const review = await createReview(user.id, product.id, { rating: 4 });
    expect(review.isVerifiedPurchase).toBe(false);
  });

  it("does not count a PENDING (unpaid) order as a verified purchase", async () => {
    const { user } = await createUser();
    const { product, variant } = await createCategoryProductVariant(10);

    await testDb.order.create({
      data: {
        userId: user.id,
        status: "PENDING",
        totalAmount: 2000,
        subtotal: 2000,
        taxAmount: 0,
        shippingAmount: 0,
        shippingAddress: testAddress,
        billingAddress: testAddress,
        items: {
          create: [
            {
              variantId: variant.id,
              productName: product.name,
              variantName: variant.variantName,
              sku: variant.sku,
              unitPrice: 2000,
              quantity: 1,
              totalPrice: 2000,
            },
          ],
        },
      },
    });

    const verified = await hasVerifiedPurchase(user.id, product.id);
    expect(verified).toBe(false);
  });

  it("rejects a second review from the same user on the same product", async () => {
    const { user } = await createUser();
    const { product } = await createCategoryProductVariant(10);

    await createReview(user.id, product.id, { rating: 3 });
    await expect(createReview(user.id, product.id, { rating: 5 })).rejects.toMatchObject({ statusCode: 409 });
  });

  it("computes the average rating across all reviews for a product", async () => {
    const { product } = await createCategoryProductVariant(10);
    const { user: u1 } = await createUser();
    const { user: u2 } = await createUser();
    const { user: u3 } = await createUser();

    await createReview(u1.id, product.id, { rating: 5 });
    await createReview(u2.id, product.id, { rating: 3 });
    await createReview(u3.id, product.id, { rating: 4 });

    const result = await listReviewsForProduct(product.id, 1, 20, "newest");
    expect(result.total).toBe(3);
    expect(result.averageRating).toBe(4); // (5+3+4)/3
  });
});
