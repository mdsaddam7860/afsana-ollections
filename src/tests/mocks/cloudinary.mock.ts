import { vi } from "vitest";

/**
 * In-memory fake of the subset of the Cloudinary SDK the app uses.
 * `registerFakeAsset` lets a test pre-seed what `api.resource(publicId)`
 * should return, simulating "this upload actually completed successfully
 * on Cloudinary's side" without a real network call.
 */
class FakeCloudinary {
  private assets = new Map<string, any>();

  utils = {
    api_sign_request: vi.fn(() => "fake-signature"),
  };

  api = {
    resource: vi.fn(async (publicId: string) => {
      const asset = this.assets.get(publicId);
      if (!asset) throw new Error("Not found");
      return asset;
    }),
  };

  uploader = {
    destroy: vi.fn(async (_publicId: string) => ({ result: "ok" })),
  };

  registerFakeAsset(publicId: string, overrides: Partial<Record<string, any>> = {}) {
    this.assets.set(publicId, {
      public_id: publicId,
      // Real Cloudinary Admin API returns this as `asset_folder`, not
      // `folder` — matching that exactly here so the mock reflects reality
      // (this field-name mismatch was the actual bug in media.service.ts).
      asset_folder: overrides.asset_folder ?? "hairco/products",
      secure_url: overrides.secure_url ?? `https://res.cloudinary.com/test/image/upload/${publicId}.jpg`,
      format: overrides.format ?? "jpg",
      bytes: overrides.bytes ?? 12345,
    });
  }

  reset() {
    this.assets.clear();
    this.api.resource.mockClear();
    this.uploader.destroy.mockClear();
    this.utils.api_sign_request.mockClear();
  }
}

export const cloudinaryMock = new FakeCloudinary();

vi.mock("../../lib/cloudinary", () => ({
  cloudinary: cloudinaryMock,
}));
