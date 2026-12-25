const ISSUE_SUGGESTION_MAP = {
  MISSING_TITLE: {
    category: "seo",
    priority: "high",
    title: "Add a descriptive homepage title",
    action: "Add a unique <title> tag between 30 and 60 characters summarizing your main offer.",
  },
  TITLE_LENGTH: {
    category: "seo",
    priority: "low",
    title: "Tune homepage title length",
    action: "Shorten or expand the homepage <title> to stay within 30–60 characters so search results avoid truncation.",
  },
  MISSING_META_DESCRIPTION: {
    category: "seo",
    priority: "medium",
    title: "Write a compelling meta description",
    action: "Add a <meta name=\"description\"> tag of roughly 140–160 characters highlighting what visitors gain.",
  },
  MISSING_SITEMAP: {
    category: "seo",
    priority: "medium",
    title: "Publish an XML sitemap",
    action: "Generate /sitemap.xml listing key public pages and reference it inside robots.txt.",
  },
  NO_STRUCTURED_DATA: {
    category: "seo",
    priority: "low",
    title: "Add JSON-LD structured data",
    action: "Include basic Organization or WebSite JSON-LD markup on the homepage to improve search snippets.",
  },
  NO_ROBOTS_TXT: {
    category: "seo",
    priority: "low",
    title: "Create a robots.txt file",
    action: "Serve /robots.txt defining crawler rules and pointing search engines to your sitemap.",
  },
  SLOW_RESPONSE_HIGH: {
    category: "speed",
    priority: "high",
    title: "Reduce server response time below 1 second",
    action: "Enable page caching, CDN edge caching, and compress database queries on the homepage.",
  },
  SLOW_RESPONSE_MEDIUM: {
    category: "speed",
    priority: "medium",
    title: "Improve homepage response latency",
    action: "Cache static responses and reduce blocking server-side work so TTFB stays under 1 second.",
  },
  HTML_TOO_LARGE: {
    category: "speed",
    priority: "medium",
    title: "Trim oversized HTML payload",
    action: "Remove inline scripts/data blobs and paginate large sections so initial HTML stays under 500 KB.",
  },
  MISSING_ALT_HIGH: {
    category: "accessibility",
    priority: "high",
    title: "Add alt text to missing images",
    action: "Audit images across crawled pages and add concise alt descriptions (or empty alt=\"\" for decorative assets).",
  },
  MISSING_ALT_MEDIUM: {
    category: "accessibility",
    priority: "medium",
    title: "Complete missing image alt attributes",
    action: "Add meaningful alt text to every informative image to improve screen-reader accessibility.",
  },
  NO_H1: {
    category: "accessibility",
    priority: "medium",
    title: "Add a clear H1 heading",
    action: "Include one prominent <h1> on the homepage that clearly states the page's primary topic.",
  },
  MULTIPLE_H1: {
    category: "accessibility",
    priority: "low",
    title: "Consolidate to a single H1 heading",
    action: "Use one <h1> for the main page title and demote secondary section headers to <h2> or <h3>.",
  },
  NO_HTTPS: {
    category: "speed",
    priority: "high",
    title: "Enable HTTPS and redirect HTTP traffic",
    action: "Install a TLS certificate and permanently redirect all http:// requests to https://.",
  },
  PAGE_ERROR_STATUS: {
    category: "content",
    priority: "high",
    title: "Fix pages returning error statuses",
    action: "Restore or redirect internal pages returning 4xx/5xx responses so visitors and crawlers avoid dead ends.",
  },
  BROKEN_INTERNAL_LINKS: {
    category: "content",
    priority: "medium",
    title: "Repair or remove broken internal links",
    action: "Update outdated href targets identified in the sampled link check to point to valid pages.",
  },
};

export function createMockAiProvider() {
  async function generateSuggestions(report) {
    const suggestions = [];
    for (const issue of report?.issues || []) {
      if (suggestions.length >= 6) break;
      const mapped = ISSUE_SUGGESTION_MAP[issue.code];
      if (mapped) {
        suggestions.push(mapped);
      }
    }

    if (suggestions.length === 0) {
      suggestions.push({
        category: "content",
        priority: "low",
        title: "Keep key landing pages fresh and focused",
        action: "Your site passed all automated checks. Review headlines and calls to action quarterly to maintain strong engagement.",
      });
    }

    return JSON.stringify(suggestions);
  }

  return { name: "mock", generateSuggestions };
}
