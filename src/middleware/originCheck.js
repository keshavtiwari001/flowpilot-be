import { AppError } from "./errorHandler.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function createOriginCheck(allowedOrigins, { exemptPrefixes = [] } = {}) {
  const allowed = new Set(allowedOrigins.filter(Boolean));

  return function originCheck(req, _res, next) {
    if (SAFE_METHODS.has(req.method)) {
      return next();
    }

    if (exemptPrefixes.some((prefix) => req.path.startsWith(prefix))) {
      return next();
    }

    const originHeader = req.get("origin");
    const refererHeader = req.get("referer");
    let requestOrigin = null;

    if (originHeader) {
      try {
        requestOrigin = new URL(originHeader).origin;
      } catch {
        return next(new AppError(403, "INVALID_ORIGIN", "Request origin is invalid"));
      }
    } else if (refererHeader) {
      try {
        requestOrigin = new URL(refererHeader).origin;
      } catch {
        return next(new AppError(403, "INVALID_ORIGIN", "Request referer is invalid"));
      }
    }

    if (requestOrigin && !allowed.has(requestOrigin)) {
      return next(new AppError(403, "INVALID_ORIGIN", "Request origin is not allowed"));
    }

    return next();
  };
}
