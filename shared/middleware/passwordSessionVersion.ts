/**
 * Version sessions by the existing password-reset timestamp, with millisecond
 * precision. Legacy JWTs have only second-resolution iat; fail closed for
 * legacy JWTs issued in the same second as a reset.
 */
export function passwordSessionVersion(value: Date | string | null | undefined): number {
  if (value == null) return 0;
  const version = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isSafeInteger(version) || version <= 0) throw new Error("Invalid password session version");
  return version;
}

export function isCurrentPasswordSession(
  claims: { purpose?: unknown; passwordVersion?: unknown; iat?: unknown },
  lastPasswordChangeAt: Date | string | null | undefined,
): boolean {
  if (claims.purpose !== undefined) return false;
  const version = passwordSessionVersion(lastPasswordChangeAt);
  if (claims.passwordVersion !== undefined) return claims.passwordVersion === version;
  // No reset: retain compatibility with existing sessions.
  if (version === 0) return true;
  return typeof claims.iat === "number" && Number.isSafeInteger(claims.iat) &&
    claims.iat > Math.floor(version / 1000);
}
