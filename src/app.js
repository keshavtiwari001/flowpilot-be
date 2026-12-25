import express from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { env as defaultEnv } from "./config/env.js";
import { createCorsMiddleware } from "./middleware/cors.js";
import { createOriginCheck } from "./middleware/originCheck.js";
import { sanitizeMongo } from "./middleware/sanitizeMongo.js";
import { createAuthMiddleware } from "./middleware/auth.js";
import { notFound } from "./middleware/notFound.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { createEmailProvider } from "./providers/email.js";
import { createBillingProvider } from "./providers/billing/index.js";
import { createUrlValidator } from "./audit/urlValidator.js";
import { auditRunRepository } from "./repositories/auditRunRepository.js";
import { createAuthService } from "./services/authService.js";
import { createWebsiteService } from "./services/websiteService.js";
import { createBillingService } from "./services/billingService.js";
import { createAdminService } from "./services/adminService.js";
import healthRouter from "./routes/health.js";
import { createAuthRouter } from "./routes/auth.js";
import { createMeRouter } from "./routes/me.js";
import { createBillingRouter, createWebhookRouter } from "./routes/billing.js";
import { createWebsitesRouter } from "./routes/websites.js";
import { createRunsRouter } from "./routes/runs.js";
import { createAdminRouter } from "./routes/admin.js";

export function createApp(config = defaultEnv, deps = {}) {
  const app = express();
  const emailProvider = deps.emailProvider || createEmailProvider(config);
  const billingProvider = deps.billingProvider || createBillingProvider(config);
  const urlValidator =
    deps.urlValidator ||
    createUrlValidator({
      userAgent: `FlowPilotBot/1.0 (+${config.appOrigin}/bot)`,
    });
  const websiteService =
    deps.websiteService ||
    createWebsiteService({
      urlValidator,
      onWebsiteDeleted:
        deps.onWebsiteDeleted || ((websiteId) => auditRunRepository.deleteByWebsiteId(websiteId)),
    });
  const authService = deps.authService || createAuthService(config, emailProvider);
  const billingService =
    deps.billingService ||
    createBillingService({
      billingProvider,
      emailProvider,
      onPlanDowngrade: deps.onPlanDowngrade || websiteService.applyPlanLimits,
    });
  const adminService = deps.adminService || createAdminService();
  const authMiddleware = createAuthMiddleware(config);

  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  const allowedOrigins = Array.from(
    new Set([
      config.appOrigin,
      new URL(config.API_URL).origin,
      "https://flowpilot-fe.vercel.app",
    ])
  );

  app.use(helmet());
  app.use(createCorsMiddleware(allowedOrigins));
  app.use(cookieParser());

  app.use(
    express.json({
      limit: "256kb",
      verify: (req, _res, buf) => {
        if (req.originalUrl.startsWith("/api/webhooks/")) {
          req.rawBody = Buffer.from(buf);
        }
      },
    })
  );

  app.use(sanitizeMongo);

  app.use(
    createOriginCheck(allowedOrigins, {
      exemptPrefixes: ["/api/webhooks/"],
    })
  );

  app.use("/api", healthRouter);
  app.use("/api/auth", createAuthRouter(authService, config));
  app.use("/api/me", createMeRouter(authMiddleware, billingService, config));
  app.use("/api/billing", createBillingRouter(billingService, authMiddleware, config));
  app.use("/api/webhooks", createWebhookRouter(billingService));
  app.use("/api/websites", createWebsitesRouter(websiteService, authMiddleware, config));
  app.use("/api", createRunsRouter(authMiddleware));
  app.use("/api/admin", createAdminRouter(adminService, authMiddleware));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
