import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { startTestDB, stopTestDB } from "./helpers/db.js";

const testEnv = loadEnv({
  NODE_ENV: "test",
  APP_URL: "http://localhost:3000",
  API_URL: "http://localhost:4000",
  JWT_SECRET: "test-secret-key-at-least-16-chars",
});

const app = createApp(testEnv);

beforeAll(async () => {
  await startTestDB();
});

afterAll(async () => {
  await stopTestDB();
});

describe("API foundation", () => {
  it("GET /api/health returns 200 and db connected", async () => {
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.db).toBe("connected");
    expect(res.body.timestamp).toBeTruthy();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("returns uniform 404 envelope for unknown routes", async () => {
    const res = await request(app).get("/api/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
    });
  });

  it("blocks MongoDB operator injection in request body", async () => {
    const res = await request(app)
      .post("/api/health")
      .send({ email: { $ne: null } });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_INPUT");
  });

  it("blocks dotted field names in query string", async () => {
    const res = await request(app).get("/api/health?user.role=admin");

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_INPUT");
  });

  it("returns uniform 400 envelope for invalid JSON", async () => {
    const res = await request(app)
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send("{invalid");

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_JSON");
  });

  it("rejects state-changing requests with a disallowed Origin", async () => {
    const res = await request(app)
      .post("/api/health")
      .set("Origin", "https://evil.example")
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("INVALID_ORIGIN");
  });

  it("allows state-changing requests from configured APP_URL origin", async () => {
    const res = await request(app)
      .post("/api/health")
      .set("Origin", "http://localhost:3000")
      .send({});

    // POST /api/health is not defined, so passing origin check yields 404 NOT_FOUND
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });
});
