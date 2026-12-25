import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { AuditError, createSafeFetcher } from "../src/audit/fetcher.js";
import { crawlWebsite } from "../src/audit/crawler.js";
import { scoreAuditResult } from "../src/audit/scorer.js";
import { AuditRun } from "../src/models/AuditRun.js";
import { ACCESS_COOKIE } from "../src/services/tokenUtils.js";
import { parseAndValidateUrl } from "../src/audit/urlValidator.js";
import { clearTestDB, startTestDB, stopTestDB } from "./helpers/db.js";

function makeCrawl(overrides = {}) {
  const homepage = {
    url: "https://example.com/",
    status: 200,
    durationMs: 250,
    bytes: 20_000,
    title: "FlowPilot Automated Website Audit Tool", // 38 chars (30-60)
    metaDescription: "Monitor SEO, speed, accessibility, and technical health.",
    h1Count: 1,
    imageCount: 4,
    missingAltCount: 0,
    hasStructuredData: true,
    internalLinks: [],
    ...(overrides.homepage || {}),
  };

  return {
    homepage,
    pages: overrides.pages || [homepage],
    sampledLinks: overrides.sampledLinks || [],
    robots: overrides.robots || { exists: true, url: "https://example.com/robots.txt" },
    sitemap: overrides.sitemap || { exists: true, url: "https://example.com/sitemap.xml" },
  };
}

describe("Audit scoring engine", () => {
  it("gives 100 across all categories for a clean site", () => {
    const { report, issueFingerprint } = scoreAuditResult(makeCrawl());

    expect(report.overallScore).toBe(100);
    expect(report.categoryScores).toEqual({
      seo: 100,
      performance: 100,
      accessibility: 100,
      technical: 100,
    });
    expect(report.issues).toEqual([]);
    expect(issueFingerprint).toHaveLength(64);
  });

  it("applies exact weighted penalties and floors categories at 0", () => {
    const { report } = scoreAuditResult(
      makeCrawl({
        homepage: {
          url: "http://example.com/",
          title: "",
          metaDescription: "",
          durationMs: 3500, // high only (-25)
          bytes: 600 * 1024, // medium (-10)
          h1Count: 0, // medium (-10)
          imageCount: 10,
          missingAltCount: 3, // 30% > 20% -> high only (-25)
          hasStructuredData: false,
        },
        pages: [
          {
            url: "http://example.com/",
            status: 200,
            durationMs: 3500,
            bytes: 600 * 1024,
            title: "",
            metaDescription: "",
            h1Count: 0,
            imageCount: 10,
            missingAltCount: 3,
            hasStructuredData: false,
            internalLinks: [],
          },
          {
            url: "http://example.com/broken",
            status: 404,
            durationMs: 100,
            bytes: 500,
            title: "",
            metaDescription: "",
            h1Count: 0,
            imageCount: 0,
            missingAltCount: 0,
            hasStructuredData: false,
            internalLinks: [],
          },
        ],
        sampledLinks: [{ url: "http://example.com/broken", status: 404, broken: true }],
        robots: { exists: false, url: "http://example.com/robots.txt" },
        sitemap: { exists: false, url: "http://example.com/sitemap.xml" },
      })
    );

    // SEO: 100 - 25(title) - 10(meta) - 10(sitemap) - 5(schema) - 5(robots) = 45
    // Performance: 100 - 25(>3s) - 10(>500KB) = 65
    // Accessibility: 100 - 25(>20% alt) - 10(no H1) = 65
    // Technical: 100 - 25(no HTTPS) - 25(error page) - 10(broken link) = 40
    // Overall: round(45*0.35 + 65*0.25 + 65*0.20 + 40*0.20) = round(15.75 + 16.25 + 13 + 8) = 53
    expect(report.categoryScores).toEqual({
      seo: 45,
      performance: 65,
      accessibility: 65,
      technical: 40,
    });
    expect(report.overallScore).toBe(53);
  });

  it("applies medium alt/response penalties without double-counting high", () => {
    const { report } = scoreAuditResult(
      makeCrawl({
        homepage: {
          title: "Short", // < 30 chars (-5)
          durationMs: 1500, // >1s medium only (-10)
          h1Count: 2, // multiple H1 low (-5)
          imageCount: 10,
          missingAltCount: 1, // 10% <= 20% medium only (-10)
        },
      })
    );

    expect(report.categoryScores).toEqual({
      seo: 95,
      performance: 90,
      accessibility: 85,
      technical: 100,
    });
    expect(report.issues.map((i) => i.code)).toEqual([
      "TITLE_LENGTH",
      "SLOW_RESPONSE_MEDIUM",
      "MISSING_ALT_MEDIUM",
      "MULTIPLE_H1",
    ]);
  });

  it("produces stable issueFingerprint for matching issues", () => {
    const first = scoreAuditResult(makeCrawl({ homepage: { h1Count: 0 } }));
    const second = scoreAuditResult(
      makeCrawl({ homepage: { h1Count: 0, durationMs: 400 } })
    );
    const changed = scoreAuditResult(makeCrawl({ homepage: { h1Count: 2 } }));

    expect(first.issueFingerprint).toBe(second.issueFingerprint);
    expect(first.issueFingerprint).not.toBe(changed.issueFingerprint);
  });
});

