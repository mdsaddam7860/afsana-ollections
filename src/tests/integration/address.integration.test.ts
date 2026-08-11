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

const validAddress = {
  type: "SHIPPING",
  fullName: "Test Recipient",
  street: "123 Main St",
  city: "Patna",
  state: "Bihar",
  postalCode: "800001",
  country: "IN",
  phone: "+15555550123",
};

describe("REST API: addresses", () => {
  it("rejects address creation missing fullName or phone (both required)", async () => {
    const { accessToken } = await createUser();

    const missingFullName = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ ...validAddress, fullName: undefined });
    expect(missingFullName.status).toBe(400);

    const missingPhone = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ ...validAddress, phone: undefined });
    expect(missingPhone.status).toBe(400);
  });

  it("rejects a malformed phone number", async () => {
    const { accessToken } = await createUser();
    const res = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ ...validAddress, phone: "not-a-phone" });
    expect(res.status).toBe(400);
  });

  it("creates an address and lists it back", async () => {
    const { accessToken } = await createUser();

    const created = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send(validAddress);
    expect(created.status).toBe(201);
    expect(created.body.data.fullName).toBe("Test Recipient");

    const list = await request(app).get("/api/users/me/addresses").set("Authorization", `Bearer ${accessToken}`);
    expect(list.body.data).toHaveLength(1);
  });

  it("the first address of a type is automatically made the default, regardless of what was sent", async () => {
    const { accessToken } = await createUser();

    const res = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ ...validAddress, isDefault: false });

    expect(res.body.data.isDefault).toBe(true);
  });

  it("setting a new default un-defaults the previous one of the same type", async () => {
    const { user, accessToken } = await createUser();

    const first = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send(validAddress);

    const second = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ ...validAddress, street: "456 Other St", isDefault: true });

    expect(second.body.data.isDefault).toBe(true);

    const addresses = await testDb.address.findMany({ where: { userId: user.id } });
    const firstAfter = addresses.find((a) => a.id === first.body.data.id);
    expect(firstAfter?.isDefault).toBe(false);
  });

  it("enforces a maximum of 10 addresses per user", async () => {
    const { accessToken } = await createUser();

    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .post("/api/users/me/addresses")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ ...validAddress, street: `Street ${i}` });
      expect(res.status).toBe(201);
    }

    const eleventh = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ ...validAddress, street: "One too many" });
    expect(eleventh.status).toBe(400);
  });

  it("deleting the default address promotes the most recent remaining one of the same type", async () => {
    const { accessToken } = await createUser();

    const first = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send(validAddress);
    const second = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ ...validAddress, street: "456 Other St", isDefault: true });

    // second is currently default; delete it and confirm first gets promoted
    await request(app)
      .delete(`/api/users/me/addresses/${second.body.data.id}`)
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(200);

    const remaining = await testDb.address.findUnique({ where: { id: first.body.data.id } });
    expect(remaining?.isDefault).toBe(true);
  });

  it("a user cannot update or delete another user's address", async () => {
    const { accessToken: ownerToken } = await createUser();
    const { accessToken: strangerToken } = await createUser();

    const created = await request(app)
      .post("/api/users/me/addresses")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send(validAddress);

    const strangerUpdate = await request(app)
      .patch(`/api/users/me/addresses/${created.body.data.id}`)
      .set("Authorization", `Bearer ${strangerToken}`)
      .send({ city: "Hacked City" });
    expect(strangerUpdate.status).toBe(404); // scoped to the caller's own addresses, so a stranger's id lookup is just "not found"

    const strangerDelete = await request(app)
      .delete(`/api/users/me/addresses/${created.body.data.id}`)
      .set("Authorization", `Bearer ${strangerToken}`);
    expect(strangerDelete.status).toBe(404);
  });
});
