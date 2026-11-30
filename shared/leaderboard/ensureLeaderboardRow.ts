import { randomUUID } from "crypto";
import Users from "../entities/user-service-entities/users/users.entities";
import UserLeaderboard from "../entities/user-service-entities/leaderboard/leaderboard.entities";

/**
 * Ensure successful new subscribers, including Google accounts, have a score row.
 * This does not grant public ranking eligibility: the public API independently
 * verifies subscription and transaction evidence.
 */
export async function ensureLeaderboardRow(userId: string): Promise<void> {
  const user = await Users.findByPk(userId);
  if (!user) throw new Error("Cannot initialize leaderboard for missing user");
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = now.getUTCDay();
  const weekStart = new Date(dayStart);
  weekStart.setUTCDate(dayStart.getUTCDate() + (day === 0 ? -6 : 1 - day));
  await UserLeaderboard.findOrCreate({
    where: { userId },
    defaults: {
      id: randomUUID(),
      userId,
      username: [user.firstName, user.lastName].filter(Boolean).join(" "),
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
  });
}
