import express from "express";
import { quizController } from "../controllers";
import {
  generalAuthFunction,
  rolePermit,
} from "../../../shared/middleware/authorization.middleware";
import { JoiValidators } from "../validations";

import { requirePremiumEntitlement } from "../../../shared/subscription-gating/requirePremiumEntitlement";
const enforce = process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE === "true";
const router = express.Router();

// Delay the quiz-specific entitlement module until an actual answer/status
// request. Static model imports break existing mocked route-policy tests and
// unnecessarily initialize the database during module import.
const quizAccess = async (request: any, response: any, next: any) => {
  try {
    const { requireQuizEntitlement } = await import("../../../shared/subscription-gating/requireQuizEntitlement");
    await requireQuizEntitlement(request, response, next);
  } catch (error) {
    console.error("Quiz entitlement middleware unavailable", error);
    response.status(503).json({ code: "ENTITLEMENT_UNAVAILABLE" });
  }
};

router.post(
  "/create-quiz",
  JoiValidators.inputValidator(JoiValidators.createQuizSchema),
  generalAuthFunction,
  rolePermit(["admin"]),
  quizController.addQuizController,
);
router.put(
  "/:id",
  JoiValidators.inputValidator(JoiValidators.updateQuizSchema),
  generalAuthFunction,
  rolePermit(["admin"]),
  quizController.updateQuizController,
);
router.delete(
  "/:id",
  generalAuthFunction,
  rolePermit(["admin"]),
  quizController.deleteQuizController,
);
// Persisted attempt status ensures refreshes cannot misrepresent remaining
// attempts or reveal the correct answer before all tries are exhausted.
router.get(
  "/:id/attempt-status",
  generalAuthFunction,
  ...(enforce ? [quizAccess] : []),
  async (request: any, response) => {
    if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
      response.status(404).json({ message: "Verified quiz scoring is not enabled" });
      return;
    }
    try {
      const userId = request.user?.userId;
      if (typeof userId !== "string" || !userId) {
        response.status(401).json({ message: "Authentication required" });
        return;
      }
      const { getVerifiedQuizAttemptStatus } = await import("../services/quizServices/quizAnswer.service");
      const status = await getVerifiedQuizAttemptStatus(userId, request.params.id);
      response.setHeader("Cache-Control", "no-store");
      response.json({ data: status });
    } catch (error) {
      console.error("Unable to retrieve verified quiz attempts", error);
      response.status(400).json({ message: "Unable to retrieve quiz attempts" });
    }
  },
);

// Server-authoritative question grading. Never trust client scoring values.
router.post(
  "/:id/submit-answer",
  generalAuthFunction,
  ...(enforce ? [quizAccess] : []),
  async (request: any, response) => {
    if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
      response.status(404).json({ message: "Verified quiz scoring is not enabled" });
      return;
    }
    try {
      const userId = request.user?.userId;
      if (typeof userId !== "string" || !userId) {
        response.status(401).json({ message: "Authentication required" });
        return;
      }
      const { submitVerifiedQuizAnswer } = await import("../services/quizServices/quizAnswer.service");
      const result = await submitVerifiedQuizAnswer(userId, request.params.id, request.body?.answer);
      response.setHeader("Cache-Control", "no-store");
      response.json({ success: true, data: result });
    } catch (error) {
      console.error("Verified quiz grading unavailable", error);
      response.status(400).json({ message: "Unable to grade this answer" });
    }
  },
);

router.get(
  "/:courseId",
  generalAuthFunction,
  ...(enforce ? [requirePremiumEntitlement] : []),
  quizController.getCourseQuizzesController,
);

export default router;
