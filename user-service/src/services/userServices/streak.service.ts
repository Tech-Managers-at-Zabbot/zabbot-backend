import usersRepositories from "../../repositories/userRepositories/users.repositories";
import { errorUtilities, responseUtilities } from "../../../../shared/utilities";
import { StatusCodes } from "../../../../shared/statusCodes/statusCodes.responses";
import { GeneralResponses } from "../../responses/generalResponses/general.responses";

/**
 * Legacy authenticated /log-streak endpoint is READ ONLY.
 * Client navigation is not evidence of successful learning.
 * The server credits completion through shared/achievements/verifiedActivity.
 */
const logStreakService = errorUtilities.withServiceErrorHandling(
  async (userId: string) => {
    const user = await usersRepositories.getOne({ id: userId }, [
      "currentStreak", "longestStreak", "lastStreakDate", "badges",
      "firstVerifiedActivityAt",
    ]);
    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      GeneralResponses.PROCESS_SUCCESSFUL,
      user,
    );
  },
);

export default { logStreakService };
