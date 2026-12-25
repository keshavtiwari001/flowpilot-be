import {
  clampFrequencyForPlan,
  getFrequencyMinutes,
  getPlanConfig,
} from "../config/plans.js";
import { userRepository } from "../repositories/userRepository.js";
import { websiteRepository } from "../repositories/websiteRepository.js";
import { auditRunRepository } from "../repositories/auditRunRepository.js";

const STALE_QUEUED_MS = 2 * 60 * 1000;

export function buildRunKey(websiteId, scheduledFor) {
  const minuteBucket = new Date(scheduledFor);
  minuteBucket.setUTCSeconds(0, 0);
  return `${String(websiteId)}:${minuteBucket.toISOString().slice(0, 16)}`;
}

async function queueAuditJob(agenda, { runId, websiteId, highPriority }) {
  if (!agenda) return;
  const job = agenda.create("audit:run", {
    runId: String(runId),
    websiteId: String(websiteId),
  });
  job.priority(highPriority ? "high" : "normal");
  await job.save();
}

export async function dispatchDueAudits({
  agenda = null,
  billingService = null,
  now = new Date(),
  staleQueuedMs = STALE_QUEUED_MS,
} = {}) {
  if (billingService) {
    await billingService.reconcileExpiredSubscriptions(now);
  }

  const dueSites = await websiteRepository.findDueActive(now);
  let queuedCount = 0;
  let skippedCount = 0;

  for (const site of dueSites) {
    const owner = await userRepository.findById(site.userId);
    if (!owner || owner.status !== "active") {
      skippedCount += 1;
      continue;
    }

    const plan = getPlanConfig(owner.plan);
    const effectiveFrequency = clampFrequencyForPlan(site.frequency, owner.plan);
    const intervalMs = getFrequencyMinutes(effectiveFrequency) * 60_000;
    const scheduledFor = new Date(site.nextRunAt);
    const runKey = buildRunKey(site._id, scheduledFor);

    const { run, created } = await auditRunRepository.createRunIfAbsent({
      websiteId: site._id,
      runKey,
      scheduledFor,
    });

    const nextRunAt = new Date(Math.max(now.getTime(), scheduledFor.getTime()) + intervalMs);
    await websiteRepository.advanceNextRunAt(site._id, nextRunAt);

    if (created && run) {
      await queueAuditJob(agenda, {
        runId: run._id,
        websiteId: site._id,
        highPriority: plan.priority,
      });
      queuedCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  // Re-queue stranded queued runs or runs with expired worker leases (crash recovery)
  const stranded = await auditRunRepository.findStrandedRuns({
    staleQueuedBefore: new Date(now.getTime() - staleQueuedMs),
    now,
  });

  let requeuedCount = 0;
  for (const run of stranded) {
    const site = await websiteRepository.findById(run.websiteId);
    if (!site || site.status !== "active") continue;
    const owner = await userRepository.findById(site.userId);
    if (!owner || owner.status !== "active") continue;
    const plan = getPlanConfig(owner.plan);

    await queueAuditJob(agenda, {
      runId: run._id,
      websiteId: site._id,
      highPriority: plan.priority,
    });
    requeuedCount += 1;
  }

  return {
    dueChecked: dueSites.length,
    queuedCount,
    skippedCount,
    requeuedCount,
  };
}
