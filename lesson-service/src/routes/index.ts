import express from 'express';
import lessonRouter from './lesson.route';
import languageRouter from './language.route';
import dailyWordRouter from './dailyWord.route';
import contentRouter from './content.route';
import goalRouter from './dailyGoal.route';
import courseRouter from './course.route';
import flashcardRouter from './flashcard.route';
import quizRouter from './quiz.route';
import leaderboardRouter from './leaderboard.route';
import userLessonRouter from './userLesson.route';

import foundationAdminRouter from './foundation-admin.route';
import foundationLearnerRouter from './foundation-learner.route';

const rootRouter = express.Router()

rootRouter.use('/admin/foundation', foundationAdminRouter);
rootRouter.use('/lessons', foundationLearnerRouter);
rootRouter.use('/lessons', lessonRouter);
rootRouter.use('/languages', languageRouter);
rootRouter.use('/daily-words', dailyWordRouter);
rootRouter.use('/contents', contentRouter);
rootRouter.use('/goals', goalRouter)
rootRouter.use('/courses', courseRouter);
rootRouter.use('/flashcards', flashcardRouter);
rootRouter.use('/user-lessons', userLessonRouter);
rootRouter.use('/quizzes', quizRouter);
rootRouter.use('/leaderboard', leaderboardRouter)

export default rootRouter;
