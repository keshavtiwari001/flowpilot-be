export const PLAN_KEYS = ["free", "pro", "business"];

export const FREQUENCY_MINUTES = Object.freeze({
  daily: 1440,
  hourly: 60,
  "15m": 15,
});

export const PLANS = Object.freeze({
  free: Object.freeze({
    key: "free",
    name: "Free",
    priceInr: 0,
    maxWebsites: 1,
    minFrequency: "daily",
    minFrequencyMinutes: 1440,
    allowedFrequencies: Object.freeze(["daily"]),
    aiEnabled: false,
    priority: false,
  }),
  pro: Object.freeze({
    key: "pro",
    name: "Pro",
    priceInr: 499,
    maxWebsites: 10,
    minFrequency: "hourly",
    minFrequencyMinutes: 60,
    allowedFrequencies: Object.freeze(["daily", "hourly"]),
    aiEnabled: true,
    priority: false,
  }),
  business: Object.freeze({
    key: "business",
    name: "Business",
    priceInr: 1499,
    maxWebsites: null,
    minFrequency: "15m",
    minFrequencyMinutes: 15,
    allowedFrequencies: Object.freeze(["daily", "hourly", "15m"]),
    aiEnabled: true,
    priority: true,
  }),
});

export const PLAN_RANK = Object.freeze({
  free: 0,
  pro: 1,
  business: 2,
});

export const GRACE_PERIOD_MS = 3 * 24 * 60 * 60 * 1000;
export const DEFAULT_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

export function getPlanConfig(planKey) {
  return PLANS[planKey] || PLANS.free;
}

export function listPlans() {
  return PLAN_KEYS.map((key) => PLANS[key]);
}

export function isDowngrade(fromPlan, toPlan) {
  return (PLAN_RANK[toPlan] ?? 0) < (PLAN_RANK[fromPlan] ?? 0);
}

export function getFrequencyMinutes(frequency) {
  return FREQUENCY_MINUTES[frequency] ?? FREQUENCY_MINUTES.daily;
}

export function clampFrequencyForPlan(frequency, planKey) {
  const plan = getPlanConfig(planKey);
  if (plan.allowedFrequencies.includes(frequency)) {
    return frequency;
  }
  return plan.minFrequency;
}
