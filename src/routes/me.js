import { Router } from "express";
import { getPlanConfig, listPlans } from "../config/plans.js";
import { toPublicUser } from "../models/User.js";

export function createMeRouter({ requireAuth }, billingService, config) {
  const router = Router();

  router.get("/", requireAuth, async (req, res, next) => {
    try {
      const subscription = billingService
        ? await billingService.getSubscriptionSummary(req.user._id)
        : null;

      res.status(200).json({
        user: toPublicUser(req.user),
        planLimits: getPlanConfig(req.user.plan),
        plans: listPlans(),
        billingProvider: config?.BILLING_PROVIDER || "mock",
        subscription,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
