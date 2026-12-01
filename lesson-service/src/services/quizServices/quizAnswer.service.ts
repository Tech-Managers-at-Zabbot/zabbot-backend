import { QueryTypes } from "sequelize";
import { users_service_db } from "../../../../config/databases";
import Users from "../../../../shared/entities/user-service-entities/users/users.entities";
import Quizzes from "../../../../shared/entities/lesson-service-entities/quiz/quiz";
import { recordVerifiedPointsAward } from "../../../../shared/leaderboard/pointsLedger.service";
import { logVerifiedLearningActivity } from "../../../../shared/achievements/verifiedActivity";
import { decideQuizScoringMode } from "../../../../shared/leaderboard/quizScoringRules";

const normalize = (answer: string) =>
  answer.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("en");

function correctAnswerFor(quiz: Quizzes): string {
  const answer = quiz.quizType === "FILL_IN_BLANK" ? quiz.correctAnswer : quiz.correctOption;
  if (!answer?.trim()) throw new Error("Question is missing a server-side answer");
  return answer;
}
function gradeAnswer(quiz: Quizzes, response: string): boolean {
  const answer = correctAnswerFor(quiz);
  return quiz.quizType === "FILL_IN_BLANK"
    ? normalize(response) === normalize(answer)
    : response === answer;
}

type QuizGradeResult = {
  isCorrect: boolean;
  attemptNumber: number;
  pointsAwarded: number;
  completed: boolean;
  revealedAnswer: string | null;
  practiceMode: boolean;
};

/**
 * First three attempts remain the question's original learning round.
 * After the first correct answer or third incorrect answer, practice is
 * unlimited and awards ZERO points. Replays never accrue more points.
 */
