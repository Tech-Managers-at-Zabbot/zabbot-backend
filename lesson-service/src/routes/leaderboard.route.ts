import express from "express";
import { generalAuthFunction } from "../../../shared/middleware/authorization.middleware";
import { leaderboardController } from "../controllers";

const router = express.Router();

// Read-only rollout guard. The additive migration must be applied to STAGING
// before this endpoint is enabled. The authenticated user ID comes from JWT.
router.get("/my-points", generalAuthFunction, async (request: any, response) => {
  if (process.env.ZABBOT_POINTS_V1_READS_ENABLED !== "true") {
    response.status(404).json({ message: "My Points is not enabled" });
    return;
  }
  try {
    const userId = request.user?.userId;
    if (typeof userId !== "string" || !userId) {
      response.status(401).json({ message: "Authentication required" });
      return;
    }
    const limit = Number(request.query.limit || 20);
    const { getMyPoints } = await import("../../../shared/leaderboard/pointsLedger.service");
    const result = await getMyPoints(userId, limit);
    response.setHeader("Cache-Control", "no-store");
    response.json({ success: true, data: result });
  } catch (error) {
    console.error("Unable to retrieve My Points", error);
    response.status(500).json({ message: "Unable to retrieve points history" });
  }
});


router.post(
  "/update-user-leaderboard",
  generalAuthFunction,
  (request, response, next) => {
    // Do not accept browser-supplied scores after server-authoritative scoring is enabled.
    if (process.env.ZABBOT_POINTS_V1_ENFORCE === "true") {
      response.status(403).json({ message: "Client-provided point updates are disabled" });
      return;
    }
    next();
  },
  leaderboardController.updateUserLeaderboardController,
);
router.get(
  "/user-leaderboard",
  generalAuthFunction,
  leaderboardController.getUserLeaderboardPositionController,
);
router.get(
  "/all-leaderboard",
  generalAuthFunction,
  leaderboardController.getAllLeaderboardDataController,
);

export default router;