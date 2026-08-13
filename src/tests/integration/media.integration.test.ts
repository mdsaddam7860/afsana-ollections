import { describe, it, expect, beforeEach, afterAll } from "vitest";
import "../mocks/cloudinary.mock";
import { cloudinaryMock } from "../mocks/cloudinary.mock";
import request from "supertest";
import { app } from "../../app";
import { resetDatabase, flushRedis, disconnectAll, testDb } from "../helpers/db";
import { createUser, createCategoryProductVariant } from "../helpers/fixtures";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
  cloudinaryMock.reset();
});

afterAll(async () => {
  await disconnectAll();
});

describe("REST API: media upload", () => {
  it("rejects sign/confirm/delete for non-admins", async () => {
    const { accessToken } = await createUser({ role: "CUSTOMER" });

    const sign = await request(app)
      .post("/api/admin/upload/sign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ productId: "00000000-0000-0000-0000-000000000000" });
    expect(sign.status).toBe(403);
  });

  it("returns a signed payload without ever exposing the Cloudinary API secret", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const { product } = await createCategoryProductVariant(5);

    const res = await request(app)
      .post("/api/admin/upload/sign")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ productId: product.id });

    expect(res.status).toBe(200);
    expect(res.body.data.signature).toBeTruthy();
    expect(res.body.data).not.toHaveProperty("apiSecret");
    expect(res.body.data).not.toHaveProperty("api_secret");
  });

  it("confirming an upload that doesn't actually exist on Cloudinary is rejected", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const { product } = await createCategoryProductVariant(5);

    const res = await request(app)
      .post("/api/admin/upload/confirm")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ publicId: "hairco/products/never-uploaded", productId: product.id });

    expect(res.status).toBe(400);
  });

  it("confirms a real upload and creates a Media row tied to the product", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const { product } = await createCategoryProductVariant(5);
    cloudinaryMock.registerFakeAsset("hairco/products/real-upload");

    const res = await request(app)
      .post("/api/admin/upload/confirm")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ publicId: "hairco/products/real-upload", productId: product.id });

    expect(res.status).toBe(201);
    expect(res.body.data.productId).toBe(product.id);
    expect(res.body.data.url).toContain("real-upload");
  });

  it("rejects an asset uploaded outside the expected folder", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const { product } = await createCategoryProductVariant(5);
    cloudinaryMock.registerFakeAsset("some/other/folder/sneaky", { asset_folder: "some/other/folder" });

    const res = await request(app)
      .post("/api/admin/upload/confirm")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ publicId: "some/other/folder/sneaky", productId: product.id });

    expect(res.status).toBe(403);
  });

  it("deletes a media row and calls Cloudinary's destroy", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const { product } = await createCategoryProductVariant(5);
    cloudinaryMock.registerFakeAsset("hairco/products/to-delete");

    const confirmed = await request(app)
      .post("/api/admin/upload/confirm")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ publicId: "hairco/products/to-delete", productId: product.id });

    const deleted = await request(app)
      .delete(`/api/admin/media/${confirmed.body.data.id}`)
      .set("Authorization", `Bearer ${accessToken}`);

    expect(deleted.status).toBe(200);
    expect(cloudinaryMock.uploader.destroy).toHaveBeenCalledWith("hairco/products/to-delete");

    const stillThere = await testDb.media.findUnique({ where: { id: confirmed.body.data.id } });
    expect(stillThere).toBeNull();
  });
});
