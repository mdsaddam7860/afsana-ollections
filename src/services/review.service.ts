import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";
import { OrderStatus } from "@prisma/client";

// Orders in any of these statuses represent a completed (paid) purchase.
// PENDING (unpaid) and CANCELLED/REFUNDED don't count as a verified purchase.
const PURCHASE_VERIFIED_STATUSES: OrderStatus[] = ["PROCESSING", "SHIPPED", "DELIVERED"];

/** Checks whether the user has a completed order containing any variant of this product. */
export async function hasVerifiedPurchase(userId: string, productId: string): Promise<boolean> {
  const count = await prisma.orderItem.count({
    where: {
      variant: { productId },
      order: {
        userId,
        status: { in: PURCHASE_VERIFIED_STATUSES },
      },
    },
  });
  return count > 0;
}

export async function createReview(
  userId: string,
  productId: string,
  input: { rating: number; title?: string; body?: string }
) {
  const product = await prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
  if (!product) throw AppError.notFound("Product not found");

  const existing = await prisma.review.findUnique({ where: { productId_userId: { productId, userId } } });
  if (existing) throw AppError.conflict("You have already reviewed this product");

  const isVerifiedPurchase = await hasVerifiedPurchase(userId, productId);

  return prisma.review.create({
    data: {
      productId,
      userId,
      rating: input.rating,
      title: input.title,
      body: input.body,
      isVerifiedPurchase,
    },
  });
}

export async function updateReview(
  userId: string,
  reviewId: string,
  input: { rating?: number; title?: string; body?: string }
) {
  const existing = await prisma.review.findFirst({ where: { id: reviewId, userId } });
  if (!existing) throw AppError.notFound("Review not found");

  return prisma.review.update({ where: { id: reviewId }, data: input });
}

export async function deleteReview(userId: string, reviewId: string, isAdmin: boolean) {
  const existing = await prisma.review.findUnique({ where: { id: reviewId } });
  if (!existing) throw AppError.notFound("Review not found");
  if (existing.userId !== userId && !isAdmin) throw AppError.forbidden();

  await prisma.review.delete({ where: { id: reviewId } });
}

export async function listReviewsForProduct(
  productId: string,
  page: number,
  pageSize: number,
  sort: "newest" | "oldest" | "highest" | "lowest"
) {
  const orderBy =
    sort === "oldest"
      ? { createdAt: "asc" as const }
      : sort === "highest"
      ? { rating: "desc" as const }
      : sort === "lowest"
      ? { rating: "asc" as const }
      : { createdAt: "desc" as const };

  const [items, total, aggregate] = await Promise.all([
    prisma.review.findMany({
      where: { productId },
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { user: { select: { id: true, email: true } } },
    }),
    prisma.review.count({ where: { productId } }),
    prisma.review.aggregate({ where: { productId }, _avg: { rating: true } }),
  ]);

  return {
    items,
    total,
    page,
    pageSize,
    averageRating: aggregate._avg.rating ? Number(aggregate._avg.rating.toFixed(2)) : null,
  };
}