describe("Crawler behavior & error classification", () => {
  it("fails permanently when robots.txt blocks the homepage", async () => {
    const safeFetch = async (url) => {
      if (url.endsWith("/robots.txt")) {
        return {
          url,
          status: 200,
          body: "User-agent: *\nDisallow: /",
          bytes: 26,
          durationMs: 10,
          contentType: "text/plain",
        };
      }
      return { url, status: 404, body: "", bytes: 0, durationMs: 10, contentType: "text/plain" };
    };

    await expect(
      crawlWebsite({ targetUrl: "https://blocked.example/", safeFetch })
    ).rejects.toMatchObject({
      code: "ROBOTS_BLOCKED",
      retryable: false,
    });
  });

  it("caps internal pages at 5, samples at most 20 links, respects secondary robots rules, and falls back HEAD->GET", async () => {
    const links = Array.from({ length: 25 }, (_, i) => `<a href="/page-${i}">P${i}</a>`).join("");
    const homepageHtml = `
      <!doctype html>
      <html>
        <head>
          <title>FlowPilot Sample Audited Website Page</title>
          <meta name="description" content="Sample description for testing crawler." />
          <script type="application/ld+json">{"@type":"WebSite"}</script>
        </head>
        <body>
          <h1>Main Heading</h1>
          <img src="/a.png" alt="Logo" />
          <a href="/private-admin">Admin</a>
          ${links}
        </body>
      </html>
    `;

    const fetched = [];
    const safeFetch = async (url, { method = "GET" } = {}) => {
      fetched.push({ url, method });
      if (url.endsWith("/robots.txt")) {
        return {
          url,
          status: 200,
          body: "User-agent: *\nDisallow: /private-admin\nSitemap: https://crawl.example/sitemap.xml",
          bytes: 80,
          durationMs: 20,
          contentType: "text/plain",
        };
      }
      if (url.endsWith("/sitemap.xml")) {
        return {
          url,
          status: 200,
          body: "<urlset></urlset>",
          bytes: 17,
          durationMs: 20,
          contentType: "application/xml",
        };
      }
      if (method === "HEAD" && url.endsWith("/page-10")) {
        return { url, status: 405, body: "", bytes: 0, durationMs: 10, contentType: "" };
      }
      if (url.endsWith("/page-12")) {
        return { url, status: 404, body: "Not found", bytes: 9, durationMs: 10, contentType: "text/html" };
      }
      return {
        url,
        status: 200,
        body: url === "https://crawl.example/" ? homepageHtml : "<html><head><title>Sub</title></head><body><h1>Sub</h1></body></html>",
        bytes: 500,
        durationMs: 50,
        contentType: "text/html",
      };
    };

    const crawl = await crawlWebsite({
      targetUrl: "https://crawl.example/",
      safeFetch,
    });

    expect(crawl.pages).toHaveLength(6); // homepage + 5 internal pages
    expect(crawl.sampledLinks.length).toBeLessThanOrEqual(20);
    expect(crawl.pages.some((p) => p.url.includes("/private-admin"))).toBe(false);
    expect(crawl.sampledLinks.find((l) => l.url.endsWith("/page-10"))?.status).toBe(200);
    expect(crawl.sampledLinks.find((l) => l.url.endsWith("/page-12"))?.broken).toBe(true);
    expect(fetched.some((f) => f.url.endsWith("/page-10") && f.method === "GET")).toBe(true);
  });

  it("classifies homepage 503/429 as retryable and 404 as permanent", async () => {
    const makeFetch = (status) => async (url) => {
      if (url.endsWith("/robots.txt") || url.endsWith("/sitemap.xml")) {
        return { url, status: 404, body: "", bytes: 0, durationMs: 5, contentType: "text/plain" };
      }
      return { url, status, body: "", bytes: 0, durationMs: 5, contentType: "text/html" };
    };

    await expect(
      crawlWebsite({ targetUrl: "https://down.example/", safeFetch: makeFetch(503) })
    ).rejects.toMatchObject({ retryable: true });

    await expect(
      crawlWebsite({ targetUrl: "https://rate.example/", safeFetch: makeFetch(429) })
    ).rejects.toMatchObject({ retryable: true });

    await expect(
      crawlWebsite({ targetUrl: "https://gone.example/", safeFetch: makeFetch(404) })
    ).rejects.toMatchObject({ retryable: false });
  });

  it("blocks SSRF targets inside safeFetch before making any HTTP call", async () => {
    const { safeFetch } = createSafeFetcher({
      urlValidator: {
        resolveAndCheckUrl: async () => {
          throw new AuditError("BLOCKED_URL", "Private IP blocked", { retryable: false });
        },
      },
    });

    await expect(safeFetch("http://169.254.169.254/latest/meta-data/")).rejects.toMatchObject({
      code: "BLOCKED_URL",
      retryable: false,
    });
  });
});

describe("AuditRun cascade deletion on website delete", () => {
  const testEnv = loadEnv({
    NODE_ENV: "test",
    APP_URL: "http://localhost:3000",
    API_URL: "http://localhost:4000",
    JWT_SECRET: "test-secret-key-at-least-16-chars",
  });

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

  it("deletes associated auditRuns when a website is deleted", async () => {
    const reg = await request(app)
      .post("/api/auth/register")
      .send({ email: "cascade@example.com", password: "StrongPassword123!" });
    const accessCookie = (reg.headers["set-cookie"] || [])
      .find((c) => c.startsWith(`${ACCESS_COOKIE}=`))
      .split(";")[0];

    const siteRes = await request(app)
      .post("/api/websites")
      .set("Cookie", [accessCookie])
      .send({ url: "https://cascade.example" });
    const websiteId = siteRes.body.website.id;

    await AuditRun.create({
      websiteId,
      runKey: `${websiteId}:2026-12-23T00:00`,
      scheduledFor: new Date(),
      status: "completed",
      report: { overallScore: 90 },
    });

    expect(await AuditRun.countDocuments({ websiteId })).toBe(1);

    const delRes = await request(app)
      .delete(`/api/websites/${websiteId}`)
      .set("Cookie", [accessCookie]);
    expect(delRes.status).toBe(200);
    expect(await AuditRun.countDocuments({ websiteId })).toBe(0);
  });
});
