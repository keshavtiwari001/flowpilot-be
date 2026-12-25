import { env } from "./config/env.js";
import { connectDB, disconnectDB } from "./config/db.js";
import { createApp } from "./app.js";
import { startBackgroundWorker } from "./worker.js";

async function start() {
  await connectDB(env.MONGODB_URI);

  let worker = null;
  if (env.RUN_WORKER) {
    worker = startBackgroundWorker(env);
    await worker.start();
    console.log(`FlowPilot combined worker started (${worker.workerId})`);
  }

  const app = createApp(env);
  const server = app.listen(env.PORT, () => {
    console.log(`FlowPilot API listening on port ${env.PORT} (${env.NODE_ENV})`);
  });

  const shutdown = async (signal) => {
    console.log(`Received ${signal}, shutting down...`);
    server.close(async () => {
      if (worker) {
        await worker.stop();
      }
      await disconnectDB();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

start().catch((err) => {
  console.error("Failed to start FlowPilot API:", err.message);
  process.exit(1);
});
