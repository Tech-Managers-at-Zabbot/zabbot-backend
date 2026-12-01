import { createHmac, timingSafeEqual } from "node:crypto";

/** A learner- and session-bound server-issued study window. Browsers cannot
 * self-sign completion evidence. It cannot prove human attention, so the
 * client still explicitly records a studied card after both sides are seen.
 */
export function issueFlashcardStudyTicket(
  userId: string, sessionId: string, cardId: string, now = Date.now(),
): string {
  const secret = process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
  if (!secret || secret.length < 32) throw new Error("Points attestation secret is missing");
  const mac = createHmac("sha256", secret)
    .update([userId, sessionId, cardId, now, "flashcard-study"].join(":"))
    .digest("hex");
  return now + "." + mac;
}

export function verifyFlashcardStudyTicket(
  userId: string, sessionId: string, cardId: string, token: unknown,
  now = Date.now(),
): boolean {
  const secret = process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
  if (!secret || secret.length < 32 || typeof token !== "string") return false;
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(token);
  if (!match) return false;
  const issued = Number(match[1]);
  if (!Number.isSafeInteger(issued) || issued > now ||
      now - issued < 500 || now - issued > 30 * 60_000) return false;
  const correct = createHmac("sha256", secret)
    .update([userId, sessionId, cardId, issued, "flashcard-study"].join(":"))
    .digest();
  return timingSafeEqual(correct, Buffer.from(match[2], "hex"));
}
