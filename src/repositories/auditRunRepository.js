import { AuditRun } from "../models/AuditRun.js";

export const LEASE_DURATION_MS = 5 * 60 * 1000;

export const auditRunRepository = {
  deleteByWebsiteId(websiteId) {
    return AuditRun.deleteMany({ websiteId });
  },

  findById(id) {
    return AuditRun.findById(id);
  },

  findByRunKey(runKey) {
    return AuditRun.findOne({ runKey });
  },

  async createRunIfAbsent({ websiteId, runKey, scheduledFor }) {
    try {
      const run = await AuditRun.create({
        websiteId,
        runKey,
        scheduledFor,
        status: "queued",
        attempts: 0,
        aiStatus: "pending",
      });
      return { run, created: true };
    } catch (err) {
      if (err?.code === 11000) {
        const existing = await AuditRun.findOne({ runKey });
        return { run: existing, created: false };
      }
      throw err;
    }
  },

  findStrandedRuns({ staleQueuedBefore, now = new Date(), limit = 50 }) {
    return AuditRun.find({
      $or: [
        { status: "queued", createdAt: { $lte: staleQueuedBefore } },
        { status: "running", lockedUntil: { $ne: null, $lte: now } },
      ],
    })
      .sort({ createdAt: 1 })
      .limit(limit);
  },

  claimRunLease(runId, { lockOwner, now = new Date(), leaseMs = LEASE_DURATION_MS }) {
    return AuditRun.findOneAndUpdate(
      {
        _id: runId,
        $or: [
          { status: "queued" },
          { status: "running", lockedUntil: { $ne: null, $lte: now } },
        ],
      },
      {
        $set: {
          status: "running",
          lockOwner,
          lockedUntil: new Date(now.getTime() + leaseMs),
        },
        $inc: { attempts: 1 },
      },
      { new: true }
    );
  },

  completeRunWithLease(
    runId,
    lockOwner,
    { report, issueFingerprint, aiStatus, completedAt = new Date() }
  ) {
    return AuditRun.findOneAndUpdate(
      { _id: runId, status: "running", lockOwner },
      {
        $set: {
          status: "completed",
          report,
          issueFingerprint,
          aiStatus,
          failReason: null,
          errorType: null,
          lockOwner: null,
          lockedUntil: null,
          completedAt,
        },
      },
      { new: true }
    );
  },

  failRunWithLease(
    runId,
    lockOwner,
    { failReason, errorType, retryable, completedAt = new Date() }
  ) {
    if (retryable) {
      return AuditRun.findOneAndUpdate(
        { _id: runId, status: "running", lockOwner },
        {
          $set: {
            status: "queued",
            failReason,
            errorType: "temporary",
            lockOwner: null,
            lockedUntil: null,
          },
        },
        { new: true }
      );
    }

    return AuditRun.findOneAndUpdate(
      { _id: runId, status: "running", lockOwner },
      {
        $set: {
          status: "failed",
          failReason,
          errorType: errorType || "permanent",
          aiStatus: "skipped",
          lockOwner: null,
          lockedUntil: null,
          completedAt,
        },
      },
      { new: true }
    );
  },

  async listForWebsite(websiteId, { page = 1, limit = 20 } = {}) {
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      AuditRun.find({ websiteId })
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      AuditRun.countDocuments({ websiteId }),
    ]);

    return {
      items,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  },

  findPreviousWithSuggestions(websiteId, issueFingerprint, excludeRunId) {
    return AuditRun.findOne({
      websiteId,
      issueFingerprint,
      _id: { $ne: excludeRunId },
      status: "completed",
      aiStatus: "completed",
      "suggestions.0": { $exists: true },
    }).sort({ completedAt: -1, createdAt: -1 });
  },

  updateAiResult(runId, { aiStatus, suggestions }) {
    return AuditRun.findByIdAndUpdate(
      runId,
      { $set: { aiStatus, suggestions: suggestions || [] } },
      { new: true }
    );
  },
};
