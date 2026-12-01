import { Request, Response, NextFunction } from "express";
import Quizzes from "../entities/lesson-service-entities/quiz/quiz";
import Lessons from "../entities/lesson-service-entities/lesson/lesson";
import Courses from "../entities/lesson-service-entities/course/course";
import { isFreePreviewLesson } from "./freePreview";
import { getUserEntitlement } from "./getUserEntitlement";

/** Authorization must be tied to the canonical quiz's parent lesson, never
 * a lesson ID claimed by the browser. Preserve the single free intro lesson.
 * This middleware runs AFTER generalAuthFunction and before quiz grading.
 */
export async function requireQuizEntitlement(
  req: Request, res: Response, next: NextFunction,
): Promise<void> {
  try {
    if (process.env.ZABBOT_SUBSCRIPTION_GATING_ENFORCE !== "true") {
      next(); return;
    }
    const user = (req as Request & { user?: { userId?: string; role?: string } }).user;
    if (!user?.userId) {
      res.status(401).json({ code: "LOGIN_REQUIRED" }); return;
    }
    const quiz = await Quizzes.findByPk(req.params.id);
    if (!quiz) {
      res.status(404).json({ code: "QUESTION_NOT_FOUND" }); return;
    }
    // Questions without an approved lesson cannot be used to bypass gating.
    if (!quiz.lessonId) {
      res.status(403).json({ code: "LESSON_REQUIRED" }); return;
    }
    const lesson = await Lessons.findByPk(quiz.lessonId);
    const course = lesson ? await Courses.findByPk(lesson.courseId) : null;
    if (!lesson || !course || !lesson.isActive || !course.isActive ||
        quiz.courseId !== lesson.courseId) {
      res.status(403).json({ code: "CURRICULUM_UNAVAILABLE" }); return;
    }
    if (user.role === "admin" || isFreePreviewLesson(lesson.id)) {
      next(); return;
    }
    const entitlement = await getUserEntitlement(user.userId);
    if (!entitlement.hasAccess) {
      res.status(403).json({ code: "SUBSCRIPTION_REQUIRED" }); return;
    }
    next();
  } catch (error) {
    console.error("Quiz entitlement unavailable", error);
    res.status(503).json({ code: "ENTITLEMENT_UNAVAILABLE" });
  }
}
