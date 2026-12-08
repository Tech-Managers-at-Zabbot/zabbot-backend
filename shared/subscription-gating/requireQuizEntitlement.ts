import { Request, Response, NextFunction } from "express";
import Quizzes from "../entities/lesson-service-entities/quiz/quiz";
import Lessons from "../entities/lesson-service-entities/lesson/lesson";
import Contents from "../entities/lesson-service-entities/content/content";
import Courses from "../entities/lesson-service-entities/course/course";
import { quizCanSkipPaidEntitlement } from "./quizAccessPolicy";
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
    // Some quiz questions are attached to lesson content rather than directly
    // to a lesson. Resolve their canonical lesson through the stored content,
    // never through an untrusted request parameter.
    const content = quiz.contentId ? await Contents.findByPk(quiz.contentId) : null;
    const lessonId = quiz.lessonId || content?.lessonId;
    if (!lessonId || (quiz.lessonId && content && quiz.lessonId !== content.lessonId)) {
      res.status(403).json({ code: "LESSON_REQUIRED" }); return;
    }
    const lesson = await Lessons.findByPk(lessonId);
    const course = lesson ? await Courses.findByPk(lesson.courseId) : null;
    if (!lesson || !course || !lesson.isActive || !course.isActive ||
        quiz.courseId !== lesson.courseId) {
      res.status(403).json({ code: "CURRICULUM_UNAVAILABLE" }); return;
    }
    if (quizCanSkipPaidEntitlement(user.role, lesson.id)) {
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
