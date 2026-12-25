import robotsParser from "robots-parser";

const BOT_NAME = "FlowPilotBot";

export async function inspectRobotsAndSitemap({ origin, safeFetch }) {
  const robotsUrl = new URL("/robots.txt", origin).toString();
  let robotsExists = false;
  let robotsBody = "";
  let parser = null;
  let listedSitemaps = [];

  try {
    const res = await safeFetch(robotsUrl);
    if (res.status >= 200 && res.status < 300 && res.body.trim().length > 0) {
      robotsExists = true;
      robotsBody = res.body;
      parser = robotsParser(robotsUrl, robotsBody);
      listedSitemaps = parser.getSitemaps() || [];
    }
  } catch {
    // Missing or unreachable robots.txt is recorded as an SEO issue rather than aborting
    robotsExists = false;
  }

  const candidates =
    listedSitemaps.length > 0
      ? listedSitemaps.slice(0, 3)
      : [new URL("/sitemap.xml", origin).toString()];

  let sitemapExists = false;
  let sitemapUrl = null;

  for (const candidate of candidates) {
    try {
      const res = await safeFetch(candidate);
      if (res.status >= 200 && res.status < 300 && res.body.trim().length > 0) {
        sitemapExists = true;
        sitemapUrl = res.url;
        break;
      }
    } catch {
      // Try next candidate
    }
  }

  function isAllowed(url) {
    if (!parser) return true;
    const allowed = parser.isAllowed(url, BOT_NAME);
    return allowed !== false;
  }

  return {
    robotsExists,
    robotsUrl,
    sitemapExists,
    sitemapUrl,
    isAllowed,
  };
}
