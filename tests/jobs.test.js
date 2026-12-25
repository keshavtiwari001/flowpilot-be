import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { User } from "../src/models/User.js";
import { Website } from "../src/models/Website.js";
import { AuditRun } from "../src/models/AuditRun.js";
import { auditRunRepository } from "../src/repositories/auditRunRepository.js";
import { dispatchDueAudits } from "../src/jobs/dispatcher.js";
import { processAuditRun, RETRY_DELAYS_MS } from "../src/jobs/auditWorker.js";
import { AuditError } from "../src/audit/fetcher.js";
import { parseAndValidateUrl } from "../src/audit/urlValidator.js";
import { ACCESS_COOKIE } from "../src/services/tokenUtils.js";
import { clearTestDB, startTestDB, stopTestDB } from "./helpers/db.js";

const testEnv = loadEnv({
  NODE_ENV: "test",
  APP_URL: "http://localhost:3000",
  API_URL: "http://localhost:4000",
  JWT_SECRET: "test-secret-key-at-least-16-chars",
});

function createFakeAgenda() {
  const jobs = [];
  return {
    jobs,
    create(name, data) {
      const job = {
        name,
        data,
        priorityLevel: "normal",
        priority(level) {
          this.priorityLevel = level;
          return this;
        },
        async save() {
          jobs.push({ name: this.name, data: this.data, priority: this.priorityLevel });
          return this;
        },
      };
      return job;
    },
  };
}

const app = createApp(testEnv, {
  urlValidator: {
    verifyLiveUrl: async (input) => {
      const info = parseAndValidateUrl(input);
      return { canonicalUrl: info.canonicalUrl, finalUrl: info.canonicalUrl, status: 200 };
    },
    resolveAndCheckUrl: async (input) => parseAndValidateUrl(input),
  },
});

beforeAll(async () => {
  await startTestDB();
});

beforeEach(async () => {
  await clearTestDB();
});

afterAll(async () => {
  await stopTestDB();
});

async function createUserAndSite({ email, plan = "free", status = "active", frequency = "daily", url = "https://site.example/" }) {
  const user = await User.create({
    email,
    passwordHash: "hashed",
    plan,
    status,
    role: "user",
    activeWebsiteCount: 1,
  });
  const site = await Website.create({
    userId: user._id,
    url,
    frequency,
    status: "active",
    nextRunAt: new Date("2026-12-23T12:00:00.000Z"),
  });
  return { user, site };
}

describe("Dispatcher idempotency, priority, and crash recovery", () => {
  it("creates only one auditRun per scheduled window and advances nextRunAt", async () => {
    const { site } = await createUserAndSite({
      email: "idem@example.com",
      plan: "business",
      frequency: "15m",
    });
    const fakeAgenda = createFakeAgenda();
    const now = new Date("2026-12-23T12:00:30.000Z");

    const first = await dispatchDueAudits({ agenda: fakeAgenda, now });
    expect(first.queuedCount).toBe(1);
    expect(fakeAgenda.jobs[0].priority).toBe("high"); // Business gets priority

    // Force nextRunAt back to the same minute window to simulate duplicate dispatch
    await Website.updateOne({ _id: site._id }, { $set: { nextRunAt: new Date("2026-12-23T12:00:00.000Z") } });
    const second = await dispatchDueAudits({ agenda: fakeAgenda, now });

    expect(second.queuedCount).toBe(0);
    expect(second.skippedCount).toBe(1);
    expect(await AuditRun.countDocuments({ websiteId: site._id })).toBe(1);

    const updatedSite = await Website.findById(site._id);
    expect(updatedSite.nextRunAt.getTime()).toBeGreaterThan(now.getTime());
  });

  it("skips disabled owners and re-queues stranded/expired-lease runs", async () => {
    await createUserAndSite({
      email: "disabled@example.com",
      status: "disabled",
      url: "https://disabled.example/",
    });
    const { site: activeSite } = await createUserAndSite({
      email: "active@example.com",
      plan: "free",
      url: "https://active.example/",
    });

    await AuditRun.create({
      websiteId: activeSite._id,
      runKey: `${activeSite._id}:expired`,
      scheduledFor: new Date("2026-12-23T11:00:00.000Z"),
      status: "running",
      lockOwner: "crashed-worker",
      lockedUntil: new Date("2026-12-23T11:05:00.000Z"),
    });

    // Advance nextRunAt so only crash recovery fires for activeSite
    await Website.updateOne(
      { _id: activeSite._id },
      { $set: { nextRunAt: new Date("2026-12-24T12:00:00.000Z") } }
    );

    const fakeAgenda = createFakeAgenda();
    const res = await dispatchDueAudits({
      agenda: fakeAgenda,
      now: new Date("2026-12-23T12:00:00.000Z"),
    });

    expect(res.queuedCount).toBe(0);
    expect(res.skippedCount).toBe(1); // disabled owner skipped
    expect(res.requeuedCount).toBe(1); // crashed run recovered
    expect(fakeAgenda.jobs[0].priority).toBe("normal");
  });
});

