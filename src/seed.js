import argon2 from "argon2";
import { env } from "./config/env.js";
import { connectDB, disconnectDB } from "./config/db.js";
import { userRepository } from "./repositories/userRepository.js";

const SEED_USERS = [
  {
    email: process.env.SEED_USER_EMAIL || "user@flowpilot.local",
    password: process.env.SEED_USER_PASSWORD || "DemoUser123!",
    role: "user",
    plan: "pro",
  },
  {
    email: process.env.SEED_ADMIN_EMAIL || "admin@flowpilot.local",
    password: process.env.SEED_ADMIN_PASSWORD || "DemoAdmin123!",
    role: "admin",
    plan: "business",
  },
];

async function seed() {
  await connectDB(env.MONGODB_URI);

  for (const entry of SEED_USERS) {
    const existing = await userRepository.findByEmail(entry.email);
    if (existing) {
      console.log(`Seed user already exists: ${entry.email} (${existing.role})`);
      continue;
    }

    const passwordHash = await argon2.hash(entry.password, { type: argon2.argon2id });
    await userRepository.create({
      email: entry.email,
      passwordHash,
      role: entry.role,
      status: "active",
      plan: entry.plan,
    });
    console.log(`Created seed user: ${entry.email} (${entry.role}, ${entry.plan})`);
  }

  await disconnectDB();
}

seed().catch(async (err) => {
  console.error("Seed failed:", err.message);
  await disconnectDB();
  process.exit(1);
});
