import crypto from "node:crypto";

export const CATEGORY_WEIGHTS = Object.freeze({
  seo: 0.35,
  performance: 0.25,
  accessibility: 0.2,
  technical: 0.2,
});

export const SEVERITY_PENALTIES = Object.freeze({
  high: 25,
  medium: 10,
  low: 5,
});

const HTML_SIZE_LIMIT_BYTES = 500 * 1024;
const SLOW_RESPONSE_HIGH_MS = 3000;
const SLOW_RESPONSE_MEDIUM_MS = 1000;

export function scoreAuditResult(crawl) {
  const { homepage, pages, sampledLinks, robots, sitemap } = crawl;
  const issues = [];

  const addIssue = (code, category, severity, message, evidence = "") => {
    issues.push({ code, category, severity, message, evidence });
  };

  // --- SEO (35%) ---
  if (!homepage.title) {
    addIssue("MISSING_TITLE", "seo", "high", "Homepage is missing a <title> tag.");
  } else if (homepage.title.length < 30 || homepage.title.length > 60) {
    addIssue(
      "TITLE_LENGTH",
      "seo",
      "low",
      "Homepage title length is outside the recommended 30–60 characters.",
      `${homepage.title.length} chars`
    );
  }

  if (!homepage.metaDescription) {
    addIssue(
      "MISSING_META_DESCRIPTION",
      "seo",
      "medium",
      "Homepage is missing a meta description."
    );
  }

  if (!sitemap.exists) {
    addIssue("MISSING_SITEMAP", "seo", "medium", "No accessible sitemap.xml was found.");
  }

  const anyStructuredData = pages.some((page) => page.hasStructuredData);
  if (!anyStructuredData) {
    addIssue(
      "NO_STRUCTURED_DATA",
      "seo",
      "low",
      "No valid JSON-LD structured data was detected on crawled pages."
    );
  }

  if (!robots.exists) {
    addIssue("NO_ROBOTS_TXT", "seo", "low", "No robots.txt file was found.");
  }

  // --- Performance (25%) ---
  if (homepage.durationMs > SLOW_RESPONSE_HIGH_MS) {
    addIssue(
      "SLOW_RESPONSE_HIGH",
      "performance",
      "high",
      "Homepage response time exceeded 3 seconds.",
      `${homepage.durationMs} ms`
    );
  } else if (homepage.durationMs > SLOW_RESPONSE_MEDIUM_MS) {
    addIssue(
      "SLOW_RESPONSE_MEDIUM",
      "performance",
      "medium",
      "Homepage response time exceeded 1 second.",
      `${homepage.durationMs} ms`
    );
  }

  if (homepage.bytes > HTML_SIZE_LIMIT_BYTES) {
    addIssue(
      "HTML_TOO_LARGE",
      "performance",
      "medium",
      "Homepage HTML exceeded 500 KB.",
      `${Math.round(homepage.bytes / 1024)} KB`
    );
  }

  // --- Accessibility (20%) ---
  const totalImages = pages.reduce((sum, page) => sum + page.imageCount, 0);
  const missingAltImages = pages.reduce((sum, page) => sum + page.missingAltCount, 0);
  if (totalImages > 0 && missingAltImages > 0) {
    const ratio = missingAltImages / totalImages;
    if (ratio > 0.2) {
      addIssue(
        "MISSING_ALT_HIGH",
        "accessibility",
        "high",
        "More than 20% of images are missing alt text.",
        `${missingAltImages}/${totalImages} images`
      );
    } else {
      addIssue(
        "MISSING_ALT_MEDIUM",
        "accessibility",
        "medium",
        "Some images are missing alt text.",
        `${missingAltImages}/${totalImages} images`
      );
    }
  }

  if (homepage.h1Count === 0) {
    addIssue("NO_H1", "accessibility", "medium", "Homepage is missing an <h1> heading.");
  } else if (homepage.h1Count > 1) {
    addIssue(
      "MULTIPLE_H1",
      "accessibility",
      "low",
      "Homepage has multiple <h1> headings.",
      `${homepage.h1Count} headings`
    );
  }

  // --- Technical (20%) ---
  if (!homepage.url.startsWith("https://")) {
    addIssue("NO_HTTPS", "technical", "high", "Website is not served over HTTPS.");
  }

  const errorPages = pages.filter((page) => page.status === 0 || page.status >= 400);
  if (errorPages.length > 0) {
    addIssue(
      "PAGE_ERROR_STATUS",
      "technical",
      "high",
      "One or more crawled internal pages returned an error status.",
      errorPages.map((p) => `${p.url} (${p.status || "error"})`).slice(0, 5).join(", ")
    );
  }

  const brokenLinks = sampledLinks.filter((link) => link.broken);
  if (brokenLinks.length > 0) {
    addIssue(
      "BROKEN_INTERNAL_LINKS",
      "technical",
      "medium",
      "One or more sampled internal links appear broken.",
      brokenLinks.map((l) => `${l.url} (${l.status || "error"})`).slice(0, 5).join(", ")
    );
  }

  // Compute category scores (start at 100, deduct once per check, floor at 0)
  const categoryScores = {
    seo: 100,
    performance: 100,
    accessibility: 100,
    technical: 100,
  };

  for (const issue of issues) {
    const penalty = SEVERITY_PENALTIES[issue.severity] || 0;
    categoryScores[issue.category] = Math.max(
      0,
      categoryScores[issue.category] - penalty
    );
  }

  const overallScore = Math.round(
    categoryScores.seo * CATEGORY_WEIGHTS.seo +
      categoryScores.performance * CATEGORY_WEIGHTS.performance +
      categoryScores.accessibility * CATEGORY_WEIGHTS.accessibility +
      categoryScores.technical * CATEGORY_WEIGHTS.technical
  );

  const fingerprintInput = issues
    .map((issue) => `${issue.code}:${issue.severity}`)
    .sort()
    .join("|");
  const issueFingerprint = crypto
    .createHash("sha256")
    .update(fingerprintInput)
    .digest("hex");

  return {
    issueFingerprint,
    report: {
      overallScore,
      categoryScores,
      issues,
      summary: {
        finalUrl: homepage.url,
        status: homepage.status,
        pagesCrawled: pages.length,
        linksSampled: sampledLinks.length,
        brokenLinksCount: brokenLinks.length,
        responseTimeMs: homepage.durationMs,
        htmlSizeBytes: homepage.bytes,
        title: homepage.title,
        robotsFound: robots.exists,
        sitemapFound: sitemap.exists,
        https: homepage.url.startsWith("https://"),
        totalImages,
        missingAltImages,
        h1Count: homepage.h1Count,
        structuredDataFound: anyStructuredData,
      },
      pages: pages.map((p) => ({
        url: p.url,
        status: p.status,
        durationMs: p.durationMs,
        bytes: p.bytes,
        title: p.title,
      })),
    },
  };
}