describe("Audit worker leases, retries, failure emails, and AI hook", () => {
  it("enforces atomic lease claims and prevents stale workers from overwriting results", async () => {
    const { site } = await createUserAndSite({ email: "lease@example.com", plan: "pro" });
    const { run } = await auditRunRepository.createRunIfAbsent({
      websiteId: site._id,
      runKey: `${site._id}:lease`,
      scheduledFor: new Date("2026-12-23T12:00:00.000Z"),
    });

    const now = new Date("2026-12-23T12:00:00.000Z");
    const [claimA, claimB] = await Promise.all([
      auditRunRepository.claimRunLease(run._id, { lockOwner: "worker-A", now }),
      auditRunRepository.claimRunLease(run._id, { lockOwner: "worker-B", now }),
    ]);

    const winners = [claimA, claimB].filter(Boolean);
    expect(winners).toHaveLength(1);

    // Simulate expired lease reclaimed by worker-C
    await AuditRun.updateOne(
      { _id: run._id },
      { $set: { lockOwner: "worker-C", lockedUntil: new Date(now.getTime() + 60_000) } }
    );

    const staleWrite = await auditRunRepository.completeRunWithLease(run._id, winners[0].lockOwner, {
      report: { overallScore: 10 },
      issueFingerprint: "stale",
      aiStatus: "pending",
    });
    expect(staleWrite).toBeNull();

    const validWrite = await auditRunRepository.completeRunWithLease(run._id, "worker-C", {
      report: { overallScore: 95 },
      issueFingerprint: "fresh",
      aiStatus: "pending",
    });
    expect(validWrite.report.overallScore).toBe(95);
  });

  it("retries temporary errors after 1, 5, and 15 minutes then fails and emails owner", async () => {
    const { user, site } = await createUserAndSite({ email: "retry@example.com", plan: "pro" });
    const { run } = await auditRunRepository.createRunIfAbsent({
      websiteId: site._id,
      runKey: `${site._id}:retry`,
      scheduledFor: new Date(),
    });

    const auditRunner = {
      runAudit: vi.fn().mockRejectedValue(
        new AuditError("TIMEOUT", "Request timed out", { retryable: true })
      ),
    };
    const scheduleRetry = vi.fn().mockResolvedValue(undefined);
    const sendAuditFailedEmail = vi.fn().mockResolvedValue({ delivered: true });

    const r1 = await processAuditRun({
      runId: run._id,
      auditRunner,
      scheduleRetry,
      emailProvider: { sendAuditFailedEmail },
    });
    const r2 = await processAuditRun({
      runId: run._id,
      auditRunner,
      scheduleRetry,
      emailProvider: { sendAuditFailedEmail },
    });
    const r3 = await processAuditRun({
      runId: run._id,
      auditRunner,
      scheduleRetry,
      emailProvider: { sendAuditFailedEmail },
    });
    const r4 = await processAuditRun({
      runId: run._id,
      auditRunner,
      scheduleRetry,
      emailProvider: { sendAuditFailedEmail },
    });

    expect([r1.status, r2.status, r3.status, r4.status]).toEqual([
      "retrying",
      "retrying",
      "retrying",
      "failed",
    ]);
    expect(scheduleRetry.mock.calls.map((c) => c[0].delayMs)).toEqual([...RETRY_DELAYS_MS]);
    expect(sendAuditFailedEmail).toHaveBeenCalledTimes(1);
    expect(sendAuditFailedEmail.mock.calls[0][0]).toBe(user.email);
  });

  it("fails permanent errors immediately and sets aiStatus correctly on completed runs", async () => {
    const { site: freeSite } = await createUserAndSite({
      email: "free@example.com",
      plan: "free",
      url: "https://free.example/",
    });
    const { site: proSite } = await createUserAndSite({
      email: "pro@example.com",
      plan: "pro",
      url: "https://pro.example/",
    });

    const { run: freeRun } = await auditRunRepository.createRunIfAbsent({
      websiteId: freeSite._id,
      runKey: `${freeSite._id}:ok`,
      scheduledFor: new Date(),
    });
    const { run: proRun } = await auditRunRepository.createRunIfAbsent({
      websiteId: proSite._id,
      runKey: `${proSite._id}:ok`,
      scheduledFor: new Date(),
    });
    const { run: permRun } = await auditRunRepository.createRunIfAbsent({
      websiteId: proSite._id,
      runKey: `${proSite._id}:perm`,
      scheduledFor: new Date(),
    });

    const onReportSaved = vi.fn().mockResolvedValue(undefined);
    const sendAuditFailedEmail = vi.fn().mockResolvedValue({ delivered: true });

    const freeRes = await processAuditRun({
      runId: freeRun._id,
      auditRunner: {
        runAudit: async () => ({ report: { overallScore: 80, issues: [] }, issueFingerprint: "a" }),
      },
      onReportSaved,
    });
    expect(freeRes.status).toBe("completed");
    expect(freeRes.run.aiStatus).toBe("skipped");
    expect(onReportSaved).not.toHaveBeenCalled();

    const proRes = await processAuditRun({
      runId: proRun._id,
      auditRunner: {
        runAudit: async () => ({ report: { overallScore: 90, issues: [] }, issueFingerprint: "b" }),
      },
      onReportSaved,
    });
    expect(proRes.status).toBe("completed");
    expect(proRes.run.aiStatus).toBe("pending");
    expect(onReportSaved).toHaveBeenCalledTimes(1);

    const permRes = await processAuditRun({
      runId: permRun._id,
      auditRunner: {
        runAudit: async () => {
          throw new AuditError("ROBOTS_BLOCKED", "Blocked by robots.txt", { retryable: false });
        },
      },
      emailProvider: { sendAuditFailedEmail },
    });
    expect(permRes.status).toBe("failed");
    expect(permRes.attempts).toBe(1);
    expect(sendAuditFailedEmail).toHaveBeenCalledTimes(1);
  });
});

