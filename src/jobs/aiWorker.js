import { getPlanConfig } from "../config/plans.js";
import { userRepository } from "../repositories/userRepository.js";
import { websiteRepository } from "../repositories/websiteRepository.js";
import { auditRunRepository } from "../repositories/auditRunRepository.js";
import { parseAndValidateAiOutput } from "../providers/ai/prompt.js";

const AI_RETRY_DELAYS_MS = Object.freeze([60_000, 5 * 60_000]);

export async function processAiSuggestions({
  runId,
  aiProvider,
  scheduleRetry = null,
  attempt = 0,
}) {
  const run = await auditRunRepository.findById(runId);
  if (!run || run.status !== "completed" || !run.report) {
    return { status: "skipped", reason: "run_not_completed" };
  }

  if (run.aiStatus === "completed" || run.aiStatus === "skipped") {
    return { status: "skipped", reason: `already_${run.aiStatus}` };
  }

  const website = await websiteRepository.findById(run.websiteId);
  const owner = website ? await userRepository.findById(website.userId) : null;

  if (!owner || owner.status !== "active" || !getPlanConfig(owner.plan).aiEnabled) {
    await auditRunRepository.updateAiResult(run._id, {
      aiStatus: "skipped",
      suggestions: [],
    });
    return { status: "skipped", reason: "plan_or_owner_ineligible" };
  }

  // Quota-saving reuse: copy suggestions when the issue fingerprint matches a prior completed run
  if (run.issueFingerprint) {
    const previous = await auditRunRepository.findPreviousWithSuggestions(
      run.websiteId,
      run.issueFingerprint,
      run._id
    );
    if (previous && previous.suggestions?.length > 0) {
      await auditRunRepository.updateAiResult(run._id, {
        aiStatus: "completed",
        suggestions: previous.suggestions,
      });
      return { status: "completed", reused: true, count: previous.suggestions.length };
    }
  }

  // Attempt generation; retry once immediately on invalid JSON/schema output
  let lastValidationError = null;
  for (let parseTry = 0; parseTry < 2; parseTry += 1) {
    try {
      const rawOutput = await aiProvider.generateSuggestions(run.report);
      const suggestions = parseAndValidateAiOutput(rawOutput);
      await auditRunRepository.updateAiResult(run._id, {
        aiStatus: "completed",
        suggestions,
      });
      return { status: "completed", reused: false, count: suggestions.length };
    } catch (err) {
      if (err?.retryable === true) {
        if (attempt < AI_RETRY_DELAYS_MS.length && typeof scheduleRetry === "function") {
          const delayMs = AI_RETRY_DELAYS_MS[attempt];
          await scheduleRetry({ runId: String(run._id), attempt: attempt + 1, delayMs });
          return { status: "retrying", delayMs, reason: err.message };
        }
        console.error(`AI suggestions failed for run ${run._id}:`, err.message);
        await auditRunRepository.updateAiResult(run._id, {
          aiStatus: "failed",
          suggestions: [],
        });
        return { status: "failed", reason: err.message };
      }

      lastValidationError = err;
    }
  }

  console.error(
    `AI suggestions failed for run ${run._id}:`,
    lastValidationError?.message || "Invalid AI suggestions output"
  );
  await auditRunRepository.updateAiResult(run._id, {
    aiStatus: "failed",
    suggestions: [],
  });
  return {
    status: "failed",
    reason: lastValidationError?.message || "Invalid AI suggestions output",
  };
}
