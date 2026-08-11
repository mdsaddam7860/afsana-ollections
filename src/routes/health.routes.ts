import { Router } from "express";
import { prisma } from "../lib/prisma";
import { redis } from "../lib/redis";

export const healthRouter = Router();

healthRouter.get("/health", async (_req, res) => {
  const [dbOk, redisOk] = await Promise.all([
    prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
    redis.ping().then((r) => r === "PONG").catch(() => false),
  ]);

  const healthy = dbOk && redisOk;
  res.status(healthy ? 200 : 503).json({
    success: healthy,
    data: { db: dbOk ? "ok" : "down", redis: redisOk ? "ok" : "down" },
  });
});
