import { AppError } from "./errorHandler.js";

function hasUnsafeKey(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object") {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeKey(item, seen));
  }

  for (const key of Object.keys(value)) {
    if (key.startsWith("$") || key.includes(".")) {
      return true;
    }
    if (hasUnsafeKey(value[key], seen)) {
      return true;
    }
  }

  return false;
}

export function sanitizeMongo(req, _res, next) {
  if (hasUnsafeKey(req.body) || hasUnsafeKey(req.query) || hasUnsafeKey(req.params)) {
    return next(
      new AppError(400, "INVALID_INPUT", "Request contains disallowed characters in field names")
    );
  }
  return next();
}
