import { Router } from "express";
import { z } from "zod";
import { createRateLimiter } from "../middleware/rateLimiter.js";

const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const createWebsiteSchema = z.object({
  url: z.string().trim().min(1, "Website URL is required").max(2048),
  frequency: z.enum(["daily", "hourly", "15m"]).optional(),
});

const updateWebsiteSchema = z
  .object({
    url: z.string().trim().min(1).max(2048).optional(),
    frequency: z.enum(["daily", "hourly", "15m"]).optional(),
    status: z.enum(["active", "paused"]).optional(),
  })
  .refine(
    (data) =>
      data.url !== undefined ||
      data.frequency !== undefined ||
      data.status !== undefined,
    { message: "At least one field must be provided to update" }
  );

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function createWebsitesRouter(websiteService, { requireAuth }, config) {
  const router = Router();

  const createLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: config.NODE_ENV === "test" ? 1000 : 30,
    message: "Too many website creation requests. Please try again later.",
  });

  router.get(
    "/",
    requireAuth,
    asyncRoute(async (req, res) => {
      const { page, limit } = paginationSchema.parse(req.query);
      const data = await websiteService.listWebsites(req.user._id, { page, limit });
      res.status(200).json(data);
    })
  );

  router.post(
    "/",
    requireAuth,
    createLimiter,
    asyncRoute(async (req, res) => {
      const input = createWebsiteSchema.parse(req.body);
      const website = await websiteService.createWebsite(req.user, input);
      res.status(201).json({ website });
    })
  );

  router.get(
    "/:id",
    requireAuth,
    asyncRoute(async (req, res) => {
      const website = await websiteService.getWebsite(req.user._id, req.params.id);
      res.status(200).json({ website });
    })
  );

  router.patch(
    "/:id",
    requireAuth,
    asyncRoute(async (req, res) => {
      const patch = updateWebsiteSchema.parse(req.body);
      const website = await websiteService.updateWebsite(
        req.user,
        req.params.id,
        patch
      );
      res.status(200).json({ website });
    })
  );

  router.delete(
    "/:id",
    requireAuth,
    asyncRoute(async (req, res) => {
      const result = await websiteService.deleteWebsite(req.user, req.params.id);
      res.status(200).json(result);
    })
  );

  return router;
}
