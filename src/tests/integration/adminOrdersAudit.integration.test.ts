import { describe, it, expect, beforeEach, afterAll } from "vitest";
import "../mocks/stripe.mock";
import request from "supertest";
import { app } from "../../app";
import { resetDatabase, flushRedis, disconnectAll } from "../helpers/db";
import { createUser, createCategoryProductVariant, addToCart, testAddress } from "../helpers/fixtures";
import { createOrder } from "../../services/order.service";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
});

afterAll(async () => {
  await disconnectAll();
});

describe("REST API: admin orders", () => {
  it("GET /admin/orders returns orders across all users, unlike the customer-scoped GET /orders", async () => {
    const { user: buyer1 } = await createUser();
    const { user: buyer2 } = await createUser();
    const { accessToken: adminToken } = await createUser({ role: "ADMIN" });
    const { variant } = await createCategoryProductVariant(20);

    await addToCart(buyer1.id, variant.id, 1);
    await createOrder({ userId: buyer1.id, shippingAddress: testAddress, billingAddress: testAddress });
    await addToCart(buyer2.id, variant.id, 1);
    await createOrder({ userId: buyer2.id, shippingAddress: testAddress, billingAddress: testAddress });

    const res = await request(app).get("/api/admin/orders").set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(2);
    expect(res.body.data.orders).toHaveLength(2);
  });

  it("GET /admin/orders supports ?status= filter", async () => {
    const { user } = await createUser();
    const { accessToken: adminToken } = await createUser({ role: "ADMIN" });
    const { variant } = await createCategoryProductVariant(10);

    await addToCart(user.id, variant.id, 1);
    await createOrder({ userId: user.id, shippingAddress: testAddress, billingAddress: testAddress });

    const pendingRes = await request(app)
      .get("/api/admin/orders?status=PENDING")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(pendingRes.body.data.total).toBe(1);

    const shippedRes = await request(app)
      .get("/api/admin/orders?status=SHIPPED")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(shippedRes.body.data.total).toBe(0);
  });

  it("rejects GET /admin/orders for non-admins", async () => {
    const { accessToken } = await createUser({ role: "CUSTOMER" });
    const res = await request(app).get("/api/admin/orders").set("Authorization", `Bearer ${accessToken}`);
    expect(res.status).toBe(403);
  });
});

describe("REST API: audit logs", () => {
  it("records and lists an audit log entry when a category is created", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });

    await request(app)
      .post("/api/admin/categories")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name: "Traceable Cat", slug: "traceable-cat" });

    const res = await request(app)
      .get("/api/admin/audit-logs?tableName=categories")
      .set("Authorization", `Bearer ${accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.logs.length).toBeGreaterThan(0);
    expect(res.body.data.logs[0].tableName).toBe("categories");
    expect(res.body.data.logs[0].action).toBe("CREATE");
  });

  it("returns full chronological history for one specific record", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });

    const createRes = await request(app)
      .post("/api/admin/categories")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ name: "History Cat", slug: "history-cat" });
    const categoryId = createRes.body.data.id;

    await request(app)
      .patch(`/api/admin/categories/${categoryId}`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ sortOrder: 9 });

    const res = await request(app)
      .get(`/api/admin/audit-logs/record/categories/${categoryId}`)
      .set("Authorization", `Bearer ${accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2); // CREATE then UPDATE
    expect(res.body.data[0].action).toBe("CREATE");
    expect(res.body.data[1].action).toBe("UPDATE");
  });

  it("rejects audit log access for non-admins", async () => {
    const { accessToken } = await createUser({ role: "CUSTOMER" });
    const res = await request(app).get("/api/admin/audit-logs").set("Authorization", `Bearer ${accessToken}`);
    expect(res.status).toBe(403);
  });
});
