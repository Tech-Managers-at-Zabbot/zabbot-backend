import { QueryTypes } from "sequelize";
import { randomUUID } from "node:crypto";
import { users_service_db } from "../../config/databases";
import Users from "../entities/user-service-entities/users/users.entities";
import { recordVerifiedPointsAward } from "./pointsLedger.service";

type PendingPara = {
  id: string; activityReference: string; scoredAt: Date; learnerTimeZone: string;
};

/** Only the trusted scorer may create a pending credit; never expose creation
 * to an HTTP request. The row survives a failed ledger transaction.
 */
export async function stageVerifiedParaCredit(
  userId: string, referenceId: string = randomUUID(),
): Promise<string> {
  const user = await Users.findByPk(userId, { attributes: ["id", "timeZone"] });
  if (!user) throw new Error("Learner not found");
  await users_service_db.query(
    `INSERT INTO public.points_para_pending
        (id, "userId", "activityReference", "scoredAt", "learnerTimeZone")
      VALUES (:id, :userId, :referenceId, NOW(), :timeZone)
      ON CONFLICT ("userId", "activityReference") DO NOTHING`,
    { replacements: { id: randomUUID(), userId, referenceId,
      timeZone: user.timeZone || "UTC" } },
  );
  return referenceId;
}

/** Idempotently reconciles one pending server-observed pronunciation attempt.
 * Failure retains the outbox row for a later authenticated retry.
 */
async function reconcileOne(userId: string, pending: PendingPara): Promise<boolean> {
  try {
    await recordVerifiedPointsAward(userId, {
      activity: "para",
      receivedValidScoringFeedback: true,
      referenceId: pending.activityReference,
    }, undefined, {
      awardedAt: new Date(pending.scoredAt),
      learnerTimeZone: pending.learnerTimeZone,
    });
    await users_service_db.query(
      `UPDATE public.points_para_pending
       SET "state" = 'processed', "processedAt" = NOW(),
           "lastAttemptAt" = NOW(), "attempts" = "attempts" + 1
       WHERE id = :id AND "userId" = :userId`,
      { replacements: { id: pending.id, userId } },
    );
    return true;
  } catch (error) {
    console.error("Pàrà credit reconciliation pending", { userId, id: pending.id, error });
    await users_service_db.query(
      `UPDATE public.points_para_pending
       SET "lastAttemptAt" = NOW(), "attempts" = "attempts" + 1
       WHERE id = :id AND "userId" = :userId`,
      { replacements: { id: pending.id, userId } },
    ).catch(() => undefined);
    return false;
  }
}

export async function creditScoredParaAttempt(
  userId: string, referenceId: string,
): Promise<"processed" | "pending"> {
  await stageVerifiedParaCredit(userId, referenceId);
  const rows = await users_service_db.query<PendingPara>(
    `SELECT id, "activityReference", "scoredAt", "learnerTimeZone"
       FROM public.points_para_pending
      WHERE "userId" = :userId AND "activityReference" = :referenceId
        AND "state" = 'pending' LIMIT 1`,
    { replacements: { userId, referenceId }, type: QueryTypes.SELECT },
  );
  if (!rows.length) return "processed";
  return await reconcileOne(userId, rows[0]) ? "processed" : "pending";
}

/** All queried rows must belong to authenticated user; no caller-controlled
 * evidence or reference ID can create a points credit.
 */
export async function reconcileParaCredits(userId: string, limit = 20) {
  const pending = await users_service_db.query<PendingPara>(
    `SELECT id, "activityReference", "scoredAt", "learnerTimeZone"
       FROM public.points_para_pending
      WHERE "userId" = :userId AND "state" = 'pending'
      ORDER BY "createdAt" ASC LIMIT :limit`,
    { replacements: { userId, limit: Math.max(1, Math.min(20, limit)) },
      type: QueryTypes.SELECT },
  );
  let processed = 0;
  for (const row of pending) if (await reconcileOne(userId, row)) processed++;
  const count = await users_service_db.query<{ pending: string }>(
    `SELECT COUNT(*)::text AS pending FROM public.points_para_pending
       WHERE "userId" = :userId AND "state" = 'pending'`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  return { processed, pending: Number(count[0]?.pending || 0) };
}
