import {
  DEFAULT_PERIOD_MS,
  GRACE_PERIOD_MS,
  isDowngrade,
} from "../config/plans.js";
import { toPublicSubscription } from "../models/Subscription.js";
import { subscriptionRepository } from "../repositories/subscriptionRepository.js";
import { userRepository } from "../repositories/userRepository.js";
import { webhookEventRepository } from "../repositories/webhookEventRepository.js";
import { AppError } from "../middleware/errorHandler.js";

const defaultOnPlanDowngrade = async () => ({ pausedCount: 0, adjustedSchedules: 0 });

export function createBillingService({
  billingProvider,
  emailProvider,
  onPlanDowngrade = defaultOnPlanDowngrade,
}) {
  async function getSubscriptionSummary(userId) {
    const sub = await subscriptionRepository.findLatestForUser(userId);
    return toPublicSubscription(sub);
  }

  async function applyPlanChange(user, nextPlan) {
    const previousPlan = user.plan;
    await userRepository.updatePlan(user._id, nextPlan);

    if (isDowngrade(previousPlan, nextPlan)) {
      await onPlanDowngrade(user._id, nextPlan);
    }
  }

  async function createCheckout(user, plan) {
    if (plan === "free") {
      throw new AppError(400, "INVALID_PLAN", "Use change-plan to switch to the Free plan");
    }

    const existingSub = await subscriptionRepository.findLatestForUser(user._id);
    if (existingSub && existingSub.status === "pending") {
      await billingProvider.cancel({ subscription: existingSub });
      await subscriptionRepository.updateById(existingSub._id, {
        status: "cancelled",
        graceUntil: null,
        periodEnd: new Date(),
      });
    }

    const checkout = await billingProvider.createCheckout({ user, plan });
    const subscription = await subscriptionRepository.create({
      userId: user._id,
      provider: checkout.provider,
      providerSubId: checkout.providerSubId,
      plan,
      status: checkout.status || "pending",
      periodEnd: checkout.periodEnd || new Date(Date.now() + DEFAULT_PERIOD_MS),
      graceUntil: null,
    });

    return {
      checkout: {
        mode: checkout.mode,
        provider: checkout.provider,
        providerSubId: checkout.providerSubId,
        checkoutUrl: checkout.checkoutUrl || null,
        razorpayKeyId: checkout.razorpayKeyId || null,
      },
      subscription: toPublicSubscription(subscription),
    };
  }

  async function changePlan(user, newPlan) {
    if (user.plan === newPlan) {
      throw new AppError(400, "PLAN_UNCHANGED", `Account is already on the ${newPlan} plan`);
    }

    const currentSub = await subscriptionRepository.findLatestForUser(user._id);

    if (newPlan === "free") {
      if (currentSub && ["active", "past_due", "pending"].includes(currentSub.status)) {
        await billingProvider.cancel({ subscription: currentSub });
        await subscriptionRepository.updateById(currentSub._id, {
          status: "cancelled",
          graceUntil: null,
          periodEnd: new Date(),
        });
      }
      await applyPlanChange(user, "free");
      const updatedUser = await userRepository.findById(user._id);
      return {
        plan: updatedUser.plan,
        subscription: await getSubscriptionSummary(user._id),
      };
    }

    if (currentSub && currentSub.status === "active") {
      const updatedRemote = await billingProvider.changePlan({
        subscription: currentSub,
        newPlan,
      });
      await subscriptionRepository.updateById(currentSub._id, {
        plan: updatedRemote.plan || newPlan,
        status: updatedRemote.status || "active",
        periodEnd: updatedRemote.periodEnd || new Date(Date.now() + DEFAULT_PERIOD_MS),
        graceUntil: null,
      });
      await applyPlanChange(user, updatedRemote.plan || newPlan);
      return {
        plan: updatedRemote.plan || newPlan,
        subscription: await getSubscriptionSummary(user._id),
      };
    }

    if (currentSub && currentSub.status === "past_due") {
      throw new AppError(
        409,
        "PAYMENT_REQUIRED",
        "Your current subscription has a failed payment. Complete payment or switch to Free before changing paid plans."
      );
    }

    return createCheckout(user, newPlan);
  }

  async function cancelSubscription(user) {
    const currentSub = await subscriptionRepository.findLatestForUser(user._id);
    if (!currentSub || !["active", "past_due", "pending"].includes(currentSub.status)) {
      throw new AppError(400, "NO_ACTIVE_SUBSCRIPTION", "There is no active paid subscription to cancel");
    }

    const remote = await billingProvider.cancel({ subscription: currentSub });
    const periodEnd =
      remote.periodEnd || currentSub.periodEnd || new Date(Date.now() + DEFAULT_PERIOD_MS);

    const updated = await subscriptionRepository.updateById(currentSub._id, {
      status: "cancelled",
      periodEnd,
      graceUntil: null,
    });

    if (periodEnd <= new Date()) {
      await applyPlanChange(user, "free");
    }

    return {
      plan: (await userRepository.findById(user._id)).plan,
      subscription: toPublicSubscription(updated),
    };
  }

  async function processWebhook({ rawBody, signature }) {
    const verified = billingProvider.verifyWebhook({ rawBody, signature });
    if (!verified.valid) {
      throw new AppError(401, "INVALID_SIGNATURE", "Webhook signature verification failed");
    }

    if (!verified.eventId || !verified.providerSubId) {
      throw new AppError(400, "INVALID_WEBHOOK", "Webhook event payload is incomplete");
    }

    const providerName = billingProvider.name;
    let eventRecord = await webhookEventRepository.findByProviderAndEventId(
      providerName,
      verified.eventId
    );

    if (eventRecord?.processedAt) {
      return { duplicate: true, eventId: verified.eventId };
    }

    if (!eventRecord) {
      try {
        eventRecord = await webhookEventRepository.createPending({
          provider: providerName,
          eventId: verified.eventId,
          type: verified.type,
        });
      } catch (err) {
        if (err?.code === 11000) {
          const existing = await webhookEventRepository.findByProviderAndEventId(
            providerName,
            verified.eventId
          );
          if (existing?.processedAt) {
            return { duplicate: true, eventId: verified.eventId };
          }
          eventRecord = existing;
        } else {
          throw err;
        }
      }
    }

    // Step 3: always fetch current provider state so out-of-order events cannot overwrite newer state
    const remoteState = await billingProvider.fetchSubscription(verified.providerSubId);
    const subscription = await subscriptionRepository.findByProviderSubId(
      verified.providerSubId
    );

    if (!subscription || !remoteState) {
      await webhookEventRepository.markProcessed(eventRecord._id);
      return { duplicate: false, ignored: true, eventId: verified.eventId };
    }

    const user = await userRepository.findById(subscription.userId);
    if (!user) {
      await webhookEventRepository.markProcessed(eventRecord._id);
      return { duplicate: false, ignored: true, eventId: verified.eventId };
    }

    const now = new Date();
    const resolvedPlan = remoteState.plan || verified.plan || subscription.plan;
    const resolvedStatus = remoteState.status || subscription.status;
    const periodEnd = remoteState.periodEnd || subscription.periodEnd;

    let nextUserPlan = user.plan;
    let nextSubUpdate = {
      plan: resolvedPlan,
      status: resolvedStatus,
      periodEnd,
    };

    if (resolvedStatus === "active") {
      nextSubUpdate.graceUntil = null;
      nextUserPlan = resolvedPlan;
    } else if (resolvedStatus === "past_due") {
      const graceUntil =
        subscription.graceUntil || remoteState.graceUntil || new Date(now.getTime() + GRACE_PERIOD_MS);
      nextSubUpdate.graceUntil = graceUntil;
      if (verified.type === "payment.failed" || verified.type === "subscription.pending") {
        await emailProvider.sendPaymentFailedEmail(user.email, graceUntil);
      }
    } else if (resolvedStatus === "halted") {
      const graceUntil = remoteState.graceUntil || subscription.graceUntil;
      nextSubUpdate.graceUntil = graceUntil || now;
      if (!graceUntil || graceUntil <= now) {
        nextUserPlan = "free";
      }
    } else if (resolvedStatus === "cancelled") {
      nextSubUpdate.graceUntil = null;
      if (!periodEnd || periodEnd <= now) {
        nextUserPlan = "free";
      }
    }

    await subscriptionRepository.updateById(subscription._id, nextSubUpdate);

    if (nextUserPlan !== user.plan) {
      await applyPlanChange(user, nextUserPlan);
    }

    await webhookEventRepository.markProcessed(eventRecord._id);

    return {
      duplicate: false,
      eventId: verified.eventId,
      type: verified.type,
      plan: nextUserPlan,
      status: resolvedStatus,
    };
  }

  async function triggerMockEvent(user, { type, plan }) {
    if (typeof billingProvider.buildSignedMockEvent !== "function") {
      throw new AppError(404, "NOT_FOUND", "Mock billing events are disabled");
    }

    let subscription = await subscriptionRepository.findLatestForUser(user._id);
    if (!subscription) {
      throw new AppError(400, "NO_SUBSCRIPTION", "Start a checkout first before simulating events");
    }

    const { rawBody, signature } = billingProvider.buildSignedMockEvent({
      type,
      subscription,
      plan,
    });

    const result = await processWebhook({ rawBody, signature });
    return {
      result,
      subscription: await getSubscriptionSummary(user._id),
      plan: (await userRepository.findById(user._id)).plan,
    };
  }

  async function reconcileExpiredSubscriptions(now = new Date()) {
    const expiredGrace = await subscriptionRepository.findExpiredGrace(now);
    const expiredCancelled = await subscriptionRepository.findExpiredCancelled(now);
    let downgraded = 0;

    for (const sub of [...expiredGrace, ...expiredCancelled]) {
      const user = await userRepository.findById(sub.userId);
      await subscriptionRepository.updateById(sub._id, {
        status: sub.status === "cancelled" ? "cancelled" : "halted",
        plan: "free",
        graceUntil: null,
      });
      if (user && user.plan !== "free") {
        await applyPlanChange(user, "free");
        downgraded += 1;
      }
    }

    return { checked: expiredGrace.length + expiredCancelled.length, downgraded };
  }

  return {
    getSubscriptionSummary,
    createCheckout,
    changePlan,
    cancelSubscription,
    processWebhook,
    triggerMockEvent,
    reconcileExpiredSubscriptions,
  };
}
