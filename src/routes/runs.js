import mongoose from "mongoose";
import { Router } from "express";
import { z } from "zod";
import { toPublicAuditRun } from "../models/AuditRun.js";
import { websiteRepository } from "../repositories/websiteRepository.js";
import { auditRunRepository } from "../repositories/auditRunRepository.js";
import { AppError } from "../middleware/errorHandler.js";

const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function ensureValidObjectId(id, label = "ID") {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, "INVALID_ID", `Invalid ${label}`);
  }
}

export function createRunsRouter({ requireAuth }) {
  const router = Router();

  router.get(
    "/websites/:id/runs",
    requireAuth,
    asyncRoute(async (req, res) => {
      ensureValidObjectId(req.params.id, "website ID");
      const site = await websiteRepository.findByIdForUser(req.params.id, req.user._id);
      if (!site) {
        throw new AppError(404, "NOT_FOUND", "Website not found");
      }

      const { page, limit } = paginationSchema.parse(req.query);
      const data = await auditRunRepository.listForWebsite(site._id, { page, limit });
      res.status(200).json({
        ...data,
        items: data.items.map(toPublicAuditRun),
      });
    })
  );

  router.get(
    "/runs/:id",
    requireAuth,
    asyncRoute(async (req, res) => {
      ensureValidObjectId(req.params.id, "run ID");
      const run = await auditRunRepository.findById(req.params.id);
      if (!run) {
        throw new AppError(404, "NOT_FOUND", "Audit run not found");
      }

      const site = await websiteRepository.findByIdForUser(run.websiteId, req.user._id);
      if (!site) {
        throw new AppError(404, "NOT_FOUND", "Audit run not found");
      }

      res.status(200).json({ run: toPublicAuditRun(run) });
    })
  );

  return router;
}
