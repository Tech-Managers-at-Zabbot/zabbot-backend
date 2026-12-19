import { Request, Response, NextFunction } from "express";

export async function verifySignupTurnstile(request: Request, response: Response, next: NextFunction): Promise<void> {
  return verifyRegistrationTurnstile(request, response, next, process.env.ZABBOT_TURNSTILE_ENABLED === "true");
}

export async function verifyLoginTurnstile(request: Request, response: Response, next: NextFunction): Promise<void> {
  return verifyRegistrationTurnstile(request, response, next, process.env.ZABBOT_LOGIN_TURNSTILE_ENABLED === "true", "login");
}

export async function verifyPasswordResetTurnstile(request: Request, response: Response, next: NextFunction): Promise<void> {
  return verifyRegistrationTurnstile(request, response, next, process.env.ZABBOT_PASSWORD_RESET_TURNSTILE_ENABLED === "true", "password-reset");
}

export async function verifyRegistrationTurnstile(request: Request, response: Response, next: NextFunction, enabled: boolean, action: "signup" | "login" | "password-reset" = "signup"): Promise<void> {
  const token = request.body?.turnstileToken;
  // Never forward the challenge credential to validation, persistence or logs.
  if (request.body && typeof request.body === "object") delete request.body.turnstileToken;
  if (!enabled) return next();
  response.setHeader("Cache-Control", "no-store");
  const reject = () => { response.status(400).json({ message: "Please complete the security verification again." }); };
  const unavailable = () => { response.status(503).json({ message: "Security verification is temporarily unavailable. Please try again." }); };
  const secret = process.env.TURNSTILE_SECRET_KEY;
  const hosts = (process.env.TURNSTILE_ALLOWED_HOSTNAMES || "").split(",").map(h => h.trim().toLowerCase()).filter(Boolean);
  if (!secret || !hosts.length) return unavailable();
  if (typeof token !== "string" || !token.trim() || token.length > 2048) return reject();
  try {
    const result = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST", redirect: "error",
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    if (!result.ok) return unavailable();
    const data = await result.json() as { success?: boolean; hostname?: string; action?: string; "error-codes"?: string[] };
    if (data["error-codes"]?.some(code => ["internal-error", "invalid-input-secret", "missing-input-secret"].includes(code))) return unavailable();
    if (data.success !== true || typeof data.hostname !== "string" || !hosts.includes(data.hostname.toLowerCase()) || data.action !== action) return reject();
  } catch {
    return unavailable();
  }
  next();
}
