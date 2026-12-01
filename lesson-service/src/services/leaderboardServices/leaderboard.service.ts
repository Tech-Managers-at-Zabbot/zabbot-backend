import { logVerifiedLearningActivity } from "../../../../shared/achievements/verifiedActivity";
import { localDay } from "../../../../shared/achievements/streakProgress";
import {
  errorUtilities,
  responseUtilities,
} from "../../../../shared/utilities";
import { StatusCodes } from "../../../../shared/statusCodes/statusCodes.responses";
import { CourseResponses } from "../../responses/responses";
import { v4 } from "uuid";
import Users from "../../../../shared/entities/user-service-entities/users/users.entities";
import UserLeaderboard from "../../../../shared/entities/user-service-entities/leaderboard/leaderboard.entities";
import { Op, QueryTypes } from "sequelize";
import {
  PUBLIC_LEADERBOARD_ELIGIBILITY_SQL,
  leaderboardScoreColumn,
  leaderboardLimit,
} from "../../../../shared/leaderboard/subscriberEligibility";

interface UpdateLeaderboardParams {
  userId: string;
  scoreToAdd: number;
  quizCompleted?: boolean;
  quizCorrect?: boolean;
  dailyWordsListened?: number;
}

// -------------------------------
// Shared UTC boundary helper
// All services MUST use this so that lastUpdatedDate / lastUpdatedWeek
// are always written and compared against the same values.
// Week starts on Monday.
// -------------------------------
function getUTCBoundaries() {
  const now = new Date();

  const dayStart = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );

  const dayOfWeek = now.getUTCDay(); // 0=Sun, 1=Mon, … 6=Sat
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;

  const weekStart = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + mondayOffset,
      0,
      0,
      0,
      0,
    ),
  );

  return { now, dayStart, weekStart };
}

export const updateUserLeaderBoardScoresService =
  errorUtilities.withServiceErrorHandling(
    async (params: UpdateLeaderboardParams) => {
      const {
        userId,
        scoreToAdd,
        quizCompleted,
        quizCorrect,
        dailyWordsListened,
      } = params;

      // 1️⃣ Fetch user
      const user = await Users.findByPk(userId);
      if (!user) {
        throw errorUtilities.createError(
          "User not found",
          StatusCodes.NotFound,
        );
      }

      // 2️⃣ Sanitize input
      const safeScoreToAdd = Number(scoreToAdd) || 0;
      const safeDailyWords = Number(dailyWordsListened) || 0;
      const { now, dayStart, weekStart } = getUTCBoundaries();

      if (!UserLeaderboard.sequelize) {
        throw errorUtilities.createError(
          "Database connection not available",
          StatusCodes.InternalServerError,
        );
      }

      // 3️⃣ Transaction for atomic update
      await UserLeaderboard.sequelize.transaction(async (t) => {
        // Lock row for update to prevent race conditions
        // Google/legacy accounts can be missing the registration-created row.
        // Create it lazily on the first score update, without granting public
        // leaderboard eligibility before a qualifying subscription checkout.
        const [leaderboard] = await UserLeaderboard.findOrCreate({
          where: { userId },
          defaults: {
            id: v4(),
            userId,
            username: `${user.firstName} ${user.lastName}`,
            avatar: user.profilePicture,
            dailyScore: 0,
            weeklyScore: 0,
            allTimeScore: 0,
            quizzesCompleted: 0,
            quizzesCorrect: 0,
            dailyWordsListened: 0,
            lastUpdated: now,
            lastUpdatedDate: dayStart,
            lastUpdatedWeek: weekStart,
            dayStartDate: dayStart,
            weekStartDate: weekStart,
          },
          transaction: t,
        });

        // 4️⃣ Prepare reset if needed
        const resetData: Partial<typeof leaderboard> = {};

        const storedDayStart = leaderboard.lastUpdatedDate
          ? new Date(leaderboard.lastUpdatedDate).getTime()
          : 0;

        const storedWeekStart = leaderboard.lastUpdatedWeek
          ? new Date(leaderboard.lastUpdatedWeek).getTime()
          : 0;

        if (storedDayStart < dayStart.getTime()) {
          resetData.dailyScore = 0;
          resetData.dailyWordsListened = 0;
          resetData.lastUpdatedDate = dayStart;
        }

        if (storedWeekStart < weekStart.getTime()) {
          resetData.weeklyScore = 0;
          resetData.lastUpdatedWeek = weekStart;
        }

        // Always update lastUpdated for tracking
        resetData.lastUpdated = now;

        // 5️⃣ Apply reset and increment atomically
        if (Object.keys(resetData).length > 0) {
          await leaderboard.update(resetData, { transaction: t });
        }

        // 6️⃣ Increment scores
        await leaderboard.increment(
          {
            dailyScore: safeScoreToAdd,
            weeklyScore: safeScoreToAdd,
            allTimeScore: safeScoreToAdd,
            quizzesCompleted: quizCompleted ? 1 : 0,
            quizzesCorrect: quizCorrect ? 1 : 0,
            dailyWordsListened: safeDailyWords,
          },
          { transaction: t },
        );

        // 7️⃣ Sync username/avatar
        await leaderboard.update(
          {
            username: `${user.firstName} ${user.lastName}`,
            avatar: user.profilePicture,
            lastUpdated: now, // refresh lastUpdated
          },
          { transaction: t },
        );
      });
      // Only a reported completed quiz (not passive visits, listening or score-only
      // updates) can credit a quiz activity. Existing score validation is unchanged.
      if (quizCompleted === true) {
        await logVerifiedLearningActivity(userId).catch(error =>
          console.error("Unable to credit completed quiz achievement", error));
      }
      return responseUtilities.handleServicesResponse(
        StatusCodes.OK,
        CourseResponses.PROCESS_SUCCESSFUL,
      );
    },
  );

