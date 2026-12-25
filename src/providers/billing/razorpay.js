import { AppError } from "../../middleware/errorHandler.js";
import { verifyHmacSignature } from "./mock.js";

const RAZORPAY_API_BASE = "https://api.razorpay.com/v1";

const STATUS_MAP = {
  created: "pending",
  authenticated: "active",
  active: "active",
  pending: "past_due",
  halted: "halted",
  cancelled: "cancelled",
  completed: "cancelled",
  expired: "halted",
};

export function createRazorpayBillingProvider(config) {
  function planIdFor(plan) {
    if (plan === "pro") return config.RAZORPAY_PLAN_ID_PRO;
    if (plan === "business") return config.RAZORPAY_PLAN_ID_BUSINESS;
    return "";
  }

  function planFromId(planId) {
    if (planId && planId === config.RAZORPAY_PLAN_ID_PRO) return "pro";
    if (planId && planId === config.RAZORPAY_PLAN_ID_BUSINESS) return "business";
    return null;
  }

  function authHeader() {
    if (!config.RAZORPAY_KEY_ID || !config.RAZORPAY_KEY_SECRET) {
      throw new AppError(
        503,
        "BILLING_NOT_CONFIGURED",
        "Razorpay API credentials are not configured"
      );
    }
    const token = Buffer.from(
      `${config.RAZORPAY_KEY_ID}:${config.RAZORPAY_KEY_SECRET}`
    ).toString("base64");
    return `Basic ${token}`;
  }

  async function razorpayRequest(path, options = {}) {
    const res = await fetch(`${RAZORPAY_API_BASE}${path}`, {
      ...options,
      headers: {
        Authorization: authHeader(),
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const description =
        data?.error?.description || `Razorpay request failed (${res.status})`;
      throw new AppError(502, "BILLING_PROVIDER_ERROR", description);
    }
    return data;
  }

  function normalizeSubscription(remote) {
    const periodEnd = remote.current_end ? new Date(remote.current_end * 1000) : null;
    return {
      providerSubId: remote.id,
      plan: planFromId(remote.plan_id) || remote.notes?.plan || "free",
      status: STATUS_MAP[remote.status] || "pending",
      periodEnd,
      graceUntil: null,
    };
  }

  async function createCheckout({ user, plan }) {
    const planId = planIdFor(plan);
    if (!planId) {
      throw new AppError(
        503,
        "BILLING_NOT_CONFIGURED",
        `Razorpay plan ID for "${plan}" is not configured`
      );
    }

    const remote = await razorpayRequest("/subscriptions", {
      method: "POST",
      body: JSON.stringify({
        plan_id: planId,
        total_count: 12,
        customer_notify: 1,
        notes: { userId: String(user._id), plan },
      }),
    });

    const normalized = normalizeSubscription(remote);
    return {
      provider: "razorpay",
      mode: "razorpay",
      razorpayKeyId: config.RAZORPAY_KEY_ID,
      checkoutUrl: remote.short_url || null,
      providerSubId: normalized.providerSubId,
      plan,
      status: normalized.status,
      periodEnd: normalized.periodEnd,
    };
  }

  async function changePlan({ subscription, newPlan }) {
    const planId = planIdFor(newPlan);
    if (!planId) {
      throw new AppError(
        503,
        "BILLING_NOT_CONFIGURED",
        `Razorpay plan ID for "${newPlan}" is not configured`
      );
    }

    const remote = await razorpayRequest(`/subscriptions/${subscription.providerSubId}`, {
      method: "PATCH",
      body: JSON.stringify({
        plan_id: planId,
        schedule_change_at: "now",
      }),
    });

    return normalizeSubscription(remote);
  }

  async function cancel({ subscription }) {
    const remote = await razorpayRequest(
      `/subscriptions/${subscription.providerSubId}/cancel`,
      {
        method: "POST",
        body: JSON.stringify({ cancel_at_cycle_end: 1 }),
      }
    );

    return normalizeSubscription(remote);
  }

  function verifyWebhook({ rawBody, signature }) {
    const valid = verifyHmacSignature(
      rawBody,
      signature,
      config.RAZORPAY_WEBHOOK_SECRET
    );
    if (!valid) {
      return { valid: false };
    }

    const parsed = JSON.parse(rawBody.toString("utf8"));
    const entity =
      parsed.payload?.subscription?.entity || parsed.payload?.payment?.entity || {};

    return {
      valid: true,
      eventId: parsed.event_id || parsed.id || `${parsed.event}:${parsed.created_at}`,
      type: parsed.event,
      providerSubId: entity.subscription_id || entity.id || null,
      plan: planFromId(entity.plan_id) || entity.notes?.plan || null,
      raw: parsed,
    };
  }

  async function fetchSubscription(providerSubId) {
    const remote = await razorpayRequest(`/subscriptions/${providerSubId}`, {
      method: "GET",
    });
    return normalizeSubscription(remote);
  }

  return {
    name: "razorpay",
    createCheckout,
    changePlan,
    cancel,
    verifyWebhook,
    fetchSubscription,
  };
}
