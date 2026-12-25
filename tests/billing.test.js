import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { clampFrequencyForPlan, getPlanConfig } from "../src/config/plans.js";
import { createMockBillingProvider } from "../src/providers/billing/mock.js";
import { createBillingService } from "../src/services/billingService.js";
import { Subscription } from "../src/models/Subscription.js";
import { WebhookEvent } from "../src/models/WebhookEvent.js";
import { User } from "../src/models/User.js";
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

const sendPaymentFailedEmail = vi.fn().mockResolvedValue({ delivered: true });
const onPlanDowngrade = vi.fn().mockResolvedValue({ pausedCount: 0, adjustedSchedules: 0 });
const emailProvider = {
  sendEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  sendPaymentFailedEmail,
};

let billingProvider;
let billingService;
let app;

beforeAll(async () => {
  await startTestDB();
  billingProvider = createMockBillingProvider(testEnv);
  billingService = createBillingService({
    billingProvider,
    emailProvider,
    onPlanDowngrade,
  });
  app = createApp(testEnv, { billingProvider, billingService, emailProvider });
});

beforeEach(async () => {
  await clearTestDB();
  sendPaymentFailedEmail.mockClear();
  onPlanDowngrade.mockClear();
});

afterAll(async () => {
  await stopTestDB();
});

async function registerUser(email = "billing@example.com") {
  const res = await request(app)
    .post("/api/auth/register")
    .send({ email, password: "StrongPassword123!" });
  const accessCookie = extractCookie(res.headers["set-cookie"], ACCESS_COOKIE);
  return { user: res.body.user, accessCookie };
}

describe("Plans config", () => {
  it("enforces exact plan limits and clamps faster frequencies on downgrade", () => {
    expect(getPlanConfig("free").maxWebsites).toBe(1);
    expect(getPlanConfig("pro").maxWebsites).toBe(10);
    expect(getPlanConfig("business").maxWebsites).toBeNull();
    expect(getPlanConfig("free").aiEnabled).toBe(false);
    expect(getPlanConfig("pro").aiEnabled).toBe(true);
    expect(getPlanConfig("business").priority).toBe(true);

    expect(clampFrequencyForPlan("15m", "pro")).toBe("hourly");
    expect(clampFrequencyForPlan("hourly", "free")).toBe("daily");
    expect(clampFrequencyForPlan("15m", "business")).toBe("15m");
  });
});

