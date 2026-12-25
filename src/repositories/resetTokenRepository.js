import { ResetToken } from "../models/ResetToken.js";

export const resetTokenRepository = {
  create({ userId, tokenHash, expiresAt }) {
    return ResetToken.create({ userId, tokenHash, expiresAt });
  },

  consumeIfValid(tokenHash, now = new Date()) {
    return ResetToken.findOneAndUpdate(
      { tokenHash, usedAt: null, expiresAt: { $gt: now } },
      { $set: { usedAt: now } },
      { new: true }
    );
  },

  invalidateUnusedForUser(userId, usedAt = new Date()) {
    return ResetToken.updateMany(
      { userId, usedAt: null },
      { $set: { usedAt } }
    );
  },
};
