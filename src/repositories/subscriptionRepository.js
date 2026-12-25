import { Subscription } from "../models/Subscription.js";

export const subscriptionRepository = {
  create(data) {
    return Subscription.create(data);
  },

  findByProviderSubId(providerSubId) {
    return Subscription.findOne({ providerSubId });
  },

  findLatestForUser(userId) {
    return Subscription.findOne({ userId }).sort({ createdAt: -1 });
  },

  updateById(id, update) {
    return Subscription.findByIdAndUpdate(id, { $set: update }, { new: true });
  },

  findExpiredGrace(now = new Date()) {
    return Subscription.find({
      status: { $in: ["past_due", "halted"] },
      graceUntil: { $ne: null, $lte: now },
    });
  },

  findExpiredCancelled(now = new Date()) {
    return Subscription.find({
      status: "cancelled",
      periodEnd: { $ne: null, $lte: now },
      plan: { $ne: "free" },
    });
  },
};
