import { userRepository } from "../repositories/userRepository.js";
import { ACCESS_COOKIE, verifyAccessToken } from "../services/tokenUtils.js";
import { AppError } from "./errorHandler.js";

export function createAuthMiddleware(config) {
  async function requireAuth(req, _res, next) {
    try {
      const token = req.cookies?.[ACCESS_COOKIE];
      if (!token) {
        return next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
      }

      let payload;
      try {
        payload = verifyAccessToken(token, config.JWT_SECRET);
      } catch (err) {
        const code = err?.name === "TokenExpiredError" ? "TOKEN_EXPIRED" : "UNAUTHENTICATED";
        return next(new AppError(401, code, "Authentication token is invalid or expired"));
      }

      const user = await userRepository.findById(payload.sub);
      if (!user) {
        return next(new AppError(401, "UNAUTHENTICATED", "Account not found"));
      }

      if (user.status !== "active") {
        return next(new AppError(403, "ACCOUNT_DISABLED", "This account has been disabled"));
      }

      req.user = user;
      return next();
    } catch (err) {
      return next(err);
    }
  }

  function requireRole(...roles) {
    return (req, _res, next) => {
      if (!req.user) {
        return next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
      }
      if (!roles.includes(req.user.role)) {
        return next(new AppError(403, "FORBIDDEN", "You do not have permission for this action"));
      }
      return next();
    };
  }

  return { requireAuth, requireRole };
}
