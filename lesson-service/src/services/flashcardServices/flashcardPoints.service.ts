import { QueryTypes } from "sequelize";
import { randomUUID } from "crypto";
import { users_service_db } from "../../../../config/databases";
import { recordVerifiedPointsAward } from "../../../../shared/leaderboard/pointsLedger.service";
import { logVerifiedLearningActivity } from "../../../../shared/achievements/verifiedActivity";
import { issueFlashcardStudyTicket, verifyFlashcardStudyTicket } from "../../../../shared/leaderboard/flashcardStudyProof";

export async function startFlashcardStudy(
  userId: string, sessionId: string, flashcardId: string,
): Promise<{ ticket: string }> {
  if (![sessionId, flashcardId].every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))
    throw new Error("Invalid session or flashcard");
  const session = await users_service_db.query<{ id: string }>(
    `SELECT id FROM public.points_flashcard_sessions
     WHERE id = :sessionId AND "userId" = :userId
       AND "startedAt" > NOW() - INTERVAL '60 minutes'`,
    { replacements: { sessionId, userId }, type: QueryTypes.SELECT },
  );
  if (!session.length) throw new Error("Expired or foreign session");
  const card = await users_service_db.query<{ id: string }>(
    `SELECT id FROM public.flashcards WHERE id = :flashcardId`,
    { replacements: { flashcardId }, type: QueryTypes.SELECT },
  );
  if (!card.length) throw new Error("Unknown flashcard");
  return { ticket: issueFlashcardStudyTicket(userId, sessionId, flashcardId) };
}

/**
 * Genuine study evidence is based on server-observed, distinct flashcard
 * reveals in one owned session. Not on a client-provided completion flag/count.
 * Requests are idempotent; a unique index handles duplicate card IDs.
 */
export async function startPointsFlashcardSession(userId: string) {
  const rows = await users_service_db.query<{ id: string }>(
    `INSERT INTO public.points_flashcard_sessions (id, "userId")
       VALUES (:id, :userId) RETURNING id`,
    { replacements: { id: randomUUID(), userId }, type: QueryTypes.SELECT },
  );
  return { sessionId: rows[0].id };
}

export async function recordFlashcardReveal(
  userId: string, sessionId: string, flashcardId: string, studyTicket: unknown,
) {
  if (![sessionId, flashcardId].every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))
    throw new Error("Invalid session or flashcard ID");
  if (!verifyFlashcardStudyTicket(userId, sessionId, flashcardId, studyTicket))
    throw new Error("Flashcard study completion is unverified or too early");
  const result = await users_service_db.transaction(async t => {
    // Serialize simultaneous submissions and do not accept old or foreign sessions.
    const owned = await users_service_db.query<{ id: string; startedAt: Date }>(
      `SELECT id, "startedAt" FROM public.points_flashcard_sessions
       WHERE id = :sessionId AND "userId" = :userId
         AND "startedAt" > NOW() - INTERVAL '60 minutes'
       FOR UPDATE`,
      { replacements: { sessionId, userId }, type: QueryTypes.SELECT, transaction: t },
    );
    if (!owned.length) throw new Error("Session expired or not owned");
    const exists = await users_service_db.query<{ id: string }>(
      `SELECT id FROM public.flashcards WHERE id = :flashcardId LIMIT 1`,
      { replacements: { flashcardId }, type: QueryTypes.SELECT, transaction: t },
    );
    if (!exists.length) throw new Error("Unknown flashcard");

    const previous = await users_service_db.query<{ flashcardId: string; revealedAt: Date }>(
      `SELECT "flashcardId", "revealedAt"
         FROM public.points_flashcard_reveals
        WHERE "sessionId" = :sessionId ORDER BY "revealedAt" DESC`,
      { replacements: { sessionId }, transaction: t, type: QueryTypes.SELECT },
    );
    // One card at a time; a request burst is not proof of deliberate study.
    const last = previous[0]?.revealedAt;
    if (last && Date.now() - new Date(last).getTime() < 1000) {
      return { distinctCards: previous.length, awarded: false, newCard: false, retryAfterMs: 1000 - (Date.now() - new Date(last).getTime()) };
    }
    if (previous.some(row => row.flashcardId === flashcardId)) {
      return { distinctCards: previous.length, awarded: false, newCard: false, retryAfterMs: 0 };
    }
    await users_service_db.query(
      `INSERT INTO public.points_flashcard_reveals ("sessionId", "flashcardId")
         VALUES (:sessionId, :flashcardId) ON CONFLICT DO NOTHING`,
      { replacements: { sessionId, flashcardId }, transaction: t },
    );
    const distinctCards = previous.length + 1;
    let awarded = false;
    if (distinctCards >= 5) {
      const credit = await recordVerifiedPointsAward(userId, {
        activity: "flashcards", distinctCardsCompletedInSession: distinctCards,
        referenceId: sessionId,
      }, t);
      awarded = credit.awarded;
      await users_service_db.query(
        `UPDATE public.points_flashcard_sessions SET "finishedAt" = COALESCE("finishedAt", NOW()),
           "awardedAt" = CASE WHEN :awarded THEN NOW() ELSE "awardedAt" END
         WHERE id = :sessionId AND "userId" = :userId`,
        { replacements: { userId, sessionId, awarded }, transaction: t },
      );
    }
    return { distinctCards, awarded, newCard: true, retryAfterMs: 0 };
  });
  // Once five distinct cards are studied, this is a valid learning activity
  // for achievements even when the daily points category is already capped.
  if (result.newCard && result.distinctCards >= 5) {
    await logVerifiedLearningActivity(userId).catch(error =>
      console.error("Unable to credit completed flashcard streak", error));
  }
  return { distinctCards: result.distinctCards, awarded: result.awarded, accepted: result.newCard, retryAfterMs: result.retryAfterMs };
}
