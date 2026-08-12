import { Router } from "express";
import { v4 as uuid } from "uuid";
import { z } from "zod";
import { optionalAuth } from "../middleware/auth";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { mergeGuestCartIntoUserCart } from "../services/cartMerge.service";

export const cartRouter = Router();

const GUEST_COOKIE = "guest_session_id";
const GUEST_TTL_DAYS = Number(process.env.GUEST_CART_TTL_DAYS || 30);

function ensureGuestSession(req: any, res: any): string {
  let sessionId = req.cookies?.[GUEST_COOKIE];
  if (!sessionId) {
    sessionId = uuid();
    res.cookie(GUEST_COOKIE, sessionId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: GUEST_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
  }
  return sessionId;
}

async function getOrCreateCart(userId: string | undefined, sessionId: string) {
  if (userId) {
    let cart = await prisma.cart.findFirst({ where: { userId } });
    if (!cart) cart = await prisma.cart.create({ data: { userId } });
    return cart;
  }
  let cart = await prisma.cart.findFirst({ where: { sessionId, userId: null } });
  if (!cart) {
    cart = await prisma.cart.create({
      data: { sessionId, expiresAt: new Date(Date.now() + GUEST_TTL_DAYS * 86400000) },
    });
  }
  return cart;
}

cartRouter.get("/cart", optionalAuth, async (req, res) => {
  const sessionId = ensureGuestSession(req, res);
  const cart = await getOrCreateCart(req.user?.id, sessionId);
  const items = await prisma.cartItem.findMany({
    where: { cartId: cart.id },
    include: { variant: { include: { product: true } } },
  });
  res.json({ success: true, data: { cartId: cart.id, items } });
});

const addItemSchema = z.object({ variantId: z.string().uuid(), quantity: z.coerce.number().int().min(1).max(50) }).strict();

cartRouter.post("/cart/items", optionalAuth, async (req, res) => {
  const { variantId, quantity } = addItemSchema.parse(req.body);
  const sessionId = ensureGuestSession(req, res);
  const cart = await getOrCreateCart(req.user?.id, sessionId);

  const variant = await prisma.productVariant.findUnique({ where: { id: variantId } });
  if (!variant || !variant.isActive) throw AppError.notFound("Variant not found");

  const existing = await prisma.cartItem.findUnique({
    where: { cartId_variantId: { cartId: cart.id, variantId } },
  });
  const desiredQty = (existing?.quantity ?? 0) + quantity;
  if (desiredQty > variant.stockQuantity) {
    throw AppError.conflict(`Only ${variant.stockQuantity} in stock`);
  }

  const item = existing
    ? await prisma.cartItem.update({ where: { id: existing.id }, data: { quantity: desiredQty } })
    : await prisma.cartItem.create({ data: { cartId: cart.id, variantId, quantity } });

  res.status(201).json({ success: true, data: item });
});

const updateItemSchema = z.object({ quantity: z.coerce.number().int().min(1).max(50) }).strict();

cartRouter.patch("/cart/items/:id", optionalAuth, async (req, res) => {
  const { quantity } = updateItemSchema.parse(req.body);
  const item = await prisma.cartItem.findUnique({ where: { id: req.params.id }, include: { variant: true } });
  if (!item) throw AppError.notFound("Cart item not found");
  if (quantity > item.variant.stockQuantity) {
    throw AppError.conflict(`Only ${item.variant.stockQuantity} in stock`);
  }
  const updated = await prisma.cartItem.update({ where: { id: item.id }, data: { quantity } });
  res.json({ success: true, data: updated });
});

cartRouter.delete("/cart/items/:id", optionalAuth, async (req, res) => {
  await prisma.cartItem.delete({ where: { id: req.params.id } }).catch(() => {
    throw AppError.notFound("Cart item not found");
  });
  res.json({ success: true, data: { message: "Item removed" } });
});

cartRouter.post("/cart/merge", optionalAuth, async (req, res) => {
  if (!req.user) throw AppError.unauthorized("Must be logged in to merge cart");
  const sessionId = req.cookies?.[GUEST_COOKIE];
  await mergeGuestCartIntoUserCart(sessionId, req.user.id);
  res.clearCookie(GUEST_COOKIE);
  res.json({ success: true, data: { message: "Cart merged" } });
});
