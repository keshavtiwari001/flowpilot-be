import { Router } from "express";
import { getDbStatus } from "../config/db.js";

const router = Router();

router.get("/health", (_req, res) => {
  const dbStatus = getDbStatus();
  const isHealthy = dbStatus === "connected";

  res.status(isHealthy ? 200 : 503).json({
    status: isHealthy ? "ok" : "degraded",
    db: dbStatus,
    timestamp: new Date().toISOString(),
  });
});

export default router;
