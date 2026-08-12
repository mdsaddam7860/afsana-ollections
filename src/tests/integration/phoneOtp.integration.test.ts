import { describe, it, expect, beforeEach, afterAll } from "vitest";
import request from "supertest";
import { app } from "../../app";
import { redis } from "../../lib/redis";
import { resetDatabase, flushRedis, disconnectAll, testDb } from "../helpers/db";
import { createUser } from "../helpers/fixtures";

beforeEach(async () => {
  await resetDatabase();
  await flushRedis();
});

afterAll(async () => {
  await disconnectAll();
});

describe("REST API: phone OTP verification", () => {
  it("requires login to send an OTP", async () => {
    const res = await request(app).post("/api/auth/phone/send-otp").send({ phone: "+15555550123" });
    expect(res.status).toBe(401);
  });

  it("rejects a malformed phone number", async () => {
    const { accessToken } = await createUser();
    const res = await request(app)
      .post("/api/auth/phone/send-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "not-a-phone" });
    expect(res.status).toBe(400);
  });

  it("sends an OTP and verifies it, saving the phone number and marking it verified", async () => {
    const { user, accessToken } = await createUser();

    const sendRes = await request(app)
      .post("/api/auth/phone/send-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "+15555550123" });
    expect(sendRes.status).toBe(200);

    // Read the OTP directly from Redis — there's no real SMS provider
    // configured in tests, so it was logged rather than sent (see lib/sms.ts).
    const stored = await redis.get(`otp:phone:${user.id}`);
    expect(stored).toBeTruthy();
    const { otp } = JSON.parse(stored!);

    const verifyRes = await request(app)
      .post("/api/auth/phone/verify-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "+15555550123", otp });
    expect(verifyRes.status).toBe(200);

    const updatedUser = await testDb.user.findUnique({ where: { id: user.id } });
    expect(updatedUser?.phone).toBe("+15555550123");
    expect(updatedUser?.phoneVerified).toBe(true);
  });

  it("rejects an incorrect OTP", async () => {
    const { accessToken } = await createUser();
    await request(app)
      .post("/api/auth/phone/send-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "+15555550123" });

    const res = await request(app)
      .post("/api/auth/phone/verify-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "+15555550123", otp: "000000" });
    expect(res.status).toBe(400);
  });

  it("rejects a correct OTP submitted against a different phone number than it was sent for", async () => {
    const { user, accessToken } = await createUser();

    await request(app)
      .post("/api/auth/phone/send-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "+15555550123" });

    const stored = await redis.get(`otp:phone:${user.id}`);
    const { otp } = JSON.parse(stored!);

    // Correct OTP, but claiming a DIFFERENT phone number than what it was issued for
    const res = await request(app)
      .post("/api/auth/phone/verify-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "+19999999999", otp });
    expect(res.status).toBe(400);
  });

  it("an OTP is single-use — cannot be verified twice", async () => {
    const { user, accessToken } = await createUser();

    await request(app)
      .post("/api/auth/phone/send-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "+15555550123" });

    const stored = await redis.get(`otp:phone:${user.id}`);
    const { otp } = JSON.parse(stored!);

    await request(app)
      .post("/api/auth/phone/verify-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "+15555550123", otp })
      .expect(200);

    const secondAttempt = await request(app)
      .post("/api/auth/phone/verify-otp")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ phone: "+15555550123", otp });
    expect(secondAttempt.status).toBe(400);
  });
});
