import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import {
  createUrlValidator,
  isBlockedIp,
  parseAndValidateUrl,
} from "../src/audit/urlValidator.js";
import { User } from "../src/models/User.js";
import { Website } from "../src/models/Website.js";
import { ACCESS_COOKIE } from "../src/services/tokenUtils.js";
import { clearTestDB, startTestDB, stopTestDB } from "./helpers/db.js";

const testEnv = loadEnv({
  NODE_ENV: "test",
  APP_URL: "http://localhost:3000",
  API_URL: "http://localhost:4000",
  JWT_SECRET: "test-secret-key-at-least-16-chars",
  BILLING_PROVIDER: "mock",
  RAZORPAY_WEBHOOK_SECRET: "whsec_test_secret_123456",
});

function extractCookie(setCookieHeaders, name) {
  const match = (setCookieHeaders || []).find((c) => c.startsWith(`${name}=`));
  return match ? match.split(";")[0] : null;
}

const mockVerifyLiveUrl = vi.fn(async (input) => {
  const info = parseAndValidateUrl(input);
  return { canonicalUrl: info.canonicalUrl, finalUrl: info.canonicalUrl, status: 200 };
});
const onWebsiteDeleted = vi.fn().mockResolvedValue(undefined);

const app = createApp(testEnv, {
  urlValidator: {
    verifyLiveUrl: mockVerifyLiveUrl,
    resolveAndCheckUrl: vi.fn(),
  },
  onWebsiteDeleted,
});

beforeAll(async () => {
  await startTestDB();
});

beforeEach(async () => {
  await clearTestDB();
  mockVerifyLiveUrl.mockClear();
  onWebsiteDeleted.mockClear();
});

afterAll(async () => {
  await stopTestDB();
});

async function registerUser(email = "owner@example.com") {
  const res = await request(app)
    .post("/api/auth/register")
    .send({ email, password: "StrongPassword123!" });
  return {
    user: res.body.user,
    accessCookie: extractCookie(res.headers["set-cookie"], ACCESS_COOKIE),
  };
}

