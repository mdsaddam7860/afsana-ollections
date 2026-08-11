import { prisma } from "../lib/prisma";

/**
 * Merges a guest cart (identified by session_id) into the authenticated user's
 * cart on login. Items are deduplicated by variantId — matching lines have
 * their quantities summed and clamped to available stock; the guest cart is
 * deleted once merged. Runs inside a transaction so a crash mid-merge can't
 * leave duplicate or orphaned cart rows.
 */
export async function mergeGuestCartIntoUserCart(sessionId: string | undefined, userId: string) {
  if (!sessionId) return;

  await prisma.$transaction(async (tx) => {
    const guestCart = await tx.cart.findFirst({
      where: { sessionId, userId: null },
      include: { items: true },
    });
    if (!guestCart || guestCart.items.length === 0) {
      if (guestCart) await tx.cart.delete({ where: { id: guestCart.id } });
      return;
    }

    let userCart = await tx.cart.findFirst({ where: { userId } });
    if (!userCart) {
      userCart = await tx.cart.create({ data: { userId } });
    }

    const existingItems = await tx.cartItem.findMany({ where: { cartId: userCart.id } });
    const existingByVariant = new Map(existingItems.map((i) => [i.variantId, i]));

    for (const guestItem of guestCart.items) {
      const variant = await tx.productVariant.findUnique({ where: { id: guestItem.variantId } });
      if (!variant || !variant.isActive) continue; // drop items no longer sellable

      const existing = existingByVariant.get(guestItem.variantId);
      const desiredQty = (existing?.quantity ?? 0) + guestItem.quantity;
      const clampedQty = Math.min(desiredQty, variant.stockQuantity);
      if (clampedQty <= 0) continue;

      if (existing) {
        await tx.cartItem.update({
          where: { id: existing.id },
          data: { quantity: clampedQty },
        });
      } else {
        await tx.cartItem.create({
          data: { cartId: userCart.id, variantId: guestItem.variantId, quantity: clampedQty },
        });
      }
    }

    // Guest cart items cascade-delete with the cart (hard delete per spec)
    await tx.cart.delete({ where: { id: guestCart.id } });
  });
}
