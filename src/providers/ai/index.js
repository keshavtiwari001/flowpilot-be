import { createMockAiProvider } from "./mock.js";
import { createOpenAiCompatibleProvider } from "./openaiCompatible.js";

const PROVIDER_CONFIGS = {
  groq: {
    name: "Groq",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    defaultModel: "openai/gpt-oss-20b",
  },
  openrouter: {
    name: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    defaultModel: "meta-llama/llama-3.1-8b-instruct:free",
  },
};

export function createAiProvider(config) {
  const providerKey = config.AI_PROVIDER;
  const meta = PROVIDER_CONFIGS[providerKey];

  if (!meta) {
    return createMockAiProvider();
  }

  return createOpenAiCompatibleProvider({
    name: meta.name,
    endpoint: meta.endpoint,
    apiKey: config.AI_API_KEY,
    model: config.AI_MODEL || meta.defaultModel,
  });
}
