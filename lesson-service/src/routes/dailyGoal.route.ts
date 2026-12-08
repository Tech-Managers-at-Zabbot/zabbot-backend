import express from 'express';
import { dailyGoalController } from '../controllers';
import { generalAuthFunction } from '../../../shared/middleware/authorization.middleware';

const router = express.Router();

router.get('/daily-goal/:languageId', generalAuthFunction, dailyGoalController.getUserDailyGoals)
router.post('/playback-start/:goalId', generalAuthFunction, async (request: any, response) => {
  if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
    response.status(404).json({ message: "Playback verification disabled" });
    return;
  }
  try {
    const userId = request.user?.userId;
    const goalId = request.params.goalId;
    if (!userId || !/^[a-f0-9-]{36}$/i.test(goalId)) {
      response.status(400).json({ message: "Invalid daily goal" });
      return;
    }
    const { default: Goals } = await import("../../../shared/entities/lesson-service-entities/userDailyGoals/userDailyGoals");
    const { default: Users } = await import("../../../shared/entities/user-service-entities/users/users.entities");
    const { dailyGoalCreditDecision } = await import("../services/dailyGoalServices/dailyGoalAchievementPolicy");
    const [user, goal] = await Promise.all([
      Users.findByPk(userId),
      Goals.findOne({ where: { id: goalId, userId } }),
    ]);
    if (!user || dailyGoalCreditDecision(goal, user.timeZone || "UTC") !== "eligible") {
      response.status(403).json({ message: "Daily goal cannot be credited" });
      return;
    }
    const { issueDailyGoalPlaybackTicket } = await import("../../../shared/leaderboard/dailyGoalPlaybackProof");
    response.setHeader("Cache-Control", "no-store");
    response.json({ data: { ticket: issueDailyGoalPlaybackTicket(userId, goalId) } });
  } catch (error) {
    console.error("Unable to start verified daily audio goal", error);
    response.status(503).json({ message: "Audio goal verification unavailable" });
  }
});
router.post('/complete-daily-goal/:userId/:goalId', generalAuthFunction, dailyGoalController.completeDailyGoalController)
router.get('/goals-count/:userId', generalAuthFunction, dailyGoalController.getUserCompletedGoalsCount)

export default router;