export async function submitVerifiedQuizAnswer(
  userId: string,
  questionId: string,
  userAnswer: string,
): Promise<QuizGradeResult> {
  if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true")
    throw new Error("Server-controlled quiz scoring disabled");
  if (typeof questionId !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(questionId) ||
      typeof userAnswer !== "string" || !userAnswer.trim() || userAnswer.length > 255)
    throw new Error("Invalid quiz answer");

  let newlyCompleted = false;
  const result = await users_service_db.transaction(async transaction => {
    const user = await Users.findByPk(userId, {
      transaction, lock: transaction.LOCK.UPDATE,
    });
    if (!user) throw new Error("Learner not found");
    const quiz = await Quizzes.findByPk(questionId, { transaction });
    if (!quiz) throw new Error("Question not found");

    const prior = await users_service_db.query<{ id: string; isCorrect: boolean; userAnswer: string; createdAt: Date }>(
      `SELECT id, "isCorrect", "userAnswer", "createdAt" FROM public.user_quiz_answers
         WHERE "userId" = :userId AND "quizId" = :questionId FOR UPDATE`,
      { replacements: { userId, questionId }, transaction, type: QueryTypes.SELECT },
    );
    const attempts = await users_service_db.query<{ attemptNumber: number; isCorrect: boolean }>(
      `SELECT "attemptNumber", "isCorrect" FROM public.quiz_question_attempts
         WHERE "userId" = :userId AND "quizId" = :questionId
         ORDER BY "attemptNumber"`,
      { replacements: { userId, questionId }, transaction, type: QueryTypes.SELECT },
    );

    // A legacy wrong answer consumed the FIRST attempt. Snapshot it into
    // immutable attempt history before allowing a second attempt or later
    // improving mastery; do not overwrite the historical response without it.
    if (prior[0] && !prior[0].isCorrect && !attempts.some(a => a.attemptNumber === 1)) {
      await users_service_db.query(
        `INSERT INTO public.quiz_question_attempts
           ("userId", "quizId", "attemptNumber", "userAnswer", "isCorrect", "attemptedAt")
         VALUES (:userId, :questionId, 1, :previousAnswer, false, :attemptedAt)
         ON CONFLICT ("userId", "quizId", "attemptNumber") DO NOTHING`,
        {
          replacements: {
            userId, questionId, previousAnswer: prior[0].userAnswer,
            attemptedAt: prior[0].createdAt,
          },
          transaction,
        },
      );
      attempts.unshift({ attemptNumber: 1, isCorrect: false });
    }
    const correct = gradeAnswer(quiz, userAnswer);
    const scoring = decideQuizScoringMode(
      prior[0] ? { isCorrect: prior[0].isCorrect } : null, attempts, correct,
    );
    if (scoring.practiceMode) {
      // A correct practice answer is a valid learning action for today's
      // achievement streak, even though it earns ZERO leaderboard points.
      // The existing streak service independently deduplicates local days.
      newlyCompleted = correct;
      if (correct && prior[0] && !prior[0].isCorrect) {
        // Mastery improves on correct zero-point practice. The original
        // incorrect response is retained in quiz_question_attempts.
        await users_service_db.query(
          `UPDATE public.user_quiz_answers SET "userAnswer" = :userAnswer,
             "isCorrect" = true, "updatedAt" = NOW()
           WHERE "userId" = :userId AND "quizId" = :questionId
             AND "isCorrect" = false`,
          { replacements: { userId, questionId, userAnswer }, transaction },
        );
      }
      // Practice must remain available, but it must NOT earn a new first-try
      // reward, overwrite a previously earned answer, or consume more scored
      // attempts. Existing prior answers are treated as historical progress.
      return {
        isCorrect: correct,
        attemptNumber: attempts.length,
        pointsAwarded: 0,
        completed: true,
        revealedAnswer: correct ? null : correctAnswerFor(quiz),
        practiceMode: true,
      };
    }
    const attemptNumber = scoring.nextAttemptNumber;
    await users_service_db.query(
      `INSERT INTO public.quiz_question_attempts
          ("userId", "quizId", "attemptNumber", "userAnswer", "isCorrect", "attemptedAt")
        VALUES (:userId, :questionId, :attemptNumber, :userAnswer, :isCorrect, NOW())`,
      { replacements: { userId, questionId, attemptNumber,
          userAnswer, isCorrect: correct }, transaction },
    );

    const completed = correct || attemptNumber >= 3;
    let pointsAwarded = 0;
    if (scoring.firstAttemptAwardEligible) {
      const award = await recordVerifiedPointsAward(userId, {
        activity: "quiz", questionId, firstAttempt: true, correct: true,
      }, transaction);
      pointsAwarded = award.points;
    }

    if (completed) {
      // Reuse the preexisting unique (userId,quizId) progress record rather
      // than replacing local lesson progress or inventing a second source.
      await users_service_db.query(
        `INSERT INTO public.user_quiz_answers
          (id, "userId", "quizId", "courseId", "lessonId", "contentId",
           "userAnswer", "isCorrect", "createdAt", "updatedAt")
         VALUES (gen_random_uuid(), :userId, :questionId, :courseId,
           :lessonId, :contentId, :userAnswer, :isCorrect, NOW(), NOW())
         ON CONFLICT ("userId", "quizId") DO UPDATE SET
            "userAnswer" = CASE WHEN EXCLUDED."isCorrect" = true
              THEN EXCLUDED."userAnswer" ELSE user_quiz_answers."userAnswer" END,
            "isCorrect" = user_quiz_answers."isCorrect" OR EXCLUDED."isCorrect",
            "updatedAt" = CASE WHEN EXCLUDED."isCorrect" = true
              THEN NOW() ELSE user_quiz_answers."updatedAt" END`,
        { replacements: {
            userId, questionId, courseId: quiz.courseId,
            lessonId: quiz.lessonId ?? null, contentId: quiz.contentId ?? null,
            userAnswer, isCorrect: correct,
          }, transaction },
      );
      newlyCompleted = true;
    }
    return {
      isCorrect: correct, attemptNumber, pointsAwarded, completed,
      revealedAnswer: !correct && completed ? correctAnswerFor(quiz) : null,
      practiceMode: false,
    };
  });
  // A completed activity still contributes to a streak even if no points
  // were awarded; historical practice must not repeatedly credit it.
  if (newlyCompleted)
    await logVerifiedLearningActivity(userId).catch(error =>
      console.error("Unable to credit verified quiz learning streak", error));
  return result;
}

export async function getVerifiedQuizAttemptStatus(userId: string, questionId: string) {
  if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true")
    throw new Error("Server-controlled quiz scoring disabled");
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(questionId))
    throw new Error("Invalid quiz question");
  const quiz = await Quizzes.findByPk(questionId);
  if (!quiz) throw new Error("Quiz question not found");
  const [attempts, prior] = await Promise.all([
    users_service_db.query<{ attemptNumber: number; isCorrect: boolean }>(
      `SELECT "attemptNumber", "isCorrect" FROM public.quiz_question_attempts
       WHERE "userId" = :userId AND "quizId" = :questionId
       ORDER BY "attemptNumber" LIMIT 3`,
      { replacements: { userId, questionId }, type: QueryTypes.SELECT },
    ),
    users_service_db.query<{ isCorrect: boolean }>(
      `SELECT "isCorrect" FROM public.user_quiz_answers
       WHERE "userId" = :userId AND "quizId" = :questionId LIMIT 1`,
      { replacements: { userId, questionId }, type: QueryTypes.SELECT },
    ),
  ]);
  const state = decideQuizScoringMode(
    prior[0] ? { isCorrect: prior[0].isCorrect } : null,
    attempts, false,
  );
  const isCorrect = attempts.some(a => a.isCorrect) || prior.some(a => a.isCorrect);
  const attemptNumber = state.usedAttempts;
  const completed = state.completed;
  const practiceMode = state.practiceMode;
  return {
    attemptNumber, isCorrect, completed, practiceMode,
    revealedAnswer: !isCorrect && completed ? correctAnswerFor(quiz) : null,
  };
}
