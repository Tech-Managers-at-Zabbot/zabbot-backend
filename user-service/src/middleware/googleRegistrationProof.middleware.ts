import { randomBytes, createHash } from "crypto";
import { Request, Response, NextFunction } from "express";
import config from "../../../config/config";

// In-memory proof store matches the current single user-service process. Restart or replica mismatch fails closed.
const TTL = 10 * 60 * 1000;
const MAX_PENDING = 5000;
const COOKIE = "__Host-zabbot-google-registration";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/" };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const isNonce = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export class GoogleRegistrationProofStore {
  private pending = new Map<string, { browser: string; timezone: string; expires: number }>();

  issue(timezone: string, now = Date.now()) {
    for (const [key, value] of this.pending) {
      if (value.expires <= now) this.pending.delete(key);
    }
    if (this.pending.size >= MAX_PENDING) return null;
    const state = randomBytes(32).toString("hex");
    const browser = randomBytes(32).toString("hex");
    this.pending.set(digest(state), { browser: digest(browser), timezone, expires: now + TTL });
    return { state, browser };
  }

  consume(state: unknown, browser: unknown, now = Date.now()): string | null {
    if (!isNonce(state) || !isNonce(browser)) return null;
    const key = digest(state);
    const proof = this.pending.get(key);
    if (!proof) return null;
    if (proof.expires <= now) { this.pending.delete(key); return null; }
    if (proof.browser !== digest(browser)) return null;
    this.pending.delete(key);
    return proof.timezone;
  }
}

const proofs = new GoogleRegistrationProofStore();
export const googleRegistrationProtectionEnabled = () =>
  process.env.ZABBOT_GOOGLE_REGISTRATION_PROTECTION_ENABLED === "true";

export function rejectGoogleRegistration(response: Response) {
  response.setHeader("Cache-Control", "no-store");
  const target = new URL("/signup", String(config.FRONTEND_URL));
  target.searchParams.set("error", "google_security_verification_failed");
  return response.redirect(303, target.toString());
}

export function issueGoogleRegistrationProof(request: Request, response: Response) {
  const input = request.body?.timezone;
  let timezone = "UTC";
  if (typeof input === "string" && input.length <= 100) {
    try { timezone = new Intl.DateTimeFormat("en", { timeZone: input }).resolvedOptions().timeZone; }
    catch { /* invalid timezone uses UTC */ }
  }
  const proof = proofs.issue(timezone);
  if (!proof) return null;
  response.setHeader("Cache-Control", "no-store");
  response.cookie(COOKIE, proof.browser, { ...cookieOptions, maxAge: TTL });
  return proof.state;
}

export function consumeGoogleRegistrationProof(request: Request, response: Response, next: NextFunction) {
  if (!googleRegistrationProtectionEnabled()) return next();
  const timezone = proofs.consume(request.query.state, request.cookies?.[COOKIE]);
  if (timezone === null) { rejectGoogleRegistration(response); return; }
  response.clearCookie(COOKIE, cookieOptions);
  response.setHeader("Cache-Control", "no-store");
  response.locals.googleRegistrationTimezone = timezone;
  next();
}
