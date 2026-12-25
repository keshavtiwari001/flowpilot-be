import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { AppError } from "../middleware/errorHandler.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_USER_AGENT = "FlowPilotBot/1.0 (+https://flowpilot.local/bot)";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);

function ipv4ToInt(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function inIpv4Cidr(ipInt, baseIp, prefixLen) {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

const BLOCKED_IPV4_CIDRS = [
  ["0.0.0.0", 8],       // unspecified / "this" network
  ["10.0.0.0", 8],      // RFC1918 private
  ["100.64.0.0", 10],   // CGNAT
  ["127.0.0.0", 8],     // loopback
  ["169.254.0.0", 16],  // link-local & cloud metadata
  ["172.16.0.0", 12],   // RFC1918 private
  ["192.0.0.0", 24],    // IETF protocol assignments
  ["192.0.2.0", 24],    // TEST-NET-1
  ["192.168.0.0", 16],  // RFC1918 private
  ["198.18.0.0", 15],   // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24],  // TEST-NET-3
  ["224.0.0.0", 4],     // multicast
  ["240.0.0.0", 4],     // reserved / broadcast
];

function expandIpv6(raw) {
  let ip = raw.toLowerCase();
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  // Convert dotted tail (e.g. ::ffff:127.0.0.1) to two 16-bit hex groups
  const lastColon = ip.lastIndexOf(":");
  if (ip.includes(".") && lastColon !== -1) {
    const tail = ip.slice(lastColon + 1);
    const tailInt = ipv4ToInt(tail);
    if (tailInt === null) return null;
    const high = ((tailInt >>> 16) & 0xffff).toString(16);
    const low = (tailInt & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${high}:${low}`;
  }

  const sides = ip.split("::");
  if (sides.length > 2) return null;

  const left = sides[0] ? sides[0].split(":").filter(Boolean) : [];
  const right = sides[1] ? sides[1].split(":").filter(Boolean) : [];
  const missing = 8 - left.length - right.length;
  if (sides.length === 1 && left.length !== 8) return null;
  if (sides.length === 2 && missing < 0) return null;

  const groups = sides.length === 2 ? [...left, ...Array(missing).fill("0"), ...right] : left;
  if (groups.length !== 8) return null;

  const nums = groups.map((g) => parseInt(g, 16));
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

export function isBlockedIp(rawIp) {
  const version = net.isIP(rawIp);
  if (version === 4) {
    const ipInt = ipv4ToInt(rawIp);
    if (ipInt === null) return true;
    return BLOCKED_IPV4_CIDRS.some(([base, len]) => inIpv4Cidr(ipInt, base, len));
  }

  if (version === 6) {
    const groups = expandIpv6(rawIp);
    if (!groups) return true;

    const allZero = groups.every((g) => g === 0);
    if (allZero) return true; // ::

    const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isLoopback) return true; // ::1

    const isIpv4Mapped =
      groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
    if (isIpv4Mapped) {
      const a = (groups[6] >>> 8) & 0xff;
      const b = groups[6] & 0xff;
      const c = (groups[7] >>> 8) & 0xff;
      const d = groups[7] & 0xff;
      return isBlockedIp(`${a}.${b}.${c}.${d}`);
    }

    const first = groups[0];
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (first === 0x2001 && groups[1] === 0x0db8) return true; // documentation

    return false;
  }

  return true;
}

export function parseAndValidateUrl(input) {
  if (typeof input !== "string" || !input.trim()) {
    throw new AppError(400, "INVALID_URL", "Please enter a valid website URL");
  }

  let parsed;
  try {
    parsed = new URL(input.trim());
  } catch {
    throw new AppError(
      400,
      "INVALID_URL",
      "Please enter a full URL starting with http:// or https://"
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError(400, "INVALID_URL", "Only http and https URLs are allowed");
  }

  if (parsed.username || parsed.password) {
    throw new AppError(
      400,
      "INVALID_URL",
      "URLs with embedded usernames or passwords are not allowed"
    );
  }

  if (parsed.port) {
    const allowedPort = parsed.protocol === "https:" ? "443" : "80";
    if (parsed.port !== allowedPort) {
      throw new AppError(
        400,
        "INVALID_URL",
        "Only standard ports 80 (http) and 443 (https) are allowed"
      );
    }
    parsed.port = "";
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new AppError(
      400,
      "BLOCKED_URL",
      "Private, loopback, and local addresses cannot be audited"
    );
  }

  parsed.hash = "";
  const canonicalUrl = parsed.toString();

  return { parsed, hostname, canonicalUrl };
}

export function createUrlValidator({
  lookup = (hostname) => dns.lookup(hostname, { all: true, verbatim: true }),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRedirects = DEFAULT_MAX_REDIRECTS,
  userAgent = DEFAULT_USER_AGENT,
} = {}) {
  async function resolveAndCheckUrl(input) {
    const info = parseAndValidateUrl(input);
    const bareHost = info.hostname.replace(/^\[|\]$/g, "");

    let addresses;
    if (net.isIP(bareHost)) {
      addresses = [{ address: bareHost, family: net.isIP(bareHost) }];
    } else {
      try {
        addresses = await lookup(bareHost);
      } catch {
        throw new AppError(
          400,
          "UNREACHABLE_URL",
          "Could not find that website domain. Please check the URL."
        );
      }
    }

    if (!addresses || addresses.length === 0) {
      throw new AppError(
        400,
        "UNREACHABLE_URL",
        "Could not resolve an IP address for that website."
      );
    }

    for (const entry of addresses) {
      if (isBlockedIp(entry.address)) {
        throw new AppError(
          400,
          "BLOCKED_URL",
          "Private, loopback, link-local, or metadata addresses cannot be audited"
        );
      }
    }

    return { ...info, addresses, pinnedAddress: addresses[0] };
  }

  function requestOnce(targetInfo, { method = "GET" } = {}) {
    const { parsed, hostname, pinnedAddress } = targetInfo;
    const isHttps = parsed.protocol === "https:";
    const transport = isHttps ? https : http;

    return new Promise((resolve, reject) => {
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
            Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
          },
          servername: isHttps ? hostname : undefined,
          // Pin connection to the validated IP to prevent DNS rebinding (TOCTOU)
          lookup: (_host, opts, cb) => {
            if (opts?.all) {
              return cb(null, [{ address: pinnedAddress.address, family: pinnedAddress.family }]);
            }
            return cb(null, pinnedAddress.address, pinnedAddress.family);
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          const location = res.headers.location || null;
          res.resume();
          resolve({ status, location, headers: res.headers });
        }
      );

      req.on("timeout", () => {
        req.destroy(new AppError(400, "UNREACHABLE_URL", "Website took too long to respond"));
      });

      req.on("error", (err) => {
        if (err instanceof AppError) return reject(err);
        return reject(
          new AppError(
            400,
            "UNREACHABLE_URL",
            "Website could not be reached. Please confirm it is live and public."
          )
        );
      });

      req.end();
    });
  }

  async function verifyLiveUrl(input) {
    let currentUrl = input;
    let initialInfo = null;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const resolved = await resolveAndCheckUrl(currentUrl);
      if (hop === 0) initialInfo = resolved;

      const response = await requestOnce(resolved, { method: "GET" });

      if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
        if (hop === maxRedirects) {
          throw new AppError(400, "UNREACHABLE_URL", "Website redirected too many times");
        }
        try {
          currentUrl = new URL(response.location, resolved.canonicalUrl).toString();
        } catch {
          throw new AppError(400, "UNREACHABLE_URL", "Website returned an invalid redirect URL");
        }
        continue;
      }

      if (response.status >= 400 && response.status !== 403 && response.status !== 429) {
        throw new AppError(
          400,
          "UNREACHABLE_URL",
          `Website returned HTTP ${response.status} and could not be verified`
        );
      }

      return {
        canonicalUrl: initialInfo.canonicalUrl,
        finalUrl: resolved.canonicalUrl,
        status: response.status,
      };
    }

    throw new AppError(400, "UNREACHABLE_URL", "Website redirected too many times");
  }

  return {
    resolveAndCheckUrl,
    verifyLiveUrl,
  };
}
