import { Router } from "express";
import { requireAuth, requireRole } from "../middleware/auth";
import { signUploadSchema, confirmUploadSchema } from "../schemas/media.schema";
import { createSignedUploadParams, confirmUpload, deleteMedia } from "../services/media.service";

export const mediaRouter = Router();

/**
 * POST /api/admin/upload/sign
 * Returns a signed payload the admin frontend uses to upload the file
 * directly to Cloudinary (browser -> Cloudinary, bypassing our server for
 * the actual file bytes). Mirrors the pre-signed-URL pattern from the
 * original S3 design, adapted to Cloudinary's signed-upload flow.
 */
mediaRouter.post("/admin/upload/sign", requireAuth, requireRole("ADMIN"), (req, res) => {
  const body = signUploadSchema.parse(req.body);
  const payload = createSignedUploadParams(body);
  res.json({ success: true, data: payload });
});

/**
 * POST /api/admin/upload/confirm
 * Called by the admin frontend after the direct Cloudinary upload succeeds.
 * We independently verify the asset exists via the Cloudinary Admin API
 * before persisting a Media row — never trust client-supplied URLs directly.
 */
mediaRouter.post("/admin/upload/confirm", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const body = confirmUploadSchema.parse(req.body);
  const media = await confirmUpload(body);
  res.status(201).json({ success: true, data: media });
});

mediaRouter.delete("/admin/media/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  await deleteMedia(req.params.id!);
  res.json({ success: true, data: { message: "Media deleted" } });
});