describe("SSRF protection & URL validation", () => {
  it("blocks private, loopback, link-local, metadata, and IPv4-mapped IPv6 addresses", () => {
    const blocked = [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.5",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.10",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }

    expect(isBlockedIp("93.184.216.34")).toBe(false);
    expect(isBlockedIp("1.1.1.1")).toBe(false);
    expect(isBlockedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  it("rejects disallowed protocols, credentials, non-standard ports, and local hostnames", () => {
    const invalid = [
      "ftp://example.com",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@example.com",
      "http://example.com:8080",
      "https://example.com:8443",
      "http://localhost/admin",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://service.local",
    ];
    for (const raw of invalid) {
      expect(() => parseAndValidateUrl(raw), `expected ${raw} to fail`).toThrow();
    }

    expect(parseAndValidateUrl("https://Example.COM:443/docs#section").canonicalUrl).toBe(
      "https://example.com/docs"
    );
  });

  it("blocks domains if any DNS answer resolves to a private or metadata IP", async () => {
    const validator = createUrlValidator({
      lookup: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ],
    });

    await expect(validator.resolveAndCheckUrl("https://rebind.example")).rejects.toMatchObject({
      code: "BLOCKED_URL",
    });
  });

  it("rejects non-existent domains during DNS resolution", async () => {
    const validator = createUrlValidator({
      lookup: async () => {
        const err = new Error("ENOTFOUND");
        err.code = "ENOTFOUND";
        throw err;
      },
    });

    await expect(
      validator.resolveAndCheckUrl("https://no-such-domain.invalid")
    ).rejects.toMatchObject({
      code: "UNREACHABLE_URL",
    });
  });
});

describe("Websites API, atomic limits, owner isolation, and downgrade", () => {
  it("enforces Free plan website limit and schedule restrictions", async () => {
    const { accessCookie } = await registerUser();

    const hourlyRes = await request(app)
      .post("/api/websites")
      .set("Cookie", [accessCookie])
      .send({ url: "https://example.com", frequency: "hourly" });

    expect(hourlyRes.status).toBe(403);
    expect(hourlyRes.body.error.code).toBe("FREQUENCY_NOT_ALLOWED");

    const firstRes = await request(app)
      .post("/api/websites")
      .set("Cookie", [accessCookie])
      .send({ url: "https://example.com", frequency: "daily" });

    expect(firstRes.status).toBe(201);
    expect(firstRes.body.website.url).toBe("https://example.com/");
    expect(firstRes.body.website.status).toBe("active");

    const secondRes = await request(app)
      .post("/api/websites")
      .set("Cookie", [accessCookie])
      .send({ url: "https://example.org", frequency: "daily" });

    expect(secondRes.status).toBe(403);
    expect(secondRes.body.error.code).toBe("PLAN_LIMIT_REACHED");
  });

  it("prevents parallel create requests from exceeding plan limit", async () => {
    const { user, accessCookie } = await registerUser("race@example.com");

    const urls = [
      "https://one.example",
      "https://two.example",
      "https://three.example",
      "https://four.example",
      "https://five.example",
    ];

    const responses = await Promise.all(
      urls.map((url) =>
        request(app)
          .post("/api/websites")
          .set("Cookie", [accessCookie])
          .send({ url, frequency: "daily" })
      )
    );

    const created = responses.filter((r) => r.status === 201);
    const blocked = responses.filter((r) => r.status === 403);

    expect(created).toHaveLength(1);
    expect(blocked).toHaveLength(4);
    expect(await Website.countDocuments({ userId: user.id })).toBe(1);
    expect((await User.findById(user.id)).activeWebsiteCount).toBe(1);
  });

  it("releases reserved slot on duplicate URL error", async () => {
    const { user, accessCookie } = await registerUser("dup@example.com");
    await User.updateOne({ _id: user.id }, { $set: { plan: "pro" } });

    const first = await request(app)
      .post("/api/websites")
      .set("Cookie", [accessCookie])
      .send({ url: "https://dup.example" });
    expect(first.status).toBe(201);

    const dup = await request(app)
      .post("/api/websites")
      .set("Cookie", [accessCookie])
      .send({ url: "https://dup.example" });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("DUPLICATE_WEBSITE");

    expect((await User.findById(user.id)).activeWebsiteCount).toBe(1);
  });

  it("isolates websites by owner across GET, PATCH, and DELETE", async () => {
    const userA = await registerUser("a@example.com");
    const userB = await registerUser("b@example.com");

    const createRes = await request(app)
      .post("/api/websites")
      .set("Cookie", [userA.accessCookie])
      .send({ url: "https://a-site.example" });
    const siteId = createRes.body.website.id;

    const getB = await request(app)
      .get(`/api/websites/${siteId}`)
      .set("Cookie", [userB.accessCookie]);
    expect(getB.status).toBe(404);

    const patchB = await request(app)
      .patch(`/api/websites/${siteId}`)
      .set("Cookie", [userB.accessCookie])
      .send({ status: "paused" });
    expect(patchB.status).toBe(404);

    const delB = await request(app)
      .delete(`/api/websites/${siteId}`)
      .set("Cookie", [userB.accessCookie]);
    expect(delB.status).toBe(404);

    const delA = await request(app)
      .delete(`/api/websites/${siteId}`)
      .set("Cookie", [userA.accessCookie]);
    expect(delA.status).toBe(200);
    expect(onWebsiteDeleted).toHaveBeenCalledTimes(1);
    expect((await User.findById(userA.user.id)).activeWebsiteCount).toBe(0);
  });

  it("applies downgrade rules to real websites: keeps oldest active, pauses rest, resets schedules", async () => {
    const { user, accessCookie } = await registerUser("biz@example.com");

    await request(app)
      .post("/api/billing/checkout")
      .set("Cookie", [accessCookie])
      .send({ plan: "business" });
    await request(app)
      .post("/api/billing/mock/event")
      .set("Cookie", [accessCookie])
      .send({ type: "subscription.activated" });

    const s1 = await request(app)
      .post("/api/websites")
      .set("Cookie", [accessCookie])
      .send({ url: "https://oldest.example", frequency: "15m" });
    const s2 = await request(app)
      .post("/api/websites")
      .set("Cookie", [accessCookie])
      .send({ url: "https://middle.example", frequency: "hourly" });
    const s3 = await request(app)
      .post("/api/websites")
      .set("Cookie", [accessCookie])
      .send({ url: "https://newest.example", frequency: "daily" });

    expect(s1.status).toBe(201);
    expect(s2.status).toBe(201);
    expect(s3.status).toBe(201);

    const downgradeRes = await request(app)
      .post("/api/billing/change-plan")
      .set("Cookie", [accessCookie])
      .send({ plan: "free" });
    expect(downgradeRes.status).toBe(200);
    expect(downgradeRes.body.plan).toBe("free");

    const sites = await Website.find({ userId: user.id }).sort({ createdAt: 1, _id: 1 });
    expect(sites).toHaveLength(3); // nothing deleted
    expect(sites[0].status).toBe("active");
    expect(sites[0].pausedReason).toBeNull();
    expect(sites[0].frequency).toBe("daily");

    expect(sites[1].status).toBe("paused");
    expect(sites[1].pausedReason).toBe("plan_limit");
    expect(sites[1].frequency).toBe("daily");

    expect(sites[2].status).toBe("paused");
    expect(sites[2].pausedReason).toBe("plan_limit");
    expect(sites[2].frequency).toBe("daily");

    expect((await User.findById(user.id)).activeWebsiteCount).toBe(1);

    // Attempting to resume a paused site while at Free limit fails
    const resumeBlocked = await request(app)
      .patch(`/api/websites/${sites[1]._id}`)
      .set("Cookie", [accessCookie])
      .send({ status: "active" });
    expect(resumeBlocked.status).toBe(403);
    expect(resumeBlocked.body.error.code).toBe("PLAN_LIMIT_REACHED");
  });
});