describe("Billing & webhook pipeline", () => {
  it("creates checkout, activates plan via signed webhook, and enriches /api/me", async () => {
    const { accessCookie } = await registerUser();

    const checkoutRes = await request(app)
      .post("/api/billing/checkout")
      .set("Cookie", [accessCookie])
      .send({ plan: "pro" });

    expect(checkoutRes.status).toBe(201);
    expect(checkoutRes.body.subscription.status).toBe("pending");

    const sub = await Subscription.findOne({});
    const { rawBody, signature } = billingProvider.buildSignedMockEvent({
      type: "subscription.activated",
      subscription: sub,
      plan: "pro",
    });

    // External webhook without browser Origin header succeeds with valid signature
    const hookRes = await request(app)
      .post("/api/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("x-razorpay-signature", signature)
      .send(rawBody.toString("utf8"));

    expect(hookRes.status).toBe(200);
    expect(hookRes.body.duplicate).toBe(false);
    expect(hookRes.body.plan).toBe("pro");

    const meRes = await request(app).get("/api/me").set("Cookie", [accessCookie]);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.plan).toBe("pro");
    expect(meRes.body.planLimits.maxWebsites).toBe(10);
    expect(meRes.body.subscription.status).toBe("active");
    expect(meRes.body.plans).toHaveLength(3);
  });

  it("rejects invalid webhook signatures and ignores duplicate event IDs", async () => {
    const { accessCookie } = await registerUser("sig@example.com");

    await request(app)
      .post("/api/billing/checkout")
      .set("Cookie", [accessCookie])
      .send({ plan: "pro" });

    const sub = await Subscription.findOne({});
    const { rawBody, signature } = billingProvider.buildSignedMockEvent({
      eventId: "evt_duplicate_001",
      type: "subscription.activated",
      subscription: sub,
      plan: "pro",
    });

    const badRes = await request(app)
      .post("/api/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("x-razorpay-signature", "bad_signature")
      .send(rawBody.toString("utf8"));

    expect(badRes.status).toBe(401);
    expect(badRes.body.error.code).toBe("INVALID_SIGNATURE");

    const firstRes = await request(app)
      .post("/api/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("x-razorpay-signature", signature)
      .send(rawBody.toString("utf8"));

    expect(firstRes.status).toBe(200);
    expect(firstRes.body.duplicate).toBe(false);

    const dupRes = await request(app)
      .post("/api/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("x-razorpay-signature", signature)
      .send(rawBody.toString("utf8"));

    expect(dupRes.status).toBe(200);
    expect(dupRes.body.duplicate).toBe(true);
    expect(await WebhookEvent.countDocuments({ eventId: "evt_duplicate_001" })).toBe(1);
  });

  it("fetches current provider state so out-of-order events cannot restore stale plan", async () => {
    const { user, accessCookie } = await registerUser("order@example.com");

    await request(app)
      .post("/api/billing/checkout")
      .set("Cookie", [accessCookie])
      .send({ plan: "pro" });

    const sub = await Subscription.findOne({});
    // Build an older "pro activated" webhook payload
    const staleEvent = billingProvider.buildSignedMockEvent({
      eventId: "evt_stale_pro",
      type: "subscription.activated",
      subscription: sub,
      plan: "pro",
    });

    // Meanwhile provider truth moves to "business"
    billingProvider.upsertState(sub.providerSubId, {
      plan: "business",
      status: "active",
    });

    const res = await request(app)
      .post("/api/webhooks/razorpay")
      .set("Content-Type", "application/json")
      .set("x-razorpay-signature", staleEvent.signature)
      .send(staleEvent.rawBody.toString("utf8"));

    expect(res.status).toBe(200);
    expect(res.body.plan).toBe("business");

    const updatedUser = await User.findById(user.id);
    expect(updatedUser.plan).toBe("business");
  });

  it("handles payment failure grace period, email alert, and downgrade on halt/expiry", async () => {
    const { user, accessCookie } = await registerUser("grace@example.com");

    await request(app)
      .post("/api/billing/checkout")
      .set("Cookie", [accessCookie])
      .send({ plan: "pro" });

    await request(app)
      .post("/api/billing/mock/event")
      .set("Cookie", [accessCookie])
      .send({ type: "subscription.activated" });

    const failRes = await request(app)
      .post("/api/billing/mock/event")
      .set("Cookie", [accessCookie])
      .send({ type: "payment.failed" });

    expect(failRes.status).toBe(200);
    expect(failRes.body.subscription.status).toBe("past_due");
    expect(failRes.body.subscription.graceUntil).toBeTruthy();
    expect(failRes.body.plan).toBe("pro");
    expect(sendPaymentFailedEmail).toHaveBeenCalledTimes(1);

    // Expire grace period and run reconciliation
    await Subscription.updateOne(
      { userId: user.id },
      { $set: { graceUntil: new Date(Date.now() - 1000) } }
    );
    const sweep = await billingService.reconcileExpiredSubscriptions(new Date());
    expect(sweep.downgraded).toBe(1);
    expect(onPlanDowngrade).toHaveBeenCalledTimes(1);

    const updatedUser = await User.findById(user.id);
    expect(updatedUser.plan).toBe("free");
  });

  it("handles immediate change-plan downgrade and period-end cancel", async () => {
    const { user, accessCookie } = await registerUser("downgrade@example.com");

    await request(app)
      .post("/api/billing/checkout")
      .set("Cookie", [accessCookie])
      .send({ plan: "business" });

    await request(app)
      .post("/api/billing/mock/event")
      .set("Cookie", [accessCookie])
      .send({ type: "subscription.activated" });

    const downgradeRes = await request(app)
      .post("/api/billing/change-plan")
      .set("Cookie", [accessCookie])
      .send({ plan: "pro" });

    expect(downgradeRes.status).toBe(200);
    expect(downgradeRes.body.plan).toBe("pro");
    expect(onPlanDowngrade).toHaveBeenCalledTimes(1);
    expect(String(onPlanDowngrade.mock.calls[0][0])).toBe(user.id);
    expect(onPlanDowngrade.mock.calls[0][1]).toBe("pro");

    const cancelRes = await request(app)
      .post("/api/billing/cancel")
      .set("Cookie", [accessCookie]);

    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.subscription.status).toBe("cancelled");
    expect(cancelRes.body.plan).toBe("pro"); // keeps access until periodEnd

    // Once periodEnd passes, reconciliation moves user to Free
    await Subscription.updateOne(
      { userId: user.id },
      { $set: { periodEnd: new Date(Date.now() - 1000) } }
    );
    await billingService.reconcileExpiredSubscriptions(new Date());
    const afterCancel = await User.findById(user.id);
    expect(afterCancel.plan).toBe("free");
  });

  it("prevents free/pending and past_due users from activating paid plans via change-plan", async () => {
    const { user, accessCookie } = await registerUser("freebypass@example.com");

    const checkoutRes = await request(app)
      .post("/api/billing/checkout")
      .set("Cookie", [accessCookie])
      .send({ plan: "pro" });
    expect(checkoutRes.status).toBe(201);
    expect(checkoutRes.body.subscription.status).toBe("pending");

    // Switching from pending Pro to Business must create a new pending checkout, not activate
    const switchRes = await request(app)
      .post("/api/billing/change-plan")
      .set("Cookie", [accessCookie])
      .send({ plan: "business" });
    expect(switchRes.status).toBe(200);
    expect(switchRes.body.subscription.status).toBe("pending");
    expect(switchRes.body.subscription.plan).toBe("business");

    const stillFree = await User.findById(user.id);
    expect(stillFree.plan).toBe("free");

    // Activate, then fail payment -> past_due must block change-plan to another paid plan
    await request(app)
      .post("/api/billing/mock/event")
      .set("Cookie", [accessCookie])
      .send({ type: "subscription.activated" });
    await request(app)
      .post("/api/billing/mock/event")
      .set("Cookie", [accessCookie])
      .send({ type: "payment.failed" });

    const pastDueSwitch = await request(app)
      .post("/api/billing/change-plan")
      .set("Cookie", [accessCookie])
      .send({ plan: "pro" });
    expect(pastDueSwitch.status).toBe(409);
    expect(pastDueSwitch.body.error.code).toBe("PAYMENT_REQUIRED");

    const stillBusiness = await User.findById(user.id);
    expect(stillBusiness.plan).toBe("business");
  });

  it("does not mount /api/billing/mock/event when BILLING_PROVIDER=razorpay", async () => {
    const rzpEnv = loadEnv({
      NODE_ENV: "test",
      APP_URL: "http://localhost:3000",
      API_URL: "http://localhost:4000",
      JWT_SECRET: "test-secret-key-at-least-16-chars",
      BILLING_PROVIDER: "razorpay",
      RAZORPAY_WEBHOOK_SECRET: "whsec_rzp_12345",
    });
    const rzpApp = createApp(rzpEnv);
    const res = await request(rzpApp).post("/api/billing/mock/event").send({
      type: "subscription.activated",
    });
    expect(res.status).toBe(404);
  });
});
