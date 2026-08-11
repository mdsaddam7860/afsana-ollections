import { describe, it, expect, beforeEach, afterAll } from "vitest";
import request from "supertest";
import { app } from "../../app";
import { resetDatabase, flushRedis, disconnectAll, testDb } from "../helpers/db";
import { createUser, createCategoryProductVariant } from "../helpers/fixtures";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
});

afterAll(async () => {
  await disconnectAll();
});

describe("REST API: categories", () => {
  it("lists only active categories publicly", async () => {
    await testDb.category.create({ data: { name: "Active Cat", slug: "active-cat", isActive: true } });
    await testDb.category.create({ data: { name: "Hidden Cat", slug: "hidden-cat", isActive: false } });

    const res = await request(app).get("/api/categories").expect(200);
    const slugs = res.body.data.map((c: any) => c.slug);
    expect(slugs).toContain("active-cat");
    expect(slugs).not.toContain("hidden-cat");
  });

  it("rejects category creation for non-admins", async () => {
    const { accessToken } = await createUser({ role: "CUSTOMER" });
    const res = await request(app)
      .post("/api/admin/categories")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name: "Clips", slug: "clips" });
    expect(res.status).toBe(403);
  });

  it("admin creates a category, 409s on duplicate slug", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });

    const first = await request(app)
      .post("/api/admin/categories")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name: "Clips", slug: "clips" });
    expect(first.status).toBe(201);

    const dupe = await request(app)
      .post("/api/admin/categories")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name: "Clips Again", slug: "clips" });
    expect(dupe.status).toBe(409);
  });

  it("admin can update and deactivate a category", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const category = await testDb.category.create({ data: { name: "Bows", slug: "bows" } });

    const updated = await request(app)
      .patch(`/api/admin/categories/${category.id}`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ sortOrder: 5 });
    expect(updated.status).toBe(200);
    expect(updated.body.data.sortOrder).toBe(5);

    const deactivated = await request(app)
      .delete(`/api/admin/categories/${category.id}`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(deactivated.status).toBe(200);

    const afterDeactivate = await testDb.category.findUnique({ where: { id: category.id } });
    expect(afterDeactivate?.isActive).toBe(false);

    // Deactivated category must no longer appear in the public list
    const publicList = await request(app).get("/api/categories");
    expect(publicList.body.data.map((c: any) => c.slug)).not.toContain("bows");
  });
});

describe("REST API: admin products", () => {
  it("admin product list includes DRAFT and ARCHIVED, unlike the public list", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const { category } = await createCategoryProductVariant(5);

    const draft = await testDb.product.create({
      data: { name: "Draft Item", slug: "draft-item", basePrice: 10, categoryId: category.id, status: "DRAFT" },
    });

    const publicList = await request(app).get("/api/products");
    expect(publicList.body.data.items.map((p: any) => p.id)).not.toContain(draft.id);

    const adminList = await request(app)
      .get("/api/admin/products")
      .set("Authorization", `Bearer ${accessToken}`);
    expect(adminList.status).toBe(200);
    expect(adminList.body.data.items.map((p: any) => p.id)).toContain(draft.id);
  });

  it("admin product list supports ?status= filter", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const { category } = await createCategoryProductVariant(5);
    await testDb.product.create({
      data: { name: "Archived Item", slug: "archived-item", basePrice: 10, categoryId: category.id, status: "ARCHIVED" },
    });

    const res = await request(app)
      .get("/api/admin/products?status=ARCHIVED")
      .set("Authorization", `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.items.every((p: any) => p.status === "ARCHIVED")).toBe(true);
  });

  it("creates a product with inline variants via POST /admin/products", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const category = await testDb.category.create({ data: { name: "Scrunchies", slug: "scrunchies-2" } });

    const res = await request(app)
      .post("/api/admin/products")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        name: "Silk Scrunchie",
        slug: "silk-scrunchie",
        basePrice: 15,
        categoryId: category.id,
        status: "ACTIVE",
        variants: [{ sku: "SS-01", variantName: "Default", stockQuantity: 10 }],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.variants).toHaveLength(1);
  });

  it("PATCH /admin/products/:id updates images after upload, without touching other fields", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const { product } = await createCategoryProductVariant(5);

    const res = await request(app)
      .patch(`/api/admin/products/${product.id}`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ images: ["https://example.com/photo.jpg"] });

    expect(res.status).toBe(200);
    expect(res.body.data.images).toEqual(["https://example.com/photo.jpg"]);
    expect(res.body.data.name).toBe(product.name); // untouched
  });

  it("DELETE /admin/products/:id soft-deletes — disappears from listings but the row still exists", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const { product } = await createCategoryProductVariant(5);

    const res = await request(app)
      .delete(`/api/admin/products/${product.id}`)
      .set("Authorization", `Bearer ${accessToken}`);
    expect(res.status).toBe(200);

    const stillExists = await testDb.product.findUnique({ where: { id: product.id } });
    expect(stillExists).not.toBeNull();
    expect(stillExists?.deletedAt).not.toBeNull();

    const publicList = await request(app).get("/api/products");
    expect(publicList.body.data.items.map((p: any) => p.id)).not.toContain(product.id);
  });
});
