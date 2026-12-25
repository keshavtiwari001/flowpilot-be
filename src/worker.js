import mongoose from "mongoose";
import { env } from "./config/env.js";
import { connectDB, disconnectDB } from "./config/db.js";
import { createUrlValidator } from "./audit/urlValidator.js";
import { createAuditRunner } from "./audit/runAudit.js";
import { createEmailProvider } from "./providers/email.js";
import { createBillingProvider } from "./providers/billing/index.js";
import { createAiProvider } from "./providers/ai/index.js";
import { createBillingService } from "./services/billingService.js";
import { createWebsiteService } from "./services/websiteService.js";
import { createAgenda } from "./jobs/agenda.js";

export function startBackgroundWorker(config = env) {
  const emailProvider = createEmailProvider(config);
  const billingProvider = createBillingProvider(config);
  const urlValidator = createUrlValidator({
    userAgent: `FlowPilotBot/1.0 (+${config.appOrigin}/bot)`,
  });
  const websiteService = createWebsiteService({ urlValidator });
  const billingService = createBillingService({
    billingProvider,
    emailProvider,
    onPlanDowngrade: websiteService.applyPlanLimits,
  });
  const auditRunner = createAuditRunner({
    urlValidator,
    userAgent: `FlowPilotBot/1.0 (+${config.appOrigin}/bot)`,
  });
  const aiProvider = createAiProvider(config);

  const controller = createAgenda({
    mongoDb: mongoose.connection.db,
    auditRunner,
    emailProvider,
    billingService,
    aiProvider,
    concurrency: 3,
  });

  return controller;
}

const isDirectRun =
  process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("/src/worker.js");

if (isDirectRun) {
  (async () => {
    await connectDB(env.MONGODB_URI);
    const worker = startBackgroundWorker(env);
    await worker.start();
    console.log(`FlowPilot worker started (${worker.workerId})`);

    const shutdown = async (signal) => {
      console.log(`Worker received ${signal}, shutting down...`);
      await worker.stop();
      await disconnectDB();
      process.exit(0);
    };

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
  })().catch((err) => {
    console.error("Failed to start FlowPilot worker:", err.message);
    process.exit(1);
  });
}
