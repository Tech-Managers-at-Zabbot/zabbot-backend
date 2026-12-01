import { QueryTypes, type Transaction } from "sequelize";
import { users_service_db } from "../../config/databases";
import Users from "../entities/user-service-entities/users/users.entities";
import { localDay } from "../achievements/streakProgress";
import { decidePointsAward, type VerifiedPointsEvidence } from "./pointsAwardPolicy";

/**
 * Not exposed through HTTP. Call ONLY from the server after verifying a
 * real, persistent completion/attempt. Flag off until audited integrations and
 * the additive ledger migration have passed STAGING validation.
 */
export async function recordVerifiedPointsAward(
  userId: string,
  serverVerifiedEvidence: VerifiedPointsEvidence,
  suppliedTransaction?: Transaction,
  observed?: { awardedAt: Date; learnerTimeZone: string },
): Promise<{ awarded: boolean; points: number }> {
  if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
    return { awarded: false, points: 0 };
  }
  const execute = async (transaction: Transaction) => {
    const user = await Users.findByPk(userId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!user) throw new Error("Learner does not exist");
    // Durable server-scored events can be replayed after a transient ledger
    // outage without moving their points into a different learner-local day.
    const now = observed?.awardedAt ?? new Date();
    const timeZone = observed?.learnerTimeZone || user.timeZone || "UTC";
    const decision = decidePointsAward(serverVerifiedEvidence, now, timeZone);
    if (!decision) return { awarded: false, points: 0 };

    // Database constraints arbitrate duplicates even during concurrent requests.
    const inserted = await users_service_db.query<{ id: string }>(
      `INSERT INTO public.points_history
         ("userId", "activityType", points, "activityReference",
          "awardLocalDate", "learnerTimeZone", "ruleVersion", "awardedAt")
       VALUES (:userId, :activity, :points, :reference, :localDate,
               :zone, :ruleVersion, :awardedAt)
       ON CONFLICT DO NOTHING RETURNING id`,
      {
        replacements: {
          userId,
          activity: decision.activity,
          points: decision.points,
          reference: decision.activityReference,
          localDate: decision.awardLocalDate,
          zone: timeZone,
          ruleVersion: decision.ruleVersion,
          awardedAt: now,
        },
        transaction,
        type: QueryTypes.SELECT,
      },
    );
    if (!inserted.length) return { awarded: false, points: 0 };

    // New scores and the audit event commit together. Serialize on the users
    // row to avoid lost increments and duplicate lazy leaderboard initialization.
    // Local date and Monday start are stored as calendar keys, encoded at UTC
    // midnight for compatibility with the existing DATE columns.
    const local = localDay(now, timeZone);
    const dateAtUtc = new Date(local + "T00:00:00.000Z");
    const weekday = dateAtUtc.getUTCDay();
    const monday = new Date(dateAtUtc);
    monday.setUTCDate(monday.getUTCDate() - ((weekday + 6) % 7));
    const weekKey = monday.toISOString().slice(0, 10);
    const updated = await users_service_db.query<{ id: string }>(
      `INSERT INTO public.user_leaderboard
         (id, "userId", username, avatar, "dailyScore", "weeklyScore",
          "allTimeScore", "quizzesCompleted", "quizzesCorrect",
          "dailyWordsListened", "lastUpdated", "lastUpdatedDate",
          "lastUpdatedWeek", "dayStartDate", "weekStartDate",
          "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), :userId, :name, :avatar,
               :points, :points, :points, 0, 0, 0,
               :now, CAST(:day AS date), CAST(:week AS date),
               CAST(:day AS date), CAST(:week AS date), :now, :now)
       ON CONFLICT ("userId") DO UPDATE SET
         "dailyScore" = CASE WHEN user_leaderboard."lastUpdatedDate"::date = CAST(:day AS date)
           THEN user_leaderboard."dailyScore" + :points
            WHEN user_leaderboard."lastUpdatedDate"::date > CAST(:day AS date)
            THEN user_leaderboard."dailyScore" ELSE :points END,
         "weeklyScore" = CASE WHEN user_leaderboard."lastUpdatedWeek"::date = CAST(:week AS date)
           THEN user_leaderboard."weeklyScore" + :points
            WHEN user_leaderboard."lastUpdatedWeek"::date > CAST(:week AS date)
            THEN user_leaderboard."weeklyScore" ELSE :points END,
         "allTimeScore" = user_leaderboard."allTimeScore" + :points,
         "lastUpdatedDate" = GREATEST(user_leaderboard."lastUpdatedDate"::date, CAST(:day AS date)),
         "lastUpdatedWeek" = GREATEST(user_leaderboard."lastUpdatedWeek"::date, CAST(:week AS date)),
         "dayStartDate" = GREATEST(user_leaderboard."dayStartDate"::date, CAST(:day AS date)),
         "weekStartDate" = GREATEST(user_leaderboard."weekStartDate"::date, CAST(:week AS date)),
         "lastUpdated" = GREATEST(user_leaderboard."lastUpdated", :now),
         "updatedAt" = NOW()
       RETURNING id`,
      {
        replacements: {
          userId, name: [user.firstName, user.lastName].filter(Boolean).join(" "),
          avatar: user.profilePicture || null,
          points: decision.points, now, day: local, week: weekKey,
        },
        transaction,
        type: QueryTypes.SELECT,
      },
    );
    if (!updated.length) throw new Error("Unable to update the learner's leaderboard");
    return { awarded: true, points: decision.points };
  };
  return suppliedTransaction ? execute(suppliedTransaction) : users_service_db.transaction(execute);
}

