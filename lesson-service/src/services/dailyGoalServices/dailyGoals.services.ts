import { dailyGoalCreditDecision } from "./dailyGoalAchievementPolicy";
import UserDailyGoals from "../../../../shared/entities/lesson-service-entities/userDailyGoals/userDailyGoals";
import Users from "../../../../shared/entities/user-service-entities/users/users.entities";
import { logVerifiedLearningActivity } from "../../../../shared/achievements/verifiedActivity";
import { recordVerifiedPointsAward } from "../../../../shared/leaderboard/pointsLedger.service";
import { verifyDailyGoalPlaybackTicket } from "../../../../shared/leaderboard/dailyGoalPlaybackProof";
import wordForTheDayRepositories from "../../repositories/wordForTheDay.repository";
import { errorUtilities, responseUtilities } from "../../../../shared/utilities";
import { v4 } from 'uuid';
import languageRepositories from "../../repositories/language.repository";
import { StatusCodes } from "../../../../shared/statusCodes/statusCodes.responses";
import { DailyGoalResponses, DailyWordResponses, LanguageResponses } from "../../responses/responses";
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import axios from 'axios';
import { fetchSingleUser } from "../../utilities/axiosCalls";
import userDailyGoalRepositories from "../../repositories/userDailyGoals.repository";


const getDailyGoalService = errorUtilities.withServiceErrorHandling(
    async (userId: string, languageId: string, authorization?: string) => {
        const userData = await fetchSingleUser(userId, ["id", "email", "timeZone"], authorization)
        if (!userData.success || !userData.data) throw new Error('Unable to retrieve authenticated user timezone');
        const user = userData.data
        const userTimezone = user.timeZone || 'UTC';

        const now = new Date();
        const userDate = new Intl.DateTimeFormat('en-CA', {
            timeZone: userTimezone
        }).format(now);

        let goal = await userDailyGoalRepositories.getOne({ userId: userId, date: userDate });
        if (!goal) {
            const goalData = {
                id: v4(),
                userId,
                languageId,
                isCompleted: false,
                percentageCompletion: 0,
                date: userDate
            }
            goal = await userDailyGoalRepositories.create(goalData);
        }

        return responseUtilities.handleServicesResponse(
            StatusCodes.Created,
            DailyGoalResponses.SUCCESSFUL_FETCH,
            goal
        );
    })

const completionOfDailyGoals = errorUtilities.withServiceErrorHandling(
    async (userId: string, goalId: string, playbackTicket?: string) => {
        // The frontend calls this after the Word of the Day audio finishes.
        // Enforce ownership and only today's local goal can be newly completed.
        const user = await Users.findByPk(userId, { attributes: ["id", "timeZone"] });
        if (!user) {
            throw errorUtilities.createError("User not found", StatusCodes.NotFound);
        }

        const existingGoal = await UserDailyGoals.findOne({ where: { userId, id: goalId } });
        const decision = dailyGoalCreditDecision(existingGoal, user.timeZone || "UTC");
        if (decision === "missing") {
            throw errorUtilities.createError("Daily goal not found for this user", StatusCodes.NotFound);
        }
        if (decision === "already_complete") {
            return responseUtilities.handleServicesResponse(
                StatusCodes.OK,
                DailyGoalResponses.GOAL_ALREADY_COMPLETED,
                existingGoal
            );
        }
        if (decision === "wrong_day") {
            throw errorUtilities.createError(
                "Only today's Word of the Day goal can be completed",
                StatusCodes.BadRequest
            );
        }
        const now = new Date();
        let today: string;
        try {
            const parts = new Intl.DateTimeFormat("en-US", {
                timeZone: user.timeZone || "UTC",
                year: "numeric", month: "2-digit", day: "2-digit"
            }).formatToParts(now);
            const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
            today = `${values.year}-${values.month}-${values.day}`;
        } catch {
            today = now.toISOString().slice(0, 10);
        }

        if (process.env.ZABBOT_POINTS_V1_ENFORCE === "true" &&
            !verifyDailyGoalPlaybackTicket(userId, goalId, playbackTicket)) {
            throw errorUtilities.createError(
                "Valid completed audio playback required before earning points",
                StatusCodes.BadRequest
            );
        }

        // Atomic false -> true transition. Concurrent submissions/replays
        // cannot create multiple daily completions or milestone awards.
        const changeGoal = async (transaction?: import("sequelize").Transaction) => {
            const [count] = await UserDailyGoals.update(
                { isCompleted: true, percentageCompletion: 100 },
                { where: { id: goalId, userId, isCompleted: false, date: today }, transaction }
            );
            if (count === 1 && transaction) {
                // Award and goal completion commit (or roll back) as ONE unit.
                // A transient points failure no longer permanently loses a goal award.
                await recordVerifiedPointsAward(userId, {
                    activity: "word_of_the_day",
                    completedCurrentDailyAudioGoal: true,
                    referenceId: goalId
                }, transaction);
            }
            return count;
        };
        const changed = process.env.ZABBOT_POINTS_V1_ENFORCE === "true"
            ? await UserDailyGoals.sequelize!.transaction(changeGoal)
            : await changeGoal();
        const completedGoal = await UserDailyGoals.findOne({ where: { userId, id: goalId } });
        if (changed === 1) {
            // Achievement streak remains independent of points and retains
            // the existing idempotent learner-local completion behavior.
            await logVerifiedLearningActivity(userId).catch(error =>
                console.error("Unable to credit completed Word of the Day learning activity", error));
        }
        return responseUtilities.handleServicesResponse(
            StatusCodes.OK,
            changed === 1 ? DailyGoalResponses.SUCCESSFUL_PROCESS : DailyGoalResponses.GOAL_ALREADY_COMPLETED,
            completedGoal
        );
    })

const getAllUserCompletedGoals = errorUtilities.withServiceErrorHandling(
    async (userId: string) => {

        const userGoalsCount = await userDailyGoalRepositories.getCount({ userId, isCompleted: true })

        return responseUtilities.handleServicesResponse(
            StatusCodes.OK,
            DailyGoalResponses.SUCCESSFUL_FETCH,
            userGoalsCount
        );
    })

export default {
    getDailyGoalService,
    completionOfDailyGoals,
    getAllUserCompletedGoals
}