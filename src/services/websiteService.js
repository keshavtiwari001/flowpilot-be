import mongoose from "mongoose";
import { clampFrequencyForPlan, getPlanConfig } from "../config/plans.js";
import { toPublicWebsite } from "../models/Website.js";
import { userRepository } from "../repositories/userRepository.js";
import { websiteRepository } from "../repositories/websiteRepository.js";
import { AppError } from "../middleware/errorHandler.js";

const defaultOnWebsiteDeleted = async () => {};

function ensureValidObjectId(id) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(400, "INVALID_ID", "Invalid website ID");
  }
}

export function createWebsiteService({
  urlValidator,
  onWebsiteDeleted = defaultOnWebsiteDeleted,
}) {
  function assertFrequencyAllowed(planKey, frequency) {
    const plan = getPlanConfig(planKey);
    if (!plan.allowedFrequencies.includes(frequency)) {
      throw new AppError(
        403,
        "FREQUENCY_NOT_ALLOWED",
        `Your ${plan.name} plan does not allow "${frequency}" audits. Allowed: ${plan.allowedFrequencies.join(", ")}.`
      );
    }
  }

  async function listWebsites(userId, { page = 1, limit = 20 } = {}) {
    const result = await websiteRepository.listForUser(userId, { page, limit });
    return {
      ...result,
      items: result.items.map(toPublicWebsite),
    };
  }

  async function getWebsite(userId, websiteId) {
    ensureValidObjectId(websiteId);
    const site = await websiteRepository.findByIdForUser(websiteId, userId);
    if (!site) {
      throw new AppError(404, "NOT_FOUND", "Website not found");
    }
    return toPublicWebsite(site);
  }

  async function createWebsite(user, { url, frequency }) {
    const plan = getPlanConfig(user.plan);
    const targetFrequency = frequency || plan.minFrequency;
    assertFrequencyAllowed(user.plan, targetFrequency);

    // Reserve slot atomically before creating; release on any failure
    const verified = await urlValidator.verifyLiveUrl(url);
    const canonicalUrl = verified.canonicalUrl;

    const reserved = await userRepository.reserveActiveWebsiteSlot(
      user._id,
      plan.maxWebsites
    );
    if (!reserved) {
      throw new AppError(
        403,
        "PLAN_LIMIT_REACHED",
        `Your ${plan.name} plan allows up to ${plan.maxWebsites} active website${plan.maxWebsites === 1 ? "" : "s"}. Pause another website or upgrade your plan.`
      );
    }

    try {
      const site = await websiteRepository.create({
        userId: user._id,
        url: canonicalUrl,
        frequency: targetFrequency,
        status: "active",
        pausedReason: null,
        nextRunAt: new Date(),
      });
      return toPublicWebsite(site);
    } catch (err) {
      await userRepository.releaseActiveWebsiteSlot(user._id);
      if (err?.code === 11000) {
        throw new AppError(
          409,
          "DUPLICATE_WEBSITE",
          "You have already added this website URL"
        );
      }
      throw err;
    }
  }

  async function updateWebsite(user, websiteId, patch) {
    ensureValidObjectId(websiteId);
    const existing = await websiteRepository.findByIdForUser(websiteId, user._id);
    if (!existing) {
      throw new AppError(404, "NOT_FOUND", "Website not found");
    }

    const plan = getPlanConfig(user.plan);
    const update = {};
    let reservedSlot = false;
    let shouldReleaseSlot = false;

    if (patch.url !== undefined && patch.url !== existing.url) {
      const verified = await urlValidator.verifyLiveUrl(patch.url);
      update.url = verified.canonicalUrl;
    }

    const nextFrequency = patch.frequency ?? existing.frequency;
    if (patch.frequency !== undefined) {
      assertFrequencyAllowed(user.plan, patch.frequency);
      update.frequency = patch.frequency;
    }

    if (patch.status !== undefined && patch.status !== existing.status) {
      if (patch.status === "paused") {
        update.status = "paused";
        update.pausedReason = "user";
        shouldReleaseSlot = true;
      } else if (patch.status === "active") {
        assertFrequencyAllowed(user.plan, nextFrequency);
        const reserved = await userRepository.reserveActiveWebsiteSlot(
          user._id,
          plan.maxWebsites
        );
        if (!reserved) {
          throw new AppError(
            403,
            "PLAN_LIMIT_REACHED",
            `Your ${plan.name} plan allows up to ${plan.maxWebsites} active website${plan.maxWebsites === 1 ? "" : "s"}. Pause another website or upgrade your plan.`
          );
        }
        reservedSlot = true;
        update.status = "active";
        update.pausedReason = null;
        update.nextRunAt = new Date();
      }
    } else if (patch.frequency !== undefined && existing.status === "active") {
      update.nextRunAt = new Date();
    }

    if (Object.keys(update).length === 0) {
      return toPublicWebsite(existing);
    }

    try {
      const updated = await websiteRepository.updateByIdForUser(
        existing._id,
        user._id,
        update
      );
      if (shouldReleaseSlot) {
        await userRepository.releaseActiveWebsiteSlot(user._id);
      }
      return toPublicWebsite(updated);
    } catch (err) {
      if (reservedSlot) {
        await userRepository.releaseActiveWebsiteSlot(user._id);
      }
      if (err?.code === 11000) {
        throw new AppError(
          409,
          "DUPLICATE_WEBSITE",
          "You have already added this website URL"
        );
      }
      throw err;
    }
  }

  async function deleteWebsite(user, websiteId) {
    ensureValidObjectId(websiteId);
    const deleted = await websiteRepository.deleteByIdForUser(websiteId, user._id);
    if (!deleted) {
      throw new AppError(404, "NOT_FOUND", "Website not found");
    }

    if (deleted.status === "active") {
      await userRepository.releaseActiveWebsiteSlot(user._id);
    }

    await onWebsiteDeleted(deleted._id);
    return { id: String(deleted._id), deleted: true };
  }

  async function applyPlanLimits(userId, newPlanKey) {
    const plan = getPlanConfig(newPlanKey);
    const sites = await websiteRepository.findAllForUserOldestFirst(userId);
    let activeKept = 0;
    let pausedCount = 0;
    let adjustedSchedules = 0;

    for (const site of sites) {
      const patch = {};
      const clampedFreq = clampFrequencyForPlan(site.frequency, newPlanKey);
      if (clampedFreq !== site.frequency) {
        patch.frequency = clampedFreq;
        adjustedSchedules += 1;
      }

      if (site.status === "active") {
        if (plan.maxWebsites !== null && activeKept >= plan.maxWebsites) {
          patch.status = "paused";
          patch.pausedReason = "plan_limit";
          pausedCount += 1;
        } else {
          activeKept += 1;
        }
      }

      if (Object.keys(patch).length > 0) {
        await websiteRepository.updateByIdForUser(site._id, userId, patch);
      }
    }

    await userRepository.setActiveWebsiteCount(userId, activeKept);
    return { pausedCount, adjustedSchedules, activeCount: activeKept };
  }

  return {
    listWebsites,
    getWebsite,
    createWebsite,
    updateWebsite,
    deleteWebsite,
    applyPlanLimits,
  };
}
