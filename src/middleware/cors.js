const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const ALLOWED_HEADERS = "Content-Type, Authorization, X-Razorpay-Signature";

export function createCorsMiddleware(allowedOrigins = []) {
  const allowed = new Set(
    allowedOrigins
      .filter(Boolean)
      .map((origin) => String(origin).replace(/\/$/, ""))
  );

  return function corsMiddleware(req, res, next) {
    const origin = req.get("origin");
    if (origin) {
      res.vary("Origin");
      if (allowed.has(origin)) {
        res.set("Access-Control-Allow-Origin", origin);
        res.set("Access-Control-Allow-Credentials", "true");
        res.set("Access-Control-Allow-Methods", ALLOWED_METHODS);
        res.set("Access-Control-Allow-Headers", ALLOWED_HEADERS);
      }
    }

    if (req.method === "OPTIONS") {
      return res.sendStatus(204);
    }

    return next();
  };
}
