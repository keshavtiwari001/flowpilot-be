import http from "node:http";
import https from "node:https";
import { AppError } from "../middleware/errorHandler.js";

export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_REDIRECTS = 5;
export const DEFAULT_USER_AGENT = "FlowPilotBot/1.0 (+https://flowpilot.local/bot)";

export class AuditError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message);
    this.name = "AuditError";
    this.code = code;
    this.retryable = retryable;
  }
}

function classifyUrlValidatorError(err) {
  if (err instanceof AuditError) return err;
  if (err instanceof AppError) {
    const isTimeout = /too long/i.test(err.message);
    return new AuditError(err.code, err.message, { retryable: isTimeout });
  }
  return new AuditError(
    "NETWORK_ERROR",
    err?.message || "Failed to fetch website",
    { retryable: true }
  );
}

export function createSafeFetcher({
  urlValidator,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_BYTES,
  maxRedirects = DEFAULT_MAX_REDIRECTS,
  userAgent = DEFAULT_USER_AGENT,
}) {
  function fetchHop(targetInfo, { method = "GET" } = {}) {
    const { parsed, hostname, pinnedAddress } = targetInfo;
    const isHttps = parsed.protocol === "https:";
    const transport = isHttps ? https : http;
    const startedAt = Date.now();

    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };

      const req = transport.request(
        {
          protocol: parsed.protocol,
          hostname,
          port: isHttps ? 443 : 80,
          path: `${parsed.pathname}${parsed.search}`,
          method,
          timeout: timeoutMs,
          headers: {
            "User-Agent": userAgent,
            Accept: "text/html,application/xhtml+xml,text/plain,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Encoding": "identity",
          },
          servername: isHttps ? hostname : undefined,
          lookup: (_host, opts, cb) => {
            if (opts?.all) {
              return cb(null, [{ address: pinnedAddress.address, family: pinnedAddress.family }]);
            }
            return cb(null, pinnedAddress.address, pinnedAddress.family);
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          const headers = res.headers;
          const location = headers.location || null;

          if (method === "HEAD" || [301, 302, 303, 307, 308].includes(status)) {
            res.resume();
            return done(resolve, {
              status,
              headers,
              location,
              body: "",
              bytes: 0,
              durationMs: Date.now() - startedAt,
            });
          }

          const chunks = [];
          let totalBytes = 0;

          res.on("data", (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
              res.destroy();
              req.destroy();
              done(
                reject,
                new AuditError(
                  "RESPONSE_TOO_LARGE",
                  `Response exceeded the ${Math.round(maxBytes / (1024 * 1024))} MB size limit`,
                  { retryable: false }
                )
              );
              return;
            }
            chunks.push(chunk);
          });

          res.on("end", () => {
            const buffer = Buffer.concat(chunks);
            done(resolve, {
              status,
              headers,
              location,
              body: buffer.toString("utf8"),
              bytes: buffer.length,
              durationMs: Date.now() - startedAt,
            });
          });

          res.on("error", (err) => {
            done(
              reject,
              new AuditError("NETWORK_ERROR", err?.message || "Connection interrupted", {
                retryable: true,
              })
            );
          });
        }
      );

      req.on("timeout", () => {
        req.destroy();
        done(
          reject,
          new AuditError("TIMEOUT", `Request timed out after ${timeoutMs} ms`, {
            retryable: true,
          })
        );
      });

      req.on("error", (err) => {
        done(reject, classifyUrlValidatorError(err));
      });

      req.end();
    });
  }

  async function safeFetch(inputUrl, { method = "GET" } = {}) {
    let currentUrl = inputUrl;
    let totalDurationMs = 0;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      let resolved;
      try {
        resolved = await urlValidator.resolveAndCheckUrl(currentUrl);
      } catch (err) {
        throw classifyUrlValidatorError(err);
      }

      const res = await fetchHop(resolved, { method });
      totalDurationMs += res.durationMs;

      if ([301, 302, 303, 307, 308].includes(res.status) && res.location) {
        if (hop === maxRedirects) {
          throw new AuditError(
            "TOO_MANY_REDIRECTS",
            `Exceeded maximum of ${maxRedirects} redirects`,
            { retryable: false }
          );
        }
        try {
          currentUrl = new URL(res.location, resolved.canonicalUrl).toString();
        } catch {
          throw new AuditError("INVALID_REDIRECT", "Site returned an invalid redirect URL", {
            retryable: false,
          });
        }
        continue;
      }

      return {
        url: resolved.canonicalUrl,
        status: res.status,
        headers: res.headers,
        body: res.body,
        bytes: res.bytes,
        durationMs: totalDurationMs,
        contentType: String(res.headers["content-type"] || "").toLowerCase(),
      };
    }

    throw new AuditError("TOO_MANY_REDIRECTS", `Exceeded maximum of ${maxRedirects} redirects`, {
      retryable: false,
    });
  }

  return { safeFetch };
}
