import jwt from "jsonwebtoken";
import { createHash, randomUUID } from "crypto";

export const PASSWORD_RESET_MESSAGE =
  "If an eligible account exists for this email address, a password reset link will be sent.";
export const INVALID_RESET_LINK =
  "This password reset link is invalid, expired, or no longer valid. Please request a new link.";
export const PASSWORD_RESET_REUSE =
  "Your new password must be different from your current password.";
const TTL_SECONDS = 600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createPasswordResetToken(userId: string, secret: string): string {
  if (!secret || !UUID.test(userId)) throw new Error("Invalid reset token configuration");
  return jwt.sign({ userId, purpose: "password-reset", jti: randomUUID() }, secret,
    { algorithm: "HS256", expiresIn: TTL_SECONDS });
}

export function getPasswordResetUserId(token: string, secret: string): string | null {
  if (!secret || typeof token !== "string" || !token || token.length > 4096) return null;
  try {
    const claims = jwt.verify(token, secret, { algorithms: ["HS256"], maxAge: TTL_SECONDS });
    if (typeof claims === "string" || claims.purpose !== "password-reset" ||
        typeof claims.userId !== "string" || !UUID.test(claims.userId) ||
        typeof claims.jti !== "string" || !UUID.test(claims.jti) ||
        typeof claims.iat !== "number" || !Number.isSafeInteger(claims.iat) ||
        typeof claims.exp !== "number" || !Number.isSafeInteger(claims.exp) ||
        claims.iat > Math.floor(Date.now() / 1000) ||
        claims.exp <= claims.iat || claims.exp - claims.iat > TTL_SECONDS) return null;
    return claims.userId;
  } catch {
    return null;
  }
}

export function passwordResetDigest(token: string): string {
  return "reset:" + createHash("sha256").update(token).digest("hex");
}

/** Defer all account-dependent work, including the database lookup. */
export function schedulePasswordRecovery(work: () => Promise<void>): void {
  setImmediate(() => {
    void Promise.resolve().then(work).catch(() => {
      // No email, reset URL, token, downstream body, SQL or raw error.
      console.error("Password recovery background operation failed");
    });
  });
}
