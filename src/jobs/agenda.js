import { Agenda } from "agenda";
import { MongoBackend } from "@agendajs/mongo-backend";
import { dispatchDueAudits } from "./dispatcher.js";
import { defaultWorkerId, processAuditRun } from "./auditWorker.js";
import { processAiSuggestions } from "./aiWorker.js";

export function createAgenda({
  mongoDb,
  auditRunner,
  emailProvider,
  billingService,
  aiProvider = null,
  onReportSaved = null,
  workerId = defaultWorkerId(),
  concurrency = 3,
}) {
  const agenda = new Agenda({
    backend: new MongoBackend({
      mongo: mongoDb,
      collection: "agendaJobs",
    }),
    processEvery: "15 seconds",
    maxConcurrency: concurrency + 4,
  });

  async function scheduleRetry({ runId, websiteId, delayMs, highPriority }) {
    const runAt = new Date(Date.now() + delayMs);
    const job = agenda.create("audit:run", { runId, websiteId });
    job.priority(highPriority ? "high" : "normal");
    job.schedule(runAt);
    await job.save();
  }

  async function scheduleAiRetry({ runId, attempt, delayMs }) {
    const runAt = new Date(Date.now() + delayMs);
    const job = agenda.create("ai:generate", { runId, attempt });
    job.schedule(runAt);
    await job.save();
  }

  async function enqueueAiJob(savedRun) {
    if (!aiProvider) return;
    const job = agenda.create("ai:generate", {
      runId: String(savedRun._id),
      attempt: 0,
    });
    await job.save();
  }

  agenda.define(
    "audit:dispatch",
    async () => {
      try {
        await dispatchDueAudits({ agenda, billingService });
      } catch (err) {
        console.error("Dispatcher error:", err?.message || err);
      }
    },
    { concurrency: 1 }
  );

  agenda.define(
    "audit:run",
    async (job) => {
      const { runId } = job.attrs.data || {};
      if (!runId) return;
      try {
        await processAuditRun({
          runId,
          workerId,
          auditRunner,
          emailProvider,
          onReportSaved: onReportSaved || enqueueAiJob,
          scheduleRetry,
        });
      } catch (err) {
        console.error(`Audit worker error for run ${runId}:`, err?.message || err);
      }
    },
    { concurrency }
  );

  if (aiProvider) {
    agenda.define(
      "ai:generate",
      async (job) => {
        const { runId, attempt = 0 } = job.attrs.data || {};
        if (!runId) return;
        try {
          await processAiSuggestions({
            runId,
            aiProvider,
            scheduleRetry: scheduleAiRetry,
            attempt,
          });
        } catch (err) {
          console.error(`AI worker error for run ${runId}:`, err?.message || err);
        }
      },
      { concurrency: 2 }
    );
  }

  async function start() {
    await agenda.start();
    await agenda.every("1 minute", "audit:dispatch");
    await agenda.now("audit:dispatch");
  }

  async function stop() {
    await agenda.stop();
  }

  return { agenda, start, stop, workerId };
}
