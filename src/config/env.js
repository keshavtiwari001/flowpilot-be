import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config();

const booleanString = z
  .enum(["true", "false"])
  .optional()
  .transform((value) => value === "true");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  COOKIE_SECURE: booleanString,
  RUN_WORKER: booleanString,
  MONGODB_URI: z.string().min(1).default("mongodb://127.0.0.1:27017/flowpilot"),
  JWT_SECRET: z
    .string()
    .min(16)
    .default("dev-only-change-this-secret-before-production"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  API_URL: z.string().url().default("http://localhost:4000"),
  BILLING_PROVIDER: z.enum(["mock", "razorpay"]).default("mock"),
  RAZORPAY_KEY_ID: z.string().optional().default(""),
  RAZORPAY_KEY_SECRET: z.string().optional().default(""),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(""),
  RAZORPAY_PLAN_ID_PRO: z.string().optional().default(""),
  RAZORPAY_PLAN_ID_BUSINESS: z.string().optional().default(""),
  AI_PROVIDER: z.enum(["groq", "openrouter", "mock"]).default("mock"),
  AI_API_KEY: z.string().optional().default(""),
  AI_MODEL: z.string().optional().default("openai/gpt-oss-20b"),
  SMTP_URL: z.string().optional().default(""),
  EMAIL_FROM: z.string().default("FlowPilot <no-reply@flowpilot.local>"),
});

export function loadEnv(source = process.env) {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`Invalid environment configuration: ${fields}`);
  }

  const data = parsed.data;
  const appOrigin = new URL(data.APP_URL).origin;
  const cookieSecure =
    data.COOKIE_SECURE || (source.COOKIE_SECURE === undefined && data.NODE_ENV === "production");

  return Object.freeze({
    ...data,
    appOrigin,
    cookieSecure,
  });
}

export const env = loadEnv();
