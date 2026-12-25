import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { User } from "../src/models/User.js";
import { RefreshToken } from "../src/models/RefreshToken.js";
import { ResetToken } from "../src/models/ResetToken.js";
import { ACCESS_COOKIE, REFRESH_COOKIE } from "../src/services/tokenUtils.js";
import { clearTestDB, startTestDB, stopTestDB } from "./helpers/db.js";

const testEnv = loadEnv({
  NODE_ENV: "test",
  APP_URL: "http://localhost:3000",
  API_URL: "http://localhost:4000",
  JWT_SECRET: "test-secret-key-at-least-16-chars",
});

function extractCookie(setCookieHeaders, name) {
  const match = (setCookieHeaders || []).find((cookie) => cookie.startsWith(`${name}=`));
  return match ? match.split(";")[0] : null;
}

function cookieValue(cookiePair) {
  return cookiePair ? cookiePair.slice(cookiePair.indexOf("=") + 1) : "";
}

const sendPasswordResetEmail = vi.fn().mockResolvedValue({ delivered: true });
const app = createApp(testEnv, {
  emailProvider: { sendPasswordResetEmail, sendEmail: vi.fn() },
});

beforeAll(async () => {
  await startTestDB();
});

beforeEach(async () => {
  await clearTestDB();
  sendPasswordResetEmail.mockClear();
});

afterAll(async () => {
  await stopTestDB();
});

