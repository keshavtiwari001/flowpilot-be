import { Router } from "express";
import { z } from "zod";
import { AppError } from "../middleware/errorHandler.js";

const checkoutSchema = z.object({
  plan: z.enum(["pro", "business"]),
});

const changePlanSchema = z.object({
  plan: z.enum(["free", "pro", "business"]),
});

const mockEventSchema = z.object({
  type: z.enum([
    "subscription.activated",
    "subscription.charged",
    "subscription.updated",
    "subscription.pending",
    "payment.failed",
    "subscription.halted",
    "subscription.cancelled",
  ]),
  plan: z.enum(["free", "pro", "business"]).optional(),
});

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function createBillingRouter(billingService, { requireAuth }, config) {
  const router = Router();

  router.post(
    "/checkout",
    requireAuth,
    asyncRoute(async (req, res) => {
      const { plan } = checkoutSchema.parse(req.body);
      const data = await billingService.createCheckout(req.user, plan);
      res.status(201).json(data);
    })
  );

  router.post(
    "/change-plan",
    requireAuth,
    asyncRoute(async (req, res) => {
      const { plan } = changePlanSchema.parse(req.body);
      const data = await billingService.changePlan(req.user, plan);
      res.status(200).json(data);
    })
  );

  router.post(
    "/cancel",
    requireAuth,
    asyncRoute(async (req, res) => {
      const data = await billingService.cancelSubscription(req.user);
      res.status(200).json(data);
    })
  );

  if (config.BILLING_PROVIDER === "mock") {
    router.post(
      "/mock/event",
      requireAuth,
      asyncRoute(async (req, res) => {
        const input = mockEventSchema.parse(req.body);
        const data = await billingService.triggerMockEvent(req.user, input);
        res.status(200).json(data);
      })
    );
  }

  return router;
}

export function createWebhookRouter(billingService) {
  const router = Router();

  router.post(
    "/razorpay",
    asyncRoute(async (req, res) => {
      const signature = req.get("x-razorpay-signature");
      const rawBody = req.rawBody;

      if (!rawBody) {
        throw new AppError(400, "INVALID_WEBHOOK", "Raw request body is required");
      }

      const result = await billingService.processWebhook({ rawBody, signature });
      res.status(200).json({ ok: true, ...result });
    })
  );

  return router;
}
