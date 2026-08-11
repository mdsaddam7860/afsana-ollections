import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { createReviewSchema, updateReviewSchema, reviewListQuerySchema } from "../schemas/review.schema";
import { createReview, updateReview, deleteReview, listReviewsForProduct } from "../services/review.service";
import { z } from "zod";

export const reviewRouter = Router();

const productIdParamSchema = z.object({ id: z.string().uuid() }).strict();

/** POST /api/products/:id/reviews — verified purchase is auto-detected, not client-supplied */
reviewRouter.post("/products/:id/reviews", requireAuth, async (req, res) => {
  const { id: productId } = productIdParamSchema.parse(req.params);
  const body = createReviewSchema.parse(req.body);

  const review = await createReview(req.user!.id, productId, body);
  res.status(201).json({ success: true, data: review });
});

/** GET /api/products/:id/reviews — public, paginated, average rating included */
reviewRouter.get("/products/:id/reviews", async (req, res) => {
  const { id: productId } = productIdParamSchema.parse(req.params);
  const { page, pageSize, sort } = reviewListQuerySchema.parse(req.query);

  const result = await listReviewsForProduct(productId, page, pageSize, sort);
  res.json({ success: true, data: result });
});

reviewRouter.patch("/reviews/:reviewId", requireAuth, async (req, res) => {
  const body = updateReviewSchema.parse(req.body);
  const review = await updateReview(req.user!.id, req.params.reviewId!, body);
  res.json({ success: true, data: review });
});

reviewRouter.delete("/reviews/:reviewId", requireAuth, async (req, res) => {
  await deleteReview(req.user!.id, req.params.reviewId!, req.user!.role === "ADMIN");
  res.json({ success: true, data: { message: "Review deleted" } });
});
