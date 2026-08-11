import "dotenv/config";
import { app } from "./app";
import { prisma } from "./lib/prisma";
import { redis } from "./lib/redis";
import { logger } from "./lib/logger";

const PORT = Number(process.env.PORT || 4000);

const server = app.listen(PORT, () => {
  logger.info(`hairco-api listening on port ${PORT}`);
});

async function shutdown(signal: string) {
  logger.info(`Received ${signal}, starting graceful shutdown`);
  server.close(async (err) => {
    if (err) {
      logger.error({ err }, "Error closing HTTP server");
      process.exit(1);
    }
    try {
      await prisma.$disconnect();
      redis.disconnect();
      logger.info("Shutdown complete");
      process.exit(0);
    } catch (shutdownErr) {
      logger.error({ err: shutdownErr }, "Error during shutdown cleanup");
      process.exit(1);
    }
  });

  // Force-exit if graceful shutdown hangs
  setTimeout(() => {
    logger.error("Forcing shutdown after timeout");
    process.exit(1);
  }, 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
