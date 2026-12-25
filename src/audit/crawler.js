import * as cheerioModule from "cheerio";
import { AuditError } from "./fetcher.js";
import { inspectRobotsAndSitemap } from "./robots.js";

const loadHtml = cheerioModule.load || cheerioModule.default?.load;

const SKIP_EXTENSIONS = /\.(pdf|jpg|jpeg|png|gif|webp|svg|ico|css|js|json|xml|zip|gz|tar|mp4|mp3|woff2?|ttf|eot)$/i;

function normalizeInternalUrl(href, baseUrl, origin) {
  if (!href) return null;
  const trimmed = href.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:") ||
    trimmed.startsWith("javascript:")
  ) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(trimmed, baseUrl);
  } catch {
    return null;
  }

  if (parsed.origin !== origin) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (SKIP_EXTENSIONS.test(parsed.pathname)) return null;

  parsed.hash = "";
  return parsed.toString();
}

function parsePageMetrics(pageRes) {
  const isHtml =
    !pageRes.contentType ||
    pageRes.contentType.includes("text/html") ||
    pageRes.contentType.includes("application/xhtml");

  if (!isHtml || !pageRes.body) {
    return {
      url: pageRes.url,
      status: pageRes.status,
      durationMs: pageRes.durationMs,
      bytes: pageRes.bytes,
      title: "",
      metaDescription: "",
      h1Count: 0,
      imageCount: 0,
      missingAltCount: 0,
      hasStructuredData: false,
      internalLinks: [],
    };
  }

  const $ = loadHtml(pageRes.body);
  const title = $("title").first().text().trim();
  const metaDescription = (
    $('meta[name="description" i]').attr("content") || ""
  ).trim();
  const h1Count = $("h1").length;

  let imageCount = 0;
  let missingAltCount = 0;
  $("img").each((_i, el) => {
    imageCount += 1;
    const alt = $(el).attr("alt");
    if (alt === undefined || alt.trim() === "") {
      missingAltCount += 1;
    }
  });

  let hasStructuredData = false;
  $('script[type="application/ld+json" i]').each((_i, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        hasStructuredData = true;
      }
    } catch {
      // Malformed JSON-LD does not count as valid structured data
    }
  });

  const origin = new URL(pageRes.url).origin;
  const linkSet = new Set();
  $("a[href]").each((_i, el) => {
    const normalized = normalizeInternalUrl($(el).attr("href"), pageRes.url, origin);
    if (normalized && normalized !== pageRes.url) {
      linkSet.add(normalized);
    }
  });

  return {
    url: pageRes.url,
    status: pageRes.status,
    durationMs: pageRes.durationMs,
    bytes: pageRes.bytes,
    title,
    metaDescription,
    h1Count,
    imageCount,
    missingAltCount,
    hasStructuredData,
    internalLinks: Array.from(linkSet),
  };
}

export async function crawlWebsite({
  targetUrl,
  safeFetch,
  maxInternalPages = 5,
  maxSampledLinks = 20,
}) {
  const origin = new URL(targetUrl).origin;
  const robots = await inspectRobotsAndSitemap({ origin, safeFetch });

  if (!robots.isAllowed(targetUrl)) {
    throw new AuditError(
      "ROBOTS_BLOCKED",
      "The website's robots.txt blocks FlowPilotBot from crawling the homepage.",
      { retryable: false }
    );
  }

  const homepageRes = await safeFetch(targetUrl);

  if (homepageRes.status === 429 || homepageRes.status >= 500) {
    throw new AuditError(
      `HTTP_${homepageRes.status}`,
      `Homepage returned HTTP ${homepageRes.status}`,
      { retryable: true }
    );
  }

  if (homepageRes.status >= 400) {
    throw new AuditError(
      `HTTP_${homepageRes.status}`,
      `Homepage returned HTTP ${homepageRes.status}`,
      { retryable: false }
    );
  }

  const finalOrigin = new URL(homepageRes.url).origin;
  const homepage = parsePageMetrics(homepageRes);

  const visited = new Set([homepage.url, targetUrl]);
  const internalCandidates = homepage.internalLinks.filter(
    (link) => link.startsWith(finalOrigin) && !visited.has(link)
  );

  const pages = [homepage];
  const pagesToCrawl = internalCandidates
    .filter((link) => robots.isAllowed(link))
    .slice(0, maxInternalPages);

  for (const pageUrl of pagesToCrawl) {
    visited.add(pageUrl);
    try {
      const res = await safeFetch(pageUrl);
      pages.push(parsePageMetrics(res));
    } catch (err) {
      pages.push({
        url: pageUrl,
        status: 0,
        durationMs: 0,
        bytes: 0,
        title: "",
        metaDescription: "",
        h1Count: 0,
        imageCount: 0,
        missingAltCount: 0,
        hasStructuredData: false,
        internalLinks: [],
        error: err.message,
      });
    }
  }

  // Sample up to 20 internal links across crawled pages
  const allLinks = new Set();
  for (const page of pages) {
    for (const link of page.internalLinks) {
      if (allLinks.size >= maxSampledLinks) break;
      allLinks.add(link);
    }
    if (allLinks.size >= maxSampledLinks) break;
  }

  const crawledStatusMap = new Map(pages.map((p) => [p.url, p.status]));
  const sampledLinks = [];

  for (const linkUrl of allLinks) {
    if (crawledStatusMap.has(linkUrl)) {
      const status = crawledStatusMap.get(linkUrl);
      sampledLinks.push({
        url: linkUrl,
        status,
        broken: status === 0 || status >= 400,
      });
      continue;
    }

    try {
      let checkRes = await safeFetch(linkUrl, { method: "HEAD" });
      if ([403, 405, 501].includes(checkRes.status)) {
        checkRes = await safeFetch(linkUrl, { method: "GET" });
      }
      sampledLinks.push({
        url: linkUrl,
        status: checkRes.status,
        broken: checkRes.status >= 400,
      });
    } catch (err) {
      sampledLinks.push({
        url: linkUrl,
        status: 0,
        broken: true,
        error: err.message,
      });
    }
  }

  return {
    homepage,
    pages,
    sampledLinks,
    robots: {
      exists: robots.robotsExists,
      url: robots.robotsUrl,
    },
    sitemap: {
      exists: robots.sitemapExists,
      url: robots.sitemapUrl,
    },
  };
}
