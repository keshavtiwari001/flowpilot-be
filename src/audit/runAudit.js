import { createSafeFetcher } from "./fetcher.js";
import { crawlWebsite } from "./crawler.js";
import { scoreAuditResult } from "./scorer.js";

export function createAuditRunner({
  urlValidator,
  userAgent,
  timeoutMs,
  maxBytes,
  maxRedirects,
  maxInternalPages = 5,
  maxSampledLinks = 20,
}) {
  const { safeFetch } = createSafeFetcher({
    urlValidator,
    userAgent,
    timeoutMs,
    maxBytes,
    maxRedirects,
  });

  async function runAudit(targetUrl) {
    const crawl = await crawlWebsite({
      targetUrl,
      safeFetch,
      maxInternalPages,
      maxSampledLinks,
    });
    return scoreAuditResult(crawl);
  }

  return { runAudit };
}
