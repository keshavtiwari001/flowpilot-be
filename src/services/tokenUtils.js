import crypto from "node:crypto";
import jwt from "jsonwebtoken";

export const ACCESS_COOKIE = "fp_access";
export const REFRESH_COOKIE = "fp_refresh";

export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESET_TTL_MS = 30 * 60 * 1000;

export function generateRandomToken() {
  return crypto.randomBytes(32).toString("base64url");
}

export function generateFamilyId() {
  return crypto.randomUUID();
}

export function hashToken(rawToken) {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function signAccessToken(user, secret) {
  return jwt.sign(
    { sub: String(user._id), role: user.role },
    secret,
    { expiresIn: ACCESS_TTL_SECONDS }
  );
}

export function verifyAccessToken(token, secret) {
  return jwt.verify(token, secret);
}

export function setAuthCookies(res, { accessToken, refreshToken }, config) {
  const base = {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "lax",
  };

  res.cookie(ACCESS_COOKIE, accessToken, {
    ...base,
    path: "/",
    maxAge: ACCESS_TTL_SECONDS * 1000,
  });

  res.cookie(REFRESH_COOKIE, refreshToken, {
    ...base,
    path: "/api/auth",
    maxAge: REFRESH_TTL_MS,
  });
}

export function clearAuthCookies(res, config) {
  const base = {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "lax",
  };

  res.clearCookie(ACCESS_COOKIE, { ...base, path: "/" });
  res.clearCookie(REFRESH_COOKIE, { ...base, path: "/api/auth" });
}