const getUserLeaderboardPositionService =
  errorUtilities.withServiceErrorHandling(async (userId: string) => {
    const { now, dayStart, weekStart } = getUTCBoundaries();

    const userLeaderboard = await UserLeaderboard.findOne({
      where: { userId },
    });
    if (!userLeaderboard) {
      return responseUtilities.handleServicesResponse(
        StatusCodes.NotFound,
        "User not found on leaderboard",
        null,
      );
    }

    const updatedData: any = {};
    let updated = false;

    const storedDayStart = userLeaderboard.lastUpdatedDate
      ? new Date(userLeaderboard.lastUpdatedDate).getTime()
      : 0;

    const storedWeekStart = userLeaderboard.lastUpdatedWeek
      ? new Date(userLeaderboard.lastUpdatedWeek).getTime()
      : 0;

    if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
    if (storedDayStart < dayStart.getTime()) {
      updatedData.dailyScore = 0;
      updatedData.dailyWordsListened = 0;
      updatedData.lastUpdatedDate = dayStart;
      updated = true;
    }

    if (storedWeekStart < weekStart.getTime()) {
      updatedData.weeklyScore = 0;
      updatedData.lastUpdatedWeek = weekStart;
      updated = true;
    }

    if (updated) {
      updatedData.lastUpdated = now;
      await UserLeaderboard.update(updatedData, { where: { userId } });
    }

    }
    const newUserLeaderboard: any = await UserLeaderboard.findOne({
      where: { userId },
    });

    const pointsV1 = process.env.ZABBOT_POINTS_V1_ENFORCE === "true";
    const learner = pointsV1 ? await Users.findByPk(userId) : null;
    const zone = learner?.timeZone || "UTC";
    const learnerToday = pointsV1 ? localDay(now, zone) : "";
    const localToday = learnerToday ? new Date(learnerToday + "T00:00:00.000Z") : null;
    const mondayLocal = localToday ? new Date(localToday) : null;
    if (mondayLocal && localToday) {
      mondayLocal.setUTCDate(mondayLocal.getUTCDate() - ((mondayLocal.getUTCDay() + 6) % 7));
    }
    const localWeekKey = mondayLocal?.toISOString().slice(0, 10);
    const effectiveDaily = pointsV1 &&
      new Date(newUserLeaderboard.lastUpdatedDate).toISOString().slice(0, 10) !== learnerToday
      ? 0 : newUserLeaderboard.dailyScore;
    const effectiveWeekly = pointsV1 &&
      new Date(newUserLeaderboard.lastUpdatedWeek).toISOString().slice(0, 10) !== localWeekKey
      ? 0 : newUserLeaderboard.weeklyScore;

    const dailyPeriodCondition = pointsV1
      ? `AND (l."lastUpdatedDate" AT TIME ZONE 'UTC')::date =
           (NOW() AT TIME ZONE COALESCE(NULLIF(score_user."timeZone", ''), 'UTC'))::date`
      : "";
    const weeklyPeriodCondition = pointsV1
      ? `AND (l."lastUpdatedWeek" AT TIME ZONE 'UTC')::date =
           DATE_TRUNC('week', NOW() AT TIME ZONE COALESCE(NULLIF(score_user."timeZone", ''), 'UTC'))::date`
      : "";

    // Public rank reflects only learners who have ever completed a qualifying
    // subscription/trial checkout; preserve existing scores and all-time history.
    const rankRows = await UserLeaderboard.sequelize!.query<{
      dailyRank: number | string;
      weeklyRank: number | string;
      allTimeRank: number | string;
    }>(
      `SELECT
         (SELECT COUNT(*) + 1 FROM public.user_leaderboard l JOIN public.users score_user ON score_user.id = l."userId"
           WHERE l."dailyScore" > :dailyScore AND l."dailyScore" > 0 AND ${PUBLIC_LEADERBOARD_ELIGIBILITY_SQL} ${dailyPeriodCondition}) AS "dailyRank",
         (SELECT COUNT(*) + 1 FROM public.user_leaderboard l JOIN public.users score_user ON score_user.id = l."userId"
           WHERE l."weeklyScore" > :weeklyScore AND l."weeklyScore" > 0 AND ${PUBLIC_LEADERBOARD_ELIGIBILITY_SQL} ${weeklyPeriodCondition}) AS "weeklyRank",
         (SELECT COUNT(*) + 1 FROM public.user_leaderboard l JOIN public.users score_user ON score_user.id = l."userId"
           WHERE l."allTimeScore" > :allTimeScore AND l."allTimeScore" > 0 AND ${PUBLIC_LEADERBOARD_ELIGIBILITY_SQL}) AS "allTimeRank"
      `,
      {
        replacements: {
          dailyScore: effectiveDaily,
          weeklyScore: effectiveWeekly,
          allTimeScore: newUserLeaderboard.allTimeScore,
        },
        type: QueryTypes.SELECT,
      },
    );
    const eligibleRows = await UserLeaderboard.sequelize!.query<{ eligible: boolean }>(
      `SELECT (${PUBLIC_LEADERBOARD_ELIGIBILITY_SQL}) AS eligible
         FROM public.user_leaderboard l
        WHERE l."userId" = :userId`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    );
    const eligible = eligibleRows[0]?.eligible === true;
    const dailyRank = eligible && effectiveDaily > 0 ? Number(rankRows[0]?.dailyRank) : null;
    const weeklyRank = eligible && effectiveWeekly > 0 ? Number(rankRows[0]?.weeklyRank) : null;
    const allTimeRank = eligible && newUserLeaderboard.allTimeScore > 0 ? Number(rankRows[0]?.allTimeRank) : null;

    if (eligible) {
      await UserLeaderboard.update(
        { dailyRank: dailyRank!, weeklyRank: weeklyRank!, allTimeRank: allTimeRank! },
        { where: { userId } },
      );
    }

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      CourseResponses.PROCESS_SUCCESSFUL,
      {
        userId,
        dailyRank,
        weeklyRank,
        allTimeRank,
        dailyScore: effectiveDaily,
        weeklyScore: effectiveWeekly,
        allTimeScore: newUserLeaderboard.allTimeScore,
        quizzesCompleted: newUserLeaderboard.quizzesCompleted,
        quizzesCorrect: newUserLeaderboard.quizzesCorrect,
      },
    );
  });

