import Users from "../entities/user-service-entities/users/users.entities";
import UserLeaderboard from "../entities/user-service-entities/leaderboard/leaderboard.entities";
import { queueLeaderboardNameChangeAlert } from "../admin-alerts/outbox";

/** Use the same public display name format on signup, profile edit and score refresh. */
export function publicLeaderboardName(firstName?: string | null, lastName?: string | null): string {
  return [firstName, lastName].filter(part => typeof part === "string" && part.trim()).map(part => (part as string).trim()).join(" ");
}

/**
 * Call after a successful profile edit. Preserve moderation visibility/reason:
 * editing the name must never restore a hidden account to the leaderboard.
 */
export async function syncLeaderboardNameAfterProfileEdit(
  userId: string,
  previousName: string,
): Promise<void> {
  const user = await Users.findByPk(userId);
  if (!user) throw new Error("User missing after profile update");
  const currentName = publicLeaderboardName(user.firstName, user.lastName);
  if (currentName === previousName) return;
  await UserLeaderboard.update({ username: currentName }, { where: { userId } });
  await queueLeaderboardNameChangeAlert(userId, { oldName: previousName, newName: currentName });
}
