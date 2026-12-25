import { RefreshToken } from "../models/RefreshToken.js";

export const refreshTokenRepository = {
  create({ userId, tokenHash, familyId, expiresAt }) {
    return RefreshToken.create({ userId, tokenHash, familyId, expiresAt });
  },

  findByHash(tokenHash) {
    return RefreshToken.findOne({ tokenHash });
  },

  revokeByIdIfActive(id, revokedAt = new Date()) {
    return RefreshToken.findOneAndUpdate(
      { _id: id, revokedAt: null },
      { $set: { revokedAt } },
      { new: true }
    );
  },

  revokeByHash(tokenHash, revokedAt = new Date()) {
    return RefreshToken.updateOne(
      { tokenHash, revokedAt: null },
      { $set: { revokedAt } }
    );
  },

  revokeFamily(familyId, revokedAt = new Date()) {
    return RefreshToken.updateMany(
      { familyId, revokedAt: null },
      { $set: { revokedAt } }
    );
  },

  revokeAllForUser(userId, revokedAt = new Date()) {
    return RefreshToken.updateMany(
      { userId, revokedAt: null },
      { $set: { revokedAt } }
    );
  },
};