const getAllLeaderboardDataService = errorUtilities.withServiceErrorHandling(
  async (period: "daily" | "weekly" | "allTime", limit: number = 50) => {
    const { now, dayStart, weekStart } = getUTCBoundaries();

    // Legacy mode retains UTC reset behavior. Under learner-local v1,
    // NEVER globally zero a learner's scores at someone else's midnight.
    if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
    await UserLeaderboard.update(
      {
        dailyScore: 0,
        dailyWordsListened: 0,
        lastUpdatedDate: dayStart,
        lastUpdated: now,
      },
      { where: { lastUpdatedDate: { [Op.lt]: dayStart } } as any },
    );

    await UserLeaderboard.update(
      { weeklyScore: 0, lastUpdatedWeek: weekStart, lastUpdated: now },
      { where: { lastUpdatedWeek: { [Op.lt]: weekStart } } as any },
    );
    }

    const scoreField =
      period === "daily"
        ? "dailyScore"
        : period === "weekly"
          ? "weeklyScore"
          : "allTimeScore";

    // In v1, only users whose score period matches THEIR local calendar
    // day/week are eligible for the corresponding leaderboard tab.
    const localPeriodFilter = process.env.ZABBOT_POINTS_V1_ENFORCE !== "true"
      ? ""
      : period === "daily"
        ? `AND (l."lastUpdatedDate" AT TIME ZONE 'UTC')::date =
             (NOW() AT TIME ZONE COALESCE(NULLIF(score_user."timeZone", ''), 'UTC'))::date`
        : period === "weekly"
          ? `AND (l."lastUpdatedWeek" AT TIME ZONE 'UTC')::date =
               DATE_TRUNC('week', NOW() AT TIME ZONE COALESCE(NULLIF(score_user."timeZone", ''), 'UTC'))::date`
          : "";

    const leaderboard = await UserLeaderboard.sequelize!.query<{
      id: string;
      userId: string;
      username: string | null;
      avatar: string | null;
      dailyScore: number;
      weeklyScore: number;
      allTimeScore: number;
    }>(
      `SELECT l.id, l."userId", l.username, l.avatar,
              l."dailyScore", l."weeklyScore", l."allTimeScore"
         FROM public.user_leaderboard l
         JOIN public.users score_user ON score_user.id = l."userId"
        WHERE ${PUBLIC_LEADERBOARD_ELIGIBILITY_SQL}
          AND l."${scoreField}" > 0
          ${localPeriodFilter}
        ORDER BY ${leaderboardScoreColumn(period)} DESC, l."userId" ASC
        LIMIT :limit`,
      {
        replacements: { limit: leaderboardLimit(limit) },
        type: QueryTypes.SELECT,
      },
    );

    const formattedLeaderboard = leaderboard.map((entry, index) => {
      const rank = index + 1;
      const points =
        period === "daily"
          ? entry.dailyScore
          : period === "weekly"
            ? entry.weeklyScore
            : entry.allTimeScore;
      return {
        id: entry.id,
        rank,
        name: entry.username || "Anonymous",
        avatar:
          entry.avatar ||
          `https://api.dicebear.com/7.x/avataaars/svg?seed=${entry.userId}`,
        points,
        ...(rank === 1 && { color: "bg-[#fef9a7]" }),
        ...(rank === 2 && { color: "bg-[#d6dde8]" }),
        ...(rank === 3 && { color: "bg-[#F5C9A8]" }),
      };
    });

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      CourseResponses.PROCESS_SUCCESSFUL,
      {
        period,
        leaderboard: formattedLeaderboard,
        totalUsers: leaderboard.length,
      },
    );
  },
);

export default {
  updateUserLeaderBoardScoresService,
  getUserLeaderboardPositionService,
  getAllLeaderboardDataService,
};
