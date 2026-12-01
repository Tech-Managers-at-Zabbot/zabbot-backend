import Users from "../../../../shared/entities/user-service-entities/users/users.entities";
import usersRepositories from "../../repositories/userRepositories/users.repositories";
import { nextStreak } from "./streakProgress";
import { errorUtilities, responseUtilities } from "../../../../shared/utilities";
import { StatusCodes } from "../../../../shared/statusCodes/statusCodes.responses";
import { GeneralResponses } from "../../responses/generalResponses/general.responses";

/**
 * ONLY call from successful SERVER learning events (lesson completion, scored
 * quiz, completed Pàrà assessment, or completed AI conversation).
 * Never call this from a page visit or a client-side streak claim.
 */
export async function logVerifiedLearningActivity(userId: string): Promise<void> {
  if (!Users.sequelize) throw new Error("Users database unavailable");
  await Users.sequelize.transaction(async transaction => {
    const user = await Users.findByPk(userId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!user) return;
    const now = new Date();
    const timeZone = user.timeZone || "UTC";
    let streak;
    try {
      streak = nextStreak({
        currentStreak: user.currentStreak || 0,
        longestStreak: user.longestStreak || 0,
        lastStreakDate: user.lastStreakDate ?? null,
      }, now, timeZone);
    } catch (error) {
      // A legacy invalid timezone must not permanently prevent learning credit.
      streak = nextStreak({
        currentStreak: user.currentStreak || 0,
        longestStreak: user.longestStreak || 0,
        lastStreakDate: user.lastStreakDate ?? null,
      }, now, "UTC");
    }
    const changes: Record<string, unknown> = {};
    if (!user.firstVerifiedActivityAt) changes.firstVerifiedActivityAt = now;
    if (streak) {
      Object.assign(changes, streak, { lastStreakDate: now });
    }
    if (Object.keys(changes).length) await user.update(changes, { transaction });
  });
}

/** Legacy route is deliberately read-only: a browser request is not learning. */
const logStreakService = errorUtilities.withServiceErrorHandling(
  async (userId: string) => {
    const user = await usersRepositories.getOne({ id: userId }, [
      "currentStreak", "longestStreak", "lastStreakDate", "badges",
      "firstVerifiedActivityAt",
    ]);
    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      GeneralResponses.PROCESS_SUCCESSFUL,
      user,
    );
  },
);

export default { logStreakService };
