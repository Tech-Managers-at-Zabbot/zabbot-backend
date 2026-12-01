import express from "express";
import { flashcardController } from "../controllers";
import {
  generalAuthFunction,
  rolePermit,
} from "../../../shared/middleware/authorization.middleware";
import { JoiValidators } from "../validations";

import { requirePremiumEntitlement } from "../../../shared/subscription-gating/requirePremiumEntitlement";
import { requireFlashcardPremiumOrPreview } from "../../../shared/subscription-gating/flashcardPreview";
const enforce = process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE === "true";
const usePreviewGuard = process.env.ZABBOT_FLASHCARDS_FREE_PREVIEW_ENABLED === "true";
const router = express.Router();

// Verified flashcard study is distinct from browsing the public card catalog.
// These actions remain hidden until both points flags and the ledger migration
// are enabled in STAGING. The authenticated learner always comes from JWT.
router.post("/points-sessions",
  generalAuthFunction,
  ...(enforce ? [requirePremiumEntitlement] : []),
  async (request: any, response) => {
    if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
      response.status(404).json({ message: "Flashcard points are not enabled" });
      return;
    }
    try {
      const userId = request.user?.userId;
      if (!userId) { response.status(401).json({ message: "Login required" }); return; }
      const { startPointsFlashcardSession } = await import("../services/flashcardServices/flashcardPoints.service");
      const result = await startPointsFlashcardSession(userId);
      response.setHeader("Cache-Control", "no-store");
      response.status(201).json({ data: result });
    } catch (error) {
      console.error("Unable to start flashcard points session", error);
      response.status(500).json({ message: "Unable to start study session" });
    }
  },
);

router.post("/points-sessions/:sessionId/study-start",
  generalAuthFunction,
  ...(enforce ? [requirePremiumEntitlement] : []),
  async (request: any, response) => {
    if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
      response.status(404).json({ message: "Flashcard points unavailable" }); return;
    }
    try {
      const userId = request.user?.userId;
      if (!userId) { response.status(401).json({ message: "Login required" }); return; }
      const { startFlashcardStudy } = await import("../services/flashcardServices/flashcardPoints.service");
      const data = await startFlashcardStudy(userId, request.params.sessionId, request.body?.flashcardId);
      response.setHeader("Cache-Control", "no-store");
      response.json({ data });
    } catch (error) {
      console.error("Flashcard start verification failed", error);
      response.status(400).json({ message: "Unable to start flashcard study" });
    }
  },
);

router.post("/points-sessions/:sessionId/reveal",
  generalAuthFunction,
  ...(enforce ? [requirePremiumEntitlement] : []),
  async (request: any, response) => {
    if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
      response.status(404).json({ message: "Flashcard points are not enabled" });
      return;
    }
    try {
      const userId = request.user?.userId;
      if (!userId) { response.status(401).json({ message: "Login required" }); return; }
      const { recordFlashcardReveal } = await import("../services/flashcardServices/flashcardPoints.service");
      const result = await recordFlashcardReveal(userId, request.params.sessionId, request.body?.flashcardId, request.body?.studyTicket);
      response.setHeader("Cache-Control", "no-store");
      response.json({ data: result });
    } catch (error) {
      console.error("Unable to record a flashcard study event", error);
      response.status(400).json({ message: "Unable to verify flashcard study" });
    }
  },
);

router.post(
  "/",
  JoiValidators.inputValidator(JoiValidators.createFlashcardSchema),
  generalAuthFunction,
  rolePermit(["admin"]),
  flashcardController.addFlashcardController,
);

router.get(
  "/",
  generalAuthFunction,
  ...(enforce ? [usePreviewGuard ? requireFlashcardPremiumOrPreview : requirePremiumEntitlement] : []),
  flashcardController.getFlashcardsController,
);

router.get(
  "/:id",
  generalAuthFunction,
  ...(enforce ? [usePreviewGuard ? requireFlashcardPremiumOrPreview : requirePremiumEntitlement] : []),
  flashcardController.getFlashcardController,
);

router.put(
  "/:id",
  JoiValidators.inputValidator(JoiValidators.updateFlashcardSchema),
  generalAuthFunction,
  rolePermit(["admin"]),
  flashcardController.updateFlashcardController,
);

router.delete(
  "/:id",
  generalAuthFunction,
  rolePermit(["admin"]),
  flashcardController.deleteFlashcardController,
);

export default router;
