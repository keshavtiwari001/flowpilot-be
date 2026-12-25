import rateLimit from "express-rate-limit";

export function createRateLimiter({ windowMs, max, code = "RATE_LIMITED", message }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code,
          message: message || "Too many requests. Please try again later.",
        },
      });
    },
  });
}
