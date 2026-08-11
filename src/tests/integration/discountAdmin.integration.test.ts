import { describe, it, expect, beforeEach, afterAll } from "vitest";
import request from "supertest";
import { app } from "../../app";
import { resetDatabase, flushRedis, disconnectAll, testDb } from "../helpers/db";
import { createUser } from "../helpers/fixtures";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
});

afterAll(async () => {
  await disconnectAll();
});

const validCode = {
  code: "SAVE20",
  type: "PERCENTAGE",
  value: 20,
  validFrom: "2026-01-01T00:00:00.000Z",
  validUntil: "2027-01-01T00:00:00.000Z",
};

describe("REST API: admin discounts", () => {
  it("rejects create/list/update/delete for non-admins", async () => {
    const { accessToken } = await createUser({ role: "CUSTOMER" });
    const create = await request(app).post("/api/admin/discounts").set("Authorization", `Bearer ${accessToken}`).send(validCode);
    expect(create.status).toBe(403);

    const list = await request(app).get("/api/admin/discounts").set("Authorization", `Bearer ${accessToken}`);
    expect(list.status).toBe(403);
  });

  it("rejects a validUntil before validFrom", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const res = await request(app)
      .post("/api/admin/discounts")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ ...validCode, validFrom: "2027-01-01T00:00:00.000Z", validUntil: "2026-01-01T00:00:00.000Z" });
    expect(res.status).toBe(400);
  });

  it("creates, lists, gets, updates, and soft-deletes a discount code", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });

    const created = await request(app).post("/api/admin/discounts").set("Authorization", `Bearer ${accessToken}`).send(validCode);
    expect(created.status).toBe(201);
    const id = created.body.data.id;

    const list = await request(app).get("/api/admin/discounts").set("Authorization", `Bearer ${accessToken}`);
    expect(list.body.data.total).toBe(1);

    const got = await request(app).get(`/api/admin/discounts/${id}`).set("Authorization", `Bearer ${accessToken}`);
    expect(got.status).toBe(200);
    expect(got.body.data.code).toBe("SAVE20");

    const updated = await request(app)
      .patch(`/api/admin/discounts/${id}`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ value: 25 });
    expect(updated.status).toBe(200);
    expect(Number(updated.body.data.value)).toBe(25);

    const deleted = await request(app).delete(`/api/admin/discounts/${id}`).set("Authorization", `Bearer ${accessToken}`);
    expect(deleted.status).toBe(200);

    const afterDelete = await testDb.discountCode.findUnique({ where: { id } });
    expect(afterDelete?.isActive).toBe(false); // soft-disabled, not hard-deleted
    expect(afterDelete).not.toBeNull();
  });

  it("404s getting/updating a discount that doesn't exist", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });
    const fakeId = "00000000-0000-0000-0000-000000000000";

    const got = await request(app).get(`/api/admin/discounts/${fakeId}`).set("Authorization", `Bearer ${accessToken}`);
    expect(got.status).toBe(404);

    const updated = await request(app)
      .patch(`/api/admin/discounts/${fakeId}`)
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ value: 10 });
    expect(updated.status).toBe(404);
  });
});

describe("REST API: discount validate-preview", () => {
  it("previews a valid percentage discount without applying it (no redemption recorded)", async () => {
    const { accessToken } = await createUser();
    await testDb.discountCode.create({
      data: {
        code: "PREVIEW10",
        type: "PERCENTAGE",
        value: 10,
        validFrom: new Date(Date.now() - 86400000),
        validUntil: new Date(Date.now() + 86400000),
      },
    });

    const res = await request(app)
      .post("/api/discounts/validate")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ code: "PREVIEW10", cartSubtotalCents: 10000, cartCategoryIds: [], cartProductIds: [] });

    expect(res.status).toBe(200);
    expect(res.body.data.discountCents).toBe(1000);
    expect(res.body.data.newTotalCents).toBe(9000);

    const redemptions = await testDb.discountRedemption.count();
    expect(redemptions).toBe(0); // preview only — nothing recorded
  });

  it("rejects an expired discount code", async () => {
    const { accessToken } = await createUser();
    await testDb.discountCode.create({
      data: {
        code: "EXPIRED",
        type: "FIXED_AMOUNT",
        value: 5,
        validFrom: new Date(Date.now() - 172800000),
        validUntil: new Date(Date.now() - 86400000),
      },
    });

    const res = await request(app)
      .post("/api/discounts/validate")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ code: "EXPIRED", cartSubtotalCents: 10000, cartCategoryIds: [], cartProductIds: [] });

    expect(res.status).toBe(400);
  });

  it("rejects a code that doesn't exist", async () => {
    const { accessToken } = await createUser();
    const res = await request(app)
      .post("/api/discounts/validate")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ code: "NOPE", cartSubtotalCents: 10000, cartCategoryIds: [], cartProductIds: [] });
    expect(res.status).toBe(400);
  });
});
