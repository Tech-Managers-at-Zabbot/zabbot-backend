import express from "express";
import { generalAuthFunction } from "../../../shared/middleware/authorization.middleware";
import { requirePremiumEntitlement } from "../../../shared/subscription-gating/requirePremiumEntitlement";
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
    const offset = Number(request.query.offset || 0);
    const { getMyPoints } = await import("../../../shared/leaderboard/pointsLedger.service");
    const result = await getMyPoints(userId, limit, offset);
    response.setHeader("Cache-Control", "no-store");
    response.json({ success: true, data: result });
  } catch (error) {
    console.error("Unable to retrieve My Points", error);
    response.status(500).json({ message: "Unable to retrieve points history" });
  }
});


// Authorize the actual premium TTS generation BEFORE the Next server calls
// Spitch. In particular, a login cookie alone does not grant premium Òwe.
router.get("/owe-speech-access",
  generalAuthFunction,
  ...(process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE === "true" ? [requirePremiumEntitlement] : []),
  (request: any, response) => {
    if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
      response.status(404).json({ code: "OWE_UNAVAILABLE" });
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    response.status(200).json({ permitted: true });
  },
);

// Internal-only attestation for completed Òwe audio generation. The browser
// cannot synthesize the server-only HMAC required for this endpoint.
router.post("/owe-speech-attestation", generalAuthFunction,
  ...(process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE === "true" ? [requirePremiumEntitlement] : []),
  async (request: any, response) => {
  if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
    response.status(404).json({ message: "Òwe points are not enabled" });
    return;
  }
  const token = typeof request.headers.authorization === "string"
    ? request.headers.authorization.replace(/^Bearer\s+/i, "") : "";
  const eventId = request.body?.eventId;
  const timestamp = request.body?.timestamp;
  const signature = request.headers["x-zabbot-owe-attestation"];
  try {
    const { verifyOweServerAttestation, recordAttestedOweSpeech } =
      await import("../services/leaderboardServices/owePoints.service");
    if (!verifyOweServerAttestation(token, eventId, timestamp, signature)) {
      response.status(403).json({ message: "Unverified speech completion" });
      return;
    }
    const userId = request.user?.userId;
    if (typeof userId !== "string" || !userId) {
      response.status(401).json({ message: "Authentication required" });
      return;
    }
    const result = await recordAttestedOweSpeech(userId, eventId, timestamp);
    response.setHeader("Cache-Control", "no-store");
    response.json({ data: result });
  } catch (error) {
    console.error("Unable to verify Òwe speech event", error);
    response.status(500).json({ message: "Unable to record listening points" });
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