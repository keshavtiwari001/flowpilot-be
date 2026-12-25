import mongoose from "mongoose";

const subscriptionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    provider: {
      type: String,
      enum: ["mock", "razorpay"],
      required: true,
    },
    providerSubId: {
      type: String,
      required: true,
      unique: true,
    },
    plan: {
      type: String,
      enum: ["free", "pro", "business"],
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "active", "past_due", "cancelled", "halted"],
      default: "pending",
    },
    periodEnd: {
      type: Date,
      default: null,
    },
    graceUntil: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

export function toPublicSubscription(sub) {
  if (!sub) return null;
  return {
    id: String(sub._id),
    provider: sub.provider,
    providerSubId: sub.providerSubId,
    plan: sub.plan,
    status: sub.status,
    periodEnd: sub.periodEnd,
    graceUntil: sub.graceUntil,
    updatedAt: sub.updatedAt,
  };
}

export const Subscription =
  mongoose.models.Subscription || mongoose.model("Subscription", subscriptionSchema);
