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
      timeMillis > now || now - timeMillis > 15 * 60_000 || now - timeMillis < 1000 ||
      typeof suppliedSignature !== "string" ||
      !/^[a-f0-9]{64}$/i.test(suppliedSignature)) return false;
  const expected = createHmac("sha256", secret)
    .update(bearerToken + "\n" + eventId + "\n" + timeMillis + "\nowe-playback")
    .digest();
  return timingSafeEqual(expected, Buffer.from(suppliedSignature, "hex"));
}
