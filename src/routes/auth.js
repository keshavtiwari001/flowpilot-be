import { Router } from "express";
import { z } from "zod";
import { createRateLimiter } from "../middleware/rateLimiter.js";
import {
  clearAuthCookies,
  REFRESH_COOKIE,
  setAuthCookies,
} from "../services/tokenUtils.js";

const registerSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address").max(254),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password is too long"),
});

const loginSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address").max(254),
  password: z.string().min(1, "Password is required").max(128),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address").max(254),
});

const resetPasswordSchema = z.object({
  token: z.string().min(10, "Reset token is required").max(256),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password is too long"),
});

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function createAuthRouter(authService, config) {
  const router = Router();

  const loginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: config.NODE_ENV === "test" ? 1000 : 20,
    message: "Too many login attempts. Please try again later.",
  });

  const resetLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: config.NODE_ENV === "test" ? 1000 : 10,
    message: "Too many password reset requests. Please try again later.",
  });

  router.post(
    "/register",
    loginLimiter,
    asyncRoute(async (req, res) => {
      const data = registerSchema.parse(req.body);
      const { user, tokens } = await authService.register(data);
      setAuthCookies(res, tokens, config);
      res.status(201).json({ user });
    })
  );

  router.post(
    "/login",
    loginLimiter,
    asyncRoute(async (req, res) => {
      const data = loginSchema.parse(req.body);
      console.log("dataa : ", data);
      const { user, tokens } = await authService.login(data);
      setAuthCookies(res, tokens, config);
      res.status(200).json({ user });
    })
  );

  router.post(
    "/refresh",
    asyncRoute(async (req, res) => {
      const rawRefreshToken = req.cookies?.[REFRESH_COOKIE];
      try {
        const { user, tokens } = await authService.refresh(rawRefreshToken);
        setAuthCookies(res, tokens, config);
        res.status(200).json({ user });
      } catch (err) {
        clearAuthCookies(res, config);
        throw err;
      }
    })
  );

  router.post(
    "/logout",
    asyncRoute(async (req, res) => {
      const rawRefreshToken = req.cookies?.[REFRESH_COOKIE];
      await authService.logout(rawRefreshToken);
      clearAuthCookies(res, config);
      res.status(200).json({ ok: true });
    })
  );

  router.post(
    "/forgot-password",
    resetLimiter,
    asyncRoute(async (req, res) => {
      const { email } = forgotPasswordSchema.parse(req.body);
      await authService.forgotPassword(email);
      res.status(200).json({
        message: "If an account with that email exists, a reset link has been sent.",
      });
    })
  );

  router.post(
    "/reset-password",
    resetLimiter,
    asyncRoute(async (req, res) => {
      const data = resetPasswordSchema.parse(req.body);
      await authService.resetPassword(data);
      clearAuthCookies(res, config);
      res.status(200).json({
        message: "Password updated successfully. Please log in.",
      });
    })
  );

  return router;
}
