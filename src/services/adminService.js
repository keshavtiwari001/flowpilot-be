import mongoose from "mongoose";
import { toPublicUser } from "../models/User.js";
import { userRepository } from "../repositories/userRepository.js";
import { refreshTokenRepository } from "../repositories/refreshTokenRepository.js";
import { AppError } from "../middleware/errorHandler.js";

function ensureValidObjectId(id) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, "INVALID_ID", "Invalid user ID");
  }
}

export function createAdminService() {
  async function listUsers({ page = 1, limit = 20 } = {}) {
    const data = await userRepository.listPaginated({ page, limit });
    return {
      ...data,
      items: data.items.map(toPublicUser),
    };
  }

  async function setUserStatus(adminUser, targetUserId, status) {
    ensureValidObjectId(targetUserId);

    if (String(adminUser._id) === String(targetUserId) && status === "disabled") {
      throw new AppError(
        400,
        "CANNOT_DISABLE_SELF",
        "You cannot disable your own admin account"
      );
    }

    const updated = await userRepository.updateStatus(targetUserId, status);
    if (!updated) {
      throw new AppError(404, "NOT_FOUND", "User not found");
    }

    if (status === "disabled") {
      await refreshTokenRepository.revokeAllForUser(updated._id);
    }

    return toPublicUser(updated);
  }

  return {
    listUsers,
    setUserStatus,
  };
}
