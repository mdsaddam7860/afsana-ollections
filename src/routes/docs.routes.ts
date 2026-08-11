import { Router } from "express";
import swaggerUi from "swagger-ui-express";
import { generateOpenApiDocument } from "../openapi/registry";

export const docsRouter = Router();

// Generated once at startup rather than per-request — the spec is derived
// from static schema definitions, not runtime data, so there's nothing to
// regenerate on each request.
const openApiDocument = generateOpenApiDocument();

docsRouter.get("/docs.json", (_req, res) => {
  res.json(openApiDocument);
});

docsRouter.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));
