import mongoose from "mongoose";

const suggestionSchema = new mongoose.Schema(
  {
    category: {
      type: String,
      enum: ["seo", "speed", "accessibility", "content"],
      required: true,
    },
    priority: {
      type: String,
      enum: ["high", "medium", "low"],
      required: true,
    },
    title: { type: String, required: true },
    action: { type: String, required: true },
  },
  { _id: false }
);

const auditRunSchema = new mongoose.Schema(
  {
    websiteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Website",
      required: true,
    },
    runKey: {
      type: String,
      required: true,
      unique: true,
    },
    scheduledFor: {
      type: Date,
      required: true,
    },
    status: {
      type: String,
      enum: ["queued", "running", "completed", "failed"],
      default: "queued",
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    lockOwner: {
      type: String,
      default: null,
    },
    lockedUntil: {
      type: Date,
      default: null,
    },
    report: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    issueFingerprint: {
      type: String,
      default: null,
    },
    suggestions: {
      type: [suggestionSchema],
      default: [],
    },
    aiStatus: {
      type: String,
      enum: ["pending", "completed", "failed", "skipped"],
      default: "pending",
    },
    failReason: {
      type: String,
      default: null,
    },
    errorType: {
      type: String,
      enum: [null, "temporary", "permanent"],
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

auditRunSchema.index({ websiteId: 1, createdAt: -1 });
auditRunSchema.index({ status: 1, lockedUntil: 1 });

export function toPublicAuditRun(run) {
  if (!run) return null;
  return {
    id: String(run._id),
    websiteId: String(run.websiteId),
    scheduledFor: run.scheduledFor,
    status: run.status,
    attempts: run.attempts,
    report: run.report,
    suggestions: run.suggestions || [],
    aiStatus: run.aiStatus,
    failReason: run.failReason,
    errorType: run.errorType,
    completedAt: run.completedAt,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

export const AuditRun =
  mongoose.models.AuditRun || mongoose.model("AuditRun", auditRunSchema);
