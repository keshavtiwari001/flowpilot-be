import { WebhookEvent } from "../models/WebhookEvent.js";

export const webhookEventRepository = {
  findByProviderAndEventId(provider, eventId) {
    return WebhookEvent.findOne({ provider, eventId });
  },

  createPending({ provider, eventId, type }) {
    return WebhookEvent.create({ provider, eventId, type, processedAt: null });
  },

  markProcessed(id, processedAt = new Date()) {
    return WebhookEvent.findByIdAndUpdate(
      id,
      { $set: { processedAt } },
      { new: true }
    );
  },
};