/** Read-only, authenticated caller must use its JWT userId. */
export async function getMyPoints(userId: string, limit = 20, offset = 0) {
  const user = await Users.findByPk(userId, { attributes: ["id", "timeZone"] });
  if (!user) throw new Error("Learner does not exist");
  const zone = user.timeZone || "UTC";
  const now = new Date();
  const today = localDay(now, zone);
  const current = new Date(today + "T00:00:00.000Z");
  const monday = new Date(current);
  monday.setUTCDate(monday.getUTCDate() - ((current.getUTCDay() + 6) % 7));
  const mondayKey = monday.toISOString().slice(0, 10);

  // Keep the existing All-Time score; do not reconstruct or silently reset it.
  const previous = await users_service_db.query<{
    allTimeScore: number; dailyScore: number; weeklyScore: number;
    lastUpdatedDate: string | Date; lastUpdatedWeek: string | Date;
  }>(
    `SELECT "allTimeScore", "dailyScore", "weeklyScore",
            "lastUpdatedDate", "lastUpdatedWeek"
       FROM public.user_leaderboard WHERE "userId" = :userId`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  const stored = previous[0];
  const storedDay = stored?.lastUpdatedDate
    ? new Date(stored.lastUpdatedDate).toISOString().slice(0, 10) : null;
  const storedWeek = stored?.lastUpdatedWeek
    ? new Date(stored.lastUpdatedWeek).toISOString().slice(0, 10) : null;
  // Use the SAME carried-forward, date-qualified balances as the
  // Today/Week leaderboard, including historical points earned this period.
  // Points History remains the six-category explanation for new awards only.
  const todayTotal = storedDay === today ? Number(stored.dailyScore || 0) : 0;
  const weekTotal = storedWeek === mondayKey ? Number(stored.weeklyScore || 0) : 0;
  const records = await users_service_db.query<{
    activityType: string; points: number; activityReference: string;
    awardedAt: Date; awardLocalDate: string | null;
  }>(
    `SELECT "activityType", points, "activityReference",
            "awardedAt", "awardLocalDate"
       FROM public.points_history
      WHERE "userId" = :userId
      ORDER BY "awardedAt" DESC, id DESC
      LIMIT :limit OFFSET :offset`,
    { replacements: {
        userId,
        limit: Math.max(1, Math.min(100, Math.floor(limit) || 20)),
        offset: Math.max(0, Math.min(100000, Math.floor(offset) || 0)),
      }, type: QueryTypes.SELECT },
  );
  const aggregate = await users_service_db.query<{
    activityType: string; points: string;
  }>(
    `SELECT "activityType", SUM(points)::text AS points
       FROM public.points_history
      WHERE "userId" = :userId
      GROUP BY "activityType"`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  const periods = await users_service_db.query<{
    today: string; week: string; itemizedAllTime: string;
  }>(
    `SELECT
       COALESCE(SUM(points) FILTER (WHERE "awardLocalDate" = CAST(:today AS date)
         OR ("activityType" = 'quiz' AND ("awardedAt" AT TIME ZONE "learnerTimeZone")::date = CAST(:today AS date))), 0)::text AS today,
       COALESCE(SUM(points) FILTER (WHERE "awardLocalDate" BETWEEN CAST(:week AS date) AND CAST(:today AS date)
         OR ("activityType" = 'quiz' AND ("awardedAt" AT TIME ZONE "learnerTimeZone")::date BETWEEN CAST(:week AS date) AND CAST(:today AS date))), 0)::text AS week,
       COALESCE(SUM(points), 0)::text AS "itemizedAllTime"
     FROM public.points_history WHERE "userId" = :userId`,
    { replacements: { userId, today, week: mondayKey }, type: QueryTypes.SELECT },
  );
  const countRows = await users_service_db.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM public.points_history
      WHERE "userId" = :userId`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  const totalHistory = Number(countRows[0]?.total || 0);
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit) || 20));
  const safeOffset = Math.max(0, Math.min(100000, Math.floor(offset) || 0));
  const nextOffset = safeOffset + records.length < totalHistory
    ? safeOffset + records.length : null;
  const allTime = Number(previous[0]?.allTimeScore || 0);
  const itemizedAllTime = Number(periods[0]?.itemizedAllTime || 0);
  return {
    learnerTimeZone: zone,
    totalHistory,
    nextOffset,
    today: todayTotal,
    week: weekTotal,
    allTime,
    breakdown: aggregate.map(row => ({ activity: row.activityType, points: Number(row.points) })),
    history: records,
    hasUnitemizedHistoricalPoints: allTime > itemizedAllTime,
    historicalPointsNote: allTime > itemizedAllTime
      ? "Your All-Time total also includes points earned before detailed activity tracking began."
      : null,
  };
}
