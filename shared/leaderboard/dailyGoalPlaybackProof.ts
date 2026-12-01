import { createHmac, timingSafeEqual } from "node:crypto";

/** A server-issued, time-limited, goal-specific playback-start receipt.
 * Browser media completion is reported on 'ended'; this challenge ensures
 * a genuine server-issued start precedes it, but cannot prove audibility.
 */
export function issueDailyGoalPlaybackTicket(
  userId: string, goalId: string, now = Date.now(),
): string {
  const secret = process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
  if (!secret || secret.length < 32) throw new Error("Playback attestation secret unavailable");
  const signed = userId + ":" + goalId + ":" + now + ":daily-word-playback";
  const mac = createHmac("sha256", secret).update(signed).digest("hex");
  return now + "." + mac;
}

export function verifyDailyGoalPlaybackTicket(
  userId: string, goalId: string, ticket: unknown, now = Date.now(),
): boolean {
  const secret = process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
  if (!secret || secret.length < 32 || typeof ticket !== "string") return false;
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(ticket);
  if (!match) return false;
  const issued = Number(match[1]);
  if (!Number.isSafeInteger(issued) || issued > now ||
      now - issued < 1000 || now - issued > 15 * 60_000) return false;
  const expected = createHmac("sha256", secret)
    .update(userId + ":" + goalId + ":" + issued + ":daily-word-playback")
    .digest();
  return timingSafeEqual(expected, Buffer.from(match[2], "hex"));
}
