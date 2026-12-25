import { Website } from "../models/Website.js";

export const websiteRepository = {
  create(data) {
    return Website.create(data);
  },

  findByIdForUser(id, userId) {
    return Website.findOne({ _id: id, userId });
  },

  findAllForUserOldestFirst(userId) {
    return Website.find({ userId }).sort({ createdAt: 1, _id: 1 });
  },

  async listForUser(userId, { page = 1, limit = 20 } = {}) {
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      Website.find({ userId }).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit),
      Website.countDocuments({ userId }),
    ]);

    return {
      items,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  },

  countActiveForUser(userId) {
    return Website.countDocuments({ userId, status: "active" });
  },

  updateByIdForUser(id, userId, update) {
    return Website.findOneAndUpdate(
      { _id: id, userId },
      { $set: update },
      { new: true }
    );
  },

  deleteByIdForUser(id, userId) {
    return Website.findOneAndDelete({ _id: id, userId });
  },

  findById(id) {
    return Website.findById(id);
  },

  findDueActive(now = new Date()) {
    return Website.find({ status: "active", nextRunAt: { $lte: now } }).sort({
      nextRunAt: 1,
    });
  },

  advanceNextRunAt(id, nextRunAt) {
    return Website.findByIdAndUpdate(id, { $set: { nextRunAt } }, { new: true });
  },
};
