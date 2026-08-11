import { testDb } from "./db";
import { hashPassword, signAccessToken } from "../../lib/tokens";

export async function createUser(
  overrides: Partial<{ email: string; role: "CUSTOMER" | "ADMIN"; password: string; emailVerified: boolean }> = {}
) {
  const password = overrides.password ?? "Password123!";
  const passwordHash = await hashPassword(password);
  const user = await testDb.user.create({
    data: {
      email: overrides.email ?? `user_${Date.now()}_${Math.random().toString(36).slice(2)}@test.com`,
      passwordHash,
      role: overrides.role ?? "CUSTOMER",
      emailVerified: overrides.emailVerified ?? true,
    },
  });
  const accessToken = signAccessToken({ sub: user.id, role: user.role });
  return { user, password, accessToken };
}

export async function createCategoryProductVariant(stockQuantity = 10) {
  const category = await testDb.category.create({
    data: { name: "Clips", slug: `clips-${Date.now()}-${Math.random().toString(36).slice(2)}` },
  });
  const product = await testDb.product.create({
    data: {
      name: "Test Clip",
      slug: `test-clip-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      basePrice: 20.0,
      categoryId: category.id,
      status: "ACTIVE",
    },
  });
  const variant = await testDb.productVariant.create({
    data: {
      productId: product.id,
      sku: `SKU-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      variantName: "Default",
      attributes: { color: "black" },
      priceAdjustment: 0,
      stockQuantity,
      isActive: true,
    },
  });
  return { category, product, variant };
}

export async function addToCart(userId: string, variantId: string, quantity: number) {
  let cart = await testDb.cart.findFirst({ where: { userId } });
  if (!cart) cart = await testDb.cart.create({ data: { userId } });
  return testDb.cartItem.create({ data: { cartId: cart.id, variantId, quantity } });
}

export function authHeader(accessToken: string) {
  return { Authorization: `Bearer ${accessToken}` };
}

/** Minimal valid address matching orderAddressSchema, for tests that call createOrder directly. */
export const testAddress = {
  fullName: "Test Buyer",
  phone: "+15555550123",
  street: "123 Main St",
  city: "Patna",
  state: "Bihar",
  postalCode: "800001",
  country: "IN",
};
