import { User } from "../models/User.js";

export const userRepository = {
  findByEmail(email) {
    return User.findOne({ email: email.toLowerCase().trim() });
  },

  findById(id) {
    return User.findById(id);
  },

  create({ email, passwordHash, role = "user", status = "active", plan = "free" }) {
    return User.create({
      email: email.toLowerCase().trim(),
      passwordHash,
      role,
      status,
      plan,
    });
  },

  updatePassword(id, passwordHash) {
    return User.findByIdAndUpdate(id, { passwordHash }, { new: true });
  },

  updatePlan(id, plan) {
    return User.findByIdAndUpdate(id, { $set: { plan } }, { new: true });
  },

  reserveActiveWebsiteSlot(id, maxWebsites) {
    const query =
      maxWebsites === null
        ? { _id: id }
        : { _id: id, activeWebsiteCount: { $lt: maxWebsites } };
    return User.findOneAndUpdate(
      query,
      { $inc: { activeWebsiteCount: 1 } },
      { new: true }
    );
  },

  releaseActiveWebsiteSlot(id) {
    return User.findOneAndUpdate(
      { _id: id, activeWebsiteCount: { $gt: 0 } },
      { $inc: { activeWebsiteCount: -1 } },
      { new: true }
    );
  },

  setActiveWebsiteCount(id, count) {
    return User.findByIdAndUpdate(
      id,
      { $set: { activeWebsiteCount: Math.max(0, count) } },
      { new: true }
    );
  },

  updateStatus(id, status) {
    return User.findByIdAndUpdate(id, { $set: { status } }, { new: true });
  },

  async listPaginated({ page = 1, limit = 20 } = {}) {
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      User.find({}, { passwordHash: 0 })
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      User.countDocuments({}),
    ]);

    return {
      items,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  },
};
