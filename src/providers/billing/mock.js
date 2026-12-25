import crypto from "node:crypto";
import { DEFAULT_PERIOD_MS, GRACE_PERIOD_MS } from "../../config/plans.js";

export function verifyHmacSignature(rawBody, signature, secret) {
  if (!rawBody || !signature || !secret) {
    return false;
  }

  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(String(signature), "utf8");

  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function createMockBillingProvider(config) {
  const secret = config.RAZORPAY_WEBHOOK_SECRET || config.JWT_SECRET;
  const subscriptions = new Map();

  function upsertState(providerSubId, patch) {
    const current = subscriptions.get(providerSubId) || {
      providerSubId,
      plan: "pro",
      status: "pending",
      periodEnd: null,
      graceUntil: null,
    };
    const next = { ...current, ...patch, providerSubId };
    subscriptions.set(providerSubId, next);
    return next;
  }

  function signPayload(rawBody) {
    return crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  }

  async function createCheckout({ plan }) {
    const providerSubId = `mock_sub_${crypto.randomUUID()}`;
    const state = upsertState(providerSubId, {
      plan,
      status: "pending",
      periodEnd: new Date(Date.now() + DEFAULT_PERIOD_MS),
      graceUntil: null,
    });

    return {
      provider: "mock",
      mode: "mock",
      providerSubId: state.providerSubId,
      plan: state.plan,
      status: state.status,
      periodEnd: state.periodEnd,
    };
  }

  async function changePlan({ subscription, newPlan }) {
    const state = upsertState(subscription.providerSubId, {
      plan: newPlan,
      status: newPlan === "free" ? "cancelled" : subscription.status,
      periodEnd:
        newPlan === "free"
          ? subscription.periodEnd || new Date()
          : new Date(Date.now() + DEFAULT_PERIOD_MS),
      graceUntil: null,
    });

    return { ...state };
  }

  async function cancel({ subscription }) {
    const periodEnd = subscription.periodEnd || new Date(Date.now() + DEFAULT_PERIOD_MS);
    const state = upsertState(subscription.providerSubId, {
      plan: subscription.plan,
      status: "cancelled",
      periodEnd,
      graceUntil: null,
    });

    return { ...state };
  }

  function verifyWebhook({ rawBody, signature }) {
    const valid = verifyHmacSignature(rawBody, signature, secret);
    if (!valid) {
      return { valid: false };
    }

    const parsed = JSON.parse(rawBody.toString("utf8"));
    return {
      valid: true,
      eventId: parsed.eventId,
      type: parsed.type,
      providerSubId: parsed.providerSubId,
      plan: parsed.plan || null,
      raw: parsed,
    };
  }

  async function fetchSubscription(providerSubId) {
    const state = subscriptions.get(providerSubId);
    if (!state) {
      return null;
    }
    return { ...state };
  }

  function buildSignedMockEvent({ type, subscription, plan, eventId }) {
    const targetPlan = plan || subscription.plan;
    const now = Date.now();
    let status = subscription.status;
    let periodEnd = subscription.periodEnd || new Date(now + DEFAULT_PERIOD_MS);
    let graceUntil = subscription.graceUntil || null;

    if (type === "subscription.activated" || type === "subscription.charged") {
      status = "active";
      periodEnd = new Date(now + DEFAULT_PERIOD_MS);
      graceUntil = null;
    } else if (type === "subscription.updated") {
      status = targetPlan === "free" ? "cancelled" : "active";
      graceUntil = null;
    } else if (type === "subscription.pending" || type === "payment.failed") {
      status = "past_due";
      graceUntil = graceUntil || new Date(now + GRACE_PERIOD_MS);
    } else if (type === "subscription.halted") {
      status = "halted";
      graceUntil = new Date(now - 1000);
    } else if (type === "subscription.cancelled") {
      status = "cancelled";
      graceUntil = null;
    }

    upsertState(subscription.providerSubId, {
      plan: targetPlan,
      status,
      periodEnd,
      graceUntil,
    });

    const payload = {
      eventId: eventId || `mock_evt_${crypto.randomUUID()}`,
      type,
      providerSubId: subscription.providerSubId,
      plan: targetPlan,
    };

    const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
    const signature = signPayload(rawBody);

    return { rawBody, signature, payload };
  }

  return {
    name: "mock",
    createCheckout,
    changePlan,
    cancel,
    verifyWebhook,
    fetchSubscription,
    upsertState,
    buildSignedMockEvent,
  };
}
