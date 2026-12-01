import Users from "../entities/user-service-entities/users/users.entities";
import { nextStreak } from "./streakProgress";

/**
 * Credit learning only AFTER a server-recognized completion event.
 * Never export this function to a client-accessible route.
 * This update is serialized by the user row lock so concurrent successful
 * activities cannot double-credit one local calendar day.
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
    let streak;
    try {
      streak = nextStreak({
        currentStreak: user.currentStreak || 0,
        longestStreak: user.longestStreak || 0,
        lastStreakDate: user.lastStreakDate ?? null,
      }, now, user.timeZone || "UTC");
    } catch (_invalidTimeZone) {
      streak = nextStreak({
        currentStreak: user.currentStreak || 0,
        longestStreak: user.longestStreak || 0,
        lastStreakDate: user.lastStreakDate ?? null,
      }, now, "UTC");
    }
    const changes: Record<string, unknown> = {};
    if (!user.firstVerifiedActivityAt) changes.firstVerifiedActivityAt = now;
    if (streak) Object.assign(changes, streak, { lastStreakDate: now });
    if (Object.keys(changes).length) await user.update(changes, { transaction });
  });
}
