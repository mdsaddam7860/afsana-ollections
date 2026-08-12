import { z } from "zod";

export const createReviewSchema = z
  .object({
    rating: z.coerce.number().int().min(1).max(5),
    title: z.string().trim().max(150).optional(),
    body: z.string().trim().max(3000).optional(),
  })
  .strict();

export const updateReviewSchema = z
  .object({
    rating: z.coerce.number().int().min(1).max(5).optional(),
    title: z.string().trim().max(150).optional(),
    body: z.string().trim().max(3000).optional(),
  })
  .strict();

export const reviewListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    sort: z.enum(["newest", "oldest", "highest", "lowest"]).default("newest"),
  })
  .strict();
