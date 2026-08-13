import crypto from "crypto";
import { cloudinary } from "../lib/cloudinary";
import { prisma } from "../lib/prisma";
import { AppError } from "../lib/errors";

const FOLDER = process.env.CLOUDINARY_UPLOAD_FOLDER || "hairco/products";
const ALLOWED_FORMATS = ["jpg", "jpeg", "png", "webp"];

/**
 * Generates a signed payload for a direct browser-to-Cloudinary upload.
 * The client never sees CLOUDINARY_API_SECRET — only the signature, which is
 * a one-way hash of the exact params below. Cloudinary rejects the upload if
 * the client alters any signed param (folder, format allow-list), so
 * validation is enforced server-side even though the file itself never
 * touches our server.
 *
 * NOTE: max_file_size is intentionally NOT included here — it isn't a valid
 * signable parameter for Cloudinary's upload API (including it produced a
 * signature that never matched what Cloudinary itself computed, since
 * Cloudinary doesn't include it in its own signature calculation either).
 * File-size limits should be enforced either client-side before upload, or
 * via an upload preset / account-level setting in the Cloudinary dashboard.
 */
export function createSignedUploadParams(input: { productId?: string; variantId?: string }) {
  const timestamp = Math.round(Date.now() / 1000);

  const paramsToSign: Record<string, string | number> = {
    timestamp,
    folder: FOLDER,
    allowed_formats: ALLOWED_FORMATS.join(","),
  };

  const signature = cloudinary.utils.api_sign_request(
    paramsToSign,
    process.env.CLOUDINARY_API_SECRET!
  );

  return {
    ...paramsToSign,
    signature,
    apiKey: process.env.CLOUDINARY_API_KEY,
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    uploadUrl: `https://api.cloudinary.com/v1_1/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload`,
    // echoed back so the confirm step can associate the asset with the right record
    context: { productId: input.productId, variantId: input.variantId },
  };
}

/**
 * Confirms an upload actually exists in our Cloudinary account (via the Admin
 * API, using our secret — not trusting the client's claim) before writing a
 * Media row. Prevents a malicious client from POSTing an arbitrary URL/public_id
 * pointing at unrelated or unauthorized content.
 */
export async function confirmUpload(input: {
  publicId: string;
  productId?: string;
  variantId?: string;
  sortOrder?: number;
}) {
  if (!input.productId && !input.variantId) {
    throw AppError.badRequest("Either productId or variantId is required");
  }

  const asset = await cloudinary.api.resource(input.publicId).catch(() => null);
  if (!asset) {
    throw AppError.badRequest("Upload not found — it may not have completed or the publicId is invalid");
  }
  // Cloudinary's Admin API resource response returns the folder as
  // `asset_folder`, not `folder` — the latter doesn't exist on the response
  // object, so this check was silently always failing (undefined?.startsWith
  // throws/never matches) until corrected.
  if (!asset.asset_folder?.startsWith(FOLDER)) {
    throw AppError.forbidden("Asset was not uploaded to the expected folder");
  }

  if (input.productId) {
    const product = await prisma.product.findUnique({ where: { id: input.productId } });
    if (!product) throw AppError.notFound("Product not found");
  }
  if (input.variantId) {
    const variant = await prisma.productVariant.findUnique({ where: { id: input.variantId } });
    if (!variant) throw AppError.notFound("Variant not found");
  }

  const media = await prisma.media.create({
    data: {
      productId: input.productId ?? null,
      variantId: input.variantId ?? null,
      url: asset.secure_url,
      key: asset.public_id,
      mimeType: `image/${asset.format}`,
      sizeBytes: asset.bytes,
      sortOrder: input.sortOrder ?? 0,
    },
  });

  return media;
}

/** Deletes both the Cloudinary asset and the Media row. Admin-only, called on media removal. */
export async function deleteMedia(mediaId: string) {
  const media = await prisma.media.findUnique({ where: { id: mediaId } });
  if (!media) throw AppError.notFound("Media not found");

  await cloudinary.uploader.destroy(media.key).catch(() => {
    // If the asset is already gone from Cloudinary, don't block deleting our record.
  });
  await prisma.media.delete({ where: { id: mediaId } });
}

/** Simple hash helper retained for cases where we need to verify a webhook-style notification signature (e.g. Cloudinary's optional upload webhooks), not currently wired but kept for future use. */
export function verifyCloudinaryNotificationSignature(body: string, timestamp: string, signature: string): boolean {
  const expected = crypto
    .createHash("sha1")
    .update(body + timestamp + process.env.CLOUDINARY_API_SECRET)
    .digest("hex");
  return expected === signature;
}
