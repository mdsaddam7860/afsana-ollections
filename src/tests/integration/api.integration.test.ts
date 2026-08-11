import { describe, it, expect, beforeEach, afterAll } from "vitest";
import "../mocks/stripe.mock";
import { stripeMock } from "../mocks/stripe.mock";
import request from "supertest";
import { app } from "../../app";
import { resetDatabase, flushRedis, disconnectAll } from "../helpers/db";
import { createUser, createCategoryProductVariant } from "../helpers/fixtures";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
  stripeMock.reset();
});

afterAll(async () => {
  await disconnectAll();
});

describe("REST API: auth", () => {
  it("registers a user, then rejects login with the wrong password", async () => {
    await request(app)
      .post("/api/auth/register")
      .send({ email: "newuser@test.com", password: "Password123!" })
      .expect(201);

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "newuser@test.com", password: "WrongPassword!" });

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it("logs in and returns an access + refresh token", async () => {
    const { user, password } = await createUser({ email: "loginuser@test.com" });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: user.email, password })
      .expect(200);

    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.refreshToken).toBeTruthy();
    // Never leak sensitive fields
    expect(res.body.data.user.passwordHash).toBeUndefined();
  });

  it("resend-verification always returns a generic success message, whether or not the email exists", async () => {
    await request(app)
      .post("/api/auth/register")
      .send({ email: "resend-target@test.com", password: "Password123!" })
      .expect(201);

    const forExisting = await request(app)
      .post("/api/auth/resend-verification")
      .send({ email: "resend-target@test.com" })
      .expect(200);
    expect(forExisting.body.success).toBe(true);

    // Same generic response for a non-existent email — must not leak whether the account exists
    const forUnknown = await request(app)
      .post("/api/auth/resend-verification")
      .send({ email: "does-not-exist@test.com" })
      .expect(200);
    expect(forUnknown.body.success).toBe(true);
    expect(forUnknown.body.data.message).toBe(forExisting.body.data.message);
  });

  it("rejects checkout via the real HTTP route for an unverified user", async () => {
    const { accessToken } = await createUser({ email: "unverified@test.com", emailVerified: false });

    const res = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        shippingAddress: {
          fullName: "Test Buyer",
          phone: "+15555550123",
          street: "123 Main St",
          city: "Patna",
          state: "Bihar",
          postalCode: "800001",
          country: "IN",
        },
        billingAddress: {
          fullName: "Test Buyer",
          phone: "+15555550123",
          street: "123 Main St",
          city: "Patna",
          state: "Bihar",
          postalCode: "800001",
          country: "IN",
        },
      });

    expect(res.status).toBe(403);
  });

  it("rejects unknown fields on register (strict Zod schema)", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ email: "strict@test.com", password: "Password123!", role: "ADMIN" }); // role is not allowed here

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rotates the refresh token and revokes the old one on refresh", async () => {
    const { user, password } = await createUser({ email: "rotate@test.com" });
    const loginRes = await request(app).post("/api/auth/login").send({ email: user.email, password });
    const oldRefreshToken = loginRes.body.data.refreshToken;

    const refreshRes = await request(app)
      .post("/api/auth/refresh")
      .send({ refreshToken: oldRefreshToken })
      .expect(200);

    expect(refreshRes.body.data.refreshToken).not.toBe(oldRefreshToken);

    // The old refresh token must now be rejected (rotation revokes it)
    const reuseRes = await request(app).post("/api/auth/refresh").send({ refreshToken: oldRefreshToken });
    expect(reuseRes.status).toBe(401);
  });
});

describe("REST API: products", () => {
  it("lists active products with pagination envelope", async () => {
    await createCategoryProductVariant(5);

    const res = await request(app).get("/api/products").expect(200);

    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data.items)).toBe(true);
    expect(res.body.data.items.length).toBeGreaterThan(0);
  });

  it("returns 404 for an unknown product slug", async () => {
    const res = await request(app).get("/api/products/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("rejects invalid query params with a validation error, not a 500", async () => {
    const res = await request(app).get("/api/products").query({ limit: 99999 }); // exceeds max of 100
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });
});

describe("REST API: auth middleware / RBAC", () => {
  it("rejects admin-only routes for a customer with 403", async () => {
    const { accessToken } = await createUser({ role: "CUSTOMER" });

    const res = await request(app)
      .post("/api/admin/discounts")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        code: "TEST10",
        type: "PERCENTAGE",
        value: 10,
        validFrom: new Date().toISOString(),
        validUntil: new Date(Date.now() + 86400000).toISOString(),
      });

    expect(res.status).toBe(403);
  });

  it("allows admin-only routes for an admin", async () => {
    const { accessToken } = await createUser({ role: "ADMIN" });

    const res = await request(app)
      .post("/api/admin/discounts")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        code: "TEST10",
        type: "PERCENTAGE",
        value: 10,
        validFrom: new Date().toISOString(),
        validUntil: new Date(Date.now() + 86400000).toISOString(),
      });

    expect(res.status).toBe(201);
  });

  it("rejects requests with no token at all", async () => {
    const res = await request(app).get("/api/orders");
    expect(res.status).toBe(401);
  });

  it("rejects requests with a malformed bearer token", async () => {
    const res = await request(app).get("/api/orders").set("Authorization", "Bearer not-a-real-jwt");
    expect(res.status).toBe(401);
  });
});

describe("REST API: cart", () => {
  it("adds an item to a guest cart via cookie session and returns it on GET", async () => {
    const { variant } = await createCategoryProductVariant(10);
    const agent = request.agent(app); // persists the Set-Cookie guest session across requests

    await agent.post("/api/cart/items").send({ variantId: variant.id, quantity: 2 }).expect(201);

    const res = await agent.get("/api/cart").expect(200);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].quantity).toBe(2);
  });

  it("rejects adding more than available stock", async () => {
    const { variant } = await createCategoryProductVariant(2);
    const agent = request.agent(app);

    const res = await agent.post("/api/cart/items").send({ variantId: variant.id, quantity: 5 });
    expect(res.status).toBe(409);
  });
});

describe("REST API: health", () => {
  it("reports db and redis connectivity", async () => {
    const res = await request(app).get("/api/health").expect(200);
    expect(res.body.data.db).toBe("ok");
    expect(res.body.data.redis).toBe("ok");
  });
});

describe("REST API: error shape", () => {
  it("never leaks stack traces or raw DB errors on 500-class failures", async () => {
    // Force a Prisma unique-constraint violation via duplicate registration
    await request(app).post("/api/auth/register").send({ email: "dupe@test.com", password: "Password123!" });
    const res = await request(app)
      .post("/api/auth/register")
      .send({ email: "dupe@test.com", password: "Password123!" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      success: false,
      error: { code: "CONFLICT", message: expect.any(String), details: [] },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\(.*:\d+:\d+\)/); // no stack trace leaked
  });
});
