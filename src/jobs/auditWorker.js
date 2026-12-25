import crypto from "node:crypto";
import { getPlanConfig } from "../config/plans.js";
import { userRepository } from "../repositories/userRepository.js";
import { websiteRepository } from "../repositories/websiteRepository.js";
import { auditRunRepository, LEASE_DURATION_MS } from "../repositories/auditRunRepository.js";

export const RETRY_DELAYS_MS = Object.freeze([
  60_000,      // 1 minute
  5 * 60_000,  // 5 minutes
  15 * 60_000, // 15 minutes
]);

export function defaultWorkerId() {
  return `worker-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
}

export async function processAuditRun({
  runId,
  workerId = defaultWorkerId(),
  auditRunner,
  emailProvider = null,
  onReportSaved = null,
  scheduleRetry = null,
  now = new Date(),
  leaseMs = LEASE_DURATION_MS,
}) {
  const claimed = await auditRunRepository.claimRunLease(runId, {
    lockOwner: workerId,
    now,
    leaseMs,
  });

  if (!claimed) {
    return { status: "skipped", reason: "already_claimed_or_finished" };
  }

  const website = await websiteRepository.findById(claimed.websiteId);
  if (!website) {
    await auditRunRepository.failRunWithLease(claimed._id, workerId, {
      failReason: "Website no longer exists.",
      errorType: "permanent",
      retryable: false,
      completedAt: new Date(),
    });
    return { status: "failed", reason: "website_deleted" };
  }

  if (website.status !== "active") {
    await auditRunRepository.failRunWithLease(claimed._id, workerId, {
      failReason: "Website is paused.",
      errorType: "permanent",
      retryable: false,
      completedAt: new Date(),
    });
    return { status: "failed", reason: "website_paused" };
  }

  const owner = await userRepository.findById(website.userId);
  if (!owner || owner.status !== "active") {
    await auditRunRepository.failRunWithLease(claimed._id, workerId, {
      failReason: "Account is disabled or no longer exists.",
      errorType: "permanent",
      retryable: false,
      completedAt: new Date(),
    });
    return { status: "failed", reason: "account_disabled" };
  }

  const plan = getPlanConfig(owner.plan);

  try {
    const { report, issueFingerprint } = await auditRunner.runAudit(website.url);
    const aiStatus = plan.aiEnabled ? "pending" : "skipped";

    const saved = await auditRunRepository.completeRunWithLease(claimed._id, workerId, {
      report,
      issueFingerprint,
      aiStatus,
      completedAt: new Date(),
    });

    if (!saved) {
      return { status: "lease_lost" };
    }

    if (plan.aiEnabled && typeof onReportSaved === "function") {
      try {
        await onReportSaved(saved, { website, owner });
      } catch (aiQueueErr) {
        console.error("Failed to enqueue AI suggestions job:", aiQueueErr?.message);
      }
    }

    return { status: "completed", run: saved };
  } catch (err) {
    const isRetryable = err?.retryable === true;
    const retryIndex = claimed.attempts - 1;
    const canRetry = isRetryable && retryIndex < RETRY_DELAYS_MS.length;
    const failReason = err?.message || "Audit failed due to an unexpected error.";

    const updated = await auditRunRepository.failRunWithLease(claimed._id, workerId, {
      failReason,
      errorType: isRetryable ? "temporary" : "permanent",
      retryable: canRetry,
      completedAt: new Date(),
    });

    if (!updated) {
      return { status: "lease_lost" };
    }

    if (canRetry) {
      const delayMs = RETRY_DELAYS_MS[retryIndex];
      if (typeof scheduleRetry === "function") {
        await scheduleRetry({
          runId: String(claimed._id),
          websiteId: String(website._id),
          delayMs,
          highPriority: plan.priority,
        });
      }
      return { status: "retrying", delayMs, attempts: claimed.attempts, failReason };
    }

    if (emailProvider && typeof emailProvider.sendAuditFailedEmail === "function") {
      try {
        await emailProvider.sendAuditFailedEmail(owner.email, website.url, failReason);
      } catch (mailErr) {
        console.error("Failed to send audit failure email:", mailErr?.message);
      }
    }

    return { status: "failed", attempts: claimed.attempts, failReason };
  }
}
