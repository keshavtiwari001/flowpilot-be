import argon2 from "argon2";
import { toPublicUser } from "../models/User.js";
import { userRepository } from "../repositories/userRepository.js";
import { refreshTokenRepository } from "../repositories/refreshTokenRepository.js";
import { resetTokenRepository } from "../repositories/resetTokenRepository.js";
import { AppError } from "../middleware/errorHandler.js";
import {
  generateFamilyId,
  generateRandomToken,
  hashToken,
  REFRESH_TTL_MS,
  RESET_TTL_MS,
  signAccessToken,
} from "./tokenUtils.js";

export function createAuthService(config, emailProvider) {
  async function issueSession(user, familyId = generateFamilyId()) {
    const accessToken = signAccessToken(user, config.JWT_SECRET);
    const refreshToken = generateRandomToken();

    await refreshTokenRepository.create({
      userId: user._id,
      tokenHash: hashToken(refreshToken),
      familyId,
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    });

    return { accessToken, refreshToken };
  }

  async function register({ email, password }) {
    const normalizedEmail = email.toLowerCase().trim();
    const existing = await userRepository.findByEmail(normalizedEmail);
    if (existing) {
      throw new AppError(409, "EMAIL_IN_USE", "An account with this email already exists");
    }

    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    let user;
    try {
      user = await userRepository.create({ email: normalizedEmail, passwordHash });
    } catch (err) {
      if (err?.code === 11000) {
        throw new AppError(409, "EMAIL_IN_USE", "An account with this email already exists");
      }
      throw err;
    }

    const tokens = await issueSession(user);
    return { user: toPublicUser(user), tokens };
  }

  async function login({ email, password }) {
    const normalizedEmail = email.toLowerCase().trim();
    const user = await userRepository.findByEmail(normalizedEmail);
    if (!user) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const passwordOk = await argon2.verify(user.passwordHash, password);
    if (!passwordOk) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    if (user.status !== "active") {
      throw new AppError(403, "ACCOUNT_DISABLED", "This account has been disabled");
    }

    const tokens = await issueSession(user);
    return { user: toPublicUser(user), tokens };
  }

  async function refresh(rawRefreshToken) {
    if (!rawRefreshToken) {
      throw new AppError(401, "UNAUTHENTICATED", "Refresh token is required");
    }

    const tokenHash = hashToken(rawRefreshToken);
    const stored = await refreshTokenRepository.findByHash(tokenHash);
    if (!stored) {
      throw new AppError(401, "INVALID_REFRESH_TOKEN", "Session is invalid or expired");
    }

    if (stored.revokedAt) {
      await refreshTokenRepository.revokeFamily(stored.familyId);
      throw new AppError(401, "TOKEN_REUSE", "Session revoked due to token reuse");
    }

    if (stored.expiresAt <= new Date()) {
      await refreshTokenRepository.revokeByIdIfActive(stored._id);
      throw new AppError(401, "INVALID_REFRESH_TOKEN", "Session has expired");
    }

    // Atomic revocation prevents concurrent requests from rotating the same token twice
    const revoked = await refreshTokenRepository.revokeByIdIfActive(stored._id);
    if (!revoked) {
      await refreshTokenRepository.revokeFamily(stored.familyId);
      throw new AppError(401, "TOKEN_REUSE", "Session revoked due to token reuse");
    }

    const user = await userRepository.findById(stored.userId);
    if (!user) {
      throw new AppError(401, "UNAUTHENTICATED", "Account not found");
    }

    if (user.status !== "active") {
      await refreshTokenRepository.revokeAllForUser(user._id);
      throw new AppError(403, "ACCOUNT_DISABLED", "This account has been disabled");
    }

    const tokens = await issueSession(user, stored.familyId);
    return { user: toPublicUser(user), tokens };
  }

  async function logout(rawRefreshToken) {
    if (!rawRefreshToken) {
      return;
    }
    await refreshTokenRepository.revokeByHash(hashToken(rawRefreshToken));
  }

  async function forgotPassword(email) {
    const normalizedEmail = email.toLowerCase().trim();
    const user = await userRepository.findByEmail(normalizedEmail);

    if (!user || user.status !== "active") {
      return;
    }

    await resetTokenRepository.invalidateUnusedForUser(user._id);

    const rawToken = generateRandomToken();
    await resetTokenRepository.create({
      userId: user._id,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() + RESET_TTL_MS),
    });

    const resetUrl = `${config.APP_URL.replace(/\/$/, "")}/reset-password?token=${encodeURIComponent(rawToken)}`;
    await emailProvider.sendPasswordResetEmail(user.email, resetUrl);
  }

  async function resetPassword({ token, password }) {
    const consumed = await resetTokenRepository.consumeIfValid(hashToken(token));
    if (!consumed) {
      throw new AppError(400, "INVALID_RESET_TOKEN", "Reset link is invalid or has expired");
    }

    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const user = await userRepository.updatePassword(consumed.userId, passwordHash);
    if (!user) {
      throw new AppError(400, "INVALID_RESET_TOKEN", "Reset link is invalid or has expired");
    }

    await refreshTokenRepository.revokeAllForUser(user._id);
    await resetTokenRepository.invalidateUnusedForUser(user._id);
  }

  return {
    register,
    login,
    refresh,
    logout,
    forgotPassword,
    resetPassword,
  };
}