describe("Authentication, sessions, and password reset", () => {
  it("registers a user, sets HttpOnly SameSite=Lax cookies, and returns /api/me", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ email: "Alice@Example.com", password: "StrongPassword123!" });

    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe("alice@example.com");
    expect(res.body.user.role).toBe("user");
    expect(res.body.user.plan).toBe("free");
    expect(res.body.user.passwordHash).toBeUndefined();

    const setCookies = res.headers["set-cookie"] || [];
    const accessHeader = setCookies.find((c) => c.startsWith(`${ACCESS_COOKIE}=`));
    const refreshHeader = setCookies.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));

    expect(accessHeader).toContain("HttpOnly");
    expect(accessHeader).toContain("SameSite=Lax");
    expect(accessHeader).toContain("Path=/;");
    expect(refreshHeader).toContain("HttpOnly");
    expect(refreshHeader).toContain("SameSite=Lax");
    expect(refreshHeader).toContain("Path=/api/auth");

    const accessCookie = extractCookie(setCookies, ACCESS_COOKIE);
    const meRes = await request(app).get("/api/me").set("Cookie", [accessCookie]);

    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe("alice@example.com");
  });

  it("rejects duplicate email registration and invalid login credentials", async () => {
    await request(app)
      .post("/api/auth/register")
      .send({ email: "bob@example.com", password: "StrongPassword123!" });

    const dupRes = await request(app)
      .post("/api/auth/register")
      .send({ email: "bob@example.com", password: "AnotherPassword123!" });

    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe("EMAIL_IN_USE");

    const badLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: "bob@example.com", password: "WrongPassword!" });

    expect(badLogin.status).toBe(401);
    expect(badLogin.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("rotates refresh tokens and revokes the entire token family on reuse", async () => {
    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "rotate@example.com", password: "StrongPassword123!" });

    const initialRefresh = extractCookie(reg.headers["set-cookie"], REFRESH_COOKIE);
    expect(cookieValue(initialRefresh)).toBeTruthy();

    // Token is stored hashed, never raw
    const storedBefore = await RefreshToken.findOne({});
    expect(storedBefore.tokenHash).not.toBe(cookieValue(initialRefresh));

    // Rotate once -> succeeds and issues a new refresh token
    const refresh1 = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [initialRefresh]);

    expect(refresh1.status).toBe(200);
    const rotatedRefresh = extractCookie(refresh1.headers["set-cookie"], REFRESH_COOKIE);
    expect(rotatedRefresh).not.toBe(initialRefresh);

    // Reuse the old refresh token -> detected as reuse, revokes whole family
    const reuseRes = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [initialRefresh]);

    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.error.code).toBe("TOKEN_REUSE");

    // Even the newly rotated token in the same family is now revoked
    const afterReuse = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [rotatedRefresh]);

    expect(afterReuse.status).toBe(401);
    expect(afterReuse.body.error.code).toBe("TOKEN_REUSE");
  });

  it("logout revokes refresh token and ends session", async () => {
    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "logout@example.com", password: "StrongPassword123!" });

    const refreshCookie = extractCookie(reg.headers["set-cookie"], REFRESH_COOKIE);

    const logoutRes = await request(app)
      .post("/api/auth/logout")
      .set("Cookie", [refreshCookie]);

    expect(logoutRes.status).toBe(200);

    const refreshAfter = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [refreshCookie]);

    expect(refreshAfter.status).toBe(401);
  });

  it("supports single-use expiring password reset without email enumeration and revokes sessions", async () => {
    // Unknown email returns identical 200 response and sends no email
    const unknownRes = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "nobody@example.com" });

    expect(unknownRes.status).toBe(200);
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();

    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "reset@example.com", password: "OldPassword123!" });
    const oldRefresh = extractCookie(reg.headers["set-cookie"], REFRESH_COOKIE);

    const knownRes = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "reset@example.com" });

    expect(knownRes.status).toBe(200);
    expect(knownRes.body).toEqual(unknownRes.body);
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);

    const resetUrl = sendPasswordResetEmail.mock.calls[0][1];
    const rawToken = new URL(resetUrl).searchParams.get("token");
    expect(rawToken).toBeTruthy();

    // First reset succeeds
    const resetRes = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: rawToken, password: "NewPassword123!" });

    expect(resetRes.status).toBe(200);

    // Second use of the same token fails
    const secondReset = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: rawToken, password: "ThirdPassword123!" });

    expect(secondReset.status).toBe(400);
    expect(secondReset.body.error.code).toBe("INVALID_RESET_TOKEN");

    // Old refresh token is revoked after password reset
    const oldRefreshRes = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [oldRefresh]);
    expect(oldRefreshRes.status).toBe(401);

    // Old password fails, new password works
    const oldLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: "reset@example.com", password: "OldPassword123!" });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: "reset@example.com", password: "NewPassword123!" });
    expect(newLogin.status).toBe(200);
  });

  it("rejects expired password reset tokens", async () => {
    await request(app)
      .post("/api/auth/register")
      .send({ email: "expired@example.com", password: "OldPassword123!" });

    await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "expired@example.com" });

    const resetUrl = sendPasswordResetEmail.mock.calls[0][1];
    const rawToken = new URL(resetUrl).searchParams.get("token");

    await ResetToken.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    const res = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: rawToken, password: "NewPassword123!" });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_RESET_TOKEN");
  });

  it("blocks disabled accounts on login, /api/me, and refresh", async () => {
    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "disabled@example.com", password: "StrongPassword123!" });

    const accessCookie = extractCookie(reg.headers["set-cookie"], ACCESS_COOKIE);
    const refreshCookie = extractCookie(reg.headers["set-cookie"], REFRESH_COOKIE);

    await User.updateOne({ email: "disabled@example.com" }, { $set: { status: "disabled" } });

    const meRes = await request(app).get("/api/me").set("Cookie", [accessCookie]);
    expect(meRes.status).toBe(403);
    expect(meRes.body.error.code).toBe("ACCOUNT_DISABLED");

    const loginRes = await request(app)
      .post("/api/auth/login")
      .send({ email: "disabled@example.com", password: "StrongPassword123!" });
    expect(loginRes.status).toBe(403);
    expect(loginRes.body.error.code).toBe("ACCOUNT_DISABLED");

    const refreshRes = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", [refreshCookie]);
    expect(refreshRes.status).toBe(403);
    expect(refreshRes.body.error.code).toBe("ACCOUNT_DISABLED");
  });

  it("blocks forged Origin header on auth state-changing requests", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Origin", "https://attacker.example")
      .send({ email: "a@b.com", password: "StrongPassword123!" });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("INVALID_ORIGIN");
  });

  it("rejects unauthenticated GET /api/me", async () => {
    const res = await request(app).get("/api/me");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });
});
