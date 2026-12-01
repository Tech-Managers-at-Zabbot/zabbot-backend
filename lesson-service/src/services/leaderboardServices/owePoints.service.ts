import { createHmac, timingSafeEqual } from "node:crypto";
import { QueryTypes } from "sequelize";
import { users_service_db } from "../../../../config/databases";
import Users from "../../../../shared/entities/user-service-entities/users/users.entities";
import { localDay } from "../../../../shared/achievements/streakProgress";
import { recordVerifiedPointsAward } from "../../../../shared/leaderboard/pointsLedger.service";

/** The signature covers the caller's access token and a unique TTS completion. */
export function verifyOweServerAttestation(
  bearerToken: string,
  eventId: string,
  timeMillis: number,
  suppliedSignature: string,
  now = Date.now(),
): boolean {
  const secret = process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
  if (!secret || secret.length < 32 || typeof bearerToken !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(eventId) ||
      !Number.isSafeInteger(timeMillis) ||
      Math.abs(now - timeMillis) > 90_000 ||
      !/^[a-f0-9]{64}$/i.test(suppliedSignature)) return false;
  const expected = createHmac("sha256", secret)
    .update(bearerToken + "\n" + eventId + "\n" + timeMillis)
    .digest();
  return timingSafeEqual(expected, Buffer.from(suppliedSignature, "hex"));
}

/**
 * Invoked ONLY by the private, authenticated server-to-server callback after
 * successful TTS generation. Never award a client-supplied click count.
 */
export async function recordAttestedOweSpeech(
  userId: string, eventId: string, generationTimestamp: number,
): Promise<{ counted: boolean; completedToday: number; awarded: boolean }> {
  return users_service_db.transaction(async transaction => {
    const user = await Users.findByPk(userId, {
      transaction, lock: transaction.LOCK.UPDATE,
    });
    if (!user) throw new Error("Unknown learner");
    const zone = user.timeZone || "UTC";
    const day = localDay(new Date(generationTimestamp), zone);
    // Reject a previous day's generated events after local midnight.
    if (day !== localDay(new Date(), zone)) {
      return { counted: false, completedToday: 0, awarded: false };
    }
    const inserted = await users_service_db.query<{ id: string }>(
      `INSERT INTO public.points_owe_speech_events
         (id, "userId", "eventLocalDate", "generatedAt")
       VALUES (:eventId, :userId, CAST(:day AS date), :generatedAt)
       ON CONFLICT DO NOTHING RETURNING id`,
      {
        replacements: { eventId, userId, day, generatedAt: new Date(generationTimestamp) },
        transaction, type: QueryTypes.SELECT,
      },
    );
    const counts = await users_service_db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM public.points_owe_speech_events
         WHERE "userId" = :userId AND "eventLocalDate" = CAST(:day AS date)`,
      { replacements: { userId, day }, transaction, type: QueryTypes.SELECT },
    );
    const completedToday = Number(counts[0]?.count ?? 0);
    let awarded = false;
    if (inserted.length > 0 && completedToday >= 3) {
      const decision = await recordVerifiedPointsAward(userId, {
        activity: "owe",
        completedSpeakClicks: completedToday,
        referenceId: eventId,
      }, transaction);
      awarded = decision.awarded;
    }
    return { counted: inserted.length > 0, completedToday, awarded };
  });
}
