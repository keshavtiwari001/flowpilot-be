import mongoose from "mongoose";

const websiteSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    url: {
      type: String,
      required: true,
      trim: true,
    },
    frequency: {
      type: String,
      enum: ["daily", "hourly", "15m"],
      default: "daily",
      required: true,
    },
    status: {
      type: String,
      enum: ["active", "paused"],
      default: "active",
      required: true,
    },
    pausedReason: {
      type: String,
      enum: [null, "user", "plan_limit"],
      default: null,
    },
    nextRunAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  {
    timestamps: true,
  }
);

websiteSchema.index({ userId: 1, url: 1 }, { unique: true });
websiteSchema.index({ status: 1, nextRunAt: 1 });

export function toPublicWebsite(site) {
  if (!site) return null;
  return {
    id: String(site._id),
    url: site.url,
    frequency: site.frequency,
    status: site.status,
    pausedReason: site.pausedReason ?? null,
    nextRunAt: site.nextRunAt,
    createdAt: site.createdAt,
    updatedAt: site.updatedAt,
  };
}

export const Website =
  mongoose.models.Website || mongoose.model("Website", websiteSchema);
