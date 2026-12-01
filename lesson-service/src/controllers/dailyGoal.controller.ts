import { Request, Response } from 'express';
import { errorUtilities, responseUtilities } from '../../../shared/utilities';
import { dailyGoalsServices } from '../services';
import { JwtPayload } from 'jsonwebtoken';


const getUserDailyGoals = errorUtilities.withControllerErrorHandling(
    async (request: JwtPayload, response: Response) => {
        const { languageId } = request.params;
        const { userId } = request.user;
        const dailyGoals = await dailyGoalsServices.getDailyGoalService(userId, languageId, request.headers.authorization);
        return responseUtilities.responseHandler(
            response,
            dailyGoals.message,
            dailyGoals.statusCode,
            dailyGoals.data);
    }
);

const completeDailyGoalController = errorUtilities.withControllerErrorHandling(
    async (request: Request, response: Response) => {
        const { userId, goalId } = request.params;
        const authenticatedUserId = (request as Request & {
            user?: { userId?: string };
        }).user?.userId;
        if (!authenticatedUserId) {
            return response.status(401).json({ message: "Authentication required" });
        }
        if (authenticatedUserId !== userId) {
            return response.status(403).json({ message: "Cannot complete another learner's daily goal" });
        }
        const updateDailyGoal = await dailyGoalsServices.completionOfDailyGoals(authenticatedUserId, goalId, request.body?.playbackTicket)
        return responseUtilities.responseHandler(
            response,
            updateDailyGoal.message,
            updateDailyGoal.statusCode,
            updateDailyGoal.data);
    }
)

const getUserCompletedGoalsCount = errorUtilities.withControllerErrorHandling(
    async (request: Request, response: Response) => {
        const { userId } = request.params;
            const updateDailyGoal = await dailyGoalsServices.getAllUserCompletedGoals(userId)
        return responseUtilities.responseHandler(
            response,
            updateDailyGoal.message,
            updateDailyGoal.statusCode,
            updateDailyGoal.data
        );
    })


export default {
    getUserDailyGoals,
    completeDailyGoalController,
    getUserCompletedGoalsCount
}