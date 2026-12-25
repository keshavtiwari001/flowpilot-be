import { buildAiMessages } from "./prompt.js";

export class AiProviderError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message);
    this.name = "AiProviderError";
    this.code = code;
    this.retryable = retryable;
  }
}

export function createOpenAiCompatibleProvider({
  name,
  endpoint,
  apiKey,
  model,
  timeoutMs = 20_000,
}) {
  async function generateSuggestions(report) {
    if (!apiKey) {
      throw new AiProviderError(
        "AI_NOT_CONFIGURED",
        `${name} API key is not configured`,
        { retryable: false }
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: buildAiMessages(report),
        }),
      });

      if (res.status === 429 || res.status >= 500) {
        throw new AiProviderError(
          `AI_HTTP_${res.status}`,
          `${name} temporarily unavailable (HTTP ${res.status})`,
          { retryable: true }
        );
      }

      if (!res.ok) {
        throw new AiProviderError(
          `AI_HTTP_${res.status}`,
          `${name} rejected the request (HTTP ${res.status})`,
          { retryable: false }
        );
      }

      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        throw new AiProviderError(
          "INVALID_AI_RESPONSE",
          `${name} returned an unexpected payload`,
          { retryable: false }
        );
      }

      return content;
    } catch (err) {
      if (err instanceof AiProviderError) throw err;
      if (err?.name === "AbortError") {
        throw new AiProviderError("AI_TIMEOUT", `${name} request timed out`, {
          retryable: true,
        });
      }
      throw new AiProviderError(
        "AI_NETWORK_ERROR",
        err?.message || `Failed to reach ${name}`,
        { retryable: true }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return { name, generateSuggestions };
}
