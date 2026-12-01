import { QueryTypes } from "sequelize";
import { users_service_db } from "../../../../config/databases";
import Users from "../../../../shared/entities/user-service-entities/users/users.entities";
import Quizzes from "../../../../shared/entities/lesson-service-entities/quiz/quiz";
import { recordVerifiedPointsAward } from "../../../../shared/leaderboard/pointsLedger.service";
import { logVerifiedLearningActivity } from "../../../../shared/achievements/verifiedActivity";

/** Server decides correctness and authoritative attempt number. */
const normalize = (answer: string) =>
  answer.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("en");

export async function submitVerifiedQuizAnswer(
  userId: string,
  questionId: string,
  userAnswer: string,
): Promise<{ isCorrect: boolean; attemptNumber: number; pointsAwarded: number; completed: boolean; revealedAnswer: string | null }> {
  if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
    throw new Error("Server-controlled quiz scoring is disabled");
  }
  if (typeof questionId !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(questionId) ||
      typeof userAnswer !== "string" || !userAnswer.trim() || userAnswer.length > 2000) {
    throw new Error("Invalid quiz answer");
  }
  let newlyCompleted = false;
  const result = await users_service_db.transaction(async transaction => {
    // This row lock serializes competing answers from multiple devices.
    const user = await Users.findByPk(userId, {
      transaction, lock: transaction.LOCK.UPDATE,
    });
    if (!user) throw new Error("Learner not found");
    const quiz = await Quizzes.findByPk(questionId, { transaction });
    if (!quiz) throw new Error("Question not found");

    const past = await users_service_db.query<{
      attemptNumber: number; isCorrect: boolean;
    }>(
      `SELECT "attemptNumber", "isCorrect"
       FROM public.quiz_question_attempts
       WHERE "userId" = :userId AND "quizId" = :questionId
       ORDER BY "attemptNumber" ASC`,
      { replacements: { userId, questionId }, transaction, type: QueryTypes.SELECT },
    );
    if (past.some(item => item.isCorrect) || past.length >= 3) {
      return {
        isCorrect: past.some(item => item.isCorrect),
        attemptNumber: past.length,
        pointsAwarded: 0,
        completed: true,
        revealedAnswer: null,
      };
    }

    const expected = quiz.quizType === "FILL_IN_BLANK" ? quiz.correctAnswer : quiz.correctOption;
    if (typeof expected !== "string" || !expected.trim()) {
      throw new Error("Question is missing a server-side answer");
    }
    const isCorrect = quiz.quizType === "FILL_IN_BLANK"
      ? normalize(userAnswer) === normalize(expected)
      : userAnswer === expected;
    const attemptNumber = past.length + 1;

    await users_service_db.query(
      `INSERT INTO public.quiz_question_attempts
         ("userId", "quizId", "attemptNumber", "userAnswer", "isCorrect", "attemptedAt")
       VALUES (:userId, :questionId, :attemptNumber, :userAnswer, :isCorrect, NOW())`,
      {
        replacements: { userId, questionId, attemptNumber, userAnswer, isCorrect },
        transaction,
      },
    );

    // Prevent retroactive first-try points on old questions that the learner
    // answered before this ledger was introduced.
    const historicalAnswers = await users_service_db.query<{ id: string }>(
      `SELECT id FROM public.user_quiz_answers
        WHERE "userId" = :userId AND "quizId" = :questionId LIMIT 1`,
      { replacements: { userId, questionId }, transaction, type: QueryTypes.SELECT },
    );
    let pointsAwarded = 0;
    if (attemptNumber === 1 && isCorrect && historicalAnswers.length === 0) {
      // Same transaction as the persisted attempt: either both the attempt
      // and points commit or both roll back.
      const awarded = await recordVerifiedPointsAward(userId, {
        activity: "quiz", questionId, firstAttempt: true, correct: true,
      }, transaction);
      pointsAwarded = awarded.points;
    }
    newlyCompleted = isCorrect || attemptNumber >= 3;
    return {
      isCorrect, attemptNumber, pointsAwarded,
      completed: isCorrect || attemptNumber >= 3,
      revealedAnswer: !isCorrect && attemptNumber >= 3 ? expected : null,
    };
  });
  // Achievement streaks are independent of scoring. A legitimately
  // completed quiz can credit a streak even if its points award is zero.
  // Do not credit a replayed/previously completed answer.
  if (newlyCompleted) {
    await logVerifiedLearningActivity(userId).catch(error =>
      console.error("Unable to credit verified quiz learning streak", error));
  }
  return result;
}

/** Read-only authenticated view of previously recorded attempts.
 * Never reveal an answer before the third unsuccessful attempt.
 */
export async function getVerifiedQuizAttemptStatus(userId: string, questionId: string) {
  if (process.env.ZABBOT_POINTS_V1_ENFORCE !== "true") {
    throw new Error("Server-graded quiz scoring is disabled");
  }
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(questionId)) {
    throw new Error("Invalid quiz question");
  }
  const quiz = await Quizzes.findByPk(questionId);
  if (!quiz) throw new Error("Quiz question not found");
  const rows = await users_service_db.query<{ attemptNumber: number; isCorrect: boolean }>(
    `SELECT "attemptNumber", "isCorrect"
       FROM public.quiz_question_attempts
      WHERE "userId" = :userId AND "quizId" = :questionId
      ORDER BY "attemptNumber" ASC LIMIT 3`,
    { replacements: { userId, questionId }, type: QueryTypes.SELECT },
  );
  const isCorrect = rows.some(row => row.isCorrect);
  const attemptNumber = rows.length;
  const completed = isCorrect || attemptNumber >= 3;
  const revealedAnswer = !isCorrect && completed
    ? (quiz.quizType === "FILL_IN_BLANK" ? quiz.correctAnswer : quiz.correctOption) || null
    : null;
  return { attemptNumber, isCorrect, completed, revealedAnswer };
}
