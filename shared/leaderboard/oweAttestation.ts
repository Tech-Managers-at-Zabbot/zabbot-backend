import { createHmac, timingSafeEqual } from "node:crypto";

/** Pure policy: accept only fresh, signed server-to-server speech completions. */
export function verifyOweServerAttestation(
  bearerToken: string,
  eventId: string,
  timeMillis: number,
  suppliedSignature: string,
  now = Date.now(),
): boolean {
  const secret = process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
  if (!secret || secret.length < 32 || typeof bearerToken !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(eventId) ||
      !Number.isSafeInteger(timeMillis) ||
      Math.abs(now - timeMillis) > 90_000 ||
      typeof suppliedSignature !== "string" ||
      !/^[a-f0-9]{64}$/i.test(suppliedSignature)) return false;
  const expected = createHmac("sha256", secret)
    .update(bearerToken + "\n" + eventId + "\n" + timeMillis)
    .digest();
  return timingSafeEqual(expected, Buffer.from(suppliedSignature, "hex"));
}