describe("Run history API & owner isolation", () => {
  it("lists website runs and retrieves a single run strictly for the owner", async () => {
    const regA = await request(app)
      .post("/api/auth/register")
      .send({ email: "run-a@example.com", password: "StrongPassword123!" });
    const cookieA = regA.headers["set-cookie"]
      .find((c) => c.startsWith(`${ACCESS_COOKIE}=`))
      .split(";")[0];

    const regB = await request(app)
      .post("/api/auth/register")
      .send({ email: "run-b@example.com", password: "StrongPassword123!" });
    const cookieB = regB.headers["set-cookie"]
      .find((c) => c.startsWith(`${ACCESS_COOKIE}=`))
      .split(";")[0];

    const siteRes = await request(app)
      .post("/api/websites")
      .set("Cookie", [cookieA])
      .send({ url: "https://owner-runs.example" });
    const websiteId = siteRes.body.website.id;

    const run = await AuditRun.create({
      websiteId,
      runKey: `${websiteId}:2026-12-23T12:00`,
      scheduledFor: new Date(),
      status: "completed",
      report: { overallScore: 88, categoryScores: { seo: 90, performance: 85, accessibility: 85, technical: 90 }, issues: [] },
      aiStatus: "skipped",
    });

    const listA = await request(app)
      .get(`/api/websites/${websiteId}/runs`)
      .set("Cookie", [cookieA]);
    expect(listA.status).toBe(200);
    expect(listA.body.items).toHaveLength(1);
    expect(listA.body.items[0].report.overallScore).toBe(88);

    const singleA = await request(app)
      .get(`/api/runs/${run._id}`)
      .set("Cookie", [cookieA]);
    expect(singleA.status).toBe(200);
    expect(singleA.body.run.id).toBe(String(run._id));

    const listB = await request(app)
      .get(`/api/websites/${websiteId}/runs`)
      .set("Cookie", [cookieB]);
    expect(listB.status).toBe(404);

    const singleB = await request(app)
      .get(`/api/runs/${run._id}`)
      .set("Cookie", [cookieB]);
    expect(singleB.status).toBe(404);
  });
});
